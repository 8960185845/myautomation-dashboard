import { AsyncLocalStorage } from "node:async_hooks";
import { createClient } from "npm:@supabase/supabase-js@2";
import sodium from "npm:libsodium-wrappers";

const env = (name: string, fallback = "") => Deno.env.get(name)?.trim() || fallback;
const configuredOrigins = env("ALLOWED_ORIGIN", "https://8960185845.github.io")
  .split(",")
  .map((o) => o.trim().replace(/\/+$/, ""))
  .filter(Boolean);
const primaryOrigin = configuredOrigins[0] || "https://8960185845.github.io";
let activeReqOrigin = primaryOrigin;

function isAllowedRequestOrigin(reqOrigin: string | null): boolean {
  if (!reqOrigin) return false;
  const clean = reqOrigin.trim().replace(/\/+$/, "");
  if (configuredOrigins.includes(clean)) return true;
  // Allow user's Cloudflare Pages preview/production domains (`*.pages.dev`) if added or matching project slug
  if (/^https:\/\/[a-z0-9-]+\.pages\.dev$/i.test(clean) && configuredOrigins.some((o) => o.endsWith(".pages.dev") || o.includes("8960185845.github.io"))) {
    return true;
  }
  return false;
}

const getCorsHeaders = () => ({
  "Access-Control-Allow-Origin": activeReqOrigin,
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-cron-secret, traceparent, tracestate",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  Vary: "Origin",
});
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      ...getCorsHeaders(),
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "X-Frame-Options": "DENY",
    },
  });

const ALLOWED_DURATIONS = [20, 30, 45, 60, 90, 120, 180, 240, 300, 420, 600];
const normalizeDuration = (val: unknown, fallback: number | "auto" = 45): number | "auto" => {
  const s = String(val ?? "").trim().toLowerCase();
  if (s === "auto" || s === "random" || s === "dynamic" || s === "0") return "auto";
  const n = Math.round(Number(val));
  if (Number.isFinite(n) && n >= 20 && n <= 3600) return n;
  return ALLOWED_DURATIONS.includes(n) ? n : fallback;
};
const normalizeSubtitles = (val: unknown, fallback = "Hindi"): string => {
  const s = String(val ?? "").trim();
  if (/^(none|off|no|disabled)$/i.test(s)) return "None";
  if (s === "English" || s === "Hindi") return s;
  return fallback;
};
const safeTimeZone = (tz: unknown, fallback = "Asia/Kolkata"): string => {
  const candidate = String(tz || "").trim() || fallback;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: candidate }).format(new Date());
    return candidate;
  } catch {
    return fallback;
  }
};

const bytesToHex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map((v) => v.toString(16).padStart(2, "0")).join("");
const digest = async (value: string) => bytesToHex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
const hmac = async (value: string, secret: string) => {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return bytesToHex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value)));
};
const randomToken = () => {
  const b = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...b)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
};
const secureEqual = (a: string, b: string) => {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return difference === 0;
};
const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
const fromBase64 = (value: string) => {
  const normalized = value.replaceAll("-", "+").replaceAll("_", "/");
  return Uint8Array.from(atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=")), (c) => c.charCodeAt(0));
};
async function passwordHash(password: string, salt: string, iterations = 210000) {
  const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  return bytesToHex(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: fromBase64(salt), iterations }, material, 256));
}
async function newPassword(password: string) {
  const salt = toBase64(crypto.getRandomValues(new Uint8Array(16)));
  const iterations = 210000;
  return { password_salt: salt, password_hash: await passwordHash(password, salt, iterations), password_iterations: iterations };
}
const normalizeUsername = (value: string) => value.trim().toLowerCase();

function serviceKey() {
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
  throw new Error("Supabase server key is unavailable to the Edge Function.");
}

const db = createClient(env("SUPABASE_URL"), serviceKey(), { auth: { persistSession: false, autoRefreshToken: false } });
const idleSeconds = Math.max(60, Number(env("SESSION_IDLE_SECONDS", "900")));
const otpSeconds = Math.max(60, Number(env("OTP_TTL_SECONDS", "900")));
const safeError = (error: unknown) => {
  const raw =
    error instanceof Error
      ? error.message
      : typeof error === "object" && error !== null && "message" in error
      ? String((error as any).message || "")
      : String(error || "Request failed");
  return (raw || "Request failed").replace(/(bot|Bearer\s+)[^\s/]+/gi, "$1[hidden]").slice(0, 300);
};

async function getSettings(): Promise<Record<string, any>> {
  const { data } = await db.from("app_settings").select("settings").eq("id", "default").maybeSingle();
  return data?.settings && typeof data.settings === "object" ? data.settings : {};
}

async function getUserTimezones(): Promise<{ default_timezone: string; users: Record<string, string> }> {
  const { data } = await db.from("state").select("value").eq("key", "admin_user_timezones").maybeSingle();
  try {
    const parsed = JSON.parse(data?.value || "{}");
    return {
      default_timezone: safeTimeZone(parsed.default_timezone, "Asia/Kolkata"),
      users: parsed.users && typeof parsed.users === "object" ? parsed.users : {},
    };
  } catch {
    return { default_timezone: "Asia/Kolkata", users: {} };
  }
}

async function getUserTimezone(userId: string): Promise<string> {
  const cfg = await getUserTimezones();
  const uTz = cfg.users?.[String(userId)];
  return safeTimeZone(uTz || cfg.default_timezone, "Asia/Kolkata");
}

type UserOtpPref = { whatsapp_phone?: string; otp_channel?: "telegram" | "whatsapp" | "both"; mfa_enabled?: boolean };
async function getUserOtpPrefs(): Promise<Record<string, UserOtpPref>> {
  const { data } = await db.from("state").select("value").eq("key", "admin_user_otp_prefs").maybeSingle();
  try {
    const parsed = JSON.parse(data?.value || "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

async function saveUserOtpPrefs(prefs: Record<string, UserOtpPref>) {
  await db.from("state").upsert({ key: "admin_user_otp_prefs", value: JSON.stringify(prefs) });
}

type AuditRetentionCfg = { retention_days: number; auto_purge: boolean; last_purged_at?: string };
async function getAuditRetention(): Promise<AuditRetentionCfg> {
  const { data } = await db.from("state").select("value").eq("key", "admin_audit_retention").maybeSingle();
  try {
    const parsed = JSON.parse(data?.value || "{}");
    const days = Math.max(1, Math.min(365, Number(parsed.retention_days || 3)));
    return {
      retention_days: days,
      auto_purge: parsed.auto_purge !== false,
      last_purged_at: String(parsed.last_purged_at || ""),
    };
  } catch {
    return { retention_days: 3, auto_purge: true, last_purged_at: "" };
  }
}

async function getVaultOrEnv(keyName: string, fallback = ""): Promise<string> {
  const stored = await getStoredApiKeys();
  const v = String(stored[keyName] || "").trim();
  if (v) return v;
  const e = env(keyName).trim();
  return e || fallback;
}

type JobOwnerMeta = { user_id: string; username: string; role: string; at?: string };
async function getJobOwnershipMap(): Promise<Record<string, JobOwnerMeta>> {
  const { data } = await db.from("state").select("value").eq("key", "job_ownership_map").maybeSingle();
  try {
    const parsed = JSON.parse(data?.value || "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

async function recordJobOwner(jobId: string, user: any) {
  if (!jobId || !user?.id) return;
  const map = await getJobOwnershipMap();
  map[String(jobId)] = {
    user_id: String(user.id),
    username: String(user.username || ""),
    role: String(user.role || "operator"),
    at: new Date().toISOString(),
  };
  const entries = Object.entries(map).slice(-500);
  await db.from("state").upsert({ key: "job_ownership_map", value: JSON.stringify(Object.fromEntries(entries)) });
}

function isJobOwnedByUser(jobId: string, user: any, ownerMap: Record<string, JobOwnerMeta>): boolean {
  if (!user) return false;
  if (user.role === "superadmin") return true;
  const owner = ownerMap[String(jobId)];
  if (!owner) return false;
  return owner.user_id === String(user.id) || (Boolean(owner.username) && owner.username === String(user.username));
}

async function purgeSecurityAuditLogs(days: number, clearAll = false): Promise<{ deleted: number; cutoff_iso: string }> {
  const cutoffIso = clearAll
    ? new Date(Date.now() + 60_000).toISOString()
    : new Date(Date.now() - Math.max(1, days) * 86400_000).toISOString();
  const { count } = await db
    .from("admin_security_events")
    .select("id", { count: "exact", head: true })
    .lt("created_at", cutoffIso);
  await db.from("admin_security_events").delete().lt("created_at", cutoffIso);
  try {
    await db.from("admin_login_otps").delete().lt("created_at", cutoffIso);
  } catch {}
  const cur = await getAuditRetention();
  await db.from("state").upsert({
    key: "admin_audit_retention",
    value: JSON.stringify({ ...cur, last_purged_at: new Date().toISOString() }),
  });
  return { deleted: count || 0, cutoff_iso: cutoffIso };
}

function normalizeWhatsappRecipient(raw: unknown): string {
  let clean = String(raw || "").trim().replace(/[^\d]/g, "");
  if (!clean) return "";
  clean = clean.replace(/^00+/, "");
  const trunkIn = clean.match(/^0([6-9]\d{9})$/);
  if (trunkIn) return `91${trunkIn[1]}`;
  if (/^[6-9]\d{9}$/.test(clean)) return `91${clean}`;
  return clean;
}

function maskPhoneForDiag(cleanPhone: string): string {
  const d = String(cleanPhone || "").replace(/[^\d]/g, "");
  if (d.length < 7) return d ? "***" : "";
  if (d.length >= 11) {
    const cc = d.slice(0, d.length - 10);
    const sub = d.slice(d.length - 10);
    return `+${cc} ${sub.slice(0, 4)}••${sub.slice(-4)}`;
  }
  return `+${d.slice(0, 3)}••${d.slice(-4)}`;
}

function redactWhatsappDiagText(raw: unknown, secretTokens: string[] = []): string {
  let out = String(raw || "");
  out = out
    .replace(/EAA[A-Za-z0-9_-]{12,}/g, "EAA[REDACTED]")
    .replace(/(Bearer\s+)[^\s"',;]+/gi, "$1[REDACTED]")
    .replace(/(access_token=)[^&\s"']+/gi, "$1[REDACTED]")
    .replace(/\b\d{6}\b/g, "[OTP_REDACTED]");
  for (const tok of secretTokens) {
    const cleanTok = String(tok || "").trim();
    if (cleanTok.length >= 6) {
      out = out.split(cleanTok).join("[REDACTED]");
    }
  }
  return out.slice(0, 460);
}

function formatMetaGraphError(status: number, errBody: any, secretTokens: string[] = []): {
  code: number | null;
  subcode: number | null;
  type: string;
  message: string;
  details: string;
  fbtrace_id: string;
  isWindowClosed: boolean;
  formatted: string;
} {
  const err = errBody?.error || {};
  const code = typeof err.code === "number" ? err.code : Number(err.code || 0) || null;
  const subcode = typeof err.error_subcode === "number" ? err.error_subcode : Number(err.error_subcode || 0) || null;
  const type = redactWhatsappDiagText(err.type || "", secretTokens);
  const message = redactWhatsappDiagText(err.error_user_msg || err.message || `Meta HTTP ${status}`, secretTokens);
  const details = redactWhatsappDiagText(err.error_data?.details || err.error_user_title || "", secretTokens);
  const fbtrace_id = String(err.fbtrace_id || "").slice(0, 64);

  const isWindowClosed =
    code === 131047 ||
    code === 131026 ||
    /24\s*hour|re-engagement|outside the allowed window/i.test(`${message} ${details}`);

  const codeTag = code ? `Meta Error #${code}${subcode ? ` (subcode ${subcode})` : ""}` : `Meta HTTP ${status}`;
  let hint = "";
  if (code === 131030 || /allowed list/i.test(`${message} ${details}`)) {
    hint = " [Unpublished App Sandbox: Add & verify this recipient number in Meta App Dashboard → WhatsApp → API Setup → Step 1 'To' manage phone number list.]";
  } else if (isWindowClosed) {
    hint = " [Meta 24h Free-Text Window Closed: Reply 'Hi' on WhatsApp to your Meta +1 555 test number to open free-text OTPs for 24h, OR click '⚡ Create 24/7 OTP Template' in Studio → Secrets.]";
  } else if (code === 190) {
    hint = " [Access Token Expired/Invalid: Replace WHATSAPP_ACCESS_TOKEN with a Permanent System User Token in Studio → Secrets.]";
  } else if (code === 100 || subcode === 33) {
    hint = " [Invalid WHATSAPP_PHONE_NUMBER_ID or token lacks whatsapp_business_messaging permission for this Phone Number ID.]";
  } else if (code === 132001 || code === 132000 || code === 132012 || code === 131008) {
    hint = " [OTP Template Mismatch/Pending: Verify WHATSAPP_OTP_TEMPLATE_NAME is APPROVED in Meta WhatsApp Manager.]";
  }

  const parts = [
    `${codeTag}: ${message}`,
    details && details !== message ? `Details: ${details}` : "",
    fbtrace_id ? `Trace: ${fbtrace_id}` : "",
  ].filter(Boolean);

  return {
    code,
    subcode,
    type,
    message,
    details,
    fbtrace_id,
    isWindowClosed,
    formatted: `${parts.join(" · ")}${hint}`,
  };
}

type WhatsappWamidReceipt = {
  status: string;
  code?: number | null;
  error?: string;
  recipient?: string;
  at: string;
};

async function waitForWhatsappWamidReceipt(wamid: string, timeoutMs = 3300): Promise<WhatsappWamidReceipt | null> {
  if (!wamid) return null;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 650));
    try {
      const { data } = await db.from("state").select("value").eq("key", "whatsapp_wamid_statuses").maybeSingle();
      if (data?.value) {
        const map = JSON.parse(data.value || "{}");
        const hit = map?.[wamid];
        if (hit && hit.status) {
          return hit as WhatsappWamidReceipt;
        }
      }
    } catch {}
  }
  return null;
}

async function autoDiscoverAndSubscribeWaba(
  waToken: string,
  waVer: string,
  storedKeys: Record<string, string>,
  whDiagWaba = ""
): Promise<{ wabaId: string; subscribed: boolean | null; subError: string; debugData: any }> {
  let wabaId = String(
    storedKeys.WHATSAPP_BUSINESS_ACCOUNT_ID ||
    env("WHATSAPP_BUSINESS_ACCOUNT_ID") ||
    whDiagWaba ||
    ""
  ).trim();
  let debugData: any = null;
  let subscribed: boolean | null = null;
  let subError = "";

  if (!waToken) return { wabaId, subscribed, subError, debugData };

  try {
    const dbgRes = await fetch(
      `https://graph.facebook.com/${waVer}/debug_token?input_token=${encodeURIComponent(waToken)}&access_token=${encodeURIComponent(waToken)}`
    );
    const dbgJson = await dbgRes.json().catch(() => ({}));
    if (dbgRes.ok && dbgJson?.data) {
      debugData = dbgJson.data;
      if (!wabaId && Array.isArray(debugData.granular_scopes)) {
        for (const sc of debugData.granular_scopes) {
          if (
            (sc?.scope === "whatsapp_business_management" || sc?.scope === "whatsapp_business_messaging") &&
            Array.isArray(sc?.target_ids) &&
            sc.target_ids.length > 0
          ) {
            const candidateId = String(sc.target_ids[0] || "").trim();
            if (/^\d{8,24}$/.test(candidateId)) {
              wabaId = candidateId;
              break;
            }
          }
        }
        if (wabaId && !storedKeys.WHATSAPP_BUSINESS_ACCOUNT_ID) {
          storedKeys.WHATSAPP_BUSINESS_ACCOUNT_ID = wabaId;
          try {
            await db.from("state").upsert({ key: "admin_provider_keys", value: JSON.stringify(storedKeys) });
          } catch {}
        }
      }
    }
  } catch {}

  if (wabaId && /^\d{8,24}$/.test(wabaId)) {
    try {
      const subRes = await fetch(
        `https://graph.facebook.com/${waVer}/${encodeURIComponent(wabaId)}/subscribed_apps`,
        { headers: { Authorization: `Bearer ${waToken}` } }
      );
      const subData = await subRes.json().catch(() => ({}));
      if (subRes.ok) {
        const apps = Array.isArray(subData?.data) ? subData.data : [];
        if (apps.length > 0) {
          subscribed = true;
        } else {
          // Automatically subscribe WABA to Meta App webhook events so async #131047 / delivered receipts always arrive!
          const postSub = await fetch(
            `https://graph.facebook.com/${waVer}/${encodeURIComponent(wabaId)}/subscribed_apps`,
            { method: "POST", headers: { Authorization: `Bearer ${waToken}` } }
          );
          const postSubData = await postSub.json().catch(() => ({}));
          if (postSub.ok && postSubData?.success) {
            subscribed = true;
          } else {
            subscribed = false;
            subError = formatMetaGraphError(postSub.status, postSubData, [waToken]).formatted;
          }
        }
      } else {
        subError = formatMetaGraphError(subRes.status, subData, [waToken]).formatted;
      }
    } catch {}
  }

  return { wabaId, subscribed, subError, debugData };
}

type WhatsappOtpResult = {
  ok: boolean;
  mode?: string;
  wamid?: string;
  api_accepted?: boolean;
  delivery_confirmed?: boolean;
  handset_status?: string;
  message_status?: string;
  recipient?: string;
  recipient_exact?: string;
  http_status?: number;
  meta_error_code?: number | null;
  meta_error_subcode?: number | null;
  fbtrace_id?: string;
  wakeup_ping_sent?: boolean;
  window_open_known?: boolean;
  template_fallback_error?: string;
  warning?: string;
  error?: string;
};

async function recordWhatsappOutboundDiag(entry: Record<string, unknown>) {
  try {
    await db.from("state").upsert({
      key: "whatsapp_last_outbound_diag",
      value: JSON.stringify({ ...entry, at: new Date().toISOString() }),
    });
  } catch {}
}

async function sendWhatsappOtp(
  phoneRaw: string,
  messageText: string,
  codeOnly: string,
  opts: { preferMode?: "auto" | "text" | "template" | "hello_world"; purpose?: string; awaitWebhookReceipt?: boolean } = {}
): Promise<WhatsappOtpResult> {
  const stored = await getStoredApiKeys();
  const getCfg = (k: string, def = "") => String(stored[k] || env(k) || def).trim();

  const rawTarget = String(phoneRaw || "").trim() || getCfg("WHATSAPP_DEFAULT_ADMIN_PHONE");
  const cleanPhone = normalizeWhatsappRecipient(rawTarget);
  if (cleanPhone.length < 8 || cleanPhone.length > 15) {
    return {
      ok: false,
      error: "Recipient WhatsApp number missing or invalid. Add WhatsApp Phone on the user in Users & roles OR set WHATSAPP_DEFAULT_ADMIN_PHONE in Secrets (e.g. 918960185845).",
    };
  }

  const waToken = getCfg("WHATSAPP_ACCESS_TOKEN");
  const waPhoneId = getCfg("WHATSAPP_PHONE_NUMBER_ID");
  let waVer = getCfg("WHATSAPP_GRAPH_VERSION", "v22.0");
  if (!/^v\d+\.\d+$/i.test(waVer)) waVer = "v22.0";
  const rawTplName = getCfg("WHATSAPP_OTP_TEMPLATE_NAME");
  const tplName = rawTplName.toLowerCase() === "hello_world" ? "" : rawTplName;
  const tplLang = getCfg("WHATSAPP_OTP_TEMPLATE_LANG", "en_US") || "en_US";
  const preferMode = opts.preferMode || "auto";
  const redactList = [waToken, codeOnly].filter(Boolean);
  const maskedRecipient = maskPhoneForDiag(cleanPhone);

  if (!waToken || !waPhoneId) {
    return { ok: false, error: "WHATSAPP_ACCESS_TOKEN or WHATSAPP_PHONE_NUMBER_ID is missing in Studio → Secrets." };
  }
  if (!/^\d{10,22}$/.test(waPhoneId)) {
    return {
      ok: false,
      error: `WHATSAPP_PHONE_NUMBER_ID ("${redactWhatsappDiagText(waPhoneId, redactList)}") must be Meta's numeric Phone Number ID (e.g. 16 digits under Step 1), NOT the formatted +1 555 display phone number.`,
    };
  }

  const url = `https://graph.facebook.com/${waVer}/${encodeURIComponent(waPhoneId)}/messages`;
  const headers = { Authorization: `Bearer ${waToken}`, "Content-Type": "application/json" };

  // Ensure WABA webhook is auto-subscribed if we haven't confirmed it yet so async delivery receipts arrive!
  const [{ data: winRow }, { data: whDiagRow }] = await Promise.all([
    db.from("state").select("value").eq("key", "whatsapp_active_windows").maybeSingle(),
    db.from("state").select("value").eq("key", "whatsapp_webhook_diag").maybeSingle(),
  ]);
  let windowOpenKnown = false;
  let whDiagSeenWaba = "";
  let webhookHasPostTraffic = false;
  try {
    const wm = JSON.parse(winRow?.value || "{}");
    const lastIn = wm[cleanPhone] ? new Date(String(wm[cleanPhone])).getTime() : 0;
    windowOpenKnown = lastIn > 0 && Date.now() - lastIn < 24 * 3600_000;
  } catch {}
  try {
    const wd = JSON.parse(whDiagRow?.value || "{}");
    whDiagSeenWaba = String(wd?.waba_id_seen || "");
    webhookHasPostTraffic = Boolean(wd?.last_webhook_post_at);
  } catch {}

  if (!webhookHasPostTraffic) {
    await autoDiscoverAndSubscribeWaba(waToken, waVer, stored, whDiagSeenWaba).catch(() => {});
  }

  // 0) Explicit Starter Ping Mode ("hello_world") — pre-approved on ALL Meta test numbers, works even when 24h window is closed!
  if (preferMode === "hello_world") {
    const rHello = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: cleanPhone,
        type: "template",
        template: { name: "hello_world", language: { code: "en_US" } },
      }),
    });
    const dHello = await rHello.json().catch(() => ({}));
    const wamidHello = String(dHello?.messages?.[0]?.id || "");
    if (!rHello.ok || !wamidHello) {
      const parsedHelloErr = formatMetaGraphError(rHello.status, dHello, redactList);
      return {
        ok: false,
        http_status: rHello.status,
        meta_error_code: parsedHelloErr.code,
        recipient: maskedRecipient,
        recipient_exact: `+${cleanPhone}`,
        error: parsedHelloErr.formatted,
      };
    }
    const receiptHello = opts.awaitWebhookReceipt !== false ? await waitForWhatsappWamidReceipt(wamidHello, 2800) : null;
    if (receiptHello?.status === "failed") {
      return {
        ok: false,
        wamid: wamidHello,
        handset_status: "failed",
        meta_error_code: receiptHello.code || null,
        recipient: maskedRecipient,
        recipient_exact: `+${cleanPhone}`,
        error: `Meta rejected starter template asynchronously for +${cleanPhone}: ${receiptHello.error || "undeliverable"}`,
      };
    }
    return {
      ok: true,
      mode: "template:hello_world",
      wamid: wamidHello,
      api_accepted: true,
      delivery_confirmed: Boolean(receiptHello && ["sent", "delivered", "read"].includes(receiptHello.status)),
      handset_status: receiptHello?.status || "accepted",
      recipient: maskedRecipient,
      recipient_exact: `+${cleanPhone}`,
      http_status: rHello.status,
    };
  }

  let templateAttemptError = "";
  const isRealOtp = /^\d{6}$/.test(codeOnly) && codeOnly !== "000000";

  // Helper to send an approved OTP template (delivers 24/7 outside the 24h chat window!)
  const trySendOtpTemplate = async (): Promise<WhatsappOtpResult | null> => {
    if (!tplName) return null;
    const authTplPayloads = [
      {
        modeLabel: `template_auth:${tplName}`,
        components: [
          { type: "body", parameters: [{ type: "text", text: codeOnly }] },
          { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: codeOnly }] },
        ],
      },
      {
        modeLabel: `template_body:${tplName}`,
        components: [
          { type: "body", parameters: [{ type: "text", text: codeOnly }] },
        ],
      },
    ];

    for (const candidate of authTplPayloads) {
      const rTpl = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          messaging_product: "whatsapp",
          recipient_type: "individual",
          to: cleanPhone,
          type: "template",
          template: {
            name: tplName,
            language: { code: tplLang },
            components: candidate.components,
          },
        }),
      });
      const dTpl = await rTpl.json().catch(() => ({}));
      const wamidTpl = String(dTpl?.messages?.[0]?.id || "");
      const msgStatusTpl = String(dTpl?.messages?.[0]?.message_status || "accepted");

      if (rTpl.ok && wamidTpl) {
        const receiptTpl = opts.awaitWebhookReceipt ? await waitForWhatsappWamidReceipt(wamidTpl, 2600) : null;
        if (receiptTpl?.status === "failed") {
          templateAttemptError = `Template "${tplName}" failed asynchronously on Meta (${receiptTpl.error || "failed"})`;
          break;
        }
        await recordWhatsappOutboundDiag({
          ok: true,
          purpose: opts.purpose || "otp",
          mode: candidate.modeLabel,
          wamid: wamidTpl,
          api_accepted: true,
          handset_status: receiptTpl?.status || msgStatusTpl,
          recipient_masked: maskedRecipient,
          phone_number_id_tail: waPhoneId.slice(-4),
          http_status: rTpl.status,
        });
        return {
          ok: true,
          mode: candidate.modeLabel,
          wamid: wamidTpl,
          api_accepted: true,
          delivery_confirmed: Boolean(receiptTpl && ["sent", "delivered", "read"].includes(receiptTpl.status)),
          handset_status: receiptTpl?.status || msgStatusTpl,
          message_status: msgStatusTpl,
          recipient: maskedRecipient,
          recipient_exact: `+${cleanPhone}`,
          http_status: rTpl.status,
        };
      }

      const parsedTplErr = formatMetaGraphError(rTpl.status, dTpl, redactList);
      templateAttemptError = parsedTplErr.formatted;
      if (![131008, 132000, 132012, 132018, 100].includes(Number(parsedTplErr.code || 0))) {
        break;
      }
    }
    return null;
  };

  // 1) Production Approved Authentication / Utility Template Path
  if ((preferMode === "template" || (preferMode === "auto" && Boolean(tplName))) && (isRealOtp || preferMode === "template")) {
    if (!tplName) {
      return {
        ok: false,
        recipient: maskedRecipient,
        recipient_exact: `+${cleanPhone}`,
        error: "WHATSAPP_OTP_TEMPLATE_NAME is not configured yet. Click '⚡ Create 24/7 OTP Template' in Secrets → WhatsApp Setup to create & save an official Meta Authentication template in 1 click!",
      };
    }
    const tplSuccess = await trySendOtpTemplate();
    if (tplSuccess) return tplSuccess;
    if (preferMode === "template") {
      await recordWhatsappOutboundDiag({
        ok: false,
        purpose: opts.purpose || "otp_template_test",
        mode: `template:${tplName}`,
        recipient_masked: maskedRecipient,
        phone_number_id_tail: waPhoneId.slice(-4),
        error: templateAttemptError,
      });
      return {
        ok: false,
        recipient: maskedRecipient,
        recipient_exact: `+${cleanPhone}`,
        error: templateAttemptError,
      };
    }
  }

  // 2) Direct Text Delivery Path — always sends to Meta AND verifies real async webhook receipt so HTTP 200 + async #131047 never tricks Studio!
  const rText = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: cleanPhone,
      type: "text",
      text: { preview_url: false, body: messageText },
    }),
  });
  const dText = await rText.json().catch(() => ({}));
  const wamid = String(dText?.messages?.[0]?.id || "");
  const msgStatus = String(dText?.messages?.[0]?.message_status || "accepted");

  const sendHelloWorldWakeup = async (): Promise<boolean> => {
    try {
      const rPing = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          messaging_product: "whatsapp",
          recipient_type: "individual",
          to: cleanPhone,
          type: "template",
          template: { name: "hello_world", language: { code: "en_US" } },
        }),
      });
      return rPing.ok;
    } catch {
      return false;
    }
  };

  if (rText.ok && wamid) {
    // Wait briefly for Meta's async delivery worker webhook (Meta rejects closed 24h windows 0.5-2s AFTER returning HTTP 200 OK!)
    const waitMs = opts.awaitWebhookReceipt ? 3400 : (!windowOpenKnown && isRealOtp ? 2500 : 0);
    const receipt = waitMs > 0 ? await waitForWhatsappWamidReceipt(wamid, waitMs) : null;

    if (receipt?.status === "failed") {
      const asyncCode = Number(receipt.code || 0) || null;
      const isAsyncWindowClosed =
        asyncCode === 131047 ||
        asyncCode === 131026 ||
        /re-engagement|24\s*hour|window/i.test(String(receipt.error || ""));

      // If user clicked "Test Direct OTP" while an approved OTP template exists, try the 24/7 OTP template automatically!
      if (isAsyncWindowClosed && tplName && preferMode === "text" && isRealOtp) {
        const autoTpl = await trySendOtpTemplate();
        if (autoTpl) {
          return {
            ...autoTpl,
            warning: `Direct text was blocked by Meta (#131047: 24h chat window closed for +${cleanPhone}), so Studio automatically delivered via your 24/7 template (${tplName})!`,
          };
        }
      }

      const wakeupSent = isAsyncWindowClosed ? await sendHelloWorldWakeup() : false;
      const asyncErrMsg = isAsyncWindowClosed
        ? `Meta accepted HTTP 200 but dropped direct_text 1s later (${receipt.error || "Error #131047: 24-hour customer service window closed"} for ${maskedRecipient}). Registering a number in Meta Step 1/2 allowlists it, but Meta blocks custom text until that phone replies "Hi" to your +1 555 test number.${
            wakeupSent
              ? ` Studio just sent Meta's "hello_world" starter message to +${cleanPhone} — open WhatsApp on +${cleanPhone}, reply "Hi" to +1 (555) 628-6019, and click Test Direct OTP again!`
              : ""
          }`
        : `Meta accepted HTTP 200 but reported async handset failure for ${maskedRecipient}: ${receipt.error || "undeliverable"}`;

      await recordWhatsappOutboundDiag({
        ok: false,
        purpose: opts.purpose || "otp",
        mode: "direct_text",
        wamid,
        handset_status: "failed",
        meta_error_code: asyncCode,
        wakeup_ping_sent: wakeupSent,
        recipient_masked: maskedRecipient,
        phone_number_id_tail: waPhoneId.slice(-4),
        error: asyncErrMsg,
      });

      return {
        ok: false,
        wamid,
        api_accepted: true,
        delivery_confirmed: false,
        handset_status: "failed",
        meta_error_code: asyncCode,
        wakeup_ping_sent: wakeupSent,
        recipient: maskedRecipient,
        recipient_exact: `+${cleanPhone}`,
        error: asyncErrMsg,
      };
    }

    const confirmed = Boolean(receipt && ["sent", "delivered", "read"].includes(receipt.status));
    let unconfirmedWarning = "";
    if (!confirmed && !windowOpenKnown) {
      unconfirmedWarning =
        `Meta queued wamid ${wamid.slice(-10)} (HTTP 200), but no delivery receipt webhook arrived yet and ${maskedRecipient} has no recorded "Hi" reply in the last 24h. ` +
        `If the message did NOT pop up on +${cleanPhone}, Meta's 24h free-text window is closed for +${cleanPhone}: click "📨 Send Starter Ping (hello_world)" below, reply "Hi" on WhatsApp from +${cleanPhone}, and test again (and verify "messages" is subscribed in Meta App → Webhooks)!`;
    }

    await recordWhatsappOutboundDiag({
      ok: true,
      purpose: opts.purpose || (isRealOtp ? "otp" : "notification"),
      mode: "direct_text",
      wamid,
      api_accepted: true,
      delivery_confirmed: confirmed,
      handset_status: receipt?.status || msgStatus,
      window_open_known: windowOpenKnown,
      recipient_masked: maskedRecipient,
      phone_number_id_tail: waPhoneId.slice(-4),
      http_status: rText.status,
      warning: unconfirmedWarning || undefined,
    });

    return {
      ok: true,
      mode: "direct_text",
      wamid,
      api_accepted: true,
      delivery_confirmed: confirmed,
      handset_status: receipt?.status || msgStatus,
      message_status: msgStatus,
      window_open_known: windowOpenKnown,
      recipient: maskedRecipient,
      recipient_exact: `+${cleanPhone}`,
      http_status: rText.status,
      warning: unconfirmedWarning || undefined,
      template_fallback_error: templateAttemptError || undefined,
    };
  }

  const parsedErr = formatMetaGraphError(rText.status, dText, redactList);
  const wakeupPingSent = parsedErr.isWindowClosed && !tplName ? await sendHelloWorldWakeup() : false;
  const wakeupNote = wakeupPingSent
    ? ` (Studio just sent a 'hello_world' wake-up message to +${cleanPhone} — reply 'Hi' to it on WhatsApp to open instant text OTPs for 24h!)`
    : "";
  const combinedErr = templateAttemptError
    ? `Direct text failed (${parsedErr.formatted})${wakeupNote} | Configured template "${tplName}" also failed (${templateAttemptError})`
    : `${parsedErr.formatted}${wakeupNote}`;

  await recordWhatsappOutboundDiag({
    ok: false,
    purpose: opts.purpose || (isRealOtp ? "otp" : "notification"),
    mode: "direct_text",
    recipient_masked: maskedRecipient,
    phone_number_id_tail: waPhoneId.slice(-4),
    http_status: rText.status,
    meta_error_code: parsedErr.code,
    meta_error_subcode: parsedErr.subcode,
    fbtrace_id: parsedErr.fbtrace_id,
    wakeup_ping_sent: wakeupPingSent,
    error: combinedErr,
  });

  return {
    ok: false,
    http_status: rText.status,
    meta_error_code: parsedErr.code,
    meta_error_subcode: parsedErr.subcode,
    fbtrace_id: parsedErr.fbtrace_id,
    wakeup_ping_sent: wakeupPingSent,
    recipient: maskedRecipient,
    recipient_exact: `+${cleanPhone}`,
    error: combinedErr,
  };
}

async function handleWhatsappWebhook(req: Request, reqUrl: URL): Promise<Response> {
  const stored = await getStoredApiKeys();
  const getCfg = (k: string, def = "") => String(stored[k] || env(k) || def).trim();

  if (req.method === "GET") {
    const mode = reqUrl.searchParams.get("hub.mode") || "";
    const token = reqUrl.searchParams.get("hub.verify_token") || "";
    const challenge = reqUrl.searchParams.get("hub.challenge") || "";
    const expectedToken =
      getCfg("WHATSAPP_WEBHOOK_VERIFY_TOKEN") ||
      getCfg("TELEGRAM_WEBHOOK_SECRET") ||
      "arshad_media_studio_wa_verify";
    if (mode === "subscribe" && token && token === expectedToken) {
      try {
        const { data: prevDiag } = await db.from("state").select("value").eq("key", "whatsapp_webhook_diag").maybeSingle();
        const parsedPrev = prevDiag?.value ? JSON.parse(prevDiag.value) : {};
        await db.from("state").upsert({
          key: "whatsapp_webhook_diag",
          value: JSON.stringify({ ...parsedPrev, last_verified_get_at: new Date().toISOString() }),
        });
      } catch {}
      return new Response(challenge, {
        status: 200,
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      });
    }
    return new Response("Forbidden: WHATSAPP_WEBHOOK_VERIFY_TOKEN mismatch.", { status: 403 });
  }

  const payload = await req.json().catch(() => ({}));
  try {
    const entries = Array.isArray(payload?.entry) ? payload.entry : [];
    const nowIso = new Date().toISOString();
    const { data: prevDiagRow } = await db.from("state").select("value").eq("key", "whatsapp_webhook_diag").maybeSingle();
    let whDiag: Record<string, any> = {};
    try {
      whDiag = JSON.parse(prevDiagRow?.value || "{}");
    } catch {}
    whDiag.last_webhook_post_at = nowIso;

    for (const ent of entries) {
      if (ent?.id) whDiag.waba_id_seen = String(ent.id);
      for (const chg of ent?.changes || []) {
        const val = chg?.value || {};
        if (val?.metadata?.phone_number_id) {
          whDiag.phone_number_id_seen = String(val.metadata.phone_number_id);
        }
        if (val?.metadata?.display_phone_number) {
          whDiag.display_phone_seen = String(val.metadata.display_phone_number);
        }

        const statuses = Array.isArray(val?.statuses) ? val.statuses : [];
        if (statuses.length > 0) {
          const { data: wamidRow } = await db.from("state").select("value").eq("key", "whatsapp_wamid_statuses").maybeSingle();
          let wamidMap: Record<string, WhatsappWamidReceipt> = {};
          try { wamidMap = JSON.parse(wamidRow?.value || "{}"); } catch {}

          for (const st of statuses) {
            const statusName = String(st?.status || "").toLowerCase();
            const stWamid = String(st?.id || "");
            const stRecipient = maskPhoneForDiag(normalizeWhatsappRecipient(st?.recipient_id || ""));
            const stErrObj = Array.isArray(st?.errors) && st.errors[0] ? st.errors[0] : null;
            const stErrCode = stErrObj?.code ? Number(stErrObj.code) : null;
            const stErrText = stErrObj
              ? redactWhatsappDiagText(
                  `#${stErrObj.code || "?"} ${stErrObj.title || stErrObj.message || ""}${
                    stErrObj.error_data?.details ? ` — ${stErrObj.error_data.details}` : ""
                  }`
                )
              : "";

            whDiag.last_status_at = nowIso;
            whDiag.last_delivery_status = statusName || "unknown";
            whDiag.last_delivery_wamid = stWamid;
            whDiag.last_delivery_recipient = stRecipient;
            whDiag.last_delivery_error = statusName === "failed" ? (stErrText || "Failed on handset") : "";

            if (stWamid) {
              wamidMap[stWamid] = {
                status: statusName || "unknown",
                code: stErrCode,
                error: stErrText,
                recipient: stRecipient,
                at: nowIso,
              };
            }
          }
          const trimmedEntries = Object.entries(wamidMap).slice(-60);
          await db.from("state").upsert({
            key: "whatsapp_wamid_statuses",
            value: JSON.stringify(Object.fromEntries(trimmedEntries)),
          });
        }

        const msgs = Array.isArray(val?.messages) ? val.messages : [];
        for (const m of msgs) {
          const sender = normalizeWhatsappRecipient(m?.from || "");
          const btnReplyId = String(m?.interactive?.button_reply?.id || m?.button?.payload || "").trim();
          const btnReplyTitle = String(m?.interactive?.button_reply?.title || m?.button?.text || "").trim();
          const bodyTxt = String(btnReplyId || m?.text?.body || btnReplyTitle || "").trim();
          if (!sender) continue;

          whDiag.last_inbound_msg_at = nowIso;
          whDiag.last_inbound_sender = maskPhoneForDiag(sender);

          const { data: winRow } = await db.from("state").select("value").eq("key", "whatsapp_active_windows").maybeSingle();
          let winMap: Record<string, string> = {};
          try {
            winMap = JSON.parse(winRow?.value || "{}");
          } catch {}
          winMap[sender] = nowIso;
          await db.from("state").upsert({ key: "whatsapp_active_windows", value: JSON.stringify(winMap) });

          const waToken = getCfg("WHATSAPP_ACCESS_TOKEN");
          const waPhoneId = getCfg("WHATSAPP_PHONE_NUMBER_ID");
          let waVer = getCfg("WHATSAPP_GRAPH_VERSION", "v22.0");
          if (!/^v\d+\.\d+$/i.test(waVer)) waVer = "v22.0";
          const replyWa = async (txt: string) => {
            if (!waToken || !waPhoneId) return;
            await fetch(`https://graph.facebook.com/${waVer}/${encodeURIComponent(waPhoneId)}/messages`, {
              method: "POST",
              headers: { Authorization: `Bearer ${waToken}`, "Content-Type": "application/json" },
              body: JSON.stringify({
                messaging_product: "whatsapp",
                recipient_type: "individual",
                to: sender,
                type: "text",
                text: { preview_url: false, body: txt },
              }),
            }).catch(() => {});
          };

          const cmdMatch = bodyTxt.match(/^(?:✅\s*|❌\s*)?(approve|reject)(?:[\s:]+([A-Za-z0-9_-]+))?/i);
          if (cmdMatch) {
            const verb = cmdMatch[1].toLowerCase();
            const requestedJobId = (cmdMatch[2] || "").trim();
            const [otpPrefs, { data: allUsers = [] }] = await Promise.all([
              getUserOtpPrefs(),
              db.from("admin_users").select("id,username,role,active"),
            ]);
            const defaultAdminWa = normalizeWhatsappRecipient(getCfg("WHATSAPP_DEFAULT_ADMIN_PHONE"));
            const matchedUser = (allUsers || []).find((u: any) => {
              if (u.active === false || u.role === "viewer") return false;
              const uWa = normalizeWhatsappRecipient(otpPrefs[String(u.id)]?.whatsapp_phone || "");
              return (uWa && uWa === sender) || (u.role === "superadmin" && defaultAdminWa && defaultAdminWa === sender);
            });

            if (!matchedUser && (!defaultAdminWa || defaultAdminWa !== sender)) {
              await replyWa("⛔ This WhatsApp number is not authorized to approve or reject Studio videos.");
              continue;
            }

            let targetJob: any = null;
            if (requestedJobId) {
              const { data: j } = await db.from("jobs").select("*").eq("id", requestedJobId).maybeSingle();
              targetJob = j;
            } else {
              const { data: pendingList = [] } = await db
                .from("jobs")
                .select("*")
                .eq("status", "awaiting_approval")
                .order("created_at", { ascending: false })
                .limit(10);
              if (matchedUser && matchedUser.role !== "superadmin") {
                const omap = await getJobOwnershipMap();
                targetJob = pendingList.find((j: any) => isJobOwnedByUser(j.id, matchedUser, omap)) || null;
              } else {
                targetJob = pendingList[0] || null;
              }
            }

            if (!targetJob || targetJob.status !== "awaiting_approval") {
              await replyWa(targetJob ? `ℹ️ Video "${targetJob.title}" is already ${targetJob.status}.` : "ℹ️ No video is currently awaiting approval.");
              continue;
            }

            if (verb === "reject") {
              await db.from("jobs").update({ status: "rejected" }).eq("id", targetJob.id);
              await replyWa(`❌ Rejected "${targetJob.title}". Nothing will be uploaded.`);
            } else {
              try {
                const res = await approveAndUploadJob(String(targetJob.id));
                await replyWa(`🚀 Approved "${targetJob.title}"! ${res.message || "Publishing started."}`);
              } catch (e) {
                await replyWa(`⚠️ Approval dispatch failed: ${safeError(e)}`);
              }
            }
            continue;
          }

          if (/^(hi|hello|hey|start|otp|ping|test)\b/i.test(bodyTxt)) {
            await replyWa(
              "✅ Arshad Media Studio (@arshadMediaStudio) WhatsApp channel is active! Your 24-hour Meta window is refreshed — instant OTPs, video previews, upload alerts, and APPROVE / REJECT replies are ready."
            );
          }
        }
      }
    }

    await db.from("state").upsert({ key: "whatsapp_webhook_diag", value: JSON.stringify(whDiag) });
  } catch {}
  return json({ ok: true });
}

async function deliverFastOtp(opts: {
  user: any;
  code: string;
  purpose: string;
  ip: string;
  metadata: any;
  activeSessionNote?: string;
}): Promise<{ delivered_via: string; whatsapp_wamid?: string; whatsapp_warning?: string }> {
  const { user, code, purpose, ip, metadata, activeSessionNote } = opts;
  const [otpPrefs, userTz, stored] = await Promise.all([getUserOtpPrefs(), getUserTimezone(user.id), getStoredApiKeys()]);
  const pref = otpPrefs[String(user.id)] || {};
  const defaultWaPhone = normalizeWhatsappRecipient(stored.WHATSAPP_DEFAULT_ADMIN_PHONE || env("WHATSAPP_DEFAULT_ADMIN_PHONE") || "");
  const userWaPhone = normalizeWhatsappRecipient(pref.whatsapp_phone || "");
  const waPhone = userWaPhone || (user.role === "superadmin" || !user.telegram_chat_id ? defaultWaPhone : "");
  const waCredsReady = Boolean(
    (stored.WHATSAPP_ACCESS_TOKEN || env("WHATSAPP_ACCESS_TOKEN")) &&
    (stored.WHATSAPP_PHONE_NUMBER_ID || env("WHATSAPP_PHONE_NUMBER_ID"))
  );
  const tgChat = String(user.telegram_chat_id || stored.TELEGRAM_CHAT_ID || env("TELEGRAM_CHAT_ID") || "").trim();

  const channel: "telegram" | "whatsapp" | "both" = pref.otp_channel
    ? pref.otp_channel
    : waPhone && waCredsReady
    ? (tgChat && !user.telegram_chat_id ? "both" : !user.telegram_chat_id ? "whatsapp" : "telegram")
    : "telegram";

  const formattedTime = new Intl.DateTimeFormat("en-IN", {
    timeZone: userTz,
    dateStyle: "medium",
    timeStyle: "medium",
  }).format(new Date());

  const richMsg = [
    `🔐 Arshad Media Studio · ${purpose}`,
    `━━━━━━━━━━━━━━━━━━━━`,
    `🔢 OTP Code: ${code}`,
    `👤 Account: ${user.display_name} (@${user.username})`,
    `🛡️ Role: ${user.role}`,
    `🕒 Time: ${formattedTime} (${userTz})`,
    `🌐 IP: ${ip}`,
    `💻 Device: ${[metadata?.platform, metadata?.browser].filter(Boolean).join(" · ") || "Web Browser"}${metadata?.screen ? ` (${metadata.screen})` : ""}`,
    activeSessionNote ? `⚠️ Session: ${activeSessionNote}` : `✅ Session: Ready for single-device login`,
    `⏳ Valid: 15 minutes (this device only)`,
  ].join("\n");

  const tasks: Array<Promise<{ chan: string; ok: boolean; err?: string; wamid?: string; mode?: string }>> = [];
  if ((channel === "whatsapp" || channel === "both") && waPhone) {
    tasks.push(
      sendWhatsappOtp(waPhone, richMsg, code, { preferMode: "auto", purpose }).then((r) => ({
        chan: `WhatsApp (${r.mode || "Cloud API"})`,
        ok: r.ok,
        err: r.error,
        wamid: r.wamid,
        mode: r.mode,
      }))
    );
  }
  if ((channel === "telegram" || channel === "both" || !waPhone) && tgChat) {
    tasks.push(
      telegram("sendMessage", { chat_id: tgChat, text: richMsg })
        .then(() => ({ chan: user.telegram_chat_id ? "Personal Telegram" : "Admin Telegram", ok: true }))
        .catch((e) => ({ chan: "Telegram", ok: false, err: safeError(e) }))
    );
  }

  const settled = await Promise.all(tasks);
  const okItems = settled.filter((s) => s.ok);
  const waFailedItem = settled.find((s) => s.chan.startsWith("WhatsApp") && !s.ok);

  // Zero-lockout guarantee: if user selected WhatsApp-only and Meta fails (e.g. 24h window closed),
  // automatically deliver the OTP to Telegram backup so login is never blocked!
  if (!okItems.length && tgChat && channel === "whatsapp") {
    const cleanWaErr = redactWhatsappDiagText(waFailedItem?.err || "WhatsApp delivery failed", [code]);
    await telegram("sendMessage", {
      chat_id: tgChat,
      text: `${richMsg}\n\n⚠️ WhatsApp OTP Fallback Reason: ${cleanWaErr}`,
    });
    return {
      delivered_via: `Telegram backup (WhatsApp: ${cleanWaErr.slice(0, 140)})`,
      whatsapp_warning: cleanWaErr,
    };
  }
  if (!okItems.length) {
    throw new Error(
      settled.map((s) => `${s.chan}: ${redactWhatsappDiagText(s.err || "failed", [code])}`).join(" | ") ||
        "OTP delivery failed. Check WhatsApp/Telegram credentials in Studio → Secrets."
    );
  }

  const viaLabel = okItems.map((s) => s.chan).join(" + ");
  const warnSuffix = waFailedItem ? ` [⚠️ WhatsApp note: ${redactWhatsappDiagText(waFailedItem.err, [code]).slice(0, 120)}]` : "";
  return {
    delivered_via: `${viaLabel}${warnSuffix}`,
    whatsapp_wamid: okItems.find((s) => s.wamid)?.wamid,
    whatsapp_warning: waFailedItem ? redactWhatsappDiagText(waFailedItem.err, [code]) : undefined,
  };
}

async function revokeAllUserAccess(userId: string) {
  await Promise.all([
    db.from("admin_sessions").delete().eq("user_id", userId),
    db.from("admin_login_otps").update({ consumed_at: new Date().toISOString() }).eq("user_id", userId).is("consumed_at", null),
  ]);
}

async function resolveUserNotificationRouting(userId?: string, username?: string) {
  const [stored, otpPrefs] = await Promise.all([getStoredApiKeys(), getUserOtpPrefs()]);
  const defaultTg = String(stored.TELEGRAM_CHAT_ID || env("TELEGRAM_CHAT_ID") || "").trim();
  const defaultWa = String(stored.WHATSAPP_DEFAULT_ADMIN_PHONE || env("WHATSAPP_DEFAULT_ADMIN_PHONE") || "").trim();

  let uid = String(userId || "").trim();
  let personalTg = "";
  if (uid || username) {
    try {
      const q = uid
        ? db.from("admin_users").select("id,username,telegram_chat_id").eq("id", uid).maybeSingle()
        : db.from("admin_users").select("id,username,telegram_chat_id").eq("username", String(username || "").toLowerCase()).maybeSingle();
      const { data: uRow } = await q;
      if (uRow) {
        uid = String(uRow.id || uid);
        personalTg = String(uRow.telegram_chat_id || "").trim();
      }
    } catch {}
  }

  const pref = uid && otpPrefs[uid] ? otpPrefs[uid] : {};
  const waPhone = normalizeWhatsappRecipient(pref.whatsapp_phone || defaultWa || "");
  const tgChat = personalTg || defaultTg;
  const channel: "telegram" | "whatsapp" | "both" =
    pref.otp_channel || (waPhone && !personalTg ? "whatsapp" : "telegram");

  return { channel, tgChat, waPhone, defaultTg, defaultWa };
}

async function notifyUserOrAdmin(
  message: string,
  opts: { userId?: string; username?: string; jobId?: string } = {}
) {
  let uid = opts.userId || "";
  let uname = opts.username || "";
  if ((!uid && !uname) && opts.jobId) {
    try {
      const omap = await getJobOwnershipMap();
      const own = omap[String(opts.jobId)];
      if (own) {
        uid = own.user_id || "";
        uname = own.username || "";
      }
    } catch {}
  }
  const rt = await resolveUserNotificationRouting(uid, uname);
  const tasks: Array<Promise<any>> = [];
  if ((rt.channel === "telegram" || rt.channel === "both") && rt.tgChat) {
    tasks.push(telegram("sendMessage", { chat_id: rt.tgChat, text: message.slice(0, 3900) }).catch(() => {}));
  }
  if ((rt.channel === "whatsapp" || rt.channel === "both") && rt.waPhone) {
    tasks.push(sendWhatsappOtp(rt.waPhone, message.slice(0, 3800), "000000").catch(() => {}));
  }
  if (!tasks.length && rt.defaultTg) {
    tasks.push(telegram("sendMessage", { chat_id: rt.defaultTg, text: message.slice(0, 3900) }).catch(() => {}));
  }
  await Promise.all(tasks);
}

async function getSessionTimeouts(): Promise<{ default_minutes: number; users: Record<string, number> }> {
  const { data } = await db.from("state").select("value").eq("key", "admin_session_timeouts").maybeSingle();
  try {
    const parsed = JSON.parse(data?.value || "{}");
    const def = Math.max(5, Math.min(720, Number(parsed.default_minutes || Math.round(idleSeconds / 60) || 15)));
    return { default_minutes: def, users: parsed.users && typeof parsed.users === "object" ? parsed.users : {} };
  } catch {
    return { default_minutes: Math.max(5, Math.round(idleSeconds / 60) || 15), users: {} };
  }
}

async function getUserIdleSeconds(userId: string): Promise<{ seconds: number; minutes: number }> {
  const cfg = await getSessionTimeouts();
  const custom = Number(cfg.users?.[userId]);
  const minutes = Number.isFinite(custom) && custom >= 5 && custom <= 720 ? Math.round(custom) : cfg.default_minutes;
  return { seconds: minutes * 60, minutes };
}

async function telegram(method: string, payload: Record<string, unknown>) {
  const token = await getVaultOrEnv("TELEGRAM_BOT_TOKEN");
  if (!token) throw new Error("TELEGRAM_BOT_TOKEN is not configured in Studio → Secrets.");
  const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    const desc = await response.json().catch(() => ({}));
    throw new Error(desc?.description || `Telegram ${method} failed (${response.status}).`);
  }
  return response.json();
}

const ghHeaders = () => ({
  Authorization: `Bearer ${env("GITHUB_TOKEN")}`,
  Accept: "application/vnd.github+json",
  "X-GitHub-Api-Version": "2022-11-28",
  "User-Agent": "Arshad-Media-Admin",
});

async function githubDispatch(workflow: string, inputs: Record<string, string>) {
  const traceSess = edgeTraceStorage.getStore() || null;
  const runCall = async (tp: string) => {
    const withTp = tp ? { ...inputs, traceparent: tp } : inputs;
    let response = await fetch(
      `https://api.github.com/repos/${env("GITHUB_OWNER")}/${env("GITHUB_REPOSITORY")}/actions/workflows/${workflow}/dispatches`,
      {
        method: "POST",
        headers: ghHeaders(),
        body: JSON.stringify({ ref: env("GITHUB_BRANCH", "main"), inputs: withTp }),
      }
    );
    if (response.status === 422 && tp) {
      response = await fetch(
        `https://api.github.com/repos/${env("GITHUB_OWNER")}/${env("GITHUB_REPOSITORY")}/actions/workflows/${workflow}/dispatches`,
        {
          method: "POST",
          headers: ghHeaders(),
          body: JSON.stringify({ ref: env("GITHUB_BRANCH", "main"), inputs }),
        }
      );
    }
    if (!response.ok) {
      const errText = await response.text().catch(() => "");
      throw new Error(`GitHub workflow dispatch (${workflow}) failed (${response.status}): ${errText.slice(0, 140)}`);
    }
  };

  if (traceSess) {
    await traceSess.span(
      `github.dispatch.${workflow}`,
      {
        "github.workflow": workflow,
        "github.branch": env("GITHUB_BRANCH", "main"),
        "studio.manual_topic": String(inputs.manual_topic || "").slice(0, 120),
        "studio.duration": String(inputs.duration || ""),
        "studio.llm_provider": String(inputs.llm_provider || ""),
      },
      async (_setAttr, thisSpanId) => {
        const tp = traceSess.traceparentFor(thisSpanId);
        await runCall(tp);
      },
      undefined,
      3
    );
  } else {
    await runCall("");
  }
}

async function getStoredApiKeys(): Promise<Record<string, string>> {
  const { data } = await db.from("state").select("value").eq("key", "admin_provider_keys").maybeSingle();
  try {
    return JSON.parse(data?.value || "{}");
  } catch {
    return {};
  }
}

async function getYoutubeAccessToken(): Promise<string> {
  const stored = await getStoredApiKeys();
  const rawTokenJson = stored.YOUTUBE_TOKEN_JSON || env("YOUTUBE_TOKEN_JSON");
  const rawClientJson = stored.YOUTUBE_CLIENT_SECRETS_JSON || env("YOUTUBE_CLIENT_SECRETS_JSON");

  if (!rawTokenJson) {
    throw new Error(
      "Add YOUTUBE_TOKEN_JSON (and YOUTUBE_CLIENT_SECRETS_JSON) in Studio → Secrets (+ Add Secret / API) once to enable YouTube channel sync & video deletion."
    );
  }

  const tokenObj = JSON.parse(rawTokenJson);
  let clientId = tokenObj.client_id || "";
  let clientSecret = tokenObj.client_secret || "";
  const refreshToken = tokenObj.refresh_token || "";

  if ((!clientId || !clientSecret) && rawClientJson) {
    const parsedClient = JSON.parse(rawClientJson);
    const inner = parsedClient.installed || parsedClient.web || parsedClient;
    clientId = clientId || inner.client_id || "";
    clientSecret = clientSecret || inner.client_secret || "";
  }

  if (!refreshToken || !clientId || !clientSecret) {
    if (tokenObj.token) return String(tokenObj.token);
    throw new Error("YOUTUBE_TOKEN_JSON is missing refresh_token / client_id / client_secret.");
  }

  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    }),
  });
  if (!tokenRes.ok) {
    const tErr = await tokenRes.text().catch(() => "");
    if (/invalid_grant/i.test(tErr)) {
      throw new Error(
        "YouTube OAuth token expired/revoked (invalid_grant). Open Studio → Secrets → Core APIs → click '1. Open Google YouTube Consent' to generate & save a permanent non-expiring token in 20 seconds!"
      );
    }
    throw new Error(`YouTube OAuth token refresh failed (${tokenRes.status}): ${tErr.slice(0, 120)}`);
  }
  const refreshed = await tokenRes.json();
  return String(refreshed.access_token);
}

const YT_OAUTH_SCOPES = [
  "https://www.googleapis.com/auth/youtube.upload",
  "https://www.googleapis.com/auth/youtube",
  "https://www.googleapis.com/auth/youtube.force-ssl",
];

async function extractYoutubeClientCredentials(): Promise<{ clientId: string; clientSecret: string; redirectUri: string }> {
  const stored = await getStoredApiKeys();
  const rawClientJson = stored.YOUTUBE_CLIENT_SECRETS_JSON || env("YOUTUBE_CLIENT_SECRETS_JSON");
  const rawTokenJson = stored.YOUTUBE_TOKEN_JSON || env("YOUTUBE_TOKEN_JSON");

  let clientId = "";
  let clientSecret = "";
  let redirectUri = "http://localhost";

  if (rawClientJson) {
    try {
      const parsed = JSON.parse(rawClientJson);
      const inner = parsed.installed || parsed.web || parsed;
      clientId = String(inner.client_id || "").trim();
      clientSecret = String(inner.client_secret || "").trim();
      const uris = Array.isArray(inner.redirect_uris) ? inner.redirect_uris.map(String) : [];
      if (uris.length > 0) {
        const localMatch = uris.find((u: string) => u.startsWith("http://localhost") || u.startsWith("http://127.0.0.1"));
        const nonOob = uris.find((u: string) => !u.includes("urn:ietf:wg:oauth"));
        redirectUri = localMatch || nonOob || "http://localhost";
      }
    } catch {}
  }

  if ((!clientId || !clientSecret) && rawTokenJson) {
    try {
      const tok = JSON.parse(rawTokenJson);
      clientId = clientId || String(tok.client_id || "").trim();
      clientSecret = clientSecret || String(tok.client_secret || "").trim();
    } catch {}
  }

  if (!clientId || !clientSecret) {
    throw new Error("Save YOUTUBE_CLIENT_SECRETS_JSON in Secrets → Core APIs first so Studio knows your Google OAuth Client ID & Secret.");
  }
  return { clientId, clientSecret, redirectUri };
}

async function buildYoutubeOauthUrl() {
  const { clientId, redirectUri } = await extractYoutubeClientCredentials();
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: YT_OAUTH_SCOPES.join(" "),
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
  });
  return {
    ok: true,
    redirect_uri: redirectUri,
    auth_url: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`,
  };
}

async function exchangeYoutubeOauthCode(body: any, session: any, req: Request) {
  requireSuperadmin(session);
  const rawInput = String(body.code_or_url || "").trim();
  if (!rawInput) throw new Error("Paste the redirected http://localhost/?code=... URL (or code) from your browser address bar.");

  const { clientId, clientSecret, redirectUri: defaultRedirect } = await extractYoutubeClientCredentials();
  const explicitRedirect = String(body.redirect_uri || "").trim();
  let code = rawInput;
  let redirectUri = explicitRedirect || defaultRedirect || "http://localhost";

  if (rawInput.includes("code=")) {
    try {
      const fullUrl = rawInput.startsWith("http") ? rawInput : `http://localhost/?${rawInput.replace(/^\?/, "")}`;
      const u = new URL(fullUrl);
      code = u.searchParams.get("code") || "";
      if (!explicitRedirect && rawInput.startsWith("http://localhost")) {
        const candidateUri = `${u.protocol}//${u.host}${u.pathname === "/" && !defaultRedirect.endsWith("/") ? "" : u.pathname}`;
        redirectUri = (!defaultRedirect.includes("://localhost:") && candidateUri === "http://localhost/") ? defaultRedirect : candidateUri;
      }
    } catch {}
  }
  code = decodeURIComponent(code).trim();
  if (!code) throw new Error("Could not find an authorization code in the pasted value.");

  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
    }),
  });
  const tokenData = await tokenRes.json().catch(() => ({}));
  if (!tokenRes.ok || !tokenData.access_token) {
    const desc = tokenData.error_description || tokenData.error || `HTTP ${tokenRes.status}`;
    throw new Error(`Google token exchange failed: ${desc}`);
  }
  if (!tokenData.refresh_token) {
    throw new Error("Google did not return a refresh_token. Revoke previous app access at myaccount.google.com/permissions and try Step 1 again.");
  }

  let channelTitle = "Connected YouTube Channel";
  const chRes = await fetch("https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true", {
    headers: { Authorization: `Bearer ${tokenData.access_token}` },
  });
  if (chRes.ok) {
    const chJson = await chRes.json().catch(() => ({}));
    channelTitle = chJson?.items?.[0]?.snippet?.title || channelTitle;
  }

  const youtubeTokenJson = JSON.stringify({
    token: tokenData.access_token,
    refresh_token: tokenData.refresh_token,
    token_uri: "https://oauth2.googleapis.com/token",
    client_id: clientId,
    client_secret: clientSecret,
    scopes: YT_OAUTH_SCOPES,
  });

  await saveProviderKeys(
    {
      keys: { YOUTUBE_TOKEN_JSON: youtubeTokenJson },
      sync_github_secrets: true,
      update_github_secrets: true,
    },
    session,
    req
  );

  return {
    ok: true,
    channel_title: channelTitle,
    message: `Permanent YouTube OAuth token saved & synced everywhere for "${channelTitle}"!`,
  };
}

function extractYoutubeVideoId(url = ""): string {
  const m =
    String(url).match(/(?:v=|youtu\.be\/|shorts\/)([A-Za-z0-9_-]{11})/) ||
    String(url).match(/^([A-Za-z0-9_-]{11})$/);
  return m ? m[1] : "";
}

async function syncYoutubeChannel() {
  const accessToken = await getYoutubeAccessToken();
  const chRes = await fetch("https://www.googleapis.com/youtube/v3/channels?part=contentDetails,snippet&mine=true", {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!chRes.ok) throw new Error(`YouTube channel lookup failed (${chRes.status}).`);
  const chData = await chRes.json();
  const channel = chData?.items?.[0];
  const uploadsPlaylistId = channel?.contentDetails?.relatedPlaylists?.uploads;
  if (!uploadsPlaylistId) throw new Error("No uploads playlist found on the connected YouTube channel.");

  const plRes = await fetch(
    `https://www.googleapis.com/youtube/v3/playlistItems?part=snippet,status&maxResults=50&playlistId=${encodeURIComponent(uploadsPlaylistId)}`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (!plRes.ok) throw new Error(`YouTube playlist fetch failed (${plRes.status}).`);
  const plData = await plRes.json();
  const items = plData?.items || [];

  const { data: existingJobs = [] } = await db.from("jobs").select("id,youtube_url");
  const knownVideoIds = new Set<string>();
  for (const j of existingJobs) {
    const vid = extractYoutubeVideoId(j.youtube_url || "");
    if (vid) knownVideoIds.add(vid);
  }

  let imported = 0;
  for (const item of items) {
    const videoId = item?.snippet?.resourceId?.videoId;
    if (!videoId || knownVideoIds.has(videoId)) continue;
    const publishedAt = item?.snippet?.publishedAt || new Date().toISOString();
    const title = String(item?.snippet?.title || "YouTube Video").slice(0, 120);
    const description = String(item?.snippet?.description || "").slice(0, 4000);
    const thumb =
      item?.snippet?.thumbnails?.high?.url ||
      item?.snippet?.thumbnails?.medium?.url ||
      item?.snippet?.thumbnails?.default?.url ||
      "";
    const privacy = item?.status?.privacyStatus || "public";
    const ytUrl = `https://www.youtube.com/shorts/${videoId}`;
    const jobId = `yt-${videoId}`;

    const { error } = await db.from("jobs").upsert({
      id: jobId,
      run_date: `${String(publishedAt).slice(0, 10)}-${jobId}`,
      topic: "Synced from YouTube",
      title,
      description,
      script: "",
      upload_target: channel?.snippet?.title || "YouTube Channel",
      sources_json: "[]",
      video_path: ytUrl,
      thumbnail_path: thumb,
      youtube_url: ytUrl,
      status: "uploaded",
      created_at: publishedAt,
      expires_at: publishedAt,
      privacy_status: privacy,
      narration_language: "YouTube Sync",
      subtitle_language: "—",
      voice_label: "YouTube Channel",
      visual_mode: "YouTube",
    });
    if (!error) {
      imported++;
      knownVideoIds.add(videoId);
    }
  }

  return {
    ok: true,
    imported,
    total_scanned: items.length,
    channel_title: channel?.snippet?.title || "YouTube",
    message:
      imported > 0
        ? `Synced ${imported} new video(s) from "${channel?.snippet?.title || "YouTube"}" into Dashboard History!`
        : `All ${items.length} YouTube channel videos are already synced in your dashboard.`,
  };
}

async function youtubeAnalytics() {
  const accessToken = await getYoutubeAccessToken();
  const chRes = await fetch(
    "https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics,contentDetails&mine=true",
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (!chRes.ok) throw new Error(`YouTube channel stats lookup failed (${chRes.status}).`);
  const chData = await chRes.json();
  const ch = chData?.items?.[0];
  if (!ch) throw new Error("No connected YouTube channel found.");

  const uploadsId = ch?.contentDetails?.relatedPlaylists?.uploads;
  const videoIds: string[] = [];
  let pageToken = "";
  for (let page = 0; page < 3; page++) {
    const plUrl = `https://www.googleapis.com/youtube/v3/playlistItems?part=snippet&maxResults=50&playlistId=${encodeURIComponent(
      uploadsId
    )}${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ""}`;
    const plRes = await fetch(plUrl, { headers: { Authorization: `Bearer ${accessToken}` } });
    if (!plRes.ok) break;
    const plData = await plRes.json();
    for (const item of plData.items || []) {
      const vid = item?.snippet?.resourceId?.videoId;
      if (vid && !videoIds.includes(vid)) videoIds.push(vid);
    }
    pageToken = plData.nextPageToken || "";
    if (!pageToken) break;
  }

  const { data: studioRows = [] } = await db.from("jobs").select("id,youtube_url");
  const studioVideoIds = new Set<string>();
  for (const r of studioRows) {
    if (!String(r.id || "").startsWith("yt-") && r.youtube_url) {
      const vid = extractYoutubeVideoId(r.youtube_url);
      if (vid) studioVideoIds.add(vid);
    }
  }

  const videos: any[] = [];
  for (let i = 0; i < videoIds.length; i += 50) {
    const batch = videoIds.slice(i, i + 50);
    const vRes = await fetch(
      `https://www.googleapis.com/youtube/v3/videos?part=snippet,statistics,contentDetails,status&id=${encodeURIComponent(batch.join(","))}`,
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );
    if (!vRes.ok) continue;
    const vData = await vRes.json();
    for (const v of vData.items || []) {
      videos.push({
        video_id: v.id,
        title: v.snippet?.title || "Untitled",
        published_at: v.snippet?.publishedAt || "",
        thumbnail: v.snippet?.thumbnails?.medium?.url || v.snippet?.thumbnails?.default?.url || "",
        privacy: v.status?.privacyStatus || "private",
        source: studioVideoIds.has(v.id) ? "studio" : "external",
        views: Number(v.statistics?.viewCount || 0),
        likes: Number(v.statistics?.likeCount || 0),
        comments: Number(v.statistics?.commentCount || 0),
        url: `https://www.youtube.com/shorts/${v.id}`,
      });
    }
  }

  const allVideoViews = videos.reduce((s, v) => s + v.views, 0);
  const totalLikes = videos.reduce((s, v) => s + v.likes, 0);
  const totalComments = videos.reduce((s, v) => s + v.comments, 0);

  return {
    ok: true,
    channel: {
      title: ch.snippet?.title || "YouTube Channel",
      subscribers: Number(ch.statistics?.subscriberCount || 0),
      public_channel_views: Number(ch.statistics?.viewCount || 0),
      all_video_views: allVideoViews,
      total_likes: totalLikes,
      total_comments: totalComments,
      video_count: videos.length || Number(ch.statistics?.videoCount || 0),
    },
    videos: videos.sort((a, b) => b.views - a.views),
  };
}


async function getInstagramCreds(): Promise<{ accountId: string; accessToken: string; graphBase: string }> {
  const stored = await getStoredApiKeys();
  const accountId = (stored.INSTAGRAM_ACCOUNT_ID || env("INSTAGRAM_ACCOUNT_ID")).trim();
  const accessToken = (stored.INSTAGRAM_ACCESS_TOKEN || env("INSTAGRAM_ACCESS_TOKEN")).trim();
  const version = (stored.INSTAGRAM_GRAPH_VERSION || env("INSTAGRAM_GRAPH_VERSION", "v22.0")).trim() || "v22.0";
  if (!accountId || !accessToken) {
    throw new Error(
      "Add INSTAGRAM_ACCOUNT_ID and INSTAGRAM_ACCESS_TOKEN in Studio → Secrets (+ Add Secret / API) to enable Instagram."
    );
  }
  const host = accessToken.startsWith("IG") ? "https://graph.instagram.com" : "https://graph.facebook.com";
  return { accountId, accessToken, graphBase: `${host}/${version}` };
}

async function igFetch(url: string, init?: RequestInit) {
  const res = await fetch(url, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data?.error) {
    const err = data?.error || {};
    const msg = err.error_user_msg || err.message || `Instagram API failed (${res.status})`;
    throw new Error(String(msg).slice(0, 260));
  }
  return data;
}

async function syncInstagramAccount() {
  const { accountId, accessToken, graphBase } = await getInstagramCreds();
  const profile = await igFetch(
    `${graphBase}/${accountId}?fields=id,username,name&access_token=${encodeURIComponent(accessToken)}`
  );
  const listData = await igFetch(
    `${graphBase}/${accountId}/media?fields=id,caption,media_type,media_product_type,permalink,thumbnail_url,media_url,timestamp,like_count,comments_count,is_comment_enabled&limit=50&access_token=${encodeURIComponent(
      accessToken
    )}`
  );
  const items = Array.isArray(listData?.data) ? listData.data : [];

  const { data: existingJobs, error: existingErr } = await db.from("jobs").select("id,instagram_media_id");
  if (existingErr) {
    if (/instagram_media_id|column/i.test(existingErr.message || "")) {
      throw new Error(
        "Instagram database columns are missing in Supabase. Run the SQL migration in Supabase Dashboard → SQL Editor first."
      );
    }
    throw existingErr;
  }
  const knownIds = new Set<string>(
    (existingJobs || []).map((j: any) => String(j.instagram_media_id || "")).filter(Boolean)
  );

  let imported = 0;
  let updated = 0;
  for (const item of items) {
    const mediaId = String(item.id || "");
    if (!mediaId) continue;
    const caption = String(item.caption || "").slice(0, 2200);
    const title = (caption.split("\n")[0] || `Instagram ${item.media_product_type || item.media_type || "Post"}`).slice(0, 120);
    const ts = item.timestamp || new Date().toISOString();
    const thumb = item.thumbnail_url || item.media_url || "";
    const permalink = item.permalink || `https://www.instagram.com/reel/${mediaId}/`;
    const commentEnabled = item.is_comment_enabled !== false;

    if (knownIds.has(mediaId)) {
      await db
        .from("jobs")
        .update({
          instagram_url: permalink,
          instagram_caption: caption,
          instagram_status: "published",
          instagram_comment_enabled: commentEnabled,
        })
        .eq("instagram_media_id", mediaId);
      updated++;
      continue;
    }

    const jobId = `ig-${mediaId}`;
    const { error } = await db.from("jobs").upsert({
      id: jobId,
      run_date: `${String(ts).slice(0, 10)}-${jobId}`,
      topic: "Synced from Instagram",
      title,
      description: caption,
      script: "",
      upload_target: `@${profile.username || "instagram"}`,
      sources_json: "[]",
      video_path: item.media_url || permalink,
      thumbnail_path: thumb,
      youtube_url: null,
      status: "uploaded",
      created_at: ts,
      expires_at: ts,
      privacy_status: "public",
      narration_language: "Instagram Sync",
      subtitle_language: "—",
      voice_label: `@${profile.username || "instagram"}`,
      visual_mode: item.media_product_type || item.media_type || "REELS",
      publish_to_youtube: false,
      publish_to_instagram: true,
      instagram_media_id: mediaId,
      instagram_url: permalink,
      instagram_status: "published",
      instagram_caption: caption,
      instagram_share_to_feed: true,
      instagram_comment_enabled: commentEnabled,
    });
    if (!error) {
      imported++;
      knownIds.add(mediaId);
    }
  }

  // Prune stale pure-sync ig-* records that were deleted directly on Instagram
  let pruned = 0;
  if (items.length < 50) {
    const liveIds = new Set<string>(items.map((it: any) => String(it.id || "")).filter(Boolean));
    for (const row of existingJobs || []) {
      const rid = String(row.id || "");
      const mid = String(row.instagram_media_id || "");
      if (rid.startsWith("ig-") && mid && !liveIds.has(mid)) {
        await db.from("jobs").delete().eq("id", rid);
        pruned++;
      }
    }
  }

  return {
    ok: true,
    imported,
    updated,
    pruned,
    username: profile.username || "",
    message:
      imported > 0
        ? `Synced ${imported} new Instagram post(s) from @${profile.username} (refreshed ${updated}${pruned ? `, removed ${pruned} deleted` : ""}).`
        : `Refreshed ${updated} Instagram post(s) from @${profile.username}${pruned ? ` (removed ${pruned} deleted)` : ""}.`,
  };
}

async function updateInstagramMedia(body: any) {
  const jobId = String(body.job_id || "").trim();
  if (!jobId) throw new Error("Missing job_id.");
  const { data: job } = await db.from("jobs").select("*").eq("id", jobId).maybeSingle();
  if (!job) throw new Error("Video record not found.");

  const caption =
    body.instagram_caption !== undefined ? String(body.instagram_caption).slice(0, 2200) : job.instagram_caption;
  const shareToFeed =
    body.instagram_share_to_feed !== undefined
      ? Boolean(body.instagram_share_to_feed)
      : Boolean(job.instagram_share_to_feed ?? true);
  const commentEnabled =
    body.instagram_comment_enabled !== undefined
      ? Boolean(body.instagram_comment_enabled)
      : Boolean(job.instagram_comment_enabled ?? true);

  const prevCommentEnabled = Boolean(job.instagram_comment_enabled ?? true);
  const commentToggled =
    body.instagram_comment_enabled !== undefined && commentEnabled !== prevCommentEnabled;

  let apiCommentUpdated = false;
  let apiCommentWarning = "";
  if (job.instagram_media_id && commentToggled) {
    try {
      const { accessToken, graphBase } = await getInstagramCreds();
      await igFetch(
        `${graphBase}/${job.instagram_media_id}?comment_enabled=${commentEnabled ? "true" : "false"}&access_token=${encodeURIComponent(
          accessToken
        )}`,
        { method: "POST" }
      );
      apiCommentUpdated = true;
    } catch (err) {
      apiCommentWarning =
        `Saved local notes, but Meta blocked live comment toggle (${safeError(err)}). ` +
        "Required Meta permissions: instagram_basic, instagram_manage_comments, pages_read_engagement (and ads_read if Page is in Business Portfolio). You can also toggle comments directly in the Instagram app.";
    }
  }

  const updates: Record<string, any> = {
    instagram_caption: caption,
    instagram_share_to_feed: shareToFeed,
    instagram_comment_enabled: apiCommentWarning ? prevCommentEnabled : commentEnabled,
  };
  if (body.publish_to_instagram !== undefined && !job.instagram_media_id) {
    updates.publish_to_instagram = Boolean(body.publish_to_instagram);
    updates.instagram_status = Boolean(body.publish_to_instagram) ? "pending" : null;
  }

  const { error } = await db.from("jobs").update(updates).eq("id", jobId);
  if (error) throw error;

  return {
    ok: true,
    api_comment_updated: apiCommentUpdated,
    warning: apiCommentWarning || undefined,
    message: apiCommentWarning
      ? apiCommentWarning
      : job.instagram_media_id
      ? apiCommentUpdated
        ? "Updated Instagram comment settings live via Meta API and saved local caption notes."
        : "Saved local Instagram caption notes (Meta API does not allow remote caption edits—open the Reel on Instagram to edit live text)."
      : "Updated Instagram caption & Reel settings for upcoming publish.",
  };
}

async function deleteInstagramMedia(body: any, session?: any) {
  const jobId = String(body.job_id || "").trim();
  const removeFromStudio = Boolean(body.remove_from_studio);
  const clearFromIgTab = Boolean(body.clear_from_ig_tab);
  if (!jobId) throw new Error("Missing job_id.");

  const { data: job } = await db.from("jobs").select("*").eq("id", jobId).maybeSingle();
  if (!job) throw new Error("Video record not found.");
  if (session && session.user?.role !== "superadmin") {
    const ownerMap = await getJobOwnershipMap();
    if (!isJobOwnedByUser(jobId, session.user, ownerMap)) {
      throw new Error("Permission denied: Operators can only remove their own videos.");
    }
    if (job.instagram_media_id) {
      throw new Error("Superadmin permission is required to delete live published Reels from the Instagram account.");
    }
  }

  let igDeleted = false;
  let alreadyMissingOnIg = false;
  if (job.instagram_media_id) {
    const { accessToken, graphBase } = await getInstagramCreds();
    const res = await fetch(
      `${graphBase}/${job.instagram_media_id}?access_token=${encodeURIComponent(accessToken)}`,
      { method: "DELETE" }
    );
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      const code = errBody?.error?.code;
      const subcode = errBody?.error?.error_subcode;
      const msg = String(errBody?.error?.error_user_msg || errBody?.error?.message || `HTTP ${res.status}`);
      const isAlreadyGone =
        res.status === 404 ||
        (res.status === 400 && (code === 100 || subcode === 33 || /does not exist/i.test(msg)));
      if (isAlreadyGone) {
        alreadyMissingOnIg = true;
      } else {
        throw new Error(
          `Instagram API delete failed (${msg}). Ensure your Meta token includes instagram_manage_contents on a Facebook-linked Business account.`
        );
      }
    }
    igDeleted = true;
  }

  const isPureIgSync = String(job.id).startsWith("ig-") || job.topic === "Synced from Instagram";
  if (removeFromStudio || isPureIgSync) {
    if (!isPureIgSync) {
      await deleteCloudinaryJobAssets(job).catch(() => false);
    }
    await db.from("jobs").delete().eq("id", jobId);
    return {
      ok: true,
      instagram_deleted: igDeleted,
      message: alreadyMissingOnIg
        ? `Removed "${job.title}" from Dashboard History (already deleted on Instagram).`
        : igDeleted
        ? `Deleted "${job.title}" from Instagram and Dashboard History.`
        : `Removed "${job.title}" from Dashboard History.`,
    };
  }

  if (clearFromIgTab || !job.instagram_media_id) {
    await db
      .from("jobs")
      .update({
        publish_to_instagram: false,
        instagram_media_id: null,
        instagram_url: null,
        instagram_status: null,
        instagram_error: null,
      })
      .eq("id", jobId);

    return {
      ok: true,
      instagram_deleted: igDeleted,
      message: `Removed "${job.title}" from the Instagram tab (Studio & YouTube record kept).`,
    };
  }

  await db
    .from("jobs")
    .update({
      instagram_media_id: null,
      instagram_url: null,
      instagram_status: "deleted",
      instagram_error: null,
    })
    .eq("id", jobId);

  return {
    ok: true,
    instagram_deleted: igDeleted,
    message: alreadyMissingOnIg
      ? `Marked "${job.title}" as deleted (already removed on Instagram). Click Remove to clear it from this list.`
      : `Deleted "${job.title}" from Instagram (Studio/YouTube record kept). Click Remove to clear it from this list.`,
  };
}

async function setUploadStatusWithoutHidingActiveGen(nextUploadStatus: string, stageMsg: string, jobId: string) {
  const { data: stRows = [] } = await db
    .from("state")
    .select("key,value")
    .in("key", ["generation_status", "generation_updated_at"]);
  const stMap = Object.fromEntries((stRows || []).map((r: any) => [r.key, r.value]));
  const curStatus = String(stMap.generation_status || "idle");
  const curUpdatedMs = stMap.generation_updated_at ? new Date(stMap.generation_updated_at).getTime() : 0;
  const isFreshGenRunning =
    ["queued", "running"].includes(curStatus) &&
    curUpdatedMs > 0 &&
    Date.now() - curUpdatedMs < 12 * 60_000;

  if (isFreshGenRunning) {
    // Keep `generation_status` / `generation_stage` focused on the actively generating video;
    // the upload job's own DB row (`status: approved / uploading`) already renders as a parallel Uploading tab!
    await db.from("state").upsert([{ key: "current_job_id", value: jobId }]);
    return;
  }
  await db.from("state").upsert([
    { key: "generation_status", value: nextUploadStatus },
    { key: "generation_stage", value: stageMsg },
    { key: "generation_updated_at", value: new Date().toISOString() },
    { key: "current_job_id", value: jobId },
  ]);
}

let _ghLiveRunsCache: { ts: number; runs: any[] } = { ts: 0, runs: [] };

async function fetchLiveGithubActiveRuns(): Promise<any[]> {
  if (Date.now() - _ghLiveRunsCache.ts < 4500) return _ghLiveRunsCache.runs;
  if (!env("GITHUB_TOKEN") || !env("GITHUB_OWNER") || !env("GITHUB_REPOSITORY")) return [];
  const base = `https://api.github.com/repos/${env("GITHUB_OWNER")}/${env("GITHUB_REPOSITORY")}/actions/runs`;
  const found: any[] = [];
  const seenIds = new Set<string>();
  await Promise.all(
    ["in_progress", "queued"].map(async (st) => {
      try {
        const res = await fetch(`${base}?status=${st}&per_page=10`, { headers: ghHeaders() });
        if (!res.ok) return;
        const data = await res.json().catch(() => ({}));
        for (const r of data?.workflow_runs || []) {
          const rid = String(r?.id || "");
          if (!rid || seenIds.has(rid)) continue;
          const name = String(r?.name || "");
          const pathStr = String(r?.path || "");
          const disp = String(r?.display_title || name);
          if (/deploy|pages/i.test(name) || /pages/i.test(pathStr)) continue;
          seenIds.add(rid);
          const isUpload = /upload/i.test(name) || /upload-approved/i.test(pathStr);
          const cleanTitle =
            disp
              .replace(/^(?:manual|schedule|workflow_dispatch|adhoc):[a-z0-9_-]+\s*·\s*/i, "")
              .replace(/^generate-video\s*·\s*/i, "")
              .trim() || name;
          const startedIso = r.run_started_at || r.created_at || new Date().toISOString();
          const elapsedSec = Math.max(0, (Date.now() - new Date(startedIso).getTime()) / 1000);
          const estProg =
            st === "queued"
              ? 8
              : isUpload
              ? 90
              : Math.min(88, Math.max(15, Math.round(14 + (elapsedSec / 210) * 74)));
          found.push({
            gh_run_id: rid,
            kind: isUpload ? "upload" : "generate",
            label: isUpload ? "Uploading" : "Generating",
            title: cleanTitle,
            status: st === "queued" ? "queued" : isUpload ? "uploading" : "running",
            stage:
              st === "queued"
                ? `Queued on GitHub Actions: ${cleanTitle}`
                : `${isUpload ? "Uploading" : "Generating"}: ${cleanTitle} (GitHub run #${r.run_number || ""})`,
            progress: estProg,
            started_at: startedIso,
            updated_at: r.updated_at || startedIso,
          });
        }
      } catch {}
    })
  );
  _ghLiveRunsCache = { ts: Date.now(), runs: found };
  return found;
}

async function publishInstagramJob(jobId: string) {
  const { data: job } = await db
    .from("jobs")
    .select("id,title,video_path,status,youtube_url,publish_to_youtube")
    .eq("id", jobId)
    .maybeSingle();
  if (!job) throw new Error("Video record not found.");
  if (!String(job.video_path || "").startsWith("https://")) {
    throw new Error("A public HTTPS Cloudinary video URL is required to publish to Instagram Reels.");
  }
  const updates: Record<string, any> = {
    publish_to_instagram: true,
    instagram_status: "pending",
    instagram_error: null,
    status: job.status === "awaiting_approval" ? "approved" : job.status,
  };
  // Clicking "Post to IG" must NEVER trigger a YouTube upload on an un-uploaded video
  if (!job.youtube_url) {
    updates.publish_to_youtube = false;
  }
  await db.from("jobs").update(updates).eq("id", jobId);

  try {
    await githubDispatch(env("GITHUB_UPLOAD_WORKFLOW", "upload-approved.yml"), {
      job_id: jobId,
      platform: "instagram",
    });
  } catch (err) {
    const msg = safeError(err);
    await db
      .from("jobs")
      .update({ instagram_status: "failed", instagram_error: msg })
      .eq("id", jobId);
    throw err;
  }
  await setUploadStatusWithoutHidingActiveGen("uploading", `Instagram Reel publish dispatched for "${job.title}"`, jobId);
  return { ok: true, message: `Instagram Reel publish started for "${job.title}".` };
}

async function instagramAnalytics() {
  const { accountId, accessToken, graphBase } = await getInstagramCreds();

  const profile = await igFetch(
    `${graphBase}/${accountId}?fields=id,username,name,profile_picture_url,followers_count,follows_count,media_count&access_token=${encodeURIComponent(
      accessToken
    )}`
  );

  const rawMedia: any[] = [];
  let nextUrl = `${graphBase}/${accountId}/media?fields=id,caption,media_type,media_product_type,permalink,thumbnail_url,media_url,timestamp,like_count,comments_count,is_comment_enabled&limit=30&access_token=${encodeURIComponent(
    accessToken
  )}`;
  for (let page = 0; page < 2 && nextUrl; page++) {
    const pageData = await igFetch(nextUrl);
    rawMedia.push(...(pageData?.data || []));
    nextUrl = pageData?.paging?.next || "";
  }

  const { data: studioRows } = await db.from("jobs").select("id,instagram_media_id");
  const studioMediaIds = new Set<string>();
  for (const r of studioRows || []) {
    if (!String(r.id || "").startsWith("ig-") && r.instagram_media_id) {
      studioMediaIds.add(String(r.instagram_media_id));
    }
  }

  const fetchInsights = async (m: any) => {
    const metrics: Record<string, number> = {
      views: 0,
      reach: 0,
      likes: Number(m.like_count || 0),
      comments: Number(m.comments_count || 0),
      shares: 0,
      saved: 0,
      total_interactions: 0,
    };
    const metricSets = [
      "views,reach,likes,comments,shares,saved,total_interactions",
      "reach,saved,shares,total_interactions",
    ];
    for (const metricList of metricSets) {
      try {
        const ins = await igFetch(
          `${graphBase}/${m.id}/insights?metric=${metricList}&access_token=${encodeURIComponent(accessToken)}`
        );
        for (const row of ins?.data || []) {
          const val = Number(row?.values?.[0]?.value ?? 0);
          if (row.name in metrics) metrics[row.name] = val;
        }
        break;
      } catch {
        // Fallback to reduced metric set for older/non-Reel posts
      }
    }
    const caption = String(m.caption || "").trim();
    return {
      media_id: String(m.id),
      title: (caption.split("\n")[0] || `Instagram ${m.media_product_type || m.media_type || "Post"}`).slice(0, 120),
      caption,
      media_type: String(m.media_product_type || m.media_type || "REELS"),
      published_at: m.timestamp || "",
      thumbnail: m.thumbnail_url || m.media_url || "",
      url: m.permalink || `https://www.instagram.com/reel/${m.id}/`,
      comment_enabled: m.is_comment_enabled !== false,
      source: studioMediaIds.has(String(m.id)) ? "studio" : "external",
      ...metrics,
    };
  };

  const media: any[] = [];
  for (let i = 0; i < rawMedia.length; i += 6) {
    const chunk = await Promise.all(rawMedia.slice(i, i + 6).map(fetchInsights));
    media.push(...chunk);
  }

  return {
    ok: true,
    account: {
      id: profile.id,
      username: profile.username || "instagram",
      name: profile.name || profile.username || "Instagram Professional",
      profile_picture_url: profile.profile_picture_url || "",
      followers: Number(profile.followers_count || 0),
      follows: Number(profile.follows_count || 0),
      media_count: Number(profile.media_count || media.length),
      all_views: media.reduce((s, x) => s + x.views, 0),
      all_reach: media.reduce((s, x) => s + x.reach, 0),
      total_likes: media.reduce((s, x) => s + x.likes, 0),
      total_comments: media.reduce((s, x) => s + x.comments, 0),
      total_shares: media.reduce((s, x) => s + x.shares, 0),
      total_saves: media.reduce((s, x) => s + x.saved, 0),
    },
    media: media.sort((a, b) => b.views - a.views),
  };
}

async function sha1Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function extractCloudinaryPublicId(url: string): string | null {
  const clean = String(url || "").split("?")[0].trim();
  if (!clean || !clean.includes("cloudinary.com")) return null;
  const m = clean.match(/\/(?:video|image|raw)\/upload\/(?:v\d+\/)?(.+)$/) || clean.match(/\/upload\/(?:v\d+\/)?(.+)$/);
  if (!m?.[1]) return null;
  let part = m[1];
  if (part.includes("/arshad-media/") && !part.startsWith("arshad-media/")) {
    part = "arshad-media/" + part.split("/arshad-media/")[1];
  }
  part = part.replace(/^v\d+\//, "").replace(/\.[a-zA-Z0-9]{2,5}$/, "");
  return part || null;
}

async function destroyCloudinaryPublicId(
  publicId: string,
  resourceType: "video" | "image",
  creds: { cloud_name: string; api_key: string; api_secret: string }
): Promise<boolean> {
  if (!publicId || !creds.cloud_name || !creds.api_key || !creds.api_secret) return false;
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = await sha1Hex(`invalidate=true&public_id=${publicId}&timestamp=${timestamp}${creds.api_secret}`);
  const form = new URLSearchParams({
    public_id: publicId,
    timestamp: String(timestamp),
    api_key: creds.api_key,
    invalidate: "true",
    signature,
  });
  try {
    const res = await fetch(`https://api.cloudinary.com/v1_1/${creds.cloud_name}/${resourceType}/destroy`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    });
    const out = await res.json().catch(() => ({}));
    return out?.result === "ok" || out?.result === "not found";
  } catch {
    return false;
  }
}

async function deleteCloudinaryJobAssets(job: {
  id?: string | null;
  video_path?: string | null;
  thumbnail_path?: string | null;
}): Promise<boolean> {
  const creds = await resolveCloudinaryCreds();
  if (!creds.cloud_name || !creds.api_key || !creds.api_secret) return false;

  const jid = String(job?.id || "").trim();
  const isStudioJob = Boolean(jid) && !jid.startsWith("yt-") && !jid.startsWith("ig-") && !jid.startsWith("manual-");
  const vidIds = new Set<string>();
  const imgIds = new Set<string>();

  if (isStudioJob) {
    vidIds.add(`arshad-media/${jid}/video`);
    imgIds.add(`arshad-media/${jid}/thumbnail`);
  }
  const vPid = extractCloudinaryPublicId(String(job?.video_path || ""));
  if (vPid) vidIds.add(vPid);
  const tPid = extractCloudinaryPublicId(String(job?.thumbnail_path || ""));
  if (tPid) imgIds.add(tPid);

  if (!vidIds.size && !imgIds.size) return false;

  const tasks: Array<Promise<boolean>> = [];
  for (const pid of vidIds) tasks.push(destroyCloudinaryPublicId(pid, "video", creds));
  for (const pid of imgIds) tasks.push(destroyCloudinaryPublicId(pid, "image", creds));
  const results = await Promise.all(tasks);

  if (isStudioJob) {
    const basicAuth = btoa(`${creds.api_key}:${creds.api_secret}`);
    await fetch(`https://api.cloudinary.com/v1_1/${creds.cloud_name}/folders/arshad-media/${encodeURIComponent(jid)}`, {
      method: "DELETE",
      headers: { Authorization: `Basic ${basicAuth}` },
    }).catch(() => {});
  }
  return results.some(Boolean);
}

async function deleteCloudinaryAsset(assetUrl?: string | null): Promise<boolean> {
  const pid = extractCloudinaryPublicId(String(assetUrl || ""));
  if (!pid) return false;
  const creds = await resolveCloudinaryCreds();
  if (!creds.cloud_name || !creds.api_key || !creds.api_secret) return false;
  const isImg = /\/image\/upload\/|thumbnail/i.test(String(assetUrl || ""));
  return destroyCloudinaryPublicId(pid, isImg ? "image" : "video", creds);
}

async function purgeStaleCloudinaryAssets(force = false) {
  const creds = await resolveCloudinaryCreds();
  if (!creds.cloud_name || !creds.api_key || !creds.api_secret) {
    return { ok: false, message: "Cloudinary credentials are not configured yet." };
  }

  const nowMs = Date.now();
  if (!force) {
    const { data: sweepRow } = await db.from("state").select("value").eq("key", "cloudinary_stale_sweep_v2").maybeSingle();
    if (sweepRow?.value) {
      try {
        const parsed = JSON.parse(sweepRow.value);
        const lastMs = parsed?.at ? new Date(parsed.at).getTime() : 0;
        if (lastMs > 0 && nowMs - lastMs < 12 * 3600_000) {
          return { ok: true, skipped: true, message: "Cloudinary sweep already ran recently." };
        }
      } catch {}
    }
  }

  await db.from("state").upsert({
    key: "cloudinary_stale_sweep_v2",
    value: JSON.stringify({ at: new Date(nowMs).toISOString(), status: "running" }),
  });

  const [{ data: allJobs = [] }, { data: genStRow }] = await Promise.all([
    db
      .from("jobs")
      .select("id,status,video_path,thumbnail_path,youtube_url,instagram_url,instagram_media_id,publish_to_youtube,publish_to_instagram,created_at"),
    db.from("state").select("value").eq("key", "generation_status").maybeSingle(),
  ]);

  const isGenActive = ["queued", "running"].includes(String(genStRow?.value || "").toLowerCase());
  const protectedJobIds = new Set<string>();
  const protectedPublicIds = new Set<string>();
  const terminalJobIds = new Set<string>();
  let healedDbThumbnails = 0;

  for (const j of allJobs || []) {
    const jid = String(j.id || "").trim();
    const st = String(j.status || "").toLowerCase();
    const wantYt = j.publish_to_youtube !== false;
    const wantIg = Boolean(j.publish_to_instagram);
    const ytDone = Boolean(j.youtube_url && j.youtube_url !== "#");
    const igDone = Boolean(j.instagram_media_id);
    const allDone = (!wantYt || ytDone) && (!wantIg || igDone);

    const needsStaging =
      ["awaiting_approval", "approved", "uploading", "queued", "running", "upload_failed"].includes(st) ||
      (st === "uploaded" && !allDone);

    if (needsStaging) {
      if (jid) protectedJobIds.add(jid);
      const vp = extractCloudinaryPublicId(String(j.video_path || ""));
      const tp = extractCloudinaryPublicId(String(j.thumbnail_path || ""));
      if (vp) protectedPublicIds.add(vp);
      if (tp) protectedPublicIds.add(tp);
    } else {
      if (jid) terminalJobIds.add(jid);
      if (st === "uploaded" && allDone) {
        const oldTp = String(j.thumbnail_path || "");
        const oldVp = String(j.video_path || "");
        if (oldTp.includes("cloudinary.com") || oldVp.includes("cloudinary.com")) {
          const ytId = extractYoutubeVideoId(j.youtube_url || "");
          const nextTp = ytId ? `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg` : (oldTp.includes("cloudinary.com") ? "" : oldTp);
          const nextVp = oldVp.includes("cloudinary.com") ? String(j.youtube_url || j.instagram_url || "") : oldVp;
          try {
            const { error: healErr } = await db
              .from("jobs")
              .update({ thumbnail_path: nextTp, video_path: nextVp })
              .eq("id", jid);
            if (!healErr) healedDbThumbnails++;
          } catch {}
        }
      }
    }
  }

  const basicAuth = btoa(`${creds.api_key}:${creds.api_secret}`);
  const authHeaders = { Authorization: `Basic ${basicAuth}` };
  let deletedVideos = 0;
  let deletedThumbnails = 0;
  let deletedFolders = 0;

  for (const resType of ["image", "video"] as const) {
    const stalePids: string[] = [];
    let nextCursor = "";
    for (let page = 0; page < 6; page++) {
      const qs = new URLSearchParams({ prefix: "arshad-media/", max_results: "500" });
      if (nextCursor) qs.set("next_cursor", nextCursor);
      const listRes = await fetch(
        `https://api.cloudinary.com/v1_1/${creds.cloud_name}/resources/${resType}/upload?${qs.toString()}`,
        { headers: authHeaders }
      ).catch(() => null);
      if (!listRes || !listRes.ok) break;
      const payload = await listRes.json().catch(() => ({}));
      for (const item of payload?.resources || []) {
        const pid = String(item?.public_id || "").trim();
        if (!pid || protectedPublicIds.has(pid)) continue;
        const parts = pid.split("/");
        const folderJid = parts.length >= 3 && parts[0] === "arshad-media" ? parts[1] : "";
        if (folderJid && protectedJobIds.has(folderJid)) continue;
        if (folderJid && !terminalJobIds.has(folderJid) && folderJid !== "manual") {
          const createdMs = item?.created_at ? new Date(item.created_at).getTime() : 0;
          const safetyWindowMs = force && !isGenActive ? 90_000 : 25 * 60_000;
          if (createdMs > 0 && nowMs - createdMs < safetyWindowMs) continue;
        }
        stalePids.push(pid);
      }
      nextCursor = String(payload?.next_cursor || "");
      if (!nextCursor) break;
    }

    for (let i = 0; i < stalePids.length; i += 80) {
      const batch = stalePids.slice(i, i + 80);
      const form = new URLSearchParams();
      for (const pid of batch) form.append("public_ids[]", pid);
      form.append("invalidate", "true");
      const delRes = await fetch(
        `https://api.cloudinary.com/v1_1/${creds.cloud_name}/resources/${resType}/upload`,
        {
          method: "DELETE",
          headers: { ...authHeaders, "Content-Type": "application/x-www-form-urlencoded" },
          body: form.toString(),
        }
      ).catch(() => null);
      if (delRes && delRes.ok) {
        if (resType === "video") deletedVideos += batch.length;
        else deletedThumbnails += batch.length;
      } else {
        const results = await Promise.all(batch.map((pid) => destroyCloudinaryPublicId(pid, resType, creds)));
        const cnt = results.filter(Boolean).length;
        if (resType === "video") deletedVideos += cnt;
        else deletedThumbnails += cnt;
      }
    }
  }

  try {
    const fRes = await fetch(`https://api.cloudinary.com/v1_1/${creds.cloud_name}/folders/arshad-media`, {
      headers: authHeaders,
    });
    if (fRes.ok) {
      const fJson = await fRes.json().catch(() => ({}));
      for (const fld of fJson?.folders || []) {
        const fname = String(fld?.name || "").trim();
        const fpath = String(fld?.path || "").trim();
        if (fname && fname !== "manual" && !protectedJobIds.has(fname) && fpath) {
          const df = await fetch(
            `https://api.cloudinary.com/v1_1/${creds.cloud_name}/folders/${fpath.split("/").map(encodeURIComponent).join("/")}`,
            { method: "DELETE", headers: authHeaders }
          ).catch(() => null);
          if (df?.ok) deletedFolders++;
        }
      }
    }
  } catch {}

  await db.from("state").upsert({
    key: "cloudinary_stale_sweep_v2",
    value: JSON.stringify({
      at: new Date().toISOString(),
      deleted_videos: deletedVideos,
      deleted_thumbnails: deletedThumbnails,
      deleted_folders: deletedFolders,
      healed_db_thumbnails: healedDbThumbnails,
    }),
  });

  return {
    ok: true,
    deleted_videos: deletedVideos,
    deleted_thumbnails: deletedThumbnails,
    deleted_folders: deletedFolders,
    healed_db_thumbnails: healedDbThumbnails,
    message:
      deletedVideos + deletedThumbnails + deletedFolders > 0
        ? `Cleaned ${deletedVideos} stale video(s), ${deletedThumbnails} stale thumbnail(s) & ${deletedFolders} folder(s) from Cloudinary!`
        : "Cloudinary is already 100% clean (zero stale videos or thumbnails).",
  };
}

async function deleteJobAndOptionalYoutube(jobId: string, deleteFromYoutube = false, session?: any) {
  const { data: job } = await db
    .from("jobs")
    .select("id,title,video_path,thumbnail_path,youtube_url,status")
    .eq("id", jobId)
    .maybeSingle();
  if (!job) throw new Error("Video record not found.");

  if (session && session.user?.role !== "superadmin") {
    const ownerMap = await getJobOwnershipMap();
    if (!isJobOwnedByUser(jobId, session.user, ownerMap)) {
      throw new Error("Permission denied: You can only delete videos created under your own account.");
    }
    if (deleteFromYoutube) {
      throw new Error("Dangerous action blocked: Only Superadmin can delete live videos from the YouTube channel.");
    }
  }

  let youtubeDeleted = false;
  if (deleteFromYoutube && job.youtube_url) {
    const videoId = extractYoutubeVideoId(job.youtube_url);
    if (videoId) {
      const accessToken = await getYoutubeAccessToken();
      const delRes = await fetch(`https://www.googleapis.com/youtube/v3/videos?id=${encodeURIComponent(videoId)}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!delRes.ok && delRes.status !== 404) {
        const errTxt = await delRes.text().catch(() => "");
        throw new Error(`YouTube video delete failed (${delRes.status}): ${errTxt.slice(0, 120)}`);
      }
      youtubeDeleted = true;
    }
  }

  const cloudinaryDeleted = await deleteCloudinaryJobAssets(job);

  const { error } = await db.from("jobs").delete().eq("id", jobId);
  if (error) throw error;

  const { data: st } = await db.from("admin_settings").select("value").eq("key", "studio_status").maybeSingle();
  if (st?.value && (st.value.current_job_id === jobId || st.value.job_id === jobId)) {
    await db.from("admin_settings").upsert({
      key: "studio_status",
      value: { ...st.value, status: "idle", stage: "Ready for a new video", current_job_id: null, job_id: null, error: "" },
      updated_at: new Date().toISOString(),
    });
  }

  return {
    ok: true,
    youtube_deleted: youtubeDeleted,
    cloudinary_deleted: cloudinaryDeleted,
    message: youtubeDeleted
      ? `Deleted "${job.title}" from YouTube, Cloudinary (video + thumbnail) & Supabase.`
      : cloudinaryDeleted
      ? `Deleted "${job.title}" from Cloudinary (video + thumbnail) & Supabase.`
      : `Deleted "${job.title}" from Supabase.`,
  };
}

async function clearFailedJobs() {
  const { data: rows = [] } = await db
    .from("jobs")
    .select("id,video_path,thumbnail_path")
    .in("status", ["failed", "upload_failed", "rejected", "expired"]);
  if (rows.length > 0) {
    for (let i = 0; i < rows.length; i += 8) {
      await Promise.all(rows.slice(i, i + 8).map((r: any) => deleteCloudinaryJobAssets(r).catch(() => false)));
    }
    await db
      .from("jobs")
      .delete()
      .in(
        "id",
        rows.map((r: any) => r.id)
      );
  }
  await db.from("state").upsert([
    { key: "generation_error", value: "" },
    { key: "run_error", value: "" },
  ]);
  return { ok: true, deleted: rows.length, message: `Cleared ${rows.length} failed job record(s) and their Cloudinary videos & thumbnails.` };
}

async function fetchLiveHeadlines(cities: string[], country: string, topicHint = ""): Promise<string[]> {
  try {
    let url = "";
    const geo = (country || "IN").toUpperCase();
    if (topicHint.trim()) {
      const q = encodeURIComponent(`${topicHint.trim()} ${cities.slice(0, 2).join(" ")}`.trim());
      url = `https://news.google.com/rss/search?q=${q}&hl=en-${geo}&gl=${geo}&ceid=${geo}:en`;
    } else if (cities.length > 0) {
      const q = encodeURIComponent(`(${cities.slice(0, 4).join(" OR ")}) when:2d`);
      url = `https://news.google.com/rss/search?q=${q}&hl=en-${geo}&gl=${geo}&ceid=${geo}:en`;
    } else {
      url = `https://news.google.com/rss?hl=en-${geo}&gl=${geo}&ceid=${geo}:en`;
    }
    const res = await fetch(url, { headers: { "User-Agent": "NewsVideoAutomation/1.0" } });
    if (!res.ok) return [];
    const xml = await res.text();
    const matches = [...xml.matchAll(/<item>[\s\S]*?<title>(?:<!\[CDATA\[)?(.*?)(?:\]\]>)?<\/title>/gi)];
    return matches
      .map((m) =>
        m[1]
          .replace(/&amp;/g, "&")
          .replace(/&quot;/g, '"')
          .replace(/&#39;/g, "'")
          .replace(/\s+-\s+[^-]+$/, "")
          .trim()
      )
      .filter((t) => t.length > 8 && !/share price today|stock price live/i.test(t))
      .slice(0, 8);
  } catch {
    return [];
  }
}

async function generateIdea(body: any) {
  const [s, storedKeys] = await Promise.all([getSettings(), getStoredApiKeys()]);
  const provider = String(body.llm_provider || s.llm_provider || "groq").toLowerCase();

  const storyBackground = String(body.story_background || "").trim().slice(0, 1200);
  const aiFilmMode = Boolean(body.ai_film_mode);
  const editorialSeed = String(body.editorial_seed || "").trim().slice(0, 500);
  const rawCities: string[] = Array.isArray(body.cities)
    ? body.cities.filter(Boolean)
    : Array.isArray(s.cities)
    ? s.cities.filter(Boolean)
    : String(body.city ?? s.city ?? "")
        .split(",")
        .map((c: string) => c.trim())
        .filter(Boolean);

  const cities = storyBackground ? [] : rawCities;
  const country = String(body.country || s.country || "IN").toUpperCase();
  const rawBriefText = `${body.manual_topic || ""} ${body.story_background || ""}`;
  const briefMinMatch = rawBriefText.match(/\b(\d+(?:\.\d+)?)\s*(?:m|min|mins|minute|minutes)\b/i);
  const briefSecMatch = rawBriefText.match(/\b(\d{2,4})\s*(?:s|sec|secs|second|seconds)\b/i);
  const rawReqDur = body.duration ?? s.duration ?? 45;
  const isAutoDur = String(rawReqDur).toLowerCase() === "auto" || String(rawReqDur) === "0";
  const duration = briefMinMatch
    ? Math.max(20, Math.min(600, Math.round(Number(briefMinMatch[1]) * 60)))
    : briefSecMatch
    ? Math.max(20, Math.min(600, Number(briefSecMatch[1])))
    : isAutoDur
    ? 45
    : Math.max(20, Math.min(600, Number(rawReqDur || 45)));

  const stripIdeaWrappers = (raw: unknown) =>
    String(raw || "")
      .replace(/\[[^\]]*\]/g, " ")
      .replace(/USER REQUIRED TOPIC[^:]*:/gi, " ")
      .replace(/\s+/g, " ")
      .trim();

  const cleanManualTopic = stripIdeaWrappers(body.manual_topic).slice(0, 160);
  const cleanStoryBg = stripIdeaWrappers(storyBackground).slice(0, 600);
  const language = String(body.audio_language || s.audio_language || "English");
  const forcedHeadline = String(body.selected_headline || "").trim();
  // Always prioritize the user's explicit `manual_topic` first, then clean `story_background` — NEVER slice a wrapper prefix!
  const manualSeed = forcedHeadline || cleanManualTopic || cleanStoryBg.slice(0, 160);
  const searchQuerySeed = (forcedHeadline || cleanManualTopic || cleanStoryBg).replace(/\bbig\s+boss\b/gi, "Bigg Boss").slice(0, 120).trim();
  const currentGuidance = storyBackground && !forcedHeadline ? "" : String(body.current_guidance || "").trim();
  const targetKind = String(body.target || "generate");

  const isPureCreativeBrief =
    aiFilmMode ||
    /\b(rhyme|nursery|lullaby|bedtime|moral|story|stories|toddler|child|children|kids|fairy tale|fable|magical|enchanting|lantern|forest creature|cartoon|pixar|3d animation|animated|storybook|poem|prayer|dua|surah|joke|riddle|motivational|product film|commercial)\b/i.test(
      `${cleanStoryBg} ${manualSeed}`
    );

  let headlines = isPureCreativeBrief
    ? []
    : await fetchLiveHeadlines(
        cities,
        country || "IN",
        forcedHeadline ? "" : searchQuerySeed
      );

  // Also query Tavily live web search for specific entertainment / reality-TV / news queries (e.g. "Bigg Boss 20 Gullu")
  // when Google News RSS returns <2 matches, so AI Idea NEVER invents fake contestants or outdated season names!
  if (!isPureCreativeBrief && headlines.length < 2 && searchQuerySeed) {
    const tavPool = [
      storedKeys.TAVILY_API_KEY,
      storedKeys.TAVILY_API_KEY_1,
      storedKeys.TAVILY_API_KEY_2,
      storedKeys.TAVILY_API_KEY_3,
      storedKeys.TAVILY_API_KEY_4,
      storedKeys.TAVILY_API_KEY_5,
      env("TAVILY_API_KEY"),
      env("TAVILY_API_KEY_2"),
      env("TAVILY_API_KEY_3"),
    ]
      .map((x) => String(x || "").trim())
      .filter((v, idx, arr) => Boolean(v) && arr.indexOf(v) === idx);
    const tavKey = tavPool[0] || "";
    if (tavKey) {
      try {
        const cleanQ = searchQuerySeed.slice(0, 140);
        const tRes = await fetch("https://api.tavily.com/search", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            api_key: tavKey,
            query: cleanQ,
            search_depth: "basic",
            max_results: 5,
          }),
        });
        if (tRes.ok) {
          const tData = await tRes.json().catch(() => ({}));
          const tSnips = (tData?.results || [])
            .map((r: any) => `${String(r?.title || "").trim()} — ${String(r?.content || "").trim().slice(0, 180)}`)
            .filter((s: string) => s.length > 15);
          headlines = [...new Set([...headlines, ...tSnips])].slice(0, 6);
        }
      } catch {}
    }
  }

  const scopeText = storyBackground
    ? "Global / Any location matching user background (ignore city/country limits)"
    : cities.length
    ? `${cities.join(", ")} (${country})`
    : `Nationwide (${country})`;

  const regenMode = String(body.regenerate_mode || "").trim();
  const avoidPrevStory = String(body.avoid_previous_story || "").trim().slice(0, 450);
  const prevScriptCtx = String(body.previous_script_context || "").trim().slice(0, 550);
  if (regenMode === "new_trending" && avoidPrevStory && headlines.length > 1) {
    const avoidWords = new Set(
      avoidPrevStory
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, " ")
        .split(/\s+/)
        .filter((w) => w.length > 3)
    );
    const filteredHl = headlines.filter((hl) => {
      const hw = hl
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, " ")
        .split(/\s+/)
        .filter((w) => w.length > 3);
      if (!hw.length || !avoidWords.size) return true;
      const overlap = hw.filter((w) => avoidWords.has(w)).length / Math.min(hw.length, avoidWords.size);
      return overlap < 0.55;
    });
    if (filteredHl.length > 0) headlines = filteredHl;
  }

  const regenPromptSuffix =
    regenMode === "new_story"
      ? `\n\nMANDATORY BRAND-NEW STORY / EPISODE RULE (CRITICAL): The user is regenerating a draft and wants a 100% DIFFERENT story within this theme/genre. DO NOT repeat, continue, or paraphrase this discarded draft: "${avoidPrevStory}". Invent a completely new protagonist name, new occupation/setting, new conflict, and a brand-new title!`
      : regenMode === "new_trending" && avoidPrevStory
      ? `\n\nMANDATORY NEW TRENDING TOPIC RULE: Do NOT cover "${avoidPrevStory}". Pick a completely different live trending story from the headlines above!`
      : regenMode === "same_topic" && prevScriptCtx
      ? `\n\nPOLISH & UPGRADE DRAFT CONTEXT: Preserve the core factual subject from the previous draft ("${prevScriptCtx.slice(0, 320)}"), apply the user's improvement direction, and craft a much stronger 3-second hook, tighter pacing, and fresh visual scenes.`
      : "";
  const ideaTemp = regenMode === "new_story" ? 0.72 : regenMode ? 0.48 : 0.3;

  const beatCount = duration <= 22 ? 4 : duration <= 35 ? 5 : duration <= 50 ? 6 : duration <= 70 ? 8 : Math.min(36, Math.max(10, Math.round(duration / 8)));
  const wordTarget = `${Math.round(duration * 1.6)}-${Math.round(duration * 2.1)} words`;
  const headlinesBlock = headlines.length
    ? `\nLive verified headlines matching this topic (USE these real facts — NEVER invent fake movies, numbers, or streaming playlists):\n${headlines
        .map((h, i) => `${i + 1}. ${h}`)
        .join("\n")}`
    : "";

  const creatorVoiceNote =
    language === "Hindi"
      ? "Write in sharp, intelligent, natural everyday spoken Indian Hindi (Devanagari script) like India's top modern explainer creator — use natural Hindi terms ('ब्याज दर' NEVER 'सूद दर', 'नया लोन' NEVER 'नई लोन', Peppa = 'पेप्पा' NEVER 'पप्पा'), real verified logic (NEVER invent fake financial math, fake tax cuts, or false savings-rate claims!), and zero childish filler. NEVER include camera/screen cues ('Fast cut', 'Pop up', 'Screen shows', 'तेज कट', 'स्क्रीन पर')."
      : "Write in sharp, intelligent, natural conversational creator English — concrete verified facts, clear real-world cause-and-effect logic (NEVER invent fake math or unverified claims!), smooth human transitions, zero filler. NEVER include editing/camera cues ('Fast cut', 'Pop up', 'Screen shows', 'Map animation').";

  const baseIdeaPrompt =
    targetKind === "editorial"
      ? `Write a rich, practical Editorial Rule (450-850 characters) for ${duration}s vertical YouTube Shorts & Instagram Reels in ${language}.
User style goal: ${editorialSeed || "High-retention creator explainer: 2-second curiosity hook, step-by-step verified facts & concrete numbers, natural spoken human tone with accurate phonetic spelling and zero stage directions"}
Current draft: ${currentGuidance || "None"}
Cover: (1) Hook style, (2) Storytelling & fact-density rules, (3) Spoken voice naturalness & pronunciation rules, (4) Visual clarity & closing takeaway.
Return ONLY valid JSON: {"guidance": "..."}`
      : aiFilmMode
      ? `You are an award-winning commercial & cinema director writing a complete, production-ready ${duration}-second photorealistic vertical 9:16 AI film plan (${beatCount} continuous shots, ${wordTarget}) in ${language}.
User concept:
"""
${storyBackground || manualSeed || "Create a breathtaking, photorealistic vertical 9:16 short film with natural cinema atmosphere"}
"""
${creatorVoiceNote}
Write ` + "`guidance`" + ` as a detailed, complete shot-by-shot ${duration}s 9:16 brief (650-1200 chars, COMPLETE sentences, never cut off) specifying:
- Exact visual subjects/characters (keep consistent appearance across shots), setting, lens/lighting, and smooth camera motion across ${beatCount} shots
- Dynamic voice casting based on story needs: if 2+ characters interact, specify which character speaks in each shot (each character gets their own distinct voice automatically); if single-narrator, write a gripping narrator arc
- Strict photorealism with zero text overlays or watermarks.
Return ONLY valid JSON:
{
  "topic": "Captivating film title under 85 chars",
  "guidance": "Complete 650-1200 char shot-by-shot cinematic 9:16 direction."
}`
      : storyBackground
      ? `You are an elite viral YouTube Shorts & Instagram Reels script director building a COMPLETE ${duration}-second video blueprint (${beatCount} timed beats, ${wordTarget}) in ${language} for this user brief:
"""
${storyBackground}
"""
Title hint: ${manualSeed || "Create a sharp, accurate title directly matching the topic and live facts below"}${headlinesBlock}
${creatorVoiceNote}
CRITICAL RULES:
- STRICT ZERO-HALLUCINATION ENTITY RULE: Use ONLY real person/contestant/player names explicitly written by the user OR present in the live verified headlines above. NEVER guess or add extra contestant/celebrity names from older seasons or training memory! If a second person's name is not verified above, refer to them generically ("a rival contestant" / "housemate") instead of inventing a false name.
- If this is a creative/kids/story brief with no news headlines, keep it 100% creative, vivid, and accurate to the exact characters/topic.
- Write a COMPLETE, detailed ${duration}-second beat-by-beat plan (650-1200 characters, finishing cleanly with a complete closing sentence):
  • Hook (0-3s): Scroll-stopping opening spoken hook
  • Beats 1-${beatCount - 2}: Concrete facts, numbers, step-by-step explanation, and specific visual scenes for each beat
  • Closing (${duration - 5}-${duration}s): Memorable human takeaway.
Return ONLY valid JSON:
{
  "topic": "Accurate, scroll-stopping title under 95 chars",
  "guidance": "Complete 650-1200 char timed beat-by-beat plan for ${duration}s with rich factual/creative detail and crisp closing takeaway."
}`
      : forcedHeadline
      ? `You are an elite viral Shorts & Reels script director building a COMPLETE ${duration}-second explainer blueprint (${beatCount} timed beats, ${wordTarget}) in ${language} for: "${forcedHeadline}" (${scopeText}).
${creatorVoiceNote}
Write a COMPLETE ${duration}-second plan (650-1200 chars, ending cleanly on a full sentence) covering:
• Hook (0-3s): Curiosity-gap opening line
• Beats 1-${beatCount - 2}: Concrete verified numbers, context, why it matters right now, and clear visual scenes
• Closing (${duration - 5}-${duration}s): Sharp memorable takeaway.
Return ONLY valid JSON:
{
  "topic": "${forcedHeadline.replace(/"/g, "'")}",
  "guidance": "Complete 650-1200 char timed beat-by-beat plan for ${duration}s."
}`
      : `You are an elite viral Shorts & Reels script director building a COMPLETE ${duration}-second family-safe vertical video blueprint (${beatCount} timed beats, ${wordTarget}) in ${language} for ${scopeText}.
Topic hint: ${manualSeed || "Pick the single highest-curiosity story from the live headlines below"}${headlinesBlock}
${creatorVoiceNote}
Write a COMPLETE ${duration}-second plan (650-1200 chars, ending cleanly on a full sentence) covering:
• Hook (0-3s): Scroll-stopping opening hook
• Beats 1-${beatCount - 2}: Concrete verified numbers, real-world impact, and distinct sharp visual ideas per beat
• Closing (${duration - 5}-${duration}s): Memorable human takeaway.
Return ONLY valid JSON:
{
  "topic": "Specific, scroll-stopping topic/headline under 95 chars",
  "guidance": "Complete 650-1200 char timed beat-by-beat plan for ${duration}s."
}`;

  const prompt = targetKind === "editorial" ? baseIdeaPrompt : `${baseIdeaPrompt}${regenPromptSuffix}`;

  const getKeyPool = (baseName: string): Array<{ num: number; val: string; key: string }> => {
    if (!baseName) return [];
    const found: Array<{ num: number; val: string; key: string }> = [];
    const seen = new Set<string>();
    for (let slot = 1; slot <= 5; slot++) {
      const cands = slot === 1 ? [baseName, `${baseName}_1`, `${baseName}1`] : [`${baseName}_${slot}`, `${baseName}${slot}`];
      for (const ck of cands) {
        const v = String(storedKeys[ck] || env(ck) || "").trim();
        if (v && !seen.has(v)) {
          seen.add(v);
          found.push({ num: slot, val: v, key: ck });
          break;
        }
      }
    }
    return found;
  };

  const customProviders = Array.isArray(s.custom_ai_providers) ? s.custom_ai_providers : [];
  const candidates = [provider, "groq", "gemini", "openrouter", "openai", "anthropic"].filter(
    (v, idx, arr) => arr.indexOf(v) === idx
  );

  let rawText = "";
  let usedProvider = "";
  let usedModel = "";
  let lastErr = "";
  const fallbackErrors: string[] = [];

  for (const p of candidates) {
    try {
      if (p.startsWith("custom:")) {
        const customCfg = customProviders.find((c: any) => c?.id === p);
        const cPool = getKeyPool(String(customCfg?.secret_key || "").toUpperCase());
        const cUrl = String(customCfg?.api_url || "").trim();
        const cModel = String(body.llm_model || s.custom_ai_models?.[p] || customCfg?.default_model || "default");
        const authHeader = String(customCfg?.auth_header || "Authorization").trim();
        const authPrefix = customCfg?.auth_prefix ?? "Bearer ";
        for (const kp of cPool) {
          if (!cUrl) break;
          try {
            const r = await fetch(cUrl, {
              method: "POST",
              headers: { [authHeader]: `${authPrefix}${kp.val}`, "Content-Type": "application/json" },
              body: JSON.stringify({ model: cModel, temperature: ideaTemp, max_tokens: 1800, messages: [{ role: "user", content: prompt }] }),
            });
            if (!r.ok) throw new Error(`${p}#${kp.num} HTTP ${r.status}`);
            const d = await r.json();
            rawText = String(d?.choices?.[0]?.message?.content || d?.output_text || "").trim();
            if (rawText) {
              usedProvider = cPool.length > 1 ? `${p} (#${kp.num})` : p;
              usedModel = cModel;
              break;
            }
          } catch (ce) {
            lastErr = safeError(ce);
            fallbackErrors.push(lastErr);
          }
        }
        if (rawText) break;
      } else if (p === "groq" && getKeyPool("GROQ_API_KEY").length) {
        const gPool = getKeyPool("GROQ_API_KEY");
        const rawM = String(body.llm_model && provider === "groq" ? body.llm_model : s.groq_model || "openai/gpt-oss-120b");
        const effM = rawM === "llama-3.3-70b-versatile" ? "openai/gpt-oss-120b" : rawM;
        for (const kp of gPool) {
          try {
            const r = await fetch("https://api.groq.com/openai/v1/chat/completions", {
              method: "POST",
              headers: { Authorization: `Bearer ${kp.val}`, "Content-Type": "application/json" },
              body: JSON.stringify({ model: effM, temperature: ideaTemp, max_tokens: 1800, messages: [{ role: "user", content: prompt }] }),
            });
            if (!r.ok) throw new Error(`Groq#${kp.num} HTTP ${r.status}`);
            const d = await r.json();
            rawText = String(d?.choices?.[0]?.message?.content || "").trim();
            if (rawText) {
              usedProvider = gPool.length > 1 ? `Groq #${kp.num}` : "Groq";
              usedModel = effM;
              break;
            }
          } catch (ge) {
            lastErr = safeError(ge);
            fallbackErrors.push(lastErr);
          }
        }
        if (rawText) break;
      } else if (p === "gemini" && getKeyPool("GEMINI_API_KEY").length) {
        const gemPool = getKeyPool("GEMINI_API_KEY");
        const primaryModel = String(body.llm_model && provider === "gemini" ? body.llm_model : s.gemini_model || "gemini-3.5-flash-lite");
        const geminiModels = [primaryModel, String(s.gemini_fallback_model || "gemini-3.5-flash-lite")].filter(
          (v, idx, arr) => v && arr.indexOf(v) === idx
        );
        for (const kp of gemPool) {
          for (const model of geminiModels) {
            try {
              const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
                method: "POST",
                headers: { "x-goog-api-key": kp.val, "Content-Type": "application/json" },
                body: JSON.stringify({
                  contents: [{ parts: [{ text: prompt }] }],
                  generationConfig: { responseMimeType: "application/json", temperature: ideaTemp, maxOutputTokens: 2048 },
                }),
              });
              if (!r.ok) throw new Error(`Gemini#${kp.num} (${model}) HTTP ${r.status}`);
              const d = await r.json();
              rawText = (d?.candidates?.[0]?.content?.parts || []).map((x: any) => x.text || "").join("").trim();
              if (rawText) {
                usedProvider = gemPool.length > 1 ? `Gemini #${kp.num}` : "Gemini";
                usedModel = model;
                break;
              }
            } catch (ge) {
              const gErr = safeError(ge);
              lastErr = gErr;
              fallbackErrors.push(gErr);
            }
          }
          if (rawText) break;
        }
        if (rawText) break;
      } else if (p === "openrouter" && getKeyPool("OPENROUTER_API_KEY").length) {
        const orPool = getKeyPool("OPENROUTER_API_KEY");
        const primaryModel = String(body.llm_model && provider === "openrouter" ? body.llm_model : s.openrouter_model || "openrouter/free");
        const openrouterModels = [primaryModel, "openrouter/free"].filter((v, idx, arr) => v && arr.indexOf(v) === idx);
        for (const kp of orPool) {
          for (const model of openrouterModels) {
            try {
              const r = await fetch("https://openrouter.ai/api/v1/chat/completions", {
                method: "POST",
                headers: { Authorization: `Bearer ${kp.val}`, "Content-Type": "application/json" },
                body: JSON.stringify({ model, temperature: ideaTemp, max_tokens: 2048, messages: [{ role: "user", content: prompt }] }),
              });
              if (!r.ok) throw new Error(`OpenRouter#${kp.num} (${model}) HTTP ${r.status}`);
              const d = await r.json();
              rawText = String(d?.choices?.[0]?.message?.content || "").trim();
              if (rawText) {
                usedProvider = orPool.length > 1 ? `OpenRouter #${kp.num}` : "OpenRouter";
                usedModel = model;
                break;
              }
            } catch (oe) {
              const oErr = safeError(oe);
              lastErr = oErr;
              fallbackErrors.push(oErr);
            }
          }
          if (rawText) break;
        }
        if (rawText) break;
      } else if (p === "openai" && getKeyPool("OPENAI_API_KEY").length) {
        const oaiPool = getKeyPool("OPENAI_API_KEY");
        const model = String(body.llm_model && provider === "openai" ? body.llm_model : s.openai_model || "gpt-4o-mini");
        for (const kp of oaiPool) {
          try {
            const r = await fetch("https://api.openai.com/v1/chat/completions", {
              method: "POST",
              headers: { Authorization: `Bearer ${kp.val}`, "Content-Type": "application/json" },
              body: JSON.stringify({ model, temperature: ideaTemp, max_tokens: 1800, messages: [{ role: "user", content: prompt }] }),
            });
            if (!r.ok) throw new Error(`OpenAI#${kp.num} HTTP ${r.status}`);
            const d = await r.json();
            rawText = String(d?.choices?.[0]?.message?.content || "").trim();
            if (rawText) {
              usedProvider = oaiPool.length > 1 ? `OpenAI #${kp.num}` : "OpenAI";
              usedModel = model;
              break;
            }
          } catch (oe) {
            lastErr = safeError(oe);
            fallbackErrors.push(lastErr);
          }
        }
        if (rawText) break;
      } else if (p === "anthropic" && getKeyPool("ANTHROPIC_API_KEY").length) {
        const anthPool = getKeyPool("ANTHROPIC_API_KEY");
        const model = String(body.llm_model && provider === "anthropic" ? body.llm_model : s.anthropic_model || "claude-sonnet-4-5");
        for (const kp of anthPool) {
          try {
            const r = await fetch("https://api.anthropic.com/v1/messages", {
              method: "POST",
              headers: {
                "x-api-key": kp.val,
                "anthropic-version": "2023-06-01",
                "Content-Type": "application/json",
              },
              body: JSON.stringify({ model, max_tokens: 1800, messages: [{ role: "user", content: prompt }] }),
            });
            if (!r.ok) throw new Error(`Anthropic#${kp.num} HTTP ${r.status}`);
            const d = await r.json();
            rawText = (d?.content || []).map((x: any) => x.text || "").join("").trim();
            if (rawText) {
              usedProvider = anthPool.length > 1 ? `Anthropic #${kp.num}` : "Anthropic";
              usedModel = model;
              break;
            }
          } catch (ae) {
            lastErr = safeError(ae);
            fallbackErrors.push(lastErr);
          }
        }
        if (rawText) break;
      }
    } catch (e) {
      lastErr = safeError(e);
      fallbackErrors.push(`${p}: ${lastErr}`);
    }
  }

  if (!rawText) {
    const top = forcedHeadline || headlines[0];
    if (top) {
      return {
        ok: true,
        topic: top.slice(0, 130),
        guidance: `Open immediately with why "${top.slice(0, 75)}" matters for ${scopeText}. Present 3 verified facts, dates, and official statements from sources in crisp ${duration}s pacing.`,
        headlines,
        provider: "Live News Feed",
        fallback_errors: fallbackErrors,
      };
    }
    throw new Error(lastErr || "Add your AI API key in Studio → Secrets to generate ideas.");
  }

  const cleaned = rawText.replace(/^```(?:json)?\s*|\s*```$/gi, "").trim();
  const match = cleaned.match(/\{[\s\S]*\}/);
  let parsed: any = {};
  try {
    parsed = JSON.parse(match ? match[0] : cleaned);
  } catch {
    parsed = { topic: forcedHeadline || headlines[0] || manualSeed, guidance: cleaned.slice(0, 1450) };
  }

  return {
    ok: true,
    topic: String(forcedHeadline || parsed.topic || headlines[0] || manualSeed || "").slice(0, 150),
    guidance: String(parsed.guidance || "").slice(0, 1500),
    headlines,
    provider: usedProvider,
    model: usedModel,
    fallback_errors: fallbackErrors,
  };
}

async function triggerCustomVideoGeneratorIfConfigured(saved: any, cinematicModel: string, promptText: string, durationSec: number) {
  const customList = Array.isArray(saved?.custom_video_generators) ? saved.custom_video_generators : [];
  const cfg = customList.find((v: any) => v?.id === cinematicModel);
  if (!cfg?.api_url) return null;

  const storedKeys = await getStoredApiKeys();
  const keyName = String(cfg.secret_key || "").trim().toUpperCase();
  const apiKey = (keyName && (storedKeys[keyName] || env(keyName))) || "";
  if (!apiKey) {
    throw new Error(`Missing secret ${keyName || "API key"} for "${cfg.display_name || cinematicModel}".`);
  }

  const authHeader = String(cfg.auth_header || "Authorization").trim();
  const authPrefix = cfg.auth_prefix ?? "Bearer ";
  const res = await fetch(String(cfg.api_url), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      [authHeader]: `${authPrefix}${apiKey}`,
    },
    body: JSON.stringify({
      prompt: promptText,
      duration: durationSec,
      aspect_ratio: "9:16",
      ...(cfg.default_model && cfg.default_model !== "default" ? { model: cfg.default_model } : {}),
    }),
  });
  if (!res.ok) {
    const errTxt = await res.text().catch(() => "");
    throw new Error(`Custom video API "${cfg.display_name}" failed (${res.status}): ${errTxt.slice(0, 140)}`);
  }
  return await res.json().catch(() => ({ ok: true }));
}

async function probeGithubAndYoutube() {
  const base = `https://api.github.com/repos/${env("GITHUB_OWNER")}/${env("GITHUB_REPOSITORY")}`;
  let repoLive = false;
  let secretNames = new Set<string>();
  let secretsList: Array<{ name: string; updated_at: string }> = [];
  let secretsReadable = false;
  let uploadSecretsStepPassed = false;
  let workflowCron = "";

  if (!env("GITHUB_TOKEN") || !env("GITHUB_OWNER") || !env("GITHUB_REPOSITORY")) {
    return { repoLive, secretNames, secretsList, secretsReadable, uploadSecretsStepPassed, workflowCron };
  }

  const branch = env("GITHUB_BRANCH", "main");
  const wf = env("GITHUB_UPLOAD_WORKFLOW", "upload-approved.yml");
  const tSignal = () => AbortSignal.timeout(4500);

  const [repoRes, secRes, wfFileRes, runsRes] = await Promise.allSettled([
    fetch(base, { headers: ghHeaders(), signal: tSignal() }),
    fetch(`${base}/actions/secrets?per_page=100`, { headers: ghHeaders(), signal: tSignal() }),
    fetch(`${base}/contents/.github/workflows/generate-video.yml?ref=${encodeURIComponent(branch)}`, {
      headers: ghHeaders(),
      signal: tSignal(),
    }),
    fetch(`${base}/actions/workflows/${wf}/runs?per_page=1`, { headers: ghHeaders(), signal: tSignal() }),
  ]);

  if (repoRes.status === "fulfilled") repoLive = repoRes.value.ok;

  if (secRes.status === "fulfilled" && secRes.value.ok) {
    const body = await secRes.value.json().catch(() => ({}));
    secretsList = (body.secrets || []).map((x: any) => ({
      name: String(x.name || ""),
      updated_at: String(x.updated_at || ""),
    }));
    secretNames = new Set<string>(secretsList.map((x) => x.name));
    secretsReadable = true;
  }

  if (wfFileRes.status === "fulfilled" && wfFileRes.value.ok) {
    const wfBody = await wfFileRes.value.json().catch(() => ({}));
    try {
      const yaml = atob(String(wfBody.content || "").replace(/\s/g, ""));
      const m = yaml.match(/- cron:\s*["']([^"']+)["']/);
      if (m) workflowCron = m[1];
    } catch {}
  }

  if (runsRes.status === "fulfilled" && runsRes.value.ok) {
    const runsBody = await runsRes.value.json().catch(() => ({}));
    if (runsBody?.workflow_runs?.[0]?.conclusion === "success") uploadSecretsStepPassed = true;
  }

  return { repoLive, secretNames, secretsList, secretsReadable, uploadSecretsStepPassed, workflowCron };
}

async function authenticate(req: Request, bodyDevice: any = {}) {
  const raw = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") || "";
  if (!raw) return null;
  const now = new Date();
  const deviceHash = await hmac(`${String(bodyDevice.id || "")}|${req.headers.get("user-agent") || ""}`, env("OTP_HASH_SECRET"));
  const tokenHash = await digest(`${raw}|${deviceHash}`);
  const [{ data }, lifecycleMeta] = await Promise.all([
    db
      .from("admin_sessions")
      .select("id,user_id,expires_at,revoked_at,admin_users(id,username,display_name,role,active,telegram_chat_id)")
      .eq("token_hash", tokenHash)
      .maybeSingle(),
    getUserStatusMeta().catch(() => ({} as Record<string, any>)),
  ]);
  const user: any = Array.isArray(data?.admin_users) ? data?.admin_users[0] : data?.admin_users;
  if (!data || data.revoked_at || new Date(data.expires_at) <= now || !user) return null;

  const isDeleted = Boolean(lifecycleMeta[String(user.id)]?.deleted);
  if (user.active === false || isDeleted) {
    await revokeAllUserAccess(String(user.id)).catch(() => {});
    return { __suspended: true, reason: isDeleted ? "Account has been removed." : "Your account is suspended. Contact the superadmin." } as any;
  }

  const [{ seconds: userIdleSec, minutes: timeoutMinutes }, userTz, customRoles, featOverrides, otpPrefs] = await Promise.all([
    getUserIdleSeconds(user.id),
    getUserTimezone(user.id),
    getCustomUserRoles(),
    getUserFeatureOverrides(),
    getUserOtpPrefs(),
  ]);
  const mfaEnabled = otpPrefs[String(user.id)]?.mfa_enabled !== false;
  const effectiveRole = user.role === "superadmin" ? "superadmin" : (customRoles[String(user.id)] || user.role);
  const { customFeatures, effectiveFeatures } = await resolveEffectiveFeaturesForUser(
    String(user.id),
    effectiveRole,
    undefined,
    featOverrides
  );
  const expires = new Date(now.getTime() + userIdleSec * 1000).toISOString();
  try { await db.from("admin_sessions").update({ last_seen_at: now.toISOString(), expires_at: expires }).eq("id", data.id); } catch {}
  return {
    id: data.id,
    tokenHash,
    user: {
      ...user,
      role: effectiveRole,
      timezone: userTz,
      mfa_enabled: mfaEnabled,
      custom_features: customFeatures,
      effective_features: effectiveFeatures,
    },
    expires_at: expires,
    session_timeout_minutes: timeoutMinutes,
  };
}

async function audit(req: Request, user: any, eventType: string, success: boolean, device: any = {}, details = "") {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  const masked = ip.includes(":")
    ? ip.split(":").slice(0, 4).join(":") + "::"
    : ip
        .split(".")
        .map((v, i) => (i === 3 ? "x" : v))
        .join(".");
  await db.from("admin_security_events").insert({
    user_id: user?.id || null,
    username: user?.username || null,
    event_type: eventType,
    success,
    ip_address: ip,
    ip_masked: masked,
    device_metadata: device,
    details: String(details || "").slice(0, 300),
  });
}

async function findOrBootstrapUser(username: string, password: string) {
  const name = normalizeUsername(username);
  let { data: user } = await db.from("admin_users").select("*").eq("username", name).maybeSingle();
  if (user) return user;
  const { count } = await db.from("admin_users").select("id", { count: "exact", head: true });
  if ((count || 0) !== 0) return null;
  const expected = normalizeUsername(env("ADMIN_USERNAME"));
  const configuredHash = env("ADMIN_PASSWORD_SHA256").toLowerCase();
  const plain = env("ADMIN_PASSWORD");
  const validUser = expected && secureEqual(await digest(name), await digest(expected));
  const validPassword = configuredHash
    ? secureEqual(await digest(password), configuredHash)
    : Boolean(plain) && secureEqual(await digest(password), await digest(plain));
  if (!validUser || !validPassword) return null;
  const secured = await newPassword(password);
  const result = await db
    .from("admin_users")
    .insert({ username: name, display_name: "Super administrator", role: "superadmin", ...secured })
    .select("*")
    .single();
  if (result.error) throw result.error;
  return result.data;
}

const INACTIVITY_SUSPEND_MS = 7 * 24 * 60 * 60 * 1000;

async function getUserStatusMeta(): Promise<Record<string, { deleted?: boolean; deleted_at?: string; reactivated_at?: string }>> {
  const { data } = await db.from("state").select("value").eq("key", "user_lifecycle_meta").maybeSingle();
  try {
    const parsed = JSON.parse(String(data?.value || "{}"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

async function saveUserStatusMeta(meta: Record<string, any>) {
  await db.from("state").upsert({
    key: "user_lifecycle_meta",
    value: JSON.stringify(meta || {}),
  });
}

async function listUsers() {
  const { data: usersData, error: usersErr } = await db
    .from("admin_users")
    .select("*")
    .order("created_at", { ascending: true });
  if (usersErr) throw usersErr;

  let loginEvents: any[] = [];
  try {
    const { data: evRows } = await db
      .from("admin_security_events")
      .select("username,ip_address,ip_masked,event_type,created_at")
      .in("event_type", ["login_completed", "session_takeover", "otp_verified"])
      .eq("success", true)
      .order("created_at", { ascending: false })
      .limit(500);
    loginEvents = evRows || [];
  } catch {
    loginEvents = [];
  }

  let lifecycleMeta: Record<string, { deleted?: boolean; deleted_at?: string; reactivated_at?: string }> = {};
  try {
    lifecycleMeta = await getUserStatusMeta();
  } catch {
    lifecycleMeta = {};
  }

  let timeoutCfg: { default_minutes: number; users: Record<string, number> } = { default_minutes: 15, users: {} };
  try {
    timeoutCfg = await getSessionTimeouts();
  } catch {}
  const defaultTimeout = timeoutCfg.default_minutes;
  const [tzCfg, otpPrefs, customRoles, featOverrides, rolePermsMap] = await Promise.all([
    getUserTimezones(),
    getUserOtpPrefs(),
    getCustomUserRoles(),
    getUserFeatureOverrides(),
    getRolePermissionsMap(),
  ]);

  const lastLoginByUser = new Map<string, { at: string; ip: string }>();
  for (const ev of loginEvents) {
    const uname = String(ev.username || "").toLowerCase();
    if (uname && !lastLoginByUser.has(uname)) {
      lastLoginByUser.set(uname, {
        at: ev.created_at,
        ip: ev.ip_address || ev.ip_masked || "—",
      });
    }
  }

  const nowMs = Date.now();
  const autoSuspendIds: string[] = [];
  const autoSuspendUsers: string[] = [];

  const enriched = (usersData || []).map((u: any) => {
    const loginInfo = lastLoginByUser.get(String(u.username || "").toLowerCase());
    const life = lifecycleMeta[String(u.id)] || {};
    const isDeleted = Boolean(life.deleted);

    const refMs = Math.max(
      loginInfo?.at ? new Date(loginInfo.at).getTime() : 0,
      life.reactivated_at ? new Date(life.reactivated_at).getTime() : 0,
      u.created_at ? new Date(u.created_at).getTime() : 0
    );

    let isActive = u.active !== false;
    if (!isDeleted && isActive && u.role !== "superadmin" && refMs > 0 && nowMs - refMs > INACTIVITY_SUSPEND_MS) {
      isActive = false;
      autoSuspendIds.push(u.id);
      autoSuspendUsers.push(u.username);
    }

    const effectiveRole = u.role === "superadmin" ? "superadmin" : (customRoles[String(u.id)] || u.role);
    const userCustomFeats =
      effectiveRole !== "superadmin" &&
      Array.isArray(featOverrides[String(u.id)]) &&
      featOverrides[String(u.id)].length > 0
        ? featOverrides[String(u.id)]
        : null;
    const userEffectiveFeats =
      effectiveRole === "superadmin"
        ? ["Overview", "Generate", "Schedule", "Manual upload", "History", "Analytics", "Voice profiles", "Customization", "Secrets", "Traces & APM", "Users & roles", "Security audit"]
        : userCustomFeats || rolePermsMap[effectiveRole] || DEFAULT_ROLE_PERMISSIONS[effectiveRole] || ["Overview"];
    return {
      ...u,
      role: effectiveRole,
      custom_features: userCustomFeats,
      effective_features: userEffectiveFeats,
      active: isActive,
      is_deleted: isDeleted,
      deleted_at: life.deleted_at || null,
      status_label: isDeleted ? "Deleted" : !isActive ? "Suspended" : "Active",
      last_login_at: loginInfo?.at || null,
      last_login_ip: loginInfo?.ip || "Never",
      session_timeout_minutes: timeoutCfg.users?.[String(u.id)] || u.session_timeout_minutes || defaultTimeout,
      timezone: tzCfg.users?.[String(u.id)] || tzCfg.default_timezone || "Asia/Kolkata",
      whatsapp_phone: otpPrefs[String(u.id)]?.whatsapp_phone || "",
      otp_channel: otpPrefs[String(u.id)]?.otp_channel || "",
      mfa_enabled: otpPrefs[String(u.id)]?.mfa_enabled !== false,
    };
  });

  if (autoSuspendIds.length > 0) {
    try { await db.from("admin_users").update({ active: false }).in("id", autoSuspendIds); } catch {}
    try { await db.from("admin_sessions").delete().in("user_id", autoSuspendIds); } catch {}
    try { await db.from("admin_login_otps").update({ consumed_at: new Date().toISOString() }).in("user_id", autoSuspendIds); } catch {}
    try {
      await db.from("admin_security_events").insert(
        autoSuspendUsers.map((uname) => ({
          username: uname,
          event_type: "auto_suspended_7d_inactive",
          success: false,
          details: "Automatically suspended after >7 days without login",
        }))
      );
    } catch {}
  }

  return {
    users: enriched,
    role_permissions: rolePermsMap,
    default_session_timeout_minutes: defaultTimeout,
    default_timezone: tzCfg.default_timezone || "Asia/Kolkata",
  };
}

async function createUser(body: any, session: any, req: Request) {
  requireSuperadmin(session);
  const username = normalizeUsername(String(body.username || ""));
  const displayName = String(body.display_name || "").trim().slice(0, 80);
  const password = String(body.password || "");
  const requestedRole = String(body.role || "viewer").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "") || "viewer";
  if (requestedRole === "superadmin") throw new Error("Cannot create another superadmin.");
  const roleMap = await getRolePermissionsMap();
  const incomingCustomFeats = Array.isArray(body.custom_features) && body.custom_features.length > 0
    ? body.custom_features.map((x: any) => String(x)).filter(Boolean)
    : null;
  const effectiveFeatsForSql = incomingCustomFeats || roleMap[requestedRole] || DEFAULT_ROLE_PERMISSIONS.viewer;
  const sqlBaseRole =
    effectiveFeatsForSql.some((f: string) => ["Generate", "Manual upload", "Schedule", "Customization", "Voice profiles"].includes(f))
      ? "operator"
      : "viewer";
  if (!/^[a-z0-9._-]{3,40}$/.test(username)) throw new Error("Username must be 3–40 letters, numbers, dots, underscores or hyphens.");
  if (displayName.length < 2) throw new Error("Enter the user's display name.");
  if (password.length < 12) throw new Error("Password must contain at least 12 characters.");
  const secured = await newPassword(password);
  const chatId = String(body.telegram_chat_id || "").trim() || null;
  const { data, error } = await db
    .from("admin_users")
    .insert({ username, display_name: displayName, role: sqlBaseRole, telegram_chat_id: chatId, created_by: session.user.id, ...secured })
    .select("id,username,display_name,role,telegram_chat_id,active,created_at")
    .single();
  if (error) throw error;
  if (!["operator", "viewer"].includes(requestedRole)) {
    const cr = await getCustomUserRoles();
    cr[String(data.id)] = requestedRole;
    await db.from("state").upsert({ key: "admin_user_custom_roles", value: JSON.stringify(cr) });
  }
  if (incomingCustomFeats) {
    const fo = await getUserFeatureOverrides();
    fo[String(data.id)] = incomingCustomFeats;
    await db.from("state").upsert({ key: "admin_user_feature_overrides", value: JSON.stringify(fo) });
  }
  const role = requestedRole;
  const waPhone = String(body.whatsapp_phone || "").replace(/[^\d+]/g, "").trim();
  const otpChannel = ["telegram", "whatsapp", "both"].includes(body.otp_channel)
    ? body.otp_channel
    : waPhone && !chatId
    ? "whatsapp"
    : "telegram";
  const mfaEnabled = body.mfa_enabled !== false;
  const prefs = await getUserOtpPrefs();
  prefs[String(data.id)] = { whatsapp_phone: waPhone, otp_channel: otpChannel, mfa_enabled: mfaEnabled };
  await saveUserOtpPrefs(prefs);

  if (body.timezone) {
    const tzCfg = await getUserTimezones();
    tzCfg.users[String(data.id)] = safeTimeZone(body.timezone, tzCfg.default_timezone);
    await db.from("state").upsert({ key: "admin_user_timezones", value: JSON.stringify(tzCfg) });
  }

  await audit(req, session.user, "user_created", true, body.device || {}, `@${username} (${role} · OTP: ${otpChannel})`);
  return { ok: true, user: { ...data, whatsapp_phone: waPhone, otp_channel: otpChannel, mfa_enabled: mfaEnabled } };
}

async function updateUser(body: any, session: any, _req?: Request) {
  requireSuperadmin(session);
  const userId = String(body.user_id || "").trim();
  if (!userId) throw new Error("Missing user_id.");

  const updates: Record<string, any> = {};
  if (body.display_name !== undefined) updates.display_name = String(body.display_name || "").trim();
  const hasCustomFeatsField = body.custom_features !== undefined;
  const nextCustomFeats =
    hasCustomFeatsField && Array.isArray(body.custom_features) && body.custom_features.length > 0
      ? body.custom_features.map((x: any) => String(x)).filter(Boolean)
      : null;

  if (hasCustomFeatsField) {
    const fo = await getUserFeatureOverrides();
    if (nextCustomFeats) fo[userId] = nextCustomFeats;
    else delete fo[userId];
    await db.from("state").upsert({ key: "admin_user_feature_overrides", value: JSON.stringify(fo) });
  }

  if (body.role !== undefined || hasCustomFeatsField) {
    const nextRole = String(body.role || "operator").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "") || "viewer";
    if (nextRole !== "superadmin") {
      const roleMap = await getRolePermissionsMap();
      const currentOverrides = hasCustomFeatsField ? (nextCustomFeats ? { [userId]: nextCustomFeats } : {}) : await getUserFeatureOverrides();
      const effectiveFeats = currentOverrides[userId] || roleMap[nextRole] || DEFAULT_ROLE_PERMISSIONS.viewer;
      updates.role =
        effectiveFeats.some((f: string) => ["Generate", "Manual upload", "Schedule", "Customization", "Voice profiles"].includes(f))
          ? "operator"
          : "viewer";
      if (body.role !== undefined) {
        const cr = await getCustomUserRoles();
        if (["operator", "viewer"].includes(nextRole)) delete cr[userId];
        else cr[userId] = nextRole;
        await db.from("state").upsert({ key: "admin_user_custom_roles", value: JSON.stringify(cr) });
      }
    }
  }
  if (body.telegram_chat_id !== undefined) {
    updates.telegram_chat_id = String(body.telegram_chat_id || "").trim() || null;
  }
  if (typeof body.active === "boolean") updates.active = body.active;

  if (Object.keys(updates).length > 0) {
    const { error } = await db.from("admin_users").update(updates).eq("id", userId).neq("role", "superadmin");
    if (error) throw error;
  }

  if (body.restore || updates.active === true) {
    const meta = await getUserStatusMeta();
    meta[userId] = { reactivated_at: new Date().toISOString() };
    await saveUserStatusMeta(meta);
    await db.from("admin_users").update({ active: true }).eq("id", userId);
  }

  if (body.whatsapp_phone !== undefined || body.otp_channel !== undefined || body.mfa_enabled !== undefined) {
    const prefs = await getUserOtpPrefs();
    const cur = prefs[userId] || {};
    prefs[userId] = {
      ...cur,
      whatsapp_phone:
        body.whatsapp_phone !== undefined
          ? String(body.whatsapp_phone || "").replace(/[^\d+]/g, "").trim()
          : cur.whatsapp_phone || "",
      otp_channel: ["telegram", "whatsapp", "both"].includes(body.otp_channel)
        ? body.otp_channel
        : cur.otp_channel || "telegram",
      mfa_enabled: body.mfa_enabled !== undefined ? Boolean(body.mfa_enabled) : cur.mfa_enabled !== false,
    };
    await saveUserOtpPrefs(prefs);
  }

  if (body.timezone) {
    const tzCfg = await getUserTimezones();
    tzCfg.users[userId] = safeTimeZone(body.timezone, tzCfg.default_timezone);
    await db.from("state").upsert({ key: "admin_user_timezones", value: JSON.stringify(tzCfg) });
  }

  if (updates.active === false) {
    await revokeAllUserAccess(userId);
  }

  return { ok: true, message: "User updated." };
}

async function deleteUser(body: any, session: any, _req?: Request) {
  requireSuperadmin(session);
  const userId = String(body.user_id || "").trim();
  if (!userId) throw new Error("Missing user_id.");
  const { data: targetUser } = await db.from("admin_users").select("id,role,username").eq("id", userId).maybeSingle();
  if (!targetUser) throw new Error("User not found.");
  if (targetUser.role === "superadmin" || String(userId) === String(session.user.id)) {
    throw new Error("Superadmin or your own active superadmin account cannot be deleted.");
  }

  await revokeAllUserAccess(userId);

  if (body.soft === true) {
    const { error } = await db.from("admin_users").update({ active: false }).eq("id", userId).neq("role", "superadmin");
    if (error) throw error;
    const meta = await getUserStatusMeta();
    meta[userId] = { deleted: true, deleted_at: new Date().toISOString() };
    await saveUserStatusMeta(meta);
    return { ok: true, message: `Archived @${targetUser.username}.` };
  }

  const { error } = await db.from("admin_users").delete().eq("id", userId).neq("role", "superadmin");
  if (error) throw error;
  const [meta, cr, fo] = await Promise.all([getUserStatusMeta(), getCustomUserRoles(), getUserFeatureOverrides()]);
  delete meta[userId];
  delete cr[userId];
  delete fo[userId];
  await Promise.all([
    saveUserStatusMeta(meta),
    db.from("state").upsert({ key: "admin_user_custom_roles", value: JSON.stringify(cr) }),
    db.from("state").upsert({ key: "admin_user_feature_overrides", value: JSON.stringify(fo) }),
  ]);
  return { ok: true, message: `Deleted @${targetUser.username}.` };
}

async function resetUserPassword(body: any, session: any, _req?: Request) {
  requireSuperadmin(session);
  const id = String(body.user_id || "");
  const password = String(body.password || "");
  if (password.length < 12) throw new Error("Password must contain at least 12 characters.");
  const { data: user } = await db.from("admin_users").select("id,username,role").eq("id", id).maybeSingle();
  if (!user || user.role === "superadmin") throw new Error("Only Operator and Viewer passwords can be reset here.");
  const secured = await newPassword(password);
  const { error } = await db.from("admin_users").update(secured).eq("id", id);
  if (error) throw error;
  await db.from("admin_sessions").update({ revoked_at: new Date().toISOString() }).eq("user_id", id);
  return { ok: true };
}

async function changeOwnPassword(body: any, session: any, _req?: Request) {
  const current = String(body.current_password || "");
  const password = String(body.new_password || "");
  if (password.length < 12) throw new Error("New password must contain at least 12 characters.");
  const { data: user } = await db
    .from("admin_users")
    .select("id,username,display_name,role,telegram_chat_id,password_hash,password_salt,password_iterations")
    .eq("id", session.user.id)
    .single();
  const valid = Boolean(user) && secureEqual(await passwordHash(current, user.password_salt, user.password_iterations), user.password_hash);
  if (!valid) throw new Error("Current password is incorrect.");

  const otpPrefsForPwd = await getUserOtpPrefs();
  const userNeedsMfa = otpPrefsForPwd[String(user.id)]?.mfa_enabled !== false;
  if (userNeedsMfa && (body.challenge_id || body.require_otp)) {
    const cid = String(body.challenge_id || "");
    const code = String(body.code || "");
    if (!/^\d{6}$/.test(code) || !cid) throw new Error("Enter the 6-digit Telegram OTP code.");
    const { data: otpRow } = await db.from("admin_login_otps").select("*").eq("id", cid).eq("user_id", user.id).maybeSingle();
    if (!otpRow || otpRow.consumed_at || new Date(otpRow.expires_at) <= new Date()) throw new Error("Password OTP expired.");
    const actualHash = await hmac(code, env("OTP_HASH_SECRET"));
    if (!secureEqual(actualHash, otpRow.otp_hash)) throw new Error("Incorrect 6-digit OTP code.");
    await db.from("admin_login_otps").update({ consumed_at: new Date().toISOString() }).eq("id", cid);
  }

  const secured = await newPassword(password);
  const { error } = await db.from("admin_users").update(secured).eq("id", user.id);
  if (error) throw error;
  await db.from("admin_sessions").update({ revoked_at: new Date().toISOString() }).eq("user_id", user.id).neq("id", session.id);
  return { ok: true };
}

async function requestOtp(req: Request, device: any = {}, username = "", password = "", takeover = false) {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  const userAgent = req.headers.get("user-agent") || "";
  const deviceHash = await hmac(`${String(device.id || "")}|${userAgent}`, env("OTP_HASH_SECRET"));
  const maskedIp = ip.includes(":")
    ? ip.split(":").slice(0, 4).join(":") + "::"
    : ip
        .split(".")
        .map((v, i) => (i === 3 ? "x" : v))
        .join(".");
  const metadata = {
    browser: String(device.browser || "").slice(0, 180),
    platform: String(device.platform || "").slice(0, 80),
    timezone: String(device.timezone || "").slice(0, 80),
    language: String(device.language || "").slice(0, 30),
    screen: String(device.screen || "").slice(0, 30),
  };
  const requesterHash = await hmac(ip, env("OTP_HASH_SECRET"));
  const requesterKey = `${requesterHash}:${deviceHash}`;
  const since = new Date(Date.now() - 60_000).toISOString();
  const hourAgo = new Date(Date.now() - 3600_000).toISOString();

  const [{ count }, { count: ipHourly }, { count: deviceHourly }, { count: globalHourly }] = await Promise.all([
    db.from("admin_login_otps").select("id", { count: "exact", head: true }).eq("requester_hash", requesterKey).gte("created_at", since),
    db.from("admin_login_otps").select("id", { count: "exact", head: true }).like("requester_hash", `${requesterHash}:%`).gte("created_at", hourAgo),
    db.from("admin_login_otps").select("id", { count: "exact", head: true }).like("requester_hash", `%:${deviceHash}`).gte("created_at", hourAgo),
    db.from("admin_login_otps").select("id", { count: "exact", head: true }).gte("created_at", hourAgo),
  ]);

  if ((count || 0) > 0) return json({ error: "Please wait one minute before requesting another code." }, 429);
  if ((ipHourly || 0) >= 8 || (deviceHourly || 0) >= 8 || (globalHourly || 0) >= 25) {
    return json({ error: "Too many login requests. Try again later." }, 429);
  }

  const [user, lifecycleMeta] = await Promise.all([
    findOrBootstrapUser(username, password),
    getUserStatusMeta().catch(() => ({} as Record<string, any>)),
  ]);
  const passwordMatches = user
    ? secureEqual(await passwordHash(password, user.password_salt, user.password_iterations), user.password_hash)
    : false;

  const isSoftDeleted = Boolean(user && lifecycleMeta[String(user.id)]?.deleted);
  if (user && passwordMatches && (user.active === false || isSoftDeleted)) {
    await Promise.all([
      revokeAllUserAccess(String(user.id)).catch(() => {}),
      audit(req, user, "password_login", false, metadata, isSoftDeleted ? "Blocked login: account deleted" : "Blocked login: account suspended"),
    ]);
    return json({ error: "Your account is suspended or disabled. Contact the superadmin.", force_logout: true }, 403);
  }

  if (user && passwordMatches && user.role !== "superadmin") {
    const { data: lastEv } = await db
      .from("admin_security_events")
      .select("created_at")
      .eq("username", user.username)
      .in("event_type", ["login_completed", "session_takeover", "otp_verified"])
      .eq("success", true)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    const life = lifecycleMeta[String(user.id)] || {};
    const refMs = Math.max(
      lastEv?.created_at ? new Date(lastEv.created_at).getTime() : 0,
      life.reactivated_at ? new Date(life.reactivated_at).getTime() : 0,
      user.created_at ? new Date(user.created_at).getTime() : 0
    );
    if (refMs > 0 && Date.now() - refMs > INACTIVITY_SUSPEND_MS) {
      await Promise.all([
        db.from("admin_users").update({ active: false }).eq("id", user.id),
        revokeAllUserAccess(String(user.id)),
        audit(req, user, "auto_suspended_7d_inactive", false, metadata, "Auto-suspended (>7d inactive)"),
      ]);
      return json({ error: "Your account was automatically suspended after 7 days of inactivity. Contact the superadmin.", force_logout: true }, 403);
    }
  }

  const suppliedValid = Boolean(user && user.active !== false && !isSoftDeleted && passwordMatches);
  if (!suppliedValid) {
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    await Promise.all([
      db.from("admin_login_otps").insert({
        otp_hash: await hmac(randomToken(), env("OTP_HASH_SECRET")),
        requester_hash: requesterKey,
        expires_at: expiresAt,
        consumed_at: new Date().toISOString(),
        attempts: 5,
      }),
      audit(req, user, "password_login", false, metadata, "Invalid username or password"),
    ]);
    return json({ error: "Invalid login details." }, 401);
  }

  const otpPrefsMap = await getUserOtpPrefs();
  const isMfaRequired = otpPrefsMap[String(user.id)]?.mfa_enabled !== false;

  if (!isMfaRequired) {
    const nowDirectIso = new Date().toISOString();
    const { data: activeSessions = [] } = await db
      .from("admin_sessions")
      .select("id,created_at,last_seen_at")
      .eq("user_id", user.id)
      .is("revoked_at", null)
      .gt("expires_at", nowDirectIso)
      .order("last_seen_at", { ascending: false });

    if (activeSessions.length > 0 && !takeover) {
      let existingDeviceInfo = "another browser or device";
      try {
        const { data: metaRow } = await db
          .from("state")
          .select("value")
          .eq("key", `admin_security:session:${activeSessions[0].id}`)
          .maybeSingle();
        if (metaRow?.value) {
          const parsed = JSON.parse(metaRow.value);
          if (parsed.platform || parsed.browser) {
            existingDeviceInfo = `${parsed.platform || "Device"} · ${String(parsed.browser || "").slice(0, 60)}`;
          }
        }
      } catch {}

      return json({
        direct_session_conflict: true,
        session_conflict: true,
        mfa_disabled: true,
        active_count: activeSessions.length,
        existing_device: existingDeviceInfo,
        last_seen_at: activeSessions[0].last_seen_at || activeSessions[0].created_at,
        message: `Account @${user.username} is already signed in on ${existingDeviceInfo}. Do you want to take over the session or cancel?`,
      });
    }

    if (activeSessions.length > 0) {
      await db.from("admin_sessions").update({ revoked_at: nowDirectIso }).eq("user_id", user.id).is("revoked_at", null);
    }

    const token = randomToken();
    const tokenHash = await digest(`${token}|${deviceHash}`);
    const { seconds: userIdleSec, minutes: timeoutMinutes } = await getUserIdleSeconds(user.id);
    const expires = new Date(Date.now() + userIdleSec * 1000).toISOString();
    const { data: sessionRow, error: sessErr } = await db
      .from("admin_sessions")
      .insert({ token_hash: tokenHash, expires_at: expires, user_id: user.id })
      .select("id")
      .single();
    if (sessErr) throw sessErr;

    await db.from("state").upsert({
      key: `admin_security:session:${sessionRow.id}`,
      value: JSON.stringify({
        created_at: nowDirectIso,
        device_bound: true,
        platform: String(device?.platform || "").slice(0, 60),
        browser: String(device?.browser || "").slice(0, 120),
      }),
    });

    const [userTz, customRoles, rolePerms, featOverrides] = await Promise.all([
      getUserTimezone(user.id),
      getCustomUserRoles(),
      getRolePermissionsMap(),
      getUserFeatureOverrides(),
      audit(
        req,
        user,
        takeover ? "session_takeover" : "login_completed",
        true,
        metadata,
        takeover ? "Direct password login (MFA off · took over session)" : "Direct password login (MFA off by superadmin)"
      ),
    ]);
    const effectiveRole = user.role === "superadmin" ? "superadmin" : (customRoles[String(user.id)] || user.role);
    const { customFeatures, effectiveFeatures } = await resolveEffectiveFeaturesForUser(
      String(user.id),
      effectiveRole,
      undefined,
      featOverrides
    );

    return json({
      direct_login: true,
      session_token: token,
      expires_in: userIdleSec,
      session_timeout_minutes: timeoutMinutes,
      expires_at: expires,
      role_permissions: rolePerms,
      user: {
        id: user.id,
        username: user.username,
        display_name: user.display_name,
        role: effectiveRole,
        timezone: userTz,
        mfa_enabled: false,
        custom_features: customFeatures,
        effective_features: effectiveFeatures,
      },
    });
  }

  const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, "0");
  const otpHash = await hmac(code, env("OTP_HASH_SECRET"));
  const nowIso = new Date().toISOString();
  const expiresAt = new Date(Date.now() + otpSeconds * 1000).toISOString();

  const [insertRes, activeSessRes] = await Promise.all([
    db
      .from("admin_login_otps")
      .insert({ otp_hash: otpHash, requester_hash: requesterKey, expires_at: expiresAt, user_id: user.id })
      .select("id")
      .single(),
    db
      .from("admin_sessions")
      .select("id", { count: "exact", head: true })
      .eq("user_id", user.id)
      .is("revoked_at", null)
      .gt("expires_at", nowIso),
  ]);
  if (insertRes.error) throw insertRes.error;
  const challengeId = insertRes.data.id;
  const activeCount = activeSessRes.count || 0;
  const activeNote = activeCount > 0 ? `${activeCount} active session open elsewhere (takeover prompt on verify)` : "";

  const [delivery] = await Promise.all([
    deliverFastOtp({
      user,
      code,
      purpose: "Sign-In Verification OTP",
      ip,
      metadata,
      activeSessionNote: activeNote,
    }),
    db.from("state").upsert({
      key: `admin_security:otp:${challengeId}`,
      value: JSON.stringify({ created_at: nowIso, ip_masked: maskedIp, ...metadata }),
    }),
    audit(req, user, "otp_requested", true, metadata, "Instant OTP dispatched"),
  ]);

  return json({ challenge_id: challengeId, expires_in: otpSeconds, delivered_via: delivery.delivered_via });
}

async function verifyOtp(body: any, req: Request) {
  const id = String(body.challenge_id || "");
  const code = String(body.code || "");
  const takeover = Boolean(body.takeover);
  if (!/^\d{6}$/.test(code)) return json({ error: "Enter the 6-digit code." }, 400);

  const { data } = await db.from("admin_login_otps").select("*,admin_users(id,username,display_name,role,active)").eq("id", id).maybeSingle();
  if (!data || data.consumed_at || new Date(data.expires_at) <= new Date()) return json({ error: "OTP expired. Request a new code." }, 401);
  if (data.attempts >= 5) return json({ error: "Too many attempts. Request a new code." }, 429);

  const actual = await hmac(code, env("OTP_HASH_SECRET"));
  const deviceHash = String(body.__device_hash || "");
  if (!String(data.requester_hash || "").endsWith(`:${deviceHash}`)) {
    return json({ error: "This code must be used on the same device that requested it." }, 401);
  }
  const user: any = Array.isArray(data.admin_users) ? data.admin_users[0] : data.admin_users;
  const lifeCheck = await getUserStatusMeta().catch(() => ({} as Record<string, any>));
  if (!user || user.active === false || lifeCheck[String(user.id)]?.deleted) {
    if (user?.id) await revokeAllUserAccess(String(user.id)).catch(() => {});
    return json({ error: "This account is suspended or disabled.", force_logout: true }, 403);
  }

  if (!secureEqual(actual, data.otp_hash)) {
    await db.from("admin_login_otps").update({ attempts: data.attempts + 1 }).eq("id", id);
    await audit(req, user, "otp_verified", false, body.device || {}, "Incorrect OTP");
    return json({ error: "Incorrect OTP." }, 401);
  }

  const nowIso = new Date().toISOString();
  const { data: activeSessions = [] } = await db
    .from("admin_sessions")
    .select("id,created_at,last_seen_at")
    .eq("user_id", user.id)
    .is("revoked_at", null)
    .gt("expires_at", nowIso)
    .order("last_seen_at", { ascending: false });

  if (activeSessions.length > 0 && !takeover) {
    let existingDeviceInfo = "another browser or device";
    try {
      const { data: metaRow } = await db
        .from("state")
        .select("value")
        .eq("key", `admin_security:session:${activeSessions[0].id}`)
        .maybeSingle();
      if (metaRow?.value) {
        const parsed = JSON.parse(metaRow.value);
        if (parsed.platform || parsed.browser) {
          existingDeviceInfo = `${parsed.platform || "Device"} · ${String(parsed.browser || "").slice(0, 60)}`;
        }
      }
    } catch {}

    return json({
      session_conflict: true,
      active_count: activeSessions.length,
      existing_device: existingDeviceInfo,
      last_seen_at: activeSessions[0].last_seen_at || activeSessions[0].created_at,
      message: `Account @${user.username} is already signed in on ${existingDeviceInfo}. Do you want to take over the session or cancel?`,
    });
  }

  await db.from("admin_login_otps").update({ consumed_at: nowIso }).eq("id", id);
  if (activeSessions.length > 0) {
    await db.from("admin_sessions").update({ revoked_at: nowIso }).eq("user_id", user.id).is("revoked_at", null);
  }

  const token = randomToken();
  const tokenHash = await digest(`${token}|${deviceHash}`);
  const { seconds: userIdleSec, minutes: timeoutMinutes } = await getUserIdleSeconds(user.id);
  const expires = new Date(Date.now() + userIdleSec * 1000).toISOString();
  const { data: sessionRow, error } = await db
    .from("admin_sessions")
    .insert({ token_hash: tokenHash, expires_at: expires, user_id: user.id })
    .select("id")
    .single();
  if (error) throw error;

  await db.from("state").upsert({
    key: `admin_security:session:${sessionRow.id}`,
    value: JSON.stringify({
      created_at: nowIso,
      device_bound: true,
      platform: String(body.device?.platform || "").slice(0, 60),
      browser: String(body.device?.browser || "").slice(0, 120),
    }),
  });
  const [userTz, customRoles, rolePerms, featOverrides] = await Promise.all([
    getUserTimezone(user.id),
    getCustomUserRoles(),
    getRolePermissionsMap(),
    getUserFeatureOverrides(),
    audit(req, user, takeover ? "session_takeover" : "login_completed", true, body.device || {}, takeover ? "Took over previous session" : "Authenticated via OTP"),
  ]);
  const effectiveRole = user.role === "superadmin" ? "superadmin" : (customRoles[String(user.id)] || user.role);
  const { customFeatures, effectiveFeatures } = await resolveEffectiveFeaturesForUser(
    String(user.id),
    effectiveRole,
    undefined,
    featOverrides
  );
  return json({
    session_token: token,
    expires_in: userIdleSec,
    session_timeout_minutes: timeoutMinutes,
    expires_at: expires,
    role_permissions: rolePerms,
    user: {
      id: user.id,
      username: user.username,
      display_name: user.display_name,
      role: effectiveRole,
      timezone: userTz,
      mfa_enabled: true,
      custom_features: customFeatures,
      effective_features: effectiveFeatures,
    },
  });
}

async function requestPasswordOtp(body: any, session: any, _req?: Request) {
  const current = String(body.current_password || "");
  const nextPass = String(body.new_password || "");
  if (nextPass.length < 12) throw new Error("New password must contain at least 12 characters.");

  const { data: user } = await db
    .from("admin_users")
    .select("id,username,display_name,role,telegram_chat_id,password_hash,password_salt,password_iterations")
    .eq("id", session.user.id)
    .single();

  const valid = Boolean(user) && secureEqual(await passwordHash(current, user.password_salt, user.password_iterations), user.password_hash);
  if (!valid) throw new Error("Current password is incorrect.");

  const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, "0");
  const otpHash = await hmac(code, env("OTP_HASH_SECRET"));
  const requesterKey = `pwd:${user.id}:${String(body.__device_hash || "")}`;
  const expiresAt = new Date(Date.now() + otpSeconds * 1000).toISOString();

  const { data: otpRow, error } = await db
    .from("admin_login_otps")
    .insert({ otp_hash: otpHash, requester_hash: requesterKey, expires_at: expiresAt, user_id: user.id })
    .select("id")
    .single();
  if (error) throw error;

  const reqIp = _req?.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  const delivery = await deliverFastOtp({
    user,
    code,
    purpose: "Password Change Verification OTP",
    ip: reqIp,
    metadata: body.device || {},
  });
  return { challenge_id: otpRow.id, expires_in: otpSeconds, delivered_via: delivery.delivered_via };
}

function formatCoverageCity(s: any) {
  const cities = Array.isArray(s?.cities)
    ? s.cities.filter(Boolean)
    : String(s?.city || "")
        .split(",")
        .map((x: string) => x.trim())
        .filter(Boolean);
  const country = String(s?.country || "IN").toUpperCase();
  return cities.length ? cities.join(", ") : `Nationwide (${country})`;
}

async function overview(session?: any) {
  const { data: jobs = [] } = await db
    .from("jobs")
    .select("id,title,topic,status,created_at,expires_at,error,youtube_url,narration_language,subtitle_language,privacy_status,voice_label,visual_mode")
    .order("created_at", { ascending: false })
    .limit(100);
  const { data: states = [] } = await db.from("state").select("key,value");
  const state = Object.fromEntries(states.map((x: any) => [x.key, x.value]));
  if (!state.cloudinary_stale_sweep_v2) {
    purgeStaleCloudinaryAssets(false).catch(() => {});
  }
  const s = await getSettings();
  let status = state.generation_status || "idle";
  let stage = state.generation_stage || "Ready for a new video";
  const startedAt = state.generation_started_at || "";
  const updatedAt = state.generation_updated_at || startedAt;
  const progress = Math.max(0, Math.min(100, Number(state.generation_progress || 0)));
  if (status === "running" && updatedAt && Date.now() - new Date(updatedAt).getTime() > 12 * 60_000) {
    status = "stale";
    stage = "The last generation stopped reporting. Cancel the queue or start a new run.";
  }
  let activeMeta: any = null;
  try {
    activeMeta = state.generation_active_meta ? JSON.parse(state.generation_active_meta) : null;
  } catch {
    activeMeta = null;
  }

  const ownerMap = session?.user?.role === "operator" ? await getJobOwnershipMap() : {};
  let scopedJobs = jobs;
  if (session?.user?.role === "operator") {
    scopedJobs = jobs.filter((j: any) => isJobOwnedByUser(j.id, session.user, ownerMap));
    // Operator workspace isolation: do NOT show global superadmin/other-operator active generation on an operator's Overview!
    if (["queued", "running", "approved", "uploading"].includes(status)) {
      const curJobId = String(state.current_job_id || "");
      const ownsUploadJob = curJobId ? isJobOwnedByUser(curJobId, session.user, ownerMap) : false;
      const ownsGenRun =
        activeMeta?.user_id
          ? String(activeMeta.user_id) === String(session.user.id)
          : activeMeta?.username
          ? String(activeMeta.username) === String(session.user.username)
          : false;
      if (!ownsUploadJob && !ownsGenRun) {
        status = "idle";
        stage = "Ready for a new video";
      }
    }
  }

  const nonFailedJobs = scopedJobs.filter((j: any) => !["failed", "upload_failed", "rejected", "expired"].includes(j.status));
  const latest = nonFailedJobs[0] || null;
  const uploadingOrApprovedJob =
    (state.current_job_id ? scopedJobs.find((j: any) => String(j.id) === String(state.current_job_id) && ["approved", "uploading"].includes(j.status)) : null) ||
    scopedJobs.find((j: any) => ["approved", "uploading"].includes(j.status)) ||
    null;
  const active = scopedJobs.find((j: any) => ["awaiting_approval", "approved", "uploading"].includes(j.status)) || null;
  const failure = scopedJobs.find((j: any) => ["failed", "upload_failed"].includes(j.status)) || null;

  if (status === "idle" && !active && latest?.status === "uploaded") {
    stage = "Latest video published on YouTube";
  }

  const TERMINAL_GEN_JOB_STATUSES = ["awaiting_approval", "approved", "uploading", "uploaded", "upload_failed", "failed", "rejected", "expired"];
  const startedMs = startedAt ? new Date(startedAt).getTime() : 0;

  // CRITICAL SELF-HEAL: If `state` still says `queued` / `running` (e.g. from an earlier GitHub poll during runner teardown),
  // check if the worker ALREADY created the finished job row in `jobs` (`awaiting_approval` / `uploaded` / `failed`).
  // If so, generation is 100% finished — reset `status` to `idle` immediately so Overview NEVER gets stuck at 88%!
  const finishedJobForCurrentGen =
    ["queued", "running"].includes(status) && startedMs > 0
      ? jobs.find((j: any) => {
          const jMs = new Date(j.created_at || 0).getTime();
          return (
            jMs >= startedMs - 15_000 &&
            TERMINAL_GEN_JOB_STATUSES.includes(String(j.status || "")) &&
            !String(j.id || "").startsWith("yt-") &&
            !String(j.id || "").startsWith("ig-") &&
            !String(j.id || "").startsWith("manual-")
          );
        }) || null
      : null;

  if (finishedJobForCurrentGen) {
    status = "idle";
    stage =
      finishedJobForCurrentGen.status === "awaiting_approval"
        ? "Draft prepared and ready for approval"
        : finishedJobForCurrentGen.status === "uploaded"
        ? "Latest video published on YouTube"
        : "Ready for a new video";
    (async () => {
      try {
        await db.from("state").upsert([
          { key: "generation_status", value: "idle" },
          { key: "generation_stage", value: stage },
          { key: "generation_progress", value: "100" },
          { key: "generation_active_meta", value: "" },
        ]);
      } catch {}
    })();
  }

  const isGeneratingLive = ["queued", "running"].includes(status);
  const isUploadingLive = ["approved", "uploading"].includes(status);
  // Look up an in-flight job ONLY (`queued` / `running`) — NEVER treat `awaiting_approval` as still generating!
  const newlyCreatedRunJob =
    isGeneratingLive && startedMs > 0
      ? scopedJobs.find(
          (j: any) =>
            new Date(j.created_at || 0).getTime() >= startedMs - 5000 &&
            !TERMINAL_GEN_JOB_STATUSES.includes(String(j.status || ""))
        ) || null
      : null;

  const fullOwnerMap = await getJobOwnershipMap().catch(() => ({} as Record<string, JobOwnerMeta>));

  const activeRunPayload = isGeneratingLive
    ? {
        id: newlyCreatedRunJob?.id || `live-gen-${startedAt || "now"}`,
        kind: "generate",
        label: "Generating",
        title: newlyCreatedRunJob?.title || activeMeta?.title || activeMeta?.topic || stage,
        topic: newlyCreatedRunJob?.topic || activeMeta?.source_type || state.generation_trigger || "Video generation",
        status,
        stage,
        progress,
        started_at: startedAt,
        updated_at: updatedAt,
        narration_language: newlyCreatedRunJob?.narration_language || activeMeta?.narration_language || "",
        subtitle_language: newlyCreatedRunJob?.subtitle_language || activeMeta?.subtitle_language || "",
        privacy_status: newlyCreatedRunJob?.privacy_status || activeMeta?.privacy_status || "",
        llm_provider: activeMeta?.llm_provider || "",
        llm_model: activeMeta?.llm_model || "",
        voice_label: newlyCreatedRunJob?.voice_label || activeMeta?.voice_label || "",
        visual_mode: activeMeta?.ai_film_mode ? `100% AI Film (${activeMeta.cinematic_model || "cinema"})` : (newlyCreatedRunJob?.visual_mode || ""),
        upload_target: activeMeta?.upload_target || "",
        username: activeMeta?.username || (newlyCreatedRunJob?.id ? fullOwnerMap[String(newlyCreatedRunJob.id)]?.username : null) || null,
        user_role: activeMeta?.user_role || null,
      }
    : isUploadingLive && uploadingOrApprovedJob
    ? {
        id: uploadingOrApprovedJob.id,
        kind: "upload",
        label: "Uploading",
        title: uploadingOrApprovedJob.title,
        topic: uploadingOrApprovedJob.topic || "Publishing",
        status,
        stage,
        progress: progress || 92,
        started_at: startedAt || uploadingOrApprovedJob.created_at,
        updated_at: updatedAt,
        narration_language: uploadingOrApprovedJob.narration_language || "",
        subtitle_language: uploadingOrApprovedJob.subtitle_language || "",
        privacy_status: uploadingOrApprovedJob.privacy_status || "",
        voice_label: uploadingOrApprovedJob.voice_label || "",
        visual_mode: uploadingOrApprovedJob.visual_mode || "",
        username: fullOwnerMap[String(uploadingOrApprovedJob.id)]?.username || null,
      }
    : null;

  const isGenericWorkflowName = (t: unknown) =>
    /^(?:upload[-_ ]approved(?:[-_ ]video)?|upload[-_ ]video|generate[-_ ]video|daily[-_ ]news[-_ ]video|publishing[-_ ]video|active[-_ ]video[-_ ]generation|video[-_ ]job)$/i.test(
      String(t || "").trim()
    );

  // Build unified server-side `active_runs` list:
  // 1) Add active DB jobs FIRST (real video title, real job ID, real owner) so GitHub's generic workflow name
  //    ("Upload approved video" / "Generate video") NEVER creates a duplicate pill alongside the real video!
  const activeRunsList: any[] = [];
  if (activeRunPayload) {
    activeRunsList.push(activeRunPayload);
  }

  for (const j of scopedJobs) {
    if (["queued", "running", "uploading", "approved", "awaiting_approval"].includes(j.status)) {
      if (activeRunsList.some((r) => String(r.id) === String(j.id))) continue;
      const isUp = ["uploading", "approved"].includes(j.status);
      const isAwait = j.status === "awaiting_approval";
      const jKind = isUp ? "upload" : isAwait ? "approval" : "generate";
      // If `activeRunPayload` is already the live `generate` run for this newly created DB job, merge instead of duplicating
      const sameGenIdx = !isAwait && !isUp ? activeRunsList.findIndex((r) => r.kind === "generate" && (String(r.id).startsWith("live-gen-") || r.title === j.title)) : -1;
      if (sameGenIdx >= 0) {
        activeRunsList[sameGenIdx] = {
          ...activeRunsList[sameGenIdx],
          id: j.id,
          title: j.title || activeRunsList[sameGenIdx].title,
          username: activeRunsList[sameGenIdx].username || fullOwnerMap[String(j.id)]?.username || null,
        };
        continue;
      }
      activeRunsList.push({
        id: j.id,
        kind: jKind,
        label: isUp ? "Uploading" : isAwait ? "Awaiting approval" : "Generating",
        title: j.title || j.topic || "Video job",
        topic: j.topic || "Video job",
        status: j.status,
        stage: isUp ? `Uploading: ${j.title || "video"}` : isAwait ? `Ready for review & approval` : (j.title || j.status),
        progress: isUp ? 92 : isAwait ? 100 : 45,
        started_at: j.created_at,
        updated_at: updatedAt || j.created_at,
        narration_language: j.narration_language || "",
        subtitle_language: j.subtitle_language || "",
        privacy_status: j.privacy_status || "",
        voice_label: j.voice_label || "",
        visual_mode: j.visual_mode || "",
        username: fullOwnerMap[String(j.id)]?.username || null,
      });
    }
  }

  let effectiveProgress = progress;
  let effectiveStartedAt = startedAt;
  let effectiveUpdatedAt = updatedAt;
  let effectiveActiveRun = activeRunPayload;

  // 2) Reconcile live GitHub Actions runs (4.5s edge-cached):
  //    - If an `upload` or `generate` DB job is ALREADY in `activeRunsList`, ENRICH it in-place (never add a second generic "Uploading: Upload approved video" pill!).
  //    - Only add a new item when no item of that `kind` exists yet (e.g., `upload-approved.yml` finished and cleared `generation_status` while `generate-video.yml` is still running before creating its DB row).
  const operatorOwnsMeta =
    session?.user?.role === "operator" &&
    activeMeta &&
    (String(activeMeta.user_id || "") === String(session.user.id) ||
      String(activeMeta.username || "") === String(session.user.username));

  if (session?.user?.role !== "operator" || operatorOwnsMeta) {
    const ghLiveRuns = await fetchLiveGithubActiveRuns();
    for (const gr of ghLiveRuns) {
      if (session?.user?.role === "operator" && gr.kind !== "generate") continue;
      const grStartMs = gr.started_at ? new Date(gr.started_at).getTime() : 0;

      // CRITICAL: When Python finishes rendering & inserts the `awaiting_approval` (or `failed`) job row in DB,
      // the GitHub Actions VM takes ~15-40s to tear down. Do NOT resurrect a completed job at 88%!
      if (gr.kind === "generate" && grStartMs > 0) {
        const alreadyFinishedInDb = jobs.some((j: any) => {
          const jMs = new Date(j.created_at || 0).getTime();
          return (
            jMs >= grStartMs - 15_000 &&
            TERMINAL_GEN_JOB_STATUSES.includes(String(j.status || "")) &&
            !String(j.id || "").startsWith("yt-") &&
            !String(j.id || "").startsWith("ig-") &&
            !String(j.id || "").startsWith("manual-")
          );
        });
        if (alreadyFinishedInDb) continue;
      }

      // Similarly, if `upload-approved.yml` already marked the job `uploaded` / `upload_failed` and is just tearing down, skip it!
      if (gr.kind === "upload" && !uploadingOrApprovedJob && grStartMs > 0 && Date.now() - grStartMs > 20_000) {
        continue;
      }

      const existingKindIdx = activeRunsList.findIndex((r) => r.kind === gr.kind);
      if (existingKindIdx >= 0) {
        // Enrich the existing real-titled item with live GitHub timestamp/status without duplicating it!
        const existing = activeRunsList[existingKindIdx];
        activeRunsList[existingKindIdx] = {
          ...existing,
          gh_run_id: gr.gh_run_id,
          status: gr.kind === "upload" ? "uploading" : existing.status,
          progress: gr.kind === "upload" ? Math.max(Number(existing.progress || 90), Number(gr.progress || 90)) : existing.progress,
          updated_at: gr.updated_at || existing.updated_at,
          title: !isGenericWorkflowName(existing.title)
            ? existing.title
            : (!isGenericWorkflowName(gr.title) ? gr.title : (uploadingOrApprovedJob?.title || activeMeta?.title || existing.title)),
        };
        continue;
      }

      const metaMatchesRun =
        gr.kind === "generate" &&
        activeMeta &&
        (!activeMeta.started_at ||
          Math.abs(new Date(activeMeta.started_at).getTime() - new Date(gr.started_at).getTime()) < 20 * 60_000);

      const resolvedUploadJob = gr.kind === "upload" ? uploadingOrApprovedJob : null;
      const mergedRun = metaMatchesRun
        ? {
            id: `gh-${gr.gh_run_id}`,
            gh_run_id: gr.gh_run_id,
            kind: "generate",
            label: "Generating",
            title: gr.title && !isGenericWorkflowName(gr.title) ? gr.title : (activeMeta.title || activeMeta.topic || gr.title),
            topic: activeMeta.source_type || "Video generation",
            status: gr.status,
            stage: gr.stage,
            progress: progress > 4 && progress < 100 ? progress : gr.progress,
            started_at: gr.started_at || activeMeta.started_at,
            updated_at: gr.updated_at,
            narration_language: activeMeta.narration_language || "",
            subtitle_language: activeMeta.subtitle_language || "",
            privacy_status: activeMeta.privacy_status || "",
            llm_provider: activeMeta.llm_provider || "",
            llm_model: activeMeta.llm_model || "",
            voice_label: activeMeta.voice_label || "",
            visual_mode: activeMeta.ai_film_mode ? `100% AI Film (${activeMeta.cinematic_model || "cinema"})` : "",
            upload_target: activeMeta.upload_target || "",
            username: activeMeta.username || null,
          }
        : resolvedUploadJob
        ? {
            id: resolvedUploadJob.id,
            gh_run_id: gr.gh_run_id,
            kind: "upload",
            label: "Uploading",
            title: resolvedUploadJob.title || gr.title,
            topic: resolvedUploadJob.topic || "Publishing",
            status: "uploading",
            stage: `Uploading: ${resolvedUploadJob.title || "approved video"}`,
            progress: Math.max(92, Number(gr.progress || 90)),
            started_at: gr.started_at || resolvedUploadJob.created_at,
            updated_at: gr.updated_at,
            narration_language: resolvedUploadJob.narration_language || "",
            subtitle_language: resolvedUploadJob.subtitle_language || "",
            privacy_status: resolvedUploadJob.privacy_status || "",
            voice_label: resolvedUploadJob.voice_label || "",
            visual_mode: resolvedUploadJob.visual_mode || "",
            username: fullOwnerMap[String(resolvedUploadJob.id)]?.username || null,
          }
        : {
            id: `gh-${gr.gh_run_id}`,
            ...gr,
          };

      activeRunsList.unshift(mergedRun);
      if (!["queued", "running"].includes(status) && gr.kind === "generate") {
        // Compute in-memory ONLY — NEVER overwrite `state.generation_status` / `generation_progress` in DB with an estimated 88%,
        // otherwise `state` stays permanently stuck at "running / 88%" after the GitHub Actions VM exits!
        status = gr.status;
        stage = mergedRun.stage;
        effectiveProgress = mergedRun.progress;
        effectiveStartedAt = mergedRun.started_at;
        effectiveUpdatedAt = mergedRun.updated_at;
        effectiveActiveRun = mergedRun;
      } else if (status === "idle" && gr.kind === "upload") {
        status = mergedRun.status;
        stage = mergedRun.stage;
        effectiveProgress = mergedRun.progress;
        effectiveStartedAt = mergedRun.started_at;
        effectiveUpdatedAt = mergedRun.updated_at;
        effectiveActiveRun = mergedRun;
      }
    }
  }

  return {
    status,
    stage,
    progress: status === "idle" ? 0 : effectiveProgress,
    started_at: status === "idle" ? (latest?.created_at || "") : effectiveStartedAt,
    updated_at: status === "idle" ? (latest?.created_at || "") : effectiveUpdatedAt,
    trigger: state.generation_trigger || "",
    last_scheduled_run_at: state.last_scheduled_run_at || "",
    last_scheduled_status: state.last_scheduled_status || "",
    error: state.generation_error || (status === "failed" ? failure?.error || "" : ""),
    active_run: effectiveActiveRun,
    active_runs: activeRunsList,
    current_job: isGeneratingLive ? newlyCreatedRunJob : (active || latest),
    latest_job: latest,
    schedule: s.schedule || { enabled: false, time: "09:00", days: [0, 1, 2, 3, 4, 5, 6], timezone: "Asia/Kolkata" },
    total: nonFailedJobs.length,
    pending: scopedJobs.filter((j: any) => j.status === "awaiting_approval").length,
    approved: scopedJobs.filter((j: any) => ["approved", "uploading"].includes(j.status)).length,
    uploaded: scopedJobs.filter((j: any) => j.status === "uploaded").length,
    failed: scopedJobs.filter((j: any) => ["failed", "upload_failed", "expired"].includes(j.status)).length,
    selection: {
      audio: s.audio_language || state.requested_language || "English",
      subtitles: s.subtitle_language || state.requested_subtitles || "Hindi",
      privacy: s.privacy || state.requested_privacy || "private",
      visuals: s.visual_mode === "cards_only" ? "Designed cards" : "Multi-source images",
      llm: s.llm_provider || "groq",
      voice: state.requested_voice || "Automatic matching voice",
      duration: normalizeDuration(s.duration, 45),
      city: formatCoverageCity(s),
    },
  };
}

async function analytics(body: any) {
  const nowMs = Date.now();
  const range = String(body.range || "24h");
  let sinceMs = nowMs - Math.min(365, Math.max(1, Number(body.days || 1))) * 86400000;
  let untilMs = nowMs;

  if (range === "1h") sinceMs = nowMs - 3600_000;
  else if (range === "2h") sinceMs = nowMs - 2 * 3600_000;
  else if (range === "6h") sinceMs = nowMs - 6 * 3600_000;
  else if (range === "12h") sinceMs = nowMs - 12 * 3600_000;
  else if (range === "24h" || range === "1d") sinceMs = nowMs - 24 * 3600_000;
  else if (range === "2d") sinceMs = nowMs - 2 * 86400_000;
  else if (range === "7d" || range === "week") sinceMs = nowMs - 7 * 86400_000;
  else if (range === "month") sinceMs = nowMs - 30 * 86400_000;
  else if (range === "custom" && body.start_at) {
    const parsedStart = new Date(String(body.start_at)).getTime();
    const parsedEnd = body.end_at ? new Date(String(body.end_at)).getTime() : nowMs;
    if (Number.isFinite(parsedStart)) sinceMs = parsedStart;
    if (Number.isFinite(parsedEnd) && parsedEnd > sinceMs) untilMs = parsedEnd;
  }

  const spanHours = (untilMs - sinceMs) / 3600_000;
  const fineGrain = spanHours <= 48;
  const activeTz = safeTimeZone(body.timezone, "Asia/Kolkata");

  const fmtSlot = (iso: string) => {
    const d = new Date(iso);
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat("en-CA", {
        timeZone: activeTz,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false,
      })
        .formatToParts(d)
        .map((p) => [p.type, p.value])
    );
    if (spanHours <= 6) return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
    if (fineGrain) return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
    return `${parts.year}-${parts.month}-${parts.day}`;
  };

  const sinceIso = new Date(sinceMs).toISOString();
  const untilIso = new Date(untilMs).toISOString();

  let query = db
    .from("usage_events")
    .select("provider,metric,amount,created_at,details")
    .gte("created_at", sinceIso)
    .lte("created_at", untilIso)
    .order("created_at");
  if (body.provider && body.provider !== "all") query = query.eq("provider", body.provider);
  if (body.metric && body.metric !== "all") query = query.eq("metric", body.metric);
  const { data: usage = [] } = await query;

  const summaries = new Map<string, number>();
  const usageDaily: any[] = [];
  for (const row of usage) {
    const slot = fmtSlot(row.created_at);
    const series = `${row.provider} · ${String(row.metric || "").replaceAll("_", " ")}`;
    usageDaily.push({
      day: slot,
      exact_at: row.created_at,
      details: row.details || "",
      series,
      total: Number(row.amount),
      provider: row.provider,
      metric: row.metric,
    });
    const key = `${row.provider}|${row.metric}`;
    summaries.set(key, (summaries.get(key) || 0) + Number(row.amount));
  }

  const { data: jobs = [] } = await db
    .from("jobs")
    .select("id,title,status,error,created_at")
    .gte("created_at", sinceIso)
    .lte("created_at", untilIso)
    .order("created_at");

  const reasons = new Map<string, number>();
  const failureDaily: any[] = [];
  const jobDaily: any[] = [];
  const statusTotals = new Map<string, number>();
  for (const row of jobs) {
    const slot = fmtSlot(String(row.created_at));
    const status = String(row.status);
    jobDaily.push({
      day: slot,
      exact_at: row.created_at,
      title: row.title,
      series: status.replaceAll("_", " "),
      total: 1,
    });
    statusTotals.set(status, (statusTotals.get(status) || 0) + 1);
    if (["failed", "upload_failed", "expired"].includes(status)) {
      const reason =
        status === "expired"
          ? "Approval expired"
          : String(row.error || status.replaceAll("_", " "))
              .replace(/https?:\/\/\S+/g, "[service]")
              .slice(0, 80);
      reasons.set(reason, (reasons.get(reason) || 0) + 1);
      failureDaily.push({ day: slot, exact_at: row.created_at, series: reason, total: 1 });
    }
  }

  const [{ data: catalogUsage }, savedSettings, { data: failoverRows }, storedKeys, ghProbe] = await Promise.all([
    db.from("usage_events").select("provider,metric").order("created_at", { ascending: false }).limit(600),
    getSettings().catch(() => ({} as any)),
    db
      .from("usage_events")
      .select("provider,metric,amount,created_at,details")
      .or("provider.eq.llm_failover,provider.eq.image_router,metric.eq.failover,metric.eq.fallbacks")
      .gte("created_at", sinceIso)
      .lte("created_at", untilIso)
      .order("created_at", { ascending: false })
      .limit(120),
    getStoredApiKeys().catch(() => ({} as Record<string, string>)),
    probeGithubAndYoutube().catch(() => ({ secretNames: new Set<string>() } as any)),
  ]);

  const maskTail = (v: string) => {
    const clean = String(v || "").trim();
    if (!clean) return "";
    return clean.length > 4 ? `…${clean.slice(-4)}` : "set";
  };
  const readVaultOrEdge = (keys: string[]) => {
    for (const k of keys) {
      const sv = String(storedKeys?.[k] || "").trim();
      if (sv) return { val: sv, key: k, source: "vault" as const };
      const ev = env(k);
      if (ev) return { val: ev, key: k, source: "edge" as const };
    }
    return { val: "", key: keys[0], source: "" as const };
  };

  const cfSlotSpecs = [
    {
      slot: 1,
      accKeys: ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_ACCOUNT_ID_1", "CLOUDFLARE_ACCOUNT_ID1", "CF_ACCOUNT_ID", "CF_ACCOUNT_ID_1"],
      tokKeys: ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_API_TOKEN_1", "CLOUDFLARE_API_TOKEN1", "CLOUDFLARE_TOKEN", "CLOUDFLARE_TOKEN_1", "CF_API_TOKEN", "CF_API_TOKEN_1"],
    },
    {
      slot: 2,
      accKeys: ["CLOUDFLARE_ACCOUNT_ID_2", "CLOUDFLARE_ACCOUNT_ID2", "CF_ACCOUNT_ID_2"],
      tokKeys: ["CLOUDFLARE_API_TOKEN_2", "CLOUDFLARE_API_TOKEN2", "CLOUDFLARE_TOKEN_2", "CF_API_TOKEN_2"],
    },
    {
      slot: 3,
      accKeys: ["CLOUDFLARE_ACCOUNT_ID_3", "CLOUDFLARE_ACCOUNT_ID3", "CF_ACCOUNT_ID_3"],
      tokKeys: ["CLOUDFLARE_API_TOKEN_3", "CLOUDFLARE_API_TOKEN3", "CLOUDFLARE_TOKEN_3", "CF_API_TOKEN_3"],
    },
    {
      slot: 4,
      accKeys: ["CLOUDFLARE_ACCOUNT_ID_4", "CLOUDFLARE_ACCOUNT_ID4", "CF_ACCOUNT_ID_4"],
      tokKeys: ["CLOUDFLARE_API_TOKEN_4", "CLOUDFLARE_API_TOKEN4", "CLOUDFLARE_TOKEN_4", "CF_API_TOKEN_4"],
    },
    {
      slot: 5,
      accKeys: ["CLOUDFLARE_ACCOUNT_ID_5", "CLOUDFLARE_ACCOUNT_ID5", "CF_ACCOUNT_ID_5"],
      tokKeys: ["CLOUDFLARE_API_TOKEN_5", "CLOUDFLARE_API_TOKEN5", "CLOUDFLARE_TOKEN_5", "CF_API_TOKEN_5"],
    },
  ];

  // Match every Cloudflare usage event to Slot #1..#5 (both new `cloudflare_flux_1..3` AND legacy `cloudflare_flux` rows!)
  const resolveCfSlotFromRow = (row: any): number => {
    const p = String(row?.provider || "").toLowerCase();
    const mProv = p.match(/^cloudflare_flux_([1-5])$/);
    if (mProv) return Number(mProv[1]);
    if (p === "cloudflare_flux") {
      const det = String(row?.details || "");
      const mDet = det.match(/(?:cf_|CF\s*#?)([1-5])/i);
      return mDet ? Number(mDet[1]) : 1;
    }
    return 0;
  };

  const slot1Acc = readVaultOrEdge(cfSlotSpecs[0].accKeys);
  const ghSecretSet: Set<string> = ghProbe?.secretNames instanceof Set ? ghProbe.secretNames : new Set();

  const cloudflarePool = cfSlotSpecs
    .map((sp) => {
      let accFound = readVaultOrEdge(sp.accKeys);
      const tokFound = readVaultOrEdge(sp.tokKeys);
      let sharedAccount = false;
      if (!accFound.val && tokFound.val && slot1Acc.val) {
        accFound = { val: slot1Acc.val, key: `${slot1Acc.key} (shared)`, source: slot1Acc.source };
        sharedAccount = true;
      }
      const inGithubTok = sp.tokKeys.some((k) => ghSecretSet.has(k));
      const inGithubAcc = sp.accKeys.some((k) => ghSecretSet.has(k)) || ghSecretSet.has("CLOUDFLARE_ACCOUNT_ID");

      let imagesGenerated = 0;
      let fallbacksCount = 0;
      let lastUsedAt = "";
      let lastSuccessDetail = "";
      let lastFallbackDetail = "";

      for (const row of usage) {
        if (resolveCfSlotFromRow(row) !== sp.slot) continue;
        const amt = Number(row.amount || 0);
        if (row.metric === "generated_images") {
          imagesGenerated += amt;
          lastUsedAt = row.created_at;
          lastSuccessDetail = String(row.details || "");
        } else if (row.metric === "fallbacks" || row.metric === "failover") {
          fallbacksCount += amt;
          lastUsedAt = row.created_at;
          lastFallbackDetail = String(row.details || "");
        }
      }

      const configuredForWorker = Boolean(accFound.val && tokFound.val);
      const halfConfigured = Boolean(!configuredForWorker && (accFound.val || tokFound.val));
      const githubOnly = Boolean(!configuredForWorker && (inGithubTok && inGithubAcc));

      let status: "active" | "fallback" | "standby" | "github_only" | "incomplete" | "missing" = "missing";
      if (configuredForWorker) {
        if (fallbacksCount > 0 && imagesGenerated === 0) status = "fallback";
        else if (imagesGenerated > 0 && fallbacksCount > 0) status = "fallback";
        else if (imagesGenerated > 0) status = "active";
        else status = "standby";
      } else if (githubOnly) {
        status = "github_only";
      } else if (halfConfigured) {
        status = "incomplete";
      }

      return {
        slot: sp.slot,
        provider_id: `cloudflare_flux_${sp.slot}`,
        status,
        configured: configuredForWorker,
        github_only: githubOnly,
        shared_account: sharedAccount,
        token_key: tokFound.key || sp.tokKeys[0],
        account_key: accFound.key || sp.accKeys[0],
        account_hint: maskTail(accFound.val),
        token_hint: maskTail(tokFound.val),
        images_generated: imagesGenerated,
        fallbacks: fallbacksCount,
        last_used_at: lastUsedAt,
        last_success_detail: lastSuccessDetail,
        last_fallback_detail: lastFallbackDetail,
      };
    })
    .filter((item) => item.slot <= 3 || item.configured || item.github_only || item.images_generated > 0 || item.fallbacks > 0);

  // Enrich failover rows into crystal-clear structured fields (Stage, Tried/Failed Source, Switched To, Reason, Try Chain)
  const enrichFailoverRow = (fo: any) => {
    const prov = String(fo?.provider || "");
    const det = String(fo?.details || "").trim();
    const cfSlotMatch = prov.match(/^cloudflare_flux_([1-5])$/) || det.match(/(?:cf_|CF\s*#?)([1-5])/i);
    const cfSlotNum = cfSlotMatch ? Number(cfSlotMatch[1]) : 0;

    const elSlotMatch = prov.match(/^elevenlabs_([1-5])$/) || det.match(/(?:EL\s*#?|ElevenLabs\s*#)([1-5])/i);
    const elSlotNum = elSlotMatch ? Number(elSlotMatch[1]) : 0;

    let stage = "Pipeline Fallback";
    if (prov === "llm_failover" || /^(?:groq|gemini|openrouter|openai|anthropic)_[1-5]$/.test(prov)) {
      stage = "AI Writer (LLM)";
    } else if (
      prov.startsWith("cloudflare_flux") ||
      prov.startsWith("fal_flux") ||
      prov.startsWith("hf_flux") ||
      prov.startsWith("hf_zerogpu_flux") ||
      prov.startsWith("pollinations_flux") ||
      ["openrouter", "gemini", "openai", "image_router"].includes(prov)
    ) {
      stage = cfSlotNum ? `Cloudflare #${cfSlotNum} (Image)` : "Scene Image Gen";
    } else if (prov === "system_tts" || prov.startsWith("elevenlabs")) {
      stage = elSlotNum ? `ElevenLabs #${elSlotNum} (Voice)` : "Voice / TTS";
    } else if (prov.startsWith("tavily") || prov === "slicer_rss") {
      stage = "News Search";
    } else if (prov.includes("video") || prov.includes("veo")) {
      stage = "Cinema Video";
    }

    const parts = det.split("|").map((s) => s.trim()).filter(Boolean);
    const routeSegment = parts[0] || det;
    let fromSource = prov;
    let toTarget = "Next configured backup";

    const arrowMatch = routeSegment.match(/^(.+?)\s*(?:->|→)\s*(.+)$/);
    if (arrowMatch) {
      fromSource = arrowMatch[1].trim();
      toTarget = arrowMatch[2].trim();
    } else if (cfSlotNum) {
      fromSource = `Cloudflare Token #${cfSlotNum}`;
      toTarget = det.includes("next CF") ? `Cloudflare Token #${cfSlotNum + 1}` : "Backup Image Provider";
    }

    let reason = "";
    let chain = "";
    for (const seg of parts.slice(1)) {
      if (/^reason:/i.test(seg)) reason = seg.replace(/^reason:\s*/i, "").trim();
      else if (/^(?:chain|tried):/i.test(seg)) chain = seg.replace(/^(?:chain|tried):\s*/i, "").trim();
      else if (!reason) reason = seg;
    }
    if (!reason && !arrowMatch) reason = det;

    return {
      ...fo,
      cf_slot: cfSlotNum,
      stage,
      from_source: fromSource,
      to_target: toTarget,
      reason: reason || "Quota / network fallback",
      chain,
    };
  };

  const enrichedFailovers = (failoverRows || []).map(enrichFailoverRow);

  const customProvIds = Array.isArray(savedSettings?.custom_ai_providers)
    ? savedSettings.custom_ai_providers.map((c: any) => String(c?.id || "")).filter(Boolean)
    : [];
  const baseProviders = [
    "cloudflare_flux_1",
    "cloudflare_flux_2",
    "cloudflare_flux_3",
    "cloudflare_flux",
    "hf_zerogpu_flux",
    "hf_flux",
    "fal_flux",
    "pollinations_flux",
    "image_router",
    "tavily_images",
    "pixabay",
    "unsplash",
    "groq",
    "gemini",
    "openrouter",
    "openai",
    "anthropic",
    "llm_failover",
    "tavily",
    "slicer_rss",
    "elevenlabs",
    "system_tts",
    "youtube",
    "instagram",
    ...customProvIds,
  ];
  const baseMetrics = [
    "generated_images",
    "fetched_images",
    "fallbacks",
    "failover",
    "input_tokens",
    "output_tokens",
    "searches",
    "characters",
    "clips",
    "uploads",
    "duplicates_prevented",
  ];

  const allProviders = [
    ...new Set([
      ...baseProviders,
      ...usage.map((r: any) => String(r.provider || "")),
      ...(catalogUsage || []).map((r: any) => String(r.provider || "")),
    ].filter(Boolean)),
  ].sort();

  const allMetrics = [
    ...new Set([
      ...baseMetrics,
      ...usage.map((r: any) => String(r.metric || "")),
      ...(catalogUsage || []).map((r: any) => String(r.metric || "")),
    ].filter(Boolean)),
  ].sort();

  // Universal Multi-API-Key Pool Summary for ElevenLabs & any other provider where `_2.._5` keys are added!
  const multiProviderSpecs = [
    { id: "elevenlabs", title: "ElevenLabs Voice TTS", baseKey: "ELEVENLABS_API_KEY", metric: "characters", unitLabel: "Chars" },
    { id: "hf_zerogpu_flux", title: "HuggingFace Token", baseKey: "HF_TOKEN", metric: "generated_images", unitLabel: "Images", altPrefixes: ["hf_flux", "hf_zerogpu_flux"] },
    { id: "groq", title: "Groq AI Writer", baseKey: "GROQ_API_KEY", metric: "output_tokens", unitLabel: "Out Tokens" },
    { id: "gemini", title: "Google Gemini AI", baseKey: "GEMINI_API_KEY", metric: "output_tokens", unitLabel: "Out Tokens" },
    { id: "openrouter", title: "OpenRouter AI", baseKey: "OPENROUTER_API_KEY", metric: "output_tokens", unitLabel: "Out Tokens" },
    { id: "tavily", title: "Tavily Search", baseKey: "TAVILY_API_KEY", metric: "searches", unitLabel: "Searches" },
    { id: "fal_flux", title: "Fal.ai Flux / Video", baseKey: "FAL_KEY", metric: "generated_images", unitLabel: "Images", altPrefixes: ["fal_flux", "fal_video"] },
    { id: "openai", title: "OpenAI", baseKey: "OPENAI_API_KEY", metric: "output_tokens", unitLabel: "Out Tokens" },
    { id: "anthropic", title: "Claude / Anthropic", baseKey: "ANTHROPIC_API_KEY", metric: "output_tokens", unitLabel: "Out Tokens" },
  ];

  const multiKeyPools = multiProviderSpecs
    .map((spec) => {
      const slots = [1, 2, 3, 4, 5].map((slotNum) => {
        const keyCands = slotNum === 1 ? [spec.baseKey, `${spec.baseKey}_1`, `${spec.baseKey}1`] : [`${spec.baseKey}_${slotNum}`, `${spec.baseKey}${slotNum}`];
        const found = readVaultOrEdge(keyCands);
        const inGh = keyCands.some((k) => ghSecretSet.has(k));
        const prefixes = spec.altPrefixes || [spec.id];

        let primaryTotal = 0;
        let fallbacksTotal = 0;
        let lastAt = "";
        let lastOkDetail = "";
        let lastFbDetail = "";

        for (const row of usage) {
          const rp = String(row.provider || "").toLowerCase();
          const rd = String(row.details || "");
          const matchesNumbered = prefixes.some((px) => rp === `${px}_${slotNum}`);
          const matchesSingleSlot1 = slotNum === 1 && prefixes.includes(rp) && !/#[2-5]\b/.test(rd);
          const matchesDetailTag = prefixes.includes(rp) && new RegExp(`#${slotNum}\b`).test(rd);
          if (!matchesNumbered && !matchesSingleSlot1 && !matchesDetailTag) continue;

          const amt = Number(row.amount || 0);
          if (row.metric === "fallbacks" || row.metric === "failover") {
            fallbacksTotal += amt;
            lastAt = row.created_at;
            lastFbDetail = rd;
          } else if (row.metric === spec.metric || (spec.metric === "generated_images" && row.metric === "clips")) {
            primaryTotal += amt;
            lastAt = row.created_at;
            lastOkDetail = rd;
          }
        }

        const configured = Boolean(found.val);
        const ghOnly = Boolean(!configured && inGh);
        let status: "active" | "fallback" | "standby" | "github_only" | "missing" = "missing";
        if (configured) {
          if (fallbacksTotal > 0) status = "fallback";
          else if (primaryTotal > 0) status = "active";
          else status = "standby";
        } else if (ghOnly) {
          status = "github_only";
        }

        return {
          slot: slotNum,
          key_name: found.key || (slotNum === 1 ? spec.baseKey : `${spec.baseKey}_${slotNum}`),
          key_hint: maskTail(found.val),
          configured,
          github_only: ghOnly,
          status,
          usage_total: primaryTotal,
          fallbacks: fallbacksTotal,
          last_used_at: lastAt,
          last_success_detail: lastOkDetail,
          last_fallback_detail: lastFbDetail,
        };
      });

      const activeSlots = slots.filter((s) => s.configured || s.github_only || s.usage_total > 0 || s.fallbacks > 0);
      const hasMulti = activeSlots.filter((s) => s.slot >= 2).length > 0;
      return {
        id: spec.id,
        title: spec.title,
        base_key: spec.baseKey,
        unit_label: spec.unitLabel,
        has_multi: hasMulti,
        configured_count: slots.filter((s) => s.configured).length,
        slots: activeSlots,
      };
    })
    .filter((g) => g.has_multi || (g.id === "elevenlabs" && g.slots.length > 0));

  return {
    granularity: spanHours <= 6 ? "second" : fineGrain ? "minute" : "day",
    timezone: activeTz,
    cloudflare_pool: cloudflarePool,
    multi_key_pools: multiKeyPools,
    usage_daily: usageDaily,
    events_log: usage.slice(-200).reverse(),
    failovers: enrichedFailovers,
    job_daily: jobDaily,
    failure_daily: failureDaily,
    summary: [...summaries]
      .map(([key, total]) => {
        const [provider, metric] = key.split("|");
        return { provider, metric, total };
      })
      .sort((a, b) => b.total - a.total),
    failures: [...reasons].map(([reason, total]) => ({ reason, total })).sort((a, b) => b.total - a.total),
    recent_failures: jobs.filter((j: any) => ["failed", "upload_failed", "expired"].includes(j.status)).slice(-10).reverse(),
    status_totals: [...statusTotals].map(([status, total]) => ({ status, total })),
    providers: allProviders,
    metrics: allMetrics,
  };
}

async function dispatch(inputs: any, triggerLabel = "Admin dashboard", actorUser?: any) {
  const saved = await getSettings();

  const modelUpdates: Record<string, any> = {};
  if (inputs.llm_provider && inputs.llm_model) {
    if (String(inputs.llm_provider).startsWith("custom:")) {
      modelUpdates.custom_ai_models = {
        ...(saved.custom_ai_models || {}),
        [inputs.llm_provider]: String(inputs.llm_model).trim(),
      };
    } else {
      const fieldMap: Record<string, string> = {
        gemini: "gemini_model",
        anthropic: "anthropic_model",
        groq: "groq_model",
        openrouter: "openrouter_model",
        openai: "openai_model",
      };
      const f = fieldMap[inputs.llm_provider];
      if (f && String(inputs.llm_model).trim()) modelUpdates[f] = String(inputs.llm_model).trim();
    }
  }
  if (Object.keys(modelUpdates).length > 0) {
    await db.from("app_settings").upsert({
      id: "default",
      settings: { ...saved, ...modelUpdates },
      updated_at: new Date().toISOString(),
    });
  }

  inputs = { ...saved, ...inputs };
  const isScheduledRun = /scheduled/i.test(triggerLabel);
  const singleImageMode = Boolean(inputs.single_image);
  const storyBackground = String(inputs.story_background || "").trim().slice(0, 1200);
  const rawUserGuidance = String(inputs.guidance || "").trim().slice(0, 1800);
  const rawManualTopicInput = String(inputs.manual_topic || "").trim();
  const aiFilmMode = Boolean(inputs.ai_film_mode);
  const wantAutoTrending = inputs.topic_mode === "auto" && !rawManualTopicInput && !aiFilmMode;
  const hasExplicitPrompt =
    !wantAutoTrending &&
    (rawUserGuidance.length >= 24 ||
      /\b(write|create|story|moral|poem|fable|kids|child|fairy|lantern|script|make a video)\b/i.test(rawUserGuidance));
  const overrideGeo = !wantAutoTrending && (storyBackground.length > 0 || aiFilmMode || hasExplicitPrompt || rawManualTopicInput.length > 0);

  const allowedLanguage = ["English", "Hindi"].includes(inputs.audio_language) ? inputs.audio_language : "English";
  const subtitles = normalizeSubtitles(inputs.subtitle_language, "Hindi");
  const privacy = ["private", "unlisted", "public"].includes(inputs.privacy) ? inputs.privacy : "private";
  let voiceId = String(inputs.voice_id || "").slice(0, 120);
  if (/^\d+$/.test(voiceId)) {
    const { data: profile } = await db.from("voice_profiles").select("voice_id").eq("id", Number(voiceId)).maybeSingle();
    voiceId = profile?.voice_id || "";
  }

  const cities: string[] = overrideGeo
    ? []
    : Array.isArray(inputs.cities)
    ? inputs.cities.map((c: any) => String(c).trim()).filter(Boolean)
    : String(inputs.city || "")
        .split(",")
        .map((c: string) => c.trim())
        .filter(Boolean);

  const country = String(inputs.country || "IN").slice(0, 2).toUpperCase();
  const cityString = overrideGeo ? "" : cities.join(", ").slice(0, 120);
  const locationGuidance = overrideGeo
    ? `[OVERRIDE_LOCATION] ${storyBackground ? `Background context: ${storyBackground}` : ""}`.trim()
    : cities.length > 1
    ? `Cover relevant news/topics across any of these cities: ${cities.join(", ")}.`
    : cities.length === 0
    ? `Cover nationwide stories across ${country}.`
    : "";

  const guidance = [
    isScheduledRun ? "[SCHEDULED_RUN]" : "",
    wantAutoTrending ? "[AUTO_TRENDING_TOPIC]" : "",
    singleImageMode ? "[SINGLE_IMAGE]" : "",
    aiFilmMode ? "[AI_FILM_MODE]" : "",
    overrideGeo ? "" : String(inputs.editorial_rule || "").trim(),
    locationGuidance,
    wantAutoTrending && storyBackground ? storyBackground : "",
    rawManualTopicInput.length > 160 ? rawManualTopicInput : "",
    rawUserGuidance,
  ]
    .filter(Boolean)
    .join(" ")
    .slice(0, 2000);

  const rawProvider = String(inputs.llm_provider || "groq").trim();
  const llmProvider =
    rawProvider.startsWith("custom:") || ["gemini", "anthropic", "groq", "openrouter", "openai"].includes(rawProvider)
      ? rawProvider
      : "groq";
  const chosenDuration = normalizeDuration(inputs.duration, normalizeDuration(saved.duration, 45));
  const manualTopicClean = rawManualTopicInput.slice(0, 160);
  const isManualTopic = !wantAutoTrending && ((inputs.topic_mode === "manual" && Boolean(manualTopicClean)) || overrideGeo);
  const effectiveManualTopic = isManualTopic
    ? manualTopicClean || storyBackground.slice(0, 120) || rawUserGuidance.slice(0, 120) || (aiFilmMode ? "Cinematic 9:16 Short Film" : "")
    : "";
  const topicSummary = effectiveManualTopic ? effectiveManualTopic.slice(0, 90) : "Automatic topic";

  const rawSavings = aiFilmMode ? 0 : Number(inputs.ai_savings_percent ?? saved.ai_savings_percent ?? 0);
  const aiSavings = Number.isFinite(rawSavings) ? Math.max(0, Math.min(90, Math.round(rawSavings))) : 0;
  const cinematicModel = String(inputs.cinematic_model || saved.cinematic_model || "free-flux-cinema");

  if (aiFilmMode && String(cinematicModel).startsWith("custom_vid:")) {
    await triggerCustomVideoGeneratorIfConfigured(
      saved,
      cinematicModel,
      guidance || effectiveManualTopic || topicSummary,
      chosenDuration
    );
  }

  await db.from("state").upsert([
    {
      key: "generation_active_meta",
      value: JSON.stringify({
        topic: topicSummary,
        title: topicSummary,
        username: actorUser?.username ? String(actorUser.username) : null,
        user_role: actorUser?.role ? String(actorUser.role) : null,
        user_id: actorUser?.id ? String(actorUser.id) : null,
        started_at: new Date().toISOString(),
      }),
    },
  ]);
  await githubDispatch(env("GITHUB_WORKFLOW", "generate-video.yml"), {
    audio_language: allowedLanguage,
    subtitle_language: subtitles,
    privacy,
    manual_topic: effectiveManualTopic,
    guidance,
    allow_another_today: String(Boolean(inputs.allow_another_today ?? true)),
    voice_id: voiceId,
    voice_speed: String(inputs.voice_speed ?? saved.voice_speed ?? "1.05"),
    voice_pitch: String(inputs.voice_pitch ?? saved.voice_pitch ?? "1"),
    visual_mode: inputs.visual_mode === "cards_only" ? "cards_only" : "multi_source",
    duration: String(chosenDuration),
    country,
    city: cityString,
    llm_provider: llmProvider,
    llm_model: String(inputs.llm_model || "").trim(),
    tts_provider: ["local", "auto", "elevenlabs"].includes(inputs.tts_provider) ? inputs.tts_provider : "local",
    ai_savings_percent: String(aiSavings),
    ai_film_mode: String(aiFilmMode),
    cinematic_model: cinematicModel,
    publish_to_youtube: String(inputs.publish_to_youtube !== false),
    publish_to_instagram: String(Boolean(inputs.publish_to_instagram)),
    instagram_share_to_feed: String(inputs.instagram_share_to_feed !== false),
    instagram_caption: String(inputs.instagram_caption || "").trim().slice(0, 500),
  });

  const now = new Date().toISOString();
  const isScheduled = /scheduled/i.test(triggerLabel);
  const sourceType = isScheduled ? "scheduled" : isManualTopic ? "manual" : "adhoc";

  const prevRecordsRow = await db.from("state").select("value").eq("key", "dispatch_records").maybeSingle();
  let records: any[] = [];
  try {
    records = JSON.parse(prevRecordsRow.data?.value || "[]");
  } catch {}
  const activeRunMeta = {
    topic: topicSummary,
    title: topicSummary,
    source_type: sourceType,
    ai_film_mode: aiFilmMode,
    cinematic_model: aiFilmMode ? cinematicModel : "",
    narration_language: allowedLanguage,
    subtitle_language: subtitles,
    privacy_status: privacy,
    llm_provider: llmProvider,
    llm_model: String(inputs.llm_model || "").trim(),
    voice_label: voiceId || "Automatic matching voice",
    duration: chosenDuration,
    upload_target: [inputs.publish_to_youtube !== false ? "YouTube" : "", inputs.publish_to_instagram ? "Instagram" : ""].filter(Boolean).join(" + ") || "YouTube",
    user_id: actorUser?.id ? String(actorUser.id) : null,
    username: actorUser?.username ? String(actorUser.username) : null,
    user_role: actorUser?.role ? String(actorUser.role) : null,
    started_at: now,
  };
  records = [{ at: now, source_type: sourceType, topic: effectiveManualTopic, user_id: actorUser?.id || null, username: actorUser?.username || null }, ...records].slice(0, 250);

  await db.from("state").upsert([
    { key: "dispatch_records", value: JSON.stringify(records) },
    { key: "generation_active_meta", value: JSON.stringify(activeRunMeta) },
    { key: "current_job_id", value: "" },
    { key: "generation_status", value: "queued" },
    {
      key: "generation_stage",
      value: `${sourceType.toUpperCase()}${aiFilmMode ? " · AI FILM" : ""}: ${topicSummary} (${chosenDuration}s) — GitHub runner starting`,
    },
    { key: "generation_progress", value: "4" },
    { key: "generation_error", value: "" },
    { key: "generation_started_at", value: now },
    { key: "generation_updated_at", value: now },
    { key: "generation_trigger", value: sourceType },
  ]);
  return {
    ok: true,
    source_type: sourceType,
    message: `${sourceType.toUpperCase()}${aiFilmMode ? " AI Film" : ""} (${chosenDuration}s) queued in GitHub Actions.`,
  };
}

async function approveAndUploadJob(jobId: string, actorUser?: any) {
  if (actorUser?.username) {
    await recordJobOwner(jobId, actorUser).catch(() => {});
    await db.from("state").upsert({
      key: "upload_active_meta",
      value: JSON.stringify({
        job_id: jobId,
        username: String(actorUser.username),
        user_role: String(actorUser.role || "operator"),
        user_id: actorUser.id ? String(actorUser.id) : null,
        started_at: new Date().toISOString(),
      }),
    });
  }
  const { data: job } = await db
    .from("jobs")
    .select("id,title,status,publish_to_youtube,publish_to_instagram")
    .eq("id", jobId)
    .maybeSingle();
  if (!job) throw new Error("Video record not found.");
  if (!["awaiting_approval", "approved", "upload_failed"].includes(job.status)) {
    throw new Error(`Cannot approve/upload a job in status "${job.status}".`);
  }
  const now = new Date().toISOString();
  await db
    .from("jobs")
    .update({ status: "approved", error: null })
    .eq("id", job.id);
  const wantYt = job.publish_to_youtube !== false;
  const wantIg = Boolean(job.publish_to_instagram);
  const dispatchPlatform = wantYt && wantIg ? "all" : wantIg ? "instagram" : "youtube";
  try {
    await githubDispatch(env("GITHUB_UPLOAD_WORKFLOW", "upload-approved.yml"), {
      job_id: job.id,
      platform: dispatchPlatform,
    });
  } catch (err) {
    const msg = safeError(err);
    await db.from("jobs").update({ status: "upload_failed", error: msg }).eq("id", job.id);
    throw err;
  }
  await setUploadStatusWithoutHidingActiveGen("approved", `Approved in Studio; upload dispatched for "${job.title}"`, job.id);
  const targets = [
    job.publish_to_youtube !== false ? "YouTube" : "",
    job.publish_to_instagram ? "Instagram Reels" : "",
  ]
    .filter(Boolean)
    .join(" + ");
  return { ok: true, message: `Approved! Started upload to ${targets || "selected platforms"} for "${job.title}".` };
}

function recoverVoiceFromLabel(voiceLabel: string, fallbackVoiceId = "", fallbackProvider = "auto") {
  const lbl = String(voiceLabel || "").trim();
  if (/^ElevenLabs\s*·/i.test(lbl)) {
    const rawId = lbl.replace(/^ElevenLabs\s*·\s*/i, "").replace(/\s*\(EL\s*#\d+\)\s*$/i, "").trim();
    return { voice_id: rawId || fallbackVoiceId, tts_provider: "elevenlabs" };
  }
  if (/Multi-Cast/i.test(lbl)) {
    return { voice_id: "multi-auto", tts_provider: "local" };
  }
  const edgeReverse: Record<string, string> = {
    "en-in-neerjaneural": "en-in",
    "en-in-prabhatneural": "en-in-m",
    "en-us-christopherneural": "en-cinema-m",
    "en-us-arianeural": "en-cinema-f",
    "en-gb-ryanneural": "en-gb",
    "en-us-andrewneural": "en-us",
    "hi-in-swaraneural": "hi",
    "hi-in-madhurneural": "hi-in",
    "hi-in-aartineural": "hi-aarti",
    "hi-in-arjunneural": "hi-arjun",
    "hi-in-rehaanneural": "hi-rehaan",
  };
  for (const [neuralName, shortKey] of Object.entries(edgeReverse)) {
    if (lbl.toLowerCase().includes(neuralName)) {
      return { voice_id: shortKey, tts_provider: "local" };
    }
  }
  if (/^(?:AI Film Voice|Cinema Voice)\s*·/i.test(lbl) && !/Neural|Google-IN/i.test(lbl)) {
    const rawFilmId = lbl.replace(/^(?:AI Film Voice|Cinema Voice)\s*·\s*/i, "").replace(/\s*\(EL\s*#\d+\)\s*$/i, "").trim();
    if (/^[A-Za-z0-9]{15,32}$/.test(rawFilmId)) {
      return { voice_id: rawFilmId, tts_provider: "elevenlabs" };
    }
  }
  return { voice_id: fallbackVoiceId, tts_provider: fallbackProvider };
}

function isTopicAlreadyCoveredInJobs(candidateTopic: string, recentJobs: any[]): boolean {
  const norm = (s: string) =>
    String(s || "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim();
  const cNorm = norm(candidateTopic);
  if (!cNorm) return false;
  const cWords = [...new Set(cNorm.split(/\s+/).filter((w) => w.length > 2))];
  for (const j of recentJobs || []) {
    if (["failed", "rejected"].includes(String(j?.status || ""))) continue;
    const tNorm = norm(j?.topic || "");
    const titleNorm = norm(j?.title || "");
    if (cNorm === tNorm || cNorm === titleNorm) return true;
    const tWords = new Set(tNorm.split(/\s+/).filter((w) => w.length > 2));
    if (cWords.length >= 2 && tWords.size >= 2) {
      const hit = cWords.filter((w) => tWords.has(w)).length;
      if (hit / Math.min(cWords.length, tWords.size) >= 0.72) return true;
    }
  }
  return false;
}

function stripInternalScheduleDirectives(raw: unknown): string {
  let txt = String(raw || "");
  txt = txt
    .replace(/\[(?:STRICT|AUTO)\s+DURATION[\s\S]*?\]/gi, " ")
    .replace(/\[(?:DAILY_RUN_NONCE|DAILY_FRESH_EPISODE|REGENERATE_NONCE|AVOID_TOPIC|AVOID_PREVIOUS_STORY|PREVIOUS_DRAFT_CONTEXT):[^\]]*\]/gi, " ")
    .replace(/\[(?:SCHEDULED_RUN|AUTO_TRENDING_TOPIC|OVERRIDE_LOCATION|SINGLE_IMAGE|AI_FILM_MODE)\]/gi, " ")
    .replace(/^Cover today's most important verified live news stories with real facts and figures\.?\s*$/gim, " ")
    .replace(/^Present today's most important verified breaking news with concrete facts, names, numbers, and citizen impact\.?\s*$/gim, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return txt;
}

async function buildFreshScheduledDispatchInputs(s: any) {
  const sched = s.schedule || {};
  const aiFilm = Boolean(sched?.ai_film_mode);
  const rawManual = String(sched?.manual_topic || "").trim();
  const rawBg = String(sched?.story_background || "").trim();
  const cleanUserScript = stripInternalScheduleDirectives(sched?.guidance);
  const combinedText = `${rawManual} ${rawBg}`.trim();

  const isCreativeOrStory =
    aiFilm ||
    /(\b(?:rhyme|nursery|lullaby|bedtime|moral|story|stories|fairy\s*tale|fable|parable|folktale|cartoon|pixar|3d\s+animation|animated|storybook|poem|shayari|prayer|dua|surah|motivational|inspirational|poor\s+girl|poor\s+boy|90s|1990s|product\s+film)\b|(?:कहानी|किस्सा|दास्तान|कथा|प्रेरणादायक|मोटिवेशनल|संघर्ष|हौसला|गरीब\s+लड़की|गरीब\s+लड़का|नब्बे\s+के\s+दशक|90\s+के\s+दशक|लालटेन|कविता|लोरी|दुआ))/i.test(
      combinedText
    );
  const isDailyDigest =
    /\b(today'?s\s+most\s+important|today'?s\s+top|today'?s\s+news|daily\s+news|breaking\s+news|most\s+important\s+trending|high-retention\s+creator\s+explainer)\b/i.test(
      combinedText
    );

  const { data: recentJobs = [] } = await db
    .from("jobs")
    .select("id,topic,title,status,created_at")
    .order("created_at", { ascending: false })
    .limit(40);

  const manualCovered = rawManual ? isTopicAlreadyCoveredInJobs(rawManual, recentJobs) : false;
  const runNonce = `${new Date().toISOString().slice(0, 10)}-${Date.now()}`;
  const nowIso = new Date().toISOString();

  let useManualTopic = sched?.topic_mode === "manual" && rawManual.length > 0 && !isDailyDigest && !manualCovered;
  let dispatchTopic = useManualTopic ? rawManual : "";
  let activeScript = cleanUserScript;

  // When Scheduled script is blank (vanished after previous run), automatically generate today's fresh AI script & topic!
  if (!activeScript) {
    try {
      const recentTitles = (recentJobs || [])
        .slice(0, 8)
        .map((j: any) => String(j?.title || "").trim())
        .filter(Boolean)
        .join(" | ");
      const autoIdea = await generateIdea({
        target: "generate",
        ai_film_mode: aiFilm,
        regenerate_mode: isCreativeOrStory ? "new_story" : "new_trending",
        avoid_previous_story: recentTitles,
        story_background: isDailyDigest ? "" : rawBg,
        manual_topic: dispatchTopic,
        current_guidance: isDailyDigest && rawBg ? rawBg : "",
        cities: rawBg ? [] : (Array.isArray(s.cities) ? s.cities : []),
        country: s.country || "IN",
        duration: sched.duration || s.duration || 45,
        audio_language: sched.audio_language || s.audio_language || "English",
        llm_provider: sched.llm_provider || s.llm_provider || "groq",
        llm_model: sched.llm_model || "",
      });
      if (autoIdea?.guidance) {
        activeScript = stripInternalScheduleDirectives(autoIdea.guidance);
      }
      if (!dispatchTopic && autoIdea?.topic && !isDailyDigest) {
        dispatchTopic = String(autoIdea.topic).trim().slice(0, 160);
        useManualTopic = Boolean(dispatchTopic);
      }
    } catch {}
  }

  const epSuffix = isCreativeOrStory ? ` [DAILY_FRESH_EPISODE:${runNonce}]` : "";
  const nextGuidance = `${activeScript} [DAILY_RUN_NONCE:${runNonce}]${epSuffix}`.trim();

  // CRITICAL: Vanish the consumed one-time Scheduled script (`guidance: ""`) right after dispatch
  // so the Schedule page never stays stuck with old script content and tomorrow generates a brand-new AI script!
  const updatedSched = {
    ...sched,
    topic_mode: sched?.topic_mode === "manual" && !manualCovered && !isDailyDigest ? "manual" : "auto",
    manual_topic: sched?.topic_mode === "manual" && !manualCovered && !isDailyDigest ? rawManual : "",
    story_background: rawBg,
    guidance: "",
    last_auto_topic: dispatchTopic || rawManual || "Automatic daily story",
    last_auto_script: activeScript.slice(0, 1800),
    last_auto_at: nowIso,
    updated_at: nowIso,
  };
  try {
    await db
      .from("app_settings")
      .upsert({ id: "default", settings: { ...s, schedule: updatedSched }, updated_at: nowIso });
  } catch {}

  return {
    ai_film_mode: aiFilm,
    single_image: Boolean(sched?.single_image),
    cinematic_model: sched.cinematic_model || s.cinematic_model || "free-flux-cinema",
    story_background: rawBg,
    guidance: nextGuidance,
    topic_mode: useManualTopic ? "manual" : "auto",
    manual_topic: useManualTopic ? dispatchTopic : "",
    audio_language: sched.audio_language || s.audio_language || "English",
    subtitle_language: sched.subtitle_language || s.subtitle_language || "Hindi",
    voice_id: sched.voice_id ?? s.voice_id ?? "",
    voice_speed: sched.voice_speed ?? s.voice_speed ?? 1.05,
    voice_pitch: sched.voice_pitch ?? s.voice_pitch ?? 1,
    duration: sched.duration || s.duration || 45,
    privacy: sched.privacy || s.privacy || "private",
    llm_provider: sched.llm_provider || s.llm_provider || "groq",
    llm_model: sched.llm_model || "",
    visual_mode: sched.visual_mode || s.visual_mode || "multi_source",
    ai_savings_percent: aiFilm ? 0 : sched.ai_savings_percent ?? s.ai_savings_percent ?? 0,
    allow_another_today: true,
    publish_to_youtube: sched.publish_to_youtube !== undefined ? Boolean(sched.publish_to_youtube) : s.publish_to_youtube !== false,
    publish_to_instagram: sched.publish_to_instagram !== undefined ? Boolean(sched.publish_to_instagram) : Boolean(s.publish_to_instagram),
    instagram_share_to_feed: sched.instagram_share_to_feed !== undefined ? Boolean(sched.instagram_share_to_feed) : s.instagram_share_to_feed !== false,
    instagram_caption: sched.instagram_caption || "",
  };
}

async function regenerateJob(body: any, session: any) {
  const jobId = String(body.job_id || "").trim();
  if (!jobId) throw new Error("Missing job_id.");

  const { data: job } = await db.from("jobs").select("*").eq("id", jobId).maybeSingle();
  if (!job) throw new Error("Video record not found.");
  if (["uploading", "uploaded"].includes(String(job.status || ""))) {
    throw new Error("Published or currently uploading videos cannot be replaced via pending regeneration.");
  }

  if (session && session.user?.role !== "superadmin") {
    const ownerMap = await getJobOwnershipMap();
    if (!isJobOwnedByUser(jobId, session.user, ownerMap)) {
      throw new Error("Permission denied: You can only regenerate videos created under your own account.");
    }
  }

  const saved = await getSettings();
  const regenMode: "same_topic" | "new_story" | "new_trending" =
    body.regen_mode === "new_story"
      ? "new_story"
      : body.regen_mode === "new_trending" || Boolean(body.pick_new_trending)
      ? "new_trending"
      : "same_topic";

  const isFilm =
    body.ai_film_mode !== undefined
      ? Boolean(body.ai_film_mode)
      : job.visual_mode === "100% AI Film" || Boolean(job.cinematic_model);

  const targetAudioLang = body.audio_language || job.narration_language || saved.audio_language || "English";
  const langChanged = Boolean(job.narration_language && targetAudioLang !== job.narration_language);
  const recoveredVoice = langChanged
    ? { voice_id: "", tts_provider: String(saved.tts_provider || "auto") }
    : recoverVoiceFromLabel(
        String(job.voice_label || ""),
        String(saved.voice_id || ""),
        String(saved.tts_provider || "auto")
      );

  const rawStoredTopic = job.topic && job.topic !== "Automatic topic" ? String(job.topic) : "";
  const oldTitleClean = String(job.title || "").replace(/[\[\]]/g, " ").trim();
  const oldScriptClean = String(job.script || "").replace(/[\[\]]/g, " ").replace(/\s+/g, " ").trim();
  const oldSubjectToAvoid = String(rawStoredTopic || oldTitleClean).slice(0, 140);
  const oldStorySummary = `${oldTitleClean}${oldScriptClean ? ` — ${oldScriptClean.slice(0, 180)}` : ""}`.slice(0, 260);

  const userTopicInput = String(body.topic || "").trim().slice(0, 160);
  const topicSeed =
    regenMode === "new_trending"
      ? userTopicInput
      : (userTopicInput || rawStoredTopic || oldTitleClean).slice(0, 160);

  if (regenMode !== "new_trending" && !topicSeed) {
    throw new Error("Enter a topic/theme or switch to 'New Trending'.");
  }

  const aiBlueprint = String(body.guidance || "").trim().slice(0, 1500);
  const extraDirection = String(body.extra_guidance || "").trim().slice(0, 600);
  const runNonce = `${Date.now()}`;
  const nonceTag = `[REGENERATE_NONCE:${runNonce}]`;

  let finalTopicMode: "auto" | "manual" = "manual";
  let finalManualTopic = topicSeed;
  let finalStoryBg = topicSeed;
  let finalGuidance = nonceTag;

  if (regenMode === "new_trending") {
    finalTopicMode = userTopicInput ? "manual" : "auto";
    finalManualTopic = userTopicInput;
    finalStoryBg = extraDirection;
    const avoidTag = oldSubjectToAvoid ? ` [AVOID_TOPIC:${oldSubjectToAvoid}]` : "";
    finalGuidance = `${nonceTag}${avoidTag} ${aiBlueprint || (extraDirection ? `Direction: ${extraDirection}` : "")}`.trim();
  } else if (regenMode === "new_story") {
    finalTopicMode = "manual";
    finalManualTopic = topicSeed;
    finalStoryBg = extraDirection ? `${topicSeed} — ${extraDirection}` : topicSeed;
    const epTag = ` [DAILY_FRESH_EPISODE:${runNonce}]`;
    const avoidPrevTag = oldStorySummary ? ` [AVOID_PREVIOUS_STORY:${oldStorySummary}]` : "";
    finalGuidance = `${nonceTag}${epTag}${avoidPrevTag} ${aiBlueprint || (extraDirection ? `New story direction: ${extraDirection}` : "")}`.trim();
  } else {
    finalTopicMode = "manual";
    finalManualTopic = topicSeed;
    finalStoryBg = extraDirection ? `${topicSeed} — ${extraDirection}` : topicSeed;
    const prevCtxTag = !aiBlueprint && oldScriptClean ? ` [PREVIOUS_DRAFT_CONTEXT:${oldScriptClean.slice(0, 260)}]` : "";
    finalGuidance = `${nonceTag}${prevCtxTag} ${aiBlueprint || (extraDirection ? `Improvement direction: ${extraDirection}` : "")}`.trim();
  }

  const scriptWords = oldScriptClean.split(/\s+/).filter(Boolean).length;
  const inferredDuration =
    scriptWords >= 40 ? Math.max(25, Math.min(300, Math.round((scriptWords / 135) * 60))) : Number(saved.duration || 45);

  const dispatchRes = await dispatch(
    {
      ai_film_mode: isFilm,
      single_image: Boolean(body.single_image),
      cinematic_model: body.cinematic_model || job.cinematic_model || saved.cinematic_model || "free-flux-cinema",
      topic_mode: finalTopicMode,
      manual_topic: finalManualTopic,
      story_background: finalStoryBg,
      guidance: finalGuidance,
      audio_language: targetAudioLang,
      subtitle_language: body.subtitle_language || job.subtitle_language || saved.subtitle_language || "Hindi",
      privacy: job.privacy_status || saved.privacy || "private",
      voice_id: body.voice_id !== undefined ? body.voice_id : recoveredVoice.voice_id,
      tts_provider: body.voice_id ? "auto" : recoveredVoice.tts_provider,
      visual_mode: job.visual_mode === "Designed cards" ? "cards_only" : "multi_source",
      duration: body.duration || inferredDuration,
      llm_provider: body.llm_provider || job.llm_provider || saved.llm_provider || "groq",
      llm_model: body.llm_model !== undefined ? body.llm_model : job.llm_model || "",
      allow_another_today: true,
      publish_to_youtube: job.publish_to_youtube !== false,
      publish_to_instagram: Boolean(job.publish_to_instagram),
      instagram_share_to_feed: job.instagram_share_to_feed !== false,
      instagram_caption: job.instagram_caption || "",
    },
    "Regenerated draft",
    session.user
  );

  const replaceOld = body.replace_old_draft !== false;
  if (replaceOld && !job.youtube_url && !job.instagram_media_id) {
    await deleteCloudinaryJobAssets(job).catch(() => false);
    await db.from("jobs").delete().eq("id", jobId);
  }

  return {
    ...dispatchRes,
    ok: true,
    regenerated_topic: finalManualTopic || "Fresh trending story",
    message:
      regenMode === "new_trending"
        ? `Started generating a brand-new trending video${replaceOld ? " (old video & thumbnail cleaned from Cloudinary)" : ""}.`
        : regenMode === "new_story"
        ? `Inventing a 100% brand-new AI story on "${topicSeed}"${replaceOld ? " (old video & thumbnail cleaned from Cloudinary)" : ""}.`
        : `Polishing & regenerating "${topicSeed}" with fresh 9:16 visuals${replaceOld ? " (old video & thumbnail cleaned from Cloudinary)" : ""}.`,
  };
}

async function testInstagramToken() {
  const { accountId, accessToken, graphBase } = await getInstagramCreds();
  const isIgLogin = accessToken.startsWith("IG");
  let owner = "Unknown";
  let granted: string[] = [];
  let linkedIds: string[] = [];
  let profileUser = "";
  const issues: string[] = [];

  try {
    const me = await igFetch(`${graphBase}/me?fields=id,name&access_token=${encodeURIComponent(accessToken)}`);
    owner = `${me.name || "Unknown"} (${me.id || "?"})`;
  } catch (e) {
    issues.push(`Token /me check failed: ${safeError(e)}`);
  }

  if (!isIgLogin) {
    try {
      const perms = await igFetch(`${graphBase}/me/permissions?access_token=${encodeURIComponent(accessToken)}`);
      granted = (perms?.data || [])
        .filter((p: any) => p.status === "granted")
        .map((p: any) => String(p.permission || ""));
      if (!granted.includes("instagram_content_publish")) {
        issues.push("Missing permission: instagram_content_publish (required to publish Reels).");
      }
      if (!granted.includes("instagram_basic")) {
        issues.push("Missing permission: instagram_basic.");
      }
    } catch (e) {
      issues.push(`Permissions check failed (token may be a Page Token instead of a User Token): ${safeError(e)}`);
    }

    try {
      const accs = await igFetch(
        `${graphBase}/me/accounts?fields=id,name,instagram_business_account{id,username}&access_token=${encodeURIComponent(
          accessToken
        )}`
      );
      for (const pg of accs?.data || []) {
        const ig = pg?.instagram_business_account;
        if (ig?.id) linkedIds.push(`${ig.id} (@${ig.username || "?"})`);
      }
      if (!linkedIds.some((x) => x.startsWith(accountId))) {
        issues.push(
          `Account ID ${accountId} is NOT authorized under this token's /me/accounts (found: ${
            linkedIds.join(", ") || "none"
          }). Regenerate token in Graph API Explorer and check BOTH your Page AND @arshadmediastudio.`
        );
      }
    } catch (e) {
      issues.push(`/me/accounts lookup failed: ${safeError(e)}`);
    }
  }

  try {
    const prof = await igFetch(
      `${graphBase}/${accountId}?fields=id,username,followers_count&access_token=${encodeURIComponent(accessToken)}`
    );
    profileUser = prof.username ? `@${prof.username}` : String(prof.id || "");
  } catch (e) {
    issues.push(`Cannot read IG account ${accountId}: ${safeError(e)}`);
  }

  return {
    ok: issues.length === 0,
    owner,
    profile: profileUser,
    granted_permissions: granted,
    linked_accounts: linkedIds,
    issues,
    message:
      issues.length === 0
        ? `Instagram token OK for ${profileUser || accountId} (owner: ${owner}, publish permission granted).`
        : issues.join(" | "),
  };
}

async function retryUpload(jobId: string, actorUser?: any) {
  if (actorUser?.username) {
    await recordJobOwner(jobId, actorUser).catch(() => {});
    await db.from("state").upsert({
      key: "upload_active_meta",
      value: JSON.stringify({
        job_id: jobId,
        username: String(actorUser.username),
        user_role: String(actorUser.role || "operator"),
        user_id: actorUser.id ? String(actorUser.id) : null,
        started_at: new Date().toISOString(),
      }),
    });
  }
  const { data: job } = await db.from("jobs").select("id,title,status").eq("id", jobId).maybeSingle();
  if (!job) throw new Error("Video record was not found.");
  if (!["approved", "upload_failed"].includes(job.status)) {
    throw new Error("Only approved or failed-upload videos can be sent directly to YouTube.");
  }
  await githubDispatch(env("GITHUB_UPLOAD_WORKFLOW", "upload-approved.yml"), { job_id: job.id });
  const now = new Date().toISOString();
  await db.from("jobs").update({ status: "approved", error: null }).eq("id", job.id);
  await setUploadStatusWithoutHidingActiveGen("approved", `YouTube upload dispatched for "${job.title}"`, job.id);
  return { ok: true, message: `YouTube upload workflow started for "${job.title}".` };
}

async function configureTelegramWebhook(overrideToken = "") {
  const stored = await getStoredApiKeys();
  const botToken = (overrideToken || stored.TELEGRAM_BOT_TOKEN || env("TELEGRAM_BOT_TOKEN")).trim();
  if (!botToken) throw new Error("Save TELEGRAM_BOT_TOKEN first before registering the webhook.");

  const source =
    (stored.TELEGRAM_WEBHOOK_SECRET || env("TELEGRAM_WEBHOOK_SECRET")).trim() ||
    (stored.SESSION_SIGNING_SECRET || env("SESSION_SIGNING_SECRET")).trim();
  if (!source) throw new Error("Configure TELEGRAM_WEBHOOK_SECRET or SESSION_SIGNING_SECRET in Secrets.");
  const secret = await digest(source);
  const customUrl = (stored.TELEGRAM_WEBHOOK_URL || env("TELEGRAM_WEBHOOK_URL")).trim();
  const url = customUrl || `${env("SUPABASE_URL")}/functions/v1/admin-api?webhook=telegram`;

  const setRes = await fetch(`https://api.telegram.org/bot${botToken}/setWebhook`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      url,
      secret_token: secret,
      allowed_updates: ["callback_query", "message"],
      drop_pending_updates: false,
    }),
  });
  const setJson = await setRes.json().catch(() => ({}));
  if (!setRes.ok || !setJson?.ok) {
    throw new Error(setJson?.description || `Telegram setWebhook failed (${setRes.status}).`);
  }
  const meRes = await fetch(`https://api.telegram.org/bot${botToken}/getMe`).then((r) => r.json()).catch(() => ({}));
  const botUser = meRes?.result?.username ? `@${meRes.result.username}` : "Telegram bot";
  return {
    ok: true,
    url,
    bot_username: meRes?.result?.username || "",
    message: `Webhook active on ${botUser} → ${url}`,
  };
}

async function detectTelegramChatId(draftToken = "") {
  const stored = await getStoredApiKeys();
  const botToken = (draftToken || stored.TELEGRAM_BOT_TOKEN || env("TELEGRAM_BOT_TOKEN")).trim();
  if (!botToken) throw new Error("Paste or save TELEGRAM_BOT_TOKEN first, send /start to your bot, then click Detect.");

  // 1) Check if our webhook already captured a recent /start message from this bot
  const meRes = await fetch(`https://api.telegram.org/bot${botToken}/getMe`).then((r) => r.json()).catch(() => ({}));
  if (!meRes?.ok) throw new Error(meRes?.description || "Invalid TELEGRAM_BOT_TOKEN.");
  const botId = String(meRes?.result?.id || "");
  const botUsername = String(meRes?.result?.username || "");

  const { data: cachedStart } = await db.from("state").select("value").eq("key", "last_telegram_start_chat").maybeSingle();
  if (cachedStart?.value) {
    try {
      const parsed = JSON.parse(cachedStart.value);
      if (parsed?.chat_id && (!parsed.bot_id || parsed.bot_id === botId)) {
        return {
          ok: true,
          chat_id: String(parsed.chat_id),
          bot_username: botUsername,
          sender: parsed.sender || "",
          message: `Detected Chat ID ${parsed.chat_id} (${parsed.sender || "recent /start"}) on @${botUsername}!`,
        };
      }
    } catch {}
  }

  // 2) If webhook is not blocking getUpdates, inspect recent updates directly
  const infoRes = await fetch(`https://api.telegram.org/bot${botToken}/getWebhookInfo`).then((r) => r.json()).catch(() => ({}));
  const activeWhUrl = String(infoRes?.result?.url || "");
  if (!activeWhUrl) {
    const updRes = await fetch(`https://api.telegram.org/bot${botToken}/getUpdates?limit=15`).then((r) => r.json()).catch(() => ({}));
    const list = Array.isArray(updRes?.result) ? [...updRes.result].reverse() : [];
    for (const u of list) {
      const chat = u?.message?.chat || u?.my_chat_member?.chat || u?.callback_query?.message?.chat;
      if (chat?.id) {
        const label = [chat.first_name, chat.username ? `@${chat.username}` : ""].filter(Boolean).join(" ");
        return {
          ok: true,
          chat_id: String(chat.id),
          bot_username: botUsername,
          sender: label,
          message: `Detected Chat ID ${chat.id} (${label || chat.type}) on @${botUsername}!`,
        };
      }
    }
  }

  throw new Error(
    `No recent /start message found yet on @${botUsername || "your bot"}. Open @${botUsername || "your bot"} in Telegram, send /start, and click Auto-Detect again (the bot will also reply with your Chat ID).`
  );
}

async function handleTelegramWebhook(req: Request): Promise<Response> {
  const stored = await getStoredApiKeys();
  const getCfg = (k: string, def = "") => String(stored[k] || env(k) || def).trim();
  const source = getCfg("TELEGRAM_WEBHOOK_SECRET") || getCfg("SESSION_SIGNING_SECRET");
  if (source) {
    const expectedSecret = await digest(source);
    const headerSecret = req.headers.get("x-telegram-bot-api-secret-token") || "";
    if (!headerSecret || !secureEqual(headerSecret, expectedSecret)) {
      return new Response("Unauthorized webhook secret", { status: 401 });
    }
  }

  const update = await req.json().catch(() => ({}));
  const botToken = getCfg("TELEGRAM_BOT_TOKEN");
  if (!botToken) return json({ ok: true });

  const tgCall = async (method: string, payload: Record<string, unknown>) => {
    await fetch(`https://api.telegram.org/bot${botToken}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }).catch(() => {});
  };

  // Handle /start or /id messages to make new Telegram Bot setup effortless
  const msg = update?.message;
  if (msg?.chat?.id && typeof msg?.text === "string") {
    const txt = msg.text.trim();
    if (/^\/(start|id|chatid)\b/i.test(txt)) {
      const meRes = await fetch(`https://api.telegram.org/bot${botToken}/getMe`).then((r) => r.json()).catch(() => ({}));
      const senderLabel = [msg.from?.first_name, msg.from?.username ? `@${msg.from.username}` : ""].filter(Boolean).join(" ");
      await db.from("state").upsert({
        key: "last_telegram_start_chat",
        value: JSON.stringify({
          chat_id: String(msg.chat.id),
          bot_id: String(meRes?.result?.id || ""),
          sender: senderLabel,
          at: new Date().toISOString(),
        }),
      });
      await tgCall("sendMessage", {
        chat_id: msg.chat.id,
        text: `✅ Arshad Media Studio (@arshadMediaStudio) bot connected!\n\n🆔 Your Telegram Chat ID: ${msg.chat.id}\n\nPaste this Chat ID into Studio → Secrets → WhatsApp & Telegram Setup (or click Auto-Detect Chat ID).`,
      });
    }
    return json({ ok: true });
  }

  // Handle Approve / Reject inline buttons using live Studio Vault credentials
  const cb = update?.callback_query;
  if (cb?.id && typeof cb?.data === "string") {
    const adminChat = getCfg("TELEGRAM_CHAT_ID");
    const actorId = String(cb.from?.id || "");
    const msgChatId = String(cb.message?.chat?.id || "");
    if (!adminChat || (actorId !== adminChat && msgChatId !== adminChat)) {
      await tgCall("answerCallbackQuery", { callback_query_id: cb.id, text: "Not authorized for Studio approvals." });
      return json({ ok: true });
    }

    const [act, jobId] = cb.data.split(":");
    if (!jobId || !["approve", "reject"].includes(act)) {
      await tgCall("answerCallbackQuery", { callback_query_id: cb.id, text: "Unknown action." });
      return json({ ok: true });
    }

    const { data: job } = await db.from("jobs").select("*").eq("id", jobId).maybeSingle();
    if (!job || job.status !== "awaiting_approval") {
      await tgCall("answerCallbackQuery", {
        callback_query_id: cb.id,
        text: job ? `Already ${job.status}.` : "Video record not found.",
      });
      return json({ ok: true });
    }

    if (act === "reject") {
      await db.from("jobs").update({ status: "rejected" }).eq("id", jobId);
      await tgCall("answerCallbackQuery", { callback_query_id: cb.id, text: "Rejected. Nothing will be published." });
      await tgCall("sendMessage", { chat_id: adminChat, text: `❌ Rejected: ${job.title}` });
      return json({ ok: true });
    }

    const wantYt = job.publish_to_youtube !== false;
    const wantIg = Boolean(job.publish_to_instagram);
    const platform = wantYt && wantIg ? "all" : wantIg ? "instagram" : "youtube";
    const targetLabel = [wantYt ? "YouTube" : "", wantIg ? "Instagram Reels" : ""].filter(Boolean).join(" + ") || "YouTube";

    await db.from("jobs").update({ status: "approved", error: null }).eq("id", jobId);
    try {
      await githubDispatch(env("GITHUB_UPLOAD_WORKFLOW", "upload-approved.yml"), { job_id: jobId, platform });
      await setUploadStatusWithoutHidingActiveGen("approved", `Approved on Telegram; publishing to ${targetLabel}`, jobId);
      await tgCall("answerCallbackQuery", { callback_query_id: cb.id, text: `Approved! Publishing to ${targetLabel}…` });
      await tgCall("sendMessage", { chat_id: adminChat, text: `🚀 Approved! Starting publish to ${targetLabel} for:\n${job.title}` });
    } catch (err) {
      const em = safeError(err);
      await db.from("jobs").update({ status: "upload_failed", error: em }).eq("id", jobId);
      await tgCall("answerCallbackQuery", { callback_query_id: cb.id, text: "Upload dispatch failed." });
      await tgCall("sendMessage", { chat_id: adminChat, text: `⚠️ Failed to start upload workflow for ${job.title}: ${em}` });
    }
  }

  return json({ ok: true });
}

async function sendWhatsappApprovalButtons(phoneRaw: string, job: any, bodyText: string) {
  const stored = await getStoredApiKeys();
  const waToken = String(stored.WHATSAPP_ACCESS_TOKEN || env("WHATSAPP_ACCESS_TOKEN") || "").trim();
  const waPhoneId = String(stored.WHATSAPP_PHONE_NUMBER_ID || env("WHATSAPP_PHONE_NUMBER_ID") || "").trim();
  let waVer = String(stored.WHATSAPP_GRAPH_VERSION || env("WHATSAPP_GRAPH_VERSION") || "v22.0").trim() || "v22.0";
  if (!waVer.startsWith("v")) waVer = "v22.0";
  const digits = String(phoneRaw || "").replace(/[^\d]/g, "").replace(/^0+/, "");
  const to = /^[6-9]\d{9}$/.test(digits) ? `91${digits}` : digits;
  if (!waToken || !waPhoneId || to.length < 8) return { ok: false };

  try {
    const res = await fetch(`https://graph.facebook.com/${waVer}/${encodeURIComponent(waPhoneId)}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${waToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to,
        type: "interactive",
        interactive: {
          type: "button",
          header: { type: "text", text: "🎬 Ready for Approval" },
          body: { text: bodyText.slice(0, 1020) },
          footer: { text: "Arshad Media Studio · Tap a button" },
          action: {
            buttons: [
              { type: "reply", reply: { id: `approve:${job.id}`, title: "✅ Approve & Upload" } },
              { type: "reply", reply: { id: `reject:${job.id}`, title: "❌ Reject" } },
            ],
          },
        },
      }),
    });
    if (res.ok) return { ok: true };
  } catch {}
  return sendWhatsappOtp(phoneRaw, bodyText, "000000").catch(() => ({ ok: false }));
}

async function resend(jobId: string) {
  const { data: job } = await db.from("jobs").select("*").eq("id", jobId).maybeSingle();
  if (!job) throw new Error("Video was not found.");

  let uid = "";
  let uname = "";
  try {
    const omap = await getJobOwnershipMap();
    if (omap[jobId]) {
      uid = omap[jobId].user_id || "";
      uname = omap[jobId].username || "";
    }
  } catch {}
  if (!uid && !uname) {
    const { data: sup } = await db.from("admin_users").select("id,username").eq("role", "superadmin").limit(1).maybeSingle();
    if (sup) {
      uid = String(sup.id || "");
      uname = String(sup.username || "");
    }
  }
  const rt = await resolveUserNotificationRouting(uid, uname);
  const sources = (() => {
    try {
      return JSON.parse(job.sources_json);
    } catch {
      return [];
    }
  })();
  const realSources = (Array.isArray(sources) ? sources : []).filter(
    (s: any) => s?.url && /^https?:\/\//i.test(String(s.url)) && !/studio\.local/i.test(String(s.url))
  );
  const sourceText = realSources
    .slice(0, 6)
    .map((s: any) => `• ${s.title || s.publisher || "Source"} — ${s.url}`)
    .join("\n");
  const cleanJobDesc = String(job.description || "")
    .split("\n")
    .filter((ln) => !/studio\.local/i.test(ln))
    .join("\n")
    .replace(/\n{2,}Sources:\s*$/i, "")
    .trim();
  const sourcesSection = sourceText && !/Sources(?: & References)?:/i.test(cleanJobDesc) ? `\n\nSOURCES\n${sourceText}` : "";
  const keyboard: any[] = [];
  if (job.video_path?.startsWith("http")) keyboard.push([{ text: "Open video preview", url: job.video_path }]);
  keyboard.push([
    { text: "Approve and upload", callback_data: `approve:${job.id}` },
    { text: "Reject", callback_data: `reject:${job.id}` },
  ]);
  const nextExpires = new Date(Date.now() + 24 * 3600_000).toISOString();

  let delivered = false;
  if ((rt.channel === "telegram" || rt.channel === "both") && rt.tgChat) {
    try {
      if (job.thumbnail_path?.startsWith("http")) {
        await telegram("sendPhoto", {
          chat_id: rt.tgChat,
          photo: job.thumbnail_path,
          caption: `Thumbnail preview: ${job.title} · ${job.id}`,
        });
      }
      await telegram("sendMessage", {
        chat_id: rt.tgChat,
        text: `${job.title}\n\nTargets: ${job.upload_target || "YouTube"} (${job.privacy_status})\n\n${cleanJobDesc}${sourcesSection}\n\nApproval expires: ${nextExpires}`.slice(0, 3900),
        reply_markup: { inline_keyboard: keyboard },
      });
      delivered = true;
    } catch {}
  }

  if ((rt.channel === "whatsapp" || rt.channel === "both") && rt.waPhone) {
    const waRes = await sendWhatsappApprovalButtons(
      rt.waPhone,
      job,
      `📌 *${String(job.title || "").slice(0, 120)}*\n🎯 Targets: ${job.upload_target || "YouTube"} (${job.privacy_status})\n🎥 Preview: ${job.video_path || "—"}\n\nTap a button below (or reply APPROVE / REJECT):`
    ).catch(() => ({ ok: false }));
    if (waRes.ok) delivered = true;
  }

  if (!delivered && rt.defaultTg) {
    await telegram("sendMessage", {
      chat_id: rt.defaultTg,
      text: `${job.title}\n\nPrivacy after approval: ${job.privacy_status}\n\n${cleanJobDesc}${sourcesSection}\n\nApproval expires: ${nextExpires}`.slice(0, 3900),
      reply_markup: { inline_keyboard: keyboard },
    });
  }

  await db.from("jobs").update({ status: "awaiting_approval", expires_at: nextExpires, error: null }).eq("id", jobId);
  return { ok: true, message: `Approval prompt sent via ${rt.channel.toUpperCase()}.` };
}

const DEFAULT_ROLE_PERMISSIONS: Record<string, string[]> = {
  operator: ["Overview", "Generate", "Manual upload", "History", "Analytics", "Voice profiles"],
  viewer: ["Overview", "History", "Analytics"],
};

async function getCustomUserRoles(): Promise<Record<string, string>> {
  const { data } = await db.from("state").select("value").eq("key", "admin_user_custom_roles").maybeSingle();
  try {
    const parsed = JSON.parse(data?.value || "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

async function getUserFeatureOverrides(): Promise<Record<string, string[]>> {
  const { data } = await db.from("state").select("value").eq("key", "admin_user_feature_overrides").maybeSingle();
  try {
    const parsed = JSON.parse(data?.value || "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

async function getRolePermissionsMap(settingsOpt?: any): Promise<Record<string, string[]>> {
  const s = settingsOpt || (await getSettings());
  const saved = s?.role_permissions && typeof s.role_permissions === "object" ? s.role_permissions : {};
  return { ...DEFAULT_ROLE_PERMISSIONS, ...saved };
}

async function resolveEffectiveFeaturesForUser(
  userId: string,
  effectiveRole: string,
  settingsOpt?: any,
  overridesOpt?: Record<string, string[]>
): Promise<{ customFeatures: string[] | null; effectiveFeatures: string[] }> {
  const r = String(effectiveRole || "viewer").toLowerCase();
  if (r === "superadmin") {
    const all = [
      "Overview", "Generate", "Schedule", "Manual upload", "History",
      "Analytics", "Voice profiles", "Customization", "Secrets",
      "Traces & APM", "Users & roles", "Security audit",
    ];
    return { customFeatures: null, effectiveFeatures: all };
  }
  const [roleMap, overrides] = await Promise.all([
    getRolePermissionsMap(settingsOpt),
    overridesOpt ? Promise.resolve(overridesOpt) : getUserFeatureOverrides(),
  ]);
  const custom = Array.isArray(overrides[String(userId)]) && overrides[String(userId)].length > 0
    ? overrides[String(userId)].map(String)
    : null;
  if (custom) {
    return { customFeatures: custom, effectiveFeatures: custom };
  }
  const fromRole = Array.isArray(roleMap[r]) && roleMap[r].length > 0
    ? roleMap[r].map(String)
    : DEFAULT_ROLE_PERMISSIONS[r] || ["Overview"];
  return { customFeatures: null, effectiveFeatures: fromRole };
}

async function hasRoleFeature(session: any, pageName: string, settingsOpt?: any): Promise<boolean> {
  const role = String(session?.user?.role || "viewer").toLowerCase();
  if (role === "superadmin") return true;
  if (Array.isArray(session?.user?.effective_features) && session.user.effective_features.length > 0) {
    return session.user.effective_features.includes(pageName);
  }
  const uid = String(session?.user?.id || "");
  const resolved = await resolveEffectiveFeaturesForUser(uid, role, settingsOpt);
  return resolved.effectiveFeatures.includes(pageName);
}

const canWrite = (role: string) => role !== "viewer";
const requireSuperadmin = (session: any) => {
  if (session.user.role !== "superadmin") throw new Error("Superadmin access is required.");
};

async function getScheduleHistory(): Promise<any[]> {
  const { data } = await db.from("state").select("value").eq("key", "schedule_history").maybeSingle();
  try {
    return JSON.parse(data?.value || "[]");
  } catch {
    return [];
  }
}

async function deleteScheduleHistory(body: any, session: any) {
  requireSuperadmin(session);
  const [current, settings, { data: liveJobs = [] }] = await Promise.all([
    getScheduleHistory(),
    getSettings().catch(() => ({} as any)),
    db.from("jobs").select("id,status,created_at").order("created_at", { ascending: false }).limit(25),
  ]);
  const schedEnabled = Boolean(settings?.schedule?.enabled);
  const activeRunStates = new Set(["dispatched", "queued", "running", "approved", "uploading"]);

  const isEntryActive = (item: any, idx: number) => {
    if (!item) return false;
    if (item.kind === "run") {
      const rt = new Date(item.created_at || 0).getTime();
      const linked = (liveJobs || []).find((j: any) => {
        const jt = new Date(j.created_at || 0).getTime();
        return jt >= rt - 60_000 && jt <= rt + 25 * 60_000;
      });
      const st = String(linked ? linked.status : item.status || "").toLowerCase();
      // Treat unlinked "dispatched" older than 60m as stale/finished so old ghosts don't get stuck forever
      if (!linked && st === "dispatched" && Date.now() - rt > 60 * 60_000) return false;
      return activeRunStates.has(st);
    }
    const cfgStatus = item.status || (idx === 0 && item.enabled ? "active" : item.enabled ? "superseded" : "disabled");
    return schedEnabled && cfgStatus === "active";
  };

  if (body.clear_all) {
    const activeProtected = current.filter((item: any, idx: number) => isEntryActive(item, idx));
    await db.from("state").upsert({ key: "schedule_history", value: JSON.stringify(activeProtected) });
    const removedCount = current.length - activeProtected.length;
    return {
      ok: true,
      protected_active: activeProtected.length,
      message:
        activeProtected.length > 0
          ? `Cleared ${removedCount} past schedule log(s). Kept ${activeProtected.length} active schedule/run entry protected (pause or cancel it first to remove).`
          : "Cleared all schedule history records.",
    };
  }

  const targetId = String(body.id || "");
  const targetIdx = current.findIndex((item: any) => String(item.id) === targetId);
  if (targetIdx !== -1 && isEntryActive(current[targetIdx], targetIdx)) {
    const targetItem = current[targetIdx];
    const kindNote =
      targetItem.kind === "run"
        ? "This scheduled video run is currently active. Cancel the active run first before deleting its log."
        : "This is your currently active daily schedule. Pause/cancel the schedule first before deleting its log.";
    return json({ ok: false, active_conflict: true, kind: targetItem.kind || "config", error: kindNote }, 409);
  }

  const filtered = current.filter((item: any) => String(item.id) !== targetId);
  await db.from("state").upsert({ key: "schedule_history", value: JSON.stringify(filtered) });
  return { ok: true, message: "Schedule history record deleted." };
}

async function saveSchedule(body: any, session: any) {
  const enabled = Boolean(body.enabled);
  const aiFilmMode = Boolean(body.ai_film_mode);
  const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(String(body.time || "")) ? String(body.time) : "09:00";
  const localDays = (Array.isArray(body.days) ? body.days : [0, 1, 2, 3, 4, 5, 6])
    .map(Number)
    .filter((v: number) => v >= 0 && v <= 6);
  if (enabled && !localDays.length) throw new Error("Choose at least one day.");

  const effectiveDays = [...new Set(localDays.length ? localDays : [0, 1, 2, 3, 4, 5, 6])].sort();
  const cron = "0 0 31 2 *";
  const existingSettings = await getSettings();

  const rawProv = String(body.llm_provider || existingSettings.llm_provider || "groq").trim();
  const nextProvider =
    rawProv.startsWith("custom:") || ["gemini", "anthropic", "groq", "openrouter", "openai"].includes(rawProv)
      ? rawProv
      : "groq";

  const rawSavings = aiFilmMode ? 0 : Number(body.ai_savings_percent ?? existingSettings.ai_savings_percent ?? 0);
  const nextSavings = Number.isFinite(rawSavings) ? Math.max(0, Math.min(90, Math.round(rawSavings))) : 0;
  const nextVisualMode = ["multi_source", "cards_only"].includes(body.visual_mode)
    ? body.visual_mode
    : existingSettings.visual_mode || "multi_source";
  const nextTopicMode = body.topic_mode === "manual" ? "manual" : "auto";
  const nextManualTopic = nextTopicMode === "manual" ? String(body.manual_topic || "").trim().slice(0, 160) : "";
  const nextAudioLanguage = ["English", "Hindi"].includes(body.audio_language) ? body.audio_language : existingSettings.audio_language || "English";
  const nextSubtitleLanguage = normalizeSubtitles(body.subtitle_language ?? existingSettings.subtitle_language, "Hindi");
  const nextVoiceId = String(body.voice_id ?? existingSettings.voice_id ?? "");
  const nextDuration = normalizeDuration(body.duration ?? existingSettings.duration, 45);
  const nextPrivacy = ["private", "unlisted", "public"].includes(body.privacy) ? body.privacy : existingSettings.privacy || "private";

  const modelFieldMap: Record<string, string> = {
    gemini: "gemini_model",
    anthropic: "anthropic_model",
    groq: "groq_model",
    openrouter: "openrouter_model",
    openai: "openai_model",
  };
  const activeModelField = modelFieldMap[nextProvider] || "groq_model";
  const nextModel = String(
    body.llm_model ||
      (nextProvider.startsWith("custom:") ? existingSettings.custom_ai_models?.[nextProvider] : existingSettings[activeModelField]) ||
      ""
  ).trim();

  const scheduleObj = {
    enabled,
    ai_film_mode: aiFilmMode,
    single_image: Boolean(body.single_image),
    time,
    days: effectiveDays,
    timezone: "Asia/Kolkata",
    cron,
    github_synced: true,
    topic_mode: nextTopicMode,
    manual_topic: nextManualTopic,
    audio_language: nextAudioLanguage,
    subtitle_language: nextSubtitleLanguage,
    voice_id: nextVoiceId,
    voice_speed: Number.isFinite(Number(body.voice_speed)) ? Math.max(0.75, Math.min(1.35, Number(body.voice_speed))) : Number(existingSettings.voice_speed ?? 1.05),
    voice_pitch: Number.isFinite(Number(body.voice_pitch)) ? Math.max(-6, Math.min(6, Math.round(Number(body.voice_pitch)))) : Number(existingSettings.voice_pitch ?? 1),
    duration: nextDuration,
    privacy: nextPrivacy,
    llm_provider: nextProvider,
    llm_model: nextModel,
    ai_savings_percent: nextSavings,
    visual_mode: nextVisualMode,
    updated_at: new Date().toISOString(),
    cinematic_model: String(body.cinematic_model || existingSettings.cinematic_model || "free-flux-cinema"),
    story_background: String(body.story_background || "").trim().slice(0, 1200),
    guidance: stripInternalScheduleDirectives(body.guidance).slice(0, 1800),
    last_auto_topic: existingSettings?.schedule?.last_auto_topic || "",
    last_auto_script: existingSettings?.schedule?.last_auto_script || "",
    last_auto_at: existingSettings?.schedule?.last_auto_at || "",
    publish_to_youtube: body.publish_to_youtube !== undefined ? Boolean(body.publish_to_youtube) : existingSettings.publish_to_youtube !== false,
    publish_to_instagram: body.publish_to_instagram !== undefined ? Boolean(body.publish_to_instagram) : Boolean(existingSettings.publish_to_instagram),
    instagram_share_to_feed: body.instagram_share_to_feed !== undefined ? Boolean(body.instagram_share_to_feed) : existingSettings.instagram_share_to_feed !== false,
    instagram_caption: String(body.instagram_caption || "").trim().slice(0, 500),
  };

  const settings = {
    ...existingSettings,
    audio_language: nextAudioLanguage,
    subtitle_language: nextSubtitleLanguage,
    voice_id: nextVoiceId,
    voice_speed: Number.isFinite(Number(body.voice_speed)) ? Math.max(0.75, Math.min(1.35, Number(body.voice_speed))) : Number(existingSettings.voice_speed ?? 1.05),
    voice_pitch: Number.isFinite(Number(body.voice_pitch)) ? Math.max(-6, Math.min(6, Math.round(Number(body.voice_pitch)))) : Number(existingSettings.voice_pitch ?? 1),
    duration: nextDuration,
    privacy: nextPrivacy,
    llm_provider: nextProvider,
    ...(nextProvider.startsWith("custom:") && nextModel
      ? { custom_ai_models: { ...(existingSettings.custom_ai_models || {}), [nextProvider]: nextModel } }
      : nextModel
      ? { [activeModelField]: nextModel }
      : {}),
    ai_savings_percent: nextSavings,
    visual_mode: nextVisualMode,
    schedule: scheduleObj,
    schedule_enabled: enabled,
    schedule_days: effectiveDays,
  };

  await db.from("app_settings").upsert({ id: "default", settings, updated_at: new Date().toISOString() });

  const rawPrevHistory = await getScheduleHistory();
  const prevHistory = rawPrevHistory.map((item: any) =>
    item.kind === "run" ? item : { ...item, status: item.status === "disabled" ? "disabled" : "superseded" }
  );

  const entry = {
    id: crypto.randomUUID(),
    kind: "config",
    status: enabled ? "active" : "disabled",
    created_at: new Date().toISOString(),
    username: session.user?.username || "superadmin",
    enabled,
    ai_film_mode: aiFilmMode,
    single_image: Boolean(body.single_image),
    time,
    days: effectiveDays,
    audio_language: nextAudioLanguage,
    subtitle_language: nextSubtitleLanguage,
    duration: nextDuration,
    privacy: nextPrivacy,
    cron,
    github_synced: true,
    note: enabled
      ? `Active (${time} IST · ${aiFilmMode ? "100% AI Film" : `${nextAudioLanguage} audio / ${nextSubtitleLanguage} subs`} · ${nextDuration}s)`
      : "Schedule paused",
  };
  await db.from("state").upsert({ key: "schedule_history", value: JSON.stringify([entry, ...prevHistory].slice(0, 80)) });

  return {
    ok: true,
    schedule: scheduleObj,
    github_synced: true,
    message: enabled ? `Schedule active for ${time} IST!` : "Schedule paused.",
  };
}

async function handleCronTick() {
  const ret = await getAuditRetention().catch(() => ({ retention_days: 3, auto_purge: true, last_purged_at: "" }));
  if (ret.auto_purge) {
    const lastP = ret.last_purged_at ? new Date(ret.last_purged_at).getTime() : 0;
    if (!lastP || Date.now() - lastP > 12 * 3600_000) {
      await purgeSecurityAuditLogs(ret.retention_days, false).catch(() => {});
    }
  }
  await purgeStaleCloudinaryAssets(false).catch(() => {});
  const s = await getSettings();
  const sched = s.schedule;
  if (!sched?.enabled) return { ok: true, triggered: false, reason: "Schedule disabled" };

  const now = new Date();
  const istFormatter = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    weekday: "short",
    hour12: false,
  });
  const parts = Object.fromEntries(istFormatter.formatToParts(now).map((p) => [p.type, p.value]));
  const currentHHMM = `${parts.hour}:${parts.minute}`;
  const istDateKey = `${parts.year}-${parts.month}-${parts.day}`;
  const weekdayIndex = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(parts.weekday);
  const allowedDays = Array.isArray(sched.days) && sched.days.length ? sched.days.map(Number) : [0, 1, 2, 3, 4, 5, 6];

  if (!allowedDays.includes(weekdayIndex)) {
    return { ok: true, triggered: false, reason: `Today (${parts.weekday}) not in scheduled days` };
  }
  if (currentHHMM !== String(sched.time || "09:00")) {
    return { ok: true, triggered: false, now_ist: currentHHMM, target_ist: sched.time };
  }

  const slotLockKey = `${istDateKey}@${currentHHMM}`;
  const { data: lockRow } = await db.from("state").select("value").eq("key", "last_cron_slot_fired").maybeSingle();
  if (lockRow?.value === slotLockKey) {
    return { ok: true, triggered: false, reason: "Already triggered for this minute slot" };
  }

  await db.from("state").upsert([
    { key: "last_cron_slot_fired", value: slotLockKey },
    { key: "last_scheduled_run_at", value: now.toISOString() },
    { key: "last_scheduled_status", value: "dispatched" },
  ]);

  const aiFilm = Boolean(sched?.ai_film_mode);
  const freshSchedInputs = await buildFreshScheduledDispatchInputs(s);
  const res = await dispatch(freshSchedInputs, "Scheduled daily run");

  const prevHistory = await getScheduleHistory();
  const runEntry = {
    id: crypto.randomUUID(),
    kind: "run",
    status: "dispatched",
    created_at: now.toISOString(),
    username: "scheduler",
    enabled: true,
    time: String(sched.time || "09:00"),
    days: allowedDays,
    cron: sched.cron || "",
    github_synced: true,
    note: aiFilm
      ? `Triggered scheduled 100% AI Cinematic Film (${sched.duration || 45}s)`
      : `Triggered scheduled video (${sched.audio_language || s.audio_language || "English"} audio · ${sched.subtitle_language || s.subtitle_language || "Hindi"} subtitles)`,
  };
  await db.from("state").upsert({ key: "schedule_history", value: JSON.stringify([runEntry, ...prevHistory].slice(0, 80)) });

  return { ok: true, triggered: true, slot: slotLockKey, result: res };
}

async function cancelActiveQueue(session: any, req: Request, device: any = {}) {
  const base = `https://api.github.com/repos/${env("GITHUB_OWNER")}/${env("GITHUB_REPOSITORY")}`;
  let cancelledRuns = 0;

  if (env("GITHUB_TOKEN") && env("GITHUB_OWNER") && env("GITHUB_REPOSITORY")) {
    for (const statusFilter of ["queued", "in_progress"]) {
      try {
        const res = await fetch(`${base}/actions/runs?status=${statusFilter}&per_page=10`, { headers: ghHeaders() });
        if (res.ok) {
          const data = await res.json();
          for (const run of data?.workflow_runs || []) {
            if (/deploy|pages/i.test(String(run.name || ""))) continue;
            const cancelRes = await fetch(`${base}/actions/runs/${run.id}/cancel`, {
              method: "POST",
              headers: ghHeaders(),
            });
            if (cancelRes.ok || cancelRes.status === 202) cancelledRuns++;
          }
        }
      } catch {}
    }
  }

  const now = new Date().toISOString();
  await db.from("state").upsert([
    { key: "generation_status", value: "idle" },
    { key: "generation_stage", value: "Ready for a new video" },
    { key: "generation_progress", value: "0" },
    { key: "generation_error", value: "" },
    { key: "generation_updated_at", value: now },
    { key: "generation_active_meta", value: "" },
    { key: "current_job_id", value: "" },
  ]);

  await db
    .from("jobs")
    .update({ status: "rejected", error: `Cancelled from queue by @${session.user.username}` })
    .in("status", ["queued", "running", "uploading"]);

  await audit(req, session.user, "queue_cancelled", true, device, `Cancelled ${cancelledRuns} GitHub run(s)`);
  return {
    ok: true,
    cancelled_runs: cancelledRuns,
    message:
      cancelledRuns > 0
        ? `Stopped ${cancelledRuns} active GitHub runner(s) and cleared the queue.`
        : "Status cleared and reset to idle.",
  };
}

async function fetchGithubPublicKey(): Promise<{ key: string; key_id: string } | null> {
  const owner = env("GITHUB_OWNER");
  const repo = env("GITHUB_REPOSITORY");
  const token = env("GITHUB_TOKEN");
  if (!owner || !repo || !token) return null;
  const base = `https://api.github.com/repos/${owner}/${repo}/actions/secrets`;
  const keyRes = await fetch(`${base}/public-key`, { headers: ghHeaders() });
  if (!keyRes.ok) return null;
  const parsed = await keyRes.json().catch(() => null);
  return parsed?.key && parsed?.key_id ? { key: String(parsed.key), key_id: String(parsed.key_id) } : null;
}

async function syncGithubSecret(
  secretName: string,
  secretValue: string,
  cachedPubKey?: { key: string; key_id: string } | null
) {
  const owner = env("GITHUB_OWNER");
  const repo = env("GITHUB_REPOSITORY");
  const token = env("GITHUB_TOKEN");
  if (!owner || !repo || !token) return { ok: false, reason: "GitHub token/repo not configured" };

  const base = `https://api.github.com/repos/${owner}/${repo}/actions/secrets`;
  const pub = cachedPubKey || (await fetchGithubPublicKey());
  if (!pub) return { ok: false, reason: "Public key fetch failed" };
  const { key, key_id } = pub;

  await sodium.ready;
  const binKey = sodium.from_base64(key, sodium.base64_variants.ORIGINAL);
  const binSec = sodium.from_string(secretValue);
  const encrypted = sodium.crypto_box_seal(binSec, binKey);
  const encryptedValue = sodium.to_base64(encrypted, sodium.base64_variants.ORIGINAL);

  const putRes = await fetch(`${base}/${encodeURIComponent(secretName)}`, {
    method: "PUT",
    headers: { ...ghHeaders(), "Content-Type": "application/json" },
    body: JSON.stringify({ encrypted_value: encryptedValue, key_id }),
  });
  if (!putRes.ok && putRes.status !== 201 && putRes.status !== 204) {
    return { ok: false, reason: `GitHub secret write failed (${putRes.status})` };
  }
  return { ok: true };
}

function getSupabaseMgmtConfig(stored: Record<string, string>) {
  const pat = (stored.SUPABASE_ACCESS_TOKEN || env("SUPABASE_ACCESS_TOKEN")).trim();
  const urlMatch = env("SUPABASE_URL").match(/^https:\/\/([a-z0-9-]+)\.supabase\.co/i);
  const projectRef = (stored.SUPABASE_PROJECT_REF || env("SUPABASE_PROJECT_REF") || (urlMatch ? urlMatch[1] : "")).trim();
  return { pat, projectRef, ready: Boolean(pat && projectRef) };
}

async function listSupabaseEdgeSecretNames(stored: Record<string, string>): Promise<{ names: Set<string>; apiConnected: boolean }> {
  const { pat, projectRef, ready } = getSupabaseMgmtConfig(stored);
  if (!ready) return { names: new Set(), apiConnected: false };
  try {
    const res = await fetch(`https://api.supabase.com/v1/projects/${projectRef}/secrets`, {
      headers: { Authorization: `Bearer ${pat}` },
    });
    if (!res.ok) return { names: new Set(), apiConnected: false };
    const arr = await res.json();
    return {
      names: new Set((Array.isArray(arr) ? arr : []).map((x: any) => String(x.name || ""))),
      apiConnected: true,
    };
  } catch {
    return { names: new Set(), apiConnected: false };
  }
}

async function syncSupabaseEdgeSecret(secretName: string, secretValue: string, stored: Record<string, string>) {
  const { pat, projectRef, ready } = getSupabaseMgmtConfig(stored);
  if (!ready) return { ok: false, skipped: true, reason: "Add SUPABASE_ACCESS_TOKEN (sbp_...) to write Edge Function Secrets" };
  if (secretName.startsWith("SUPABASE_")) return { ok: true, skipped: true, reason: "" };

  const res = await fetch(`https://api.supabase.com/v1/projects/${projectRef}/secrets`, {
    method: "POST",
    headers: { Authorization: `Bearer ${pat}`, "Content-Type": "application/json" },
    body: JSON.stringify([{ name: secretName, value: secretValue }]),
  });
  return { ok: res.ok, skipped: false, reason: res.ok ? "" : `Supabase Edge API ${res.status}` };
}

async function syncSupabaseEdgeSecretsBatch(entries: Array<[string, string]>, stored: Record<string, string>) {
  const { pat, projectRef, ready } = getSupabaseMgmtConfig(stored);
  if (!ready) return { ok: false, synced: [] as string[], reason: "SUPABASE_ACCESS_TOKEN not configured" };
  const batch = entries
    .filter(([k, v]) => Boolean(v) && typeof v === "string" && !k.startsWith("SUPABASE_"))
    .map(([name, value]) => ({ name, value }));
  if (!batch.length) return { ok: true, synced: [] as string[], reason: "" };

  const res = await fetch(`https://api.supabase.com/v1/projects/${projectRef}/secrets`, {
    method: "POST",
    headers: { Authorization: `Bearer ${pat}`, "Content-Type": "application/json" },
    body: JSON.stringify(batch),
  });
  if (!res.ok) return { ok: false, synced: [] as string[], reason: `Supabase Edge API ${res.status}` };
  return { ok: true, synced: batch.map((x) => x.name), reason: "" };
}

function getUserSecretPrefix(user: any): string {
  if (!user || String(user.role || "").toLowerCase() === "superadmin") return "";
  const clean = String(user.username || "user").trim().toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  return `${clean || "USER"}_`;
}

async function deleteEverywhereSecret(secretName: string, session: any, req: Request) {
  const isSuper = session?.user?.role === "superadmin";
  if (!isSuper && !(await hasRoleFeature(session, "Secrets")) && !(await hasRoleFeature(session, "Traces & APM"))) {
    throw new Error("Secrets permission is required.");
  }
  const userPrefix = getUserSecretPrefix(session?.user);
  let key = String(secretName || "").trim().toUpperCase();
  if (!key) throw new Error("Secret key name is required.");
  if (!isSuper) {
    if (!key.startsWith(userPrefix)) key = `${userPrefix}${key}`;
  }

  const current = await getStoredApiKeys();
  delete current[key];

  const syncedRow = await db.from("state").select("value").eq("key", "github_synced_key_names").maybeSingle();
  let syncedSet = new Set<string>();
  try {
    syncedSet = new Set(JSON.parse(syncedRow.data?.value || "[]"));
  } catch {}
  syncedSet.delete(key);

  await db.from("state").upsert([
    { key: "admin_provider_keys", value: JSON.stringify(current) },
    { key: "github_synced_key_names", value: JSON.stringify([...syncedSet]) },
  ]);

  const owner = env("GITHUB_OWNER");
  const repo = env("GITHUB_REPOSITORY");
  if (owner && repo && env("GITHUB_TOKEN")) {
    await fetch(`https://api.github.com/repos/${owner}/${repo}/actions/secrets/${encodeURIComponent(key)}`, {
      method: "DELETE",
      headers: ghHeaders(),
    }).catch(() => {});
  }

  const { pat, projectRef, ready } = getSupabaseMgmtConfig(current);
  if (ready && !key.startsWith("SUPABASE_")) {
    await fetch(`https://api.supabase.com/v1/projects/${projectRef}/secrets`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${pat}`, "Content-Type": "application/json" },
      body: JSON.stringify([key]),
    }).catch(() => {});
  }

  await audit(req, session.user, "secret_deleted", true, {}, key);
  return { ok: true, message: `Deleted ${key} from Studio Vault, GitHub Actions, and Supabase Edge Secrets.` };
}

async function saveProviderKeys(body: any, session: any, req: Request) {
  const isSuper = session?.user?.role === "superadmin";
  if (!isSuper && !(await hasRoleFeature(session, "Secrets")) && !(await hasRoleFeature(session, "Traces & APM"))) {
    throw new Error("Secrets permission is required.");
  }
  const userPrefix = getUserSecretPrefix(session?.user);
  const current = await getStoredApiKeys();
  const syncedRow = await db.from("state").select("value").eq("key", "github_synced_key_names").maybeSingle();
  let syncedTracker = new Set<string>();
  try {
    syncedTracker = new Set(JSON.parse(syncedRow.data?.value || "[]"));
  } catch {}

  const updatedNames: string[] = [];
  const githubSynced: string[] = [];
  const supabaseEdgeSynced: string[] = [];
  const vaultOnlyOverflow: string[] = [];
  // Non-superadmin `<USERNAME>_*` keys ALWAYS stay in Unlimited Studio Vault (`admin_provider_keys`)
  // so 10, 50, or 500 users NEVER consume GitHub's or Supabase Edge's 100-secret external limit!
  const wantExternalSync = isSuper && !Boolean(body.vault_only) && Boolean(body.sync_github_secrets ?? body.update_github_secrets ?? true);

  let ghExistingNames = new Set<string>();
  let sbExistingNames = new Set<string>();
  if (wantExternalSync) {
    const [ghCheck, sbCheck] = await Promise.all([
      probeGithubAndYoutube().catch(() => ({ secretNames: new Set<string>() } as any)),
      listSupabaseEdgeSecretNames(current).catch(() => ({ names: new Set<string>(), apiConnected: false })),
    ]);
    ghExistingNames = ghCheck?.secretNames instanceof Set ? ghCheck.secretNames : new Set<string>();
    sbExistingNames = sbCheck?.names instanceof Set ? sbCheck.names : new Set<string>();
  }

  for (const [rk, rv] of Object.entries(body.keys || {})) {
    const k = String(rk).trim().toUpperCase();
    if (isSuper && k === "SUPABASE_ACCESS_TOKEN" && typeof rv === "string" && rv.trim()) {
      current[k] = rv.trim();
    }
  }

  for (const [rawKey, rawVal] of Object.entries(body.keys || {})) {
    let key = String(rawKey).trim().toUpperCase();
    if (!isSuper && userPrefix && !key.startsWith(userPrefix)) {
      key = `${userPrefix}${key}`;
    }
    if (!/^[A-Z][A-Z0-9_]{1,63}$/.test(key) || typeof rawVal !== "string") continue;
    const trimmed = rawVal.trim();
    if (trimmed === "__CLEAR__") {
      await deleteEverywhereSecret(key, session, req);
      updatedNames.push(`${key} (deleted)`);
    } else if (trimmed.length > 0) {
      current[key] = trimmed;
      updatedNames.push(key);

      const isUserPrefixedKey = /_(?:LOGICMONITOR_|OTEL_SERVICE_|OTEL_WORKER_|OTEL_EXPORTER_|DEPLOYMENT_ENVIRONMENT)/.test(key);
      if (wantExternalSync && !isUserPrefixedKey) {
        // Guard against GitHub (100 limit) & Supabase Edge (100 limit): update existing external keys freely,
        // and only create new external slots while below 94 external secrets; beyond 94, store seamlessly in Unlimited Studio Vault!
        const canSyncGh = ghExistingNames.has(key) || ghExistingNames.size + githubSynced.length < 94;
        const canSyncSb = sbExistingNames.has(key) || sbExistingNames.size + supabaseEdgeSynced.length < 92;

        const [ghRes, sbRes] = await Promise.all([
          canSyncGh ? syncGithubSecret(key, trimmed) : Promise.resolve({ ok: false, skipped: true }),
          canSyncSb ? syncSupabaseEdgeSecret(key, trimmed, current) : Promise.resolve({ ok: false, skipped: true }),
        ]);
        if (ghRes.ok) {
          githubSynced.push(key);
          syncedTracker.add(key);
        }
        if ((sbRes as any).ok && !(sbRes as any).skipped) {
          supabaseEdgeSynced.push(key);
        }
        if (!canSyncGh || !canSyncSb) {
          vaultOnlyOverflow.push(key);
        }
      } else {
        vaultOnlyOverflow.push(key);
      }
    }
  }

  if (!updatedNames.length) throw new Error("Enter at least one secret value to save.");

  await db.from("state").upsert([
    { key: "admin_provider_keys", value: JSON.stringify(current) },
    { key: "github_synced_key_names", value: JSON.stringify([...syncedTracker]) },
  ]);

  await audit(req, session.user, "api_keys_updated", true, body.device || {}, updatedNames.join(", "));
  return {
    ok: true,
    configured: Object.keys(current),
    total_vault_secrets: Object.keys(current).length,
    github_synced: githubSynced,
    supabase_edge_synced: supabaseEdgeSynced,
    vault_only: vaultOnlyOverflow,
    message: `Saved ${updatedNames.join(", ")} in Unlimited Studio Vault (${Object.keys(current).length} total keys · no limit)${
      supabaseEdgeSynced.length ? " + Supabase Edge" : ""
    }${githubSynced.length ? " + GitHub" : ""}${
      vaultOnlyOverflow.length && isSuper
        ? " (Vault-direct mode active so GitHub/Supabase 100-secret external cap is never hit!)"
        : ""
    }.`,
  };
}

async function securityAudit(body: any = {}) {
  const retention = await getAuditRetention();
  if (retention.auto_purge) {
    const lastMs = retention.last_purged_at ? new Date(retention.last_purged_at).getTime() : 0;
    if (!lastMs || Date.now() - lastMs > 6 * 3600_000) {
      await purgeSecurityAuditLogs(retention.retention_days, false).catch(() => {});
    }
  }
  const nowMs = Date.now();
  const range = String(body.range || "all");
  let sinceMs: number | null = null;
  let untilMs = nowMs;

  if (range === "1h") sinceMs = nowMs - 3600_000;
  else if (range === "2h") sinceMs = nowMs - 2 * 3600_000;
  else if (range === "6h") sinceMs = nowMs - 6 * 3600_000;
  else if (range === "12h") sinceMs = nowMs - 12 * 3600_000;
  else if (range === "24h" || range === "1d") sinceMs = nowMs - 24 * 3600_000;
  else if (range === "2d") sinceMs = nowMs - 2 * 86400_000;
  else if (range === "7d" || range === "week") sinceMs = nowMs - 7 * 86400_000;
  else if (range === "month" || range === "30d") sinceMs = nowMs - 30 * 86400_000;
  else if (range === "custom" && body.start_at) {
    const parsedStart = new Date(String(body.start_at)).getTime();
    const parsedEnd = body.end_at ? new Date(String(body.end_at)).getTime() : nowMs;
    if (Number.isFinite(parsedStart)) sinceMs = parsedStart;
    if (Number.isFinite(parsedEnd) && (sinceMs === null || parsedEnd >= sinceMs)) untilMs = parsedEnd;
  }

  const sinceIso = sinceMs !== null ? new Date(sinceMs).toISOString() : null;
  const untilIso = new Date(untilMs).toISOString();

  let secQ = db
    .from("admin_security_events")
    .select("id,username,event_type,success,ip_address,ip_masked,device_metadata,details,created_at")
    .order("created_at", { ascending: false })
    .limit(180);
  let jobsQ = db
    .from("jobs")
    .select("id,title,topic,status,error,created_at")
    .order("created_at", { ascending: false })
    .limit(80);
  let usageQ = db
    .from("usage_events")
    .select("id,provider,metric,amount,details,created_at")
    .order("created_at", { ascending: false })
    .limit(120);

  if (sinceIso) {
    secQ = secQ.gte("created_at", sinceIso).lte("created_at", untilIso);
    jobsQ = jobsQ.gte("created_at", sinceIso).lte("created_at", untilIso);
    usageQ = usageQ.gte("created_at", sinceIso).lte("created_at", untilIso);
  }

  const [secRes, jobsRes, usageRes, schedHistory] = await Promise.all([secQ, jobsQ, usageQ, getScheduleHistory()]);
  if (secRes.error) throw secRes.error;

  const mapSecStatus = (ev: any): string => {
    if (!ev.success) return /suspend/i.test(ev.event_type || "") ? "Auto-Suspended" : "Blocked / Failed";
    const t = String(ev.event_type || "");
    if (t === "otp_requested") return "OTP Sent";
    if (t === "login_completed" || t === "otp_verified") return "Verified Login";
    if (t === "session_takeover") return "Session Takeover";
    if (t === "user_created") return "User Created";
    if (t === "secret_deleted" || t.includes("secret")) return "Vault Updated";
    return "Verified";
  };

  const securityItems = (secRes.data || []).map((ev: any) => ({
    id: `sec-${ev.id}`,
    category: "security",
    created_at: ev.created_at,
    username: ev.username || "system",
    event_type: ev.event_type || "security_event",
    success: Boolean(ev.success),
    status_label: mapSecStatus(ev),
    ip_display: ev.ip_address || ev.ip_masked || "—",
    device_summary: [ev.device_metadata?.platform, ev.device_metadata?.browser].filter(Boolean).join(" · ") || "—",
    details: ev.details || "Authenticated event",
  }));

  const jobItems = (jobsRes.data || []).map((j: any) => ({
    id: `job-${j.id}`,
    category: "studio_job",
    created_at: j.created_at,
    username: "studio",
    event_type: `job_${String(j.status || "updated")}`,
    success: !["failed", "upload_failed", "rejected", "expired"].includes(String(j.status || "")),
    status_label: String(j.status || "updated").replaceAll("_", " "),
    ip_display: "Studio Pipeline",
    device_summary: j.topic || "Video Job",
    details: `${j.title || j.id}${j.error ? ` — ${String(j.error).slice(0, 120)}` : ""}`,
  }));

  const usageItems = (usageRes.data || []).map((u: any, idx: number) => {
    const isFailover = u.provider === "llm_failover" || u.metric === "failover" || u.metric === "fallbacks";
    return {
      id: `use-${u.id ?? idx}`,
      category: isFailover ? "failover" : "studio_usage",
      created_at: u.created_at,
      username: u.provider || "provider",
      event_type: isFailover ? "provider_failover" : u.metric || "usage",
      success: true,
      status_label: isFailover ? "Failover" : "API OK",
      ip_display: isFailover ? "Auto-Switched" : `${Number(u.amount || 0).toLocaleString()}`,
      device_summary: u.provider || "API",
      details: u.details || `${u.provider} ${u.metric}`,
    };
  });

  const schedItems = (schedHistory || [])
    .filter((s: any) => {
      const ts = new Date(s.created_at || 0).getTime();
      if (sinceMs !== null && ts < sinceMs) return false;
      if (ts > untilMs) return false;
      return true;
    })
    .slice(0, 40)
    .map((s: any, idx: number) => ({
      id: `sch-${s.id || idx}`,
      category: "schedule",
      created_at: s.created_at || new Date().toISOString(),
      username: s.username || "scheduler",
      event_type: s.kind === "run" ? "scheduled_run" : "schedule_config",
      success: !["failed", "upload_failed", "rejected", "expired"].includes(String(s.status || "")),
      status_label: String(s.status || "Active").replaceAll("_", " "),
      ip_display: s.time ? `${s.time} IST` : "IST",
      device_summary: s.status || "updated",
      details: s.job_title || s.note || "Schedule activity",
    }));

  const combined = [...securityItems, ...jobItems, ...usageItems, ...schedItems]
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
    .slice(0, 250);

  return { events: combined, retention };
}

function parseCloudinaryUrlString(rawUrl: string) {
  const s = String(rawUrl || "").trim();
  if (!s) return null;
  const m = s.match(/^cloudinary:\/\/([^:]+):([^@]+)@([^/?#]+)/i);
  if (m) {
    return {
      api_key: decodeURIComponent(m[1]),
      api_secret: decodeURIComponent(m[2]),
      cloud_name: decodeURIComponent(m[3]),
    };
  }
  try {
    const parsed = new URL(s);
    if (parsed.hostname && parsed.username && parsed.password) {
      return {
        cloud_name: parsed.hostname,
        api_key: decodeURIComponent(parsed.username),
        api_secret: decodeURIComponent(parsed.password),
      };
    }
  } catch {}
  return null;
}

function cloudinaryConfig() {
  const parsed = parseCloudinaryUrlString(env("CLOUDINARY_URL"));
  if (parsed) return parsed;
  return { cloud_name: env("CLOUDINARY_CLOUD_NAME"), api_key: env("CLOUDINARY_API_KEY"), api_secret: env("CLOUDINARY_API_SECRET") };
}

async function resolveCloudinaryCreds(storedOpt?: Record<string, string>) {
  const envCfg = cloudinaryConfig();
  if (envCfg.cloud_name && envCfg.api_key && envCfg.api_secret) return envCfg;
  const stored = storedOpt || (await getStoredApiKeys());
  const vaultParsed = parseCloudinaryUrlString(stored.CLOUDINARY_URL || "");
  if (vaultParsed) return vaultParsed;
  return {
    cloud_name: envCfg.cloud_name || stored.CLOUDINARY_CLOUD_NAME || "",
    api_key: envCfg.api_key || stored.CLOUDINARY_API_KEY || "",
    api_secret: envCfg.api_secret || stored.CLOUDINARY_API_SECRET || "",
  };
}

async function manualUploadSignature() {
  const c = await resolveCloudinaryCreds();
  if (!c.cloud_name || !c.api_key || !c.api_secret) throw new Error("Cloudinary upload credentials are not configured.");
  const timestamp = Math.floor(Date.now() / 1000);
  const public_id = `manual-${crypto.randomUUID()}`;
  const folder = "arshad-media/manual";
  const signature = bytesToHex(await crypto.subtle.digest("SHA-1", new TextEncoder().encode(`folder=${folder}&public_id=${public_id}&timestamp=${timestamp}${c.api_secret}`)));
  return { cloud_name: c.cloud_name, api_key: c.api_key, timestamp, folder, public_id, signature };
}

async function manualYoutubeUploadInit(body: any, req: Request) {
  const accessToken = await getYoutubeAccessToken();
  const title = String(body.title || "").trim().slice(0, 100);
  const description = String(body.description || "").trim().slice(0, 5000);
  const privacy = ["private", "unlisted", "public"].includes(body.privacy) ? body.privacy : "private";
  const fileSize = Number(body.file_size || 0);
  if (!title) throw new Error("Video title is required.");

  const initRes = await fetch("https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json; charset=UTF-8",
      "X-Upload-Content-Type": "video/mp4",
      ...(fileSize > 0 ? { "X-Upload-Content-Length": String(fileSize) } : {}),
      Origin: req.headers.get("origin") || activeReqOrigin,
    },
    body: JSON.stringify({
      snippet: { title, description, categoryId: "25", tags: ["shorts", "arshadmediastudio"] },
      status: { privacyStatus: privacy, selfDeclaredMadeForKids: false },
    }),
  });
  if (!initRes.ok) {
    const errTxt = await initRes.text().catch(() => "");
    throw new Error(`YouTube resumable upload init failed (${initRes.status}): ${errTxt.slice(0, 160)}`);
  }
  const uploadUrl = initRes.headers.get("location") || "";
  if (!uploadUrl) throw new Error("YouTube did not return an upload URL.");
  return { ok: true, upload_url: uploadUrl };
}

async function manualYoutubeUploadComplete(body: any, actorUser?: any) {
  const videoId = String(body.video_id || "").trim();
  if (!videoId) throw new Error("Missing YouTube video_id.");
  const title = String(body.title || "Manual YouTube Upload").trim().slice(0, 120);
  const description = String(body.description || "").trim().slice(0, 4000);
  const privacy = ["private", "unlisted", "public"].includes(body.privacy) ? body.privacy : "private";
  const ytUrl = `https://www.youtube.com/watch?v=${videoId}`;
  const id = `manual-${crypto.randomUUID().slice(0, 8)}`;
  const now = new Date().toISOString();

  await db.from("jobs").insert({
    id,
    run_date: `${now.slice(0, 10)}-${id}`,
    topic: "Manual upload",
    title,
    description,
    script: "",
    upload_target: "YouTube",
    sources_json: "[]",
    video_path: ytUrl,
    thumbnail_path: "",
    youtube_url: ytUrl,
    status: "uploaded",
    created_at: now,
    expires_at: now,
    privacy_status: privacy,
    narration_language: "Existing video",
    subtitle_language: "Existing video",
    voice_label: "Existing video",
    visual_mode: "Manual upload",
    publish_to_youtube: true,
    publish_to_instagram: false,
  });

  await notifyUserOrAdmin(
    `🎬 Manual video uploaded directly to YouTube (${privacy}):\n${title}\n${ytUrl}`,
    { userId: actorUser?.id, username: actorUser?.username, jobId: id }
  );

  if (actorUser) await recordJobOwner(id, actorUser);
  return { ok: true, job_id: id, youtube_url: ytUrl };
}

async function completeManualUpload(body: any, actorUser?: any) {
  const url = String(body.video_url || "");
  const publicId = String(body.public_id || "");
  if (!/^https:\/\/res\.cloudinary\.com\//.test(url) || !publicId.startsWith("arshad-media/manual/manual-")) {
    throw new Error("The uploaded Cloudinary video could not be verified.");
  }
  const id = `manual-${crypto.randomUUID().slice(0, 8)}`;
  const now = new Date();
  const title = String(body.title || "").trim().slice(0, 120);
  const description = String(body.description || "").trim().slice(0, 4000);
  const privacy = ["private", "unlisted", "public"].includes(body.privacy) ? body.privacy : "private";
  if (!title || !description) throw new Error("Title and description are required.");

  const wantYt =
    body.publish_to_youtube === undefined
      ? true
      : body.publish_to_youtube === true || body.publish_to_youtube === "true" || body.publish_to_youtube === 1;
  const wantIg =
    body.publish_to_instagram === true || body.publish_to_instagram === "true" || body.publish_to_instagram === 1;
  if (!wantYt && !wantIg) throw new Error("Select at least YouTube or Instagram.");
  const skipApproval = Boolean(body.skip_approval);

  const targets = [wantYt ? "YouTube" : "", wantIg ? "Instagram Reels" : ""].filter(Boolean).join(" + ");
  const job: Record<string, any> = {
    id,
    run_date: `${now.toISOString().slice(0, 10)}-${id}`,
    topic: "Manual upload",
    title,
    description,
    script: "",
    upload_target: targets,
    sources_json: "[]",
    video_path: url,
    thumbnail_path: "",
    status: skipApproval ? "approved" : "awaiting_approval",
    created_at: now.toISOString(),
    expires_at: new Date(now.getTime() + 24 * 3600_000).toISOString(),
    privacy_status: privacy,
    narration_language: "Existing video",
    subtitle_language: "Existing video",
    voice_label: "Existing video",
    visual_mode: "Manual upload",
    publish_to_youtube: wantYt,
    publish_to_instagram: wantIg,
    instagram_status: wantIg ? "pending" : null,
    instagram_share_to_feed: body.instagram_share_to_feed !== false,
    instagram_caption: String(body.instagram_caption || "").trim().slice(0, 2200) || null,
    instagram_comment_enabled: true,
  };
  const { error } = await db.from("jobs").insert(job);
  if (error) throw error;
  if (actorUser) await recordJobOwner(id, actorUser);

  if (skipApproval) {
    const dispatchPlatform = wantYt && wantIg ? "all" : wantIg ? "instagram" : "youtube";
    await githubDispatch(env("GITHUB_UPLOAD_WORKFLOW", "upload-approved.yml"), {
      job_id: id,
      platform: dispatchPlatform,
    });
    await setUploadStatusWithoutHidingActiveGen("uploading", `Direct upload dispatched (${targets}) for "${title}"`, id);
    return { ok: true, job_id: id, message: `Uploaded to Cloudinary and started direct publish to ${targets}!` };
  }

  await resend(id);
  return { ok: true, job_id: id, message: `Uploaded to Cloudinary and sent to Telegram for approval (${targets}).` };
}


// ==============================================================================
// LIGHTWEIGHT SPAN COLLECTOR -> FORWARDS TO SEPARATE `otel_lm-ts` EDGE FUNCTION
// Zero LogicMonitor exporter code in `admin-api/index.ts`; all OTLP formatting,
// custom service/namespace naming, noise filtering & LM auth live in `otel_lm.ts`
// (`https://<project>.supabase.co/functions/v1/otel_lm-ts`).
// ==============================================================================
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

const OTEL_MICROSERVICE_URL = env(
  "OTEL_EDGE_FUNCTION_URL",
  `${env("SUPABASE_URL").replace(/\/+$/, "")}/functions/v1/otel_lm-ts`
);
const OTEL_READ_POLLS = new Set(["overview", "me", "voices", "settings", "history"]);
const _rawGlobalFetch = globalThis.fetch.bind(globalThis);
const edgeTraceStorage = new AsyncLocalStorage<EdgeTraceSession>();
const _localPollSampleMap: Record<string, number> = {};
let _otelUiSummary = { enabled: true, edge_enabled: true, poll_sample_seconds: 180 };

function gatewayJwtForInternalFn(): string {
  for (const k of ["SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_ANON_KEY"]) {
    const v = env(k);
    if (v.startsWith("eyJ")) return v;
  }
  return env("SUPABASE_ANON_KEY") || serviceKey();
}

async function callOtelMicroservice(
  action: string,
  payload: Record<string, unknown> = {},
  actorUsername = "superadmin",
  timeoutMs = 12000,
  actorRole = ""
): Promise<any> {
  const internalSecret = await digest(serviceKey());
  const gwJwt = gatewayJwtForInternalFn();
  const res = await _rawGlobalFetch(OTEL_MICROSERVICE_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${gwJwt}`,
      apikey: gwJwt,
      "x-internal-otel-secret": internalSecret,
    },
    body: JSON.stringify({ action, actor_username: actorUsername, actor_role: actorRole, ...payload }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const rawMsg = String(data?.error || data?.message || `otel_lm-ts HTTP ${res.status}`);
    if (res.status === 401 && /jwt|authorization/i.test(rawMsg)) {
      throw new Error(
        "In Supabase Dashboard -> Edge Functions -> otel_lm.ts -> Details, turn OFF 'Verify JWT with legacy secret', then retry."
      );
    }
    throw new Error(rawMsg);
  }
  if (data?.ui_summary) {
    _otelUiSummary = { ..._otelUiSummary, ...data.ui_summary };
  } else if (data?.config) {
    _otelUiSummary = {
      enabled: data.config.enabled !== false,
      edge_enabled: data.config.edge_enabled !== false,
      poll_sample_seconds: Number.isFinite(Number(data.config.poll_sample_seconds))
        ? Number(data.config.poll_sample_seconds)
        : 180,
    };
  }
  return data;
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

  if (path.includes("/functions/v1/otel_lm") || (host.includes("logicmonitor.com") && path.includes("/traces"))) {
    return { spanName: "lm.export", peer: "logicmonitor", skip: true };
  }
  if (host.endsWith(".supabase.co") && path.startsWith("/rest/v1/")) {
    const tbl = path.replace("/rest/v1/", "").split("/")[0] || "query";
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

globalThis.fetch = async (input: Request | URL | string, init?: RequestInit): Promise<Response> => {
  const sess = edgeTraceStorage.getStore();
  if (!sess || sess.inFlush) {
    return await _rawGlobalFetch(input as any, init);
  }
  const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  const method = (init?.method || (typeof input === "object" && "method" in input ? input.method : "GET") || "GET").toUpperCase();
  const info = classifyEdgeFetchCall(method, rawUrl);
  if (info.skip) {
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

class EdgeTraceSession {
  traceId: string;
  rootSpanId: string;
  browserTriggerSpanId: string;
  activeParentSpanId: string;
  actionName = "http.post";
  username = "";
  userRole = "";
  flushedManually = false;
  inFlush = false;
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
      status = { code: 2, message: safeError(err) };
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

  async flush(statusCode = 200): Promise<void> {
    if (!this.spans.length) return;
    this.inFlush = true;
    try {
      const batch = [...this.spans];
      this.spans = [];
      await callOtelMicroservice(
        "ingest_edge_spans",
        { action_name: this.actionName, status_code: statusCode, spans: batch },
        this.username || "system",
        6500,
        this.userRole || ""
      );
    } catch {
      // Fail-open: never break `admin-api` if `otel_lm-ts` is unreachable
    } finally {
      this.inFlush = false;
    }
  }
}

async function handleAdminApiRequest(req: Request, traceSess: EdgeTraceSession): Promise<Response> {
  const incomingOrigin = req.headers.get("origin");
  activeReqOrigin = isAllowedRequestOrigin(incomingOrigin)
    ? incomingOrigin!.trim().replace(/\/+$/, "")
    : primaryOrigin;
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: getCorsHeaders() });
  const reqUrl = new URL(req.url);

  if (reqUrl.searchParams.get("webhook") === "whatsapp") {
    return await handleWhatsappWebhook(req, reqUrl);
  }
  if (reqUrl.searchParams.get("webhook") === "telegram") {
    return await handleTelegramWebhook(req);
  }

  if (req.method !== "POST") return json({ error: "Not allowed." }, 403);

  try {
    const body = await req.json();
    if (body?.object === "whatsapp_business_account") {
      return await handleWhatsappWebhook(
        new Request(req.url, { method: "POST", body: JSON.stringify(body) }),
        reqUrl
      );
    }
    const action = String(body.action || "");
    if (action) traceSess.actionName = action;

    if (action === "cron_tick") {
      const expectedCron = env("CRON_SECRET");
      const providedCron = req.headers.get("x-cron-secret") || "";
      if (!expectedCron || !secureEqual(providedCron, expectedCron)) {
        return json({ error: "Invalid cron secret." }, 401);
      }
      return json(await handleCronTick());
    }

    if (!isAllowedRequestOrigin(req.headers.get("origin"))) return json({ error: "Origin not allowed. Add your domain to ALLOWED_ORIGIN." }, 403);

    body.__device_hash = await hmac(`${String(body.device?.id || "")}|${req.headers.get("user-agent") || ""}`, env("OTP_HASH_SECRET"));
    if (action === "request_otp") return requestOtp(req, body.device || {}, String(body.username || ""), String(body.password || ""), Boolean(body.takeover));
    if (action === "verify_otp") return verifyOtp(body, req);

    const session: any = await traceSess.span(
      "auth.verify_session",
      { "studio.action": action || "unknown" },
      async (setAttr) => {
        const s = await authenticate(req, body.device || {});
        if (s?.user?.username) setAttr("studio.user", String(s.user.username));
        if (s?.user?.role) setAttr("studio.role", String(s.user.role));
        return s;
      }
    );
    if (!session) return json({ error: "Session expired or signed in elsewhere. Login again.", force_logout: true }, 401);
    if (session.__suspended) return json({ error: session.reason || "Account suspended.", force_logout: true }, 403);
    traceSess.username = String(session.user?.username || "");
    traceSess.userRole = String(session.user?.role || "");

    if (action === "logout") {
      await db.from("admin_sessions").update({ revoked_at: new Date().toISOString() }).eq("id", session.id);
      return json({ ok: true });
    }
    if (action === "me") {
      const [tzCfg, auditRet, idleCfg, rolePerms] = await Promise.all([
        getUserTimezones(),
        getAuditRetention(),
        getUserIdleSeconds(String(session.user?.id || "")),
        getRolePermissionsMap(),
      ]);
      const liveMins = idleCfg?.minutes || session.session_timeout_minutes || 45;
      return json({
        user: session.user,
        role_permissions: rolePerms,
        timezone: session.user?.timezone || tzCfg.default_timezone || "Asia/Kolkata",
        default_timezone: tzCfg.default_timezone || "Asia/Kolkata",
        audit_retention: auditRet,
        session_timeout_minutes: liveMins,
        expires_at: session.expires_at,
      });
    }
    if (action === "generate_idea") {
      const allowedGen = (await hasRoleFeature(session, "Generate")) || (await hasRoleFeature(session, "Schedule")) || (await hasRoleFeature(session, "Customization"));
      if (!allowedGen) return json({ error: "Your role does not have AI Idea generation access." }, 403);
      const ideaRes = await traceSess.span(
        "studio.ai_idea_director",
        {
          "studio.llm_provider": String(body.llm_provider || ""),
          "studio.llm_model": String(body.llm_model || ""),
          "studio.ai_film_mode": Boolean(body.ai_film_mode),
          "studio.audio_language": String(body.audio_language || ""),
          "studio.duration": String(body.duration || ""),
        },
        async (setAttr) => {
          const out = await generateIdea(body);
          if (out?.provider) setAttr("studio.used_provider", String(out.provider));
          if (out?.model) setAttr("studio.used_model", String(out.model));
          if (out?.topic) setAttr("studio.generated_topic", String(out.topic).slice(0, 140));
          return out;
        }
      );
      return json(ideaRes);
    }
    if (action === "sync_youtube_channel") {
      requireSuperadmin(session);
      return json(await syncYoutubeChannel());
    }
    if (action === "youtube_oauth_url") {
      requireSuperadmin(session);
      return json(await buildYoutubeOauthUrl());
    }
    if (action === "youtube_oauth_exchange") {
      requireSuperadmin(session);
      return json(await exchangeYoutubeOauthCode(body, session, req));
    }
    if (action === "clear_failed_jobs") {
      requireSuperadmin(session);
      return json(await clearFailedJobs());
    }
    if (action === "cleanup_cloudinary") {
      requireSuperadmin(session);
      return json(await purgeStaleCloudinaryAssets(true));
    }
    if (action === "list_users") {
      requireSuperadmin(session);
      return json(await listUsers());
    }
    if (action === "create_user") return json(await createUser(body, session, req));
    if (action === "update_user" || action === "update_user_role") return json(await updateUser(body, session, req));
    if (action === "set_session_timeout") {
      requireSuperadmin(session);
      const minutes = Math.max(5, Math.min(720, Math.round(Number(body.minutes || 15))));
      const scope = String(body.scope || "single");
      const cfg = await getSessionTimeouts();
      if (scope === "all") {
        cfg.default_minutes = minutes;
        cfg.users = {};
      } else if (scope === "role") {
        const targetRole = String(body.role || "operator");
        const { data: roleUsers = [] } = await db.from("admin_users").select("id").eq("role", targetRole);
        for (const u of roleUsers) cfg.users[u.id] = minutes;
      } else if (body.user_id) {
        cfg.users[String(body.user_id)] = minutes;
      }
      await db.from("state").upsert({ key: "admin_session_timeouts", value: JSON.stringify(cfg) });
      return json({
        ok: true,
        default_session_timeout_minutes: cfg.default_minutes,
        message: `Session timeout set to ${minutes}m (${scope}).`,
      });
    }
    if (action === "delete_user") return json(await deleteUser(body, session, req));
    if (action === "reset_user_password") return json(await resetUserPassword(body, session, req));
    if (action === "request_password_otp") return json(await requestPasswordOtp(body, session, req));
    if (action === "change_own_password") return json(await changeOwnPassword(body, session, req));
    if (action === "save_provider_keys") {
      const r = await saveProviderKeys(body, session, req);
      callOtelMicroservice("invalidate_cache", {}, session.user?.username).catch(() => {});
      return json(r);
    }
    if (action === "delete_secret") {
      return json(await deleteEverywhereSecret(String(body.key_name || ""), session, req));
    }
    if (action === "set_user_timezone") {
      const tz = safeTimeZone(body.timezone, "Asia/Kolkata");
      const scope = String(body.scope || "self");
      const cfg = await getUserTimezones();
      if (scope === "self") {
        cfg.users[String(session.user.id)] = tz;
      } else {
        requireSuperadmin(session);
        if (scope === "all") {
          cfg.default_timezone = tz;
          cfg.users = {};
        } else if (scope === "role") {
          const targetRole = String(body.role || "operator");
          const { data: roleUsers = [] } = await db.from("admin_users").select("id").eq("role", targetRole);
          for (const u of roleUsers) cfg.users[String(u.id)] = tz;
        } else if (body.user_id) {
          cfg.users[String(body.user_id)] = tz;
        }
      }
      await db.from("state").upsert({ key: "admin_user_timezones", value: JSON.stringify(cfg) });
      await audit(req, session.user, "timezone_updated", true, body.device || {}, `Timezone -> ${tz} (${scope})`);
      return json({ ok: true, timezone: tz, default_timezone: cfg.default_timezone, message: `Timezone updated to ${tz} (${scope}).` });
    }
    if (action === "set_audit_retention") {
      requireSuperadmin(session);
      const days = Math.max(1, Math.min(365, Math.round(Number(body.retention_days || 3))));
      const autoPurge = body.auto_purge !== false;
      await db.from("state").upsert({
        key: "admin_audit_retention",
        value: JSON.stringify({ retention_days: days, auto_purge: autoPurge, last_purged_at: new Date().toISOString() }),
      });
      const purged = autoPurge ? await purgeSecurityAuditLogs(days, false) : { deleted: 0 };
      return json({
        ok: true,
        retention: { retention_days: days, auto_purge: autoPurge },
        deleted: purged.deleted,
        message: autoPurge
          ? `Auto-delete set to every ${days} day(s) (${purged.deleted} older log(s) cleaned).`
          : `Audit auto-delete paused (retention window kept at ${days} days).`,
      });
    }
    if (action === "purge_security_audit") {
      requireSuperadmin(session);
      const clearAll = Boolean(body.clear_all);
      const days = Math.max(1, Math.min(365, Math.round(Number(body.days || 3))));
      const res = await purgeSecurityAuditLogs(days, clearAll);
      await audit(
        req,
        session.user,
        "audit_purged",
        true,
        body.device || {},
        clearAll ? `Cleared all audit logs (${res.deleted})` : `Purged logs older than ${days}d (${res.deleted})`
      );
      return json({
        ok: true,
        deleted: res.deleted,
        message: clearAll
          ? `Cleared ${res.deleted} security audit log(s).`
          : `Deleted ${res.deleted} security audit log(s) older than ${days} day(s).`,
      });
    }
    if (action === "security_audit") {
      if (!(await hasRoleFeature(session, "Security audit"))) return json({ error: "Security audit access is not enabled for your role." }, 403);
      return json(await securityAudit(body));
    }
    if (action === "save_schedule") {
      if (!(await hasRoleFeature(session, "Schedule"))) return json({ error: "Schedule access is not enabled for your role." }, 403);
      return json(await saveSchedule(body, session));
    }
    if (action === "delete_schedule_history") {
      const delRes = await deleteScheduleHistory(body, session);
      return delRes instanceof Response ? delRes : json(delRes);
    }
    if (action === "run_schedule_now") {
      if (!(await hasRoleFeature(session, "Schedule"))) return json({ error: "Schedule access is not enabled for your role." }, 403);
      const s = await getSettings();
      const freshSchedInputs = await buildFreshScheduledDispatchInputs(s);
      return json(await dispatch(freshSchedInputs, "Scheduled daily run", session.user));
    }

    if (action === "cancel_queue") {
      if (!(await hasRoleFeature(session, "Generate")) && !(await hasRoleFeature(session, "Schedule"))) {
        return json({ error: "Queue control is not enabled for your role." }, 403);
      }
      return json(await cancelActiveQueue(session, req, body.device || {}));
    }
    if (action === "manual_youtube_upload_init") {
      if (!(await hasRoleFeature(session, "Manual upload"))) return json({ error: "Manual upload is not enabled for your role." }, 403);
      return json(await manualYoutubeUploadInit(body, req));
    }
    if (action === "manual_youtube_upload_complete") {
      if (!(await hasRoleFeature(session, "Manual upload"))) return json({ error: "Manual upload is not enabled for your role." }, 403);
      return json(await manualYoutubeUploadComplete(body, session.user));
    }
    if (action === "manual_upload_signature") {
      if (!(await hasRoleFeature(session, "Manual upload"))) return json({ error: "Manual upload is not enabled for your role." }, 403);
      return json(await manualUploadSignature());
    }
    if (action === "manual_upload_complete") {
      if (!(await hasRoleFeature(session, "Manual upload"))) return json({ error: "Manual upload is not enabled for your role." }, 403);
      return json(await completeManualUpload(body, session.user));
    }
    if (action === "overview") return json(await overview(session));
    if (action === "history") {
      const [jobsRes, scheduleHistory, dispatchRecRow, schedIdsRow, settingRow, usageRes] = await Promise.all([
        db.from("jobs").select("*").order("created_at", { ascending: false }).limit(200),
        getScheduleHistory(),
        db.from("state").select("value").eq("key", "dispatch_records").maybeSingle(),
        db.from("state").select("value").eq("key", "scheduled_job_ids").maybeSingle(),
        db.from("app_settings").select("settings").eq("id", "default").maybeSingle(),
        db
          .from("usage_events")
          .select("provider,metric,job_id,details,created_at")
          .in("metric", ["input_tokens", "output_tokens"])
          .order("created_at", { ascending: false })
          .limit(300),
      ]);
      const jobRows = jobsRes?.data || [];
      const llmUsageRows = usageRes?.data || [];

      let dispatchRecords: Array<{ at: string; source_type: string; topic?: string; user_id?: string; username?: string }> = [];
      try {
        dispatchRecords = JSON.parse(dispatchRecRow?.data?.value || "[]");
      } catch {}
      let scheduledJobIds = new Set<string>();
      try {
        scheduledJobIds = new Set(JSON.parse(schedIdsRow?.data?.value || "[]").map(String));
      } catch {}
      const ownerMap = await getJobOwnershipMap();
      let ownerMapChanged = false;

      const knownSchedMinutes = new Set<number>();
      const activeTime = settingRow?.data?.settings?.schedule?.time;
      for (const tStr of [activeTime, ...scheduleHistory.map((h: any) => h.time)].filter(Boolean)) {
        const m = String(tStr).match(/^(\d{2}):(\d{2})$/);
        if (m) knownSchedMinutes.add(Number(m[1]) * 60 + Number(m[2]));
      }

      const getIstMinuteOfDay = (iso: string) => {
        const parts = Object.fromEntries(
          new Intl.DateTimeFormat("en-GB", {
            timeZone: "Asia/Kolkata",
            hour: "2-digit",
            minute: "2-digit",
            hour12: false,
          })
            .formatToParts(new Date(iso))
            .map((p) => [p.type, p.value])
        );
        return Number(parts.hour || 0) * 60 + Number(parts.minute || 0);
      };

      const resolveAiMeta = (j: any) => {
        if (j.llm_provider && j.llm_model) return { llm_provider: j.llm_provider, llm_model: j.llm_model };
        const byId = llmUsageRows.find((u: any) => u.job_id && u.job_id === j.id);
        if (byId) {
          return {
            llm_provider: j.llm_provider || byId.provider || null,
            llm_model: j.llm_model || byId.details || null,
          };
        }
        const jt = new Date(j.created_at).getTime();
        if (Number.isFinite(jt)) {
          const byTime = llmUsageRows.find((u: any) => {
            const ut = new Date(u.created_at).getTime();
            return Number.isFinite(ut) && ut <= jt + 30_000 && ut >= jt - 12 * 60_000;
          });
          if (byTime) {
            return {
              llm_provider: j.llm_provider || byTime.provider || null,
              llm_model: j.llm_model || byTime.details || null,
            };
          }
        }
        return { llm_provider: j.llm_provider || null, llm_model: j.llm_model || null };
      };

      const enrichedJobs = jobRows.map((j: any) => {
        if (String(j.id || "").startsWith("ig-") || j.topic === "Synced from Instagram") {
          return { ...j, trigger_source: "instagram_sync" };
        }
        if (String(j.id || "").startsWith("yt-") || j.topic === "Synced from YouTube") {
          return { ...j, trigger_source: "youtube_sync" };
        }
        if (String(j.id || "").startsWith("manual-") || j.visual_mode === "Manual upload") {
          return { ...j, trigger_source: "manual" };
        }
        const aiMeta = resolveAiMeta(j);
        if (scheduledJobIds.has(String(j.id))) {
          return { ...j, ...aiMeta, trigger_source: "scheduled" };
        }
        const jt = new Date(j.created_at).getTime();
        const matchedRec = dispatchRecords.find((r) => {
          const rt = new Date(r.at).getTime();
          return jt >= rt - 60_000 && jt <= rt + 45 * 60_000;
        });
        if (matchedRec?.user_id && !ownerMap[String(j.id)]) {
          ownerMap[String(j.id)] = {
            user_id: String(matchedRec.user_id),
            username: String(matchedRec.username || ""),
            role: "operator",
            at: matchedRec.at,
          };
          ownerMapChanged = true;
        }
        const ownerInfo = ownerMap[String(j.id)];
        if (matchedRec?.source_type) {
          return {
            ...j,
            ...aiMeta,
            created_by_id: ownerInfo?.user_id || matchedRec.user_id || null,
            created_by_username: ownerInfo?.username || matchedRec.username || null,
            trigger_source: matchedRec.source_type,
          };
        }
        const istMin = getIstMinuteOfDay(j.created_at);
        for (const sm of knownSchedMinutes) {
          const diff = (istMin - sm + 1440) % 1440;
          if (diff >= 0 && diff <= 45) {
            return { ...j, ...aiMeta, trigger_source: "scheduled" };
          }
        }
        return { ...j, ...aiMeta, trigger_source: j.trigger_source || "adhoc" };
      });

      const enrichedScheduleHistory = scheduleHistory.map((item: any, idx: number) => {
        if (item.kind === "run") {
          const rt = new Date(item.created_at).getTime();
          const linkedJob = enrichedJobs.find((j: any) => {
            const jt = new Date(j.created_at).getTime();
            return jt >= rt - 60_000 && jt <= rt + 25 * 60_000;
          });
          return {
            ...item,
            status: linkedJob ? linkedJob.status : item.status || "dispatched",
            job_id: linkedJob?.id || null,
            job_title: linkedJob?.title || null,
          };
        }
        return {
          ...item,
          status: item.status || (idx === 0 && item.enabled ? "active" : item.enabled ? "superseded" : "disabled"),
        };
      });

      if (ownerMapChanged) {
        await db.from("state").upsert({
          key: "job_ownership_map",
          value: JSON.stringify(Object.fromEntries(Object.entries(ownerMap).slice(-500))),
        });
      }
      const visibleJobsForUser =
        session.user.role === "operator"
          ? enrichedJobs.filter((j: any) => isJobOwnedByUser(j.id, session.user, ownerMap))
          : enrichedJobs;
      const visibleSchedForUser = session.user.role === "superadmin" ? enrichedScheduleHistory : [];

      return json({ jobs: visibleJobsForUser, schedule_history: visibleSchedForUser });
    }

    if (action === "sync_all_secrets") {
      requireSuperadmin(session);
      const [gh, storedKeys, syncedRow] = await Promise.all([
        probeGithubAndYoutube(),
        getStoredApiKeys(),
        db.from("state").select("value").eq("key", "github_synced_key_names").maybeSingle(),
      ]);
      let previouslySynced = new Set<string>();
      try {
        previouslySynced = new Set(JSON.parse(syncedRow.data?.value || "[]"));
      } catch {}

      const pruned: string[] = [];
      const pushedGithub: string[] = [];
      const pushedSupabaseEdge: string[] = [];

      const edgePruneKeys: string[] = [];
      for (const k of Object.keys(storedKeys)) {
        if (gh.secretsReadable && previouslySynced.has(k) && !gh.secretNames.has(k)) {
          delete storedKeys[k];
          previouslySynced.delete(k);
          pruned.push(k);
          if (!k.startsWith("SUPABASE_")) edgePruneKeys.push(k);
        }
      }

      const mgmtPrune = getSupabaseMgmtConfig(storedKeys);
      if (mgmtPrune.ready && edgePruneKeys.length > 0) {
        await fetch(`https://api.supabase.com/v1/projects/${mgmtPrune.projectRef}/secrets`, {
          method: "DELETE",
          headers: { Authorization: `Bearer ${mgmtPrune.pat}`, "Content-Type": "application/json" },
          body: JSON.stringify(edgePruneKeys),
        }).catch(() => {});
      }

      // Keep `<USERNAME>_LOGICMONITOR_*` / `<USERNAME>_OTEL_*` user-scoped keys + overflow keys >88 in Unlimited Studio Vault
      // so `Sync All` NEVER hits Supabase Edge's or GitHub Actions' hard 100-secret limit even with 500+ Studio secrets!
      const isUserScopedLmKey = (k: string) =>
        /_(?:LOGICMONITOR_|OTEL_SERVICE_|OTEL_WORKER_|OTEL_EXPORTER_|DEPLOYMENT_ENVIRONMENT)/.test(k);
      const allVaultEntries = Object.entries(storedKeys).filter(([, v]) => Boolean(v) && typeof v === "string") as Array<[string, string]>;
      const externalCandidates = allVaultEntries.filter(([k]) => !isUserScopedLmKey(k));
      // Prioritize keys already in GitHub + core platform keys, capped safely at 88 external slots (leaving headroom under 100!)
      externalCandidates.sort(([a], [b]) => {
        const aIn = gh.secretNames.has(a) ? 0 : 1;
        const bIn = gh.secretNames.has(b) ? 0 : 1;
        return aIn - bIn || a.localeCompare(b);
      });
      const validEntries = externalCandidates.slice(0, 88);
      const [ghPubKey, sbBatchRes] = await Promise.all([
        fetchGithubPublicKey(),
        syncSupabaseEdgeSecretsBatch(validEntries, storedKeys),
      ]);
      if (sbBatchRes.ok) pushedSupabaseEdge.push(...sbBatchRes.synced);

      if (ghPubKey && validEntries.length > 0) {
        await sodium.ready;
        for (let i = 0; i < validEntries.length; i += 6) {
          const chunk = validEntries.slice(i, i + 6);
          const results = await Promise.all(
            chunk.map(async ([k, v]) => ({ k, res: await syncGithubSecret(k, v, ghPubKey) }))
          );
          for (const { k, res } of results) {
            if (res.ok) {
              pushedGithub.push(k);
              previouslySynced.add(k);
            }
          }
        }
      }

      await db.from("state").upsert([
        { key: "admin_provider_keys", value: JSON.stringify(storedKeys) },
        { key: "github_synced_key_names", value: JSON.stringify([...previouslySynced]) },
      ]);

      const mgmt = getSupabaseMgmtConfig(storedKeys);
      const parts = [];
      if (pruned.length) parts.push(`Removed ${pruned.join(", ")} (deleted in GitHub)`);
      if (pushedGithub.length) parts.push(`Synced ${pushedGithub.length} key(s) to GitHub`);
      if (pushedSupabaseEdge.length) parts.push(`${pushedSupabaseEdge.length} to Supabase Edge Secrets`);
      if (!mgmt.ready) parts.push(`Add SUPABASE_ACCESS_TOKEN (sbp_...) once to also sync Supabase Edge Function Secrets`);

      return json({
        ok: true,
        pruned,
        synced: pushedGithub,
        supabase_edge_synced: pushedSupabaseEdge,
        message: parts.join(" · ") || "All secrets verified and in sync.",
      });
    }

    if (action === "analytics") return json(await analytics(body));
    if (action === "youtube_analytics") return json(await youtubeAnalytics());
    if (action === "instagram_analytics") return json(await instagramAnalytics());
    if (action === "sync_instagram_account") {
      requireSuperadmin(session);
      return json(await syncInstagramAccount());
    }
    if (action === "update_instagram_media") {
      if (!canWrite(session.user.role)) return json({ error: "Viewer accounts are read-only." }, 403);
      return json(await updateInstagramMedia(body));
    }
    if (action === "delete_instagram_media") {
      if (!canWrite(session.user.role)) return json({ error: "Viewer accounts are read-only." }, 403);
      return json(await deleteInstagramMedia(body, session));
    }
    if (action === "publish_instagram") {
      if (!canWrite(session.user.role)) return json({ error: "Viewer accounts are read-only." }, 403);
      return json(await publishInstagramJob(String(body.job_id || "")));
    }
    if (action === "approve_and_upload") {
      if (!canWrite(session.user.role)) return json({ error: "Viewer accounts are read-only." }, 403);
      return json(await approveAndUploadJob(String(body.job_id || ""), session.user));
    }
    if (action === "test_instagram_token") {
      return json(await testInstagramToken());
    }

    if (action === "preview_voice") {
      const rawId = String(body.voice_id || "").trim();
      const mode = String(body.mode || "free").toLowerCase();
      const language = String(body.language || "Hindi");
      const storedForEl = await getStoredApiKeys();
      const elKeyPool: string[] = [];
      for (const kn of [
        "ELEVENLABS_API_KEY",
        "ELEVENLABS_API_KEY_1",
        "ELEVENLABS_API_KEY_2",
        "ELEVENLABS_API_KEY_3",
        "ELEVENLABS_API_KEY_4",
        "ELEVENLABS_API_KEY_5",
      ]) {
        const kv = String(storedForEl[kn] || env(kn) || "").trim();
        if (kv && !elKeyPool.includes(kv)) elKeyPool.push(kv);
      }
      if (!elKeyPool.length) {
        return json({ ok: false, fallback: "browser", error: "ELEVENLABS_API_KEY is not configured in Secrets." }, 400);
      }

      let elVoiceId = rawId;
      let voiceName = rawId;
      if (/^\d+$/.test(rawId)) {
        const { data: profile } = await db
          .from("voice_profiles")
          .select("name,voice_id")
          .eq("id", Number(rawId))
          .maybeSingle();
        if (!profile?.voice_id) {
          return json({ ok: false, error: "Voice profile not found." }, 404);
        }
        elVoiceId = String(profile.voice_id).trim();
        voiceName = String(profile.name || elVoiceId);
      }
      if (!elVoiceId) {
        return json({ ok: false, error: "Select an ElevenLabs voice first." }, 400);
      }

      // 1) Zero-credit official ElevenLabs preview_url across `ELEVENLABS_API_KEY` -> `_2`..`_5`
      if (mode !== "tts") {
        for (const kTry of elKeyPool) {
          const metaRes = await fetch(`https://api.elevenlabs.io/v1/voices/${encodeURIComponent(elVoiceId)}`, {
            headers: { "xi-api-key": kTry, Accept: "application/json" },
          });
          if (metaRes.ok) {
            const meta = await metaRes.json().catch(() => ({}));
            if (meta?.preview_url) {
              return json({
                ok: true,
                mode: "preview_url",
                voice_name: meta.name || voiceName,
                audio_url: String(meta.preview_url),
                credits_used: 0,
              });
            }
          }
        }
      }

      // 2) Live multilingual TTS sample across `ELEVENLABS_API_KEY` -> `_2`..`_5`
      const isHi = language.toLowerCase() === "hindi";
      const sampleText = isHi
        ? "नमस्ते, यह आपकी ElevenLabs वॉइस का लाइव प्रीव्यू है।"
        : "Hello, this is a live ElevenLabs voice preview for your video.";
      let ttsRes: Response | null = null;
      let lastPreviewErr = "";
      for (const kTry of elKeyPool) {
        const rTry = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(elVoiceId)}`, {
          method: "POST",
          headers: {
            "xi-api-key": kTry,
            "Content-Type": "application/json",
            Accept: "audio/mpeg",
          },
          body: JSON.stringify({
            text: sampleText,
            model_id: "eleven_multilingual_v2",
            voice_settings: { stability: 0.45, similarity_boost: 0.78 },
          }),
        });
        if (rTry.ok) {
          ttsRes = rTry;
          break;
        }
        const errTxt = await rTry.text().catch(() => "");
        lastPreviewErr = `HTTP ${rTry.status}: ${errTxt.slice(0, 120)}`;
      }
      if (!ttsRes || !ttsRes.ok) {
        return json({ ok: false, error: `ElevenLabs preview failed (${lastPreviewErr})` }, 400);
      }
      const audioBytes = new Uint8Array(await ttsRes.arrayBuffer());
      let bin = "";
      for (let i = 0; i < audioBytes.length; i += 8192) {
        bin += String.fromCharCode(...audioBytes.subarray(i, i + 8192));
      }
      return json({
        ok: true,
        mode: "tts",
        voice_name: voiceName,
        audio_base64: btoa(bin),
        mime: "audio/mpeg",
        credits_used: sampleText.length,
      });
    }
    if (action === "voices") {
      const { data = [] } = await db.from("voice_profiles").select("*").order("language").order("name");
      return json({
        voices: [
          { id: "multi-auto", name: "🎭 Multi-Character Auto Cast (Distinct Voice Per Character + Narrator)", language: "Multilingual", provider: "Free Cinema Ensemble" },
          { id: "en-in", name: "English India · Neerja (Expressive Female)", language: "English", provider: "Free Indian Neural" },
          { id: "en-in-m", name: "English India · Prabhat (Warm Cinema Male)", language: "English", provider: "Free Indian Neural" },
          { id: "en-cinema-m", name: "English Cinema · Christopher (Deep Movie Trailer Male)", language: "English", provider: "Free Cinema Neural" },
          { id: "en-cinema-f", name: "English Cinema · Aria (Dramatic Storyteller Female)", language: "English", provider: "Free Cinema Neural" },
          { id: "en-gb", name: "English UK · Ryan (Documentary Male)", language: "English", provider: "Free Natural voice" },
          { id: "en-us", name: "English US · Andrew (Warm Narrator Male)", language: "English", provider: "Free Natural voice" },
          { id: "hi", name: "Hindi India · Swara (Expressive Female)", language: "Hindi", provider: "Free Indian Neural" },
          { id: "hi-in", name: "Hindi India · Madhur (Deep Cinema / News Male)", language: "Hindi", provider: "Free Indian Neural" },
          { id: "hi-aarti", name: "Hindi India · Aarti (Warm Storyteller Female)", language: "Hindi", provider: "Free Indian Neural" },
          { id: "hi-arjun", name: "Hindi India · Arjun (Crisp Explainer Male)", language: "Hindi", provider: "Free Indian Neural" },
          { id: "hi-rehaan", name: "Hindi Cinema · Rehaan (Deep Dramatic Male)", language: "Hindi", provider: "Free Cinema Neural" },
          ...data.map((v: any) => ({ ...v, provider: "ElevenLabs" })),
        ],
      });
    }
    if (action === "add_voice") {
      if (!canWrite(session.user.role)) return json({ error: "Viewer accounts are read-only." }, 403);
      const name = String(body.name || "").trim().slice(0, 60);
      const voiceId = String(body.voice_id || "").trim().slice(0, 100);
      const language = ["English", "Hindi", "Multilingual"].includes(body.language) ? body.language : "English";
      if (!name || !voiceId) return json({ error: "Voice name and ElevenLabs voice ID are required." }, 400);
      const { error } = await db.from("voice_profiles").insert({ name, language, voice_id: voiceId, created_at: new Date().toISOString() });
      if (error) throw error;
      return json({ ok: true });
    }
    if (action === "update_voice") {
      if (!canWrite(session.user.role)) return json({ error: "Viewer accounts are read-only." }, 403);
      const id = Number(body.id);
      const name = String(body.name || "").trim().slice(0, 60);
      const voiceId = String(body.voice_id || "").trim().slice(0, 100);
      const language = ["English", "Hindi", "Multilingual"].includes(body.language) ? body.language : "English";
      const { error } = await db.from("voice_profiles").update({ name, language, voice_id: voiceId }).eq("id", id);
      if (error) throw error;
      return json({ ok: true });
    }
    if (action === "delete_voice") {
      requireSuperadmin(session);
      const id = Number(body.id);
      const { error } = await db.from("voice_profiles").delete().eq("id", id);
      if (error) throw error;
      return json({ ok: true });
    }

    if (action === "settings") {
      const s = await getSettings();
      return json({ settings: s });
    }
    if (action === "save_role_permissions") {
      requireSuperadmin(session);
      const existing = await getSettings();
      const incoming = body.role_permissions && typeof body.role_permissions === "object" ? body.role_permissions : {};
      const cleanMap: Record<string, string[]> = {};
      for (const [rk, rv] of Object.entries(incoming)) {
        const slug = String(rk).trim().toLowerCase().replace(/[^a-z0-9_-]/g, "");
        if (!slug || slug === "superadmin" || !Array.isArray(rv)) continue;
        const pages = rv.map((x) => String(x)).filter(Boolean);
        cleanMap[slug] = pages.length ? pages : ["Overview"];
      }
      const nextSettings = { ...existing, role_permissions: cleanMap };
      await db.from("app_settings").upsert({
        id: "default",
        settings: nextSettings,
        updated_at: new Date().toISOString(),
      });
      await audit(req, session.user, "role_permissions_updated", true, body.device || {}, Object.keys(cleanMap).join(", "));
      return json({ ok: true, role_permissions: cleanMap, message: "Saved role-based feature permissions!" });
    }
    if (action === "save_settings") {
      if (!(await hasRoleFeature(session, "Customization"))) return json({ error: "Customization access is not enabled for your role." }, 403);
      const existing = await getSettings();
      const cities = Array.isArray(body.settings?.cities)
        ? body.settings.cities.map((c: any) => String(c).trim()).filter(Boolean)
        : String(body.settings?.city || "")
            .split(",")
            .map((c: string) => c.trim())
            .filter(Boolean);

      const rawSavings = Number(body.settings?.ai_savings_percent ?? existing?.ai_savings_percent ?? 0);
      const cleanSavings = Number.isFinite(rawSavings) ? Math.max(0, Math.min(90, Math.round(rawSavings))) : 0;

      const clean = {
        ...existing,
        ...body.settings,
        cities,
        city: cities.join(", "),
        country: String(body.settings?.country || "IN").slice(0, 2).toUpperCase(),
        subtitle_language: normalizeSubtitles(body.settings?.subtitle_language ?? existing?.subtitle_language, "Hindi"),
        duration: normalizeDuration(body.settings?.duration, 45),
        ai_savings_percent: cleanSavings,
        privacy: ["private", "unlisted", "public"].includes(body.settings?.privacy) ? body.settings.privacy : "private",
        family_safe: true,
      };

      const { error } = await db.from("app_settings").upsert({ id: "default", settings: clean, updated_at: new Date().toISOString() });
      if (error) throw error;
      if (clean?.lm_tracing_config) {
        try {
          await db.from("state").upsert({
            key: "lm_tracing_config",
            value: JSON.stringify({ ...clean.lm_tracing_config, updated_at: new Date().toISOString() }),
          });
        } catch {}
        callOtelMicroservice("invalidate_cache", {}, session.user?.username).catch(() => {});
      }
      return json({ ok: true });
    }

    if (action === "secrets_status") {
      if (!(await hasRoleFeature(session, "Secrets")) && !(await hasRoleFeature(session, "Traces & APM"))) {
        return json({ error: "Secrets access is not enabled for your role." }, 403);
      }
      const scope = String(body.scope || "all").toLowerCase();
      const tSig = (ms = 4500) => AbortSignal.timeout(ms);

      const probeTelegramFast = async (storedKeys: Record<string, string>) => {
        let webhook = false;
        let telegramBotOk = false;
        let telegramBotUsername = "";
        let telegramBotName = "";
        let telegramActualWebhookUrl = "";
        let telegramPendingUpdates = 0;
        let telegramWebhookError = "";
        const customTgWebhook = String(storedKeys.TELEGRAM_WEBHOOK_URL || env("TELEGRAM_WEBHOOK_URL") || "").trim();
        const botTok = String(storedKeys.TELEGRAM_BOT_TOKEN || env("TELEGRAM_BOT_TOKEN") || "").trim();

        if (botTok) {
          try {
            const [meRes, infoRes] = await Promise.all([
              fetch(`https://api.telegram.org/bot${botTok}/getMe`, { signal: tSig(4000) }).then((r) => r.json()),
              fetch(`https://api.telegram.org/bot${botTok}/getWebhookInfo`, { signal: tSig(4000) }).then((r) => r.json()),
            ]);
            telegramBotOk = Boolean(meRes?.ok);
            telegramBotUsername = String(meRes?.result?.username || "");
            telegramBotName = String(meRes?.result?.first_name || "");
            telegramActualWebhookUrl = String(infoRes?.result?.url || "");
            telegramPendingUpdates = Number(infoRes?.result?.pending_update_count || 0);
            telegramWebhookError = String(infoRes?.result?.last_error_message || "");
            webhook = Boolean(
              telegramActualWebhookUrl &&
                (telegramActualWebhookUrl.includes("telegram-webhook") ||
                  telegramActualWebhookUrl.includes("webhook=telegram") ||
                  (customTgWebhook && telegramActualWebhookUrl === customTgWebhook))
            );
          } catch (e) {
            telegramWebhookError = safeError(e);
          }
        }

        const cid = String(storedKeys.TELEGRAM_CHAT_ID || env("TELEGRAM_CHAT_ID") || "").trim();
        return {
          webhook,
          telegramBotOk,
          details: {
            __telegram_webhook_url:
              telegramActualWebhookUrl ||
              customTgWebhook ||
              `${env("SUPABASE_URL")}/functions/v1/admin-api?webhook=telegram`,
            __telegram_target_webhook_url:
              customTgWebhook || `${env("SUPABASE_URL")}/functions/v1/admin-api?webhook=telegram`,
            __telegram_webhook_active: webhook,
            __telegram_bot_ok: telegramBotOk,
            __telegram_bot_username: telegramBotUsername,
            __telegram_bot_name: telegramBotName,
            __telegram_chat_id_hint: cid ? (cid.length > 5 ? `${cid.slice(0, 3)}…${cid.slice(-3)}` : cid) : "",
            __telegram_pending_updates: telegramPendingUpdates,
            __telegram_webhook_error: telegramWebhookError,
          },
        };
      };

      const probeWhatsappFast = async (storedKeys: Record<string, string>, winRowVal: string) => {
        const vaultWaToken = String(storedKeys.WHATSAPP_ACCESS_TOKEN || "").trim();
        const envWaToken = env("WHATSAPP_ACCESS_TOKEN");
        const waToken = vaultWaToken || envWaToken;

        const vaultWaPhoneId = String(storedKeys.WHATSAPP_PHONE_NUMBER_ID || "").trim();
        const envWaPhoneId = env("WHATSAPP_PHONE_NUMBER_ID");
        const waPhoneId = vaultWaPhoneId || envWaPhoneId;

        let waVer = String(storedKeys.WHATSAPP_GRAPH_VERSION || env("WHATSAPP_GRAPH_VERSION") || "v22.0").trim();
        if (!/^v\d+\.\d+$/i.test(waVer)) waVer = "v22.0";
        const waDefaultPhone = normalizeWhatsappRecipient(
          storedKeys.WHATSAPP_DEFAULT_ADMIN_PHONE || env("WHATSAPP_DEFAULT_ADMIN_PHONE") || ""
        );
        const waTplName = String(storedKeys.WHATSAPP_OTP_TEMPLATE_NAME || env("WHATSAPP_OTP_TEMPLATE_NAME") || "").trim();
        const waTplLang = String(storedKeys.WHATSAPP_OTP_TEMPLATE_LANG || env("WHATSAPP_OTP_TEMPLATE_LANG") || "en_US").trim() || "en_US";

        const [{ data: whDiagRow }, { data: outDiagRow }] = await Promise.all([
          db.from("state").select("value").eq("key", "whatsapp_webhook_diag").maybeSingle(),
          db.from("state").select("value").eq("key", "whatsapp_last_outbound_diag").maybeSingle(),
        ]);
        let whDiag: Record<string, any> = {};
        let outDiag: Record<string, any> = {};
        try { whDiag = JSON.parse(whDiagRow?.value || "{}"); } catch {}
        try { outDiag = JSON.parse(outDiagRow?.value || "{}"); } catch {}

        let resolvedWabaId = String(
          storedKeys.WHATSAPP_BUSINESS_ACCOUNT_ID ||
          env("WHATSAPP_BUSINESS_ACCOUNT_ID") ||
          whDiag.waba_id_seen ||
          ""
        ).trim();

        const waCredMismatchWarnings: string[] = [];
        if (vaultWaToken && envWaToken && vaultWaToken !== envWaToken) {
          waCredMismatchWarnings.push("WHATSAPP_ACCESS_TOKEN differs between Vault and Edge — click 'Sync All'.");
        }
        if (vaultWaPhoneId && envWaPhoneId && vaultWaPhoneId !== envWaPhoneId) {
          waCredMismatchWarnings.push(`WHATSAPP_PHONE_NUMBER_ID differs between Vault (${vaultWaPhoneId}) and Edge (${envWaPhoneId}).`);
        }

        let whatsappLiveOk = false;
        let whatsappDisplayPhone = "";
        let whatsappVerifiedName = "";
        let whatsappQuality = "";
        let whatsappLiveError = "";
        let whatsappTokenTypeLabel = "";
        let whatsappTokenPermanent: boolean | null = null;
        let whatsappWabaSubscribed: boolean | null = null;
        let whatsappWabaSubError = "";
        let whatsappTemplateStatus = "";

        if (waToken && waPhoneId) {
          if (!/^\d{10,22}$/.test(waPhoneId)) {
            whatsappLiveError = "WHATSAPP_PHONE_NUMBER_ID must be Meta's numeric Phone Number ID (not the +1 555 phone number).";
          } else {
            const [phoneProbe, debugProbe] = await Promise.allSettled([
              fetch(
                `https://graph.facebook.com/${waVer}/${encodeURIComponent(waPhoneId)}?fields=id,display_phone_number,verified_name,quality_rating`,
                { headers: { Authorization: `Bearer ${waToken}` }, signal: tSig(4200) }
              ).then(async (r) => ({ ok: r.ok, status: r.status, body: await r.json().catch(() => ({})) })),
              fetch(
                `https://graph.facebook.com/${waVer}/debug_token?input_token=${encodeURIComponent(waToken)}&access_token=${encodeURIComponent(waToken)}`,
                { signal: tSig(4200) }
              ).then(async (r) => ({ ok: r.ok, body: await r.json().catch(() => ({})) })),
            ]);

            if (phoneProbe.status === "fulfilled") {
              const { ok: rOk, status: rStatus, body: waData } = phoneProbe.value;
              if (rOk && waData?.id) {
                whatsappLiveOk = true;
                whatsappDisplayPhone = String(waData.display_phone_number || "");
                whatsappVerifiedName = String(waData.verified_name || "");
                whatsappQuality = String(waData.quality_rating || "");
                const cleanSenderDigits = whatsappDisplayPhone.replace(/[^\d]/g, "");
                if (cleanSenderDigits && waDefaultPhone && cleanSenderDigits === waDefaultPhone) {
                  waCredMismatchWarnings.push(
                    `Admin phone (+${waDefaultPhone}) is set to Meta's sender number (${whatsappDisplayPhone}). Set your personal WhatsApp number instead.`
                  );
                }
              } else {
                whatsappLiveError = formatMetaGraphError(rStatus, waData, [waToken]).formatted;
              }
            } else {
              whatsappLiveError = safeError(phoneProbe.reason);
            }

            if (debugProbe.status === "fulfilled" && debugProbe.value.ok && debugProbe.value.body?.data) {
              const dbg = debugProbe.value.body.data;
              const expEpoch = Number(dbg.expires_at || 0);
              const tokType = String(dbg.type || "").toUpperCase();
              if (expEpoch === 0) {
                whatsappTokenPermanent = true;
                whatsappTokenTypeLabel = tokType === "SYSTEM_USER" ? "Permanent Token" : "Permanent Token";
              } else if (expEpoch > 0) {
                whatsappTokenPermanent = false;
                const hrsLeft = Math.max(0, (expEpoch * 1000 - Date.now()) / 3600_000);
                whatsappTokenTypeLabel = hrsLeft > 0 ? `Temp Token (${hrsLeft.toFixed(1)}h left)` : "Token Expired";
                if (hrsLeft < 48) {
                  waCredMismatchWarnings.push(
                    `Token expires in ${hrsLeft.toFixed(1)}h. Replace with a Meta System User Token (Expiry: Never) for permanent access.`
                  );
                }
              }
              if (!resolvedWabaId && Array.isArray(dbg.granular_scopes)) {
                for (const sc of dbg.granular_scopes) {
                  if (
                    (sc?.scope === "whatsapp_business_management" || sc?.scope === "whatsapp_business_messaging") &&
                    Array.isArray(sc?.target_ids) &&
                    sc.target_ids.length > 0
                  ) {
                    const cid = String(sc.target_ids[0] || "").trim();
                    if (/^\d{8,24}$/.test(cid)) {
                      resolvedWabaId = cid;
                      break;
                    }
                  }
                }
                if (resolvedWabaId && !storedKeys.WHATSAPP_BUSINESS_ACCOUNT_ID) {
                  storedKeys.WHATSAPP_BUSINESS_ACCOUNT_ID = resolvedWabaId;
                  try { await db.from("state").upsert({ key: "admin_provider_keys", value: JSON.stringify(storedKeys) }); } catch {}
                }
              }
            }

            if (resolvedWabaId && /^\d{8,24}$/.test(resolvedWabaId)) {
              const [subProbe, tplProbe] = await Promise.allSettled([
                fetch(`https://graph.facebook.com/${waVer}/${encodeURIComponent(resolvedWabaId)}/subscribed_apps`, {
                  headers: { Authorization: `Bearer ${waToken}` },
                  signal: tSig(4000),
                }).then(async (r) => ({ ok: r.ok, status: r.status, body: await r.json().catch(() => ({})) })),
                waTplName && waTplName.toLowerCase() !== "hello_world"
                  ? fetch(
                      `https://graph.facebook.com/${waVer}/${encodeURIComponent(resolvedWabaId)}/message_templates?name=${encodeURIComponent(waTplName)}`,
                      { headers: { Authorization: `Bearer ${waToken}` }, signal: tSig(4000) }
                    ).then(async (r) => ({ ok: r.ok, body: await r.json().catch(() => ({})) }))
                  : Promise.resolve(null),
              ]);

              if (subProbe.status === "fulfilled") {
                if (subProbe.value.ok) {
                  const apps = Array.isArray(subProbe.value.body?.data) ? subProbe.value.body.data : [];
                  whatsappWabaSubscribed = apps.length > 0;
                } else {
                  whatsappWabaSubError = formatMetaGraphError(subProbe.value.status, subProbe.value.body, [waToken]).formatted;
                }
              }
              if (tplProbe.status === "fulfilled" && tplProbe.value && tplProbe.value.ok) {
                const list = Array.isArray(tplProbe.value.body?.data) ? tplProbe.value.body.data : [];
                if (!list.length) {
                  whatsappTemplateStatus = `NOT_FOUND (${waTplName})`;
                } else {
                  const exactLang = list.find((t: any) => String(t.language) === waTplLang) || list[0];
                  whatsappTemplateStatus = `${exactLang.status || "UNKNOWN"}`;
                }
              }
            }
          }
        }

        let active24hCount = 0;
        let defaultPhoneWindowHoursLeft: number | null = null;
        try {
          const wm = JSON.parse(winRowVal || "{}");
          const cutoff24 = Date.now() - 24 * 3600_000;
          active24hCount = Object.values(wm).filter((iso: any) => new Date(String(iso)).getTime() > cutoff24).length;
          if (waDefaultPhone && wm[waDefaultPhone]) {
            const lastInMs = new Date(String(wm[waDefaultPhone])).getTime();
            if (Number.isFinite(lastInMs) && lastInMs > cutoff24) {
              defaultPhoneWindowHoursLeft = Number(((lastInMs + 24 * 3600_000 - Date.now()) / 3600_000).toFixed(1));
            }
          }
        } catch {}

        return {
          whatsappLiveOk,
          details: {
            __whatsapp_webhook_url: `${env("SUPABASE_URL")}/functions/v1/admin-api?webhook=whatsapp`,
            __whatsapp_verify_token_hint:
              storedKeys.WHATSAPP_WEBHOOK_VERIFY_TOKEN ||
              env("WHATSAPP_WEBHOOK_VERIFY_TOKEN") ||
              "arshad_media_studio_wa_verify",
            __whatsapp_live_ok: whatsappLiveOk,
            __whatsapp_display_phone: whatsappDisplayPhone,
            __whatsapp_verified_name: whatsappVerifiedName,
            __whatsapp_quality: whatsappQuality,
            __whatsapp_live_error: whatsappLiveError,
            __whatsapp_token_configured: Boolean(waToken),
            __whatsapp_token_permanent: whatsappTokenPermanent,
            __whatsapp_token_type_label: whatsappTokenTypeLabel,
            __whatsapp_phone_id_hint: waPhoneId ? `${waPhoneId.slice(0, 4)}…${waPhoneId.slice(-4)}` : "",
            __whatsapp_default_phone_hint: waDefaultPhone ? `+${waDefaultPhone}` : "",
            __whatsapp_active_24h_count: active24hCount,
            __whatsapp_window_hours_left: defaultPhoneWindowHoursLeft,
            __whatsapp_waba_id_hint: resolvedWabaId ? `${resolvedWabaId.slice(0, 4)}…${resolvedWabaId.slice(-4)}` : "",
            __whatsapp_waba_id_full: resolvedWabaId,
            __whatsapp_waba_subscribed: whatsappWabaSubscribed,
            __whatsapp_waba_sub_error: whatsappWabaSubError,
            __whatsapp_template_name: waTplName,
            __whatsapp_template_lang: waTplLang,
            __whatsapp_template_status: whatsappTemplateStatus,
            __whatsapp_cred_warnings: waCredMismatchWarnings,
            __whatsapp_webhook_diag: whDiag,
            __whatsapp_last_outbound: outDiag,
          },
        };
      };

      if (scope === "telegram") {
        const storedKeys = await getStoredApiKeys();
        const tg = await probeTelegramFast(storedKeys);
        return json({ ok: true, scope: "telegram", details: tg.details, checked_at: new Date().toISOString() });
      }
      if (scope === "whatsapp") {
        const [storedKeys, winRow] = await Promise.all([
          getStoredApiKeys(),
          db.from("state").select("value").eq("key", "whatsapp_active_windows").maybeSingle(),
        ]);
        const wa = await probeWhatsappFast(storedKeys, String(winRow?.data?.value || "{}"));
        return json({ ok: true, scope: "whatsapp", details: wa.details, checked_at: new Date().toISOString() });
      }

      const storedKeys = await getStoredApiKeys();
      const [gh, savedSettings, winRow, tg, userCountRes, uploadedCountRes, liveEdge, ytProbe] = await Promise.all([
        probeGithubAndYoutube(),
        getSettings(),
        db.from("state").select("value").eq("key", "whatsapp_active_windows").maybeSingle(),
        probeTelegramFast(storedKeys),
        db.from("admin_users").select("id", { count: "exact", head: true }),
        db.from("jobs").select("id", { count: "exact", head: true }).eq("status", "uploaded"),
        listSupabaseEdgeSecretNames(storedKeys),
        (Boolean(storedKeys.YOUTUBE_TOKEN_JSON || env("YOUTUBE_TOKEN_JSON"))
          ? Promise.race([
              getYoutubeAccessToken().then(() => ({ ok: true, err: "" })).catch((e) => ({ ok: false, err: safeError(e) })),
              new Promise<{ ok: boolean; err: string }>((r) => setTimeout(() => r({ ok: true, err: "" }), 4000)),
            ])
          : Promise.resolve({ ok: false, err: "YOUTUBE_TOKEN_JSON is not configured yet." })),
      ]);

      const wa = await probeWhatsappFast(storedKeys, String(winRow?.data?.value || "{}"));
      const userCount = userCountRes.count || 0;
      const uploadedCount = uploadedCountRes.count || 0;
      const c = cloudinaryConfig();

      const youtubeGhOk = gh.secretNames.has("YOUTUBE_TOKEN_JSON") && gh.secretNames.has("YOUTUBE_CLIENT_SECRETS_JSON");
      const hasLocalYtToken = Boolean(storedKeys.YOUTUBE_TOKEN_JSON || env("YOUTUBE_TOKEN_JSON"));
      const youtubeLiveOk = hasLocalYtToken ? ytProbe.ok : youtubeGhOk;
      const youtubeLiveError = hasLocalYtToken ? ytProbe.err : (youtubeGhOk ? "" : ytProbe.err);

      const secrets: Record<string, boolean> = {
        login_credentials: userCount > 0,
        github: gh.repoLive,
        telegram: tg.telegramBotOk && Boolean(storedKeys.TELEGRAM_CHAT_ID || env("TELEGRAM_CHAT_ID")),
        cloudinary: Boolean(c.cloud_name && c.api_key && c.api_secret) || gh.secretNames.has("CLOUDINARY_URL"),
        database: true,
        groq: gh.secretNames.has("GROQ_API_KEY") || Boolean(storedKeys.GROQ_API_KEY),
        gemini: gh.secretNames.has("GEMINI_API_KEY") || Boolean(storedKeys.GEMINI_API_KEY),
        openrouter: gh.secretNames.has("OPENROUTER_API_KEY") || Boolean(storedKeys.OPENROUTER_API_KEY),
        openai: gh.secretNames.has("OPENAI_API_KEY") || Boolean(storedKeys.OPENAI_API_KEY),
        anthropic: gh.secretNames.has("ANTHROPIC_API_KEY") || Boolean(storedKeys.ANTHROPIC_API_KEY),
        tavily: gh.secretNames.has("TAVILY_API_KEY") || Boolean(storedKeys.TAVILY_API_KEY),
        elevenlabs: gh.secretNames.has("ELEVENLABS_API_KEY") || Boolean(storedKeys.ELEVENLABS_API_KEY),
        youtube: hasLocalYtToken ? youtubeLiveOk : (youtubeGhOk || uploadedCount > 0),
        instagram:
          Boolean(storedKeys.INSTAGRAM_ACCOUNT_ID || gh.secretNames.has("INSTAGRAM_ACCOUNT_ID")) &&
          Boolean(storedKeys.INSTAGRAM_ACCESS_TOKEN || gh.secretNames.has("INSTAGRAM_ACCESS_TOKEN")),
        approval_webhook: tg.webhook,
      };

      const SYSTEM_NOISE = /^(PATH|HOME|USER|HOSTNAME|PORT|PWD|SHLVL|TMPDIR|LANG|LC_|DENO_|AWS_|XDG_|SSL_|LD_|SB_|SUPABASE_FUNCTION_|SUPABASE_DB_URL|SUPABASE_ANON_KEY|SUPABASE_PUBLISHABLE_KEY|EDGE_RUNTIME|_)/i;
      const edgeEnvKeys = new Set<string>();
      try {
        for (const [k, v] of Object.entries(Deno.env.toObject())) {
          if (v && !SYSTEM_NOISE.test(k)) edgeEnvKeys.add(k);
        }
      } catch {}
      for (const k of liveEdge.names) edgeEnvKeys.add(k);

      const ghUpdatedMap = new Map<string, string>((gh.secretsList || []).map((s: any) => [s.name, s.updated_at]));

      const FRIENDLY_META: Record<string, { title: string; category: string }> = {
        GROQ_API_KEY: { title: "Groq AI Key", category: "ai_provider" },
        GEMINI_API_KEY: { title: "Google Gemini Key", category: "ai_provider" },
        OPENROUTER_API_KEY: { title: "OpenRouter Key", category: "ai_provider" },
        OPENAI_API_KEY: { title: "OpenAI Key", category: "ai_provider" },
        ANTHROPIC_API_KEY: { title: "Anthropic Claude Key", category: "ai_provider" },
        CLOUDFLARE_ACCOUNT_ID: { title: "Cloudflare #1 Account ID", category: "ai_provider" },
        CLOUDFLARE_API_TOKEN: { title: "Cloudflare #1 API Token", category: "ai_provider" },
        CLOUDFLARE_ACCOUNT_ID_2: { title: "Cloudflare #2 Account ID", category: "ai_provider" },
        CLOUDFLARE_API_TOKEN_2: { title: "Cloudflare #2 API Token", category: "ai_provider" },
        CLOUDFLARE_ACCOUNT_ID_3: { title: "Cloudflare #3 Account ID", category: "ai_provider" },
        CLOUDFLARE_API_TOKEN_3: { title: "Cloudflare #3 API Token", category: "ai_provider" },
        POLLINATIONS_API_KEY: { title: "Pollinations Flux Key", category: "ai_provider" },
        UNSPLASH_ACCESS_KEY: { title: "Unsplash Photo Key", category: "ai_provider" },
        FAL_KEY: { title: "Fal.ai Video Key", category: "ai_provider" },
        PEXELS_API_KEY: { title: "Pexels Media Key", category: "ai_provider" },
        PIXABAY_API_KEY: { title: "Pixabay Media Key", category: "ai_provider" },
        HF_TOKEN: { title: "HuggingFace Token", category: "ai_provider" },
        TAVILY_API_KEY: { title: "Tavily Search Key", category: "essential_api" },
        ELEVENLABS_API_KEY: { title: "ElevenLabs #1 Key", category: "essential_api" },
        ELEVENLABS_API_KEY_2: { title: "ElevenLabs #2 Key", category: "essential_api" },
        ELEVENLABS_API_KEY_3: { title: "ElevenLabs #3 Key", category: "essential_api" },
        CLOUDINARY_URL: { title: "Cloudinary URL", category: "essential_api" },
        YOUTUBE_TOKEN_JSON: { title: "YouTube OAuth Token", category: "essential_api" },
        YOUTUBE_CLIENT_SECRETS_JSON: { title: "YouTube Client Secrets", category: "essential_api" },
        INSTAGRAM_ACCOUNT_ID: { title: "Instagram Account ID", category: "essential_api" },
        INSTAGRAM_ACCESS_TOKEN: { title: "Instagram Access Token", category: "essential_api" },
        INSTAGRAM_GRAPH_VERSION: { title: "Instagram Graph Version", category: "essential_api" },
        TELEGRAM_BOT_TOKEN: { title: "Telegram Bot Token", category: "essential_api" },
        TELEGRAM_CHAT_ID: { title: "Telegram Admin Chat ID", category: "essential_api" },
        TELEGRAM_WEBHOOK_SECRET: { title: "Telegram Webhook Secret", category: "essential_api" },
        TELEGRAM_WEBHOOK_URL: { title: "Telegram Webhook URL", category: "essential_api" },
        WHATSAPP_ACCESS_TOKEN: { title: "WhatsApp Access Token", category: "essential_api" },
        WHATSAPP_PHONE_NUMBER_ID: { title: "WhatsApp Phone Number ID", category: "essential_api" },
        WHATSAPP_BUSINESS_ACCOUNT_ID: { title: "WhatsApp WABA ID", category: "essential_api" },
        WHATSAPP_WEBHOOK_VERIFY_TOKEN: { title: "WhatsApp Verify Token", category: "essential_api" },
        WHATSAPP_DEFAULT_ADMIN_PHONE: { title: "WhatsApp Admin Phone", category: "essential_api" },
        WHATSAPP_OTP_TEMPLATE_NAME: { title: "WhatsApp OTP Template", category: "essential_api" },
        WHATSAPP_OTP_TEMPLATE_LANG: { title: "WhatsApp Template Language", category: "essential_api" },
        WHATSAPP_GRAPH_VERSION: { title: "WhatsApp Graph Version", category: "essential_api" },
        WHATSAPP_NOTIFY_APPROVALS: { title: "WhatsApp Mirror Alerts", category: "essential_api" },
        ELEVENLABS_VOICE_ID_HI: { title: "ElevenLabs Hindi Voice ID", category: "essential_api" },
        ELEVENLABS_VOICE_ID_EN: { title: "ElevenLabs English Voice ID", category: "essential_api" },
        BRAND_WATERMARK: { title: "Video Watermark Handle", category: "essential_api" },
        LOGICMONITOR_ACCOUNT: { title: "LogicMonitor Company Subdomain (e.g. lmarshadkamal)", category: "essential_api" },
        LOGICMONITOR_BEARER_TOKEN: { title: "LogicMonitor Bearer Token (OTLP Traces)", category: "essential_api" },
        OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: { title: "LogicMonitor OTLP Traces Endpoint URL", category: "essential_api" },
        LOGICMONITOR_ACCESS_ID: { title: "LogicMonitor LMv1 Access ID (Optional)", category: "essential_api" },
        LOGICMONITOR_ACCESS_KEY: { title: "LogicMonitor LMv1 Access Key (Optional)", category: "essential_api" },
        SUPABASE_ACCESS_TOKEN: { title: "Supabase Personal Token", category: "supabase" },
        SUPABASE_URL: { title: "Supabase Project URL", category: "supabase" },
        SUPABASE_SERVICE_ROLE_KEY: { title: "Supabase Service Role Key", category: "supabase" },
        DATABASE_URL: { title: "Postgres Database URL", category: "supabase" },
        CRON_SECRET: { title: "Scheduler Cron Secret", category: "supabase" },
        OTP_HASH_SECRET: { title: "OTP HMAC Secret", category: "supabase" },
        SESSION_SIGNING_SECRET: { title: "Session Signing Secret", category: "supabase" },
        GITHUB_TOKEN: { title: "GitHub Actions Token", category: "github" },
        GITHUB_OWNER: { title: "GitHub Owner", category: "github" },
        GITHUB_REPOSITORY: { title: "GitHub Repository", category: "github" },
      };

      for (const vid of Array.isArray(savedSettings.custom_video_generators) ? savedSettings.custom_video_generators : []) {
        if (vid?.secret_key) {
          const sk = String(vid.secret_key).toUpperCase();
          FRIENDLY_META[sk] = { title: `${vid.display_name || sk}`, category: "ai_provider" };
        }
      }

      const classifyKey = (k: string): string => {
        if (FRIENDLY_META[k]) return FRIENDLY_META[k].category;
        if (/LOGICMONITOR|OTEL_|DEPLOYMENT_ENVIRONMENT/i.test(k)) return "essential_api";
        if (/CLOUDFLARE|CF_API|CF_ACCOUNT|POLLINATIONS|UNSPLASH|GROQ|GEMINI|OPENROUTER|OPENAI|ANTHROPIC|CLAUDE|LLM|FAL_KEY|HF_TOKEN|VIDEO/i.test(k)) return "ai_provider";
        if (/TAVILY|ELEVEN|CLOUDINARY|YOUTUBE|INSTAGRAM|TELEGRAM|WHATSAPP|BRAND_WATERMARK/i.test(k)) return "essential_api";
        if (/SUPABASE|DATABASE|POSTGRES|SB_|OTP_|SESSION_|CRON_|ADMIN_|ALLOWED_ORIGIN/i.test(k)) return "supabase";
        return "github";
      };

      const OPTIONAL_KEYS = new Set<string>([
        "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "OPENROUTER_API_KEY", "GEMINI_API_KEY",
        "CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID_2", "CLOUDFLARE_API_TOKEN_2",
        "CLOUDFLARE_ACCOUNT_ID_3", "CLOUDFLARE_API_TOKEN_3", "CLOUDFLARE_ACCOUNT_ID_4", "CLOUDFLARE_API_TOKEN_4",
        "CLOUDFLARE_ACCOUNT_ID_5", "CLOUDFLARE_API_TOKEN_5", "POLLINATIONS_API_KEY", "UNSPLASH_ACCESS_KEY",
        "FAL_KEY", "PEXELS_API_KEY", "PIXABAY_API_KEY", "HF_TOKEN", "ELEVENLABS_API_KEY", "INSTAGRAM_GRAPH_VERSION",
        "SUPABASE_ACCESS_TOKEN", "TAVILY_API_KEY", "TELEGRAM_WEBHOOK_SECRET", "TELEGRAM_WEBHOOK_URL",
        "WHATSAPP_ACCESS_TOKEN", "WHATSAPP_PHONE_NUMBER_ID", "WHATSAPP_BUSINESS_ACCOUNT_ID",
        "WHATSAPP_WEBHOOK_VERIFY_TOKEN", "WHATSAPP_DEFAULT_ADMIN_PHONE", "WHATSAPP_OTP_TEMPLATE_NAME",
        "WHATSAPP_OTP_TEMPLATE_LANG", "WHATSAPP_GRAPH_VERSION", "WHATSAPP_NOTIFY_APPROVALS",
        "ELEVENLABS_VOICE_ID_HI", "ELEVENLABS_VOICE_ID_EN", "BRAND_WATERMARK", "LOGICMONITOR_ACCOUNT", "LOGICMONITOR_BEARER_TOKEN", "LOGICMONITOR_ACCESS_ID", "LOGICMONITOR_ACCESS_KEY", "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT", "LMACCOUNT", "LM_ACCOUNT", "LM_BEARER_TOKEN", "BEARER", "ENDPOINT",
      ]);

      const allSecretKeys = new Set<string>([
        ...Object.keys(FRIENDLY_META),
        ...Object.keys(storedKeys),
        ...gh.secretNames,
        ...edgeEnvKeys,
      ]);

      const catalog = [...allSecretKeys]
        .filter((k) => !SYSTEM_NOISE.test(k))
        .sort((a, b) => a.localeCompare(b))
        .map((keyName) => {
          const inStudio = Boolean(storedKeys[keyName]);
          const inSupabaseEdge = liveEdge.apiConnected ? liveEdge.names.has(keyName) : edgeEnvKeys.has(keyName);
          const inGithub = gh.secretNames.has(keyName);
          const ok = inStudio || inSupabaseEdge || inGithub;
          const category = classifyKey(keyName);
          const baseKeyForOpt = keyName.replace(/_?[2-5]$/, "");
          const optional = OPTIONAL_KEYS.has(keyName) || OPTIONAL_KEYS.has(baseKeyForOpt) || /_[2-5]$/.test(keyName);

          const places = [
            inStudio ? "Vault" : "",
            inSupabaseEdge ? "Edge" : "",
            inGithub ? "GitHub" : "",
          ].filter(Boolean);

          const numberedMatch = !FRIENDLY_META[keyName] ? keyName.match(/^(.+?)_?([2-5])$/) : null;
          const baseMeta = numberedMatch ? FRIENDLY_META[numberedMatch[1]] : null;
          const resolvedTitle =
            FRIENDLY_META[keyName]?.title ||
            (baseMeta ? `${baseMeta.title} #${numberedMatch![2]}` : keyName.replaceAll("_", " "));

          return {
            keyName,
            title: resolvedTitle,
            category: baseMeta?.category || category,
            ok,
            optional,
            inStudio,
            inSupabaseEnv: inSupabaseEdge,
            inGithub,
            locationLabel: places.length === 3 ? "Synced (All 3)" : places.length === 1 && inStudio ? "Studio Vault (Unlimited)" : places.length ? places.join(" + ") : "Not set",
            updatedAt: ghUpdatedMap.get(keyName) || "",
          };
        });

      const viewerPrefix = getUserSecretPrefix(session?.user);
      let visibleCatalog = catalog;
      if (viewerPrefix) {
        const userPrefixedExisting = catalog.filter((item) => item.keyName.startsWith(viewerPrefix));
        const existingNames = new Set(userPrefixedExisting.map((x) => x.keyName));
        const starterLmSlots = [
          ["LOGICMONITOR_ACCOUNT", "LogicMonitor Account Subdomain"],
          ["LOGICMONITOR_BEARER_TOKEN", "LogicMonitor Bearer Token"],
          ["LOGICMONITOR_ACCESS_ID", "LogicMonitor LMv1 Access ID"],
          ["LOGICMONITOR_ACCESS_KEY", "LogicMonitor LMv1 Access Key"],
          ["OTEL_EXPORTER_OTLP_TRACES_ENDPOINT", "LogicMonitor OTLP Traces Endpoint"],
          ["OTEL_SERVICE_NAMESPACE", "OTel Service Namespace"],
          ["OTEL_SERVICE_NAME", "OTel Edge Service Name"],
          ["OTEL_WORKER_SERVICE_NAME", "OTel Worker Service Name"],
        ]
          .filter(([base]) => !existingNames.has(`${viewerPrefix}${base}`))
          .map(([base, lbl]) => ({
            keyName: `${viewerPrefix}${base}`,
            title: `@${session.user.username} · ${lbl}`,
            category: "essential_api",
            ok: false,
            optional: true,
            inStudio: false,
            inSupabaseEnv: false,
            inGithub: false,
            locationLabel: "Not set",
            updatedAt: "",
          }));
        visibleCatalog = [...userPrefixedExisting, ...starterLmSlots].sort((a, b) => a.keyName.localeCompare(b.keyName));
      }

      return json({
        secrets: viewerPrefix ? {} : secrets,
        locations: {},
        details: {
          __catalog: visibleCatalog,
          __user_secret_prefix: viewerPrefix,
          __edge_sync_connected: liveEdge.apiConnected,
          __youtube_live_ok: youtubeLiveOk,
          __youtube_live_error: youtubeLiveError,
          ...wa.details,
          ...tg.details,
        },
        workflow_cron: gh.workflowCron,
        checked_at: new Date().toISOString(),
      });
    }

    if (
      [
        "get_tracing_config",
        "save_tracing_config",
        "clear_trace_export_log",
        "sync_lm_secrets_now",
        "test_logicmonitor_traces",
      ].includes(action)
    ) {
      if (!(await hasRoleFeature(session, "Traces & APM"))) {
        return json({ error: "Traces & APM access is not enabled for your role." }, 403);
      }
      const extraPayload: Record<string, unknown> = { ...body };
      if (action === "test_logicmonitor_traces") {
        const nowMs = Date.now();
        await traceSess.span(
          "lm.healthcheck_db_and_vault",
          { "studio.actor": session.user?.username || "superadmin" },
          async () => {
            await getSettings();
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
        extraPayload.trace_id = traceSess.traceId;
        extraPayload.edge_spans = [...traceSess.spans];
        traceSess.spans = [];
      }

      const otelRes = await callOtelMicroservice(
        action,
        extraPayload,
        session.user?.username || "superadmin",
        25000,
        session.user?.role || ""
      );
      if (
        otelRes?.keys_to_sync &&
        typeof otelRes.keys_to_sync === "object" &&
        Object.keys(otelRes.keys_to_sync).length > 0 &&
        body.sync_secrets !== false
      ) {
        const isVaultOnlyUserSync = Boolean(otelRes.vault_only_sync) || session.user?.role !== "superadmin";
        await saveProviderKeys(
          {
            keys: otelRes.keys_to_sync,
            vault_only: isVaultOnlyUserSync,
            sync_github_secrets: !isVaultOnlyUserSync,
            update_github_secrets: !isVaultOnlyUserSync,
          },
          session,
          req
        );
        await callOtelMicroservice(
          "invalidate_cache",
          {},
          session.user?.username || "superadmin",
          5000,
          session.user?.role || ""
        ).catch(() => {});
      }
      return json(otelRes);
    }
    if (action === "configure_telegram_webhook") {
      requireSuperadmin(session);
      return json(await configureTelegramWebhook(String(body.bot_token || "")));
    }
    if (action === "detect_telegram_chat_id") {
      requireSuperadmin(session);
      return json(await detectTelegramChatId(String(body.bot_token || "")));
    }
    if (action === "test_telegram_config") {
      requireSuperadmin(session);
      const chatId = String(body.chat_id || "").trim() || (await getVaultOrEnv("TELEGRAM_CHAT_ID"));
      if (!chatId) throw new Error("Set TELEGRAM_CHAT_ID in Secrets or enter a Chat ID to test.");
      const t0 = Date.now();
      const sent = await telegram("sendMessage", {
        chat_id: chatId,
        text: `✅ Arshad Media Studio Telegram test succeeded!\nChat ID: ${chatId}\nTime: ${new Date().toISOString()}`,
      });
      const elapsedMs = Date.now() - t0;
      const botUser = sent?.result?.from?.username ? `@${sent.result.from.username}` : "Telegram bot";
      return json({ ok: true, latency_ms: elapsedMs, message: `Telegram test message delivered to ${chatId} via ${botUser} in ${elapsedMs}ms!` });
    }
    if (action === "subscribe_whatsapp_waba") {
      requireSuperadmin(session);
      const stored = await getStoredApiKeys();
      const waToken = String(stored.WHATSAPP_ACCESS_TOKEN || env("WHATSAPP_ACCESS_TOKEN") || "").trim();
      let waVer = String(stored.WHATSAPP_GRAPH_VERSION || env("WHATSAPP_GRAPH_VERSION") || "v22.0").trim();
      if (!/^v\d+\.\d+$/i.test(waVer)) waVer = "v22.0";
      if (body.waba_id && /^\d{8,24}$/.test(String(body.waba_id).trim())) {
        stored.WHATSAPP_BUSINESS_ACCOUNT_ID = String(body.waba_id).trim();
      }
      const auto = await autoDiscoverAndSubscribeWaba(waToken, waVer, stored);
      if (!waToken || !/^\d{8,24}$/.test(auto.wabaId)) {
        return json(
          {
            ok: false,
            error: "Could not auto-discover WABA ID. Paste your 16-digit 'Messaging account ID' from Meta Step 1 (e.g. 1821982799030009) into the WABA ID box and click Subscribe again.",
          },
          400
        );
      }
      if (!auto.subscribed) {
        return json({ ok: false, error: auto.subError || "Failed to subscribe WABA to Meta App." }, 400);
      }
      await db.from("state").upsert({ key: "admin_provider_keys", value: JSON.stringify(stored) });
      return json({
        ok: true,
        waba_id: auto.wabaId,
        message: `Subscribed WABA / Messaging Account (${auto.wabaId}) to Meta webhook events! Also ensure 'messages' is subscribed in Meta App Dashboard → WhatsApp → Configuration → Webhook fields.`,
      });
    }
    if (action === "create_whatsapp_otp_template") {
      requireSuperadmin(session);
      const stored = await getStoredApiKeys();
      const waToken = String(stored.WHATSAPP_ACCESS_TOKEN || env("WHATSAPP_ACCESS_TOKEN") || "").trim();
      let waVer = String(stored.WHATSAPP_GRAPH_VERSION || env("WHATSAPP_GRAPH_VERSION") || "v22.0").trim();
      if (!/^v\d+\.\d+$/i.test(waVer)) waVer = "v22.0";
      if (body.waba_id && /^\d{8,24}$/.test(String(body.waba_id).trim())) {
        stored.WHATSAPP_BUSINESS_ACCOUNT_ID = String(body.waba_id).trim();
      }
      const auto = await autoDiscoverAndSubscribeWaba(waToken, waVer, stored);
      const wabaId = auto.wabaId;
      if (!waToken || !/^\d{8,24}$/.test(wabaId)) {
        return json(
          {
            ok: false,
            error: "Paste your 16-digit 'Messaging account ID' (WABA ID, e.g. 1821982799030009 from Meta Step 1) first so Studio can create the 24/7 OTP template on it.",
          },
          400
        );
      }

      const tplName = String(body.template_name || "studio_login_otp")
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_]/g, "_") || "studio_login_otp";
      const tplLang = "en_US";

      // Check if template already exists on this WABA
      let finalStatus = "PENDING";
      const checkRes = await fetch(
        `https://graph.facebook.com/${waVer}/${encodeURIComponent(wabaId)}/message_templates?name=${encodeURIComponent(tplName)}`,
        { headers: { Authorization: `Bearer ${waToken}` } }
      );
      const checkJson = await checkRes.json().catch(() => ({}));
      const existing = Array.isArray(checkJson?.data) ? checkJson.data.find((t: any) => t.language === tplLang) || checkJson.data[0] : null;

      if (existing) {
        finalStatus = String(existing.status || "PENDING");
      } else {
        const createRes = await fetch(
          `https://graph.facebook.com/${waVer}/${encodeURIComponent(wabaId)}/message_templates`,
          {
            method: "POST",
            headers: { Authorization: `Bearer ${waToken}`, "Content-Type": "application/json" },
            body: JSON.stringify({
              name: tplName,
              language: tplLang,
              category: "AUTHENTICATION",
              message_send_ttl_seconds: 900,
              components: [
                { type: "BODY", add_security_recommendation: true },
                { type: "FOOTER", code_expiration_minutes: 15 },
                {
                  type: "BUTTONS",
                  buttons: [{ type: "OTP", otp_type: "COPY_CODE", text: "Copy Code" }],
                },
              ],
            }),
          }
        );
        const createJson = await createRes.json().catch(() => ({}));
        if (!createRes.ok) {
          return json(
            {
              ok: false,
              error: `Meta Template Creation Failed on WABA ${wabaId}: ${formatMetaGraphError(createRes.status, createJson, [waToken]).formatted}`,
            },
            400
          );
        }
        finalStatus = String(createJson?.status || "PENDING");
      }

      await saveProviderKeys(
        {
          keys: {
            WHATSAPP_BUSINESS_ACCOUNT_ID: wabaId,
            WHATSAPP_OTP_TEMPLATE_NAME: tplName,
            WHATSAPP_OTP_TEMPLATE_LANG: tplLang,
          },
          sync_github_secrets: true,
          update_github_secrets: true,
        },
        session,
        req
      );

      return json({
        ok: true,
        template_name: tplName,
        status: finalStatus,
        waba_id: wabaId,
        message:
          finalStatus === "APPROVED"
            ? `✅ 24/7 Authentication Template "${tplName}" is APPROVED & saved on WABA ${wabaId}! WhatsApp OTPs will now deliver 24/7 to ALL verified numbers even without replying "Hi" (check your primary mobile phone, as WhatsApp Web masks auth codes)!`
            : `📋 Created & saved Authentication Template "${tplName}" on WABA ${wabaId} (Meta review status: ${finalStatus}). Until Meta marks it APPROVED, Studio automatically falls back to 24h Direct Text!`,
      });
    }
    if (action === "test_whatsapp_config") {
      requireSuperadmin(session);
      const testPhone = String(body.phone || "").trim();
      const preferMode = ["auto", "text", "template", "hello_world"].includes(body.mode) ? body.mode : "auto";
      const testCode = String(crypto.getRandomValues(new Uint32Array(1))[0] % 900000 + 100000);
      const res = await sendWhatsappOtp(
        testPhone,
        `🔐 Arshad Media Studio · WhatsApp OTP Diagnostic Test\n━━━━━━━━━━━━━━━━━━━━\n🔢 Test Verification Code: ${testCode}\n🕒 Time: ${new Date().toISOString()}\n✅ Direct Cloud API OTP delivery is working!`,
        testCode,
        { preferMode, purpose: "WhatsApp Diagnostic Test", awaitWebhookReceipt: true }
      );
      if (!res.ok) {
        return json(
          {
            ok: false,
            http_status: res.http_status,
            meta_error_code: res.meta_error_code,
            meta_error_subcode: res.meta_error_subcode,
            fbtrace_id: res.fbtrace_id,
            recipient: res.recipient_exact || res.recipient,
            error: res.error || "WhatsApp test failed.",
          },
          400
        );
      }

      const targetDisplay = res.recipient_exact ? `${res.recipient_exact} (${res.recipient})` : res.recipient;
      if (preferMode === "hello_world") {
        return json({
          ok: true,
          mode: res.mode,
          wamid: res.wamid,
          delivery_confirmed: res.delivery_confirmed,
          handset_status: res.handset_status,
          recipient: targetDisplay,
          message: `📨 Sent Meta "hello_world" starter message to ${targetDisplay} (status: ${res.handset_status || "accepted"})! Open WhatsApp on ${res.recipient_exact || "that phone"} and reply "Hi" to +1 (555) 628-6019 — that immediately opens free-form Direct Text OTPs for 24 hours!`,
        });
      }

      return json({
        ok: true,
        mode: res.mode,
        wamid: res.wamid,
        api_accepted: res.api_accepted,
        delivery_confirmed: res.delivery_confirmed,
        handset_status: res.handset_status,
        warning: res.warning,
        recipient: targetDisplay,
        message: res.delivery_confirmed
          ? `✅ Confirmed Handset Delivery (${String(res.handset_status || "sent").toUpperCase()} · ${res.mode}) to ${targetDisplay}!${
              String(res.mode || "").startsWith("template_auth") ? " (Note: Meta masks Auth OTP templates on WhatsApp Web/Desktop — view on your primary mobile phone!)" : ""
            }`
          : res.warning
          ? `⚠️ ${res.warning}`
          : `Meta API Accepted (${res.mode} · wamid: ${String(res.wamid || "").slice(-10)}) to ${targetDisplay}!${
              String(res.mode || "").startsWith("template_auth") ? " Check your primary mobile phone (WhatsApp Web masks Auth OTP codes)." : ""
            }`,
      });
    }

    if (["generate", "regenerate_job", "resend_approval", "retry_upload", "delete_job"].includes(action)) {
      const canAct = (await hasRoleFeature(session, "Generate")) || (await hasRoleFeature(session, "History")) && session.user.role !== "viewer";
      if (!canAct) return json({ error: "Your role does not have video generation/modification permission." }, 403);
    }
    if (action === "generate") return json(await dispatch(body.inputs || {}, "Admin dashboard", session.user));
    if (action === "regenerate_job") return json(await regenerateJob(body, session));
    if (action === "retry_upload") return json(await retryUpload(String(body.job_id || ""), session.user));
    if (action === "resend_approval") return json(await resend(String(body.job_id || "")));
    if (action === "delete_job") {
      return json(await deleteJobAndOptionalYoutube(String(body.job_id || ""), Boolean(body.delete_from_youtube), session));
    }

    return json({ error: "Unknown action." }, 400);
  } catch (error) {
    return json({ error: safeError(error) }, 500);
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    const incomingOrigin = req.headers.get("origin");
    activeReqOrigin = isAllowedRequestOrigin(incomingOrigin)
      ? incomingOrigin!.trim().replace(/\/+$/, "")
      : primaryOrigin;
    return new Response(null, { status: 204, headers: getCorsHeaders() });
  }

  const reqStartMs = Date.now();
  const reqUrl = new URL(req.url);
  const traceSess = new EdgeTraceSession(req.headers.get("traceparent"));
  if (reqUrl.searchParams.get("webhook")) {
    traceSess.actionName = `webhook.${reqUrl.searchParams.get("webhook")}`;
  }

  return await edgeTraceStorage.run(traceSess, async () => {
    const res = await handleAdminApiRequest(req, traceSess);
    if (!traceSess.flushedManually) {
      const actLow = String(traceSess.actionName || "").toLowerCase();
      const isSelfConfigRead = actLow === "get_tracing_config" && res.status < 400;
      const isReadPoll = OTEL_READ_POLLS.has(actLow) && res.status < 400;

      const isNonSuperUser =
        Boolean(traceSess.username) &&
        Boolean(traceSess.userRole) &&
        traceSess.userRole.toLowerCase() !== "superadmin";

      // Non-superadmin users have their own isolated `lm_tracing_config:<username>` in `otel_lm-ts`,
      // so NEVER block them based on Superadmin's `_otelUiSummary` cache!
      let shouldForward = !isSelfConfigRead && (isNonSuperUser || (_otelUiSummary.enabled && _otelUiSummary.edge_enabled));
      if (shouldForward && isReadPoll) {
        const pollSec = isNonSuperUser ? 180 : Number(_otelUiSummary.poll_sample_seconds ?? 180);
        if (pollSec < 0) {
          shouldForward = false;
        } else if (pollSec > 0) {
          const sampleBucket = `${traceSess.username || "superadmin"}:${actLow}`;
          const nowTs = Date.now();
          const lastTs = _localPollSampleMap[sampleBucket] || 0;
          shouldForward = nowTs - lastTs >= pollSec * 1000;
          if (shouldForward) _localPollSampleMap[sampleBucket] = nowTs;
        }
      }

      if (shouldForward) {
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
          await traceSess.flush(res.status);
        } else if (typeof (globalThis as any).EdgeRuntime?.waitUntil === "function") {
          (globalThis as any).EdgeRuntime.waitUntil(traceSess.flush(res.status));
        } else {
          await traceSess.flush(res.status);
        }
      }
    }
    return res;
  });
});
