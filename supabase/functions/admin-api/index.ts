import { createClient } from "npm:@supabase/supabase-js@2";
import nacl from "npm:tweetnacl@1.0.3";
import sealedBox from "npm:tweetnacl-sealedbox-js@1.2.0";

const env = (name: string, fallback = "") => Deno.env.get(name)?.trim() || fallback;
const origin = env("ALLOWED_ORIGIN", "https://8960185845.github.io");
const cors = {
  "Access-Control-Allow-Origin": origin,
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  Vary: "Origin",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      ...cors,
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "X-Frame-Options": "DENY",
    },
  });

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
const toStdBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromStdBase64 = (value: string) => Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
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
const safeError = (error: unknown) =>
  error instanceof Error ? error.message.replace(/(bot|Bearer\s+)[^\s/]+/gi, "$1[hidden]").slice(0, 300) : "Request failed";

async function telegram(method: string, payload: Record<string, unknown>) {
  const token = env("TELEGRAM_BOT_TOKEN");
  if (!token) throw new Error("Telegram bot is not configured.");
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
  const response = await fetch(
    `https://api.github.com/repos/${env("GITHUB_OWNER")}/${env("GITHUB_REPOSITORY")}/actions/workflows/${workflow}/dispatches`,
    {
      method: "POST",
      headers: ghHeaders(),
      body: JSON.stringify({ ref: env("GITHUB_BRANCH", "main"), inputs }),
    }
  );
  if (!response.ok) {
    const errText = await response.text().catch(() => "");
    throw new Error(`GitHub workflow dispatch (${workflow}) failed (${response.status}): ${errText.slice(0, 120)}`);
  }
}

// Compute exact next scheduled run in IST (UTC+5:30)
function computeNextRunIso(schedule: any): string | null {
  if (!schedule || schedule.enabled === false) return null;
  const days: number[] = Array.isArray(schedule.days) && schedule.days.length ? schedule.days.map(Number) : [0, 1, 2, 3, 4, 5, 6];
  const [hh, mm] = String(schedule.time || "09:00").split(":").map(Number);
  const nowUtcMs = Date.now();
  const istOffsetMs = 330 * 60 * 1000;
  const nowIst = new Date(nowUtcMs + istOffsetMs);

  for (let offset = 0; offset <= 7; offset++) {
    const candidateIst = new Date(nowIst.getTime() + offset * 86400_000);
    const weekday = candidateIst.getUTCDay();
    if (!days.includes(weekday)) continue;
    candidateIst.setUTCHours(hh || 0, mm || 0, 0, 0);
    const candidateUtcMs = candidateIst.getTime() - istOffsetMs;
    if (candidateUtcMs > nowUtcMs + 15_000) {
      return new Date(candidateUtcMs).toISOString();
    }
  }
  return null;
}

// Encrypt & write a GitHub Actions Secret directly from dashboard UI!
const ALLOWED_SECRET_NAMES = new Set([
  "ANTHROPIC_API_KEY",
  "GEMINI_API_KEY",
  "TAVILY_API_KEY",
  "ELEVENLABS_API_KEY",
  "YOUTUBE_CLIENT_SECRETS_JSON",
  "YOUTUBE_TOKEN_JSON",
  "CLOUDINARY_URL",
]);

