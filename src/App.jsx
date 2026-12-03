import { useCallback, useEffect, useRef, useState } from "react";

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL || "https://urmbhwxlqdixvhajoimp.supabase.co";
const PUBLIC_KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || "";
const API_URL = `${SUPABASE_URL}/functions/v1/admin-api`;
const PREVIEW = new URLSearchParams(location.search).get("preview") === "1";

const baseNav = [
  "Overview",
  "Generate",
  "Manual upload",
  "History",
  "Analytics",
  "Voice profiles",
  "Customization",
  "Secrets",
];

const formatDate = (value) =>
  value
    ? new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value))
    : "—";

const parseCities = (settings) => {
  if (Array.isArray(settings?.cities)) return settings.cities.filter(Boolean);
  if (typeof settings?.city === "string" && settings.city.trim()) {
    return settings.city
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
};

const formatCitySummary = (cities, country = "IN") => {
  if (!cities || !cities.length) return `Nationwide (${country || "IN"})`;
  return cities.join(", ");
};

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
    stage: "Ready for a new video",
    total: 0,
    pending: 0,
    approved: 0,
    uploaded: 0,
    failed: 0,
    current_job: null,
    latest_job: null,
    selection: {
      audio: "English",
      subtitles: "Hindi",
      privacy: "private",
      visuals: "Multi-source images",
      voice: "Automatic",
      duration: 60,
      city: "Nationwide (IN)",
    },
  },
  jobs: [],
  scheduleHistory: [],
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
    city: "",
    cities: [],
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
  ...emptyStore,
  overview: {
    status: "idle",
    stage: "Latest video uploaded to YouTube",
    started_at: new Date(Date.now() - 180000).toISOString(),
    trigger: "Admin dashboard",
    total: 2,
    pending: 0,
    approved: 0,
    uploaded: 2,
    failed: 0,
    latest_job: {
      id: "sample-2",
      title: "Mumbai Assembly Adjourned Amid Severe Monsoon",
      topic: "news",
      status: "uploaded",
      created_at: new Date().toISOString(),
    },
    current_job: {
      id: "sample-2",
      title: "Mumbai Assembly Adjourned Amid Severe Monsoon",
      topic: "news",
      status: "uploaded",
      created_at: new Date().toISOString(),
    },
    selection: {
      audio: "English",
      subtitles: "English",
      privacy: "public",
      visuals: "Multi-source images",
      voice: "English India",
      duration: 45,
      city: "Mumbai, Pune",
    },
  },
  jobs: [
    {
      id: "sample-2",
      title: "Mumbai Assembly Adjourned Amid Severe Monsoon",
      topic: "news",
      status: "uploaded",
      privacy_status: "public",
      created_at: new Date().toISOString(),
      description: "What changed, why it matters and commuter updates across Maharashtra.",
      narration_language: "English",
      subtitle_language: "English",
      voice_label: "English India",
      visual_mode: "Multi-source images",
      youtube_url: "https://youtube.com",
      trigger_source: "scheduled",
    },
  ],
  scheduleHistory: [
    {
      id: "sched-1",
      created_at: new Date().toISOString(),
      username: "admin",
      enabled: true,
      time: "09:00",
      days: [1, 2, 3, 4, 5],
      github_synced: true,
      note: "Active daily schedule saved",
    },
  ],
  voices: [
    { id: "en-in", name: "English India", language: "English", provider: "Free Linux voice" },
    { id: "hi", name: "Hindi India", language: "Hindi", provider: "Free Linux voice" },
    { id: 101, name: "Roger", language: "English", provider: "ElevenLabs", voice_id: "CwhRBWXzGAHq8TQ4Fs17" },
  ],
  secrets: {
    login_credentials: true,
    github: true,
    telegram: true,
    cloudinary: true,
    database: true,
    gemini: true,
    anthropic: true,
    tavily: true,
    youtube: true,
    approval_webhook: true,
  },
  secretsCheckedAt: new Date().toISOString(),
  user: { username: "arshad", display_name: "Arshad Kamal", role: "superadmin" },
};

