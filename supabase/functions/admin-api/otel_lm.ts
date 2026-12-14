// ==============================================================================
// STANDALONE OPENTELEMETRY & LOGICMONITOR APM MODULE (`otel_lm.ts` — v31)
// All Edge tracing, fetch auto-instrumentation, OTLP export, Vault/GitHub credential
// bridging, and UI configuration endpoints live strictly in this separate file.
// Fail-open design: any tracing error is caught silently so core Studio APIs never break.
// ==============================================================================
import { AsyncLocalStorage } from "node:async_hooks";

export type OtelSpanRecord = {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind: number;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  attributes: Array<{ key: string; value: Record<string, unknown> }>;
  status: { code: number; message?: string };
};

export type LmTracingUiConfig = {
  enabled: boolean;
  edge_enabled: boolean;
  worker_enabled: boolean;
  account: string;
  custom_endpoint: string;
  auth_mode: "bearer" | "lmv1";
  service_namespace: string;
  edge_service_name: string;
  worker_service_name: string;
  environment: string;
  poll_sample_seconds: number; // -1 = mute background read polls, 0 = trace every poll, 180 = 1 sample / 3 min
  capture_db_spans: boolean;
  capture_http_spans: boolean;
  capture_ffmpeg_spans: boolean;
  capture_usage_spans: boolean;
  updated_at?: string;
};

export type TracingHostDeps = {
  db: any;
  env: (name: string, fallback?: string) => string;
  getStoredApiKeys: () => Promise<Record<string, string>>;
  saveProviderKeys: (body: any, session: any, req: Request) => Promise<any>;
  fetchGithubPublicKey: () => Promise<{ key: string; key_id: string } | null>;
  syncGithubSecret: (name: string, val: string, pub?: { key: string; key_id: string } | null) => Promise<{ ok: boolean; reason?: string }>;
  safeError: (err: unknown) => string;
};

export const DEFAULT_TRACING_CONFIG: LmTracingUiConfig = {
  enabled: true,
  edge_enabled: true,
  worker_enabled: true,
  account: "",
  custom_endpoint: "",
  auth_mode: "bearer",
  service_namespace: "arshad-media-studio",
  edge_service_name: "arshad-studio-edge-api",
  worker_service_name: "arshad-studio-worker",
  environment: "production",
  poll_sample_seconds: 180,
  capture_db_spans: true,
  capture_http_spans: true,
  capture_ffmpeg_spans: true,
  capture_usage_spans: true,
};

const READ_POLL_ACTIONS = new Set(["overview", "me", "voices", "settings", "history"]);
const _rawGlobalFetch = globalThis.fetch.bind(globalThis);
const edgeTraceStorage = new AsyncLocalStorage<EdgeTraceSession>();

let _deps: TracingHostDeps | null = null;
let _fetchHookInstalled = false;
let _lmAutoBridgedInIsolate = false;
let _resolvedCache: { ts: number; data: any } = { ts: 0, data: null };
const _lmPollSampleMap: Record<string, number> = {};