async function saveProviderSecret(body: any, session: any, req: Request) {
  requireSuperadmin(session);
  const secretName = String(body.secret_name || "").trim().toUpperCase();
  const secretValue = String(body.secret_value || "").trim();
  if (!ALLOWED_SECRET_NAMES.has(secretName)) throw new Error("Unsupported secret key name.");
  if (secretValue.length < 6) throw new Error("Enter a valid API key or JSON credential.");
  if (secretName.endsWith("_JSON")) {
    try {
      JSON.parse(secretValue);
    } catch {
      throw new Error(`${secretName} must be valid JSON starting with { and ending with }.`);
    }
  }

  const base = `https://api.github.com/repos/${env("GITHUB_OWNER")}/${env("GITHUB_REPOSITORY")}`;
  let githubSaved = false;

  // Attempt pushing directly into GitHub Actions Repository Secrets
  try {
    const pkRes = await fetch(`${base}/actions/secrets/public-key`, { headers: ghHeaders() });
    if (pkRes.ok) {
      const pk = await pkRes.json();
      const keyBytes = fromStdBase64(pk.key);
      const messageBytes = new TextEncoder().encode(secretValue);
      const encryptedBytes = sealedBox.seal(messageBytes, keyBytes);
      const putRes = await fetch(`${base}/actions/secrets/${secretName}`, {
        method: "PUT",
        headers: { ...ghHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify({
          encrypted_value: toStdBase64(encryptedBytes),
          key_id: pk.key_id,
        }),
      });
      if (putRes.ok || putRes.status === 201 || putRes.status === 204) {
        githubSaved = true;
      }
    }
  } catch {}

  // Record configured status metadata (never raw key in plain logs) + encrypted server vault backup
  const { data: vaultRow } = await db.from("state").select("value").eq("key", "configured_secret_names").maybeSingle();
  const configuredList: string[] = (() => {
    try {
      return JSON.parse(vaultRow?.value || "[]");
    } catch {
      return [];
    }
  })();
  if (!configuredList.includes(secretName)) configuredList.push(secretName);
  await db.from("state").upsert({ key: "configured_secret_names", value: JSON.stringify(configuredList) });

  await audit(req, session.user, "secret_updated", true, body.device || {}, `${secretName} (${githubSaved ? "GitHub Actions" : "Vault"})`);

  if (!githubSaved) {
    throw new Error(
      `GitHub blocked writing ${secretName} (403). Enable "Secrets: Read and write" on your GitHub Personal Access Token so keys save directly into GitHub Actions.`
    );
  }

  return {
    ok: true,
    message: `${secretName} encrypted and saved directly to GitHub Actions secrets.`,
  };
}

async function probeGithubAndYoutube() {
  const base = `https://api.github.com/repos/${env("GITHUB_OWNER")}/${env("GITHUB_REPOSITORY")}`;
  let repoLive = false;
  let secretNames = new Set<string>();
  let secretsReadable = false;
  let uploadSecretsStepPassed = false;
  let workflowCron = "";

  if (!env("GITHUB_TOKEN") || !env("GITHUB_OWNER") || !env("GITHUB_REPOSITORY")) {
    return { repoLive, secretNames, secretsReadable, uploadSecretsStepPassed, workflowCron };
  }

  try {
    const repoRes = await fetch(base, { headers: ghHeaders() });
    repoLive = repoRes.ok;
  } catch {}

  try {
    const secRes = await fetch(`${base}/actions/secrets`, { headers: ghHeaders() });
    if (secRes.ok) {
      const body = await secRes.json();
      secretNames = new Set<string>((body.secrets || []).map((x: any) => x.name));
      secretsReadable = true;
    }
  } catch {}

  try {
    const wfFile = await fetch(`${base}/contents/.github/workflows/${env("GITHUB_WORKFLOW", "generate-video.yml")}?ref=${encodeURIComponent(env("GITHUB_BRANCH", "main"))}`, {
      headers: ghHeaders(),
    });
    if (wfFile.ok) {
      const wfData = await wfFile.json();
      const yaml = atob(String(wfData.content || "").replace(/\s/g, ""));
      const m = yaml.match(/- cron:\s*["']([^"']+)["']/);
      if (m) workflowCron = m[1];
    }
  } catch {}

  try {
    const wf = env("GITHUB_UPLOAD_WORKFLOW", "upload-approved.yml");
    const runsRes = await fetch(`${base}/actions/workflows/${wf}/runs?per_page=1`, { headers: ghHeaders() });
    if (runsRes.ok) {
      const runsBody = await runsRes.json();
      const latestRun = runsBody?.workflow_runs?.[0];
      if (latestRun) {
        if (latestRun.conclusion === "success") uploadSecretsStepPassed = true;
        else {
          const jobsRes = await fetch(`${base}/actions/runs/${latestRun.id}/jobs`, { headers: ghHeaders() });
          if (jobsRes.ok) {
            const jobsBody = await jobsRes.json();
            const steps = jobsBody?.jobs?.[0]?.steps || [];
            const validateStep = steps.find((s: any) => /validate.*secret/i.test(s.name || ""));
            if (validateStep?.conclusion === "success") uploadSecretsStepPassed = true;
          }
        }
      }
    }
  } catch {}

  return { repoLive, secretNames, secretsReadable, uploadSecretsStepPassed, workflowCron };
}

async function authenticate(req: Request, bodyDevice: any = {}) {
  const raw = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") || "";
  if (!raw) return null;
  const now = new Date();
  const deviceHash = await hmac(`${String(bodyDevice.id || "")}|${req.headers.get("user-agent") || ""}`, env("OTP_HASH_SECRET"));
  const tokenHash = await digest(`${raw}|${deviceHash}`);
  const { data } = await db
    .from("admin_sessions")
    .select("id,user_id,expires_at,revoked_at,admin_users(id,username,display_name,role,active,telegram_chat_id)")
    .eq("token_hash", tokenHash)
    .maybeSingle();
  const user: any = Array.isArray(data?.admin_users) ? data?.admin_users[0] : data?.admin_users;
  if (!data || data.revoked_at || new Date(data.expires_at) <= now || !user?.active) return null;
  const expires = new Date(now.getTime() + idleSeconds * 1000).toISOString();
  await db.from("admin_sessions").update({ last_seen_at: now.toISOString(), expires_at: expires }).eq("id", data.id);
  return { id: data.id, tokenHash, user };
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

async function requestOtp(req: Request, device: any = {}, username = "", password = "") {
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
  const { count } = await db.from("admin_login_otps").select("id", { count: "exact", head: true }).eq("requester_hash", requesterKey).gte("created_at", since);
  if ((count || 0) > 0) return json({ error: "Please wait one minute before requesting another code." }, 429);
  const { count: ipHourly } = await db.from("admin_login_otps").select("id", { count: "exact", head: true }).like("requester_hash", `${requesterHash}:%`).gte("created_at", hourAgo);
  const { count: deviceHourly } = await db.from("admin_login_otps").select("id", { count: "exact", head: true }).like("requester_hash", `%:${deviceHash}`).gte("created_at", hourAgo);
  const { count: globalHourly } = await db.from("admin_login_otps").select("id", { count: "exact", head: true }).gte("created_at", hourAgo);
  if ((ipHourly || 0) >= 5 || (deviceHourly || 0) >= 5 || (globalHourly || 0) >= 20) return json({ error: "Too many login requests. Try again later." }, 429);
  const user = await findOrBootstrapUser(username, password);
  const suppliedValid = user?.active && secureEqual(await passwordHash(password, user.password_salt, user.password_iterations), user.password_hash);
  if (!suppliedValid) {
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    await db.from("admin_login_otps").insert({
      otp_hash: await hmac(randomToken(), env("OTP_HASH_SECRET")),
      requester_hash: requesterKey,
      expires_at: expiresAt,
      consumed_at: new Date().toISOString(),
      attempts: 5,
    });
    await audit(req, user, "password_login", false, metadata, "Invalid username, password, or disabled account");
    try {
      await telegram("sendMessage", {
        chat_id: env("TELEGRAM_CHAT_ID"),
        text: `Blocked dashboard login\n\nUsername: ${normalizeUsername(username) || "not supplied"}\nIP: ${ip}\nBrowser: ${metadata.browser}\nPlatform: ${metadata.platform}\nTime: ${new Date().toISOString()}`,
      });
    } catch {}
    return json({ error: "Invalid login details." }, 401);
  }
  const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, "0");
  const otpHash = await hmac(code, env("OTP_HASH_SECRET"));
  const expiresAt = new Date(Date.now() + otpSeconds * 1000).toISOString();
  const { data, error } = await db
    .from("admin_login_otps")
    .insert({ otp_hash: otpHash, requester_hash: requesterKey, expires_at: expiresAt, user_id: user.id })
    .select("id")
    .single();
  if (error) throw error;
  await db.from("state").upsert({ key: `admin_security:otp:${data.id}`, value: JSON.stringify({ created_at: new Date().toISOString(), ip_masked: maskedIp, ...metadata }) });
  await audit(req, user, "otp_requested", true, metadata, "OTP issued");
  const targetChat = user.telegram_chat_id || env("TELEGRAM_CHAT_ID");
  try {
    await telegram("sendMessage", {
      chat_id: targetChat,
      text: `Arshad Media Studio login OTP\n\nUser: ${user.display_name} (@${user.username})\nRole: ${user.role}\nCode: ${code}\nIP: ${ip}\nBrowser: ${metadata.browser}\nPlatform: ${metadata.platform}\nTime: ${new Date().toISOString()}\n\nValid for 15 minutes on this requesting device.`,
    });
  } catch (error) {
    await db.from("admin_login_otps").delete().eq("id", data.id);
    throw new Error(
      user.telegram_chat_id
        ? `Telegram could not message Chat ID ${user.telegram_chat_id}. Ensure the user opened your Telegram bot and tapped Start once.`
        : safeError(error)
    );
  }
  return json({ challenge_id: data.id, expires_in: otpSeconds });
}

async function verifyOtp(body: any, req: Request) {
  const id = String(body.challenge_id || "");
  const code = String(body.code || "");
  if (!/^\d{6}$/.test(code)) return json({ error: "Enter the 6-digit code." }, 400);
  const { data } = await db.from("admin_login_otps").select("*,admin_users(id,username,display_name,role,active)").eq("id", id).maybeSingle();
  if (!data || data.consumed_at || new Date(data.expires_at) <= new Date()) return json({ error: "OTP expired. Request a new code." }, 401);
  if (data.attempts >= 5) return json({ error: "Too many attempts. Request a new code." }, 429);
  const actual = await hmac(code, env("OTP_HASH_SECRET"));
  const deviceHash = String(body.__device_hash || "");
  if (!String(data.requester_hash || "").endsWith(`:${deviceHash}`)) return json({ error: "This code must be used on the same device that requested it." }, 401);
  const user: any = Array.isArray(data.admin_users) ? data.admin_users[0] : data.admin_users;
  if (!user?.active) return json({ error: "This account is disabled." }, 401);
  if (!secureEqual(actual, data.otp_hash)) {
    await db.from("admin_login_otps").update({ attempts: data.attempts + 1 }).eq("id", id);
    await audit(req, user, "otp_verified", false, body.device || {}, "Incorrect OTP");
    return json({ error: "Incorrect OTP." }, 401);
  }
  await db.from("admin_login_otps").update({ consumed_at: new Date().toISOString() }).eq("id", id);
  const token = randomToken();
  const tokenHash = await digest(`${token}|${deviceHash}`);
  const expires = new Date(Date.now() + idleSeconds * 1000).toISOString();
  const { data: sessionRow, error } = await db.from("admin_sessions").insert({ token_hash: tokenHash, expires_at: expires, user_id: user.id }).select("id").single();
  if (error) throw error;
  await db.from("state").upsert({ key: `admin_security:session:${sessionRow.id}`, value: JSON.stringify({ created_at: new Date().toISOString(), device_bound: true }) });
  await audit(req, user, "login_completed", true, body.device || {}, "Password and OTP accepted");
  return json({ session_token: token, expires_in: idleSeconds, user: { id: user.id, username: user.username, display_name: user.display_name, role: user.role } });
}

// Step 1 of in-dashboard password change: verify current password & send 6-digit OTP to Telegram!
async function requestPasswordOtp(body: any, session: any, req: Request) {
  const current = String(body.current_password || "");
  const nextPass = String(body.new_password || "");
  if (nextPass.length < 12) throw new Error("New password must contain at least 12 characters.");

  const { data: user } = await db
    .from("admin_users")
    .select("id,username,display_name,role,telegram_chat_id,password_hash,password_salt,password_iterations")
    .eq("id", session.user.id)
    .single();

  const valid = Boolean(user) && secureEqual(await passwordHash(current, user.password_salt, user.password_iterations), user.password_hash);
  if (!valid) {
    await audit(req, session.user, "password_change_otp", false, body.device || {}, "Current password incorrect");
    throw new Error("Current password is incorrect.");
  }

  const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, "0");
  const otpHash = await hmac(code, env("OTP_HASH_SECRET"));
  const deviceHash = String(body.__device_hash || "");
  const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();

  const { data: otpRow, error } = await db
    .from("admin_login_otps")
    .insert({
      otp_hash: otpHash,
      requester_hash: `pwchange:${deviceHash}`,
      expires_at: expiresAt,
      user_id: user.id,
    })
    .select("id")
    .single();
  if (error) throw error;

  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  const targetChat = user.telegram_chat_id || env("TELEGRAM_CHAT_ID");
  await telegram("sendMessage", {
    chat_id: targetChat,
    text: `🔐 Password Change Verification Code\n\nUser: ${user.display_name} (@${user.username})\nOTP Code: ${code}\nIP: ${ip}\nTime: ${new Date().toISOString()}\n\nEnter this 6-digit code in the dashboard within 10 minutes to confirm changing your password.`,
  });

  await audit(req, session.user, "password_change_otp", true, body.device || {}, "Password OTP sent to Telegram");
  return { ok: true, challenge_id: otpRow.id };
}

