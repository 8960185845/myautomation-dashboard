import { createClient } from "npm:@supabase/supabase-js@2";

const env = (name: string, fallback = "") => Deno.env.get(name)?.trim() || fallback;
const bytesToHex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map((v) => v.toString(16).padStart(2, "0")).join("");
const digest = async (value: string) => bytesToHex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));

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
  return "";
}

const db = createClient(env("SUPABASE_URL"), serviceKey(), { auth: { persistSession: false, autoRefreshToken: false } });
const response = (status = 200) => new Response("ok", { status, headers: { "Content-Type": "text/plain", "Cache-Control": "no-store" } });

async function telegram(method: string, payload: Record<string, unknown>) {
  const r = await fetch(`https://api.telegram.org/bot${env("TELEGRAM_BOT_TOKEN")}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!r.ok) throw new Error(`Telegram ${method} failed (${r.status})`);
}

async function dispatchUpload(jobId: string) {
  const workflow = env("GITHUB_UPLOAD_WORKFLOW", "upload-approved.yml");
  const r = await fetch(
    `https://api.github.com/repos/${env("GITHUB_OWNER")}/${env("GITHUB_REPOSITORY")}/actions/workflows/${workflow}/dispatches`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env("GITHUB_TOKEN")}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "Arshad-Media-Telegram",
      },
      body: JSON.stringify({ ref: env("GITHUB_BRANCH", "main"), inputs: { job_id: jobId } }),
    }
  );
  if (!r.ok) {
    const text = await r.text().catch(() => "");
    throw new Error(`GitHub upload dispatch (${workflow}) failed (${r.status}): ${text.slice(0, 140)}`);
  }
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return response(405);
  const secretSource = env("TELEGRAM_WEBHOOK_SECRET") || env("SESSION_SIGNING_SECRET");
  if (!secretSource) return response(503);
  const expected = await digest(secretSource);
  if (!expected || req.headers.get("x-telegram-bot-api-secret-token") !== expected) return response(403);

  try {
    const update = await req.json();
    const cb = update?.callback_query;
    if (!cb) return response();
    const [action, jobId] = String(cb.data || "").split(":", 2);
    const allowed = env("TELEGRAM_CHAT_ID");

    if (String(cb.from?.id) !== allowed || String(cb.message?.chat?.id) !== allowed || !jobId) {
      await telegram("answerCallbackQuery", { callback_query_id: cb.id, text: "This approval is not authorized.", show_alert: true });
      return response();
    }

    const { data: job } = await db.from("jobs").select("id,title,status,expires_at").eq("id", jobId).maybeSingle();
    if (!job) {
      await telegram("answerCallbackQuery", { callback_query_id: cb.id, text: "Video not found." });
      return response();
    }

    if (action === "reject" && job.status === "awaiting_approval") {
      await db.from("jobs").update({ status: "rejected", error: null }).eq("id", jobId).eq("status", "awaiting_approval");
      await telegram("answerCallbackQuery", { callback_query_id: cb.id, text: "Rejected. Nothing was uploaded." });
      return response();
    }

    if (action !== "approve") {
      await telegram("answerCallbackQuery", { callback_query_id: cb.id, text: "This request was already handled." });
      return response();
    }

    if (job.status !== "awaiting_approval") {
      await telegram("answerCallbackQuery", { callback_query_id: cb.id, text: "This video was already handled." });
      return response();
    }

    if (new Date(job.expires_at) <= new Date()) {
      await db.from("jobs").update({ status: "expired" }).eq("id", jobId).eq("status", "awaiting_approval");
      await telegram("answerCallbackQuery", { callback_query_id: cb.id, text: "Approval expired. Resend it from History." });
      return response();
    }

    await telegram("answerCallbackQuery", { callback_query_id: cb.id, text: "Approval received. Starting the YouTube upload…" });
    const { data: claimed } = await db.from("jobs").update({ status: "approved", error: null }).eq("id", jobId).eq("status", "awaiting_approval").select("id");
    if (!claimed?.length) return response();

    try {
      await dispatchUpload(jobId);
      await db.from("state").upsert([
        { key: "generation_status", value: "approved" },
        { key: "generation_stage", value: "Approved in Telegram; YouTube upload queued" },
        { key: "current_job_id", value: jobId },
      ]);
      await telegram("sendMessage", {
        chat_id: allowed,
        text: `Approved: ${job.title}\n\nThe YouTube upload job has started. You can close Telegram and follow progress in the dashboard.`,
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : "Upload dispatch failed.";
      await db.from("jobs").update({ status: "upload_failed", error: msg }).eq("id", jobId);
      await telegram("sendMessage", {
        chat_id: allowed,
        text: `Could not start the YouTube upload for ${job.title}.\nReason: ${msg}\n\nOpen History in the dashboard and click "Upload to YouTube".`,
      });
      throw error;
    }
    return response();
  } catch (error) {
    console.error(error instanceof Error ? error.name : "WebhookError");
    return response(500);
  }
});
