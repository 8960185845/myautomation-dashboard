import { useCallback, useEffect, useState } from "react";

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL || "https://urmbhwxlqdixvhajoimp.supabase.co";
const PUBLIC_KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || "";
const API_URL = `${SUPABASE_URL}/functions/v1/admin-api`;
const PREVIEW = new URLSearchParams(location.search).get("preview") === "1";
const baseNav = ["Overview", "Generate", "Manual upload", "History", "Analytics", "Voice profiles", "Customization", "Secrets"];

const formatDate = (value) =>
  value ? new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value)) : "—";

const deviceMeta = () => {
  let id = localStorage.getItem("admin_device_id");
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem("admin_device_id", id);
  }
  return {
    id,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    language: navigator.language,
    platform: navigator.userAgentData?.platform || navigator.platform || "unknown",
    browser:
      navigator.userAgentData?.brands?.map((x) => `${x.brand} ${x.version}`).join(", ") ||
      navigator.userAgent.slice(0, 160),
    screen: `${screen.width}x${screen.height}`,
  };
};

const emptyStore = {
  overview: {
    status: "idle",
    stage: "Loading status…",
    total: 0,
    pending: 0,
    approved: 0,
    uploaded: 0,
    failed: 0,
    current_job: null,
    selection: {
      audio: "English",
      subtitles: "Hindi",
      privacy: "private",
      visuals: "Multi-source images",
      voice: "Automatic",
      duration: 60,
      city: "India-wide",
    },
  },
  jobs: [],
  analytics: {
    usage_daily: [],
    job_daily: [],
    failure_daily: [],
    failures: [],
    recent_failures: [],
    status_totals: [],
    providers: [],
    metrics: [],
    summary: [],
  },
  voices: [],
  settings: {
    audio_language: "English",
    subtitle_language: "Hindi",
    privacy: "private",
    duration: 60,
    country: "IN",
    city: "Mumbai",
    visual_mode: "multi_source",
    llm_provider: "gemini",
    tts_provider: "local",
    family_safe: true,
  },
  secrets: {},
  secretLocations: {},
  secretDetails: {},
  secretsCheckedAt: "",
  user: null,
};

const demo = {
  overview: {
    status: "running",
    stage: "Generating narration and video",
    started_at: new Date(Date.now() - 180000).toISOString(),
    trigger: "Admin dashboard",
    total: 8,
    pending: 1,
    approved: 0,
    uploaded: 6,
    failed: 1,
    current_job: {
      id: "sample-1",
      title: "Mumbai Metro expands late-night services",
      status: "awaiting_approval",
      created_at: new Date().toISOString(),
    },
    selection: {
      audio: "English",
      subtitles: "Hindi",
      privacy: "private",
      visuals: "Multi-source images",
      voice: "Aman",
      duration: 60,
      city: "Mumbai",
    },
  },
  jobs: [
    {
      id: "sample-1",
      title: "Mumbai Metro expands late-night services",
      topic: "City updates",
      status: "awaiting_approval",
      privacy_status: "private",
      created_at: new Date().toISOString(),
      description: "A concise, source-backed update explaining the new routes, timings and commuter impact.",
      narration_language: "English",
      subtitle_language: "Hindi",
      voice_label: "Aman",
      visual_mode: "Multi-source images",
    },
  ],
  analytics: {
    usage_daily: [
      { day: "2026-12-01", series: "gemini · input tokens", total: 5100 },
      { day: "2026-12-02", series: "gemini · input tokens", total: 3900 },
      { day: "2026-12-03", series: "gemini · input tokens", total: 4700 },
    ],
    job_daily: [{ day: "2026-12-03", series: "uploaded", total: 1 }],
    failure_daily: [],
    failures: [],
    recent_failures: [],
    status_totals: [{ status: "uploaded", total: 6 }],
    providers: ["gemini", "tavily"],
    metrics: ["input_tokens", "output_tokens", "searches"],
    summary: [{ provider: "gemini", metric: "input_tokens", total: 22800 }],
  },
  voices: [
    { id: "en-in", name: "English India", language: "English", provider: "Free Linux voice" },
    { id: "hi", name: "Hindi India", language: "Hindi", provider: "Free Linux voice" },
    { id: 101, name: "Roger", language: "English", provider: "ElevenLabs", voice_id: "CwhRBWXzGAHq8TQ4Fs17" },
  ],
  settings: emptyStore.settings,
  secrets: {
    login_credentials: true,
    github: true,
    telegram: true,
    cloudinary: true,
    database: true,
    gemini: true,
    tavily: true,
    youtube: true,
    approval_webhook: true,
  },
  secretLocations: {},
  secretDetails: {},
  secretsCheckedAt: new Date().toISOString(),
  user: { username: "preview", display_name: "Preview", role: "superadmin" },
};

async function callApi(action, payload = {}, session = "") {
  if (PREVIEW) {
    if (action === "history") return { jobs: demo.jobs };
    if (action === "secrets_status")
      return { secrets: demo.secrets, locations: {}, details: {}, checked_at: new Date().toISOString() };
    if (action === "me") return { user: demo.user };
    return demo[action] ?? { ok: true };
  }
  if (!PUBLIC_KEY) throw new Error("Dashboard public key is not configured yet.");
  const response = await fetch(API_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: PUBLIC_KEY,
      ...(session ? { Authorization: `Bearer ${session}` } : {}),
    },
    body: JSON.stringify({ action, device: deviceMeta(), ...payload }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || `Request failed (${response.status})`);
  return body;
}

function Login({ onLogin }) {
  const [mode, setMode] = useState("login");
  const [challenge, setChallenge] = useState("");
  const [code, setCode] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [credentials, setCredentials] = useState({ username: "", password: "" });
  const [nextPassword, setNextPassword] = useState({ password: "", confirm: "" });

  const requestOtp = async () => {
    setBusy(true);
    setError("");
    try {
      const data = await callApi("request_otp", credentials);
      setChallenge(data.challenge_id);
      setNotice("A 6-digit code was sent to your assigned Telegram chat. It expires in 15 minutes and works only on this device.");
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const verify = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const data = PREVIEW
        ? { session_token: "preview", user: demo.user }
        : await callApi("verify_otp", { challenge_id: challenge, code });
      if (mode === "change") {
        if (nextPassword.password !== nextPassword.confirm) throw new Error("New passwords do not match.");
        await callApi(
          "change_own_password",
          { current_password: credentials.password, new_password: nextPassword.password },
          data.session_token
        );
        await callApi("logout", {}, data.session_token);
        setChallenge("");
        setCode("");
        setMode("login");
        setCredentials({ username: credentials.username, password: "" });
        setNextPassword({ password: "", confirm: "" });
        setNotice("Password changed. Sign in with your new password.");
        return;
      }
      onLogin(data.session_token, data.user);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="login-shell">
      <section className="login-brand">
        <span className="brand-mark">AM</span>
        <p>Private administration</p>
        <h1>Arshad Media Studio</h1>
        <p className="login-copy">Secure control for video generation, approvals, publishing and usage.</p>
      </section>
      <section className="login-card">
        <span className="eyebrow">SECURE ACCESS</span>
        <h2>{mode === "change" ? "Change your password" : "Sign in, then verify with Telegram"}</h2>
        <p className="muted">
          {mode === "change"
            ? "Confirm your current password and Telegram OTP before setting a new password."
            : "Every account requires its password and a device-bound OTP. Login alerts include the account, IP, browser and device details."}
        </p>
        {!challenge ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (mode === "change" && nextPassword.password !== nextPassword.confirm) {
                setError("New passwords do not match.");
                return;
              }
              PREVIEW ? onLogin("preview", demo.user) : requestOtp();
            }}
          >
            <label>
              Username
              <input
                autoComplete="username"
                required
                value={credentials.username}
                onChange={(e) => setCredentials({ ...credentials, username: e.target.value })}
              />
            </label>
            <label>
              {mode === "change" ? "Current password" : "Password"}
              <input
                type="password"
                autoComplete="current-password"
                required
                minLength="12"
                value={credentials.password}
                onChange={(e) => setCredentials({ ...credentials, password: e.target.value })}
              />
            </label>
            {mode === "change" && (
              <>
                <label>
                  New password
                  <input
                    type="password"
                    autoComplete="new-password"
                    required
                    minLength="12"
                    value={nextPassword.password}
                    onChange={(e) => setNextPassword({ ...nextPassword, password: e.target.value })}
                  />
                </label>
                <label>
                  Confirm new password
                  <input
                    type="password"
                    autoComplete="new-password"
                    required
                    minLength="12"
                    value={nextPassword.confirm}
                    onChange={(e) => setNextPassword({ ...nextPassword, confirm: e.target.value })}
                  />
                </label>
              </>
            )}
            <button className="primary wide" disabled={busy}>
              {busy ? "Checking…" : PREVIEW ? "Open preview dashboard" : "Continue with Telegram OTP"}
            </button>
            <button
              type="button"
              className="link-button"
              onClick={() => {
                setMode(mode === "login" ? "change" : "login");
                setError("");
                setNotice("");
              }}
            >
              {mode === "login" ? "Change my password" : "Back to sign in"}
            </button>
          </form>
        ) : (
          <form onSubmit={verify}>
            <label>
              6-digit code
              <input
                autoFocus
                inputMode="numeric"
                pattern="[0-9]{6}"
                maxLength="6"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                placeholder="000000"
              />
            </label>
            <button className="primary wide" disabled={busy || code.length !== 6}>
              {busy ? "Checking…" : mode === "change" ? "Verify and change password" : "Verify and login"}
            </button>
            <button
              type="button"
              className="link-button"
              onClick={() => {
                setChallenge("");
                setCode("");
                setNotice("");
              }}
            >
              Use different login details
            </button>
          </form>
        )}
        {notice && <p className="notice success">{notice}</p>}
        {error && <p className="notice error">{error}</p>}
        {!PUBLIC_KEY && !PREVIEW && (
          <p className="notice warning">
            Deployment is waiting for the public Supabase key. Add the GitHub repository variable, then redeploy Pages.
          </p>
        )}
      </section>
    </main>
  );
}

