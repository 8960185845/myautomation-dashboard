import { createClient } from "npm:@supabase/supabase-js@2";

const env = (name: string, fallback = "") => Deno.env.get(name)?.trim() || fallback;
const origin = env("ALLOWED_ORIGIN", "https://8960185845.github.io");
const cors = { "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Headers": "authorization, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS", "Vary": "Origin" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options":"nosniff", "Referrer-Policy":"no-referrer", "X-Frame-Options":"DENY" } });
const bytesToHex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map(v => v.toString(16).padStart(2, "0")).join("");
const digest = async (value: string) => bytesToHex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
const hmac = async (value: string, secret: string) => {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return bytesToHex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value)));
};
const randomToken = () => { const b = crypto.getRandomValues(new Uint8Array(32)); return btoa(String.fromCharCode(...b)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", ""); };

function serviceKey() {
  const direct = env("SUPABASE_SERVICE_ROLE_KEY") || env("SB_SECRET_KEY");
  if (direct) return direct;
  for (const name of ["SUPABASE_SECRET_KEYS", "SUPABASE_SECRET_KEY"]) {
    const raw = env(name); if (!raw) continue;
    try { const parsed = JSON.parse(raw); const values = Array.isArray(parsed) ? parsed : Object.values(parsed); const found = values.flatMap((v:any)=>typeof v === "string" ? [v] : Object.values(v || {})).find((v:any)=>typeof v === "string" && (v.startsWith("sb_secret_") || v.startsWith("eyJ"))); if (found) return String(found); } catch { if (raw.startsWith("sb_secret_") || raw.startsWith("eyJ")) return raw; }
  }
  throw new Error("Supabase server key is unavailable to the Edge Function.");
}
const db = createClient(env("SUPABASE_URL"), serviceKey(), { auth: { persistSession: false, autoRefreshToken: false } });
const idleSeconds = Math.max(60, Number(env("SESSION_IDLE_SECONDS", "900")));
const otpSeconds = Math.max(60, Number(env("OTP_TTL_SECONDS", "900")));
const safeError = (error: unknown) => error instanceof Error ? error.message.replace(/(bot|Bearer\s+)[^\s/]+/gi, "$1[hidden]").slice(0, 300) : "Request failed";

async function telegram(method: string, payload: Record<string, unknown>) {
  const token = env("TELEGRAM_BOT_TOKEN"); if (!token) throw new Error("Telegram bot is not configured.");
  const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  if (!response.ok) throw new Error(`Telegram ${method} failed (${response.status}).`);
  return response.json();
}

async function githubDispatch(workflow: string, inputs: Record<string, string>) {
  const response = await fetch(`https://api.github.com/repos/${env("GITHUB_OWNER")}/${env("GITHUB_REPOSITORY")}/actions/workflows/${workflow}/dispatches`, {
    method:"POST",
    headers:{ Authorization:`Bearer ${env("GITHUB_TOKEN")}`, Accept:"application/vnd.github+json", "X-GitHub-Api-Version":"2022-11-28", "User-Agent":"Arshad-Media-Admin" },
    body:JSON.stringify({ ref:env("GITHUB_BRANCH","main"), inputs }),
  });
  if (!response.ok) throw new Error(`GitHub workflow dispatch failed (${response.status}).`);
}

async function githubSecretNames() {
  try {
    const response=await fetch(`https://api.github.com/repos/${env("GITHUB_OWNER")}/${env("GITHUB_REPOSITORY")}/actions/secrets`,{headers:{Authorization:`Bearer ${env("GITHUB_TOKEN")}`,Accept:"application/vnd.github+json","X-GitHub-Api-Version":"2022-11-28","User-Agent":"Arshad-Media-Admin"}});
    if(!response.ok) return new Set<string>(); const body=await response.json(); return new Set<string>((body.secrets||[]).map((x:any)=>x.name));
  } catch { return new Set<string>(); }
}

async function authenticate(req: Request, bodyDevice: any = {}) {
  const raw = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") || ""; if (!raw) return null;
  const now = new Date(); const deviceHash=await hmac(`${String(bodyDevice.id||"")}|${req.headers.get("user-agent")||""}`,env("OTP_HASH_SECRET")); const tokenHash = await digest(`${raw}|${deviceHash}`);
  const { data } = await db.from("admin_sessions").select("id,expires_at,revoked_at").eq("token_hash", tokenHash).maybeSingle();
  if (!data || data.revoked_at || new Date(data.expires_at) <= now) return null;
  const expires = new Date(now.getTime() + idleSeconds * 1000).toISOString();
  await db.from("admin_sessions").update({ last_seen_at: now.toISOString(), expires_at: expires }).eq("id", data.id);
  return { id: data.id, tokenHash };
}

async function requestOtp(req: Request, device: any = {}) {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  const userAgent=req.headers.get("user-agent")||""; const deviceHash=await hmac(`${String(device.id||"")}|${userAgent}`,env("OTP_HASH_SECRET"));
  const requesterHash = await hmac(ip, env("OTP_HASH_SECRET")); const requesterKey=`${requesterHash}:${deviceHash}`; const since = new Date(Date.now() - 60_000).toISOString(); const hourAgo=new Date(Date.now()-3600_000).toISOString();
  const { count } = await db.from("admin_login_otps").select("id", { count: "exact", head: true }).eq("requester_hash", requesterKey).gte("created_at", since);
  if ((count || 0) > 0) return json({ error: "Please wait one minute before requesting another code." }, 429);
  const {count:ipHourly}=await db.from("admin_login_otps").select("id",{count:"exact",head:true}).like("requester_hash",`${requesterHash}:%`).gte("created_at",hourAgo); const {count:deviceHourly}=await db.from("admin_login_otps").select("id",{count:"exact",head:true}).like("requester_hash",`%:${deviceHash}`).gte("created_at",hourAgo); const {count:globalHourly}=await db.from("admin_login_otps").select("id",{count:"exact",head:true}).gte("created_at",hourAgo);
  if((ipHourly||0)>=5||(deviceHourly||0)>=5||(globalHourly||0)>=20) return json({error:"Too many login requests. Try again later."},429);
  const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, "0");
  const otpHash = await hmac(code, env("OTP_HASH_SECRET")); const expiresAt = new Date(Date.now() + otpSeconds * 1000).toISOString();
  const maskedIp=ip.includes(":")?ip.split(":").slice(0,4).join(":")+"::":ip.split(".").map((v,i)=>i===3?"x":v).join(".");
  const metadata={browser:String(device.browser||"").slice(0,180),platform:String(device.platform||"").slice(0,80),timezone:String(device.timezone||"").slice(0,80),language:String(device.language||"").slice(0,30),screen:String(device.screen||"").slice(0,30)};
  const { data, error } = await db.from("admin_login_otps").insert({ otp_hash: otpHash, requester_hash: requesterKey, expires_at: expiresAt }).select("id").single();
  if (error) throw error;
  await db.from("state").upsert({key:`admin_security:otp:${data.id}`,value:JSON.stringify({created_at:new Date().toISOString(),ip_masked:maskedIp,...metadata})});
  try { await telegram("sendMessage", { chat_id: env("TELEGRAM_CHAT_ID"), text: `Arshad Media Studio login code: ${code}\n\nUse it only on your admin website. It expires in 15 minutes.` }); }
  catch (error) { await db.from("admin_login_otps").delete().eq("id", data.id); throw error; }
  return json({ challenge_id: data.id, expires_in: otpSeconds });
}

async function verifyOtp(body: any) {
  const id = String(body.challenge_id || ""); const code = String(body.code || ""); if (!/^\d{6}$/.test(code)) return json({ error: "Enter the 6-digit code." }, 400);
  const { data } = await db.from("admin_login_otps").select("*").eq("id", id).maybeSingle();
  if (!data || data.consumed_at || new Date(data.expires_at) <= new Date()) return json({ error: "OTP expired. Request a new code." }, 401);
  if (data.attempts >= 5) return json({ error: "Too many attempts. Request a new code." }, 429);
  const actual = await hmac(code, env("OTP_HASH_SECRET"));
  const deviceHash=String(body.__device_hash||""); if(!String(data.requester_hash||"").endsWith(`:${deviceHash}`)) return json({error:"This code must be used on the same device that requested it."},401);
  if (actual !== data.otp_hash) { await db.from("admin_login_otps").update({ attempts: data.attempts + 1 }).eq("id", id); return json({ error: "Incorrect OTP." }, 401); }
  await db.from("admin_login_otps").update({ consumed_at: new Date().toISOString() }).eq("id", id);
  const token = randomToken(); const tokenHash = await digest(`${token}|${deviceHash}`); const expires = new Date(Date.now() + idleSeconds * 1000).toISOString();
  const { data:sessionRow,error } = await db.from("admin_sessions").insert({ token_hash: tokenHash, expires_at: expires }).select("id").single(); if (error) throw error;
  await db.from("state").upsert({key:`admin_security:session:${sessionRow.id}`,value:JSON.stringify({created_at:new Date().toISOString(),device_bound:true})});
  return json({ session_token: token, expires_in: idleSeconds });
}

async function overview() {
  const { data: jobs = [] } = await db.from("jobs").select("id,title,topic,status,created_at,expires_at,error,youtube_url,narration_language,subtitle_language,privacy_status,voice_label,visual_mode").order("created_at", { ascending: false }).limit(100);
  const { data: states = [] } = await db.from("state").select("key,value"); const state = Object.fromEntries(states.map((x:any)=>[x.key,x.value]));
  const { data: setting } = await db.from("app_settings").select("settings").eq("id", "default").maybeSingle(); const s = setting?.settings || {};
  let status = state.generation_status || "idle"; let stage = state.generation_stage || "Ready for a new video";
  const startedAt = state.generation_started_at || "";
  if (status === "running" && startedAt && Date.now() - new Date(startedAt).getTime() > 30 * 60_000) { status = "stale"; stage = "The last generation stopped reporting. Open History or start a new run."; }
  const latest = jobs[0] || null;
  const active = jobs.find((j:any)=>["awaiting_approval","approved","uploading"].includes(j.status)) || null;
  const failure = jobs.find((j:any)=>["failed","upload_failed"].includes(j.status)) || null;
  return { status, stage, started_at:startedAt, trigger:state.generation_trigger || "", error:state.generation_error || failure?.error || "", current_job:active || latest, latest_job:latest,
    total: jobs.length, pending: jobs.filter((j:any)=>j.status === "awaiting_approval").length, approved:jobs.filter((j:any)=>["approved","uploading"].includes(j.status)).length, uploaded: jobs.filter((j:any)=>j.status === "uploaded").length, failed: jobs.filter((j:any)=>["failed","upload_failed","expired"].includes(j.status)).length,
    selection: { audio: state.requested_language || s.audio_language || "English", subtitles: state.requested_subtitles || s.subtitle_language || "Hindi", privacy: state.requested_privacy || s.privacy || "private", visuals: state.requested_visuals || (s.visual_mode === "cards_only" ? "Designed cards" : "Multi-source images"), voice: state.requested_voice || "Automatic matching voice", duration:Number(s.duration || 60), city:s.city || "India-wide" } };
}

async function analytics(body: any) {
  const days = Math.min(365, Math.max(1, Number(body.days || 30))); const since = new Date(Date.now() - days * 86400000).toISOString();
  let query = db.from("usage_events").select("provider,metric,amount,created_at,details").gte("created_at", since).order("created_at"); if (body.provider && body.provider !== "all") query = query.eq("provider", body.provider); if (body.metric && body.metric !== "all") query = query.eq("metric", body.metric);
  const { data: usage = [] } = await query; const summaries = new Map<string,number>();
  const usageDaily:any[] = [];
  for (const row of usage) { const day = row.created_at.slice(0,10); const series=`${row.provider} · ${row.metric.replaceAll("_"," ")}`; usageDaily.push({day,series,total:Number(row.amount),provider:row.provider,metric:row.metric}); const key=`${row.provider}|${row.metric}`; summaries.set(key,(summaries.get(key)||0)+Number(row.amount)); }
  const { data: jobs = [] } = await db.from("jobs").select("id,title,status,error,created_at").gte("created_at", since).order("created_at");
  const reasons = new Map<string,number>(); const failureDaily:any[]=[]; const jobDaily:any[]=[]; const statusTotals=new Map<string,number>();
  for (const row of jobs) {
    const day=String(row.created_at).slice(0,10); const status=String(row.status); jobDaily.push({day,series:status.replaceAll("_"," "),total:1}); statusTotals.set(status,(statusTotals.get(status)||0)+1);
    if (["failed","upload_failed","expired"].includes(status)) { const reason=status==="expired"?"Approval expired":String(row.error||status.replaceAll("_"," ")).replace(/https?:\/\/\S+/g,"[service]").slice(0,80); reasons.set(reason,(reasons.get(reason)||0)+1); failureDaily.push({day,series:reason,total:1}); }
  }
  return { usage_daily:usageDaily, job_daily:jobDaily, failure_daily:failureDaily,
    summary:[...summaries].map(([key,total])=>{const [provider,metric]=key.split("|");return{provider,metric,total}}).sort((a,b)=>b.total-a.total),
    failures:[...reasons].map(([reason,total])=>({reason,total})).sort((a,b)=>b.total-a.total),
    recent_failures:jobs.filter((j:any)=>["failed","upload_failed","expired"].includes(j.status)).slice(-10).reverse(),
    status_totals:[...statusTotals].map(([status,total])=>({status,total})), providers:[...new Set(usage.map((r:any)=>r.provider))].sort(), metrics:[...new Set(usage.map((r:any)=>r.metric))].sort() };
}

async function dispatch(inputs: any) {
  const { data: setting } = await db.from("app_settings").select("settings").eq("id","default").maybeSingle(); const saved=setting?.settings||{}; inputs={...saved,...inputs};
  const allowedLanguage = ["English","Hindi"].includes(inputs.audio_language) ? inputs.audio_language : "English"; const subtitles = ["English","Hindi"].includes(inputs.subtitle_language) ? inputs.subtitle_language : "Hindi"; const privacy = ["private","unlisted","public"].includes(inputs.privacy) ? inputs.privacy : "private";
  let voiceId=String(inputs.voice_id||"").slice(0,120); if (/^\d+$/.test(voiceId)) { const {data:profile}=await db.from("voice_profiles").select("voice_id").eq("id",Number(voiceId)).maybeSingle(); voiceId=profile?.voice_id||""; }
  const guidance=[String(inputs.editorial_rule||"").trim(),String(inputs.guidance||"").trim()].filter(Boolean).join(" ").slice(0,500);
  await githubDispatch(env("GITHUB_WORKFLOW","generate-video.yml"), { audio_language:allowedLanguage, subtitle_language:subtitles, privacy,
    manual_topic:inputs.topic_mode === "manual" ? String(inputs.manual_topic||"").slice(0,160) : "", guidance, allow_another_today:String(Boolean(inputs.allow_another_today)),
    voice_id:voiceId, visual_mode:inputs.visual_mode === "cards_only" ? "cards_only" : "multi_source", duration:String([45,60].includes(Number(inputs.duration))?Number(inputs.duration):60), country:String(inputs.country||"IN").slice(0,2).toUpperCase(), city:String(inputs.city||"").slice(0,80), llm_provider:inputs.llm_provider==="anthropic"?"anthropic":"gemini", tts_provider:["local","auto","elevenlabs"].includes(inputs.tts_provider)?inputs.tts_provider:"local" });
  await db.from("state").upsert([{key:"generation_status",value:"queued"},{key:"generation_stage",value:"GitHub accepted the request; a runner will start shortly"},{key:"generation_started_at",value:new Date().toISOString()},{key:"generation_trigger",value:"Admin dashboard"}]);
  return { ok:true, message:"Generation queued. Refresh Overview in a few seconds to follow progress." };
}

async function configureTelegramWebhook() {
  const source=env("TELEGRAM_WEBHOOK_SECRET") || env("SESSION_SIGNING_SECRET"); if(!source) throw new Error("Session signing secret is not configured."); const secret=await digest(source);
  const url=`${env("SUPABASE_URL")}/functions/v1/telegram-webhook`;
  await telegram("setWebhook", {url,secret_token:secret,allowed_updates:["callback_query"],drop_pending_updates:false});
  return {ok:true,url};
}

async function resend(jobId: string) {
  const { data: job } = await db.from("jobs").select("*").eq("id", jobId).maybeSingle(); if (!job) throw new Error("Video was not found.");
  if (job.video_path?.startsWith("http")) await telegram("sendVideo", { chat_id:env("TELEGRAM_CHAT_ID"), video:job.video_path, caption:`Review this video before upload: ${job.title} · ${job.id}`, supports_streaming:true });
  if (job.thumbnail_path?.startsWith("http")) await telegram("sendPhoto", { chat_id:env("TELEGRAM_CHAT_ID"), photo:job.thumbnail_path, caption:`YouTube thumbnail preview: ${job.title} · ${job.id}` });
  const sources = (()=>{try{return JSON.parse(job.sources_json)}catch{return[]}})(); const sourceText = sources.slice(0,8).map((s:any)=>`• ${s.title} — ${s.url}`).join("\n");
  await telegram("sendMessage", { chat_id:env("TELEGRAM_CHAT_ID"), text:`${job.title}\n\nPrivacy after approval: ${job.privacy_status}\n\n${job.description}\n\nSOURCES\n${sourceText}\n\nApproval expires: ${job.expires_at}`.slice(0,3900), reply_markup:{ inline_keyboard:[[{text:"Approve and upload",callback_data:`approve:${job.id}`},{text:"Reject",callback_data:`reject:${job.id}`}]] } });
  await db.from("jobs").update({ status:"awaiting_approval", error:null }).eq("id",jobId); return {ok:true};
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status:204, headers:cors });
  if (req.method !== "POST" || req.headers.get("origin") !== origin) return json({ error:"Not allowed." }, 403);
  try {
    const body = await req.json(); const action = String(body.action || ""); body.__device_hash=await hmac(`${String(body.device?.id||"")}|${req.headers.get("user-agent")||""}`,env("OTP_HASH_SECRET"));
    if (action === "request_otp") return requestOtp(req,body.device||{}); if (action === "verify_otp") return verifyOtp(body);
    const session = await authenticate(req,body.device||{}); if (!session) return json({ error:"Session expired or device changed. Login again." }, 401);
    if (action === "logout") { await db.from("admin_sessions").update({ revoked_at:new Date().toISOString() }).eq("id",session.id); return json({ok:true}); }
    if (action === "overview") return json(await overview());
    if (action === "history") { const {data=[]}=await db.from("jobs").select("*").order("created_at",{ascending:false}).limit(100); return json({jobs:data}); }
    if (action === "analytics") return json(await analytics(body));
    if (action === "voices") { const {data=[]}=await db.from("voice_profiles").select("*").order("language").order("name"); return json({voices:[{id:"en-in",name:"Aman",language:"English",provider:"Free local"},{id:"hi",name:"Lekha",language:"Hindi",provider:"Free local"},...data.map((v:any)=>({...v,provider:"ElevenLabs"}))]}); }
    if (action === "add_voice") { const {error}=await db.from("voice_profiles").insert({name:String(body.name||"").slice(0,60),language:String(body.language||"Multilingual"),voice_id:String(body.voice_id||"").slice(0,100),created_at:new Date().toISOString()});if(error)throw error;return json({ok:true}); }
    if (action === "settings") { const {data}=await db.from("app_settings").select("settings").eq("id","default").single();return json({settings:data?.settings||{}}); }
    if (action === "save_settings") { const clean={...body.settings,duration:[45,60].includes(Number(body.settings?.duration))?Number(body.settings.duration):60,privacy:["private","unlisted","public"].includes(body.settings?.privacy)?body.settings.privacy:"private",family_safe:true};const {error}=await db.from("app_settings").upsert({id:"default",settings:clean,updated_at:new Date().toISOString()});if(error)throw error;return json({ok:true}); }
    if (action === "secrets_status") { let webhook=false; try { const info=await telegram("getWebhookInfo",{}); webhook=Boolean(info?.result?.url?.includes("telegram-webhook")); } catch {} const names=await githubSecretNames(); return json({secrets:{github:Boolean(env("GITHUB_TOKEN")),telegram:Boolean(env("TELEGRAM_BOT_TOKEN")&&env("TELEGRAM_CHAT_ID")),cloudinary:names.has("CLOUDINARY_URL")||Boolean(env("CLOUDINARY_URL")),database:names.has("DATABASE_URL")||Boolean(env("SUPABASE_URL")),gemini:names.has("GEMINI_API_KEY"),tavily:names.has("TAVILY_API_KEY"),youtube:names.has("YOUTUBE_TOKEN_JSON")&&names.has("YOUTUBE_CLIENT_SECRETS_JSON"),approval_webhook:webhook}}); }
    if (action === "configure_telegram_webhook") return json(await configureTelegramWebhook());
    if (action === "generate") return json(await dispatch(body.inputs||{}));
    if (action === "resend_approval") return json(await resend(String(body.job_id||"")));
    if (action === "delete_job") { const id=String(body.job_id||"");const {error}=await db.from("jobs").delete().eq("id",id);if(error)throw error;return json({ok:true}); }
    return json({error:"Unknown action."},400);
  } catch (error) { console.error(error instanceof Error ? error.name : "RequestError"); return json({error:safeError(error)},500); }
});