async function callApi(action, payload = {}, session = "") {
  if (PREVIEW) {
    if (action === "history") return { jobs: demo.jobs, schedule_history: demo.scheduleHistory };
    if (action === "secrets_status")
      return { secrets: demo.secrets, locations: {}, details: {}, checked_at: new Date().toISOString() };
    if (action === "me") return { user: demo.user };
    if (action === "list_users")
      return {
        users: [
          { id: "1", username: "arshad", display_name: "Arshad Kamal", role: "superadmin", telegram_chat_id: "", active: true },
          { id: "2", username: "operator1", display_name: "Studio Operator", role: "operator", telegram_chat_id: "987654321", active: true },
        ],
      };
    if (action === "security_audit") return { events: [] };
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

function ToastBanner({ toast, onClose }) {
  if (!toast?.text) return null;
  return (
    <div className={`top-toast ${toast.type || "success"}`} role="status" aria-live="polite">
      <span className="toast-icon">{toast.type === "error" ? "!" : "✓"}</span>
      <span className="toast-message">{toast.text}</span>
      <button type="button" className="toast-close" aria-label="Dismiss notification" onClick={onClose}>
        ×
      </button>
    </div>
  );
}

function CityMultiInput({ cities = [], onChange, country = "IN" }) {
  const [draft, setDraft] = useState("");

  const addCity = (raw) => {
    const parts = String(raw || "")
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean);
    if (!parts.length) return;
    const next = [...cities];
    for (const p of parts) {
      if (!next.some((existing) => existing.toLowerCase() === p.toLowerCase())) {
        next.push(p);
      }
    }
    onChange(next);
    setDraft("");
  };

  const handleKeyDown = (e) => {
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      addCity(draft);
    } else if (e.key === "Backspace" && !draft && cities.length > 0) {
      onChange(cities.slice(0, -1));
    }
  };

  return (
    <div className="city-multi-wrap">
      <div className="city-chip-box">
        {cities.map((c) => (
          <span className="city-chip" key={c}>
            {c}
            <button type="button" onClick={() => onChange(cities.filter((x) => x !== c))} aria-label={`Remove ${c}`}>
              ×
            </button>
          </span>
        ))}
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={handleKeyDown}
          onBlur={() => draft.trim() && addCity(draft)}
          placeholder={
            cities.length === 0
              ? `Leave blank for nationwide (${country || "IN"}), or type city + Enter…`
              : "Add another city + Enter…"
          }
        />
      </div>
      <small className="muted">
        {cities.length === 0
          ? `Blank covers stories across all of ${country || "IN"} nationwide.`
          : `Covering ${cities.length} ${cities.length === 1 ? "city" : "cities"}: ${cities.join(", ")}.`}
      </small>
    </div>
  );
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
        setNotice("Password changed and notified on Telegram. Sign in with your new password.");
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

function Header({
  title,
  subtitle,
  user,
  theme,
  onToggleTheme,
  onRefresh,
  onLogout,
  manualRefreshing,
  onMenu,
  onOpenPasswordModal,
  onNavigate,
}) {
  const [openMenu, setOpenMenu] = useState(false);
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const menuRef = useRef(null);

  useEffect(() => {
    const close = (e) => {
      if (menuRef.current && !menuRef.current.contains(e.target)) {
        setOpenMenu(false);
        setAppearanceOpen(false);
      }
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, []);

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
        <span className="tz-label">GMT+05:30 (IST)</span>
        <button className="secondary" onClick={onRefresh} disabled={manualRefreshing}>
          {manualRefreshing ? "Refreshing…" : "Refresh"}
        </button>

        {/* LogicMonitor-style User & Appearance Dropdown */}
        <div className="profile-dropdown-wrap" ref={menuRef}>
          <button
            type="button"
            className={`profile-trigger ${openMenu ? "open" : ""}`}
            onClick={() => setOpenMenu(!openMenu)}
            aria-expanded={openMenu}
          >
            <span className="profile-avatar-icon">
              {(user?.display_name || user?.username || "U").slice(0, 1).toUpperCase()}
            </span>
            <span className="profile-trigger-name">{user?.username || "admin"}</span>
            <span className="chevron-sm">▾</span>
          </button>

          {openMenu && (
            <div className="profile-menu">
              <div className="profile-menu-head">
                <span className="menu-icon">👤</span>
                <div>
                  <strong>{user?.display_name || "Administrator"}</strong>
                  <small>
                    @{user?.username || "user"} · {user?.role || "admin"}
                  </small>
                </div>
              </div>

              {user?.role === "superadmin" && (
                <button
                  type="button"
                  className="profile-menu-item"
                  onClick={() => {
                    setOpenMenu(false);
                    onNavigate("Users & roles");
                  }}
                >
                  <span className="menu-icon">⚙️</span>
                  <span>Users & Roles</span>
                </button>
              )}

              <button
                type="button"
                className="profile-menu-item"
                onClick={() => {
                  setOpenMenu(false);
                  onOpenPasswordModal();
                }}
              >
                <span className="menu-icon">🔒</span>
                <span>Change Password</span>
              </button>

              <button
                type="button"
                className="profile-menu-item"
                onClick={() => setAppearanceOpen(!appearanceOpen)}
              >
                <span className="menu-icon">🎨</span>
                <span>Appearance</span>
                <span className="menu-right-arrow">{appearanceOpen ? "▴" : "▾"}</span>
              </button>

              {appearanceOpen && (
                <div className="appearance-submenu">
                  <button
                    type="button"
                    className={theme === "light" ? "active" : ""}
                    onClick={() => onToggleTheme("light")}
                  >
                    ☀️ Light theme
                  </button>
                  <button
                    type="button"
                    className={theme === "dark" ? "active" : ""}
                    onClick={() => onToggleTheme("dark")}
                  >
                    🌙 Dark theme
                  </button>
                </div>
              )}

              {user?.role === "superadmin" && (
                <button
                  type="button"
                  className="profile-menu-item"
                  onClick={() => {
                    setOpenMenu(false);
                    onNavigate("Security audit");
                  }}
                >
                  <span className="menu-icon">🛡️</span>
                  <span>Security Audit</span>
                </button>
              )}

              <div className="profile-menu-divider" />
              <button
                type="button"
                className="profile-menu-item logout-item"
                onClick={() => {
                  setOpenMenu(false);
                  onLogout();
                }}
              >
                <span className="menu-icon">↪</span>
                <span>Log Out</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}

function PasswordModal({ open, onClose, session, notify }) {
  const [own, setOwn] = useState({ current_password: "", new_password: "", confirm: "" });
  const [saving, setSaving] = useState(false);

  if (!open) return null;

  const submit = async (e) => {
    e.preventDefault();
    if (own.new_password !== own.confirm) {
      notify("New passwords do not match.", "error");
      return;
    }
    setSaving(true);
    try {
      await callApi("change_own_password", own, session);
      setOwn({ current_password: "", new_password: "", confirm: "" });
      notify("Password changed securely. A confirmation alert was sent to Telegram.");
      onClose();
    } catch (err) {
      notify(err.message, "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>Change my password</h3>
          <button type="button" className="toast-close" onClick={onClose}>
            ×
          </button>
        </div>
        <p className="muted">
          Changing your password revokes other active sessions and sends an instant security confirmation to Telegram.
        </p>
        <form onSubmit={submit}>
          <label>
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
            New password (min 12 characters)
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
          <div className="button-row form-actions-row">
            <button className="primary" disabled={saving}>
              {saving ? "Updating…" : "Update password"}
            </button>
            <button type="button" className="secondary" onClick={onClose}>
              Cancel
            </button>
          </div>
        </form>
      </div>
    </div>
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

  const latestUploaded =
    data.status === "uploaded" ||
    (data.status === "idle" &&
      (data.latest_job?.status === "uploaded" ||
        data.current_job?.status === "uploaded" ||
        /uploaded to youtube/i.test(String(data.stage || ""))));

  const active = latestUploaded
    ? 5 // All 5 steps completed with checkmarks!
    : ["approved", "uploading"].includes(data.status)
    ? 4
    : data.pending > 0 || data.status === "awaiting_approval"
    ? 3
    : ["queued", "running"].includes(data.status)
    ? progress >= 94
      ? 3
      : progress >= 55
      ? 2
      : progress >= 5
      ? 1
      : 0
    : -1;

  const displayHeadline =
    latestUploaded && /approved video uploaded/i.test(String(data.stage || ""))
      ? "Latest video published on YouTube"
      : data.stage || "Ready for a new video";

  return (
    <>
      <section className="overview-grid">
        <article className="panel status-panel">
          <div className="status-line">
            <StatusPill status={latestUploaded && data.status === "idle" ? "uploaded" : data.status} />
            {data.started_at && <span>Last activity {formatDate(data.updated_at || data.started_at)}</span>}
          </div>
          <h2>{displayHeadline}</h2>
          <p>
            {["queued", "running", "approved", "uploading"].includes(data.status)
              ? "Live status refreshes every 5 seconds while a job is running."
              : latestUploaded
              ? "Your latest video completed all stages including Telegram approval and YouTube upload. Ready whenever you want to create the next video."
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
              <li
                key={label}
                className={index < active ? "done" : index === active ? "active" : ""}
              >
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
                View in History
              </button>
            )}
          </div>
        </article>
        <article className="panel selection-card">
          <span className="section-label">CURRENT DEFAULTS</span>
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
              <dt>AI Writer</dt>
              <dd>{current.llm === "anthropic" ? "Claude (Anthropic)" : "Gemini"}</dd>
            </div>
            <div>
              <dt>Voice</dt>
              <dd>{current.voice || "Automatic"}</dd>
            </div>
            <div>
              <dt>Length / coverage</dt>
              <dd>
                {current.duration || 60}s · {current.city || "Nationwide"}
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
            <span className="section-label">LATEST VIDEO</span>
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
    </>
  );
}

function Generate({ data, voices, session, onDone, notify }) {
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
    llm_provider: defaults.llm_provider || "gemini",
    cities: parseCities(defaults),
    country: defaults.country || "IN",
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
      llm_provider: data.llm_provider || prev.llm_provider || "gemini",
      country: data.country || prev.country || "IN",
      cities: parseCities(data),
    }));
  }, [data]);

  const [busy, setBusy] = useState(false);
  const set = (key, value) => setForm((v) => ({ ...v, [key]: value }));

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const payload = {
        ...form,
        city: form.cities.join(", "),
      };
      const result = await callApi("generate", { inputs: payload }, session);
      notify(result.message || "Generation queued in GitHub Actions.");
      onDone?.();
    } catch (err) {
      notify(err.message, "error");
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
          Target cities <span className="optional">(optional — blank covers {form.country || "IN"} nationwide)</span>
          <CityMultiInput
            cities={form.cities}
            country={form.country}
            onChange={(next) => set("cities", next)}
          />
        </label>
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
          <summary>Language, AI & voice library</summary>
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
              AI writing provider
              <select value={form.llm_provider} onChange={(e) => set("llm_provider", e.target.value)}>
                <option value="gemini">Google Gemini</option>
                <option value="anthropic">Claude / Anthropic</option>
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
      </aside>
    </form>
  );
}

function ManualUpload({ session, onDone, notify }) {
  const [form, setForm] = useState({ title: "", description: "", privacy: "private", file: null });
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);

  const submit = async (e) => {
    e.preventDefault();
    if (!form.file) return;
    setBusy(true);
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
      notify("Video uploaded and sent to Telegram for approval.");
      setForm({ title: "", description: "", privacy: "private", file: null });
      onDone?.();
    } catch (error) {
      notify(error.message, "error");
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
    </section>
  );
}