function Header({ title, subtitle, onRefresh, onLogout, busy, onMenu }) {
  return (
    <header className="page-header">
      <div>
        <button className="menu-button" onClick={onMenu}>
          ☰ Menu
        </button>
        <h1>{title}</h1>
        <p>{subtitle}</p>
      </div>
      <div className="header-actions">
        <button className="secondary" onClick={onRefresh} disabled={busy}>
          {busy ? "Refreshing…" : "Refresh"}
        </button>
        <button className="secondary" onClick={onLogout}>
          Logout
        </button>
      </div>
    </header>
  );
}

function StatusPill({ status }) {
  return <span className={`status ${status}`}>{String(status || "unknown").replaceAll("_", " ")}</span>;
}

function Metric({ label, value, hint }) {
  return (
    <article className="metric">
      <span>{label}</span>
      <strong>{value ?? 0}</strong>
      {hint && <small>{hint}</small>}
    </article>
  );
}

function Overview({ data, navigate }) {
  const current = data.selection || {};
  const steps = ["Queued", "Research", "Video", "Your approval", "YouTube"];
  const progress = Math.max(0, Math.min(100, Number(data.progress || 0)));
  const active = ["approved", "uploading", "uploaded"].includes(data.status)
    ? 4
    : data.pending > 0 || data.status === "awaiting_approval"
    ? 3
    : progress >= 94
    ? 3
    : progress >= 55
    ? 2
    : progress >= 5
    ? 1
    : 0;

  return (
    <>
      <section className="overview-grid">
        <article className="panel status-panel">
          <div className="status-line">
            <StatusPill status={data.status} />
            {data.started_at && <span>Started {formatDate(data.started_at)}</span>}
          </div>
          <h2>{data.stage || "Ready for a new video"}</h2>
          <p>
            {["queued", "running", "approved", "uploading"].includes(data.status)
              ? "Live status refreshes every 5 seconds. You can leave this page open or return later."
              : "A finished draft always goes to Telegram for your approval before YouTube upload."}
          </p>
          {["queued", "running"].includes(data.status) && (
            <div className="live-progress">
              <div>
                <span>Overall progress</span>
                <strong>{progress}%</strong>
              </div>
              <progress max="100" value={progress} />
              <small>Last update: {formatDate(data.updated_at || data.started_at)}</small>
            </div>
          )}
          {data.error && <p className="notice error">{data.error}</p>}
          <ol className="stage-track">
            {steps.map((label, index) => (
              <li key={label} className={index < active ? "done" : index === active ? "active" : ""}>
                <span>{index < active ? "✓" : index + 1}</span>
                <small>{label}</small>
              </li>
            ))}
          </ol>
          <div className="button-row">
            <button className="primary" onClick={() => navigate("Generate")}>
              Create video
            </button>
            {(data.pending > 0 || data.approved > 0 || data.current_job) && (
              <button className="secondary" onClick={() => navigate("History")}>
                Open current video
              </button>
            )}
          </div>
        </article>
        <article className="panel selection-card">
          <span className="section-label">CURRENT OUTPUT</span>
          <dl>
            <div>
              <dt>Audio</dt>
              <dd>{current.audio || "English"}</dd>
            </div>
            <div>
              <dt>Subtitles</dt>
              <dd>{current.subtitles || "Hindi"}</dd>
            </div>
            <div>
              <dt>Privacy</dt>
              <dd>{current.privacy || "private"}</dd>
            </div>
            <div>
              <dt>Visuals</dt>
              <dd>{current.visuals || "Multi-source images"}</dd>
            </div>
            <div>
              <dt>Voice</dt>
              <dd>{current.voice || "Automatic"}</dd>
            </div>
            <div>
              <dt>Length / location</dt>
              <dd>
                {current.duration || 60}s · {current.city || "India-wide"}
              </dd>
            </div>
          </dl>
          <button className="text-action" onClick={() => navigate("Customization")}>
            Change defaults
          </button>
        </article>
      </section>
      <section className="metrics-grid">
        <Metric label="Total videos" value={data.total} />
        <Metric label="Awaiting your approval" value={data.pending} />
        <Metric label="Uploaded" value={data.uploaded} />
        <Metric label="Needs attention" value={data.failed} />
      </section>
      {data.current_job && (
        <article className="panel current-job">
          <div>
            <span className="section-label">CURRENT / LATEST VIDEO</span>
            <h3>{data.current_job.title}</h3>
            <p>
              {data.current_job.topic || "Video generation"} · {formatDate(data.current_job.created_at)}
            </p>
          </div>
          <div>
            <StatusPill status={data.current_job.status} />
            <button className="text-action" onClick={() => navigate("History")}>
              View details
            </button>
          </div>
        </article>
      )}
      <details className="panel collapsible">
        <summary>How publishing works</summary>
        <div className="details-body">
          <ol className="flow-list">
            <li>Choose a topic or let the app find one.</li>
            <li>Verify sources and prepare a complete 45–60 second script.</li>
            <li>Create narration, multiple visuals and bottom subtitles.</li>
            <li>Approve the finished draft privately in Telegram.</li>
            <li>Upload to YouTube using the selected privacy.</li>
          </ol>
        </div>
      </details>
    </>
  );
}