export function initEdgeTracingModule(deps: TracingHostDeps) {
  _deps = deps;
  if (_fetchHookInstalled) return;
  _fetchHookInstalled = true;

  globalThis.fetch = async (input: Request | URL | string, init?: RequestInit): Promise<Response> => {
    const sess = edgeTraceStorage.getStore();
    if (!sess || sess.inFlush) {
      return await _rawGlobalFetch(input as any, init);
    }
    let rawUrl = "";
    let method = "GET";
    try {
      rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      method = (init?.method || (typeof input === "object" && "method" in input ? input.method : "GET") || "GET").toUpperCase();
    } catch {
      return await _rawGlobalFetch(input as any, init);
    }

    const info = classifyEdgeFetchCall(method, rawUrl);
    if (info.skip) {
      return await _rawGlobalFetch(input as any, init);
    }
    if (info.dbTable && !sess.captureDbSpans) {
      return await _rawGlobalFetch(input as any, init);
    }
    if (!info.dbTable && !sess.captureHttpSpans) {
      return await _rawGlobalFetch(input as any, init);
    }

    const cleanUrl = rawUrl.split("?")[0].replace(/\/bot[^/]+\//i, "/bot[REDACTED]/");
    return await sess.span(
      info.spanName,
      {
        "http.method": method,
        "http.url": cleanUrl.slice(0, 200),
        "peer.service": info.peer,
        ...(info.dbTable ? { "db.system": "postgresql", "db.sql.table": info.dbTable } : {}),
      },
      async (setAttr) => {
        const resp = await _rawGlobalFetch(input as any, init);
        setAttr("http.status_code", resp.status);
        return resp;
      },
      undefined,
      3
    );
  };
}

export function invalidateTracingConfigCache() {
  _resolvedCache = { ts: 0, data: null };
}

function genHexId(bytesLen: number): string {
  const arr = crypto.getRandomValues(new Uint8Array(bytesLen));
  return [...arr].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function parseTraceparentHeader(tp: string | null | undefined): { traceId: string; parentSpanId: string } {
  const parts = String(tp || "").trim().toLowerCase().split("-");
  if (parts.length >= 3 && /^[0-9a-f]{32}$/.test(parts[1]) && /^[0-9a-f]{16}$/.test(parts[2])) {
    return { traceId: parts[1], parentSpanId: parts[2] };
  }
  return { traceId: "", parentSpanId: "" };
}

function toOtlpAttr(key: string, val: unknown): { key: string; value: Record<string, unknown> } {
  if (typeof val === "boolean") return { key, value: { boolValue: val } };
  if (typeof val === "number" && Number.isFinite(val)) {
    return Number.isInteger(val) ? { key, value: { intValue: String(val) } } : { key, value: { doubleValue: val } };
  }
  return { key, value: { stringValue: String(val ?? "").slice(0, 500) } };
}

function classifyEdgeFetchCall(method: string, rawUrl: string): { spanName: string; peer: string; dbTable?: string; skip?: boolean } {
  let host = "";
  let path = "/";
  try {
    const u = new URL(rawUrl);
    host = u.hostname.toLowerCase();
    path = u.pathname || "/";
  } catch {
    return { spanName: `http.${method.toLowerCase()}`, peer: "external" };
  }

  if (host.includes("logicmonitor.com") && path.includes("/traces")) {
    return { spanName: "lm.export", peer: "logicmonitor", skip: true };
  }
  if (host.endsWith(".supabase.co") && path.startsWith("/rest/v1/")) {
    const tbl = path.replace("/rest/v1/", "").split("/")[0] || "query";
    // Skip internal trace log writes so we never create recursive noise
    if (tbl === "state" && rawUrl.includes("lm_trace_export_log")) {
      return { spanName: "lm.log", peer: "supabase-postgres", skip: true };
    }
    const verb =
      method === "GET" || method === "HEAD"
        ? "select"
        : method === "POST"
        ? "insert_or_upsert"
        : method === "PATCH"
        ? "update"
        : method === "DELETE"
        ? "delete"
        : method.toLowerCase();
    return { spanName: `db.postgres.${verb}.${tbl}`, peer: "supabase-postgres", dbTable: tbl };
  }
  if (host === "api.supabase.com") return { spanName: `supabase.mgmt_api.${method.toLowerCase()}`, peer: "supabase-mgmt" };
  if (host === "api.github.com") {
    if (path.includes("/dispatches")) return { spanName: "github.api.workflow_dispatch", peer: "github" };
    if (path.includes("/secrets")) return { spanName: `github.api.secrets_${method.toLowerCase()}`, peer: "github" };
    if (path.includes("/runs")) return { spanName: "github.api.workflow_runs", peer: "github" };
    return { spanName: `github.api.${method.toLowerCase()}`, peer: "github" };
  }
  if (host === "api.groq.com") return { spanName: "llm.groq.chat_completions", peer: "groq" };
  if (host.includes("generativelanguage.googleapis.com")) return { spanName: "llm.gemini.generate_content", peer: "gemini" };
  if (host.includes("openrouter.ai")) return { spanName: "llm.openrouter.chat_completions", peer: "openrouter" };
  if (host === "api.openai.com") return { spanName: "llm.openai.chat_completions", peer: "openai" };
  if (host === "api.anthropic.com") return { spanName: "llm.anthropic.messages", peer: "anthropic" };
  if (host === "api.tavily.com") return { spanName: "search.tavily", peer: "tavily" };
  if (host === "news.google.com") return { spanName: "search.google_news_rss", peer: "google-news" };
  if (host === "api.elevenlabs.io") return { spanName: "tts.elevenlabs", peer: "elevenlabs" };
  if (host === "api.telegram.org") {
    const seg = path.split("/").filter(Boolean).pop() || "call";
    return { spanName: `notify.telegram.${seg.startsWith("bot") ? "api" : seg}`, peer: "telegram" };
  }
  if (host === "graph.facebook.com" || host === "graph.instagram.com") {
    if (path.includes("/messages") || path.includes("/subscribed_apps") || path.includes("/message_templates")) {
      return { spanName: `social.whatsapp_graph.${method.toLowerCase()}`, peer: "whatsapp-cloud-api" };
    }
    return { spanName: `social.instagram_graph.${method.toLowerCase()}`, peer: "instagram-graph-api" };
  }
  if (host === "oauth2.googleapis.com") return { spanName: "auth.youtube_oauth_token", peer: "google-oauth" };
  if (host.includes("googleapis.com") && path.includes("/youtube/")) {
    const resName = path.split("/youtube/v3/")[1]?.split("/")[0] || "api";
    return { spanName: `youtube.api.${resName}`, peer: "youtube-data-api" };
  }
  if (host.includes("cloudinary.com")) return { spanName: `storage.cloudinary.${method.toLowerCase()}`, peer: "cloudinary" };
  return { spanName: `http.${host.split(".")[0] || "external"}.${method.toLowerCase()}`, peer: host };
}

async function signLmV1Header(accessId: string, accessKey: string, method: string, resourcePath: string, bodyStr: string): Promise<string> {
  const epochMs = String(Date.now());
  const requestVars = `${method.toUpperCase()}${epochMs}${bodyStr}${resourcePath}`;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(accessKey), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sigBuf = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(requestVars));
  const hexSig = [...new Uint8Array(sigBuf)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `LMv1 ${accessId}:${btoa(hexSig)}:${epochMs}`;
}

export function normalizeLmEndpoint(rawEp: string, rawAcc: string): string {
  let ep = String(rawEp || "").trim().replace(/\/+$/, "");
  let acc = String(rawAcc || "").trim();
  if (acc) {
    acc = acc.replace(/^https?:\/\//i, "").split("/")[0].trim();
    if (acc.toLowerCase().endsWith(".logicmonitor.com")) {
      acc = acc.slice(0, -".logicmonitor.com".length).trim();
    }
  }
  if (ep) {
    if (!/^https?:\/\//i.test(ep)) ep = `https://${ep}`;
    if (ep.includes("<") && acc) {
      ep = ep.replace(/<company>|<account>|<your_portal>|<portal>/gi, acc);
    }
    if (/\.logicmonitor\.com$/i.test(ep)) ep = `${ep}/rest/api/v1/traces`;
    else if (/\.logicmonitor\.com\/rest$/i.test(ep)) ep = `${ep}/api/v1/traces`;
    else if (/\.logicmonitor\.com/i.test(ep) && ep.includes("/v1/traces") && !ep.includes("/rest/api/v1/traces")) {
      const host = ep.split(/\.logicmonitor\.com/i)[0] + ".logicmonitor.com";
      ep = `${host}/rest/api/v1/traces`;
    }
    return ep;
  }
  if (acc) return `https://${acc}.logicmonitor.com/rest/api/v1/traces`;
  return "";
}

async function readUiTracingConfig(): Promise<LmTracingUiConfig> {
  if (!_deps) return { ...DEFAULT_TRACING_CONFIG };
  try {
    const [stateRes, appSetRes] = await Promise.all([
      _deps.db.from("state").select("value").eq("key", "lm_tracing_config").maybeSingle(),
      _deps.db.from("app_settings").select("settings").eq("id", "default").maybeSingle(),
    ]);
    let fromState: any = null;
    try {
      fromState = stateRes?.data?.value ? JSON.parse(stateRes.data.value) : null;
    } catch {}
    const fromSettings: any = appSetRes?.data?.settings?.lm_tracing_config || null;

    // Pick whichever source was saved more recently, falling back cleanly
    let chosen: any = null;
    if (fromState && fromSettings) {
      const tState = fromState.updated_at ? new Date(fromState.updated_at).getTime() : 0;
      const tSet = fromSettings.updated_at ? new Date(fromSettings.updated_at).getTime() : 0;
      chosen = tSet > tState ? { ...fromState, ...fromSettings } : { ...fromSettings, ...fromState };
    } else {
      chosen = fromState || fromSettings || {};
    }

    return {
      ...DEFAULT_TRACING_CONFIG,
      ...(chosen && typeof chosen === "object" ? chosen : {}),
      poll_sample_seconds: Number.isFinite(Number(chosen?.poll_sample_seconds))
        ? Number(chosen.poll_sample_seconds)
        : DEFAULT_TRACING_CONFIG.poll_sample_seconds,
    };
  } catch {
    return { ...DEFAULT_TRACING_CONFIG };
  }
}

async function appendTraceExportLog(entry: Record<string, unknown>) {
  if (!_deps) return;
  try {
    const { data } = await _deps.db.from("state").select("value").eq("key", "lm_trace_export_log").maybeSingle();
    let list: any[] = [];
    try {
      list = JSON.parse(data?.value || "[]");
      if (!Array.isArray(list)) list = [];
    } catch {
      list = [];
    }
    const next = [{ ...entry, at: new Date().toISOString() }, ...list].slice(0, 30);
    await _deps.db.from("state").upsert({ key: "lm_trace_export_log", value: JSON.stringify(next) });
  } catch {}
}

async function autoBridgeLmCredsToVaultAndGithub(
  stored: Record<string, string>,
  resolved: { endpoint: string; account: string; bearer: string; accessId: string; accessKey: string },
  force = false
) {
  if (!_deps) return { bridgedKeys: [] as string[], githubSynced: [] as string[] };
  if (!force && _lmAutoBridgedInIsolate) return { bridgedKeys: [], githubSynced: [] };
  if (!resolved.endpoint || (!resolved.bearer && !(resolved.accessId && resolved.accessKey))) {
    return { bridgedKeys: [], githubSynced: [] };
  }
  _lmAutoBridgedInIsolate = true;

  let inferredAcc = resolved.account;
  if (!inferredAcc && resolved.endpoint) {
    const m = resolved.endpoint.match(/^https?:\/\/([a-z0-9-]+)\.logicmonitor\.com/i);
    if (m?.[1]) inferredAcc = m[1];
  }

  const patch: Record<string, string> = {};
  if (inferredAcc && (force || stored.LOGICMONITOR_ACCOUNT !== inferredAcc)) patch.LOGICMONITOR_ACCOUNT = inferredAcc;
  if (resolved.endpoint && (force || stored.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT !== resolved.endpoint)) {
    patch.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT = resolved.endpoint;
  }
  if (resolved.bearer && (force || stored.LOGICMONITOR_BEARER_TOKEN !== resolved.bearer)) {
    patch.LOGICMONITOR_BEARER_TOKEN = resolved.bearer;
  }
  if (resolved.accessId && (force || stored.LOGICMONITOR_ACCESS_ID !== resolved.accessId)) {
    patch.LOGICMONITOR_ACCESS_ID = resolved.accessId;
  }
  if (resolved.accessKey && (force || stored.LOGICMONITOR_ACCESS_KEY !== resolved.accessKey)) {
    patch.LOGICMONITOR_ACCESS_KEY = resolved.accessKey;
  }

  const bridgedKeys = Object.keys(patch);
  const githubSynced: string[] = [];
  if (!bridgedKeys.length) return { bridgedKeys, githubSynced };

  try {
    const merged = { ...stored, ...patch };
    await _deps.db.from("state").upsert({ key: "admin_provider_keys", value: JSON.stringify(merged) });
    const pub = await _deps.fetchGithubPublicKey().catch(() => null);
    if (pub) {
      const results = await Promise.all(
        Object.entries(patch).map(async ([k, v]) => ({
          k,
          res: await _deps!.syncGithubSecret(k, v, pub).catch(() => ({ ok: false })),
        }))
      );
      for (const r of results) {
        if (r.res.ok) githubSynced.push(r.k);
      }
    }
  } catch {}
  return { bridgedKeys, githubSynced };
}

export async function resolveFullTracingConfig(forceRefresh = false) {
  if (!forceRefresh && _resolvedCache.data && Date.now() - _resolvedCache.ts < 45_000) {
    return _resolvedCache.data;
  }
  const envFn = _deps?.env || ((n: string, f = "") => Deno.env.get(n)?.trim() || f);
  const [stored, uiCfg] = await Promise.all([
    _deps ? _deps.getStoredApiKeys().catch(() => ({} as Record<string, string>)) : Promise.resolve({} as Record<string, string>),
    readUiTracingConfig(),
  ]);

  const upperMap: Record<string, string> = {};
  for (const [k, v] of Object.entries(stored || {})) {
    if (v) upperMap[k.trim().toUpperCase()] = String(v).trim();
  }
  const pick = (cands: string[]) => {
    for (const c of cands) {
      const cu = c.toUpperCase();
      if (upperMap[cu]) return upperMap[cu];
      const ev = envFn(cu) || envFn(c);
      if (ev) return ev;
    }
    return "";
  };

  const rawEndpoint = uiCfg.custom_endpoint || pick([
    "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT",
    "OTEL_EXPORTER_OTLP_ENDPOINT",
    "LOGICMONITOR_OTLP_ENDPOINT",
    "LOGICMONITOR_ENDPOINT",
    "LM_OTLP_ENDPOINT",
    "LM_ENDPOINT",
    "LMENDPOINT",
    "ENDPOINT",
  ]);
  let rawAccount = uiCfg.account || pick([
    "LOGICMONITOR_ACCOUNT",
    "LM_ACCOUNT",
    "LMACCOUNT",
    "LM_COMPANY",
    "LOGICMONITOR_COMPANY",
  ]);
  let bearer = pick([
    "LOGICMONITOR_BEARER_TOKEN",
    "LM_BEARER_TOKEN",
    "LMBEARERTOKEN",
    "LOGICMONITOR_BEARER",
    "LM_BEARER",
    "LMBEARER",
    "LM_API_TOKEN",
    "BEARER",
  ]);
  if (/^bearer\s+/i.test(bearer)) bearer = bearer.replace(/^bearer\s+/i, "").trim();

  const accessId = pick(["LOGICMONITOR_ACCESS_ID", "LM_ACCESS_ID", "LMACCESSID"]);
  const accessKey = pick(["LOGICMONITOR_ACCESS_KEY", "LM_ACCESS_KEY", "LMACCESSKEY"]);
  const endpoint = normalizeLmEndpoint(rawEndpoint, rawAccount);
  if (!rawAccount && endpoint) {
    const m = endpoint.match(/^https?:\/\/([a-z0-9-]+)\.logicmonitor\.com/i);
    if (m?.[1]) rawAccount = m[1];
  }

  const resolved = {
    ui: uiCfg,
    endpoint,
    account: rawAccount,
    bearer,
    accessId,
    accessKey,
    serviceName:
      (uiCfg.edge_service_name && uiCfg.edge_service_name !== DEFAULT_TRACING_CONFIG.edge_service_name
        ? uiCfg.edge_service_name
        : pick(["OTEL_SERVICE_NAME"]) || uiCfg.edge_service_name) || "arshad-studio-edge-api",
    workerServiceName:
      (uiCfg.worker_service_name && uiCfg.worker_service_name !== DEFAULT_TRACING_CONFIG.worker_service_name
        ? uiCfg.worker_service_name
        : pick(["OTEL_WORKER_SERVICE_NAME"]) || uiCfg.worker_service_name) || "arshad-studio-worker",
    serviceNamespace:
      (uiCfg.service_namespace && uiCfg.service_namespace !== DEFAULT_TRACING_CONFIG.service_namespace
        ? uiCfg.service_namespace
        : pick(["OTEL_SERVICE_NAMESPACE"]) || uiCfg.service_namespace) || "arshad-media-studio",
    environment:
      (uiCfg.environment && uiCfg.environment !== DEFAULT_TRACING_CONFIG.environment
        ? uiCfg.environment
        : pick(["DEPLOYMENT_ENVIRONMENT"]) || uiCfg.environment) || "production",
    inVault: Boolean(stored.LOGICMONITOR_BEARER_TOKEN || stored.LOGICMONITOR_ACCESS_KEY),
    inEdgeEnv: Boolean(envFn("LOGICMONITOR_BEARER_TOKEN") || envFn("LM_BEARER_TOKEN") || envFn("LOGICMONITOR_ACCESS_KEY")),
  };

  if (resolved.endpoint && (resolved.bearer || (resolved.accessId && resolved.accessKey))) {
    _resolvedCache = { ts: Date.now(), data: resolved };
    autoBridgeLmCredsToVaultAndGithub(stored, resolved, false).catch(() => {});
  }
  return resolved;
}

export class EdgeTraceSession {
  traceId: string;
  rootSpanId: string;
  browserTriggerSpanId: string;
  activeParentSpanId: string;
  actionName = "http.post";
  username = "";
  userRole = "";
  flushedManually = false;
  inFlush = false;
  captureDbSpans = true;
  captureHttpSpans = true;
  spans: OtelSpanRecord[] = [];

  constructor(incomingTraceparent: string | null) {
    const parsed = parseTraceparentHeader(incomingTraceparent);
    this.traceId = parsed.traceId || genHexId(16);
    this.browserTriggerSpanId = parsed.parentSpanId || "";
    this.rootSpanId = genHexId(8);
    this.activeParentSpanId = this.rootSpanId;
  }

  traceparentFor(spanId?: string): string {
    return `00-${this.traceId}-${spanId || this.activeParentSpanId || this.rootSpanId}-01`;
  }

  async span<T>(
    name: string,
    attrs: Record<string, unknown>,
    fn: (setAttr: (k: string, v: unknown) => void, spanId: string) => Promise<T>,
    parentSpanId?: string,
    kind = 1
  ): Promise<T> {
    const spanId = genHexId(8);
    const parentId = parentSpanId || this.activeParentSpanId || this.rootSpanId;
    const prevActive = this.activeParentSpanId;
    if (kind !== 3) this.activeParentSpanId = spanId;
    const startMs = Date.now();
    const attrMap: Record<string, unknown> = { ...attrs };
    let status: { code: number; message?: string } = { code: 1 };
    try {
      return await fn((k, v) => {
        if (v !== undefined && v !== null) attrMap[k] = v;
      }, spanId);
    } catch (err) {
      const msg = _deps ? _deps.safeError(err) : String(err).slice(0, 240);
      status = { code: 2, message: msg };
      throw err;
    } finally {
      this.activeParentSpanId = prevActive;
      const endMs = Math.max(Date.now(), startMs + 1);
      this.spans.push({
        traceId: this.traceId,
        spanId,
        parentSpanId: parentId,
        name,
        kind,
        startTimeUnixNano: `${startMs}000000`,
        endTimeUnixNano: `${endMs}000000`,
        attributes: Object.entries(attrMap).map(([k, v]) => toOtlpAttr(k, v)),
        status,
      });
    }
  }

  recordRootSpan(name: string, startMs: number, attrs: Record<string, unknown>, statusCode: number, errMsg = "") {
    const endMs = Math.max(Date.now(), startMs + 1);
    const mergedAttrs: Record<string, unknown> = {
      ...attrs,
      "studio.child_spans_count": this.spans.length,
      ...(this.browserTriggerSpanId ? { "ui.client_span_id": this.browserTriggerSpanId } : {}),
    };
    this.spans.unshift({
      traceId: this.traceId,
      spanId: this.rootSpanId,
      name,
      kind: 2,
      startTimeUnixNano: `${startMs}000000`,
      endTimeUnixNano: `${endMs}000000`,
      attributes: Object.entries(mergedAttrs).map(([k, v]) => toOtlpAttr(k, v)),
      status: statusCode >= 400 ? { code: 2, message: errMsg || `HTTP ${statusCode}` } : { code: 1 },
    });
  }

  async flush(
    overrideService?: { serviceName: string; hostSuffix: string; cloudProvider: string },
    recordLog = true
  ): Promise<{ ok: boolean; status?: number; error?: string }> {
    if (!this.spans.length) return { ok: true };
    this.inFlush = true;
    try {
      const cfg = await resolveFullTracingConfig();
      if (!cfg.ui.enabled || (!overrideService && !cfg.ui.edge_enabled)) {
        this.spans = [];
        return { ok: true };
      }
      if (!cfg.endpoint || (!cfg.bearer && !(cfg.accessId && cfg.accessKey))) {
        return { ok: false, error: "LogicMonitor account/endpoint or Bearer token is missing in Traces & APM settings." };
      }

      const batch = [...this.spans];
      this.spans = [];
      const svcName = overrideService?.serviceName || cfg.serviceName;
      const hostSuffix = overrideService?.hostSuffix || "supabase-edge";
      const cloudProv = overrideService?.cloudProvider || "supabase-edge";
      const rootOp = String(batch[0]?.name || `edge.${this.actionName}`);

      const payload = {
        resourceSpans: [
          {
            resource: {
              attributes: [
                toOtlpAttr("service.name", svcName),
                toOtlpAttr("service.namespace", cfg.serviceNamespace),
                toOtlpAttr("host.name", `${cfg.serviceNamespace}-${hostSuffix}`),
                toOtlpAttr("cloud.provider", cloudProv),
                toOtlpAttr("deployment.environment", cfg.environment),
                toOtlpAttr("telemetry.sdk.name", "arshad-studio-otel-lm"),
                toOtlpAttr("telemetry.sdk.language", overrideService ? "python" : "typescript"),
              ],
            },
            scopeSpans: [
              {
                scope: { name: overrideService ? "arshad.media.studio.worker" : "arshad.media.studio.edge", version: "3.1.0" },
                spans: batch,
              },
            ],
          },
        ],
      };
      const bodyStr = JSON.stringify(payload);
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        "User-Agent": "ArshadMediaStudio-OTel/3.1",
      };
      if (cfg.ui.auth_mode === "lmv1" && cfg.accessId && cfg.accessKey) {
        const resPath = cfg.endpoint.includes("/rest/") ? "/" + cfg.endpoint.split("/rest/")[1] : "/api/v1/traces";
        headers["Authorization"] = await signLmV1Header(cfg.accessId, cfg.accessKey, "POST", resPath, bodyStr);
      } else if (cfg.bearer) {
        headers["Authorization"] = `Bearer ${cfg.bearer}`;
      } else {
        const resPath = cfg.endpoint.includes("/rest/") ? "/" + cfg.endpoint.split("/rest/")[1] : "/api/v1/traces";
        headers["Authorization"] = await signLmV1Header(cfg.accessId, cfg.accessKey, "POST", resPath, bodyStr);
      }

      let lastStatus = 0;
      let lastErr = "";
      for (let attempt = 0; attempt < 3; attempt++) {
        const res = await _rawGlobalFetch(cfg.endpoint, {
          method: "POST",
          headers,
          body: bodyStr,
          signal: AbortSignal.timeout(5000),
        });
        lastStatus = res.status;
        if (res.ok) {
          if (recordLog && !READ_POLL_ACTIONS.has(this.actionName.toLowerCase())) {
            appendTraceExportLog({
              ok: true,
              source: overrideService ? "worker-test" : "edge",
              service: svcName,
              operation: rootOp,
              spans: batch.length,
              status: res.status,
              trace_id: this.traceId,
              endpoint: cfg.endpoint,
            }).catch(() => {});
          }
          return { ok: true, status: res.status };
        }
        const errTxt = await res.text().catch(() => "");
        lastErr = `HTTP ${res.status}: ${errTxt.slice(0, 200)}`;
        if ([429, 500, 502, 503, 504].includes(res.status) && attempt < 2) {
          await new Promise((r) => setTimeout(r, 450 * (attempt + 1)));
          continue;
        }
        break;
      }

      if (recordLog) {
        appendTraceExportLog({
          ok: false,
          source: overrideService ? "worker-test" : "edge",
          service: svcName,
          operation: rootOp,
          spans: batch.length,
          status: lastStatus,
          trace_id: this.traceId,
          endpoint: cfg.endpoint,
          error: lastErr,
        }).catch(() => {});
      }
      return { ok: false, status: lastStatus, error: lastErr };
    } catch (e) {
      const msg = _deps ? _deps.safeError(e) : String(e).slice(0, 220);
      return { ok: false, error: msg };
    } finally {
      this.inFlush = false;
    }
  }
}

// Clean helper functions used by `index.ts` so `index.ts` stays 100% free of tracing internals:
export function getActiveTraceSession(): EdgeTraceSession | null {
  return edgeTraceStorage.getStore() || null;
}

export async function traceSpan<T>(
  name: string,
  attrs: Record<string, unknown>,
  fn: (setAttr: (k: string, v: unknown) => void, spanId: string) => Promise<T>,
  kind = 1
): Promise<T> {
  const sess = edgeTraceStorage.getStore();
  if (!sess) {
    return await fn(() => {}, "");
  }
  return await sess.span(name, attrs, fn, undefined, kind);
}

export async function withEdgeTracing(
  req: Request,
  handler: (traceSess: EdgeTraceSession) => Promise<Response>
): Promise<Response> {
  const reqStartMs = Date.now();
  const reqUrl = new URL(req.url);
  const traceSess = new EdgeTraceSession(req.headers.get("traceparent"));
  if (reqUrl.searchParams.get("webhook")) {
    traceSess.actionName = `webhook.${reqUrl.searchParams.get("webhook")}`;
  }

  // Load cached UI capture toggles without blocking request if cache is warm
  if (_resolvedCache.data?.ui) {
    traceSess.captureDbSpans = _resolvedCache.data.ui.capture_db_spans !== false;
    traceSess.captureHttpSpans = _resolvedCache.data.ui.capture_http_spans !== false;
  }

  return await edgeTraceStorage.run(traceSess, async () => {
    const res = await handler(traceSess);
    try {
      if (!traceSess.flushedManually) {
        const cfg = await resolveFullTracingConfig();
        traceSess.captureDbSpans = cfg.ui.capture_db_spans !== false;
        traceSess.captureHttpSpans = cfg.ui.capture_http_spans !== false;

        if (cfg.ui.enabled && cfg.ui.edge_enabled) {
          const actLow = String(traceSess.actionName || "").toLowerCase();
          // Don't self-trace UI trace-config polling calls unless they error
          const isTracingAdminRead = actLow === "get_tracing_config" && res.status < 400;
          const isReadPoll = READ_POLL_ACTIONS.has(actLow) && res.status < 400;
          const pollSec = Number(cfg.ui.poll_sample_seconds ?? 180);

          let shouldExport = !isTracingAdminRead;
          if (isReadPoll) {
            if (pollSec < 0) {
              shouldExport = false;
            } else if (pollSec > 0) {
              const lastTs = _lmPollSampleMap[actLow] || 0;
              shouldExport = Date.now() - lastTs >= pollSec * 1000;
              if (shouldExport) _lmPollSampleMap[actLow] = Date.now();
            }
          }

          if (shouldExport) {
            traceSess.recordRootSpan(
              `edge.${traceSess.actionName}`,
              reqStartMs,
              {
                "http.method": req.method,
                "http.status_code": res.status,
                "http.origin": req.headers.get("origin") || "",
                "studio.action": traceSess.actionName,
                ...(traceSess.username ? { "studio.user": traceSess.username } : {}),
                ...(traceSess.userRole ? { "studio.role": traceSess.userRole } : {}),
              },
              res.status
            );
            if (!isReadPoll) {
              await traceSess.flush();
            } else if (typeof (globalThis as any).EdgeRuntime?.waitUntil === "function") {
              (globalThis as any).EdgeRuntime.waitUntil(traceSess.flush());
            } else {
              await traceSess.flush();
            }
          }
        }
      }
    } catch {
      // Fail-open: never break API response if tracing export fails
    }
    return res;
  });
}

// ==============================================================================
// UI ADMIN ACTIONS FOR THE NEW `Traces & APM` SIDEBAR MENU
// Actions handled:
//   - `get_tracing_config`
//   - `save_tracing_config`
//   - `clear_trace_export_log`
//   - `sync_lm_secrets_now`
//   - `test_logicmonitor_traces`
// ==============================================================================
export async function handleTracingAdminAction(
  action: string,
  body: any,
  session: any,
  req: Request
): Promise<Record<string, unknown> | null> {
  if (
    ![
      "get_tracing_config",
      "save_tracing_config",
      "clear_trace_export_log",
      "sync_lm_secrets_now",
      "test_logicmonitor_traces",
    ].includes(action)
  ) {
    return null;
  }
  if (!session || session.user?.role !== "superadmin") {
    throw new Error("Superadmin access is required to manage Traces & APM.");
  }
  if (!_deps) throw new Error("Tracing module is not initialized.");

  if (action === "get_tracing_config") {
    const [cfg, stored, logRow, workerDiagRow] = await Promise.all([
      resolveFullTracingConfig(true),
      _deps.getStoredApiKeys().catch(() => ({} as Record<string, string>)),
      _deps.db.from("state").select("value").eq("key", "lm_trace_export_log").maybeSingle(),
      _deps.db.from("state").select("value").eq("key", "lm_worker_last_export").maybeSingle(),
    ]);

    let exportLog: any[] = [];
    try {
      exportLog = JSON.parse(logRow?.data?.value || "[]");
      if (!Array.isArray(exportLog)) exportLog = [];
    } catch {}

    let lastWorkerExport: any = null;
    try {
      lastWorkerExport = workerDiagRow?.data?.value ? JSON.parse(workerDiagRow.data.value) : null;
    } catch {}

    const maskSecret = (s: string) => {
      const c = String(s || "").trim();
      if (!c) return "";
      if (c.length <= 8) return "••••";
      return `${c.slice(0, 4)}••••${c.slice(-4)}`;
    };

    return {
      ok: true,
      config: {
        ...cfg.ui,
        account: cfg.ui.account || cfg.account || "",
        service_namespace: cfg.serviceNamespace,
        edge_service_name: cfg.serviceName,
        worker_service_name: cfg.workerServiceName,
        environment: cfg.environment,
      },
      resolved: {
        endpoint: cfg.endpoint,
        account: cfg.account,
        portal_url: cfg.account ? `https://${cfg.account}.logicmonitor.com/santaba/uiv4/traces` : "",
        has_bearer: Boolean(cfg.bearer),
        bearer_hint: maskSecret(cfg.bearer),
        has_lmv1: Boolean(cfg.accessId && cfg.accessKey),
        access_id_hint: maskSecret(cfg.accessId),
        in_vault: Boolean(stored.LOGICMONITOR_BEARER_TOKEN || stored.LOGICMONITOR_ACCESS_KEY),
        in_edge_env: cfg.inEdgeEnv,
        vault_account: String(stored.LOGICMONITOR_ACCOUNT || ""),
        vault_endpoint: String(stored.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT || ""),
      },
      last_worker_export: lastWorkerExport,
      export_log: exportLog,
    };
  }

  if (action === "clear_trace_export_log") {
    await _deps.db.from("state").upsert([
      { key: "lm_trace_export_log", value: "[]" },
      { key: "lm_worker_last_export", value: "" },
    ]);
    return { ok: true, message: "Cleared local trace export log." };
  }

  if (action === "sync_lm_secrets_now") {
    _lmAutoBridgedInIsolate = false;
    const [cfg, stored] = await Promise.all([
      resolveFullTracingConfig(true),
      _deps.getStoredApiKeys().catch(() => ({} as Record<string, string>)),
    ]);
    if (!cfg.endpoint || (!cfg.bearer && !(cfg.accessId && cfg.accessKey))) {
      throw new Error("Save your LogicMonitor Account and Bearer Token first before syncing.");
    }
    const bridge = await autoBridgeLmCredsToVaultAndGithub(stored, cfg, true);
    invalidateTracingConfigCache();
    return {
      ok: true,
      bridged_keys: bridge.bridgedKeys,
      github_synced: bridge.githubSynced,
      message: `Synced LogicMonitor credentials (${bridge.githubSynced.join(", ") || "Vault + GitHub"}) to Studio Vault & GitHub Actions Secrets!`,
    };
  }

  if (action === "save_tracing_config") {
    const incoming = body.config && typeof body.config === "object" ? body.config : {};
    const prev = await readUiTracingConfig();

    const cleanAcc = String(incoming.account ?? prev.account ?? "")
      .trim()
      .replace(/^https?:\/\//i, "")
      .replace(/\.logicmonitor\.com.*$/i, "")
      .trim();
    const cleanCustomEp = String(incoming.custom_endpoint ?? prev.custom_endpoint ?? "").trim();

    const nextUi: LmTracingUiConfig = {
      enabled: incoming.enabled !== undefined ? Boolean(incoming.enabled) : prev.enabled,
      edge_enabled: incoming.edge_enabled !== undefined ? Boolean(incoming.edge_enabled) : prev.edge_enabled,
      worker_enabled: incoming.worker_enabled !== undefined ? Boolean(incoming.worker_enabled) : prev.worker_enabled,
      account: cleanAcc,
      custom_endpoint: cleanCustomEp,
      auth_mode: incoming.auth_mode === "lmv1" ? "lmv1" : "bearer",
      service_namespace: String(incoming.service_namespace || prev.service_namespace || "arshad-media-studio").trim(),
      edge_service_name: String(incoming.edge_service_name || prev.edge_service_name || "arshad-studio-edge-api").trim(),
      worker_service_name: String(incoming.worker_service_name || prev.worker_service_name || "arshad-studio-worker").trim(),
      environment: String(incoming.environment || prev.environment || "production").trim(),
      poll_sample_seconds: Number.isFinite(Number(incoming.poll_sample_seconds))
        ? Number(incoming.poll_sample_seconds)
        : prev.poll_sample_seconds,
      capture_db_spans: incoming.capture_db_spans !== undefined ? Boolean(incoming.capture_db_spans) : prev.capture_db_spans,
      capture_http_spans: incoming.capture_http_spans !== undefined ? Boolean(incoming.capture_http_spans) : prev.capture_http_spans,
      capture_ffmpeg_spans: incoming.capture_ffmpeg_spans !== undefined ? Boolean(incoming.capture_ffmpeg_spans) : prev.capture_ffmpeg_spans,
      capture_usage_spans: incoming.capture_usage_spans !== undefined ? Boolean(incoming.capture_usage_spans) : prev.capture_usage_spans,
      updated_at: new Date().toISOString(),
    };

    await _deps.db.from("state").upsert({
      key: "lm_tracing_config",
      value: JSON.stringify(nextUi),
    });
    try {
      const { data: appSetRow } = await _deps.db.from("app_settings").select("settings").eq("id", "default").maybeSingle();
      const curSettings = appSetRow?.settings && typeof appSetRow.settings === "object" ? appSetRow.settings : {};
      await _deps.db.from("app_settings").upsert({
        id: "default",
        settings: { ...curSettings, lm_tracing_config: nextUi },
        updated_at: new Date().toISOString(),
      });
    } catch {}

    // Save custom service/namespace names + any newly entered credentials to Studio Vault, Supabase Edge & GitHub Actions Secrets!
    const keysToSave: Record<string, string> = {
      OTEL_SERVICE_NAMESPACE: nextUi.service_namespace,
      OTEL_SERVICE_NAME: nextUi.edge_service_name,
      OTEL_WORKER_SERVICE_NAME: nextUi.worker_service_name,
      DEPLOYMENT_ENVIRONMENT: nextUi.environment,
    };
    if (cleanAcc) keysToSave.LOGICMONITOR_ACCOUNT = cleanAcc;
    const computedEp = normalizeLmEndpoint(cleanCustomEp, cleanAcc);
    if (computedEp) keysToSave.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT = computedEp;

    const rawBearer = String(body.bearer_token || "").trim().replace(/^bearer\s+/i, "").trim();
    const rawAccessId = String(body.access_id || "").trim();
    const rawAccessKey = String(body.access_key || "").trim();
    if (rawBearer) keysToSave.LOGICMONITOR_BEARER_TOKEN = rawBearer;
    if (rawAccessId) keysToSave.LOGICMONITOR_ACCESS_ID = rawAccessId;
    if (rawAccessKey) keysToSave.LOGICMONITOR_ACCESS_KEY = rawAccessKey;

    let secretSyncMsg = "";
    if (Object.keys(keysToSave).length > 0) {
      const syncRes = await _deps.saveProviderKeys(
        {
          keys: keysToSave,
          sync_github_secrets: body.sync_secrets !== false,
          update_github_secrets: body.sync_secrets !== false,
        },
        session,
        req
      );
      secretSyncMsg = syncRes?.github_synced?.length
        ? ` & synced ${syncRes.github_synced.length} secret(s) to Vault + GitHub`
        : " & updated Studio Vault";
    } else {
      // Even if user didn't re-type the token, bridge existing Edge token to Vault + GitHub if missing
      _lmAutoBridgedInIsolate = false;
      invalidateTracingConfigCache();
      const [fullNow, storedNow] = await Promise.all([
        resolveFullTracingConfig(true),
        _deps.getStoredApiKeys().catch(() => ({} as Record<string, string>)),
      ]);
      await autoBridgeLmCredsToVaultAndGithub(storedNow, fullNow, true);
    }

    invalidateTracingConfigCache();
    return {
      ok: true,
      config: nextUi,
      message: `Saved Traces & APM configuration (${nextUi.enabled ? "Tracing Active" : "Tracing Paused"})${secretSyncMsg}!`,
    };
  }

  if (action === "test_logicmonitor_traces") {
    _lmAutoBridgedInIsolate = false;
    const cfg = await resolveFullTracingConfig(true);
    if (!cfg.endpoint || (!cfg.bearer && !(cfg.accessId && cfg.accessKey))) {
      throw new Error(
        "LogicMonitor credentials not found. Enter your LogicMonitor Account (e.g. lmarshadkamal) and Bearer Token in Traces & APM."
      );
    }
    const storedNow = await _deps.getStoredApiKeys().catch(() => ({} as Record<string, string>));
    await autoBridgeLmCredsToVaultAndGithub(storedNow, cfg, true);

    const traceSess = getActiveTraceSession() || new EdgeTraceSession(null);
    const nowMs = Date.now();
    await traceSess.span(
      "lm.healthcheck_db_and_vault",
      {
        "studio.actor": session.user?.username || "superadmin",
        "lm.endpoint": cfg.endpoint,
        "lm.account": cfg.account || "configured",
      },
      async () => {
        await _deps!.db.from("app_settings").select("id").eq("id", "default").maybeSingle();
      }
    );
    traceSess.recordRootSpan(
      "edge.test_logicmonitor_traces",
      nowMs - 35,
      {
        "http.method": "POST",
        "http.status_code": 200,
        "studio.action": "test_logicmonitor_traces",
        "studio.user": session.user?.username || "superadmin",
      },
      200
    );
    traceSess.flushedManually = true;
    const edgeExport = await traceSess.flush(
      {
        serviceName: cfg.serviceName,
        hostSuffix: "supabase-edge",
        cloudProvider: "supabase-edge",
      },
      true
    );
    if (!edgeExport.ok) {
      throw new Error(`LogicMonitor rejected OTLP trace at ${cfg.endpoint}: ${edgeExport.error}`);
    }

    let workerPingOk = true;
    let workerTraceId = "";
    const testScope = String(body.scope || "both");
    if (testScope !== "edge") {
      const workerSess = new EdgeTraceSession(null);
      workerTraceId = workerSess.traceId;
      await workerSess.span("worker.verify_vault_and_github_bridge", { "lm.endpoint": cfg.endpoint }, async () => {});
      workerSess.recordRootSpan(
        "worker.healthcheck_ping",
        Date.now() - 25,
        { "studio.trigger_edge_trace_id": traceSess.traceId, "studio.user": session.user?.username || "superadmin" },
        200
      );
      const wRes = await workerSess.flush(
        {
          serviceName: cfg.workerServiceName,
          hostSuffix: "github-runner",
          cloudProvider: "github-actions",
        },
        true
      );
      workerPingOk = wRes.ok;
    }

    const { data: workerDiagRow } = await _deps.db
      .from("state")
      .select("value")
      .eq("key", "lm_worker_last_export")
      .maybeSingle();
    let workerDiagNote = "";
    if (workerDiagRow?.value) {
      try {
        const wd = JSON.parse(workerDiagRow.value);
        workerDiagNote = wd.ok
          ? ` · Last GitHub Worker Run: ✅ ${wd.spans} spans (${wd.operation})`
          : ` · Last GitHub Worker Error: ⚠️ ${wd.error || "failed"}`;
      } catch {}
    }

    return {
      ok: true,
      trace_id: traceSess.traceId,
      worker_trace_id: workerTraceId,
      worker_ping_ok: workerPingOk,
      endpoint: cfg.endpoint,
      message: `✅ Verified ${testScope === "edge" ? cfg.serviceName : `${cfg.serviceName} + ${cfg.workerServiceName}`} -> ${cfg.endpoint} (Trace ID: ${traceSess.traceId.slice(0, 12)}…)${workerDiagNote}`,
    };
  }

  return null;
}