function History({ jobs, scheduleHistory = [], settings, session, reload, notify }) {
  const [tab, setTab] = useState("videos");
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const [working, setWorking] = useState("");
  const dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

  const visible = jobs.filter(
    (j) =>
      (status === "all" || j.status === status) &&
      `${j.title || ""} ${j.topic || ""}`.toLowerCase().includes(query.toLowerCase())
  );

  const scheduledRuns = jobs.filter(
    (j) =>
      /schedule|cron|auto/i.test(String(j.trigger_source || j.topic || "")) ||
      (!String(j.id || "").startsWith("manual-") && j.visual_mode !== "Manual upload")
  );

  const act = async (action, id) => {
    if (action === "delete_job" && !confirm("Delete this history record and stored media? This will not delete a YouTube video.")) return;
    setWorking(id + action);
    try {
      const res = await callApi(action, { job_id: id }, session);
      notify(
        res.message ||
          (action === "retry_upload"
            ? "YouTube upload job triggered in GitHub Actions."
            : action === "resend_approval"
            ? "Approval message sent to Telegram."
            : "Video record deleted.")
      );
      await reload();
    } catch (e) {
      notify(e.message, "error");
    } finally {
      setWorking("");
    }
  };

  return (
    <section className="panel history-panel">
      <div className="lm-tabs">
        <button
          type="button"
          className={tab === "videos" ? "active" : ""}
          onClick={() => setTab("videos")}
        >
          Video history ({jobs.length})
        </button>
        <button
          type="button"
          className={tab === "schedule" ? "active" : ""}
          onClick={() => setTab("schedule")}
        >
          Schedule history ({scheduleHistory.length})
        </button>
      </div>

      {tab === "videos" ? (
        <>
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
                  <details className="dropdown-details">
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
        </>
      ) : (
        <div className="schedule-history-tab">
          <div className="schedule-current-banner">
            <div>
              <span className="section-label">CURRENT ACTIVE SCHEDULE</span>
              <h3>
                {settings?.schedule?.enabled === false
                  ? "Automatic schedule is paused"
                  : `Daily at ${settings?.schedule?.time || "09:00"} IST`}
              </h3>
              <p className="muted">
                Days:{" "}
                {(settings?.schedule?.days || [0, 1, 2, 3, 4, 5, 6])
                  .map((d) => dayNames[d])
                  .join(", ")}{" "}
                · Coverage: {formatCitySummary(parseCities(settings), settings?.country)}
              </p>
            </div>
            <StatusPill status={settings?.schedule?.enabled === false ? "idle" : "queued"} />
          </div>

          <h3 className="sub-heading">Schedule configuration changes</h3>
          {scheduleHistory.length ? (
            <div className="table-scroll">
              <table className="lm-table">
                <thead>
                  <tr>
                    <th>Updated at</th>
                    <th>Changed by</th>
                    <th>Status</th>
                    <th>Time (IST)</th>
                    <th>Days</th>
                    <th>Workflow sync</th>
                  </tr>
                </thead>
                <tbody>
                  {scheduleHistory.map((item, idx) => (
                    <tr key={item.id || idx}>
                      <td>{formatDate(item.created_at)}</td>
                      <td>@{item.username || "superadmin"}</td>
                      <td>
                        <StatusPill status={item.enabled ? "uploaded" : "idle"} />
                      </td>
                      <td>{item.time || "09:00"}</td>
                      <td>{(item.days || []).map((d) => dayNames[d]).join(", ") || "All days"}</td>
                      <td>{item.note || (item.github_synced ? "GitHub cron synced" : "Saved in database")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="muted">No schedule updates recorded yet. Save a schedule from the Schedule menu to log history here.</p>
          )}

          <h3 className="sub-heading" style={{ marginTop: "28px" }}>
            Generated video runs ({scheduledRuns.length})
          </h3>
          {scheduledRuns.length ? (
            <div className="table-scroll">
              <table className="lm-table">
                <thead>
                  <tr>
                    <th>Created</th>
                    <th>Video title</th>
                    <th>Topic</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {scheduledRuns.slice(0, 20).map((r) => (
                    <tr key={r.id}>
                      <td>{formatDate(r.created_at)}</td>
                      <td><strong>{r.title}</strong></td>
                      <td>{r.topic}</td>
                      <td><StatusPill status={r.status} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="muted">No automated runs recorded yet.</p>
          )}
        </div>
      )}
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
    </>
  );
}

function Voices({ voices, session, reload, notify }) {
  const [filter, setFilter] = useState("All");
  const [showAll, setShowAll] = useState(false);
  const [form, setForm] = useState({ name: "", language: "English", voice_id: "" });
  const [editing, setEditing] = useState(null);
  const [busy, setBusy] = useState(false);

  const filtered = voices.filter((v) => filter === "All" || v.language === filter);
  const shown = showAll ? filtered : filtered.slice(0, 9);
  const isCustomVoice = (v) => v.provider === "ElevenLabs" || typeof v.id === "number" || /^\d+$/.test(String(v.id));

  const add = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      await callApi("add_voice", form, session);
      notify("Voice profile saved.");
      setForm({ name: "", language: "English", voice_id: "" });
      await reload();
    } catch (err) {
      notify(err.message, "error");
    } finally {
      setBusy(false);
    }
  };

  const saveEdit = async (e) => {
    e.preventDefault();
    if (!editing) return;
    setBusy(true);
    try {
      await callApi(
        "update_voice",
        { id: editing.id, name: editing.name, language: editing.language, voice_id: editing.voice_id },
        session
      );
      notify(`Updated voice profile "${editing.name}".`);
      setEditing(null);
      await reload();
    } catch (err) {
      notify(err.message, "error");
    } finally {
      setBusy(false);
    }
  };

  const removeVoice = async (voice) => {
    if (!confirm(`Remove custom voice "${voice.name}"?`)) return;
    setBusy(true);
    try {
      await callApi("delete_voice", { id: voice.id }, session);
      notify(`Removed voice profile "${voice.name}".`);
      if (editing?.id === voice.id) setEditing(null);
      await reload();
    } catch (err) {
      notify(err.message, "error");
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

function Customization({ settings, session, reload, notify }) {
  const [form, setForm] = useState(() => ({
    ...(settings || emptyStore.settings),
    cities: parseCities(settings),
  }));

  useEffect(() => {
    setForm({
      ...(settings || emptyStore.settings),
      cities: parseCities(settings),
    });
  }, [settings]);

  const change = (k, v) => setForm((x) => ({ ...x, [k]: v }));

  const save = async (e) => {
    e.preventDefault();
    try {
      const payload = {
        ...form,
        cities: form.cities,
        city: form.cities.join(", "),
      };
      await callApi("save_settings", { settings: payload }, session);
      notify("Settings saved and will be used for the next generation.");
      reload();
    } catch (err) {
      notify(err.message, "error");
    }
  };

  return (
    <form onSubmit={save}>
      <details className="panel collapsible" open>
        <summary>Content, country & multi-city coverage</summary>
        <div className="details-body two-col">
          <label>
            Country
            <select value={form.country || "IN"} onChange={(e) => change("country", e.target.value)}>
              <option value="IN">India (IN)</option>
              <option value="US">United States (US)</option>
              <option value="GB">United Kingdom (GB)</option>
              <option value="AE">UAE (AE)</option>
              <option value="SG">Singapore (SG)</option>
              <option value="AU">Australia (AU)</option>
              <option value="CA">Canada (CA)</option>
            </select>
          </label>
          <div className="span-two">
            <label>
              Cities <span className="optional">(add multiple cities or leave empty for entire nation)</span>
              <CityMultiInput
                cities={form.cities || []}
                country={form.country || "IN"}
                onChange={(next) => change("cities", next)}
              />
            </label>
          </div>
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
              <option value="gemini">Google Gemini</option>
              <option value="anthropic">Claude / Anthropic</option>
            </select>
            {form.llm_provider === "anthropic" && (
              <small className="muted">
                Ensure <code>ANTHROPIC_API_KEY</code> is added in GitHub Actions repository secrets.
              </small>
            )}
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
      </div>
    </form>
  );
}

function Schedule({ settings, session, reload, notify, navigate }) {
  const names = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const fallback = { enabled: true, time: "09:00", days: [0, 1, 2, 3, 4, 5, 6], timezone: "Asia/Kolkata" };
  const [form, setForm] = useState(settings?.schedule || fallback);
  const [busy, setBusy] = useState(false);

  useEffect(() => setForm(settings?.schedule || fallback), [settings]);

  const toggle = (day) =>
    setForm((x) => ({
      ...x,
      days: x.days.includes(day) ? x.days.filter((d) => d !== day) : [...x.days, day].sort(),
    }));

  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await callApi("save_schedule", form, session);
      notify(res.message || "Schedule saved successfully.");
      reload();
    } catch (error) {
      notify(error.message, "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="panel form-panel">
      <div className="panel-heading">
        <div>
          <span className="section-label">AUTOMATIC CREATION</span>
          <h2>Video schedule</h2>
        </div>
        <button type="button" className="secondary compact-btn" onClick={() => navigate("History")}>
          View schedule history →
        </button>
      </div>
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
        <p className="muted">
          Note: To also allow automatic editing of <code>.github/workflows/generate-video.yml</code>, ensure your GitHub token in Supabase has <strong>Contents: Read & write</strong> and <strong>Workflows: Read & write</strong>.
        </p>
        <div className="form-actions-row">
          <button className="primary" disabled={busy}>
            {busy ? "Saving…" : "Save schedule"}
          </button>
        </div>
      </form>
    </section>
  );
}

function Secrets({ status, locations = {}, details = {}, checkedAt, session, onCheckLive, notify }) {
  const [checking, setChecking] = useState(false);

  const runLiveCheck = useCallback(
    async (showToast = false) => {
      setChecking(true);
      try {
        await onCheckLive?.();
        if (showToast) notify("All server connections verified.");
      } catch (e) {
        if (showToast) notify(e.message, "error");
      } finally {
        setChecking(false);
      }
    },
    [onCheckLive, notify]
  );

  // Hourly background refresh (3,600,000 ms) so zero unnecessary API hits!
  useEffect(() => {
    const ageMs = checkedAt ? Date.now() - new Date(checkedAt).getTime() : Infinity;
    if (ageMs > 3600_000) {
      runLiveCheck(false);
    }
    const timer = setInterval(() => runLiveCheck(false), 3600_000);
    return () => clearInterval(timer);
  }, [checkedAt, runLiveCheck]);

  const configure = async () => {
    try {
      await callApi("configure_telegram_webhook", {}, session);
      notify("Telegram approval connected. Approve buttons now start the YouTube upload job.");
      await runLiveCheck(false);
    } catch (e) {
      notify(e.message, "error");
    }
  };

  const formatSecretTitle = (name) => {
    const map = {
      github: "GitHub",
      youtube: "YouTube",
      anthropic: "Claude / Anthropic",
      gemini: "Gemini",
      tavily: "Tavily",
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
            <span className="section-label">CONNECTION HEALTH (HOURLY AUTO-CHECK)</span>
            <h2>Credentials & workflow diagnostics</h2>
          </div>
          <div className="live-check-bar">
            {checkedAt && <small className="muted">Checked {formatDate(checkedAt)}</small>}
            <button
              type="button"
              className="secondary compact-btn"
              disabled={checking}
              onClick={() => runLiveCheck(true)}
            >
              {checking ? "Verifying…" : "Verify connections now"}
            </button>
          </div>
        </div>

        <p className="muted">
          Checks run automatically once per hour to avoid API rate limits, or anytime you click <strong>Verify connections now</strong>. No secret values are ever exposed to the browser.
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
                    {ok ? "Verified live" : info.label || "Needs setup"} · {locations[name] || "Server-side"}
                  </p>
                  {!ok && info.note && <small className="secret-hint">{info.note}</small>}
                  {info.warning && info.note && <small className="secret-hint">{info.note}</small>}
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
      </section>
    </>
  );
}

/* LogicMonitor-style Enterprise Users & Roles Table */
function UsersRolesPage({ session, notify }) {
  const empty = { display_name: "", username: "", password: "", role: "operator", telegram_chat_id: "" };
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [search, setSearch] = useState("");
  const [roleFilter, setRoleFilter] = useState("all");
  const [otpFilter, setOtpFilter] = useState("all");
  const [selectedIds, setSelectedIds] = useState([]);
  const [showAddModal, setShowAddModal] = useState(false);
  const [form, setForm] = useState(empty);
  const [editUser, setEditUser] = useState(null);
  const [newPass, setNewPass] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const u = await callApi("list_users", {}, session);
      setUsers(u.users || []);
    } catch (error) {
      notify(error.message, "error");
    } finally {
      setLoading(false);
    }
  }, [session, notify]);

  useEffect(() => {
    load();
  }, [load]);

  const visible = users.filter((u) => {
    const matchesQuery = `${u.display_name || ""} ${u.username || ""}`.toLowerCase().includes(search.toLowerCase());
    const matchesRole = roleFilter === "all" || u.role === roleFilter;
    const hasPersonal = Boolean(u.telegram_chat_id);
    const matchesOtp =
      otpFilter === "all" || (otpFilter === "personal" ? hasPersonal : !hasPersonal);
    return matchesQuery && matchesRole && matchesOtp;
  });

  const create = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      await callApi("create_user", form, session);
      setForm(empty);
      setShowAddModal(false);
      notify("User created. Ask them to tap Start on your Telegram bot once if using a personal Chat ID.");
      await load();
    } catch (error) {
      notify(error.message, "error");
    } finally {
      setSaving(false);
    }
  };

  const saveEditUser = async (e) => {
    e.preventDefault();
    if (!editUser) return;
    setSaving(true);
    try {
      await callApi(
        "update_user",
        {
          user_id: editUser.id,
          display_name: editUser.display_name,
          role: editUser.role,
          telegram_chat_id: editUser.telegram_chat_id,
        },
        session
      );
      if (newPass.trim()) {
        await callApi("reset_user_password", { user_id: editUser.id, password: newPass }, session);
      }
      notify(`Saved account settings for @${editUser.username}.`);
      setEditUser(null);
      setNewPass("");
      await load();
    } catch (error) {
      notify(error.message, "error");
    } finally {
      setSaving(false);
    }
  };

  const remove = async (user) => {
    if (!confirm(`Delete @${user.username}? Their sessions and pending OTPs will stop working.`)) return;
    try {
      await callApi("delete_user", { user_id: user.id }, session);
      notify(`Deleted user @${user.username}.`);
      setEditUser(null);
      await load();
    } catch (error) {
      notify(error.message, "error");
    }
  };

  const toggleSelectAll = (checked) => {
    setSelectedIds(checked ? visible.map((u) => u.id) : []);
  };

  return (
    <section className="panel lm-users-panel">
      {/* LogicMonitor-style Filter & Action Toolbar */}
      <div className="lm-toolbar">
        <div className="lm-filter-group">
          <div className="lm-search-box">
            <span>🔍</span>
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter users by name or username…"
            />
          </div>
          <span className="lm-filter-label">Filter by:</span>
          <div className="lm-pill-select">
            <span>Roles:</span>
            <select value={roleFilter} onChange={(e) => setRoleFilter(e.target.value)}>
              <option value="all">All</option>
              <option value="superadmin">Superadmin</option>
              <option value="operator">Operator</option>
              <option value="viewer">Viewer</option>
            </select>
          </div>
          <div className="lm-pill-select">
            <span>OTP Routing:</span>
            <select value={otpFilter} onChange={(e) => setOtpFilter(e.target.value)}>
              <option value="all">All</option>
              <option value="central">Central Telegram</option>
              <option value="personal">Personal Chat ID</option>
            </select>
          </div>
        </div>
        <div className="lm-toolbar-right">
          <button type="button" className="primary" onClick={() => setShowAddModal(true)}>
            + Add User
          </button>
        </div>
      </div>

      <div className="table-scroll">
        <table className="lm-table">
          <thead>
            <tr>
              <th style={{ width: "42px" }}>
                <input
                  type="checkbox"
                  checked={visible.length > 0 && selectedIds.length === visible.length}
                  onChange={(e) => toggleSelectAll(e.target.checked)}
                />
              </th>
              <th style={{ width: "68px" }}>Actions</th>
              <th>Display Name</th>
              <th>User Name</th>
              <th>Role</th>
              <th>Telegram OTP Routing</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((u) => (
              <tr key={u.id}>
                <td>
                  <input
                    type="checkbox"
                    checked={selectedIds.includes(u.id)}
                    onChange={(e) =>
                      setSelectedIds(
                        e.target.checked ? [...selectedIds, u.id] : selectedIds.filter((id) => id !== u.id)
                      )
                    }
                  />
                </td>
                <td>
                  <button
                    type="button"
                    className="icon-action-btn"
                    title={u.role === "superadmin" ? "Superadmin protected" : `Edit @${u.username}`}
                    onClick={() => {
                      setEditUser({ ...u, telegram_chat_id: u.telegram_chat_id || "" });
                      setNewPass("");
                    }}
                  >
                    ✎
                  </button>
                </td>
                <td>
                  <strong>{u.display_name || "—"}</strong>
                </td>
                <td>@{u.username}</td>
                <td>
                  <span className={`role-badge ${u.role}`}>{u.role}</span>
                </td>
                <td>
                  {u.telegram_chat_id ? (
                    <span>Personal ({u.telegram_chat_id})</span>
                  ) : (
                    <span className="muted">Central Admin Chat</span>
                  )}
                </td>
                <td>
                  <StatusPill status={u.active !== false ? "uploaded" : "failed"} />
                </td>
              </tr>
            ))}
            {!loading && !visible.length && (
              <tr>
                <td colSpan="7" className="empty-state">
                  No users match your current filters.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="telegram-help-strip">
        <strong>How personal Telegram OTP works (no extra bot token needed):</strong> Your single studio Telegram bot can message any user. The user simply opens Telegram, searches for your bot, taps <strong>Start</strong> once, and gets their numeric ID from <code>@userinfobot</code>. Leave Chat ID blank to route OTPs to your central admin Telegram.
      </div>

      {/* Add User Modal */}
      {showAddModal && (
        <div className="modal-backdrop" onClick={() => setShowAddModal(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>Create dashboard user</h3>
              <button type="button" className="toast-close" onClick={() => setShowAddModal(false)}>
                ×
              </button>
            </div>
            <form onSubmit={create}>
              <div className="two-col">
                <label>
                  Display name
                  <input
                    required
                    value={form.display_name}
                    onChange={(e) => setForm({ ...form, display_name: e.target.value })}
                    placeholder="e.g. Rahul Sharma"
                  />
                </label>
                <label>
                  Username
                  <input
                    required
                    pattern="[a-zA-Z0-9._-]{3,40}"
                    value={form.username}
                    onChange={(e) => setForm({ ...form, username: e.target.value })}
                    placeholder="e.g. rahul.sharma"
                  />
                </label>
                <label>
                  Initial password (min 12 chars)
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
                    <option value="operator">Operator (create & manage)</option>
                    <option value="viewer">Viewer (read-only)</option>
                  </select>
                </label>
                <label className="span-two">
                  Personal Telegram Chat ID <span className="optional">(optional — blank uses central chat)</span>
                  <input
                    value={form.telegram_chat_id}
                    onChange={(e) => setForm({ ...form, telegram_chat_id: e.target.value })}
                    placeholder="e.g. 123456789 (user must tap Start on your bot once)"
                  />
                </label>
              </div>
              <div className="button-row form-actions-row">
                <button className="primary" disabled={saving}>
                  {saving ? "Creating…" : "Create user"}
                </button>
                <button type="button" className="secondary" onClick={() => setShowAddModal(false)}>
                  Cancel
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit User Modal */}
      {editUser && (
        <div className="modal-backdrop" onClick={() => setEditUser(null)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>Manage user @{editUser.username}</h3>
              <button type="button" className="toast-close" onClick={() => setEditUser(null)}>
                ×
              </button>
            </div>
            {editUser.role === "superadmin" ? (
              <div>
                <p className="muted">
                  Superadmin role is protected. Use the top-right profile menu → <strong>Change Password</strong> to update your own password with Telegram confirmation.
                </p>
                <div className="button-row form-actions-row">
                  <button type="button" className="secondary" onClick={() => setEditUser(null)}>
                    Close
                  </button>
                </div>
              </div>
            ) : (
              <form onSubmit={saveEditUser}>
                <div className="two-col">
                  <label>
                    Display name
                    <input
                      required
                      value={editUser.display_name || ""}
                      onChange={(e) => setEditUser({ ...editUser, display_name: e.target.value })}
                    />
                  </label>
                  <label>
                    Role
                    <select
                      value={editUser.role}
                      onChange={(e) => setEditUser({ ...editUser, role: e.target.value })}
                    >
                      <option value="operator">Operator (create & manage)</option>
                      <option value="viewer">Viewer (read-only)</option>
                    </select>
                  </label>
                  <label className="span-two">
                    Personal Telegram Chat ID <span className="optional">(blank sends OTP to central chat)</span>
                    <input
                      value={editUser.telegram_chat_id || ""}
                      onChange={(e) => setEditUser({ ...editUser, telegram_chat_id: e.target.value })}
                      placeholder="Numeric Telegram Chat ID"
                    />
                  </label>
                  <label className="span-two">
                    Reset password <span className="optional">(leave blank to keep existing password)</span>
                    <input
                      type="password"
                      minLength="12"
                      autoComplete="new-password"
                      value={newPass}
                      onChange={(e) => setNewPass(e.target.value)}
                      placeholder="Enter new 12+ character password to reset"
                    />
                  </label>
                </div>
                <div className="button-row form-actions-row" style={{ justifyContent: "space-between" }}>
                  <div className="button-row">
                    <button className="primary" disabled={saving}>
                      {saving ? "Saving…" : "Save changes"}
                    </button>
                    <button type="button" className="secondary" onClick={() => setEditUser(null)}>
                      Cancel
                    </button>
                  </div>
                  <button type="button" className="danger" onClick={() => remove(editUser)}>
                    Delete user
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

/* Dedicated Separate Security Audit Page */
function SecurityAuditPage({ session, notify }) {
  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [filters, setFilters] = useState({ user: "all", event: "all", result: "all" });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const e = await callApi("security_audit", {}, session);
      setEvents(e.events || []);
    } catch (error) {
      notify(error.message, "error");
    } finally {
      setLoading(false);
    }
  }, [session, notify]);

  useEffect(() => {
    load();
  }, [load]);

  const eventTypes = [...new Set(events.map((x) => x.event_type))];
  const eventUsers = [...new Set(events.map((x) => x.username).filter(Boolean))];

  const visible = events.filter(
    (x) =>
      (filters.user === "all" || x.username === filters.user) &&
      (filters.event === "all" || x.event_type === filters.event) &&
      (filters.result === "all" || String(x.success) === filters.result) &&
      `${x.username || ""} ${x.event_type || ""} ${x.ip_address || ""} ${x.details || ""}`
        .toLowerCase()
        .includes(search.toLowerCase())
  );

  return (
    <section className="panel lm-users-panel">
      <div className="lm-toolbar">
        <div className="lm-filter-group">
          <div className="lm-search-box">
            <span>🔍</span>
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search IP, user, or event details…"
            />
          </div>
          <div className="lm-pill-select">
            <span>User:</span>
            <select value={filters.user} onChange={(e) => setFilters({ ...filters, user: e.target.value })}>
              <option value="all">All</option>
              {eventUsers.map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </div>
          <div className="lm-pill-select">
            <span>Event:</span>
            <select value={filters.event} onChange={(e) => setFilters({ ...filters, event: e.target.value })}>
              <option value="all">All</option>
              {eventTypes.map((x) => (
                <option key={x} value={x}>
                  {x.replaceAll("_", " ")}
                </option>
              ))}
            </select>
          </div>
          <div className="lm-pill-select">
            <span>Result:</span>
            <select value={filters.result} onChange={(e) => setFilters({ ...filters, result: e.target.value })}>
              <option value="all">All</option>
              <option value="true">Success</option>
              <option value="false">Blocked</option>
            </select>
          </div>
        </div>
        <span className="muted" style={{ fontSize: ".82rem" }}>
          {loading ? "Loading…" : `${visible.length} audit records`}
        </span>
      </div>

      <div className="table-scroll">
        <table className="lm-table">
          <thead>
            <tr>
              <th>Time (IST)</th>
              <th>User</th>
              <th>Event</th>
              <th>Result</th>
              <th>IP Address</th>
              <th>Browser & Device</th>
              <th>Details</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((event) => (
              <tr key={event.id}>
                <td>{formatDate(event.created_at)}</td>
                <td><strong>{event.username ? `@${event.username}` : "Unknown"}</strong></td>
                <td>{event.event_type.replaceAll("_", " ")}</td>
                <td>
                  <StatusPill status={event.success ? "uploaded" : "failed"} />
                </td>
                <td>{event.ip_address || event.ip_masked || "—"}</td>
                <td>
                  {event.device_metadata?.browser || "—"}
                  <br />
                  <span className="muted">
                    {event.device_metadata?.platform || ""} {event.device_metadata?.screen || ""}
                  </span>
                </td>
                <td className="muted">{event.details || "—"}</td>
              </tr>
            ))}
            {!loading && !visible.length && (
              <tr>
                <td colSpan="7" className="empty-state">
                  No matching security audit events.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function App() {
  const [session, setSession] = useState(() => localStorage.getItem("admin_session") || "");
  const [page, setPage] = useState("Overview");
  const [menu, setMenu] = useState(false);
  const [manualRefreshing, setManualRefreshing] = useState(false);
  const [ready, setReady] = useState(PREVIEW);
  const [error, setError] = useState("");
  const [toast, setToast] = useState(null);
  const [passwordModal, setPasswordModal] = useState(false);
  const [theme, setTheme] = useState(() => localStorage.getItem("studio_theme") || "light");
  const [store, setStore] = useState(() => (PREVIEW ? demo : emptyStore));
  const toastTimer = useRef(null);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem("studio_theme", theme);
  }, [theme]);

  const notify = useCallback((text, type = "success") => {
    clearTimeout(toastTimer.current);
    setToast({ text, type });
    toastTimer.current = setTimeout(() => setToast(null), 5500);
  }, []);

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
    const res = await callApi("secrets_status", {}, session);
    setStore((x) => ({
      ...x,
      secrets: res.secrets || {},
      secretLocations: res.locations || {},
      secretDetails: res.details || {},
      secretsCheckedAt: res.checked_at || new Date().toISOString(),
    }));
  }, [session]);

  // isManual = true ONLY when user clicks the Refresh button
  const load = useCallback(
    async (params = {}, isManual = false) => {
      if (!session) return;
      if (isManual) setManualRefreshing(true);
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
          scheduleHistory: values[1].schedule_history || [],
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
        if (isManual) setManualRefreshing(false);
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
    load({}, false);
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
    History: "Video publishing history and automated schedule logs.",
    Analytics: "Understand usage, tokens and failures.",
    "Voice profiles": "Free Linux voices and saved premium profiles.",
    Customization: "Defaults for multi-city coverage, AI providers and output.",
    Secrets: "Hourly server-side connection health and instant manual verification.",
    "Users & roles": "Manage operator and viewer accounts, roles and OTP routing.",
    "Security audit": "Dedicated access log of logins, OTP checks and role updates.",
  };

  const content = {
    Overview: <Overview data={store.overview} navigate={setPage} />,
    Generate: <Generate data={store.settings} voices={store.voices} session={session} onDone={() => load({}, false)} notify={notify} />,
    Schedule: <Schedule settings={store.settings} session={session} reload={() => load({}, false)} notify={notify} navigate={setPage} />,
    "Manual upload": <ManualUpload session={session} onDone={() => load({}, false)} notify={notify} />,
    History: (
      <History
        jobs={store.jobs}
        scheduleHistory={store.scheduleHistory}
        settings={store.settings}
        session={session}
        reload={() => load({}, false)}
        notify={notify}
      />
    ),
    Analytics: <Analytics data={store.analytics} reload={(p) => load(p, false)} />,
    "Voice profiles": <Voices voices={store.voices} session={session} reload={() => load({}, false)} notify={notify} />,
    Customization: <Customization settings={store.settings} session={session} reload={() => load({}, false)} notify={notify} />,
    Secrets: (
      <Secrets
        status={store.secrets}
        locations={store.secretLocations}
        details={store.secretDetails}
        checkedAt={store.secretsCheckedAt}
        session={session}
        onCheckLive={loadSecretsLive}
        notify={notify}
      />
    ),
    "Users & roles": <UsersRolesPage session={session} notify={notify} />,
    "Security audit": <SecurityAuditPage session={session} notify={notify} />,
  }[page];

  const navItems =
    store.user?.role === "superadmin"
      ? [...baseNav.slice(0, 2), "Schedule", ...baseNav.slice(2), "Users & roles", "Security audit"]
      : store.user?.role === "viewer"
      ? baseNav.filter((x) => !["Generate", "Manual upload", "Customization"].includes(x))
      : baseNav;

  return (
    <div className="app-shell">
      <ToastBanner toast={toast} onClose={() => setToast(null)} />
      <PasswordModal
        open={passwordModal}
        onClose={() => setPasswordModal(false)}
        session={session}
        notify={notify}
      />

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
          user={store.user}
          theme={theme}
          onToggleTheme={setTheme}
          onRefresh={() => load({}, true)}
          onLogout={logout}
          manualRefreshing={manualRefreshing}
          onMenu={() => setMenu(!menu)}
          onOpenPasswordModal={() => setPasswordModal(true)}
          onNavigate={setPage}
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