function Generate({ data, voices, session, onDone }) {
  const defaults = data || emptyStore.settings;
  const [form, setForm] = useState({
    topic_mode: "auto",
    manual_topic: "",
    guidance: "",
    audio_language: defaults.audio_language || "English",
    subtitle_language: defaults.subtitle_language || "Hindi",
    privacy: defaults.privacy || "private",
    duration: Number(defaults.duration || 60),
    voice_id: "",
    visual_mode: defaults.visual_mode || "multi_source",
    allow_another_today: false,
  });

  useEffect(() => {
    if (!data) return;
    setForm((prev) => ({
      ...prev,
      audio_language: data.audio_language || prev.audio_language,
      subtitle_language: data.subtitle_language || prev.subtitle_language,
      privacy: data.privacy || prev.privacy,
      duration: Number(data.duration || prev.duration || 60),
      visual_mode: data.visual_mode || prev.visual_mode,
    }));
  }, [data]);

  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const set = (key, value) => setForm((v) => ({ ...v, [key]: value }));

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = await callApi("generate", { inputs: form }, session);
      setMessage(result.message || "Generation queued in GitHub Actions.");
      onDone?.();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const compatible = voices.filter((v) => v.language === form.audio_language || v.language === "Multilingual");

  return (
    <form className="generate-layout" onSubmit={submit}>
      <article className="panel form-panel">
        <span className="section-label">CONTENT</span>
        <h2>Create a sourced video</h2>
        <p className="muted">
          One complete story with a strong opening, useful facts and a clear ending. Adult and inappropriate topics are blocked.
        </p>
        <div className="segmented">
          <button
            type="button"
            className={form.topic_mode === "auto" ? "active" : ""}
            onClick={() => set("topic_mode", "auto")}
          >
            Automatic topic
          </button>
          <button
            type="button"
            className={form.topic_mode === "manual" ? "active" : ""}
            onClick={() => set("topic_mode", "manual")}
          >
            Manual topic
          </button>
        </div>
        {form.topic_mode === "manual" && (
          <label>
            Topic or prompt
            <input
              required
              value={form.manual_topic}
              onChange={(e) => set("manual_topic", e.target.value)}
              placeholder="Example: Mumbai Metro’s newest route and commuter impact"
              maxLength="160"
            />
          </label>
        )}
        <label>
          Presentation guidance <span className="optional">optional</span>
          <textarea
            value={form.guidance}
            onChange={(e) => set("guidance", e.target.value)}
            placeholder="Angle, audience or key facts to emphasize"
            maxLength="500"
          />
        </label>
      </article>
      <aside className="panel form-panel">
        <span className="section-label">OUTPUT</span>
        <h2>Video settings</h2>
        <details open>
          <summary>Language and voice library</summary>
          <div className="details-body two-col">
            <label>
              Audio
              <select
                value={form.audio_language}
                onChange={(e) => {
                  set("audio_language", e.target.value);
                  set("voice_id", "");
                }}
              >
                <option>English</option>
                <option>Hindi</option>
              </select>
            </label>
            <label>
              Subtitles
              <select value={form.subtitle_language} onChange={(e) => set("subtitle_language", e.target.value)}>
                <option>Hindi</option>
                <option>English</option>
              </select>
            </label>
            <label className="span-two">
              Voice
              <select value={form.voice_id} onChange={(e) => set("voice_id", e.target.value)}>
                <option value="">Automatic matching free voice</option>
                {compatible.map((v) => (
                  <option value={v.id} key={v.id}>
                    {v.name} · {v.provider}
                  </option>
                ))}
              </select>
              <small className="muted">Free local voices use no ElevenLabs credits.</small>
            </label>
          </div>
        </details>
        <details open>
          <summary>Renderer, length and privacy</summary>
          <div className="details-body two-col">
            <label>
              Video library / style
              <select value={form.visual_mode} onChange={(e) => set("visual_mode", e.target.value)}>
                <option value="multi_source">FFmpeg + Pillow · source photos with card fallback</option>
                <option value="cards_only">FFmpeg + Pillow · designed information cards</option>
              </select>
            </label>
            <label>
              Duration
              <select value={form.duration} onChange={(e) => set("duration", Number(e.target.value))}>
                <option value="45">45 seconds</option>
                <option value="60">60 seconds</option>
              </select>
            </label>
            <label>
              After approval
              <select value={form.privacy} onChange={(e) => set("privacy", e.target.value)}>
                <option value="private">Private</option>
                <option value="unlisted">Unlisted</option>
                <option value="public">Public</option>
              </select>
            </label>
            <div className="field-align-bottom">
              <label className="check">
                <input
                  type="checkbox"
                  checked={form.allow_another_today}
                  onChange={(e) => set("allow_another_today", e.target.checked)}
                />
                <span>Allow another non-duplicate today</span>
              </label>
            </div>
          </div>
        </details>
        <button className="primary wide" disabled={busy}>
          {busy ? "Queuing…" : "Generate video"}
        </button>
        {message && <p className="notice success">{message}</p>}
        {error && <p className="notice error">{error}</p>}
      </aside>
    </form>
  );
}

function ManualUpload({ session, onDone }) {
  const [form, setForm] = useState({ title: "", description: "", privacy: "private", file: null });
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [status, setStatus] = useState({ type: "", text: "" });

  const submit = async (e) => {
    e.preventDefault();
    if (!form.file) return;
    setBusy(true);
    setStatus({ type: "", text: "" });
    try {
      const signed = await callApi("manual_upload_signature", {}, session);
      const body = new FormData();
      body.append("file", form.file);
      for (const key of ["api_key", "timestamp", "folder", "public_id", "signature"]) {
        body.append(key, String(signed[key]));
      }
      const upload = await new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("POST", `https://api.cloudinary.com/v1_1/${signed.cloud_name}/video/upload`);
        xhr.upload.onprogress = (event) =>
          event.lengthComputable && setProgress(Math.round((event.loaded / event.total) * 100));
        xhr.onload = () =>
          xhr.status < 300 ? resolve(JSON.parse(xhr.responseText)) : reject(new Error("Cloudinary video upload failed."));
        xhr.onerror = () => reject(new Error("Cloudinary video upload failed."));
        xhr.send(body);
      });
      await callApi(
        "manual_upload_complete",
        {
          title: form.title,
          description: form.description,
          privacy: form.privacy,
          video_url: upload.secure_url,
          public_id: upload.public_id,
        },
        session
      );
      setStatus({ type: "success", text: "Video uploaded and sent to Telegram for approval." });
      setForm({ title: "", description: "", privacy: "private", file: null });
      onDone?.();
    } catch (error) {
      setStatus({ type: "error", text: error.message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="panel form-panel">
      <span className="section-label">EXISTING MP4</span>
      <h2>Upload a finished video</h2>
      <p className="muted">The file is sent directly to Cloudinary, then follows the same Telegram approval gate before YouTube.</p>
      <form className="two-col form-aligned" onSubmit={submit}>
        <label>
          Video title
          <input required value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="Enter a clear video title" />
        </label>
        <label>
          MP4 file
          <input
            className="file-input"
            required
            type="file"
            accept="video/mp4"
            onChange={(e) => setForm({ ...form, file: e.target.files?.[0] || null })}
          />
        </label>
        <label className="span-two">
          Description
          <textarea
            required
            value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
            placeholder="Video description and hashtags for YouTube…"
          />
        </label>
        <label>
          Privacy after approval
          <select value={form.privacy} onChange={(e) => setForm({ ...form, privacy: e.target.value })}>
            <option value="private">Private</option>
            <option value="unlisted">Unlisted</option>
            <option value="public">Public</option>
          </select>
        </label>
        <div className="field-align-bottom">
          <button className="primary input-height-btn" disabled={busy}>
            {busy ? `Uploading ${progress}%…` : "Upload and request approval"}
          </button>
        </div>
      </form>
      {status.text && <p className={`notice ${status.type}`}>{status.text}</p>}
    </section>
  );
}

function History({ jobs, session, reload }) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const [working, setWorking] = useState("");
  const [feedback, setFeedback] = useState({ type: "", text: "" });

  const visible = jobs.filter(
    (j) =>
      (status === "all" || j.status === status) &&
      `${j.title || ""} ${j.topic || ""}`.toLowerCase().includes(query.toLowerCase())
  );

  const act = async (action, id) => {
    if (action === "delete_job" && !confirm("Delete this history record and stored media? This will not delete a YouTube video.")) return;
    setWorking(id + action);
    setFeedback({ type: "", text: "" });
    try {
      const res = await callApi(action, { job_id: id }, session);
      setFeedback({
        type: "success",
        text:
          res.message ||
          (action === "retry_upload"
            ? "YouTube upload job triggered in GitHub Actions."
            : action === "resend_approval"
            ? "Approval message sent to Telegram."
            : "Video record deleted."),
      });
      await reload();
    } catch (e) {
      setFeedback({ type: "error", text: e.message });
    } finally {
      setWorking("");
    }
  };

  return (
    <section className="panel history-panel">
      <div className="toolbar">
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search videos by title or topic…" />
        <select value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="all">All statuses</option>
          <option value="awaiting_approval">Awaiting approval</option>
          <option value="approved">Approved (pending upload)</option>
          <option value="uploading">Uploading</option>
          <option value="uploaded">Uploaded</option>
          <option value="upload_failed">Upload failed</option>
          <option value="failed">Failed</option>
          <option value="rejected">Rejected</option>
          <option value="expired">Expired</option>
        </select>
      </div>
      {feedback.text && <p className={`notice ${feedback.type} history-notice`}>{feedback.text}</p>}
      <div className="history-list">
        {visible.map((job) => (
          <article className="history-row" key={job.id}>
            <div className="history-main">
              <div className="history-title">
                <h3>{job.title}</h3>
                <StatusPill status={job.status} />
              </div>
              <p>
                {job.topic} · {formatDate(job.created_at)}
              </p>
              <div className="chips">
                <span>{job.narration_language || "Audio not recorded"}</span>
                <span>Subtitles: {job.subtitle_language || "—"}</span>
                <span>{job.privacy_status || "private"}</span>
              </div>
              {job.status === "approved" && (
                <p className="approved-hint">
                  Approved in Telegram. Click <strong>Upload to YouTube</strong> to start or retry the GitHub Actions upload runner.
                </p>
              )}
              <details>
                <summary>Description and diagnostics</summary>
                <div className="details-body">
                  <p>{job.description}</p>
                  {job.error && <p className="notice error">{job.error}</p>}
                </div>
              </details>
            </div>
            <div className="row-actions">
              {job.video_path && (
                <a className="secondary button-link" href={job.video_path} target="_blank" rel="noreferrer">
                  Preview
                </a>
              )}
              {job.youtube_url && job.youtube_url !== "#" && (
                <a className="secondary button-link" href={job.youtube_url} target="_blank" rel="noreferrer">
                  YouTube
                </a>
              )}
              {["approved", "upload_failed"].includes(job.status) && (
                <button
                  className="primary"
                  disabled={Boolean(working)}
                  onClick={() => act("retry_upload", job.id)}
                >
                  {working === job.id + "retry_upload" ? "Starting…" : "Upload to YouTube"}
                </button>
              )}
              {["awaiting_approval", "rejected", "expired", "upload_failed", "approved"].includes(job.status) && (
                <button
                  className="secondary"
                  disabled={Boolean(working)}
                  onClick={() => act("resend_approval", job.id)}
                >
                  {working === job.id + "resend_approval" ? "Sending…" : "Resend approval"}
                </button>
              )}
              <button className="danger" disabled={Boolean(working)} onClick={() => act("delete_job", job.id)}>
                {working === job.id + "delete_job" ? "Deleting…" : "Delete"}
              </button>
            </div>
          </article>
        ))}
        {!visible.length && (
          <div className="empty-state">
            <h3>No matching videos</h3>
            <p>Change the filters or create a new video.</p>
          </div>
        )}
      </div>
    </section>
  );
}

