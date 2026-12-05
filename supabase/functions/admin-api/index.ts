import { createClient } from "npm:@supabase/supabase-js@2";
import sodium from "npm:libsodium-wrappers";

const env = (name: string, fallback = "") => Deno.env.get(name)?.trim() || fallback;
const origin = env("ALLOWED_ORIGIN", "https://8960185845.github.io");
const cors = {
  "Access-Control-Allow-Origin": origin,
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-cron-secret",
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

const ALLOWED_DURATIONS = [20, 30, 45, 60];
const normalizeDuration = (val: unknown, fallback = 45) => {
  const n = Number(val);
  return ALLOWED_DURATIONS.includes(n) ? n : fallback;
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
const safeError = (error: unknown) =>
  error instanceof Error ? error.message.replace(/(bot|Bearer\s+)[^\s/]+/gi, "$1[hidden]").slice(0, 300) : "Request failed";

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
    throw new Error(`GitHub workflow dispatch (${workflow}) failed (${response.status}): ${errText.slice(0, 140)}`);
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

// Obtain Google OAuth2 access token for YouTube Data API v3 (sync & delete)
async function getYoutubeAccessToken(): Promise<string> {
  const stored = await getStoredApiKeys();
  const rawTokenJson = stored.YOUTUBE_TOKEN_JSON || env("YOUTUBE_TOKEN_JSON");
  const rawClientJson = stored.YOUTUBE_CLIENT_SECRETS_JSON || env("YOUTUBE_CLIENT_SECRETS_JSON");

  if (!rawTokenJson) {
    throw new Error(
      "Add YOUTUBE_TOKEN_JSON (and YOUTUBE_CLIENT_SECRETS_JSON) in Studio → Secrets (+ Add API) once to enable YouTube channel sync & video deletion."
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
    throw new Error(`YouTube OAuth token refresh failed (${tokenRes.status}): ${tErr.slice(0, 120)}`);
  }
  const refreshed = await tokenRes.json();
  return String(refreshed.access_token);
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

async function deleteJobAndOptionalYoutube(jobId: string, deleteFromYoutube = false) {
  const { data: job } = await db.from("jobs").select("id,title,youtube_url,status").eq("id", jobId).maybeSingle();
  if (!job) throw new Error("Video record not found.");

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

  const { error } = await db.from("jobs").delete().eq("id", jobId);
  if (error) throw error;

  return {
    ok: true,
    youtube_deleted: youtubeDeleted,
    message: youtubeDeleted
      ? `Deleted "${job.title}" from YouTube AND Dashboard History.`
      : `Deleted "${job.title}" from Dashboard History.`,
  };
}

async function clearFailedJobs() {
  const { data: rows = [] } = await db
    .from("jobs")
    .select("id")
    .in("status", ["failed", "upload_failed", "rejected", "expired"]);
  if (rows.length > 0) {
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
  return { ok: true, deleted: rows.length, message: `Cleared ${rows.length} failed job record(s).` };
}

// Exact-minute scheduler invoked by Supabase pg_cron every minute (bypasses GitHub cron lag completely)
async function handleCronTick() {
  const { data: setting } = await db.from("app_settings").select("settings").eq("id", "default").maybeSingle();
  const s = setting?.settings || {};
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

  const useManualTopic = sched?.topic_mode === "manual" && String(sched?.manual_topic || "").trim().length > 0;
  const res = await dispatch(
    {
      topic_mode: useManualTopic ? "manual" : "auto",
      manual_topic: useManualTopic ? String(sched.manual_topic).trim() : "",
      audio_language: sched.audio_language || s.audio_language || "English",
      subtitle_language: sched.subtitle_language || s.subtitle_language || "Hindi",
      voice_id: sched.voice_id ?? s.voice_id ?? "",
      duration: sched.duration || s.duration || 45,
      privacy: sched.privacy || s.privacy || "private",
      llm_provider: sched.llm_provider || s.llm_provider || "groq",
      llm_model: sched.llm_model || "",
      visual_mode: sched.visual_mode || s.visual_mode || "multi_source",
      ai_savings_percent: sched.ai_savings_percent ?? s.ai_savings_percent ?? 0,
      allow_another_today: true,
    },
    "Scheduled daily run"
  );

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
    note: `Triggered scheduled video (${sched.audio_language || s.audio_language || "English"} audio · ${sched.subtitle_language || s.subtitle_language || "Hindi"} subtitles)`,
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

async function syncGithubSecret(secretName: string, secretValue: string) {
  const owner = env("GITHUB_OWNER");
  const repo = env("GITHUB_REPOSITORY");
  const token = env("GITHUB_TOKEN");
  if (!owner || !repo || !token) return { ok: false, reason: "GitHub token/repo not configured" };

  const base = `https://api.github.com/repos/${owner}/${repo}/actions/secrets`;
  const keyRes = await fetch(`${base}/public-key`, { headers: ghHeaders() });
  if (!keyRes.ok) return { ok: false, reason: `Public key fetch failed (${keyRes.status})` };
  const { key, key_id } = await keyRes.json();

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

async function saveProviderKeys(body: any, session: any, req: Request) {
  requireSuperadmin(session);
  const current = await getStoredApiKeys();
  const updatedNames: string[] = [];
  const githubSynced: string[] = [];
  const githubFailed: string[] = [];
  const wantGithubSync = Boolean(body.sync_github_secrets || body.update_github_secrets);

  for (const [rawKey, rawVal] of Object.entries(body.keys || {})) {
    const key = String(rawKey).trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9_]{2,63}$/.test(key) || typeof rawVal !== "string") continue;
    const trimmed = rawVal.trim();
    if (trimmed === "__CLEAR__") {
      delete current[key];
      updatedNames.push(`${key} (removed)`);
    } else if (trimmed.length > 0) {
      current[key] = trimmed;
      updatedNames.push(key);
      if (wantGithubSync) {
        const res = await syncGithubSecret(key, trimmed);
        if (res.ok) githubSynced.push(key);
        else githubFailed.push(`${key}: ${res.reason}`);
      }
    }
  }

  if (!updatedNames.length) throw new Error("Enter at least one API key value to save.");

  await db.from("state").upsert({
    key: "admin_provider_keys",
    value: JSON.stringify(current),
  });

  await audit(req, session.user, "api_keys_updated", true, body.device || {}, updatedNames.join(", "));
  return {
    ok: true,
    configured: Object.keys(current),
    github_synced: githubSynced,
    message: githubFailed.length
      ? `Saved in Studio (${updatedNames.join(", ")}), but GitHub sync failed: ${githubFailed.join("; ")}`
      : githubSynced.length
      ? `Saved & synced to GitHub Secrets (${githubSynced.join(", ")}).`
      : `Saved server-side credentials (${updatedNames.join(", ")}).`,
  };
}

async function fetchLiveHeadlines(cities: string[], country: string, topicHint = ""): Promise<string[]> {
  try {
    let url = "";
    const geo = (country || "IN").toUpperCase();
    if (topicHint.trim()) {
      const q = encodeURIComponent(`${topicHint.trim()} ${cities.slice(0, 2).join(" ")} when:3d`.trim());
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
  const [{ data: setting }, storedKeys] = await Promise.all([
    db.from("app_settings").select("settings").eq("id", "default").maybeSingle(),
    getStoredApiKeys(),
  ]);
  const s = setting?.settings || {};
  const provider = String(body.llm_provider || s.llm_provider || "groq").toLowerCase();

  const storyBackground = String(body.story_background || "").trim().slice(0, 1200);
  const editorialSeed = String(body.editorial_seed || "").trim().slice(0, 500);
  const rawCities: string[] = Array.isArray(body.cities)
    ? body.cities.filter(Boolean)
    : Array.isArray(s.cities)
    ? s.cities.filter(Boolean)
    : String(body.city ?? s.city ?? "")
        .split(",")
        .map((c: string) => c.trim())
        .filter(Boolean);

  // When story_background is entered, ignore city & country filters completely
  const cities = storyBackground ? [] : rawCities;
  const country = String(body.country || s.country || "IN").toUpperCase();
  const duration = normalizeDuration(body.duration || s.duration, 45);
  const language = String(body.audio_language || s.audio_language || "English");
  const forcedHeadline = String(body.selected_headline || "").trim();
  const manualSeed = forcedHeadline || String(body.manual_topic || "").trim();
  const currentGuidance = String(body.current_guidance || "").trim();
  const targetKind = String(body.target || "generate");

  const headlines = await fetchLiveHeadlines(
    cities,
    storyBackground ? "US" : country,
    forcedHeadline ? "" : storyBackground ? storyBackground.slice(0, 90) : manualSeed
  );
  const scopeText = storyBackground
    ? "Global / Any location matching user background (ignore city/country limits)"
    : cities.length
    ? `${cities.join(", ")} (${country})`
    : `Nationwide (${country})`;

  const prompt =
    targetKind === "editorial"
      ? `Write a concise, high-retention Editorial Rule (max 340 characters) for short ${duration}s vertical family-safe news videos in ${language}.
User prompt / desired rule direction: ${editorialSeed || "Sharp, verifiable, high-retention storytelling"}
Current draft: ${currentGuidance || "None"}
Return ONLY valid JSON: {"guidance": "..."}`
      : storyBackground
      ? `You are crafting a ${duration}-second vertical video plan in ${language} strictly based on this user-provided background/input (IGNORE all city or country restrictions—cover any place or subject mentioned):
"""
${storyBackground}
"""
Optional headline hint: ${manualSeed || "Derive the sharpest searchable headline directly from the background above"}
Related live headlines (if relevant):
${headlines.length ? headlines.map((h, i) => `${i + 1}. ${h}`).join("\n") : "Use the user background directly"}

Return ONLY valid JSON:
{
  "topic": "Sharp, specific searchable headline/topic from the background (under 95 chars)",
  "guidance": "Actionable 3-part storytelling plan (under 380 chars): immediate hook, key facts from the background to verify, and crisp takeaway."
}`
      : forcedHeadline
      ? `You are crafting a ${duration}-second vertical news video plan in ${language} specifically for this headline:
"${forcedHeadline}"
Location context: ${scopeText}
Do NOT use placeholders like ₹X or Y% — write realistic editorial structure instructions based on what the scriptwriter should extract from verified sources (e.g., exact figures, dates, citizen impact, official response).
Return ONLY valid JSON:
{
  "topic": "${forcedHeadline.replace(/"/g, "'")}",
  "guidance": "Clear 3-part script direction (under 380 chars): strong 3-second opening angle, 2-3 specific facts/impacts to extract from sources, and crisp closing takeaway. Never invent fake numbers."
}`
      : `You are helping a news creator plan a ${duration}-second family-safe vertical video in ${language} for ${scopeText}.
Topic hint (optional): ${manualSeed || "Pick the strongest public-interest news story (not stock-ticker spam) from the live headlines below"}
Live headlines right now:
${headlines.length ? headlines.map((h, i) => `${i + 1}. ${h}`).join("\n") : "Current news in " + scopeText}

Rules:
- Pick ONE real, widely-reported, family-safe news story (avoid generic 'Share Price Today' ticker pages).
- NEVER write fake placeholders like ₹X or Y% in guidance; instruct the writer to cite verified numbers from the research sources.
Return ONLY valid JSON:
{
  "topic": "Short, specific searchable news topic/headline (under 95 chars)",
  "guidance": "Actionable presentation guidance (under 380 chars): 3-second hook angle, key facts/consequences to highlight, and closing takeaway."
}`;

  const getKey = (envName: string) => storedKeys[envName] || env(envName);
  const candidates = [provider, "groq", "gemini", "openrouter", "openai", "anthropic"].filter(
    (v, idx, arr) => arr.indexOf(v) === idx
  );

  let rawText = "";
  let usedProvider = "";
  let lastErr = "";
  const fallbackErrors: string[] = [];

  for (const p of candidates) {
    try {
      if (p === "groq" && getKey("GROQ_API_KEY")) {
        const model = String(body.llm_model && provider === "groq" ? body.llm_model : s.groq_model || "openai/gpt-oss-120b");
        const r = await fetch("https://api.groq.com/openai/v1/chat/completions", {
          method: "POST",
          headers: { Authorization: `Bearer ${getKey("GROQ_API_KEY")}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            model: model === "llama-3.3-70b-versatile" ? "openai/gpt-oss-120b" : model,
            temperature: 0.3,
            max_tokens: 900,
            messages: [{ role: "user", content: prompt }],
          }),
        });
        if (!r.ok) throw new Error(`Groq HTTP ${r.status}`);
        const d = await r.json();
        rawText = String(d?.choices?.[0]?.message?.content || "").trim();
        if (rawText) {
          usedProvider = "Groq";
          break;
        }
      } else if (p === "gemini" && getKey("GEMINI_API_KEY")) {
        const rawModel = String(
          body.llm_model && provider === "gemini"
            ? body.llm_model
            : s.gemini_model || "gemini-3.5-flash-lite"
        );
        const primaryModel = rawModel === "gemini-2.5-flash" ? "gemini-3.5-flash-lite" : rawModel;
        const geminiModels = [primaryModel, "gemini-3.5-flash-lite"].filter((v, idx, arr) => arr.indexOf(v) === idx);

        for (const model of geminiModels) {
          try {
            const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
              method: "POST",
              headers: { "x-goog-api-key": getKey("GEMINI_API_KEY"), "Content-Type": "application/json" },
              body: JSON.stringify({
                contents: [{ parts: [{ text: prompt }] }],
                generationConfig: { responseMimeType: "application/json", temperature: 0.3, maxOutputTokens: 2048 },
              }),
            });
            if (!r.ok) throw new Error(`Gemini (${model}) HTTP ${r.status}`);
            const d = await r.json();
            rawText = (d?.candidates?.[0]?.content?.parts || []).map((x: any) => x.text || "").join("").trim();
            if (rawText) {
              usedProvider = "Gemini";
              break;
            }
            throw new Error(`Gemini (${model}) returned empty text`);
          } catch (ge) {
            const gErr = safeError(ge);
            lastErr = gErr;
            fallbackErrors.push(gErr);
            console.error("[generate_idea]", gErr);
          }
        }
        if (rawText) break;
      } else if (p === "openrouter" && getKey("OPENROUTER_API_KEY")) {
        const rawModel = String(
          body.llm_model && provider === "openrouter"
            ? body.llm_model
            : s.openrouter_model || "openrouter/free"
        );
        const openrouterAliases: Record<string, string> = {
          "google/gemma-4-26b-a4b:free": "google/gemma-4-26b-a4b-it:free",
          "google/gemma-4-31b:free": "google/gemma-4-31b-it:free",
        };
        const primaryModel = openrouterAliases[rawModel] || rawModel;
        const openrouterModels = [primaryModel, "openrouter/free"].filter((v, idx, arr) => arr.indexOf(v) === idx);

        for (const model of openrouterModels) {
          try {
            const r = await fetch("https://openrouter.ai/api/v1/chat/completions", {
              method: "POST",
              headers: { Authorization: `Bearer ${getKey("OPENROUTER_API_KEY")}`, "Content-Type": "application/json" },
              body: JSON.stringify({ model, temperature: 0.3, max_tokens: 2048, messages: [{ role: "user", content: prompt }] }),
            });
            if (!r.ok) throw new Error(`OpenRouter (${model}) HTTP ${r.status}`);
            const d = await r.json();
            rawText = String(d?.choices?.[0]?.message?.content || "").trim();
            if (rawText) {
              usedProvider = "OpenRouter";
              break;
            }
            throw new Error(`OpenRouter (${model}) returned empty text`);
          } catch (oe) {
            const oErr = safeError(oe);
            lastErr = oErr;
            fallbackErrors.push(oErr);
            console.error("[generate_idea]", oErr);
          }
        }
        if (rawText) break;
      } else if (p === "openai" && getKey("OPENAI_API_KEY")) {
        const model = String(body.llm_model && provider === "openai" ? body.llm_model : s.openai_model || "gpt-4o-mini");
        const r = await fetch("https://api.openai.com/v1/chat/completions", {
          method: "POST",
          headers: { Authorization: `Bearer ${getKey("OPENAI_API_KEY")}`, "Content-Type": "application/json" },
          body: JSON.stringify({ model, temperature: 0.3, max_tokens: 900, messages: [{ role: "user", content: prompt }] }),
        });
        if (!r.ok) throw new Error(`OpenAI HTTP ${r.status}`);
        const d = await r.json();
        rawText = String(d?.choices?.[0]?.message?.content || "").trim();
        if (rawText) {
          usedProvider = "OpenAI";
          break;
        }
      } else if (p === "anthropic" && getKey("ANTHROPIC_API_KEY")) {
        const model = String(body.llm_model && provider === "anthropic" ? body.llm_model : s.anthropic_model || "claude-sonnet-4-5");
        const r = await fetch("https://api.anthropic.com/v1/messages", {
          method: "POST",
          headers: {
            "x-api-key": getKey("ANTHROPIC_API_KEY"),
            "anthropic-version": "2023-06-01",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ model, max_tokens: 900, messages: [{ role: "user", content: prompt }] }),
        });
        if (!r.ok) throw new Error(`Anthropic HTTP ${r.status}`);
        const d = await r.json();
        rawText = (d?.content || []).map((x: any) => x.text || "").join("").trim();
        if (rawText) {
          usedProvider = "Anthropic";
          break;
        }
      }
    } catch (e) {
      lastErr = safeError(e);
      fallbackErrors.push(`${p}: ${lastErr}`);
      console.error(`[generate_idea] ${p} failed:`, lastErr);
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
    parsed = { topic: forcedHeadline || headlines[0] || manualSeed, guidance: cleaned.slice(0, 420) };
  }

  return {
    ok: true,
    topic: String(forcedHeadline || parsed.topic || headlines[0] || manualSeed || "").slice(0, 150),
    guidance: String(parsed.guidance || "").slice(0, 460),
    headlines,
    provider: usedProvider,
    fallback_errors: fallbackErrors,
  };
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

  try {
    const repoRes = await fetch(base, { headers: ghHeaders() });
    repoLive = repoRes.ok;
  } catch {}

  try {
    const secRes = await fetch(`${base}/actions/secrets?per_page=100`, { headers: ghHeaders() });
    if (secRes.ok) {
      const body = await secRes.json();
      secretsList = (body.secrets || []).map((x: any) => ({
        name: String(x.name || ""),
        updated_at: String(x.updated_at || ""),
      }));
      secretNames = new Set<string>(secretsList.map((x) => x.name));
      secretsReadable = true;
    }
  } catch {}

  try {
    const branch = env("GITHUB_BRANCH", "main");
    const wfFileRes = await fetch(`${base}/contents/.github/workflows/generate-video.yml?ref=${encodeURIComponent(branch)}`, {
      headers: ghHeaders(),
    });
    if (wfFileRes.ok) {
      const wfBody = await wfFileRes.json();
      const yaml = atob(String(wfBody.content || "").replace(/\s/g, ""));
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
      if (latestRun?.conclusion === "success") uploadSecretsStepPassed = true;
    }
  } catch {}

  return { repoLive, secretNames, secretsList, secretsReadable, uploadSecretsStepPassed, workflowCron };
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
  const { seconds: userIdleSec, minutes: timeoutMinutes } = await getUserIdleSeconds(user.id);
  const expires = new Date(now.getTime() + userIdleSec * 1000).toISOString();
  await db.from("admin_sessions").update({ last_seen_at: now.toISOString(), expires_at: expires }).eq("id", data.id);
  return { id: data.id, tokenHash, user, expires_at: expires, session_timeout_minutes: timeoutMinutes };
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

  const user = await findOrBootstrapUser(username, password);
  const suppliedValid = user?.active && secureEqual(await passwordHash(password, user.password_salt, user.password_iterations), user.password_hash);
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
      audit(req, user, "password_login", false, metadata, "Invalid username, password, or disabled account"),
    ]);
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

  await Promise.all([
    db.from("state").upsert({ key: `admin_security:otp:${data.id}`, value: JSON.stringify({ created_at: new Date().toISOString(), ip_masked: maskedIp, ...metadata }) }),
    audit(req, user, "otp_requested", true, metadata, "OTP issued"),
  ]);

  const targetChat = user.telegram_chat_id || env("TELEGRAM_CHAT_ID");
  await telegram("sendMessage", {
    chat_id: targetChat,
    text: `Arshad Media Studio login OTP\n\nUser: ${user.display_name} (@${user.username})\nRole: ${user.role}\nCode: ${code}\nIP: ${ip}\nBrowser: ${metadata.browser}\nPlatform: ${metadata.platform}\nTime: ${new Date().toISOString()}\n\nValid for 15 minutes on this requesting device.`,
  });
  return json({ challenge_id: data.id, expires_in: otpSeconds });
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
  if (!user?.active) return json({ error: "This account is disabled." }, 401);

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
  await audit(req, user, takeover ? "session_takeover" : "login_completed", true, body.device || {});
  return json({
    session_token: token,
    expires_in: userIdleSec,
    session_timeout_minutes: timeoutMinutes,
    expires_at: expires,
    user: { id: user.id, username: user.username, display_name: user.display_name, role: user.role },
  });
}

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

  const targetChat = user.telegram_chat_id || env("TELEGRAM_CHAT_ID");
  await telegram("sendMessage", {
    chat_id: targetChat,
    text: `🔐 Password Change Verification OTP\n\nAccount: ${user.display_name} (@${user.username})\nOTP Code: ${code}\nValid for 15 minutes.`,
  });
  return { challenge_id: otpRow.id, expires_in: otpSeconds };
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
    stage = "The last generation stopped reporting. Cancel the queue or start a new run.";
  }
  const nonFailedJobs = jobs.filter((j: any) => !["failed", "upload_failed", "rejected", "expired"].includes(j.status));
  const latest = nonFailedJobs[0] || null;
  const active = jobs.find((j: any) => ["awaiting_approval", "approved", "uploading"].includes(j.status)) || null;
  const failure = jobs.find((j: any) => ["failed", "upload_failed"].includes(j.status)) || null;

  if (status === "idle" && !active && latest?.status === "uploaded") {
    stage = "Latest video published on YouTube";
  }

  return {
    status,
    stage,
    progress,
    started_at: startedAt,
    updated_at: updatedAt,
    trigger: state.generation_trigger || "",
    last_scheduled_run_at: state.last_scheduled_run_at || "",
    last_scheduled_status: state.last_scheduled_status || "",
    error: state.generation_error || (status === "failed" ? failure?.error || "" : ""),
    current_job: active || latest,
    latest_job: latest,
    schedule: s.schedule || { enabled: false, time: "09:00", days: [0, 1, 2, 3, 4, 5, 6], timezone: "Asia/Kolkata" },
    total: nonFailedJobs.length,
    pending: jobs.filter((j: any) => j.status === "awaiting_approval").length,
    approved: jobs.filter((j: any) => ["approved", "uploading"].includes(j.status)).length,
    uploaded: jobs.filter((j: any) => j.status === "uploaded").length,
    failed: jobs.filter((j: any) => ["failed", "upload_failed", "expired"].includes(j.status)).length,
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
  const range = String(body.range || "");
  let sinceMs = nowMs - Math.min(365, Math.max(1, Number(body.days || 30))) * 86400000;
  let untilMs = nowMs;

  if (range === "1h") sinceMs = nowMs - 3600_000;
  else if (range === "6h") sinceMs = nowMs - 6 * 3600_000;
  else if (range === "12h") sinceMs = nowMs - 12 * 3600_000;
  else if (range === "24h" || range === "1d") sinceMs = nowMs - 24 * 3600_000;
  else if (range === "7d") sinceMs = nowMs - 7 * 86400000;
  else if (range === "30d") sinceMs = nowMs - 30 * 86400000;
  else if (range === "custom" && body.start_at) {
    const parsedStart = new Date(String(body.start_at)).getTime();
    const parsedEnd = body.end_at ? new Date(String(body.end_at)).getTime() : nowMs;
    if (Number.isFinite(parsedStart)) sinceMs = parsedStart;
    if (Number.isFinite(parsedEnd) && parsedEnd > sinceMs) untilMs = parsedEnd;
  }

  const spanHours = (untilMs - sinceMs) / 3600_000;
  const fineGrain = spanHours <= 48;

  const fmtSlot = (iso: string) => {
    const d = new Date(iso);
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Kolkata",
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
    const series = `${row.provider} · ${row.metric.replaceAll("_", " ")}`;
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

  return {
    granularity: spanHours <= 6 ? "second" : fineGrain ? "minute" : "day",
    usage_daily: usageDaily,
    events_log: usage.slice(-200).reverse(),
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

  const modelUpdates: Record<string, string> = {};
  if (inputs.llm_provider && inputs.llm_model) {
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
  if (Object.keys(modelUpdates).length > 0) {
    await db.from("app_settings").upsert({
      id: "default",
      settings: { ...saved, ...modelUpdates },
      updated_at: new Date().toISOString(),
    });
  }

  inputs = { ...saved, ...inputs };
  const storyBackground = String(inputs.story_background || "").trim().slice(0, 500);
  const overrideGeo = storyBackground.length > 0;

  const allowedLanguage = ["English", "Hindi"].includes(inputs.audio_language) ? inputs.audio_language : "English";
  const subtitles = ["English", "Hindi"].includes(inputs.subtitle_language) ? inputs.subtitle_language : "Hindi";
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
    ? `[OVERRIDE_LOCATION] Background context: ${storyBackground}`
    : cities.length > 1
    ? `Cover relevant news/topics across any of these cities: ${cities.join(", ")}.`
    : cities.length === 0
    ? `Cover nationwide stories across ${country}.`
    : "";

  const guidance = [
    overrideGeo ? "" : String(inputs.editorial_rule || "").trim(),
    locationGuidance,
    String(inputs.guidance || "").trim(),
  ]
    .filter(Boolean)
    .join(" ")
    .slice(0, 750);

  const llmProvider = ["gemini", "anthropic", "groq", "openrouter", "openai"].includes(inputs.llm_provider)
    ? inputs.llm_provider
    : "groq";
  const chosenDuration = normalizeDuration(inputs.duration, normalizeDuration(saved.duration, 45));
  const manualTopicClean = String(inputs.manual_topic || "").trim().slice(0, 160);
  const isManualTopic = (inputs.topic_mode === "manual" && Boolean(manualTopicClean)) || overrideGeo;
  const effectiveManualTopic = isManualTopic ? (manualTopicClean || storyBackground.slice(0, 120)) : "";
  const topicSummary = effectiveManualTopic ? effectiveManualTopic.slice(0, 90) : "Automatic topic";

  const rawSavings = Number(inputs.ai_savings_percent ?? saved.ai_savings_percent ?? 0);
  const aiSavings = Number.isFinite(rawSavings) ? Math.max(0, Math.min(90, Math.round(rawSavings))) : 0;

  await githubDispatch(env("GITHUB_WORKFLOW", "generate-video.yml"), {
    audio_language: allowedLanguage,
    subtitle_language: subtitles,
    privacy,
    manual_topic: effectiveManualTopic,
    guidance,
    allow_another_today: String(Boolean(inputs.allow_another_today ?? true)),
    voice_id: voiceId,
    visual_mode: inputs.visual_mode === "cards_only" ? "cards_only" : "multi_source",
    duration: String(chosenDuration),
    country,
    city: cityString,
    llm_provider: llmProvider,
    tts_provider: ["local", "auto", "elevenlabs"].includes(inputs.tts_provider) ? inputs.tts_provider : "local",
    ai_savings_percent: String(aiSavings),
  });

  const now = new Date().toISOString();
  const isScheduled = /scheduled/i.test(triggerLabel);
  const sourceType = isScheduled ? "scheduled" : isManualTopic ? "manual" : "adhoc";

  const prevRecordsRow = await db.from("state").select("value").eq("key", "dispatch_records").maybeSingle();
  let records: any[] = [];
  try {
    records = JSON.parse(prevRecordsRow.data?.value || "[]");
  } catch {}
  records = [{ at: now, source_type: sourceType, topic: effectiveManualTopic }, ...records].slice(0, 200);

  await db.from("state").upsert([
    { key: "dispatch_records", value: JSON.stringify(records) },
    { key: "generation_status", value: "queued" },
    { key: "generation_stage", value: `${sourceType.toUpperCase()}: ${topicSummary} (${chosenDuration}s) — GitHub runner starting` },
    { key: "generation_progress", value: "4" },
    { key: "generation_error", value: "" },
    { key: "generation_started_at", value: now },
    { key: "generation_updated_at", value: now },
    { key: "generation_trigger", value: sourceType },
  ]);
  return { ok: true, source_type: sourceType, message: `${sourceType.toUpperCase()} (${chosenDuration}s) queued in GitHub Actions.` };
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
  const timeouts = await getSessionTimeouts();
  return {
    default_session_timeout_minutes: timeouts.default_minutes,
    users: data.map((u: any) => ({
      ...u,
      session_timeout_minutes: timeouts.users?.[u.id] ?? timeouts.default_minutes,
    })),
  };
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
  if (!user || user.role === "superadmin") throw new Error("User cannot be modified here.");
  const nextRole = ["operator", "viewer"].includes(body.role) ? body.role : user.role;
  const displayName = String(body.display_name || "").trim().slice(0, 80);
  const chatId = String(body.telegram_chat_id || "").trim() || null;
  const { error } = await db
    .from("admin_users")
    .update({ role: nextRole, ...(displayName ? { display_name: displayName } : {}), telegram_chat_id: chatId })
    .eq("id", id);
  if (error) throw error;
  return { ok: true };
}

async function deleteUser(body: any, session: any, req: Request) {
  requireSuperadmin(session);
  const id = String(body.user_id || "");
  const { data: user } = await db.from("admin_users").select("id,username,role").eq("id", id).maybeSingle();
  if (!user || user.id === session.user.id || user.role === "superadmin") throw new Error("Protected superadmin cannot be deleted.");
  const { error } = await db.from("admin_users").delete().eq("id", id);
  if (error) throw error;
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
  return { ok: true };
}

async function changeOwnPassword(body: any, session: any, req: Request) {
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

  if (body.challenge_id || body.require_otp) {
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

async function securityAudit() {
  const { data = [], error } = await db
    .from("admin_security_events")
    .select("id,username,event_type,success,ip_address,ip_masked,device_metadata,details,created_at")
    .order("created_at", { ascending: false })
    .limit(100);
  if (error) throw error;
  return { events: data };
}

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
  if (body.clear_all) {
    await db.from("state").upsert({ key: "schedule_history", value: "[]" });
    return { ok: true, message: "Cleared all schedule history records." };
  }
  const targetId = String(body.id || "");
  const current = await getScheduleHistory();
  const filtered = current.filter((item: any) => String(item.id) !== targetId);
  await db.from("state").upsert({ key: "schedule_history", value: JSON.stringify(filtered) });
  return { ok: true, message: "Schedule history record deleted." };
}
async function saveSchedule(body: any, session: any) {
  const enabled = Boolean(body.enabled);
  const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(String(body.time || "")) ? String(body.time) : "09:00";
  const localDays = (Array.isArray(body.days) ? body.days : [0, 1, 2, 3, 4, 5, 6])
    .map(Number)
    .filter((v: number) => v >= 0 && v <= 6);
  if (enabled && !localDays.length) throw new Error("Choose at least one day.");

  const effectiveDays = [...new Set(localDays.length ? localDays : [0, 1, 2, 3, 4, 5, 6])].sort();

  // Keep GitHub workflow YAML cron inert so ONLY Supabase pg_cron fires with full Studio customization
  const cron = "0 0 31 2 *";

  let githubSynced = false;
  let syncNote = enabled ? `Active (${time} IST · Supabase Scheduler)` : "Schedule disabled";

  try {
    const path = "/contents/.github/workflows/generate-video.yml";
    const branch = env("GITHUB_BRANCH", "main");
    const base = `https://api.github.com/repos/${env("GITHUB_OWNER")}/${env("GITHUB_REPOSITORY")}`;
    const getRes = await fetch(`${base}${path}?ref=${encodeURIComponent(branch)}`, { headers: ghHeaders() });
    if (getRes.ok) {
      const file: any = await getRes.json();
      const yaml = atob(String(file.content || "").replace(/\s/g, ""));
      const updated = yaml.replace(/- cron:\s*["']?[^"'\n]+["']?/, `- cron: "${cron}"`);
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
        githubSynced = putRes.ok;
      } else {
        githubSynced = true;
      }
      if (githubSynced) syncNote = enabled ? `Active (${time} IST · Supabase Scheduler)` : "Disabled";
    }
  } catch {}

  const { data: row } = await db.from("app_settings").select("settings").eq("id", "default").maybeSingle();
  const existingSettings = row?.settings || {};

  const nextProvider = ["gemini", "anthropic", "groq", "openrouter", "openai"].includes(body.llm_provider)
    ? body.llm_provider
    : existingSettings.llm_provider || "groq";

  const rawSavings = Number(body.ai_savings_percent ?? existingSettings.ai_savings_percent ?? 0);
  const nextSavings = Number.isFinite(rawSavings) ? Math.max(0, Math.min(90, Math.round(rawSavings))) : 0;

  const nextVisualMode = ["multi_source", "cards_only"].includes(body.visual_mode)
    ? body.visual_mode
    : existingSettings.visual_mode || "multi_source";

  const nextTopicMode = body.topic_mode === "manual" ? "manual" : "auto";
  const nextManualTopic = nextTopicMode === "manual" ? String(body.manual_topic || "").trim().slice(0, 160) : "";

  const nextAudioLanguage = ["English", "Hindi"].includes(body.audio_language)
    ? body.audio_language
    : existingSettings.audio_language || "English";

  const nextSubtitleLanguage = ["English", "Hindi"].includes(body.subtitle_language)
    ? body.subtitle_language
    : existingSettings.subtitle_language || "Hindi";

  const nextVoiceId = String(body.voice_id ?? existingSettings.voice_id ?? "");
  const nextDuration = normalizeDuration(body.duration ?? existingSettings.duration, 45);
  const nextPrivacy = ["private", "unlisted", "public"].includes(body.privacy)
    ? body.privacy
    : existingSettings.privacy || "private";

  const modelFieldMap: Record<string, string> = {
    gemini: "gemini_model",
    anthropic: "anthropic_model",
    groq: "groq_model",
    openrouter: "openrouter_model",
    openai: "openai_model",
  };
  const activeModelField = modelFieldMap[nextProvider] || "groq_model";
  const nextModel = String(body.llm_model || existingSettings[activeModelField] || "").trim();

  const scheduleObj = {
    enabled,
    time,
    days: effectiveDays,
    timezone: "Asia/Kolkata",
    cron,
    github_synced: githubSynced,
    sync_note: syncNote,
    topic_mode: nextTopicMode,
    manual_topic: nextManualTopic,
    audio_language: nextAudioLanguage,
    subtitle_language: nextSubtitleLanguage,
    voice_id: nextVoiceId,
    duration: nextDuration,
    privacy: nextPrivacy,
    llm_provider: nextProvider,
    llm_model: nextModel,
    ai_savings_percent: nextSavings,
    visual_mode: nextVisualMode,
    updated_at: new Date().toISOString(),
  };

  const settings = {
    ...existingSettings,
    audio_language: nextAudioLanguage,
    subtitle_language: nextSubtitleLanguage,
    voice_id: nextVoiceId,
    duration: nextDuration,
    privacy: nextPrivacy,
    llm_provider: nextProvider,
    ...(nextModel ? { [activeModelField]: nextModel } : {}),
    ai_savings_percent: nextSavings,
    visual_mode: nextVisualMode,
    schedule: scheduleObj,
    schedule_enabled: enabled,
    schedule_days: effectiveDays,
  };

  await db.from("app_settings").upsert({ id: "default", settings, updated_at: new Date().toISOString() });

  // Mark older config entries as "superseded" so past schedules do not appear active[span_0](start_span)[span_0](end_span)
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
    time,
    days: effectiveDays,
    audio_language: nextAudioLanguage,
    subtitle_language: nextSubtitleLanguage,
    duration: nextDuration,
    privacy: nextPrivacy,
    cron,
    github_synced: githubSynced,
    note: enabled
      ? `Active (${time} IST · ${nextAudioLanguage} audio / ${nextSubtitleLanguage} subs · ${nextDuration}s)`
      : "Schedule paused",
  };
  await db.from("state").upsert({ key: "schedule_history", value: JSON.stringify([entry, ...prevHistory].slice(0, 80)) });

  return {
    ok: true,
    schedule: scheduleObj,
    github_synced: githubSynced,
    message: enabled ? `Schedule active for ${time} IST!` : "Schedule paused.",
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
  if (!c.cloud_name || !c.api_key || !c.api_secret) throw new Error("Cloudinary upload credentials are not configured.");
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
  if (req.method !== "POST") return json({ error: "Not allowed." }, 403);

  try {
    const body = await req.json();
    const action = String(body.action || "");

    // Allow Supabase pg_cron internal exact-minute scheduler via x-cron-secret
    if (action === "cron_tick") {
      const expectedCron = env("CRON_SECRET");
      const providedCron = req.headers.get("x-cron-secret") || "";
      if (!expectedCron || !secureEqual(providedCron, expectedCron)) {
        return json({ error: "Invalid cron secret." }, 401);
      }
      return json(await handleCronTick());
    }

    if (req.headers.get("origin") !== origin) return json({ error: "Not allowed." }, 403);

    body.__device_hash = await hmac(`${String(body.device?.id || "")}|${req.headers.get("user-agent") || ""}`, env("OTP_HASH_SECRET"));
    if (action === "request_otp") return requestOtp(req, body.device || {}, String(body.username || ""), String(body.password || ""));
    if (action === "verify_otp") return verifyOtp(body, req);

    const session = await authenticate(req, body.device || {});
    if (!session) return json({ error: "Session expired or signed in elsewhere. Login again." }, 401);

    if (action === "logout") {
      await db.from("admin_sessions").update({ revoked_at: new Date().toISOString() }).eq("id", session.id);
      return json({ ok: true });
    }
    if (action === "me") {
      return json({
        user: session.user,
        session_timeout_minutes: session.session_timeout_minutes || 15,
        expires_at: session.expires_at,
      });
    }
    if (action === "generate_idea") {
      if (!canWrite(session.user.role)) return json({ error: "Viewer accounts are read-only." }, 403);
      return json(await generateIdea(body));
    }
    if (action === "sync_youtube_channel") {
      if (!canWrite(session.user.role)) return json({ error: "Viewer accounts are read-only." }, 403);
      return json(await syncYoutubeChannel());
    }
    if (action === "clear_failed_jobs") {
      if (!canWrite(session.user.role)) return json({ error: "Viewer accounts are read-only." }, 403);
      return json(await clearFailedJobs());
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
    if (action === "save_provider_keys") return json(await saveProviderKeys(body, session, req));
    if (action === "security_audit") {
      requireSuperadmin(session);
      return json(await securityAudit());
    }
    if (action === "save_schedule") {
      requireSuperadmin(session);
      return json(await saveSchedule(body, session));
    }
    if (action === "delete_schedule_history") return json(await deleteScheduleHistory(body, session));
       if (action === "run_schedule_now") {
      requireSuperadmin(session);
      const { data: setting } = await db.from("app_settings").select("settings").eq("id", "default").maybeSingle();
      const s = setting?.settings || {};
      const sched = s.schedule || {};
      const useManualTopic = sched?.topic_mode === "manual" && String(sched?.manual_topic || "").trim().length > 0;
      return json(
        await dispatch(
          {
            topic_mode: useManualTopic ? "manual" : "auto",
            manual_topic: useManualTopic ? String(sched.manual_topic).trim() : "",
            audio_language: sched.audio_language || s.audio_language || "English",
            subtitle_language: sched.subtitle_language || s.subtitle_language || "Hindi",
            voice_id: sched.voice_id ?? s.voice_id ?? "",
            duration: sched.duration || s.duration || 45,
            privacy: sched.privacy || s.privacy || "private",
            llm_provider: sched.llm_provider || s.llm_provider || "groq",
            llm_model: sched.llm_model || "",
            visual_mode: sched.visual_mode || s.visual_mode || "multi_source",
            ai_savings_percent: sched.ai_savings_percent ?? s.ai_savings_percent ?? 0,
            allow_another_today: true,
          },
          "Scheduled daily run"
        )
      );
    }

    if (action === "cancel_queue") {
      if (!canWrite(session.user.role)) return json({ error: "Viewer accounts are read-only." }, 403);
      return json(await cancelActiveQueue(session, req, body.device || {}));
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
      const [{ data = [] }, scheduleHistory, dispatchRecRow, settingRow] = await Promise.all([
        db.from("jobs").select("*").order("created_at", { ascending: false }).limit(200),
        getScheduleHistory(),
        db.from("state").select("value").eq("key", "dispatch_records").maybeSingle(),
        db.from("app_settings").select("settings").eq("id", "default").maybeSingle(),
      ]);

      let dispatchRecords: Array<{ at: string; source_type: string; topic?: string }> = [];
      try {
        dispatchRecords = JSON.parse(dispatchRecRow?.data?.value || "[]");
      } catch {}

      // Collect known IST schedule HH:MM slots (active + historical) so older scheduled videos (e.g. 07:15 -> 07:21 IST) get labeled accurately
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

      const enrichedJobs = data.map((j: any) => {
        if (String(j.id || "").startsWith("yt-") || j.topic === "Synced from YouTube") {
          return { ...j, trigger_source: "youtube_sync" };
        }
        if (String(j.id || "").startsWith("manual-") || j.visual_mode === "Manual upload") {
          return { ...j, trigger_source: "manual" };
        }
        const jt = new Date(j.created_at).getTime();
        const matchedRec = dispatchRecords.find((r) => {
          const rt = new Date(r.at).getTime();
          return jt >= rt - 60_000 && jt <= rt + 22 * 60_000;
        });
        if (matchedRec?.source_type) {
          return { ...j, trigger_source: matchedRec.source_type };
        }
        const istMin = getIstMinuteOfDay(j.created_at);
        for (const sm of knownSchedMinutes) {
          const diff = (istMin - sm + 1440) % 1440;
          if (diff >= 0 && diff <= 15) {
            return { ...j, trigger_source: "scheduled" };
          }
        }
        return { ...j, trigger_source: j.trigger_source || "adhoc" };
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

      return json({ jobs: enrichedJobs, schedule_history: enrichedScheduleHistory });
    }
    if (action === "sync_all_secrets") {
      requireSuperadmin(session);
      const storedKeys = await getStoredApiKeys();
      const synced: string[] = [];
      const failed: string[] = [];
      for (const [k, v] of Object.entries(storedKeys)) {
        if (!v || typeof v !== "string") continue;
        const res = await syncGithubSecret(k, v);
        if (res.ok) synced.push(k);
        else failed.push(`${k} (${res.reason})`);
      }
      return json({
        ok: true,
        synced,
        failed,
        message: synced.length
          ? `Synced ${synced.length} Supabase Studio secret(s) to GitHub Actions${failed.length ? `; ${failed.length} failed` : ""}.`
          : "No Studio-saved keys needed pushing—all GitHub & Supabase secrets refreshed.",
      });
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
      if (!canWrite(session.user.role)) return json({ error: "Viewer accounts are read-only." }, 403);
      const id = Number(body.id);
      const { error } = await db.from("voice_profiles").delete().eq("id", id);
      if (error) throw error;
      return json({ ok: true });
    }

    if (action === "settings") {
      const { data } = await db.from("app_settings").select("settings").eq("id", "default").maybeSingle();
      return json({ settings: data?.settings || {} });
    }
    if (action === "save_settings") {
      if (!canWrite(session.user.role)) return json({ error: "Viewer accounts are read-only." }, 403);
      const { data: existing } = await db.from("app_settings").select("settings").eq("id", "default").maybeSingle();
      const cities = Array.isArray(body.settings?.cities)
        ? body.settings.cities.map((c: any) => String(c).trim()).filter(Boolean)
        : String(body.settings?.city || "")
            .split(",")
            .map((c: string) => c.trim())
            .filter(Boolean);

      const rawSavings = Number(body.settings?.ai_savings_percent ?? existing?.settings?.ai_savings_percent ?? 0);
      const cleanSavings = Number.isFinite(rawSavings) ? Math.max(0, Math.min(90, Math.round(rawSavings))) : 0;

      const clean = {
        ...(existing?.settings || {}),
        ...body.settings,
        cities,
        city: cities.join(", "),
        country: String(body.settings?.country || "IN").slice(0, 2).toUpperCase(),
        llm_provider: ["gemini", "anthropic", "groq", "openrouter", "openai"].includes(body.settings?.llm_provider)
          ? body.settings.llm_provider
          : "groq",
        duration: normalizeDuration(body.settings?.duration, 45),
        ai_savings_percent: cleanSavings,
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

      const [gh, storedKeys] = await Promise.all([probeGithubAndYoutube(), getStoredApiKeys()]);
      const { count: userCount } = await db.from("admin_users").select("id", { count: "exact", head: true });
      const { count: uploadedCount } = await db.from("jobs").select("id", { count: "exact", head: true }).eq("status", "uploaded");
      const c = cloudinaryConfig();

      const youtubeStudioOk = Boolean(storedKeys.YOUTUBE_TOKEN_JSON && storedKeys.YOUTUBE_CLIENT_SECRETS_JSON);
      const youtubeGhOk = gh.secretNames.has("YOUTUBE_TOKEN_JSON") && gh.secretNames.has("YOUTUBE_CLIENT_SECRETS_JSON");

      const secrets: Record<string, boolean> = {
        login_credentials: (userCount || 0) > 0,
        github: gh.repoLive,
        telegram: telegramBotOk && Boolean(env("TELEGRAM_CHAT_ID")),
        cloudinary: Boolean(c.cloud_name && c.api_key && c.api_secret) || gh.secretNames.has("CLOUDINARY_URL"),
        database: true,
        groq: gh.secretNames.has("GROQ_API_KEY") || Boolean(storedKeys.GROQ_API_KEY),
        gemini: gh.secretNames.has("GEMINI_API_KEY") || Boolean(storedKeys.GEMINI_API_KEY),
        openrouter: gh.secretNames.has("OPENROUTER_API_KEY") || Boolean(storedKeys.OPENROUTER_API_KEY),
        openai: gh.secretNames.has("OPENAI_API_KEY") || Boolean(storedKeys.OPENAI_API_KEY),
        anthropic: gh.secretNames.has("ANTHROPIC_API_KEY") || Boolean(storedKeys.ANTHROPIC_API_KEY),
        tavily: gh.secretNames.has("TAVILY_API_KEY") || Boolean(storedKeys.TAVILY_API_KEY),
        elevenlabs: gh.secretNames.has("ELEVENLABS_API_KEY") || Boolean(storedKeys.ELEVENLABS_API_KEY),
        youtube: youtubeStudioOk || youtubeGhOk || (uploadedCount || 0) > 0,
        approval_webhook: webhook,
      };

      // Discover all Supabase Edge runtime env secret names (never values)
      const SYSTEM_NOISE = /^(PATH|HOME|USER|HOSTNAME|PORT|PWD|SHLVL|TMPDIR|LANG|LC_|DENO_|AWS_|XDG_|SSL_|LD_|_)/i;
      const KNOWN_EDGE_VARS = [
        "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "SB_SECRET_KEY", "SUPABASE_ANON_KEY",
        "DATABASE_URL", "OTP_HASH_SECRET", "SESSION_SIGNING_SECRET", "TELEGRAM_WEBHOOK_SECRET",
        "CRON_SECRET", "TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID", "GITHUB_TOKEN",
        "GITHUB_OWNER", "GITHUB_REPOSITORY", "GITHUB_BRANCH", "CLOUDINARY_URL",
        "CLOUDINARY_CLOUD_NAME", "CLOUDINARY_API_KEY", "CLOUDINARY_API_SECRET", "ALLOWED_ORIGIN",
      ];
      const edgeEnvKeys = new Set<string>();
      try {
        for (const [k, v] of Object.entries(Deno.env.toObject())) {
          if (v && !SYSTEM_NOISE.test(k)) edgeEnvKeys.add(k);
        }
      } catch {}
      for (const k of KNOWN_EDGE_VARS) {
        if (env(k)) edgeEnvKeys.add(k);
      }

      const ghUpdatedMap = new Map<string, string>(
        (gh.secretsList || []).map((s: any) => [s.name, s.updated_at])
      );

      const FRIENDLY_META: Record<string, { title: string; category: string }> = {
        GROQ_API_KEY: { title: "Groq AI", category: "ai_provider" },
        GEMINI_API_KEY: { title: "Google Gemini AI", category: "ai_provider" },
        OPENROUTER_API_KEY: { title: "OpenRouter AI", category: "ai_provider" },
        OPENAI_API_KEY: { title: "OpenAI", category: "ai_provider" },
        ANTHROPIC_API_KEY: { title: "Claude / Anthropic", category: "ai_provider" },
        TAVILY_API_KEY: { title: "Tavily News Search", category: "essential_api" },
        ELEVENLABS_API_KEY: { title: "ElevenLabs Voice TTS", category: "essential_api" },
        CLOUDINARY_URL: { title: "Cloudinary Media URL", category: "essential_api" },
        YOUTUBE_TOKEN_JSON: { title: "YouTube OAuth Token JSON", category: "essential_api" },
        YOUTUBE_CLIENT_SECRETS_JSON: { title: "YouTube Client Secrets JSON", category: "essential_api" },
        TELEGRAM_BOT_TOKEN: { title: "Telegram Bot Token", category: "essential_api" },
        TELEGRAM_CHAT_ID: { title: "Telegram Admin Chat ID", category: "essential_api" },
        SUPABASE_URL: { title: "Supabase Project URL", category: "supabase" },
        SUPABASE_SERVICE_ROLE_KEY: { title: "Supabase Service Role Key", category: "supabase" },
        DATABASE_URL: { title: "Postgres Database URL", category: "supabase" },
        CRON_SECRET: { title: "Supabase pg_cron Secret", category: "supabase" },
        OTP_HASH_SECRET: { title: "OTP HMAC Secret", category: "supabase" },
        SESSION_SIGNING_SECRET: { title: "Session & Webhook Signing Secret", category: "supabase" },
        GITHUB_TOKEN: { title: "GitHub Actions Dispatch Token", category: "github" },
        GITHUB_OWNER: { title: "GitHub Repository Owner", category: "github" },
        GITHUB_REPOSITORY: { title: "GitHub Repository Name", category: "github" },
      };

      const classifyKey = (k: string): string => {
        if (FRIENDLY_META[k]) return FRIENDLY_META[k].category;
        if (/GROQ|GEMINI|OPENROUTER|OPENAI|ANTHROPIC|CLAUDE|LLM/i.test(k)) return "ai_provider";
        if (/TAVILY|ELEVEN|CLOUDINARY|YOUTUBE|TELEGRAM/i.test(k)) return "essential_api";
        if (/SUPABASE|DATABASE|POSTGRES|SB_|OTP_|SESSION_|CRON_|ADMIN_|ALLOWED_ORIGIN/i.test(k)) return "supabase";
        return "github";
      };

      const allSecretKeys = new Set<string>([
        ...Object.keys(FRIENDLY_META),
        ...Object.keys(storedKeys),
        ...gh.secretNames,
        ...edgeEnvKeys,
      ]);

      const catalog = [...allSecretKeys]
        .sort((a, b) => a.localeCompare(b))
        .map((keyName) => {
          const inStudio = Boolean(storedKeys[keyName]);
          const inSupabaseEnv = edgeEnvKeys.has(keyName);
          const inGithub = gh.secretNames.has(keyName);
          const inSupabaseAny = inStudio || inSupabaseEnv;
          const ok = inSupabaseAny || inGithub;
          const category = classifyKey(keyName);
          const locationLabel =
            inSupabaseAny && inGithub
              ? "Synced: Supabase + GitHub"
              : inGithub
              ? "GitHub Actions Secret"
              : inStudio
              ? "Supabase Studio Vault"
              : inSupabaseEnv
              ? "Supabase Edge Secret"
              : "Not configured";

          return {
            keyName,
            title: FRIENDLY_META[keyName]?.title || keyName.replaceAll("_", " "),
            category,
            ok,
            inStudio,
            inSupabaseEnv,
            inGithub,
            locationLabel,
            updatedAt: ghUpdatedMap.get(keyName) || "",
          };
        });

      const locations: Record<string, string> = {
        youtube: youtubeStudioOk ? "Studio + GitHub (Sync & Delete enabled)" : "GitHub Actions",
        groq: storedKeys.GROQ_API_KEY && gh.secretNames.has("GROQ_API_KEY") ? "Saved in Studio & GitHub" : "GitHub Actions",
        gemini: storedKeys.GEMINI_API_KEY && gh.secretNames.has("GEMINI_API_KEY") ? "Saved in Studio & GitHub" : "GitHub Actions",
      };

      return json({
        secrets,
        locations,
        details: { __catalog: catalog },
        workflow_cron: gh.workflowCron,
        checked_at: new Date().toISOString(),
      });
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
      return json(await deleteJobAndOptionalYoutube(String(body.job_id || ""), Boolean(body.delete_from_youtube)));
    }

    return json({ error: "Unknown action." }, 400);
  } catch (error) {
    return json({ error: safeError(error) }, 500);
  }
});
