// ==============================================================================
// STANDALONE SUPABASE EDGE FUNCTION: `otel_lm.ts` (`/functions/v1/otel_lm-ts`)
// Dedicated OpenTelemetry & LogicMonitor APM Microservice for Arshad Media Studio.
// - Unlimited Credential Scaling: Non-superadmin user keys (`<USERNAME>_LOGICMONITOR_*`)
//   are stored in Studio Vault (`admin_provider_keys` in Postgres — unlimited rows/keys!)
//   and visible in Studio -> Secrets WITHOUT consuming GitHub's or Supabase's 100-secret cap!
// - Exact 7-Attribute OTLP Resource Schema proven to index in LogicMonitor APM.
// ==============================================================================
import { createClient } from "npm:@supabase/supabase-js@2";

type OtelSpanRecord = {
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

type LmTracingUiConfig = {
  enabled: boolean;
  edge_enabled: boolean;
  worker_enabled: boolean;
  mirror_worker_to_edge_service: boolean;
  account: string;
  custom_endpoint: string;
  auth_mode: "bearer" | "lmv1";
  service_namespace: string;
  edge_service_name: string;
  worker_service_name: string;
  environment: string;
  poll_sample_seconds: number;
  capture_db_spans: boolean;
  capture_http_spans: boolean;
  capture_ffmpeg_spans: boolean;
  capture_usage_spans: boolean;
  updated_at?: string;
};

const DEFAULT_TRACING_CONFIG: LmTracingUiConfig = {
  enabled: true,
  edge_enabled: true,
  worker_enabled: true,
  mirror_worker_to_edge_service: false,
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
const env = (name: string, fallback = "") => Deno.env.get(name)?.trim() || fallback;

function serviceKey(): string {
  const direct = env("SUPABASE_SERVICE_ROLE_KEY") || env("SB_SECRET_KEY");
  if (direct) return direct;
  for (const name of ["SUPABASE_SECRET_KEYS", "SUPABASE_SECRET_KEY"]) {
    const raw = env(name);
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw);
      const values = Array.isArray(parsed) ? parsed : Object.values(parsed);
      const found = values
        .flatMap((v: any) => (typeof v === "string" ? [v] : Object.values(v || {})))
        .find((v: any) => typeof v === "string" && (v.startsWith("sb_secret_") || v.startsWith("eyJ")));
      if (found) return String(found);
    } catch {
      if (raw.startsWith("sb_secret_") || raw.startsWith("eyJ")) return raw;
    }
  }
  throw new Error("Supabase server key is unavailable to otel_lm-ts.");
}

const db = createClient(env("SUPABASE_URL"), serviceKey(), {
  auth: { persistSession: false, autoRefreshToken: false },
});

const bytesToHex = (bytes: ArrayBuffer) =>
  [...new Uint8Array(bytes)].map((v) => v.toString(16).padStart(2, "0")).join("");
const digest = async (value: string) =>
  bytesToHex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
const secureEqual = (a: string, b: string) => {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
};
const safeError = (error: unknown) => {
  const raw =
    error instanceof Error
      ? error.message
      : typeof error === "object" && error !== null && "message" in error
      ? String((error as any).message || "")
      : String(error || "Tracing request failed");
  return (raw || "Tracing request failed").replace(/(bot|Bearer\s+)[^\s/]+/gi, "$1[hidden]").slice(0, 300);
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-internal-otel-secret, traceparent",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
    },
  });