const palette = ["#2563eb", "#0f9f6e", "#d97706", "#db2777", "#7c3aed", "#dc2626"];

function LineChart({ points = [], label, empty = "No activity in this period." }) {
  const [hoverIndex, setHoverIndex] = useState(null);
  const [normalizeScale, setNormalizeScale] = useState(false);

  const series = [...new Set(points.map((p) => p.series || "Total"))].slice(0, 6);
  const days = [...new Set(points.map((p) => p.day))].sort();
  const totals = new Map();

  points.forEach((p) => {
    const k = `${p.day}|${p.series || "Total"}`;
    totals.set(k, (totals.get(k) || 0) + Number(p.total));
  });

  const globalMax = Math.max(...totals.values(), 1);
  const seriesMaxMap = new Map();
  series.forEach((name) => {
    const m = Math.max(...days.map((d) => totals.get(`${d}|${name}`) || 0), 1);
    seriesMaxMap.set(name, m);
  });

  const minSeriesPeak = series.length > 1 ? Math.min(...seriesMaxMap.values()) : globalMax;
  const hasHugeSpread = series.length > 1 && globalMax / Math.max(minSeriesPeak, 1) > 25;

  const coords = (name) => {
    const denom = normalizeScale ? seriesMaxMap.get(name) || 1 : globalMax;
    return days.map((day, i) => {
      const x = days.length === 1 ? 300 : 36 + (i * 528) / (days.length - 1);
      const value = totals.get(`${day}|${name}`) || 0;
      return { x, y: 180 - (value * 140) / denom, value, day, series: name };
    });
  };

  const handlePointerMove = (e) => {
    if (!days.length) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = ((e.clientX - rect.left) / rect.width) * 600;
    if (days.length === 1) {
      setHoverIndex(0);
      return;
    }
    let closest = 0;
    let bestDist = Infinity;
    days.forEach((_, idx) => {
      const px = 36 + (idx * 528) / (days.length - 1);
      const dist = Math.abs(px - relX);
      if (dist < bestDist) {
        bestDist = dist;
        closest = idx;
      }
    });
    setHoverIndex(closest);
  };

  const activeDay = hoverIndex !== null && days[hoverIndex] ? days[hoverIndex] : null;
  const activeX =
    hoverIndex !== null && days.length
      ? days.length === 1
        ? 300
        : 36 + (hoverIndex * 528) / (days.length - 1)
      : null;

  const activeRows = activeDay
    ? series
        .map((name, i) => ({
          name,
          color: palette[i % palette.length],
          value: totals.get(`${activeDay}|${name}`) || 0,
        }))
        .sort((a, b) => b.value - a.value)
    : [];

  return (
    <div className="chart">
      <div className="chart-heading">
        <div>
          <span>{label}</span>
          {hasHugeSpread && (
            <button
              type="button"
              className={`scale-toggle ${normalizeScale ? "active" : ""}`}
              onClick={() => setNormalizeScale(!normalizeScale)}
            >
              {normalizeScale ? "Relative trend" : "Compare scales"}
            </button>
          )}
        </div>
        <strong>{points.reduce((s, p) => s + Number(p.total), 0).toLocaleString()}</strong>
      </div>
      {series.length > 0 && (
        <div className="chart-legend">
          {series.map((name, i) => (
            <span key={name}>
              <i style={{ background: palette[i % palette.length] }} />
              {name}
            </span>
          ))}
        </div>
      )}
      {points.length ? (
        <div className="chart-stage" onMouseMove={handlePointerMove} onMouseLeave={() => setHoverIndex(null)}>
          <svg viewBox="0 0 600 212" role="img" aria-label={label}>
            <g className="grid-lines">
              <line x1="36" y1="40" x2="564" y2="40" />
              <line x1="36" y1="87" x2="564" y2="87" />
              <line x1="36" y1="133" x2="564" y2="133" />
              <line x1="36" y1="180" x2="564" y2="180" />
            </g>
            {!normalizeScale && (
              <g className="y-labels">
                <text x="30" y="44" textAnchor="end">
                  {globalMax >= 1000 ? `${(globalMax / 1000).toFixed(1)}k` : globalMax}
                </text>
                <text x="30" y="184" textAnchor="end">
                  0
                </text>
              </g>
            )}
            {activeX !== null && (
              <line
                x1={activeX}
                y1="32"
                x2={activeX}
                y2="180"
                stroke="#94a3b8"
                strokeWidth="1.5"
                strokeDasharray="4 4"
              />
            )}
            {series.map((name, i) => {
              const values = coords(name);
              const color = palette[i % palette.length];
              return (
                <g key={name}>
                  {values.length > 1 && (
                    <polyline
                      points={values.map((p) => `${p.x},${p.y}`).join(" ")}
                      fill="none"
                      stroke={color}
                      strokeWidth="3.5"
                      strokeLinejoin="round"
                      strokeLinecap="round"
                    />
                  )}
                  {values.map((p, idx) => {
                    const isHovered = idx === hoverIndex;
                    if (p.value === 0 && !isHovered) return null;
                    return (
                      <circle
                        key={p.day}
                        cx={p.x}
                        cy={p.y}
                        r={isHovered ? "7.5" : "5.5"}
                        fill={color}
                        stroke="#fff"
                        strokeWidth="2.5"
                      />
                    );
                  })}
                </g>
              );
            })}
            <text x={days.length === 1 ? 300 : 36} y="204" textAnchor={days.length === 1 ? "middle" : "start"}>
              {days[0] || ""}
            </text>
            {days.length > 1 && (
              <text x="564" y="204" textAnchor="end">
                {days.at(-1) || ""}
              </text>
            )}
          </svg>
          {activeDay && (
            <div
              className="chart-tooltip"
              style={{
                left: `${Math.min(Math.max((activeX / 600) * 100, 18), 82)}%`,
              }}
            >
              <div className="tooltip-date">{activeDay}</div>
              {activeRows.map((row) => (
                <div className="tooltip-row" key={row.name}>
                  <span>
                    <i style={{ background: row.color }} />
                    {row.name}
                  </span>
                  <strong>{row.value.toLocaleString()}</strong>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="chart-empty">{empty}</div>
      )}
    </div>
  );
}

function Analytics({ data, reload }) {
  const [days, setDays] = useState("30");
  const [provider, setProvider] = useState("all");
  const [metric, setMetric] = useState("all");

  return (
    <>
      <section className="panel filter-bar">
        <div>
          <label>
            Period
            <select value={days} onChange={(e) => setDays(e.target.value)}>
              <option value="7">7 days</option>
              <option value="30">30 days</option>
              <option value="90">90 days</option>
              <option value="365">1 year</option>
            </select>
          </label>
          <label>
            Provider
            <select value={provider} onChange={(e) => setProvider(e.target.value)}>
              <option value="all">All providers</option>
              {(data.providers || []).map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </label>
          <label>
            Metric
            <select value={metric} onChange={(e) => setMetric(e.target.value)}>
              <option value="all">All metrics</option>
              {(data.metrics || []).map((x) => (
                <option key={x} value={x}>
                  {x.replaceAll("_", " ")}
                </option>
              ))}
            </select>
          </label>
        </div>
        <button className="primary" onClick={() => reload({ days, provider, metric })}>
          Apply filters
        </button>
      </section>
      <section className="metrics-grid compact-metrics">
        {(data.summary || []).slice(0, 4).map((s) => (
          <Metric
            key={s.provider + s.metric}
            label={`${s.provider} · ${s.metric.replaceAll("_", " ")}`}
            value={Number(s.total).toLocaleString()}
          />
        ))}
      </section>
      <section className="analytics-grid">
        <article className="panel">
          <LineChart points={data.usage_daily || []} label="Provider usage over time" />
        </article>
        <article className="panel">
          <LineChart points={data.job_daily || []} label="Video outcomes over time" />
        </article>
        <article className="panel">
          <LineChart
            points={data.failure_daily || []}
            label="Failures over time by reason"
            empty="No failures in this period."
          />
        </article>
        <article className="panel failure-panel">
          <div className="chart-heading">
            <span>Failure reasons</span>
            <strong>{(data.failures || []).reduce((s, r) => s + Number(r.total), 0)}</strong>
          </div>
          {(data.failures || []).map((row) => (
            <div className="failure-row" key={row.reason}>
              <div>
                <span>{row.reason}</span>
                <strong>{row.total}</strong>
              </div>
              <progress max={Math.max(...data.failures.map((r) => r.total), 1)} value={row.total} />
            </div>
          ))}
          {!data.failures?.length && <p className="muted">No failures in this period.</p>}
        </article>
      </section>
      <section className="panel analytics-table">
        <span className="section-label">DIAGNOSTICS</span>
        <h2>Recent failures</h2>
        {data.recent_failures?.length ? (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Video</th>
                  <th>Stage</th>
                  <th>Time</th>
                  <th>Reason</th>
                </tr>
              </thead>
              <tbody>
                {data.recent_failures.map((row) => (
                  <tr key={row.id}>
                    <td>{row.title}</td>
                    <td>
                      <StatusPill status={row.status} />
                    </td>
                    <td>{formatDate(row.created_at)}</td>
                    <td>{row.error || "Approval expired"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="muted">No failures need investigation.</p>
        )}
      </section>
    </>
  );
}

function Voices({ voices, session, reload }) {
  const [filter, setFilter] = useState("All");
  const [showAll, setShowAll] = useState(false);
  const [form, setForm] = useState({ name: "", language: "English", voice_id: "" });
  const [editing, setEditing] = useState(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState({ type: "", text: "" });

  const filtered = voices.filter((v) => filter === "All" || v.language === filter);
  const shown = showAll ? filtered : filtered.slice(0, 9);
  const isCustomVoice = (v) => v.provider === "ElevenLabs" || typeof v.id === "number" || /^\d+$/.test(String(v.id));

  const add = async (e) => {
    e.preventDefault();
    setBusy(true);
    setFeedback({ type: "", text: "" });
    try {
      await callApi("add_voice", form, session);
      setFeedback({ type: "success", text: "Voice profile saved." });
      setForm({ name: "", language: "English", voice_id: "" });
      await reload();
    } catch (err) {
      setFeedback({ type: "error", text: err.message });
    } finally {
      setBusy(false);
    }
  };

  const saveEdit = async (e) => {
    e.preventDefault();
    if (!editing) return;
    setBusy(true);
    setFeedback({ type: "", text: "" });
    try {
      await callApi(
        "update_voice",
        { id: editing.id, name: editing.name, language: editing.language, voice_id: editing.voice_id },
        session
      );
      setFeedback({ type: "success", text: `Updated voice "${editing.name}".` });
      setEditing(null);
      await reload();
    } catch (err) {
      setFeedback({ type: "error", text: err.message });
    } finally {
      setBusy(false);
    }
  };

  const removeVoice = async (voice) => {
    if (!confirm(`Remove custom voice "${voice.name}"?`)) return;
    setBusy(true);
    setFeedback({ type: "", text: "" });
    try {
      await callApi("delete_voice", { id: voice.id }, session);
      setFeedback({ type: "success", text: `Removed voice "${voice.name}".` });
      if (editing?.id === voice.id) setEditing(null);
      await reload();
    } catch (err) {
      setFeedback({ type: "error", text: err.message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <section className="panel voices-panel">
        <div className="panel-heading">
          <div>
            <span className="section-label">VOICE LIBRARY</span>
            <h2>Choose and manage voices</h2>
          </div>
          <div className="segmented small">
            {["All", "Hindi", "English", "Multilingual"].map((x) => (
              <button
                key={x}
                type="button"
                className={filter === x ? "active" : ""}
                onClick={() => {
                  setFilter(x);
                  setShowAll(false);
                }}
              >
                {x}
              </button>
            ))}
          </div>
        </div>

        {feedback.text && <p className={`notice ${feedback.type}`}>{feedback.text}</p>}

        <div className="voice-grid">
          {shown.map((v) => {
            const custom = isCustomVoice(v);
            return (
              <article className="voice-card" key={v.id}>
                <span className="voice-avatar">{v.name.slice(0, 2).toUpperCase()}</span>
                <div className="voice-info">
                  <strong>{v.name}</strong>
                  <p>
                    {v.language} · {v.provider || "Saved profile"}
                  </p>
                  {custom && v.voice_id && <small className="voice-id-chip">ID: {v.voice_id}</small>}
                </div>
                {custom && (
                  <div className="voice-actions">
                    <button
                      type="button"
                      className="secondary compact-btn"
                      disabled={busy}
                      onClick={() =>
                        setEditing({
                          id: v.id,
                          name: v.name,
                          language: v.language || "English",
                          voice_id: v.voice_id || "",
                        })
                      }
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      className="danger compact-btn"
                      disabled={busy}
                      onClick={() => removeVoice(v)}
                    >
                      Remove
                    </button>
                  </div>
                )}
              </article>
            );
          })}
        </div>

        {!shown.length && <p className="muted">No voices match this language filter.</p>}

        {filtered.length > 9 && (
          <button className="text-action" onClick={() => setShowAll(!showAll)}>
            {showAll ? "Show fewer voices" : `Show all ${filtered.length} voices`}
          </button>
        )}

        {editing && (
          <form className="inline-reset voice-edit-box" onSubmit={saveEdit}>
            <h3>Edit ElevenLabs voice profile</h3>
            <div className="two-col">
              <label>
                Name
                <input
                  required
                  value={editing.name}
                  onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                />
              </label>
              <label>
                Language
                <select
                  value={editing.language}
                  onChange={(e) => setEditing({ ...editing, language: e.target.value })}
                >
                  <option>English</option>
                  <option>Hindi</option>
                  <option>Multilingual</option>
                </select>
              </label>
              <label className="span-two">
                ElevenLabs voice ID
                <input
                  required
                  value={editing.voice_id}
                  onChange={(e) => setEditing({ ...editing, voice_id: e.target.value })}
                />
              </label>
            </div>
            <div className="button-row form-actions-row">
              <button className="primary" disabled={busy}>
                {busy ? "Saving…" : "Save changes"}
              </button>
              <button type="button" className="secondary" onClick={() => setEditing(null)}>
                Cancel
              </button>
            </div>
          </form>
        )}
      </section>

      <details className="panel collapsible" open>
        <summary>Add an ElevenLabs voice profile</summary>
        <form className="details-body two-col" onSubmit={add}>
          <label>
            Name
            <input
              required
              placeholder="e.g. Roger (English)"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
            />
          </label>
          <label>
            Language
            <select value={form.language} onChange={(e) => setForm({ ...form, language: e.target.value })}>
              <option>English</option>
              <option>Hindi</option>
              <option>Multilingual</option>
            </select>
          </label>
          <label className="span-two">
            ElevenLabs voice ID
            <input
              required
              placeholder="Paste voice ID from ElevenLabs voice library"
              value={form.voice_id}
              onChange={(e) => setForm({ ...form, voice_id: e.target.value })}
            />
          </label>
          <div className="span-two form-actions-row">
            <button className="primary" disabled={busy}>
              {busy ? "Saving…" : "Save voice"}
            </button>
          </div>
        </form>
      </details>
    </>
  );
}

function Customization({ settings, session, reload }) {
  const [form, setForm] = useState(settings || emptyStore.settings);
  const [status, setStatus] = useState({ type: "", text: "" });
  useEffect(() => setForm(settings || emptyStore.settings), [settings]);
  const change = (k, v) => setForm((x) => ({ ...x, [k]: v }));

  const save = async (e) => {
    e.preventDefault();
    setStatus({ type: "", text: "" });
    try {
      await callApi("save_settings", { settings: form }, session);
      setStatus({ type: "success", text: "Settings saved and will be used for the next generation." });
      reload();
    } catch (err) {
      setStatus({ type: "error", text: err.message });
    }
  };

  return (
    <form onSubmit={save}>
      <details className="panel collapsible" open>
        <summary>Content and location</summary>
        <div className="details-body two-col">
          <label>
            Country code
            <input value={form.country || "IN"} onChange={(e) => change("country", e.target.value.toUpperCase())} />
          </label>
          <label>
            City
            <input value={form.city || ""} onChange={(e) => change("city", e.target.value)} placeholder="Mumbai" />
          </label>
          <label className="span-two">
            Editorial rule
            <textarea
              value={form.editorial_rule || "Informative, family-safe, source-backed and useful."}
              onChange={(e) => change("editorial_rule", e.target.value)}
            />
          </label>
        </div>
      </details>
      <details className="panel collapsible" open>
        <summary>Default video output</summary>
        <div className="details-body two-col">
          <label>
            Audio
            <select value={form.audio_language} onChange={(e) => change("audio_language", e.target.value)}>
              <option>English</option>
              <option>Hindi</option>
            </select>
          </label>
          <label>
            Subtitles
            <select value={form.subtitle_language} onChange={(e) => change("subtitle_language", e.target.value)}>
              <option>Hindi</option>
              <option>English</option>
            </select>
          </label>
          <label>
            Privacy
            <select value={form.privacy} onChange={(e) => change("privacy", e.target.value)}>
              <option>private</option>
              <option>unlisted</option>
              <option>public</option>
            </select>
          </label>
          <label>
            Duration
            <select value={form.duration} onChange={(e) => change("duration", Number(e.target.value))}>
              <option value="45">45 seconds</option>
              <option value="60">60 seconds</option>
            </select>
          </label>
        </div>
      </details>
      <details className="panel collapsible" open>
        <summary>AI and narration providers</summary>
        <div className="details-body two-col">
          <label>
            Writing provider
            <select value={form.llm_provider || "gemini"} onChange={(e) => change("llm_provider", e.target.value)}>
              <option value="gemini">Gemini</option>
              <option value="anthropic">Claude / Anthropic</option>
            </select>
          </label>
          <label>
            Narration provider
            <select value={form.tts_provider || "local"} onChange={(e) => change("tts_provider", e.target.value)}>
              <option value="local">Free local voice</option>
              <option value="auto">ElevenLabs with local fallback</option>
              <option value="elevenlabs">ElevenLabs only</option>
            </select>
          </label>
        </div>
      </details>
      <div className="save-bar">
        <button className="primary">Save customization</button>
        {status.text && <p className={`notice ${status.type}`}>{status.text}</p>}
      </div>
    </form>
  );
}

function Schedule({ settings, session, reload }) {
  const names = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const fallback = { enabled: true, time: "09:00", days: [0, 1, 2, 3, 4, 5, 6], timezone: "Asia/Kolkata" };
  const [form, setForm] = useState(settings?.schedule || fallback);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState({ type: "", text: "" });

  useEffect(() => setForm(settings?.schedule || fallback), [settings]);

  const toggle = (day) =>
    setForm((x) => ({
      ...x,
      days: x.days.includes(day) ? x.days.filter((d) => d !== day) : [...x.days, day].sort(),
    }));

  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    setStatus({ type: "", text: "" });
    try {
      await callApi("save_schedule", form, session);
      setStatus({ type: "success", text: "Schedule saved in the private GitHub workflow." });
      reload();
    } catch (error) {
      setStatus({ type: "error", text: error.message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="panel form-panel">
      <span className="section-label">AUTOMATIC CREATION</span>
      <h2>Video schedule</h2>
      <p className="muted">
        Times use India Standard Time. Scheduled runs use your saved Customization defaults and still stop for Telegram approval.
      </p>
      <form onSubmit={save}>
        <label className="check schedule-check">
          <input
            type="checkbox"
            checked={Boolean(form.enabled)}
            onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
          />
          <span>Enable automatic video creation</span>
        </label>
        <label className="narrow-field">
          Start time
          <input
            type="time"
            required
            value={form.time || "09:00"}
            onChange={(e) => setForm({ ...form, time: e.target.value })}
          />
        </label>
        <label>Days</label>
        <div className="day-picker">
          {names.map((name, index) => (
            <button
              type="button"
              key={name}
              className={form.days?.includes(index) ? "active" : ""}
              onClick={() => toggle(index)}
            >
              {name}
            </button>
          ))}
        </div>
        <p className="muted">GitHub schedules can start a few minutes after the selected time when free runners are busy.</p>
        <div className="form-actions-row">
          <button className="primary" disabled={busy}>
            {busy ? "Updating workflow…" : "Save schedule"}
          </button>
        </div>
        {status.text && <p className={`notice ${status.type}`}>{status.text}</p>}
      </form>
    </section>
  );
}

function Secrets({ status, locations = {}, details = {}, checkedAt, session, onCheckLive }) {
  const [checking, setChecking] = useState(false);
  const [feedback, setFeedback] = useState({ type: "", text: "" });

  const runLiveCheck = useCallback(async () => {
    setChecking(true);
    try {
      await onCheckLive?.();
    } finally {
      setChecking(false);
    }
  }, [onCheckLive]);

  // Continuous live polling every 10 seconds while on the Secrets page
  useEffect(() => {
    runLiveCheck();
    const timer = setInterval(runLiveCheck, 10000);
    return () => clearInterval(timer);
  }, [runLiveCheck]);

  const configure = async () => {
    setFeedback({ type: "", text: "" });
    try {
      await callApi("configure_telegram_webhook", {}, session);
      setFeedback({
        type: "success",
        text: "Telegram approval connected. Approve buttons now start the YouTube upload job.",
      });
      await runLiveCheck();
    } catch (e) {
      setFeedback({ type: "error", text: e.message });
    }
  };

  const formatSecretTitle = (name) => {
    const map = {
      github: "GitHub",
      youtube: "YouTube",
      login_credentials: "Login Credentials",
      approval_webhook: "Approval Webhook",
    };
    return map[name] || name.replaceAll("_", " ");
  };

  return (
    <>
      <section className="panel secret-summary">
        <div className="panel-heading">
          <div>
            <span className="section-label">LIVE CONNECTION HEALTH (AUTO-CHECKS EVERY 10S)</span>
            <h2>Credentials & workflow diagnostics</h2>
          </div>
          <div className="live-check-bar">
            {checkedAt && <small className="muted">Checked {formatDate(checkedAt)}</small>}
            <button type="button" className="secondary compact-btn" disabled={checking} onClick={runLiveCheck}>
              {checking ? "Probing live…" : "Verify connections now"}
            </button>
          </div>
        </div>

        <p className="muted">
          Live probes test GitHub API access, Telegram webhook status, Supabase connectivity, and your latest GitHub Actions secret-validation & upload runs.
        </p>

        <div className="secret-grid">
          {Object.entries(status || {}).map(([name, ok]) => {
            const info = details[name] || {};
            const stateClass = info.warning ? "is-warning" : ok ? "is-ok" : "is-missing";
            return (
              <div key={name} className={`secret-card ${stateClass}`}>
                <span className={`health-dot ${info.warning ? "warn" : ok ? "ok" : "missing"}`} />
                <div>
                  <strong>{formatSecretTitle(name)}</strong>
                  <p>
                    {info.label || (ok ? "Verified live" : "Needs attention")} · {locations[name] || "Server-side"}
                  </p>
                  {info.note && (
                    <small className={ok && !info.warning ? "secret-note-ok" : "secret-hint"}>{info.note}</small>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {status && status.approval_webhook === false && (
          <button className="primary connect-button" onClick={configure}>
            Connect Telegram approval
          </button>
        )}
        {feedback.text && <p className={`notice ${feedback.type}`}>{feedback.text}</p>}
      </section>

      <details className="panel collapsible" open={Boolean(details?.youtube?.warning || status?.youtube === false)}>
        <summary>Where to update secrets & fix upload runner errors</summary>
        <div className="details-body">
          <p>
            <strong>GitHub Actions secrets:</strong> Private repository → <strong>Settings → Secrets and variables → Actions</strong> (<code>YOUTUBE_CLIENT_SECRETS_JSON</code>, <code>YOUTUBE_TOKEN_JSON</code>, <code>GEMINI_API_KEY</code>, <code>TAVILY_API_KEY</code>).
          </p>
          <p>
            <strong>Python Upload Runner Dependency Check:</strong> If your YouTube secrets pass validation in GitHub Actions but the upload step fails with <code>ModuleNotFoundError: No module named 'apscheduler'</code>, add <code>apscheduler</code> to the <code>pip install</code> step inside <code>.github/workflows/upload-approved.yml</code>.
          </p>
        </div>
      </details>
    </>
  );
}

function UsersSecurity({ session }) {
  const empty = { display_name: "", username: "", password: "", role: "operator", telegram_chat_id: "" };
  const [form, setForm] = useState(empty);
  const [users, setUsers] = useState([]);
  const [events, setEvents] = useState([]);
  const [feedback, setFeedback] = useState({ type: "", text: "" });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [roleUpdating, setRoleUpdating] = useState("");
  const [resetTarget, setResetTarget] = useState(null);
  const [resetPassword, setResetPassword] = useState("");
  const [own, setOwn] = useState({ current_password: "", new_password: "", confirm: "" });
  const [filters, setFilters] = useState({ user: "all", event: "all", result: "all" });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [u, e] = await Promise.all([callApi("list_users", {}, session), callApi("security_audit", {}, session)]);
      setUsers(u.users || []);
      setEvents(e.events || []);
    } catch (error) {
      setFeedback({ type: "error", text: error.message });
    } finally {
      setLoading(false);
    }
  }, [session]);

  useEffect(() => {
    load();
  }, [load]);

  const create = async (e) => {
    e.preventDefault();
    setSaving(true);
    setFeedback({ type: "", text: "" });
    try {
      await callApi("create_user", form, session);
      setForm(empty);
      setFeedback({ type: "success", text: "User created. Their login still requires Telegram OTP." });
      await load();
    } catch (error) {
      setFeedback({ type: "error", text: error.message });
    } finally {
      setSaving(false);
    }
  };

  const changeRole = async (user, nextRole) => {
    if (nextRole === user.role) return;
    setRoleUpdating(user.id);
    setFeedback({ type: "", text: "" });
    try {
      await callApi("update_user_role", { user_id: user.id, role: nextRole }, session);
      setFeedback({ type: "success", text: `Updated @${user.username}'s role to ${nextRole}.` });
      await load();
    } catch (error) {
      setFeedback({ type: "error", text: error.message });
    } finally {
      setRoleUpdating("");
    }
  };

  const remove = async (user) => {
    if (!confirm(`Delete ${user.username}? Their sessions and pending OTPs will stop working.`)) return;
    try {
      await callApi("delete_user", { user_id: user.id }, session);
      setFeedback({ type: "success", text: `Deleted user @${user.username}.` });
      await load();
    } catch (error) {
      setFeedback({ type: "error", text: error.message });
    }
  };

  const submitReset = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      await callApi("reset_user_password", { user_id: resetTarget.id, password: resetPassword }, session);
      setFeedback({
        type: "success",
        text: `Password changed for ${resetTarget.username}; their existing sessions were revoked.`,
      });
      setResetTarget(null);
      setResetPassword("");
      await load();
    } catch (error) {
      setFeedback({ type: "error", text: error.message });
    } finally {
      setSaving(false);
    }
  };

  const changeOwn = async (e) => {
    e.preventDefault();
    if (own.new_password !== own.confirm) {
      setFeedback({ type: "error", text: "New passwords do not match." });
      return;
    }
    setSaving(true);
    try {
      await callApi("change_own_password", own, session);
      setOwn({ current_password: "", new_password: "", confirm: "" });
      setFeedback({ type: "success", text: "Your superadmin password was changed securely." });
      await load();
    } catch (error) {
      setFeedback({ type: "error", text: error.message });
    } finally {
      setSaving(false);
    }
  };

  const visible = events.filter(
    (x) =>
      (filters.user === "all" || x.username === filters.user) &&
      (filters.event === "all" || x.event_type === filters.event) &&
      (filters.result === "all" || String(x.success) === filters.result)
  );
  const eventTypes = [...new Set(events.map((x) => x.event_type))];
  const eventUsers = [...new Set(events.map((x) => x.username).filter(Boolean))];

  return (
    <>
      {feedback.text && <p className={`notice ${feedback.type}`}>{feedback.text}</p>}
      <details className="panel collapsible">
        <summary>Create a dashboard user</summary>
        <form className="details-body two-col" onSubmit={create}>
          <p className="muted span-two">
            Operators can manage videos. Viewers are read-only. A blank chat ID sends OTP to the central admin Telegram.
          </p>
          <label>
            Display name
            <input
              required
              value={form.display_name}
              onChange={(e) => setForm({ ...form, display_name: e.target.value })}
            />
          </label>
          <label>
            Username
            <input
              required
              pattern="[a-zA-Z0-9._-]{3,40}"
              value={form.username}
              onChange={(e) => setForm({ ...form, username: e.target.value })}
            />
          </label>
          <label>
            Initial password
            <input
              required
              type="password"
              minLength="12"
              autoComplete="new-password"
              value={form.password}
              onChange={(e) => setForm({ ...form, password: e.target.value })}
            />
          </label>
          <label>
            Role
            <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
              <option value="operator">Operator</option>
              <option value="viewer">Viewer</option>
            </select>
          </label>
          <label className="span-two">
            Personal Telegram chat ID <span className="optional">optional</span>
            <input
              value={form.telegram_chat_id}
              onChange={(e) => setForm({ ...form, telegram_chat_id: e.target.value })}
              placeholder="Blank uses central chat"
            />
          </label>
          <div className="span-two form-actions-row">
            <button className="primary" disabled={saving}>
              {saving ? "Saving…" : "Create user"}
            </button>
          </div>
        </form>
      </details>

      <details className="panel collapsible" open>
        <summary>Users & roles {loading ? "· Loading…" : `· ${users.length}`}</summary>
        <div className="details-body">
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>User</th>
                  <th>Role</th>
                  <th>OTP destination</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {users.map((user) => (
                  <tr key={user.id}>
                    <td>
                      <strong>{user.display_name}</strong>
                      <br />
                      <span className="muted">@{user.username}</span>
                    </td>
                    <td>
                      {user.role === "superadmin" ? (
                        <span className="role-badge super">Superadmin</span>
                      ) : (
                        <select
                          className="role-select"
                          disabled={roleUpdating === user.id}
                          value={user.role}
                          onChange={(e) => changeRole(user, e.target.value)}
                          aria-label={`Role for ${user.username}`}
                        >
                          <option value="operator">Operator (can create & manage)</option>
                          <option value="viewer">Viewer (read-only)</option>
                        </select>
                      )}
                    </td>
                    <td>{user.telegram_chat_id ? "Personal Telegram" : "Central Telegram"}</td>
                    <td>
                      {user.role === "superadmin" ? (
                        <span className="muted">Use “Change my password” below</span>
                      ) : (
                        <div className="button-row">
                          <button
                            className="secondary compact-btn"
                            onClick={() => {
                              setResetTarget(user);
                              setResetPassword("");
                            }}
                          >
                            Reset password
                          </button>
                          <button className="danger compact-btn" onClick={() => remove(user)}>
                            Delete
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {resetTarget && (
            <form className="inline-reset" onSubmit={submitReset}>
              <h3>Reset password for @{resetTarget.username}</h3>
              <label>
                New password
                <input
                  autoFocus
                  type="password"
                  minLength="12"
                  required
                  value={resetPassword}
                  onChange={(e) => setResetPassword(e.target.value)}
                />
              </label>
              <div className="button-row form-actions-row">
                <button className="primary" disabled={saving}>
                  Save new password
                </button>
                <button type="button" className="secondary" onClick={() => setResetTarget(null)}>
                  Cancel
                </button>
              </div>
            </form>
          )}
        </div>
      </details>

      <details className="panel collapsible">
        <summary>Change my superadmin password</summary>
        <form className="details-body two-col" onSubmit={changeOwn}>
          <label className="span-two">
            Current password
            <input
              type="password"
              required
              minLength="12"
              autoComplete="current-password"
              value={own.current_password}
              onChange={(e) => setOwn({ ...own, current_password: e.target.value })}
            />
          </label>
          <label>
            New password
            <input
              type="password"
              required
              minLength="12"
              autoComplete="new-password"
              value={own.new_password}
              onChange={(e) => setOwn({ ...own, new_password: e.target.value })}
            />
          </label>
          <label>
            Confirm new password
            <input
              type="password"
              required
              minLength="12"
              autoComplete="new-password"
              value={own.confirm}
              onChange={(e) => setOwn({ ...own, confirm: e.target.value })}
            />
          </label>
          <div className="span-two form-actions-row">
            <button className="primary" disabled={saving}>
              Change password
            </button>
          </div>
        </form>
      </details>

      <details className="panel collapsible">
        <summary>Security audit · {visible.length} events</summary>
        <div className="details-body">
          <div className="audit-filters">
            <label>
              User
              <select value={filters.user} onChange={(e) => setFilters({ ...filters, user: e.target.value })}>
                <option value="all">All users</option>
                {eventUsers.map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
            </label>
            <label>
              Event
              <select value={filters.event} onChange={(e) => setFilters({ ...filters, event: e.target.value })}>
                <option value="all">All events</option>
                {eventTypes.map((x) => (
                  <option key={x} value={x}>
                    {x.replaceAll("_", " ")}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Result
              <select value={filters.result} onChange={(e) => setFilters({ ...filters, result: e.target.value })}>
                <option value="all">All results</option>
                <option value="true">Success</option>
                <option value="false">Blocked</option>
              </select>
            </label>
          </div>
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Time</th>
                  <th>User</th>
                  <th>Event</th>
                  <th>Result</th>
                  <th>IP</th>
                  <th>Browser / device</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((event) => (
                  <tr key={event.id}>
                    <td>{formatDate(event.created_at)}</td>
                    <td>{event.username || "Unknown"}</td>
                    <td>{event.event_type.replaceAll("_", " ")}</td>
                    <td>{event.success ? "Success" : "Blocked"}</td>
                    <td>{event.ip_address || event.ip_masked || "—"}</td>
                    <td>
                      {event.device_metadata?.browser || "—"}
                      <br />
                      <span className="muted">
                        {event.device_metadata?.platform || ""} {event.device_metadata?.screen || ""}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </details>
    </>
  );
}

export function App() {
  const [session, setSession] = useState(() => localStorage.getItem("admin_session") || "");
  const [page, setPage] = useState("Overview");
  const [menu, setMenu] = useState(false);
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(PREVIEW);
  const [error, setError] = useState("");
  const [store, setStore] = useState(() => (PREVIEW ? demo : emptyStore));

  const login = (token, user) => {
    localStorage.setItem("admin_session", token);
    setReady(false);
    setSession(token);
    setStore((x) => ({ ...x, user }));
  };

  const logout = useCallback(async () => {
    try {
      if (session && !PREVIEW) await callApi("logout", {}, session);
    } catch {}
    localStorage.removeItem("admin_session");
    setSession("");
    setReady(false);
    setStore(PREVIEW ? demo : emptyStore);
  }, [session]);

  const loadSecretsLive = useCallback(async () => {
    if (!session) return;
    try {
      const res = await callApi("secrets_status", {}, session);
      setStore((x) => ({
        ...x,
        secrets: res.secrets || {},
        secretLocations: res.locations || {},
        secretDetails: res.details || {},
        secretsCheckedAt: res.checked_at || new Date().toISOString(),
      }));
    } catch (e) {
      if (/session|unauthorized|expired/i.test(e.message)) logout();
    }
  }, [session, logout]);

  const load = useCallback(
    async (params = {}) => {
      if (!session) return;
      setBusy(true);
      setError("");
      try {
        const names = ["overview", "history", "analytics", "voices", "settings", "secrets_status", "me"];
        const values = await Promise.all(
          names.map((action) => callApi(action, action === "analytics" ? params : {}, session))
        );
        setStore((x) => ({
          ...x,
          overview: values[0],
          jobs: values[1].jobs || values[1],
          analytics: values[2],
          voices: values[3].voices || values[3],
          settings: values[4].settings || values[4],
          secrets: values[5].secrets || values[5],
          secretLocations: values[5].locations || {},
          secretDetails: values[5].details || {},
          secretsCheckedAt: values[5].checked_at || new Date().toISOString(),
          user: values[6].user,
        }));
        setReady(true);
      } catch (e) {
        if (/session|unauthorized|expired/i.test(e.message)) logout();
        else {
          setError(e.message);
          setReady(true);
        }
      } finally {
        setBusy(false);
      }
    },
    [session, logout]
  );

  const loadOverview = useCallback(async () => {
    if (!session) return;
    try {
      const value = await callApi("overview", {}, session);
      setStore((x) => ({ ...x, overview: value }));
    } catch (e) {
      if (/session|unauthorized|expired/i.test(e.message)) logout();
    }
  }, [session, logout]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (!session || page !== "Overview" || !["queued", "running", "approved", "uploading"].includes(store.overview?.status))
      return;
    const timer = setInterval(loadOverview, 5000);
    return () => clearInterval(timer);
  }, [session, page, store.overview?.status, loadOverview]);

  useEffect(() => {
    if (!session) return;
    let timer;
    const touch = () => {
      clearTimeout(timer);
      timer = setTimeout(logout, 15 * 60 * 1000);
    };
    ["mousemove", "keydown", "pointerdown", "scroll"].forEach((x) => addEventListener(x, touch, { passive: true }));
    touch();
    return () => {
      clearTimeout(timer);
      ["mousemove", "keydown", "pointerdown", "scroll"].forEach((x) => removeEventListener(x, touch));
    };
  }, [session, logout]);

  if (!session) return <Login onLogin={login} />;

  const descriptions = {
    Overview: "A focused view of automation and publishing status.",
    Generate: "Build one complete, source-backed video.",
    Schedule: "Choose when automatic generation starts.",
    "Manual upload": "Send an existing MP4 through Telegram approval.",
    History: "Compact video history with clear actions.",
    Analytics: "Understand usage, tokens and failures.",
    "Voice profiles": "Free Linux voices and saved premium profiles.",
    Customization: "Defaults that apply to the next generation.",
    Secrets: "Live server-side connection and workflow checks.",
    "Users & security": "Manage accounts, roles, passwords, OTP routing and access evidence.",
  };

  const content = {
    Overview: <Overview data={store.overview} navigate={setPage} />,
    Generate: <Generate data={store.settings} voices={store.voices} session={session} onDone={load} />,
    Schedule: <Schedule settings={store.settings} session={session} reload={load} />,
    "Manual upload": <ManualUpload session={session} onDone={load} />,
    History: <History jobs={store.jobs} session={session} reload={load} />,
    Analytics: <Analytics data={store.analytics} reload={load} />,
    "Voice profiles": <Voices voices={store.voices} session={session} reload={load} />,
    Customization: <Customization settings={store.settings} session={session} reload={load} />,
    Secrets: (
      <Secrets
        status={store.secrets}
        locations={store.secretLocations}
        details={store.secretDetails}
        checkedAt={store.secretsCheckedAt}
        session={session}
        onCheckLive={loadSecretsLive}
      />
    ),
    "Users & security": <UsersSecurity session={session} />,
  }[page];

  const navItems =
    store.user?.role === "superadmin"
      ? [...baseNav.slice(0, 2), "Schedule", ...baseNav.slice(2), "Users & security"]
      : store.user?.role === "viewer"
      ? baseNav.filter((x) => !["Generate", "Manual upload", "Customization"].includes(x))
      : baseNav;

  return (
    <div className="app-shell">
      <aside className={`sidebar ${menu ? "open" : ""}`}>
        <div className="brand">
          <span className="brand-mark">AM</span>
          <div>
            <strong>ARSHAD MEDIA</strong>
            <small>STUDIO</small>
          </div>
        </div>
        <nav>
          {navItems.map((item) => (
            <button
              key={item}
              className={page === item ? "active" : ""}
              onClick={() => {
                setPage(item);
                setMenu(false);
              }}
            >
              {item}
            </button>
          ))}
        </nav>
        <div className="sidebar-foot">
          <span>{store.user?.display_name || "Loading user…"}</span>
          <small>
            @{store.user?.username || "…"} · {store.user?.role || "secure session"}
          </small>
        </div>
      </aside>
      <main className="workspace">
        <Header
          title={page}
          subtitle={descriptions[page]}
          onRefresh={() => load()}
          onLogout={logout}
          busy={busy}
          onMenu={() => setMenu(!menu)}
        />
        {error && <p className="notice error global-error">{error}</p>}
        <div className="page-content">
          {!ready ? (
            <div className="loading-skeleton">
              <div className="skeleton-card" />
              <div className="skeleton-metrics">
                <div className="skeleton-box" />
                <div className="skeleton-box" />
                <div className="skeleton-box" />
                <div className="skeleton-box" />
              </div>
            </div>
          ) : (
            content
          )}
        </div>
      </main>
      {menu && <button className="scrim" aria-label="Close menu" onClick={() => setMenu(false)} />}
    </div>
  );
}
