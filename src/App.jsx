import { useCallback, useEffect, useMemo, useRef, useState } from "react";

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

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const formatDate = (value) =>
  value
    ? new Intl.DateTimeFormat("en-IN", {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: "Asia/Kolkata",
      }).format(new Date(value))
    : "—";

// Compute upcoming scheduled run timestamps accurately in IST (+05:30)
function getUpcomingRuns(schedule, count = 5) {
  if (!schedule || schedule.enabled === false) return [];
  const days = Array.isArray(schedule.days) && schedule.days.length ? schedule.days.map(Number) : [0, 1, 2, 3, 4, 5, 6];
  const [hh, mm] = String(schedule.time || "09:00")
    .split(":")
    .map((n) => Number(n) || 0);

  const nowUtcMs = Date.now();
  const istOffsetMs = 330 * 60 * 1000;
  const nowIst = new Date(nowUtcMs + istOffsetMs);

  const results = [];
  for (let offset = 0; offset <= 21 && results.length < count; offset++) {
    const candidateIst = new Date(
      Date.UTC(
        nowIst.getUTCFullYear(),
        nowIst.getUTCMonth(),
        nowIst.getUTCDate() + offset,
        hh,
        mm,
        0,
        0
      )
    );
    const dow = candidateIst.getUTCDay();
    if (!days.includes(dow)) continue;
    const candidateUtcMs = candidateIst.getTime() - istOffsetMs;
    if (candidateUtcMs > nowUtcMs + 15000) {
      results.push(new Date(candidateUtcMs));
    }
  }
  return results;
}

function formatCountdown(targetDate, nowMs) {
  if (!targetDate) return "";
  const diff = targetDate.getTime() - nowMs;
  if (diff <= 0) return "Starting any moment…";
  const totalMin = Math.floor(diff / 60000);
  const days = Math.floor(totalMin / 1440);
  const hours = Math.floor((totalMin % 1440) / 60);
  const mins = totalMin % 60;
  if (days > 0) return `in ${days}d ${hours}h ${mins}m`;
  if (hours > 0) return `in ${hours}h ${mins}m`;
  return `in ${mins}m`;
}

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

const readCachedUser = () => {
  try {
    const raw = localStorage.getItem("admin_user");
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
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
      llm: "gemini",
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
    schedule: {
      enabled: true,
      time: "09:00",
      days: [0, 1, 2, 3, 4, 5, 6],
      timezone: "Asia/Kolkata",
      github_synced: false,
    },
  },
  secrets: {},
  secretLocations: {},
  secretDetails: {},
  secretsCheckedAt: "",
  user: readCachedUser(),
};

const demo = {
  ...emptyStore,
  overview: {
    status: "idle",
    stage: "Latest video published on YouTube",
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
      llm: "gemini",
      voice: "English India",
      duration: 45,
      city: "Mumbai, Pune",
    },
  },
  settings: {
    ...emptyStore.settings,
    cities: ["Mumbai", "Pune"],
    schedule: {
      enabled: true,
      time: "21:00",
      days: [0, 1, 2, 3, 4, 5, 6],
      timezone: "Asia/Kolkata",
      cron: "30 15 * * 0,1,2,3,4,5,6",
      github_synced: true,
    },
  },
  secrets: {
    login_credentials: true,
    github: true,
    telegram: true,
    cloudinary: true,
    database: true,
    gemini: true,
    anthropic: false,
    tavily: true,
    elevenlabs: false,
    youtube: true,
    approval_webhook: true,
  },
  secretsCheckedAt: new Date().toISOString(),
  user: { username: "superadmin", display_name: "Superadmin", role: "superadmin" },
};