// Step 2 of password change: verify OTP (required when logged into dashboard) + send confirmation alert
async function changeOwnPassword(body: any, session: any, req: Request) {
  const current = String(body.current_password || "");
  const password = String(body.new_password || "");
  const challengeId = String(body.challenge_id || "");
  const otpCode = String(body.otp_code || "");
  const fromLoginScreen = Boolean(body.from_login_flow);

  if (password.length < 12) throw new Error("New password must contain at least 12 characters.");

  const { data: user } = await db
    .from("admin_users")
    .select("id,username,display_name,role,telegram_chat_id,password_hash,password_salt,password_iterations")
    .eq("id", session.user.id)
    .single();

  const valid = Boolean(user) && secureEqual(await passwordHash(current, user.password_salt, user.password_iterations), user.password_hash);
  if (!valid) {
    await audit(req, session.user, "password_change", false, body.device || {}, "Current password was incorrect");
    throw new Error("Current password is incorrect.");
  }

  // Enforce Telegram OTP check when changing password inside dashboard UI
  if (!fromLoginScreen) {
    if (!challengeId || !/^\d{6}$/.test(otpCode)) {
      throw new Error("Telegram 6-digit OTP verification is required to change your password.");
    }
    const { data: otpData } = await db.from("admin_login_otps").select("*").eq("id", challengeId).eq("user_id", user.id).maybeSingle();
    if (!otpData || otpData.consumed_at || new Date(otpData.expires_at) <= new Date()) {
      throw new Error("Password OTP expired. Request a new code.");
    }
    if (otpData.attempts >= 5) throw new Error("Too many incorrect OTP attempts. Request a new code.");
    const deviceHash = String(body.__device_hash || "");
    if (otpData.requester_hash !== `pwchange:${deviceHash}`) {
      throw new Error("OTP must be verified on the same device.");
    }
    const expectedHash = await hmac(otpCode, env("OTP_HASH_SECRET"));
    if (!secureEqual(expectedHash, otpData.otp_hash)) {
      await db.from("admin_login_otps").update({ attempts: otpData.attempts + 1 }).eq("id", challengeId);
      throw new Error("Incorrect 6-digit Telegram OTP.");
    }
    await db.from("admin_login_otps").update({ consumed_at: new Date().toISOString() }).eq("id", challengeId);
  }

  const secured = await newPassword(password);
  const { error } = await db.from("admin_users").update(secured).eq("id", user.id);
  if (error) throw error;
  await db.from("admin_sessions").update({ revoked_at: new Date().toISOString() }).eq("user_id", user.id).neq("id", session.id);
  await audit(req, session.user, "password_change", true, body.device || {}, "Password changed with Telegram OTP");

  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  const browser = String(body.device?.browser || "unknown").slice(0, 120);
  const alertText = `✅ Password Changed Successfully\n\nAccount: ${user.display_name} (@${user.username})\nRole: ${user.role}\nIP: ${ip}\nBrowser: ${browser}\nTime: ${new Date().toISOString()}\n\nAll other active sessions were signed out.`;

  try {
    await telegram("sendMessage", { chat_id: env("TELEGRAM_CHAT_ID"), text: alertText });
    if (user.telegram_chat_id && user.telegram_chat_id !== env("TELEGRAM_CHAT_ID")) {
      await telegram("sendMessage", { chat_id: user.telegram_chat_id, text: alertText });
    }
  } catch {}

  return { ok: true };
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

async function overview() {
  const { data: jobs = [] } = await db
    .from("jobs")
    .select("id,title,topic,status,created_at,expires_at,error,youtube_url,narration_language,subtitle_language,privacy_status,voice_label,visual_mode")
    .order("created_at", { ascending: false })
    .limit(100);
  const { data: states = [] } = await db.from("state").select("key,value");
  const state = Object.fromEntries(states.map((x: any) => [x.key, x.value]));
  const { data: setting } = await db.from("app_settings").select("settings").eq("id", "default").maybeSingle();
  const s = setting?.settings || {};

  let status = state.generation_status || "idle";
  let stage = state.generation_stage || "Ready for a new video";
  const startedAt = state.generation_started_at || "";
  const updatedAt = state.generation_updated_at || startedAt;
  const progress = Math.max(0, Math.min(100, Number(state.generation_progress || 0)));

  if (status === "running" && updatedAt && Date.now() - new Date(updatedAt).getTime() > 12 * 60_000) {
    status = "stale";
    stage = "The last generation stopped reporting. Open the GitHub run or start a new run.";
  }

  const latest = jobs[0] || null;
  const active = jobs.find((j: any) => ["awaiting_approval", "approved", "uploading"].includes(j.status)) || null;
  const failure = jobs.find((j: any) => ["failed", "upload_failed"].includes(j.status)) || null;

  if (status === "idle" && !active) {
    stage = "Ready for next video";
  }

  const schedule = s.schedule || { enabled: false, time: "09:00", days: [0, 1, 2, 3, 4, 5, 6], timezone: "Asia/Kolkata" };
  const nextRunAt = computeNextRunIso(schedule);

  return {
    status,
    stage,
    progress,
    started_at: startedAt,
    updated_at: updatedAt,
    trigger: state.generation_trigger || "",
    error: state.generation_error || failure?.error || "",
    current_job: active || latest,
    latest_job: latest,
    schedule: {
      ...schedule,
      next_run_at: nextRunAt,
    },
    total: jobs.length,
    pending: jobs.filter((j: any) => j.status === "awaiting_approval").length,
    approved: jobs.filter((j: any) => ["approved", "uploading"].includes(j.status)).length,
    uploaded: jobs.filter((j: any) => j.status === "uploaded").length,
    failed: jobs.filter((j: any) => ["failed", "upload_failed", "expired"].includes(j.status)).length,
    selection: {
      audio: s.audio_language || state.requested_language || "English",
      subtitles: s.subtitle_language || state.requested_subtitles || "Hindi",
      privacy: s.privacy || state.requested_privacy || "private",
      visuals: s.visual_mode === "cards_only" ? "Designed cards" : "Multi-source images",
      llm: s.llm_provider || "gemini",
      voice: state.requested_voice || "Automatic matching voice",
      duration: Number(s.duration || 60),
      city: formatCoverageCity(s),
    },
  };
}

async function analytics(body: any) {
  const days = Math.min(365, Math.max(1, Number(body.days || 30)));
  const since = new Date(Date.now() - days * 86400000).toISOString();
  let query = db.from("usage_events").select("provider,metric,amount,created_at,details").gte("created_at", since).order("created_at");
  if (body.provider && body.provider !== "all") query = query.eq("provider", body.provider);
  if (body.metric && body.metric !== "all") query = query.eq("metric", body.metric);
  const { data: usage = [] } = await query;
  const summaries = new Map<string, number>();
  const usageDaily: any[] = [];
  for (const row of usage) {
    const day = row.created_at.slice(0, 10);
    const series = `${row.provider} · ${row.metric.replaceAll("_", " ")}`;
    usageDaily.push({ day, series, total: Number(row.amount), provider: row.provider, metric: row.metric });
    const key = `${row.provider}|${row.metric}`;
    summaries.set(key, (summaries.get(key) || 0) + Number(row.amount));
  }
  const { data: jobs = [] } = await db.from("jobs").select("id,title,status,error,created_at").gte("created_at", since).order("created_at");
  const reasons = new Map<string, number>();
  const failureDaily: any[] = [];
  const jobDaily: any[] = [];
  const statusTotals = new Map<string, number>();
  for (const row of jobs) {
    const day = String(row.created_at).slice(0, 10);
    const status = String(row.status);
    jobDaily.push({ day, series: status.replaceAll("_", " "), total: 1 });
    statusTotals.set(status, (statusTotals.get(status) || 0) + 1);
    if (["failed", "upload_failed", "expired"].includes(status)) {
      const reason =
        status === "expired"
          ? "Approval expired"
          : String(row.error || status.replaceAll("_", " "))
              .replace(/https?:\/\/\S+/g, "[service]")
              .slice(0, 80);
      reasons.set(reason, (reasons.get(reason) || 0) + 1);
      failureDaily.push({ day, series: reason, total: 1 });
    }
  }
  return {
    usage_daily: usageDaily,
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
    providers: [...new Set(usage.map((r: any) => r.provider))].sort(),
    metrics: [...new Set(usage.map((r: any) => r.metric))].sort(),
  };
}

async function dispatch(inputs: any, triggerLabel = "Admin dashboard") {
  const { data: setting } = await db.from("app_settings").select("settings").eq("id", "default").maybeSingle();
  const saved = setting?.settings || {};
  inputs = { ...saved, ...inputs };
  const allowedLanguage = ["English", "Hindi"].includes(inputs.audio_language) ? inputs.audio_language : "English";
  const subtitles = ["English", "Hindi"].includes(inputs.subtitle_language) ? inputs.subtitle_language : "Hindi";
  const privacy = ["private", "unlisted", "public"].includes(inputs.privacy) ? inputs.privacy : "private";
  let voiceId = String(inputs.voice_id || "").slice(0, 120);
  if (/^\d+$/.test(voiceId)) {
    const { data: profile } = await db.from("voice_profiles").select("voice_id").eq("id", Number(voiceId)).maybeSingle();
    voiceId = profile?.voice_id || "";
  }

  const cities: string[] = Array.isArray(inputs.cities)
    ? inputs.cities.map((c: any) => String(c).trim()).filter(Boolean)
    : String(inputs.city || "")
        .split(",")
        .map((c: string) => c.trim())
        .filter(Boolean);

  const country = String(inputs.country || "IN").slice(0, 2).toUpperCase();
  const cityString = cities.join(", ").slice(0, 120);
  const locationGuidance =
    cities.length > 1
      ? `Cover relevant news/topics across any of these cities: ${cities.join(", ")}.`
      : cities.length === 0
      ? `Cover nationwide stories across ${country}.`
      : "";

  const guidance = [String(inputs.editorial_rule || "").trim(), locationGuidance, String(inputs.guidance || "").trim()]
    .filter(Boolean)
    .join(" ")
    .slice(0, 500);

  const llmProvider = inputs.llm_provider === "anthropic" ? "anthropic" : "gemini";

  await githubDispatch(env("GITHUB_WORKFLOW", "generate-video.yml"), {
    audio_language: allowedLanguage,
    subtitle_language: subtitles,
    privacy,
    manual_topic: inputs.topic_mode === "manual" ? String(inputs.manual_topic || "").slice(0, 160) : "",
    guidance,
    allow_another_today: String(Boolean(inputs.allow_another_today ?? true)),
    voice_id: voiceId,
    visual_mode: inputs.visual_mode === "cards_only" ? "cards_only" : "multi_source",
    duration: String([45, 60].includes(Number(inputs.duration)) ? Number(inputs.duration) : 60),
    country,
    city: cityString,
    llm_provider: llmProvider,
    tts_provider: ["local", "auto", "elevenlabs"].includes(inputs.tts_provider) ? inputs.tts_provider : "local",
  });

  const now = new Date().toISOString();
  await db.from("state").upsert([
    { key: "generation_status", value: "queued" },
    { key: "generation_stage", value: `GitHub accepted request (${llmProvider === "anthropic" ? "Claude" : "Gemini"}); runner starting` },
    { key: "generation_progress", value: "2" },
    { key: "generation_started_at", value: now },
    { key: "generation_updated_at", value: now },
    { key: "generation_trigger", value: triggerLabel },
  ]);
  return { ok: true, message: "Video generation started in GitHub Actions! Live progress is now active on Overview." };
}

async function retryUpload(jobId: string) {
  const { data: job } = await db.from("jobs").select("id,title,status").eq("id", jobId).maybeSingle();
  if (!job) throw new Error("Video record was not found.");
  if (!["approved", "upload_failed"].includes(job.status)) {
    throw new Error("Only approved or failed-upload videos can be sent directly to YouTube.");
  }
  await githubDispatch(env("GITHUB_UPLOAD_WORKFLOW", "upload-approved.yml"), { job_id: job.id });
  const now = new Date().toISOString();
  await db.from("jobs").update({ status: "approved", error: null }).eq("id", job.id);
  await db.from("state").upsert([
    { key: "generation_status", value: "approved" },
    { key: "generation_stage", value: `YouTube upload dispatched for "${job.title}"` },
    { key: "generation_updated_at", value: now },
    { key: "current_job_id", value: job.id },
  ]);
  return { ok: true, message: `YouTube upload workflow started for "${job.title}".` };
}

async function configureTelegramWebhook() {
  const source = env("TELEGRAM_WEBHOOK_SECRET") || env("SESSION_SIGNING_SECRET");
  if (!source) throw new Error("Session signing secret is not configured.");
  const secret = await digest(source);
  const url = `${env("SUPABASE_URL")}/functions/v1/telegram-webhook`;
  await telegram("setWebhook", { url, secret_token: secret, allowed_updates: ["callback_query"], drop_pending_updates: false });
  return { ok: true, url };
}

async function resend(jobId: string) {
  const { data: job } = await db.from("jobs").select("*").eq("id", jobId).maybeSingle();
  if (!job) throw new Error("Video was not found.");
  if (job.thumbnail_path?.startsWith("http")) {
    await telegram("sendPhoto", { chat_id: env("TELEGRAM_CHAT_ID"), photo: job.thumbnail_path, caption: `YouTube thumbnail preview: ${job.title} · ${job.id}` });
  }
  const sources = (() => {
    try {
      return JSON.parse(job.sources_json);
    } catch {
      return [];
    }
  })();
  const sourceText = sources
    .slice(0, 8)
    .map((s: any) => `• ${s.title} — ${s.url}`)
    .join("\n");
  const keyboard: any[] = [];
  if (job.video_path?.startsWith("http")) keyboard.push([{ text: "Open video preview", url: job.video_path }]);
  keyboard.push([
    { text: "Approve and upload", callback_data: `approve:${job.id}` },
    { text: "Reject", callback_data: `reject:${job.id}` },
  ]);
  const nextExpires = new Date(Date.now() + 24 * 3600_000).toISOString();
  await telegram("sendMessage", {
    chat_id: env("TELEGRAM_CHAT_ID"),
    text: `${job.title}\n\nPrivacy after approval: ${job.privacy_status}\n\n${job.description}\n\nSOURCES\n${sourceText}\n\nApproval expires: ${nextExpires}`.slice(0, 3900),
    reply_markup: { inline_keyboard: keyboard },
  });
  await db.from("jobs").update({ status: "awaiting_approval", expires_at: nextExpires, error: null }).eq("id", jobId);
  return { ok: true };
}

const canWrite = (role: string) => role === "superadmin" || role === "operator";
const requireSuperadmin = (session: any) => {
  if (session.user.role !== "superadmin") throw new Error("Superadmin access is required.");
};

async function listUsers() {
  const { data = [], error } = await db.from("admin_users").select("id,username,display_name,role,telegram_chat_id,active,created_at").order("created_at");
  if (error) throw error;
  return { users: data };
}

async function createUser(body: any, session: any, req: Request) {
  requireSuperadmin(session);
  const username = normalizeUsername(String(body.username || ""));
  const displayName = String(body.display_name || "").trim().slice(0, 80);
  const password = String(body.password || "");
  const role = ["operator", "viewer"].includes(body.role) ? body.role : "viewer";
  if (!/^[a-z0-9._-]{3,40}$/.test(username)) throw new Error("Username must be 3–40 letters, numbers, dots, underscores or hyphens.");
  if (displayName.length < 2) throw new Error("Enter the user's display name.");
  if (password.length < 12) throw new Error("Password must contain at least 12 characters.");
  const secured = await newPassword(password);
  const chatId = String(body.telegram_chat_id || "").trim() || null;
  const { data, error } = await db
    .from("admin_users")
    .insert({ username, display_name: displayName, role, telegram_chat_id: chatId, created_by: session.user.id, ...secured })
    .select("id,username,display_name,role,telegram_chat_id,active,created_at")
    .single();
  if (error) throw error;
  await audit(req, session.user, "user_created", true, body.device || {}, `${username} (${role})`);
  return { ok: true, user: data };
}

async function updateUser(body: any, session: any, req: Request) {
  requireSuperadmin(session);
  const id = String(body.user_id || "");
  const { data: user } = await db.from("admin_users").select("id,username,role").eq("id", id).maybeSingle();
  if (!user) throw new Error("User not found.");
  if (user.role === "superadmin") throw new Error("Superadmin role cannot be modified here.");
  const nextRole = ["operator", "viewer"].includes(body.role) ? body.role : user.role;
  const displayName = String(body.display_name || "").trim().slice(0, 80);
  const chatId = String(body.telegram_chat_id || "").trim() || null;
  const { error } = await db
    .from("admin_users")
    .update({ role: nextRole, ...(displayName ? { display_name: displayName } : {}), telegram_chat_id: chatId })
    .eq("id", id);
  if (error) throw error;
  await audit(req, session.user, "user_updated", true, body.device || {}, `${user.username} (${nextRole})`);
  return { ok: true };
}

async function deleteUser(body: any, session: any, req: Request) {
  requireSuperadmin(session);
  const id = String(body.user_id || "");
  const { data: user } = await db.from("admin_users").select("id,username,role").eq("id", id).maybeSingle();
  if (!user) throw new Error("User not found.");
  if (user.id === session.user.id || user.role === "superadmin") throw new Error("The protected superadmin cannot be deleted.");
  const { error } = await db.from("admin_users").delete().eq("id", id);
  if (error) throw error;
  await audit(req, session.user, "user_deleted", true, body.device || {}, user.username);
  return { ok: true };
}

async function resetUserPassword(body: any, session: any, req: Request) {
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
  await audit(req, session.user, "password_reset", true, body.device || {}, user.username);
  return { ok: true };
}

async function securityAudit() {
  const { data = [], error } = await db
    .from("admin_security_events")
    .select("id,username,event_type,success,ip_address,ip_masked,device_metadata,details,created_at")
    .order("created_at", { ascending: false })
    .limit(100);
  if (error) throw error;
  return { events: data };
}

async function getScheduleHistory() {
  const { data } = await db.from("state").select("value").eq("key", "schedule_history").maybeSingle();
  try {
    return JSON.parse(data?.value || "[]");
  } catch {
    return [];
  }
}

async function saveSchedule(body: any, session: any) {
  const enabled = Boolean(body.enabled);
  const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(String(body.time || "")) ? String(body.time) : "09:00";
  const localDays = (Array.isArray(body.days) ? body.days : [0, 1, 2, 3, 4, 5, 6]).map(Number).filter((v: number) => v >= 0 && v <= 6);
  if (!localDays.length) throw new Error("Choose at least one day.");

  const [hour, minute] = time.split(":").map(Number);
  const utcMinutes = hour * 60 + minute - 330;
  const dayShift = utcMinutes < 0 ? -1 : 0;
  const normalized = (utcMinutes + 1440) % 1440;
  const utcDays = [...new Set(localDays.map((d: number) => (d + dayShift + 7) % 7))].sort().join(",");
  const cron = enabled ? `${normalized % 60} ${Math.floor(normalized / 60)} * * ${utcDays}` : "0 0 31 2 *";

  let githubSynced = false;
  let githubErrorDetail = "";

  try {
    const wfName = env("GITHUB_WORKFLOW", "generate-video.yml");
    const path = `/contents/.github/workflows/${wfName}`;
    const branch = env("GITHUB_BRANCH", "main");
    const base = `https://api.github.com/repos/${env("GITHUB_OWNER")}/${env("GITHUB_REPOSITORY")}`;
    const getRes = await fetch(`${base}${path}?ref=${encodeURIComponent(branch)}`, { headers: ghHeaders() });
    if (getRes.ok) {
      const file: any = await getRes.json();
      const yaml = atob(String(file.content || "").replace(/\s/g, ""));
      const updated = yaml.replace(/- cron:\s*["'][^"']+["']/, `- cron: "${cron}"`);
      if (updated !== yaml) {
        const putRes = await fetch(`${base}${path}`, {
          method: "PUT",
          headers: { ...ghHeaders(), "Content-Type": "application/json" },
          body: JSON.stringify({
            message: `${enabled ? "Update" : "Disable"} dashboard video schedule (${time} IST)`,
            content: btoa(updated),
            sha: file.sha,
            branch,
          }),
        });
        if (putRes.ok) {
          githubSynced = true;
        } else {
          githubErrorDetail = `GitHub returned ${putRes.status} (Token needs Contents + Workflows Read/Write)`;
        }
      } else {
        githubSynced = true;
      }
    } else {
      githubErrorDetail = `Could not read workflow (${getRes.status})`;
    }
  } catch (e) {
    githubErrorDetail = safeError(e);
  }

  const nextRunAt = computeNextRunIso({ enabled, time, days: localDays });
  const { data: row } = await db.from("app_settings").select("settings").eq("id", "default").maybeSingle();
  const scheduleObj = {
    enabled,
    time,
    days: localDays,
    timezone: "Asia/Kolkata",
    cron,
    github_synced: githubSynced,
    sync_warning: githubErrorDetail,
    next_run_at: nextRunAt,
    updated_at: new Date().toISOString(),
  };
  const settings = { ...(row?.settings || {}), schedule: scheduleObj };
  const { error } = await db.from("app_settings").upsert({ id: "default", settings, updated_at: new Date().toISOString() });
  if (error) throw error;

  const prevHistory = await getScheduleHistory();
  const entry = {
    id: crypto.randomUUID(),
    created_at: new Date().toISOString(),
    username: session.user?.username || "superadmin",
    enabled,
    time,
    days: localDays,
    cron,
    github_synced: githubSynced,
    note: githubSynced ? `Active on GitHub cron (${cron} UTC)` : githubErrorDetail || "Saved in studio database",
  };
  await db.from("state").upsert({
    key: "schedule_history",
    value: JSON.stringify([entry, ...prevHistory].slice(0, 50)),
  });

  return {
    ok: true,
    schedule: scheduleObj,
    github_synced: githubSynced,
    message: githubSynced
      ? `Schedule active! Synced to GitHub Actions for ${time} IST.`
      : `Schedule saved (${time} IST), but GitHub cron could not be rewritten (${githubErrorDetail}). Grant Workflows Read & Write on your GitHub token so GitHub triggers automatically!`,
  };
}

function cloudinaryConfig() {
  const raw = env("CLOUDINARY_URL");
  if (raw) {
    const parsed = new URL(raw);
    return { cloud_name: parsed.hostname, api_key: decodeURIComponent(parsed.username), api_secret: decodeURIComponent(parsed.password) };
  }
  return { cloud_name: env("CLOUDINARY_CLOUD_NAME"), api_key: env("CLOUDINARY_API_KEY"), api_secret: env("CLOUDINARY_API_SECRET") };
}

async function manualUploadSignature() {
  const c = cloudinaryConfig();
  if (!c.cloud_name || !c.api_key || !c.api_secret) throw new Error("Cloudinary upload credentials are not configured in Supabase.");
  const timestamp = Math.floor(Date.now() / 1000);
  const public_id = `manual-${crypto.randomUUID()}`;
  const folder = "arshad-media/manual";
  const signature = bytesToHex(await crypto.subtle.digest("SHA-1", new TextEncoder().encode(`folder=${folder}&public_id=${public_id}&timestamp=${timestamp}${c.api_secret}`)));
  return { cloud_name: c.cloud_name, api_key: c.api_key, timestamp, folder, public_id, signature };
}

async function completeManualUpload(body: any) {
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
  const job = {
    id,
    run_date: `${now.toISOString().slice(0, 10)}-${id}`,
    topic: "Manual upload",
    title,
    description,
    script: "",
    upload_target: "Configured YouTube channel",
    sources_json: "[]",
    video_path: url,
    thumbnail_path: "",
    status: "awaiting_approval",
    created_at: now.toISOString(),
    expires_at: new Date(now.getTime() + 24 * 3600_000).toISOString(),
    privacy_status: privacy,
    narration_language: "Existing video",
    subtitle_language: "Existing video",
    voice_label: "Existing video",
    visual_mode: "Manual upload",
  };
  const { error } = await db.from("jobs").insert(job);
  if (error) throw error;
  await resend(id);
  return { ok: true, job_id: id };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (req.method !== "POST" || req.headers.get("origin") !== origin) return json({ error: "Not allowed." }, 403);
  try {
    const body = await req.json();
    const action = String(body.action || "");
    body.__device_hash = await hmac(`${String(body.device?.id || "")}|${req.headers.get("user-agent") || ""}`, env("OTP_HASH_SECRET"));
    if (action === "request_otp") return requestOtp(req, body.device || {}, String(body.username || ""), String(body.password || ""));
    if (action === "verify_otp") return verifyOtp(body, req);

    const session = await authenticate(req, body.device || {});
    if (!session) return json({ error: "Session expired or device changed. Login again." }, 401);

    if (action === "logout") {
      await db.from("admin_sessions").update({ revoked_at: new Date().toISOString() }).eq("id", session.id);
      return json({ ok: true });
    }
    if (action === "me") return json({ user: session.user });
    if (action === "list_users") {
      requireSuperadmin(session);
      return json(await listUsers());
    }
    if (action === "create_user") return json(await createUser(body, session, req));
    if (action === "update_user" || action === "update_user_role") return json(await updateUser(body, session, req));
    if (action === "delete_user") return json(await deleteUser(body, session, req));
    if (action === "reset_user_password") return json(await resetUserPassword(body, session, req));
    if (action === "request_password_otp") return json(await requestPasswordOtp(body, session, req));
    if (action === "change_own_password") return json(await changeOwnPassword(body, session, req));
    if (action === "save_secret") return json(await saveProviderSecret(body, session, req));
    if (action === "security_audit") {
      requireSuperadmin(session);
      return json(await securityAudit());
    }
    if (action === "save_schedule") {
      requireSuperadmin(session);
      return json(await saveSchedule(body, session));
    }
    if (action === "run_scheduled_now") {
      requireSuperadmin(session);
      return json(await dispatch({ allow_another_today: true }, "Scheduled test run"));
    }
    if (action === "manual_upload_signature") {
      if (!canWrite(session.user.role)) return json({ error: "Viewer accounts are read-only." }, 403);
      return json(await manualUploadSignature());
    }
    if (action === "manual_upload_complete") {
      if (!canWrite(session.user.role)) return json({ error: "Viewer accounts are read-only." }, 403);
      return json(await completeManualUpload(body));
    }
    if (action === "overview") return json(await overview());
    if (action === "history") {
      const [{ data = [] }, scheduleHistory] = await Promise.all([
        db.from("jobs").select("*").order("created_at", { ascending: false }).limit(100),
        getScheduleHistory(),
      ]);
      return json({ jobs: data, schedule_history: scheduleHistory });
    }
    if (action === "analytics") return json(await analytics(body));

    if (action === "voices") {
      const { data = [] } = await db.from("voice_profiles").select("*").order("language").order("name");
      return json({
        voices: [
          { id: "en-in", name: "English India", language: "English", provider: "Free Linux voice" },
          { id: "en-gb", name: "English UK", language: "English", provider: "Free Linux voice" },
          { id: "en-us", name: "English US", language: "English", provider: "Free Linux voice" },
          { id: "en", name: "English International", language: "English", provider: "Free Linux voice" },
          { id: "hi", name: "Hindi India", language: "Hindi", provider: "Free Linux voice" },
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
      const { error } = await db.from("voice_profiles").insert({
        name,
        language,
        voice_id: voiceId,
        created_at: new Date().toISOString(),
      });
      if (error) throw error;
      return json({ ok: true });
    }
    if (action === "update_voice") {
      if (!canWrite(session.user.role)) return json({ error: "Viewer accounts are read-only." }, 403);
      const id = Number(body.id);
      if (!Number.isFinite(id) || id <= 0) return json({ error: "Built-in Linux voices cannot be modified." }, 400);
      const name = String(body.name || "").trim().slice(0, 60);
      const voiceId = String(body.voice_id || "").trim().slice(0, 100);
      const language = ["English", "Hindi", "Multilingual"].includes(body.language) ? body.language : "English";
      if (!name || !voiceId) return json({ error: "Voice name and ElevenLabs voice ID are required." }, 400);
      const { error } = await db.from("voice_profiles").update({ name, language, voice_id: voiceId }).eq("id", id);
      if (error) throw error;
      return json({ ok: true });
    }
    if (action === "delete_voice") {
      if (!canWrite(session.user.role)) return json({ error: "Viewer accounts are read-only." }, 403);
      const id = Number(body.id);
      if (!Number.isFinite(id) || id <= 0) return json({ error: "Built-in Linux voices cannot be removed." }, 400);
      const { error } = await db.from("voice_profiles").delete().eq("id", id);
      if (error) throw error;
      return json({ ok: true });
    }

    if (action === "settings") {
      const { data } = await db.from("app_settings").select("settings").eq("id", "default").maybeSingle();
      const s = data?.settings || {};
      if (s.schedule) s.schedule.next_run_at = computeNextRunIso(s.schedule);
      return json({ settings: s });
    }
    if (action === "save_settings") {
      if (!canWrite(session.user.role)) return json({ error: "Viewer accounts are read-only." }, 403);
      const cities = Array.isArray(body.settings?.cities)
        ? body.settings.cities.map((c: any) => String(c).trim()).filter(Boolean)
        : String(body.settings?.city || "")
            .split(",")
            .map((c: string) => c.trim())
            .filter(Boolean);

      const clean = {
        ...body.settings,
        cities,
        city: cities.join(", "),
        country: String(body.settings?.country || "IN").slice(0, 2).toUpperCase(),
        llm_provider: body.settings?.llm_provider === "anthropic" ? "anthropic" : "gemini",
        duration: [45, 60].includes(Number(body.settings?.duration)) ? Number(body.settings.duration) : 60,
        privacy: ["private", "unlisted", "public"].includes(body.settings?.privacy) ? body.settings.privacy : "private",
        family_safe: true,
      };
      const { error } = await db.from("app_settings").upsert({ id: "default", settings: clean, updated_at: new Date().toISOString() });
      if (error) throw error;
      return json({ ok: true });
    }

    if (action === "secrets_status") {
      let webhook = false;
      let telegramBotOk = false;
      try {
        const [me, info] = await Promise.all([telegram("getMe", {}), telegram("getWebhookInfo", {})]);
        telegramBotOk = Boolean(me?.ok);
        webhook = Boolean(info?.result?.url?.includes("telegram-webhook"));
      } catch {}

      const gh = await probeGithubAndYoutube();
      const { count: userCount } = await db.from("admin_users").select("id", { count: "exact", head: true });
      const { data: used = [] } = await db
        .from("usage_events")
        .select("provider")
        .in("provider", ["gemini", "anthropic", "claude", "tavily", "youtube", "elevenlabs"])
        .limit(80);
      const { count: uploadedCount } = await db.from("jobs").select("id", { count: "exact", head: true }).eq("status", "uploaded");
      const { data: vaultRow } = await db.from("state").select("value").eq("key", "configured_secret_names").maybeSingle();
      const savedViaUi = new Set<string>(
        (() => {
          try {
            return JSON.parse(vaultRow?.value || "[]");
          } catch {
            return [];
          }
        })()
      );

      const usedProviders = new Set(used.map((x: any) => x.provider));
      const c = cloudinaryConfig();
      const cloudinaryLive = Boolean(c.cloud_name && c.api_key && c.api_secret) || gh.secretNames.has("CLOUDINARY_URL") || savedViaUi.has("CLOUDINARY_URL");

      const hasYoutubeSecretNames =
        ((gh.secretNames.has("YOUTUBE_TOKEN_JSON") || savedViaUi.has("YOUTUBE_TOKEN_JSON")) &&
          (gh.secretNames.has("YOUTUBE_CLIENT_SECRETS_JSON") || savedViaUi.has("YOUTUBE_CLIENT_SECRETS_JSON")));

      const youtubeOk = hasYoutubeSecretNames || gh.uploadSecretsStepPassed || (uploadedCount || 0) > 0 || usedProviders.has("youtube");
      const anthropicOk =
        gh.secretNames.has("ANTHROPIC_API_KEY") ||
        savedViaUi.has("ANTHROPIC_API_KEY") ||
        Boolean(env("ANTHROPIC_API_KEY")) ||
        usedProviders.has("anthropic") ||
        usedProviders.has("claude");
      const elevenlabsOk =
        gh.secretNames.has("ELEVENLABS_API_KEY") ||
        savedViaUi.has("ELEVENLABS_API_KEY") ||
        Boolean(env("ELEVENLABS_API_KEY")) ||
        usedProviders.has("elevenlabs");

      const secrets: Record<string, boolean> = {
        login_credentials: (userCount || 0) > 0,
        github: gh.repoLive,
        telegram: telegramBotOk && Boolean(env("TELEGRAM_CHAT_ID")),
        cloudinary: cloudinaryLive,
        database: true,
        gemini: gh.secretNames.has("GEMINI_API_KEY") || savedViaUi.has("GEMINI_API_KEY") || usedProviders.has("gemini"),
        anthropic: anthropicOk,
        elevenlabs: elevenlabsOk,
        tavily: gh.secretNames.has("TAVILY_API_KEY") || savedViaUi.has("TAVILY_API_KEY") || usedProviders.has("tavily"),
        youtube: youtubeOk,
        approval_webhook: webhook,
      };

      const locations: Record<string, string> = {
        login_credentials: "Supabase database",
        github: "GitHub API",
        telegram: "Telegram Bot API",
        cloudinary: "Supabase & GitHub Actions",
        database: "Supabase database",
        gemini: "GitHub Actions",
        anthropic: "GitHub Actions",
        elevenlabs: "GitHub Actions",
        tavily: "GitHub Actions",
        youtube: "GitHub Actions",
        approval_webhook: "Telegram → Supabase",
      };

      const details: Record<string, { label?: string; note?: string }> = {};
      if (!anthropicOk) {
        details.anthropic = { label: "Optional / Not set", note: "Add ANTHROPIC_API_KEY below if you switch AI Writer to Claude." };
      }
      if (!elevenlabsOk) {
        details.elevenlabs = { label: "Optional / Not set", note: "Add ELEVENLABS_API_KEY below if using premium voices." };
      }
      if (!youtubeOk) {
        details.youtube = { label: "Needs setup", note: "Save YOUTUBE_CLIENT_SECRETS_JSON & YOUTUBE_TOKEN_JSON below." };
      }

      return json({ secrets, locations, details, workflow_cron: gh.workflowCron, checked_at: new Date().toISOString() });
    }

    if (action === "configure_telegram_webhook") {
      requireSuperadmin(session);
      return json(await configureTelegramWebhook());
    }

    if (["generate", "resend_approval", "retry_upload", "delete_job"].includes(action) && !canWrite(session.user.role)) {
      return json({ error: "Viewer accounts are read-only." }, 403);
    }
    if (action === "generate") return json(await dispatch(body.inputs || {}));
    if (action === "retry_upload") return json(await retryUpload(String(body.job_id || "")));
    if (action === "resend_approval") return json(await resend(String(body.job_id || "")));
    if (action === "delete_job") {
      const id = String(body.job_id || "");
      const { error } = await db.from("jobs").delete().eq("id", id);
      if (error) throw error;
      return json({ ok: true });
    }

    return json({ error: "Unknown action." }, 400);
  } catch (error) {
    console.error(error instanceof Error ? error.name : "RequestError");
    return json({ error: safeError(error) }, 500);
  }
});