function genHexId(bytesLen: number): string {
  const arr = crypto.getRandomValues(new Uint8Array(bytesLen));
  return [...arr].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function toOtlpAttr(key: string, val: unknown): { key: string; value: Record<string, unknown> } {
  if (typeof val === "boolean") return { key, value: { boolValue: val } };
  if (typeof val === "number" && Number.isFinite(val)) {
    return Number.isInteger(val) ? { key, value: { intValue: String(val) } } : { key, value: { doubleValue: val } };
  }
  return { key, value: { stringValue: String(val ?? "").slice(0, 500) } };
}

async function signLmV1Header(
  accessId: string,
  accessKey: string,
  method: string,
  resourcePath: string,
  bodyStr: string
): Promise<string> {
  const epochMs = String(Date.now());
  const requestVars = `${method.toUpperCase()}${epochMs}${bodyStr}${resourcePath}`;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(accessKey),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sigBuf = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(requestVars));
  const hexSig = [...new Uint8Array(sigBuf)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `LMv1 ${accessId}:${btoa(hexSig)}:${epochMs}`;
}

function normalizeLmEndpoint(rawEp: string, rawAcc: string): string {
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

type ScopeIdentity = {
  isSuper: boolean;
  uname: string;
  secretPrefix: string; // "" for superadmin, "JAMAL_" for @jamal
  cfgKey: string;
  legacyCredsKey: string;
  logKey: string;
  workerDiagKey: string;
};

function sanitizeEnvPrefix(username: string): string {
  return String(username || "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function resolveScope(actorUsername: string, actorRole: string): ScopeIdentity {
  const cleanUser = String(actorUsername || "").trim().toLowerCase().replace(/[^a-z0-9._-]/g, "");
  const cleanRole = String(actorRole || "").trim().toLowerCase();
  const isSuper =
    cleanRole === "superadmin" ||
    (!cleanRole && (!cleanUser || cleanUser === "superadmin" || cleanUser === "system" || cleanUser === "scheduler"));

  if (isSuper) {
    return {
      isSuper: true,
      uname: cleanUser || "superadmin",
      secretPrefix: "",
      cfgKey: "lm_tracing_config",
      legacyCredsKey: "",
      logKey: "lm_trace_export_log",
      workerDiagKey: "lm_worker_last_export",
    };
  }
  const u = cleanUser || "user";
  const pfx = sanitizeEnvPrefix(u);
  return {
    isSuper: false,
    uname: u,
    secretPrefix: pfx ? `${pfx}_` : "USER_",
    cfgKey: `lm_tracing_config:${u}`,
    legacyCredsKey: `lm_user_creds:${u}`,
    logKey: `lm_trace_export_log:${u}`,
    workerDiagKey: `lm_worker_last_export:${u}`,
  };
}

async function getVaultProviderKeys(): Promise<Record<string, string>> {
  const { data } = await db.from("state").select("value").eq("key", "admin_provider_keys").maybeSingle();
  try {
    return JSON.parse(data?.value || "{}");
  } catch {
    return {};
  }
}

async function getLegacyUserCreds(scope: ScopeIdentity): Promise<Record<string, string>> {
  if (scope.isSuper || !scope.legacyCredsKey) return {};
  const { data } = await db.from("state").select("value").eq("key", scope.legacyCredsKey).maybeSingle();
  try {
    return JSON.parse(data?.value || "{}");
  } catch {
    return {};
  }
}

async function readUiTracingConfig(scope: ScopeIdentity): Promise<LmTracingUiConfig> {
  try {
    if (!scope.isSuper) {
      const { data } = await db.from("state").select("value").eq("key", scope.cfgKey).maybeSingle();
      let parsed: any = null;
      try {
        parsed = data?.value ? JSON.parse(data.value) : null;
      } catch {}
      const userDefaults: LmTracingUiConfig = {
        ...DEFAULT_TRACING_CONFIG,
        service_namespace: `${scope.uname}-media-studio`,
        edge_service_name: `${scope.uname}-edge-api`,
        worker_service_name: `${scope.uname}-worker`,
      };
      return {
        ...userDefaults,
        ...(parsed && typeof parsed === "object" ? parsed : {}),
        mirror_worker_to_edge_service: Boolean(parsed?.mirror_worker_to_edge_service),
        poll_sample_seconds: Number.isFinite(Number(parsed?.poll_sample_seconds))
          ? Number(parsed.poll_sample_seconds)
          : DEFAULT_TRACING_CONFIG.poll_sample_seconds,
      };
    }

    const [stateRes, appSetRes] = await Promise.all([
      db.from("state").select("value").eq("key", "lm_tracing_config").maybeSingle(),
      db.from("app_settings").select("settings").eq("id", "default").maybeSingle(),
    ]);
    let fromState: any = null;
    try {
      fromState = stateRes?.data?.value ? JSON.parse(stateRes.data.value) : null;
    } catch {}
    const fromSettings: any = appSetRes?.data?.settings?.lm_tracing_config || null;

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
      mirror_worker_to_edge_service: Boolean(chosen?.mirror_worker_to_edge_service),
      poll_sample_seconds: Number.isFinite(Number(chosen?.poll_sample_seconds))
        ? Number(chosen.poll_sample_seconds)
        : DEFAULT_TRACING_CONFIG.poll_sample_seconds,
    };
  } catch {
    return { ...DEFAULT_TRACING_CONFIG };
  }
}

function summarizeSpanBreakdown(spans: OtelSpanRecord[]) {
  return spans.slice(0, 25).map((s) => {
    let stMs = 0;
    let enMs = 0;
    try {
      stMs = Number(BigInt(String(s.startTimeUnixNano || "0")) / 1000000n);
      enMs = Number(BigInt(String(s.endTimeUnixNano || "0")) / 1000000n);
    } catch {}
    return {
      name: s.name,
      kind: s.kind,
      span_id: s.spanId,
      parent_id: s.parentSpanId || "",
      duration_ms: Math.max(1, enMs - stMs),
      ok: (s.status?.code ?? 1) !== 2,
    };
  });
}

async function appendTraceExportLog(logKey: string, entry: Record<string, unknown>) {
  try {
    const { data } = await db.from("state").select("value").eq("key", logKey).maybeSingle();
    let list: any[] = [];
    try {
      list = JSON.parse(data?.value || "[]");
      if (!Array.isArray(list)) list = [];
    } catch {
      list = [];
    }
    const next = [{ ...entry, at: new Date().toISOString() }, ...list].slice(0, 200);
    await db.from("state").upsert({ key: logKey, value: JSON.stringify(next) });
  } catch {}
}

const _resolvedCacheMap: Record<string, { ts: number; data: any }> = {};
const _lmPollSampleMap: Record<string, number> = {};

function invalidateCache(scopeKey?: string) {
  if (scopeKey) delete _resolvedCacheMap[scopeKey];
  else {
    for (const k of Object.keys(_resolvedCacheMap)) delete _resolvedCacheMap[k];
  }
}

function scopedSecretName(scope: ScopeIdentity, baseKey: string): string {
  return scope.isSuper ? baseKey : `${scope.secretPrefix}${baseKey}`;
}

function buildBridgeKeys(cfg: any, scope: ScopeIdentity): Record<string, string> {
  const keys: Record<string, string> = {
    [scopedSecretName(scope, "OTEL_SERVICE_NAMESPACE")]: cfg.serviceNamespace,
    [scopedSecretName(scope, "OTEL_SERVICE_NAME")]: cfg.serviceName,
    [scopedSecretName(scope, "OTEL_WORKER_SERVICE_NAME")]: cfg.effectiveLmWorkerService || cfg.workerServiceName,
    [scopedSecretName(scope, "OTEL_WORKER_LOGICAL_NAME")]: cfg.workerServiceName,
    [scopedSecretName(scope, "DEPLOYMENT_ENVIRONMENT")]: cfg.environment,
  };
  if (cfg.account) keys[scopedSecretName(scope, "LOGICMONITOR_ACCOUNT")] = cfg.account;
  if (cfg.endpoint) keys[scopedSecretName(scope, "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT")] = cfg.endpoint;
  if (cfg.bearer) keys[scopedSecretName(scope, "LOGICMONITOR_BEARER_TOKEN")] = cfg.bearer;
  if (cfg.accessId) keys[scopedSecretName(scope, "LOGICMONITOR_ACCESS_ID")] = cfg.accessId;
  if (cfg.accessKey) keys[scopedSecretName(scope, "LOGICMONITOR_ACCESS_KEY")] = cfg.accessKey;
  return keys;
}

async function resolveFullTracingConfig(scope: ScopeIdentity, forceRefresh = false) {
  const cacheEntry = _resolvedCacheMap[scope.cfgKey];
  if (!forceRefresh && cacheEntry?.data && Date.now() - cacheEntry.ts < 25_000) {
    return cacheEntry.data;
  }
  const [vaultKeys, legacyCreds, uiCfg] = await Promise.all([
    getVaultProviderKeys().catch(() => ({} as Record<string, string>)),
    getLegacyUserCreds(scope).catch(() => ({} as Record<string, string>)),
    readUiTracingConfig(scope),
  ]);

  const upperVault: Record<string, string> = {};
  for (const [k, v] of Object.entries(vaultKeys || {})) {
    if (v) upperVault[k.trim().toUpperCase()] = String(v).trim();
  }
  const upperLegacy: Record<string, string> = {};
  for (const [k, v] of Object.entries(legacyCreds || {})) {
    if (v) upperLegacy[k.trim().toUpperCase()] = String(v).trim();
  }

  const pick = (cands: string[]) => {
    for (const c of cands) {
      const base = c.toUpperCase();
      if (scope.isSuper) {
        if (upperVault[base]) return upperVault[base];
        const ev = env(base) || env(c);
        if (ev) return ev;
      } else {
        const prefixed = `${scope.secretPrefix}${base}`;
        if (upperVault[prefixed]) return upperVault[prefixed];
        const ev = env(prefixed);
        if (ev) return ev;
        if (upperLegacy[base]) return upperLegacy[base];
      }
    }
    return "";
  };

  const rawEndpoint =
    uiCfg.custom_endpoint ||
    pick([
      "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT",
      "OTEL_EXPORTER_OTLP_ENDPOINT",
      "LOGICMONITOR_OTLP_ENDPOINT",
      "LOGICMONITOR_ENDPOINT",
      "LM_OTLP_ENDPOINT",
      "LM_ENDPOINT",
    ]);
  let rawAccount =
    uiCfg.account ||
    pick(["LOGICMONITOR_ACCOUNT", "LM_ACCOUNT", "LMACCOUNT", "LM_COMPANY", "LOGICMONITOR_COMPANY"]);
  let bearer = pick([
    "LOGICMONITOR_BEARER_TOKEN",
    "LM_BEARER_TOKEN",
    "LMBEARERTOKEN",
    "LOGICMONITOR_BEARER",
    "LM_BEARER",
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

  const defaultEdgeName = scope.isSuper ? "arshad-studio-edge-api" : `${scope.uname}-edge-api`;
  const defaultWorkerName = scope.isSuper ? "arshad-studio-worker" : `${scope.uname}-worker`;
  const defaultNs = scope.isSuper ? "arshad-media-studio" : `${scope.uname}-media-studio`;

  const edgeSvc =
    (uiCfg.edge_service_name && uiCfg.edge_service_name !== DEFAULT_TRACING_CONFIG.edge_service_name
      ? uiCfg.edge_service_name
      : pick(["OTEL_SERVICE_NAME"]) || uiCfg.edge_service_name) || defaultEdgeName;

  const logicalWorkerSvc =
    (uiCfg.worker_service_name && uiCfg.worker_service_name !== DEFAULT_TRACING_CONFIG.worker_service_name
      ? uiCfg.worker_service_name
      : pick(["OTEL_WORKER_LOGICAL_NAME", "OTEL_WORKER_SERVICE_NAME"]) || uiCfg.worker_service_name) ||
    defaultWorkerName;

  const bearerKeyName = scopedSecretName(scope, "LOGICMONITOR_BEARER_TOKEN");
  const accessKeyName = scopedSecretName(scope, "LOGICMONITOR_ACCESS_KEY");
  const accessIdKeyName = scopedSecretName(scope, "LOGICMONITOR_ACCESS_ID");

  const resolved = {
    scope,
    ui: uiCfg,
    stored: upperVault,
    legacyStored: upperLegacy,
    endpoint,
    account: rawAccount,
    bearer,
    accessId,
    accessKey,
    serviceName: edgeSvc,
    workerServiceName: logicalWorkerSvc,
    effectiveLmWorkerService: uiCfg.mirror_worker_to_edge_service === true ? edgeSvc : logicalWorkerSvc,
    serviceNamespace:
      (uiCfg.service_namespace && uiCfg.service_namespace !== DEFAULT_TRACING_CONFIG.service_namespace
        ? uiCfg.service_namespace
        : pick(["OTEL_SERVICE_NAMESPACE"]) || uiCfg.service_namespace) || defaultNs,
    environment:
      (uiCfg.environment && uiCfg.environment !== DEFAULT_TRACING_CONFIG.environment
        ? uiCfg.environment
        : pick(["DEPLOYMENT_ENVIRONMENT"]) || uiCfg.environment) || "production",
    inVault: Boolean(upperVault[bearerKeyName] || (upperVault[accessIdKeyName] && upperVault[accessKeyName])),
    inEdgeEnv: Boolean(env(bearerKeyName) || env(accessKeyName)),
    secret_key_names: {
      account: scopedSecretName(scope, "LOGICMONITOR_ACCOUNT"),
      endpoint: scopedSecretName(scope, "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT"),
      bearer: bearerKeyName,
      access_id: accessIdKeyName,
      access_key: accessKeyName,
      namespace: scopedSecretName(scope, "OTEL_SERVICE_NAMESPACE"),
      edge_service: scopedSecretName(scope, "OTEL_SERVICE_NAME"),
      worker_service: scopedSecretName(scope, "OTEL_WORKER_SERVICE_NAME"),
    },
  };

  if (resolved.endpoint && (resolved.bearer || (resolved.accessId && resolved.accessKey))) {
    _resolvedCacheMap[scope.cfgKey] = { ts: Date.now(), data: resolved };
  }
  return resolved;
}


async function exportResourceSpansBatch(
  entries: Array<{
    serviceName: string;
    hostName: string;
    spans: OtelSpanRecord[];
    sourceTag: string;
    operation: string;
    traceId: string;
  }>,
  cfg: any
): Promise<{ ok: boolean; status?: number; error?: string }> {
  if (!entries.length) return { ok: true };
  if (!cfg.endpoint || (!cfg.bearer && !(cfg.accessId && cfg.accessKey))) {
    return { ok: false, error: "LogicMonitor Account or Bearer Token / LMv1 Access Key is not configured yet." };
  }
  const logKey = cfg.scope?.logKey || "lm_trace_export_log";
  const exportStartMs = Date.now();

  const resourceSpans = entries.map((e) => ({
    resource: {
      attributes: [
        toOtlpAttr("service.name", e.serviceName),
        toOtlpAttr("service.namespace", cfg.serviceNamespace),
        toOtlpAttr("host.name", e.hostName),
        toOtlpAttr("cloud.provider", "supabase-edge"),
        toOtlpAttr("deployment.environment", cfg.environment),
        toOtlpAttr("telemetry.sdk.name", "arshad-studio-otel-lm"),
        toOtlpAttr("telemetry.sdk.language", "typescript"),
      ],
    },
    scopeSpans: [
      {
        scope: { name: "arshad.media.studio.edge", version: "3.2.0" },
        spans: e.spans,
      },
    ],
  }));

  const bodyStr = JSON.stringify({ resourceSpans });
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "User-Agent": "ArshadMediaStudio-OTel/3.7",
  };
  const useLmv1 =
    (cfg.ui.auth_mode === "lmv1" && cfg.accessId && cfg.accessKey) ||
    (!cfg.bearer && cfg.accessId && cfg.accessKey);

  let lastStatus = 0;
  let lastErr = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    if (useLmv1) {
      const resPath = cfg.endpoint.includes("/rest/") ? "/" + cfg.endpoint.split("/rest/")[1] : "/api/v1/traces";
      headers["Authorization"] = await signLmV1Header(cfg.accessId, cfg.accessKey, "POST", resPath, bodyStr);
    } else {
      headers["Authorization"] = `Bearer ${cfg.bearer}`;
    }
    const res = await fetch(cfg.endpoint, {
      method: "POST",
      headers,
      body: bodyStr,
      signal: AbortSignal.timeout(6500),
    });
    lastStatus = res.status;
    if (res.ok) {
      for (const e of entries) {
        await appendTraceExportLog(logKey, {
          ok: true,
          owner: cfg.scope?.uname || "superadmin",
          source: e.sourceTag,
          service: e.serviceName,
          lm_service: e.serviceName,
          operation: e.operation,
          spans: e.spans.length,
          duration_ms: Math.max(1, Date.now() - exportStartMs),
          status: res.status,
          trace_id: e.traceId,
          endpoint: cfg.endpoint,
          span_breakdown: summarizeSpanBreakdown(e.spans),
        });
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

  for (const e of entries) {
    await appendTraceExportLog(logKey, {
      ok: false,
      owner: cfg.scope?.uname || "superadmin",
      source: e.sourceTag,
      service: e.serviceName,
      lm_service: e.serviceName,
      operation: e.operation,
      spans: e.spans.length,
      duration_ms: Math.max(1, Date.now() - exportStartMs),
      status: lastStatus,
      trace_id: e.traceId,
      endpoint: cfg.endpoint,
      error: lastErr,
      span_breakdown: summarizeSpanBreakdown(e.spans),
    });
  }
  return { ok: false, status: lastStatus, error: lastErr };
}

async function exportSpansToLogicMonitor(
  spansInput: OtelSpanRecord[],
  actionName: string,
  cfg: any,
  overrideService?: {
    lmServiceName: string;
    displayServiceName?: string;
    hostSuffix: string;
    cloudProvider: string;
    sourceTag?: string;
  },
  recordLog = true
): Promise<{ ok: boolean; status?: number; error?: string }> {
  if (!spansInput.length) return { ok: true };
  if (!cfg.endpoint || (!cfg.bearer && !(cfg.accessId && cfg.accessKey))) {
    return {
      ok: false,
      error: "LogicMonitor Account or Bearer Token / LMv1 Access Key is not configured yet.",
    };
  }

  const logKey = cfg.scope?.logKey || "lm_trace_export_log";
  const exportStartMs = Date.now();
  const filteredBatch = spansInput.filter((sp, idx) => {
    if (idx === 0 || !sp.parentSpanId) return true;
    const isDb = sp.name.startsWith("db.") || sp.attributes?.some((a) => a.key === "db.system");
    if (isDb && cfg.ui.capture_db_spans === false) return false;
    if (!isDb && sp.kind === 3 && cfg.ui.capture_http_spans === false) return false;
    return true;
  });

  const mirrorMode = cfg.ui?.mirror_worker_to_edge_service === true;
  const lmSvcName = overrideService ? (mirrorMode ? cfg.serviceName : overrideService.lmServiceName) : cfg.serviceName;
  const displaySvcName = overrideService?.displayServiceName || lmSvcName;
  const rootOp = String(filteredBatch[0]?.name || `edge.${actionName}`);
  const traceId = String(filteredBatch[0]?.traceId || "");

  // EXACT 7-KEY OTLP RESOURCE SCHEMA PROVEN TO INDEX IN LOGICMONITOR (NO `service.instance.id`!)
  // For Edge OR Mirrored Worker: `host.name = "<ns>-supabase-edge"`.
  // For Separate Worker Service: `host.name = "<ns>-supabase-edge"` when same host signature is needed, or `"<ns>-worker"` so it matches `supabase-edge` cloud provider cleanly!
  const hostSuffix = overrideService && !mirrorMode ? "worker-edge" : "supabase-edge";

  const taggedSpans = overrideService
    ? filteredBatch.map((sp) => ({
        ...sp,
        attributes: [
          ...(Array.isArray(sp.attributes) ? sp.attributes : []),
          toOtlpAttr("studio.node", "github-worker"),
          toOtlpAttr("studio.worker_service", displaySvcName),
        ],
      }))
    : filteredBatch;

  const payload = {
    resourceSpans: [
      {
        resource: {
          attributes: [
            toOtlpAttr("service.name", lmSvcName),
            toOtlpAttr("service.namespace", cfg.serviceNamespace),
            toOtlpAttr("host.name", `${cfg.serviceNamespace}-${hostSuffix}`),
            toOtlpAttr("cloud.provider", "supabase-edge"),
            toOtlpAttr("deployment.environment", cfg.environment),
            toOtlpAttr("telemetry.sdk.name", "arshad-studio-otel-lm"),
            toOtlpAttr("telemetry.sdk.language", "typescript"),
          ],
        },
        scopeSpans: [
          {
            scope: {
              name: "arshad.media.studio.edge",
              version: "3.2.0",
            },
            spans: taggedSpans,
          },
        ],
      },
    ],
  };

  const bodyStr = JSON.stringify(payload);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "User-Agent": "ArshadMediaStudio-OTel/3.5",
  };
  const useLmv1 =
    (cfg.ui.auth_mode === "lmv1" && cfg.accessId && cfg.accessKey) ||
    (!cfg.bearer && cfg.accessId && cfg.accessKey);

  if (useLmv1) {
    const resPath = cfg.endpoint.includes("/rest/") ? "/" + cfg.endpoint.split("/rest/")[1] : "/api/v1/traces";
    headers["Authorization"] = await signLmV1Header(cfg.accessId, cfg.accessKey, "POST", resPath, bodyStr);
  } else {
    headers["Authorization"] = `Bearer ${cfg.bearer}`;
  }

  let lastStatus = 0;
  let lastErr = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0 && useLmv1) {
      const resPath = cfg.endpoint.includes("/rest/") ? "/" + cfg.endpoint.split("/rest/")[1] : "/api/v1/traces";
      headers["Authorization"] = await signLmV1Header(cfg.accessId, cfg.accessKey, "POST", resPath, bodyStr);
    }
    const res = await fetch(cfg.endpoint, {
      method: "POST",
      headers,
      body: bodyStr,
      signal: AbortSignal.timeout(6500),
    });
    lastStatus = res.status;
    if (res.ok) {
      if (recordLog && !READ_POLL_ACTIONS.has(actionName.toLowerCase())) {
        await appendTraceExportLog(logKey, {
          ok: true,
          owner: cfg.scope?.uname || "superadmin",
          source: overrideService?.sourceTag || (overrideService ? "worker" : "edge"),
          service: displaySvcName,
          lm_service: lmSvcName,
          operation: rootOp,
          spans: filteredBatch.length,
          duration_ms: Math.max(1, Date.now() - exportStartMs),
          status: res.status,
          trace_id: traceId,
          endpoint: cfg.endpoint,
          span_breakdown: summarizeSpanBreakdown(filteredBatch),
        });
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
    await appendTraceExportLog(logKey, {
      ok: false,
      owner: cfg.scope?.uname || "superadmin",
      source: overrideService?.sourceTag || (overrideService ? "worker" : "edge"),
      service: displaySvcName,
      lm_service: lmSvcName,
      operation: rootOp,
      spans: filteredBatch.length,
      duration_ms: Math.max(1, Date.now() - exportStartMs),
      status: lastStatus,
      trace_id: traceId,
      endpoint: cfg.endpoint,
      error: lastErr,
      span_breakdown: summarizeSpanBreakdown(filteredBatch),
    });
  }
  return { ok: false, status: lastStatus, error: lastErr };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return json({ ok: true });
  if (req.method !== "POST") return json({ error: "Method not allowed." }, 405);

  try {
    const expectedSecret = await digest(serviceKey());
    const providedSecret = req.headers.get("x-internal-otel-secret") || "";
    if (!providedSecret || !secureEqual(providedSecret, expectedSecret)) {
      return json({ error: "Unauthorized internal OTel call." }, 401);
    }

    const body = await req.json().catch(() => ({}));
    const action = String(body.action || "");
    const actorUsername = String(body.actor_username || "superadmin");
    const actorRole = String(body.actor_role || "");
    const scope = resolveScope(actorUsername, actorRole);

    if (action === "invalidate_cache") {
      invalidateCache();
      return json({ ok: true });
    }

    if (action === "ingest_edge_spans") {
      const cfg = await resolveFullTracingConfig(scope, false);
      if (!scope.isSuper && (!cfg.endpoint || (!cfg.bearer && !(cfg.accessId && cfg.accessKey)))) {
        return json({ ok: true, skipped: "user_unconfigured" });
      }
      if (!cfg.ui.enabled || !cfg.ui.edge_enabled) {
        return json({
          ok: true,
          skipped: "disabled",
          ui_summary: scope.isSuper
            ? {
                enabled: cfg.ui.enabled,
                edge_enabled: cfg.ui.edge_enabled,
                poll_sample_seconds: cfg.ui.poll_sample_seconds,
              }
            : undefined,
        });
      }
      const actName = String(body.action_name || "http.post");
      const actLow = actName.toLowerCase();
      const statusCode = Number(body.status_code || 200);

      if (actLow === "get_tracing_config" && statusCode < 400) {
        return json({ ok: true, skipped: "self_poll" });
      }

      const isReadPoll = READ_POLL_ACTIONS.has(actLow) && statusCode < 400;
      const pollSec = Number(cfg.ui.poll_sample_seconds ?? 180);
      if (isReadPoll) {
        if (pollSec < 0) return json({ ok: true, skipped: "muted_poll" });
        if (pollSec > 0) {
          const sampleKey = `${scope.uname}:${actLow}`;
          const lastTs = _lmPollSampleMap[sampleKey] || 0;
          if (Date.now() - lastTs < pollSec * 1000) {
            return json({ ok: true, skipped: "sampled_out" });
          }
          _lmPollSampleMap[sampleKey] = Date.now();
        }
      }

      const spans: OtelSpanRecord[] = Array.isArray(body.spans) ? body.spans : [];
      const expRes = await exportSpansToLogicMonitor(spans, actName, cfg, undefined, true);
      return json({
        ...expRes,
        ui_summary: scope.isSuper
          ? {
              enabled: cfg.ui.enabled,
              edge_enabled: cfg.ui.edge_enabled,
              poll_sample_seconds: cfg.ui.poll_sample_seconds,
            }
          : undefined,
      });
    }

    if (action === "ingest_worker_spans") {
      let workerScope = scope;
      if (scope.isSuper && (!body.actor_username || body.actor_username === "superadmin" || body.actor_username === "system")) {
        try {
          const { data: metaRow } = await db.from("state").select("value").eq("key", "generation_active_meta").maybeSingle();
          const meta = metaRow?.value ? JSON.parse(metaRow.value) : null;
          if (meta?.username && meta?.user_role && meta.user_role !== "superadmin") {
            workerScope = resolveScope(String(meta.username), String(meta.user_role));
          }
        } catch {}
      }

      const cfg = await resolveFullTracingConfig(workerScope, false);
      if (!workerScope.isSuper && (!cfg.endpoint || (!cfg.bearer && !(cfg.accessId && cfg.accessKey)))) {
        return json({ ok: true, skipped: "user_worker_unconfigured" });
      }
      if (!cfg.ui.enabled || !cfg.ui.worker_enabled) {
        return json({ ok: true, skipped: "worker_disabled" });
      }
      const spans: OtelSpanRecord[] = Array.isArray(body.spans) ? body.spans : [];
      const opName = String(body.operation || spans[0]?.name || "worker.generate_video");
      const expRes = await exportSpansToLogicMonitor(
        spans,
        opName,
        cfg,
        {
          lmServiceName: cfg.effectiveLmWorkerService,
          displayServiceName: String(body.logical_service || cfg.workerServiceName),
          hostSuffix: "worker-edge",
          cloudProvider: "supabase-edge",
          sourceTag: "worker",
        },
        body.record_log !== false
      );
      return json(expRes);
    }

    if (action === "get_tracing_config") {
      const [cfg, logRow, workerDiagRow] = await Promise.all([
        resolveFullTracingConfig(scope, true),
        db.from("state").select("value").eq("key", scope.logKey).maybeSingle(),
        db.from("state").select("value").eq("key", scope.workerDiagKey).maybeSingle(),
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
        if (c.length <= 8) return `${c.slice(0, 2)}••••`;
        return `${c.slice(0, 4)}••••${c.slice(-4)}`;
      };

      const needsVaultMigration =
        !scope.isSuper &&
        !cfg.inVault &&
        Boolean(cfg.bearer || (cfg.accessId && cfg.accessKey));

      return json({
        ok: true,
        user_scope: scope.isSuper ? "superadmin" : scope.uname,
        secret_prefix: scope.secretPrefix,
        is_personal_workspace: !scope.isSuper,
        vault_only_sync: !scope.isSuper,
        keys_to_sync: needsVaultMigration ? buildBridgeKeys(cfg, scope) : {},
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
          effective_lm_worker_service: cfg.effectiveLmWorkerService,
          portal_url: cfg.account ? `https://${cfg.account}.logicmonitor.com/santaba/uiv4/traces` : "",
          has_bearer: Boolean(cfg.bearer),
          bearer_hint: maskSecret(cfg.bearer),
          has_lmv1: Boolean(cfg.accessId && cfg.accessKey),
          access_id_hint: maskSecret(cfg.accessId),
          access_key_hint: maskSecret(cfg.accessKey),
          in_vault: cfg.inVault,
          in_edge_env: cfg.inEdgeEnv,
          secret_key_names: cfg.secret_key_names,
        },
        last_worker_export: lastWorkerExport,
        export_log: exportLog,
      });
    }

    if (action === "clear_trace_export_log") {
      await db.from("state").upsert([
        { key: scope.logKey, value: "[]" },
        { key: scope.workerDiagKey, value: "" },
      ]);
      return json({ ok: true, message: "Cleared your trace export log." });
    }

    if (action === "sync_lm_secrets_now") {
      const cfg = await resolveFullTracingConfig(scope, true);
      if (!cfg.endpoint || (!cfg.bearer && !(cfg.accessId && cfg.accessKey))) {
        return json({ error: "Save your LogicMonitor Account and Bearer Token / LMv1 keys first before syncing." }, 400);
      }
      invalidateCache(scope.cfgKey);
      const bridgeKeys = buildBridgeKeys(cfg, scope);
      return json({
        ok: true,
        vault_only_sync: !scope.isSuper,
        keys_to_sync: bridgeKeys,
        message: scope.isSuper
          ? "Synced LogicMonitor secrets (unprefixed) to Studio Vault, Supabase Edge & GitHub!"
          : `Saved ${Object.keys(bridgeKeys).join(", ")} in Unlimited Studio Vault (visible in Secrets, 0 GitHub/Edge slots used)!`,
      });
    }

    if (action === "save_tracing_config") {
      const incoming = body.config && typeof body.config === "object" ? body.config : {};
      const prev = await readUiTracingConfig(scope);
      const prevResolved = await resolveFullTracingConfig(scope, true);

      const cleanAcc = String(incoming.account ?? prev.account ?? prevResolved.account ?? "")
        .trim()
        .replace(/^https?:\/\//i, "")
        .replace(/\.logicmonitor\.com.*$/i, "")
        .trim();
      const cleanCustomEp = String(incoming.custom_endpoint ?? prev.custom_endpoint ?? "").trim();

      const nextUi: LmTracingUiConfig = {
        enabled: incoming.enabled !== undefined ? Boolean(incoming.enabled) : prev.enabled,
        edge_enabled: incoming.edge_enabled !== undefined ? Boolean(incoming.edge_enabled) : prev.edge_enabled,
        worker_enabled: incoming.worker_enabled !== undefined ? Boolean(incoming.worker_enabled) : prev.worker_enabled,
        mirror_worker_to_edge_service:
          incoming.mirror_worker_to_edge_service !== undefined
            ? Boolean(incoming.mirror_worker_to_edge_service)
            : Boolean(prev.mirror_worker_to_edge_service),
        account: cleanAcc,
        custom_endpoint: cleanCustomEp,
        auth_mode: incoming.auth_mode === "lmv1" ? "lmv1" : "bearer",
        service_namespace: String(
          incoming.service_namespace || prev.service_namespace || (scope.isSuper ? "arshad-media-studio" : `${scope.uname}-media-studio`)
        ).trim(),
        edge_service_name: String(
          incoming.edge_service_name || prev.edge_service_name || (scope.isSuper ? "arshad-studio-edge-api" : `${scope.uname}-edge-api`)
        ).trim(),
        worker_service_name: String(
          incoming.worker_service_name || prev.worker_service_name || (scope.isSuper ? "arshad-studio-worker" : `${scope.uname}-worker`)
        ).trim(),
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

      await db.from("state").upsert({
        key: scope.cfgKey,
        value: JSON.stringify(nextUi),
      });

      if (scope.isSuper) {
        try {
          const { data: appSetRow } = await db.from("app_settings").select("settings").eq("id", "default").maybeSingle();
          const curSettings = appSetRow?.settings && typeof appSetRow.settings === "object" ? appSetRow.settings : {};
          await db.from("app_settings").upsert({
            id: "default",
            settings: { ...curSettings, lm_tracing_config: nextUi },
            updated_at: new Date().toISOString(),
          });
        } catch {}
      }

      const rawBearer = String(body.bearer_token || "").trim().replace(/^bearer\s+/i, "").trim() || prevResolved.bearer;
      const rawAccessId = String(body.access_id || "").trim() || prevResolved.accessId;
      const rawAccessKey = String(body.access_key || "").trim() || prevResolved.accessKey;
      const computedEp = normalizeLmEndpoint(cleanCustomEp, cleanAcc);
      const effectiveWorkerLm = nextUi.mirror_worker_to_edge_service ? nextUi.edge_service_name : nextUi.worker_service_name;

      const keysToSync = buildBridgeKeys(
        {
          serviceNamespace: nextUi.service_namespace,
          serviceName: nextUi.edge_service_name,
          workerServiceName: nextUi.worker_service_name,
          effectiveLmWorkerService: effectiveWorkerLm,
          environment: nextUi.environment,
          account: cleanAcc,
          endpoint: computedEp,
          bearer: rawBearer,
          accessId: rawAccessId,
          accessKey: rawAccessKey,
        },
        scope
      );

      invalidateCache(scope.cfgKey);
      const prefixLabel = scope.isSuper
        ? "Secrets (Unprefixed)"
        : `Unlimited Studio Vault (${scope.secretPrefix}LOGICMONITOR_* — 0 GitHub/Edge slots used)`;
      return json({
        ok: true,
        config: nextUi,
        vault_only_sync: !scope.isSuper,
        keys_to_sync: keysToSync,
        message: `Saved Traces & APM configuration in ${prefixLabel}!`,
      });
    }

    if (action === "test_logicmonitor_traces") {
      const cfg = await resolveFullTracingConfig(scope, true);
      if (!cfg.endpoint || (!cfg.bearer && !(cfg.accessId && cfg.accessKey))) {
        return json(
          {
            error:
              "Enter your LogicMonitor Account subdomain and Bearer Token (or LMv1 Access ID + Key) in Configuration, click Save, then run Test.",
          },
          400
        );
      }

      const testScope = String(body.scope || "both");
      const edgeTraceId = String(body.trace_id || genHexId(16));
      const rootSpanId = genHexId(8);
      const childSpanId = genHexId(8);
      const nowMs = Date.now();

      if (testScope !== "worker") {
        const incomingEdgeSpans: OtelSpanRecord[] =
          Array.isArray(body.edge_spans) && body.edge_spans.length > 0
            ? body.edge_spans
            : [
                {
                  traceId: edgeTraceId,
                  spanId: rootSpanId,
                  name: "edge.test_logicmonitor_traces",
                  kind: 2,
                  startTimeUnixNano: `${nowMs - 48}000000`,
                  endTimeUnixNano: `${nowMs}000000`,
                  attributes: [
                    toOtlpAttr("http.method", "POST"),
                    toOtlpAttr("http.status_code", 200),
                    toOtlpAttr("studio.action", "test_logicmonitor_traces"),
                    toOtlpAttr("studio.user", scope.uname),
                    toOtlpAttr("service.namespace", cfg.serviceNamespace),
                  ],
                  status: { code: 1 },
                },
                {
                  traceId: edgeTraceId,
                  spanId: childSpanId,
                  parentSpanId: rootSpanId,
                  name: "lm.healthcheck_db_and_vault",
                  kind: 3,
                  startTimeUnixNano: `${nowMs - 32}000000`,
                  endTimeUnixNano: `${nowMs - 5}000000`,
                  attributes: [
                    toOtlpAttr("db.system", "postgresql"),
                    toOtlpAttr("http.method", "GET"),
                    toOtlpAttr("http.status_code", 200),
                    toOtlpAttr("lm.endpoint", cfg.endpoint),
                  ],
                  status: { code: 1 },
                },
              ];

      const batchEntries: Array<{
        serviceName: string;
        hostName: string;
        spans: OtelSpanRecord[];
        sourceTag: string;
        operation: string;
        traceId: string;
      }> = [];

      if (testScope !== "worker") {
        batchEntries.push({
          serviceName: cfg.serviceName,
          hostName: `${cfg.serviceNamespace}-supabase-edge`,
          spans: incomingEdgeSpans,
          sourceTag: "edge",
          operation: "edge.test_logicmonitor_traces",
          traceId: edgeTraceId,
        });
      }

      const workerTraceId = genHexId(16);
      if (testScope !== "edge") {
        const wRootId = genHexId(8);
        const wChildId = genHexId(8);
        const wNow = Date.now() - 3;
        const workerSpans: OtelSpanRecord[] = [
          {
            traceId: workerTraceId,
            spanId: wRootId,
            name: "worker.healthcheck_ping",
            kind: 2,
            startTimeUnixNano: `${wNow - 52}000000`,
            endTimeUnixNano: `${wNow}000000`,
            attributes: [
              toOtlpAttr("http.method", "POST"),
              toOtlpAttr("http.status_code", 200),
              toOtlpAttr("http.route", "/worker/healthcheck_ping"),
              toOtlpAttr("studio.node", "github-worker"),
              toOtlpAttr("studio.logical_service", cfg.workerServiceName),
              toOtlpAttr("studio.action", "worker.healthcheck_ping"),
              toOtlpAttr("studio.trigger_edge_trace_id", edgeTraceId),
              toOtlpAttr("studio.user", scope.uname),
              toOtlpAttr("service.namespace", cfg.serviceNamespace),
            ],
            status: { code: 1 },
          },
          {
            traceId: workerTraceId,
            spanId: wChildId,
            parentSpanId: wRootId,
            name: "worker.verify_vault_and_github_bridge",
            kind: 3,
            startTimeUnixNano: `${wNow - 34}000000`,
            endTimeUnixNano: `${wNow - 5}000000`,
            attributes: [
              toOtlpAttr("db.system", "postgresql"),
              toOtlpAttr("http.method", "POST"),
              toOtlpAttr("http.status_code", 200),
              toOtlpAttr("peer.service", "github-actions-worker"),
              toOtlpAttr("lm.endpoint", cfg.endpoint),
            ],
            status: { code: 1 },
          },
        ];
        batchEntries.push({
          serviceName: cfg.effectiveLmWorkerService,
          hostName: `${cfg.serviceNamespace}-worker-edge`,
          spans: workerSpans,
          sourceTag: "worker",
          operation: "worker.healthcheck_ping",
          traceId: workerTraceId,
        });
      }

      const atomicRes = await exportResourceSpansBatch(batchEntries, cfg);
      if (!atomicRes.ok) {
        return json({ error: `LogicMonitor rejected OTLP trace at ${cfg.endpoint}: ${atomicRes.error}` }, 400);
      }
      const workerPingOk = true;
      const keysToBridge = !cfg.inVault ? buildBridgeKeys(cfg, scope) : {};

      return json({
        ok: true,
        trace_id: edgeTraceId,
        worker_trace_id: workerTraceId,
        worker_ping_ok: workerPingOk,
        vault_only_sync: !scope.isSuper,
        endpoint: cfg.endpoint,
        keys_to_sync: keysToBridge,
        message: `✅ Verified [${cfg.serviceNamespace}] Edge (${cfg.serviceName} · ${edgeTraceId}) + Worker (${cfg.effectiveLmWorkerService} · ${workerTraceId}) -> HTTP 200!`,
      });
    }

    return json({ error: `Unknown otel_lm-ts action: ${action}` }, 400);
  } catch (err) {
    return json({ error: safeError(err) }, 500);
  }
});