async function callApi(action, payload = {}, session = "") {
  if (PREVIEW) {
    if (action === "history") return { jobs: demo.jobs, schedule_history: demo.scheduleHistory };
    if (action === "secrets_status")
      return { secrets: demo.secrets, locations: {}, details: {}, checked_at: new Date().toISOString() };
    if (action === "me") return { user: demo.user };
    if (action === "request_password_otp") return { challenge_id: "demo-challenge" };
    if (action === "list_users")
      return {
        users: [
          { id: "1", username: "superadmin", display_name: "Superadmin", role: "superadmin", telegram_chat_id: "", active: true },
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

function StatusPill({ status, labelOverride }) {
  const raw = String(status || "unknown");
  const text = labelOverride || raw.replaceAll("_", " ");
  return <span className={`status ${raw}`}>{text}</span>;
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
          {
            current_password: credentials.password,
            new_password: nextPassword.password,
            otp_verified_via_login: true,
          },
          data.session_token
        );
        await callApi("logout", {}, data.session_token);
        setChallenge("");
        setCode("");
        setMode("login");
        setCredentials({ username: credentials.username, password: "" });
        setNextPassword({ password: "", confirm: "" });
        setNotice("Password changed after OTP verification. Sign in with your new password.");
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
              6-digit Telegram OTP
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
              {busy ? "Checking…" : mode === "change" ? "Verify OTP & change password" : "Verify and login"}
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

        <div className="profile-dropdown-wrap" ref={menuRef}>
          <button
            type="button"
            className={`profile-trigger ${openMenu ? "open" : ""}`}
            onClick={() => setOpenMenu(!openMenu)}
            aria-expanded={openMenu}
          >
            <span className="profile-avatar-icon">
              {(user?.display_name || user?.username || "S").slice(0, 1).toUpperCase()}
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
                <span>Change Password (OTP)</span>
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

/* 2-Step OTP Verified Password Change Modal */
function PasswordModal({ open, onClose, session, notify }) {
  const [own, setOwn] = useState({ current_password: "", new_password: "", confirm: "" });
  const [challengeId, setChallengeId] = useState("");
  const [otpCode, setOtpCode] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) {
      setOwn({ current_password: "", new_password: "", confirm: "" });
      setChallengeId("");
      setOtpCode("");
    }
  }, [open]);

  if (!open) return null;

  const requestOtpStep = async (e) => {
    e.preventDefault();
    if (own.new_password !== own.confirm) {
      notify("New passwords do not match.", "error");
      return;
    }
    setSaving(true);
    try {
      const res = await callApi(
        "request_password_otp",
        { current_password: own.current_password, new_password: own.new_password },
        session
      );
      setChallengeId(res.challenge_id);
      notify("6-digit verification OTP sent to your Telegram. Enter it to complete the password change.");
    } catch (err) {
      notify(err.message, "error");
    } finally {
      setSaving(false);
    }
  };

  const confirmOtpStep = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      await callApi(
        "change_own_password",
        {
          current_password: own.current_password,
          new_password: own.new_password,
          challenge_id: challengeId,
          code: otpCode,
        },
        session
      );
      notify("Password verified with OTP and updated securely.");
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
          <h3>{challengeId ? "Verify Telegram OTP" : "Change password (requires OTP)"}</h3>
          <button type="button" className="toast-close" onClick={onClose}>
            ×
          </button>
        </div>

        {!challengeId ? (
          <>
            <p className="muted">
              Step 1 of 2: Verify your current password and choose a new password. A 6-digit OTP will be sent to Telegram before any change takes effect.
            </p>
            <form onSubmit={requestOtpStep}>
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
                  {saving ? "Sending OTP…" : "Send Telegram OTP →"}
                </button>
                <button type="button" className="secondary" onClick={onClose}>
                  Cancel
                </button>
              </div>
            </form>
          </>
        ) : (
          <>
            <p className="muted">
              Step 2 of 2: Enter the 6-digit verification code sent to your Telegram chat to confirm changing your password.
            </p>
            <form onSubmit={confirmOtpStep}>
              <label>
                6-digit Telegram OTP
                <input
                  autoFocus
                  inputMode="numeric"
                  pattern="[0-9]{6}"
                  maxLength="6"
                  required
                  placeholder="000000"
                  value={otpCode}
                  onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, ""))}
                />
              </label>
              <div className="button-row form-actions-row">
                <button className="primary" disabled={saving || otpCode.length !== 6}>
                  {saving ? "Verifying…" : "Verify OTP & update password"}
                </button>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => {
                    setChallengeId("");
                    setOtpCode("");
                  }}
                >
                  Back
                </button>
              </div>
            </form>
          </>
        )}
      </div>
    </div>
  );
}

function Overview({ data, settings, navigate, session, onDone, notify }) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [runningScheduledNow, setRunningScheduledNow] = useState(false);

  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 30000);
    return () => clearInterval(t);
  }, []);

  const current = data.selection || {};
  const schedule = settings?.schedule || { enabled: false, time: "09:00", days: [0, 1, 2, 3, 4, 5, 6] };
  const upcoming = useMemo(() => getUpcomingRuns(schedule, 3), [schedule, nowMs]);
  const nextRun = upcoming[0] || null;

  const steps = ["Queued", "Research", "Video", "Your approval", "YouTube"];
  const progress = Math.max(0, Math.min(100, Number(data.progress || 0)));

  const latestUploaded =
    data.status === "uploaded" ||
    (data.status === "idle" &&
      (data.latest_job?.status === "uploaded" ||
        data.current_job?.status === "uploaded" ||
        /uploaded to youtube/i.test(String(data.stage || ""))));

  const active = latestUploaded
    ? 5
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

  const triggerScheduledNow = async () => {
    setRunningScheduledNow(true);
    try {
      const res = await callApi("run_scheduled_now", {}, session);
      notify(res.message || "Scheduled video generation triggered right now.");
      onDone?.();
    } catch (err) {
      notify(err.message, "error");
    } finally {
      setRunningScheduledNow(false);
    }
  };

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
              ? "Your latest video completed all stages including Telegram approval and YouTube upload."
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

      {/* Dedicated Scheduled Video Card on Overview */}
      <section className="panel overview-schedule-card">
        <div className="overview-schedule-main">
          <div className="status-line">
            <span className="section-label">SCHEDULED VIDEO AUTOMATION</span>
            <StatusPill
              status={schedule.enabled ? "scheduled" : "paused"}
              labelOverride={schedule.enabled ? "Scheduled" : "Paused"}
            />
            {schedule.enabled && (
              <span className={`sync-pill ${schedule.github_synced ? "ok" : "warn"}`}>
                {schedule.github_synced ? "✓ GitHub Cron Synced" : "⚠ GitHub Token Needs Workflow Scope"}
              </span>
            )}
          </div>
          <h3>
            {schedule.enabled && nextRun
              ? `Next scheduled video: ${formatDate(nextRun)} (${formatCountdown(nextRun, nowMs)})`
              : "Automatic daily video schedule is currently paused"}
          </h3>
          <p className="muted">
            {schedule.enabled
              ? `Runs at ${schedule.time || "09:00"} IST on ${(schedule.days || [0, 1, 2, 3, 4, 5, 6])
                  .map((d) => DAY_NAMES[d])
                  .join(", ")} · AI: ${current.llm === "anthropic" ? "Claude" : "Gemini"} · Coverage: ${
                  current.city || "Nationwide"
                } · Sends draft to Telegram for approval.`
              : "Enable automatic creation in Schedule to generate daily source-backed drafts automatically."}
          </p>
        </div>
        <div className="button-row">
          <button
            type="button"
            className="primary"
            disabled={runningScheduledNow}
            onClick={triggerScheduledNow}
          >
            {runningScheduledNow ? "Starting…" : "Run scheduled video now"}
          </button>
          <button type="button" className="secondary" onClick={() => navigate("Schedule")}>
            Configure schedule
          </button>
        </div>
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

/* Comprehensive Schedule Automation Control Center */
function Schedule({ settings, scheduleHistory = [], session, reload, notify }) {
  const fallback = { enabled: true, time: "09:00", days: [0, 1, 2, 3, 4, 5, 6], timezone: "Asia/Kolkata" };
  const [form, setForm] = useState(settings?.schedule || fallback);
  const [busy, setBusy] = useState(false);
  const [testingNow, setTestingNow] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    setForm(settings?.schedule || fallback);
  }, [settings]);

  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 30000);
    return () => clearInterval(t);
  }, []);

  const upcomingRuns = useMemo(() => getUpcomingRuns(form, 5), [form, nowMs]);

  const toggle = (day) =>
    setForm((x) => ({
      ...x,
      days: x.days.includes(day) ? x.days.filter((d) => d !== day) : [...x.days, day].sort(),
    }));

  const selectPresetDays = (daysArray) => setForm((x) => ({ ...x, days: daysArray }));

  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await callApi("save_schedule", form, session);
      notify(res.message || "Schedule saved.");
      await reload();
    } catch (error) {
      notify(error.message, "error");
    } finally {
      setBusy(false);
    }
  };

  const runNow = async () => {
    setTestingNow(true);
    try {
      const res = await callApi("run_scheduled_now", {}, session);
      notify(res.message || "Scheduled video job triggered right now!");
      await reload();
    } catch (err) {
      notify(err.message, "error");
    } finally {
      setTestingNow(false);
    }
  };

  const savedSchedule = settings?.schedule || fallback;
  const cities = parseCities(settings);

  return (
    <div className="schedule-grid-layout">
      <section className="panel form-panel">
        <div className="panel-heading">
          <div>
            <span className="section-label">AUTOMATIC VIDEO SCHEDULE</span>
            <h2>Configure daily studio schedule</h2>
          </div>
          <StatusPill
            status={savedSchedule.enabled ? "scheduled" : "paused"}
            labelOverride={savedSchedule.enabled ? "Scheduled & Active" : "Paused"}
          />
        </div>
        <p className="muted">
          All times use India Standard Time (GMT+05:30). Every scheduled video automatically uses your Customization defaults and sends the finished draft to Telegram for your approval before YouTube upload.
        </p>

        {savedSchedule.enabled && savedSchedule.github_synced === false && (
          <div className="notice warning" style={{ marginBottom: "16px" }}>
            <strong>Action needed for GitHub cron timer:</strong> Your schedule is saved in Supabase, but GitHub denied editing <code>.github/workflows/generate-video.yml</code> (403). Enable <strong>Contents: Read & write</strong> and <strong>Workflows: Read & write</strong> on your <code>GITHUB_TOKEN</code>, then click <strong>Save schedule</strong> again so GitHub triggers automatically!
          </div>
        )}

        <form onSubmit={save}>
          <label className="check schedule-check">
            <input
              type="checkbox"
              checked={Boolean(form.enabled)}
              onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
            />
            <span>Enable automatic scheduled video creation</span>
          </label>

          <div className="two-col">
            <label>
              Daily start time (IST)
              <input
                type="time"
                required
                value={form.time || "09:00"}
                onChange={(e) => setForm({ ...form, time: e.target.value })}
              />
            </label>
            <label>
              Quick day presets
              <div className="button-row" style={{ minHeight: "44px" }}>
                <button type="button" className="secondary compact-btn" onClick={() => selectPresetDays([0, 1, 2, 3, 4, 5, 6])}>
                  Every day
                </button>
                <button type="button" className="secondary compact-btn" onClick={() => selectPresetDays([1, 2, 3, 4, 5])}>
                  Weekdays
                </button>
                <button type="button" className="secondary compact-btn" onClick={() => selectPresetDays([0, 6])}>
                  Weekends
                </button>
              </div>
            </label>
          </div>

          <label>Active days of the week</label>
          <div className="day-picker">
            {DAY_NAMES.map((name, index) => (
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

          <div className="button-row form-actions-row">
            <button className="primary" disabled={busy}>
              {busy ? "Syncing schedule…" : "Save & sync schedule"}
            </button>
            <button
              type="button"
              className="secondary"
              disabled={testingNow}
              onClick={runNow}
            >
              {testingNow ? "Dispatching…" : "▶ Run scheduled job right now"}
            </button>
          </div>
        </form>
      </section>

      <aside className="panel schedule-sidebar-panel">
        <span className="section-label">UPCOMING SCHEDULED RUNS</span>
        <h2>Next 5 automated videos</h2>
        {form.enabled && upcomingRuns.length ? (
          <ol className="upcoming-run-list">
            {upcomingRuns.map((dt, idx) => (
              <li key={dt.toISOString()} className={idx === 0 ? "next-up" : ""}>
                <div>
                  <strong>{formatDate(dt)}</strong>
                  <small>{idx === 0 ? `Next run · ${formatCountdown(dt, nowMs)}` : formatCountdown(dt, nowMs)}</small>
                </div>
                <StatusPill status="scheduled" labelOverride={idx === 0 ? "Next up" : "Queued"} />
              </li>
            ))}
          </ol>
        ) : (
          <p className="muted">Automatic schedule is paused. Enable the checkbox to preview upcoming run times.</p>
        )}

        <div className="schedule-blueprint">
          <span className="section-label">SCHEDULED VIDEO BLUEPRINT</span>
          <dl>
            <div>
              <dt>AI Provider</dt>
              <dd>{settings?.llm_provider === "anthropic" ? "Claude (Anthropic)" : "Google Gemini"}</dd>
            </div>
            <div>
              <dt>Languages</dt>
              <dd>
                {settings?.audio_language || "English"} audio · {settings?.subtitle_language || "Hindi"} subs
              </dd>
            </div>
            <div>
              <dt>Target Coverage</dt>
              <dd>{formatCitySummary(cities, settings?.country)}</dd>
            </div>
            <div>
              <dt>Duration & Privacy</dt>
              <dd>
                {settings?.duration || 60}s · {settings?.privacy || "private"}
              </dd>
            </div>
            <div>
              <dt>GitHub Cron Expression</dt>
              <dd>
                <code>{savedSchedule.cron || "Not synced yet"}</code>
              </dd>
            </div>
          </dl>
        </div>
      </aside>

      <section className="panel span-two">
        <span className="section-label">RECENT SCHEDULE CHANGES</span>
        <h3>Schedule audit trail</h3>
        {scheduleHistory.length ? (
          <div className="table-scroll">
            <table className="lm-table">
              <thead>
                <tr>
                  <th>Updated At</th>
                  <th>User</th>
                  <th>Schedule State</th>
                  <th>Time (IST)</th>
                  <th>Days</th>
                  <th>GitHub Sync Status</th>
                </tr>
              </thead>
              <tbody>
                {scheduleHistory.slice(0, 10).map((item, idx) => (
                  <tr key={item.id || idx}>
                    <td>{formatDate(item.created_at)}</td>
                    <td>@{item.username || "superadmin"}</td>
                    <td>
                      <StatusPill
                        status={item.enabled ? "scheduled" : "paused"}
                        labelOverride={item.enabled ? "Scheduled" : "Paused"}
                      />
                    </td>
                    <td>{item.time || "09:00"}</td>
                    <td>{(item.days || []).map((d) => DAY_NAMES[d]).join(", ")}</td>
                    <td>{item.note || (item.github_synced ? "Synced to GitHub YAML" : "Saved in DB")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="muted">Save your schedule above to record its sync status here.</p>
        )}
      </section>
    </div>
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
        <button type="button" className={tab === "videos" ? "active" : ""} onClick={() => setTab("videos")}>
          Video history ({jobs.length})
        </button>
        <button type="button" className={tab === "schedule" ? "active" : ""} onClick={() => setTab("schedule")}>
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
                    <button className="primary" disabled={Boolean(working)} onClick={() => act("retry_upload", job.id)}>
                      {working === job.id + "retry_upload" ? "Starting…" : "Upload to YouTube"}
                    </button>
                  )}
                  {["awaiting_approval", "rejected", "expired", "upload_failed", "approved"].includes(job.status) && (
                    <button className="secondary" disabled={Boolean(working)} onClick={() => act("resend_approval", job.id)}>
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
                  : `Scheduled at ${settings?.schedule?.time || "09:00"} IST`}
              </h3>
              <p className="muted">
                Days: {(settings?.schedule?.days || [0, 1, 2, 3, 4, 5, 6]).map((d) => DAY_NAMES[d]).join(", ")} · Coverage:{" "}
                {formatCitySummary(parseCities(settings), settings?.country)}
              </p>
            </div>
            <StatusPill
              status={settings?.schedule?.enabled === false ? "paused" : "scheduled"}
              labelOverride={settings?.schedule?.enabled === false ? "Paused" : "Scheduled"}
            />
          </div>

          <h3 className="sub-heading">Schedule configuration history</h3>
          {scheduleHistory.length ? (
            <div className="table-scroll">
              <table className="lm-table">
                <thead>
                  <tr>
                    <th>Updated at</th>
                    <th>Changed by</th>
                    <th>Schedule State</th>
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
                        <StatusPill
                          status={item.enabled ? "scheduled" : "paused"}
                          labelOverride={item.enabled ? "Scheduled" : "Paused"}
                        />
                      </td>
                      <td>{item.time || "09:00"}</td>
                      <td>{(item.days || []).map((d) => DAY_NAMES[d]).join(", ") || "All days"}</td>
                      <td>{item.note || (item.github_synced ? "GitHub cron synced" : "Saved in database")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="muted">No schedule updates recorded yet.</p>
          )}

          <h3 className="sub-heading" style={{ marginTop: "28px" }}>
            Automated video runs ({scheduledRuns.length})
          </h3>
          {scheduledRuns.length ? (
            <div className="table-scroll">
              <table className="lm-table">
                <thead>
                  <tr>
                    <th>Created</th>
                    <th>Video title</th>
                    <th>Topic</th>
                    <th>Video Status</th>
                  </tr>
                </thead>
                <tbody>
                  {scheduledRuns.slice(0, 20).map((r) => (
                    <tr key={r.id}>
                      <td>{formatDate(r.created_at)}</td>
                      <td>
                        <strong>{r.title}</strong>
                      </td>
                      <td>{r.topic}</td>
                      <td>
                        <StatusPill status={r.status} />
                      </td>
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
            {activeX !== null && (
              <line x1={activeX} y1="32" x2={activeX} y2="180" stroke="#94a3b8" strokeWidth="1.5" strokeDasharray="4 4" />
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
            <div className="chart-tooltip" style={{ left: `${Math.min(Math.max((activeX / 600) * 100, 18), 82)}%` }}>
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
          <LineChart points={data.failure_daily || []} label="Failures over time by reason" empty="No failures in this period." />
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
                    <button type="button" className="danger compact-btn" disabled={busy} onClick={() => removeVoice(v)}>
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
                <input required value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
              </label>
              <label>
                Language
                <select value={editing.language} onChange={(e) => setEditing({ ...editing, language: e.target.value })}>
                  <option>English</option>
                  <option>Hindi</option>
                  <option>Multilingual</option>
                </select>
              </label>
              <label className="span-two">
                ElevenLabs voice ID
                <input required value={editing.voice_id} onChange={(e) => setEditing({ ...editing, voice_id: e.target.value })} />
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
            <input required placeholder="e.g. Roger (English)" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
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
            <input required placeholder="Paste voice ID from ElevenLabs voice library" value={form.voice_id} onChange={(e) => setForm({ ...form, voice_id: e.target.value })} />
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

function Customization({ settings, session, reload, notify, navigate }) {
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
              <CityMultiInput cities={form.cities || []} country={form.country || "IN"} onChange={(next) => change("cities", next)} />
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
            <small className="muted">
              Need to add or rotate an API key?{" "}
              <button type="button" className="inline-link-btn" onClick={() => navigate("Secrets")}>
                Add API keys in Secrets →
              </button>
            </small>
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

/* Secrets Page with Direct API Key Addition (Anthropic, Gemini, Tavily, ElevenLabs, YouTube, Custom) */
const SECRET_PRESETS = [
  { key: "ANTHROPIC_API_KEY", label: "Anthropic / Claude API Key (ANTHROPIC_API_KEY)", placeholder: "sk-ant-api03-..." },
  { key: "GEMINI_API_KEY", label: "Google Gemini API Key (GEMINI_API_KEY)", placeholder: "AIzaSy..." },
  { key: "TAVILY_API_KEY", label: "Tavily Search API Key (TAVILY_API_KEY)", placeholder: "tvly-..." },
  { key: "ELEVENLABS_API_KEY", label: "ElevenLabs Voice API Key (ELEVENLABS_API_KEY)", placeholder: "sk_..." },
  { key: "CLOUDINARY_URL", label: "Cloudinary URL (CLOUDINARY_URL)", placeholder: "cloudinary://api_key:api_secret@cloud_name" },
  { key: "YOUTUBE_CLIENT_SECRETS_JSON", label: "YouTube Client Secrets JSON", placeholder: '{"installed":{"client_id":...}}', multiline: true },
  { key: "YOUTUBE_TOKEN_JSON", label: "YouTube Refresh Token JSON", placeholder: '{"token":...,"refresh_token":...}', multiline: true },
  { key: "CUSTOM", label: "Other / Custom Provider Key…", placeholder: "Enter secret value" },
];

function Secrets({ status, locations = {}, details = {}, checkedAt, user, session, onCheckLive, notify }) {
  const [checking, setChecking] = useState(false);
  const [selectedPreset, setSelectedPreset] = useState("ANTHROPIC_API_KEY");
  const [customKeyName, setCustomKeyName] = useState("");
  const [secretValue, setSecretValue] = useState("");
  const [savingSecret, setSavingSecret] = useState(false);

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

  // Hourly auto-check (zero unnecessary API spam)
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

  const saveProviderSecret = async (e) => {
    e.preventDefault();
    const targetName =
      selectedPreset === "CUSTOM"
        ? customKeyName.trim().toUpperCase().replace(/[^A-Z0-9_]/g, "_")
        : selectedPreset;
    if (!targetName || !secretValue.trim()) {
      notify("Select a provider key name and paste its secret value.", "error");
      return;
    }
    setSavingSecret(true);
    try {
      const res = await callApi("save_provider_secret", { secret_name: targetName, secret_value: secretValue.trim() }, session);
      setSecretValue("");
      setCustomKeyName("");
      notify(res.message || `${targetName} encrypted and saved.`);
      await runLiveCheck(false);
    } catch (err) {
      notify(err.message, "error");
    } finally {
      setSavingSecret(false);
    }
  };

  const activePresetObj = SECRET_PRESETS.find((p) => p.key === selectedPreset) || SECRET_PRESETS[0];

  const formatSecretTitle = (name) => {
    const map = {
      github: "GitHub",
      youtube: "YouTube",
      anthropic: "Claude / Anthropic",
      gemini: "Google Gemini",
      tavily: "Tavily Search",
      elevenlabs: "ElevenLabs TTS",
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
            <h2>Credentials & provider status</h2>
          </div>
          <div className="live-check-bar">
            {checkedAt && <small className="muted">Checked {formatDate(checkedAt)}</small>}
            <button type="button" className="secondary compact-btn" disabled={checking} onClick={() => runLiveCheck(true)}>
              {checking ? "Verifying…" : "Verify connections now"}
            </button>
          </div>
        </div>

        <p className="muted">
          Checks run automatically once per hour or anytime you click <strong>Verify connections now</strong>. Click any unconfigured provider below to add its API key directly.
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
                    {ok ? "Verified" : info.label || "Not configured"} · {locations[name] || "Server-side"}
                  </p>
                  {!ok && info.note && <small className="secret-hint">{info.note}</small>}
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

      {/* Add / Rotate API Keys Directly from UI */}
      {user?.role === "superadmin" && (
        <section className="panel form-panel" style={{ marginTop: "20px" }}>
          <span className="section-label">ADD OR UPDATE API KEYS</span>
          <h2>Configure AI & publishing credentials</h2>
          <p className="muted">
            Paste an API key for <strong>Anthropic (Claude)</strong>, <strong>Gemini</strong>, <strong>Tavily</strong>, <strong>ElevenLabs</strong>, <strong>YouTube</strong>, or any custom secret. Your key is encrypted server-side with GitHub's public key (LibSodium sealed box) and pushed straight to GitHub Actions Secrets—never stored in browser storage or logs.
          </p>

          <form onSubmit={saveProviderSecret}>
            <div className="two-col">
              <label className={selectedPreset === "CUSTOM" ? "" : "span-two"}>
                Provider / Secret type
                <select value={selectedPreset} onChange={(e) => setSelectedPreset(e.target.value)}>
                  {SECRET_PRESETS.map((item) => (
                    <option key={item.key} value={item.key}>
                      {item.label}
                    </option>
                  ))}
                </select>
              </label>

              {selectedPreset === "CUSTOM" && (
                <label>
                  Custom secret variable name
                  <input
                    required
                    placeholder="e.g. OPENAI_API_KEY"
                    value={customKeyName}
                    onChange={(e) => setCustomKeyName(e.target.value.toUpperCase())}
                  />
                </label>
              )}

              <label className="span-two">
                Secret API key / JSON value
                {activePresetObj.multiline ? (
                  <textarea
                    required
                    placeholder={activePresetObj.placeholder}
                    value={secretValue}
                    onChange={(e) => setSecretValue(e.target.value)}
                  />
                ) : (
                  <input
                    type="password"
                    required
                    autoComplete="new-password"
                    placeholder={activePresetObj.placeholder}
                    value={secretValue}
                    onChange={(e) => setSecretValue(e.target.value)}
                  />
                )}
              </label>
            </div>

            <div className="form-actions-row">
              <button className="primary" disabled={savingSecret}>
                {savingSecret ? "Encrypting & saving…" : "Encrypt & save API key"}
              </button>
            </div>
          </form>
        </section>
      )}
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
    const matchesOtp = otpFilter === "all" || (otpFilter === "personal" ? hasPersonal : !hasPersonal);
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

  return (
    <section className="panel lm-users-panel">
      <div className="lm-toolbar">
        <div className="lm-filter-group">
          <div className="lm-search-box">
            <span>🔍</span>
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Filter users by name or username…" />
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
                  onChange={(e) => setSelectedIds(e.target.checked ? visible.map((u) => u.id) : [])}
                />
              </th>
              <th style={{ width: "68px" }}>Actions</th>
              <th>Display Name</th>
              <th>User Name</th>
              <th>Role</th>
              <th>Telegram OTP Routing</th>
              <th>Account State</th>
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
                      setSelectedIds(e.target.checked ? [...selectedIds, u.id] : selectedIds.filter((id) => id !== u.id))
                    }
                  />
                </td>
                <td>
                  <button
                    type="button"
                    className="icon-action-btn"
                    title={`Manage @${u.username}`}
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
                <td>{u.telegram_chat_id ? <span>Personal ({u.telegram_chat_id})</span> : <span className="muted">Central Admin Chat</span>}</td>
                <td>
                  <StatusPill status={u.active !== false ? "idle" : "failed"} labelOverride={u.active !== false ? "Active" : "Disabled"} />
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
                  <input required value={form.display_name} onChange={(e) => setForm({ ...form, display_name: e.target.value })} placeholder="e.g. Rahul Sharma" />
                </label>
                <label>
                  Username
                  <input required pattern="[a-zA-Z0-9._-]{3,40}" value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} placeholder="e.g. rahul.sharma" />
                </label>
                <label>
                  Initial password (min 12 chars)
                  <input required type="password" minLength="12" autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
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
                  <input value={form.telegram_chat_id} onChange={(e) => setForm({ ...form, telegram_chat_id: e.target.value })} placeholder="e.g. 123456789" />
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
                  Superadmin role is protected. Use the top-right profile menu → <strong>Change Password (OTP)</strong> to update your password with 2-step Telegram OTP verification.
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
                    <input required value={editUser.display_name || ""} onChange={(e) => setEditUser({ ...editUser, display_name: e.target.value })} />
                  </label>
                  <label>
                    Role
                    <select value={editUser.role} onChange={(e) => setEditUser({ ...editUser, role: e.target.value })}>
                      <option value="operator">Operator (create & manage)</option>
                      <option value="viewer">Viewer (read-only)</option>
                    </select>
                  </label>
                  <label className="span-two">
                    Personal Telegram Chat ID <span className="optional">(blank sends OTP to central chat)</span>
                    <input value={editUser.telegram_chat_id || ""} onChange={(e) => setEditUser({ ...editUser, telegram_chat_id: e.target.value })} placeholder="Numeric Telegram Chat ID" />
                  </label>
                  <label className="span-two">
                    Reset password <span className="optional">(leave blank to keep existing password)</span>
                    <input type="password" minLength="12" autoComplete="new-password" value={newPass} onChange={(e) => setNewPass(e.target.value)} placeholder="Enter new 12+ character password to reset" />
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
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search IP, user, or event details…" />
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
                <td>
                  <strong>{event.username ? `@${event.username}` : "Unknown"}</strong>
                </td>
                <td>{event.event_type.replaceAll("_", " ")}</td>
                <td>
                  <StatusPill status={event.success ? "idle" : "failed"} labelOverride={event.success ? "Verified" : "Blocked"} />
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
  const [ready, setReady] = useState(() => PREVIEW || Boolean(readCachedUser()));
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
    if (user) localStorage.setItem("admin_user", JSON.stringify(user));
    setSession(token);
    setStore((x) => ({ ...x, user }));
    setReady(true);
  };

  const logout = useCallback(async () => {
    try {
      if (session && !PREVIEW) await callApi("logout", {}, session);
    } catch {}
    localStorage.removeItem("admin_session");
    localStorage.removeItem("admin_user");
    setSession("");
    setReady(false);
    setStore(PREVIEW ? demo : { ...emptyStore, user: null });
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
        const fetchedUser = values[6].user;
        if (fetchedUser) localStorage.setItem("admin_user", JSON.stringify(fetchedUser));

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
          user: fetchedUser || x.user,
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
    Overview: "Live publishing status, upcoming scheduled video countdown and studio defaults.",
    Generate: "Build one complete, source-backed video.",
    Schedule: "Configure automatic daily IST generation, upcoming run calendar and workflow sync.",
    "Manual upload": "Send an existing MP4 through Telegram approval.",
    History: "Video publishing history and automated schedule logs.",
    Analytics: "Understand usage, tokens and failures.",
    "Voice profiles": "Free Linux voices and saved premium profiles.",
    Customization: "Defaults for multi-city coverage, AI providers and output.",
    Secrets: "Connection health and direct encrypted API key setup (Anthropic, Gemini, Tavily, YouTube).",
    "Users & roles": "Manage operator and viewer accounts, roles and OTP routing.",
    "Security audit": "Dedicated access log of logins, OTP checks and role updates.",
  };

  const content = {
    Overview: (
      <Overview
        data={store.overview}
        settings={store.settings}
        navigate={setPage}
        session={session}
        onDone={() => load({}, false)}
        notify={notify}
      />
    ),
    Generate: <Generate data={store.settings} voices={store.voices} session={session} onDone={() => load({}, false)} notify={notify} />,
    Schedule: (
      <Schedule
        settings={store.settings}
        scheduleHistory={store.scheduleHistory}
        session={session}
        reload={() => load({}, false)}
        notify={notify}
      />
    ),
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
    Customization: (
      <Customization
        settings={store.settings}
        session={session}
        reload={() => load({}, false)}
        notify={notify}
        navigate={setPage}
      />
    ),
    Secrets: (
      <Secrets
        status={store.secrets}
        locations={store.secretLocations}
        details={store.secretDetails}
        checkedAt={store.secretsCheckedAt}
        user={store.user}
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
      <PasswordModal open={passwordModal} onClose={() => setPasswordModal(false)} session={session} notify={notify} />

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
          <span>{store.user?.display_name || "Administrator"}</span>
          <small>
            @{store.user?.username || "admin"} · {store.user?.role || "secure session"}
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
