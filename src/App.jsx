import { Component, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import TracesConfigPage from "./TracesConfig.jsx";

class StudioErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, message: "" };
  }
  static getDerivedStateFromError(error) {
    return { hasError: true, message: String(error?.message || error || "Unexpected UI error") };
  }
  componentDidCatch(error, info) {
    console.error("[StudioErrorBoundary]", error, info);
  }
  render() {
    if (this.state.hasError) {
      return (
        <main style={{ minHeight: "100vh", display: "grid", placeItems: "center", padding: "24px", fontFamily: "system-ui, -apple-system, sans-serif" }}>
          <section style={{ maxWidth: "460px", width: "100%", padding: "24px", borderRadius: "16px", border: "1px solid rgba(148,163,184,0.35)", background: "var(--surface, #ffffff)", boxShadow: "0 16px 40px rgba(15,23,42,0.10)" }}>
            <h2 style={{ margin: "0 0 8px", fontSize: "1.15rem" }}>Recovering Studio view…</h2>
            <p style={{ margin: "0 0 16px", fontSize: "0.88rem", color: "#64748b", lineHeight: 1.5 }}>
              {this.state.message}
            </p>
            <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
              <button
                type="button"
                className="primary"
                onClick={() => {
                  this.setState({ hasError: false, message: "" });
                }}
              >
                Continue
              </button>
              <button
                type="button"
                className="secondary"
                onClick={() => window.location.reload()}
              >
                Reload tab
              </button>
            </div>
          </section>
        </main>
      );
    }
    return this.props.children;
  }
}

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;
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

const validPages = new Set([
  ...baseNav,
  "Schedule",
  "Traces & APM",
  "Users & roles",
  "Security audit",
]);

const ALL_STUDIO_FEATURES = [
  "Overview",
  "Generate",
  "Schedule",
  "Manual upload",
  "History",
  "Analytics",
  "Voice profiles",
  "Customization",
  "Secrets",
  "Traces & APM",
  "Users & roles",
  "Security audit",
];

const DEFAULT_ROLE_PERMISSIONS = {
  operator: ["Overview", "Generate", "Manual upload", "History", "Analytics", "Voice profiles"],
  viewer: ["Overview", "History", "Analytics"],
};

const readRolePermissionsMap = (settingsObj = null) => {
  try {
    if (settingsObj?.role_permissions && typeof settingsObj.role_permissions === "object") {
      localStorage.setItem("studio_role_permissions", JSON.stringify(settingsObj.role_permissions));
      return { ...DEFAULT_ROLE_PERMISSIONS, ...settingsObj.role_permissions };
    }
    const cached = JSON.parse(localStorage.getItem("studio_role_permissions") || "{}");
    return { ...DEFAULT_ROLE_PERMISSIONS, ...(cached && typeof cached === "object" ? cached : {}) };
  } catch {
    return { ...DEFAULT_ROLE_PERMISSIONS };
  }
};

const getAllowedPagesForRole = (roleOrUser, settingsObj = null) => {
  const userObj = roleOrUser && typeof roleOrUser === "object" ? roleOrUser : null;
  const r = String((userObj ? userObj.role : roleOrUser) || "viewer").toLowerCase();
  if (r === "superadmin") return [...ALL_STUDIO_FEATURES];
  const perUser = userObj?.custom_features || userObj?.effective_features;
  if (Array.isArray(perUser) && perUser.length > 0) {
    const cleanUserList = perUser.filter((p) => validPages.has(p));
    if (cleanUserList.length > 0) return cleanUserList;
  }
  const map = readRolePermissionsMap(settingsObj);
  const list = Array.isArray(map[r]) ? map[r].filter((p) => validPages.has(p)) : DEFAULT_ROLE_PERMISSIONS[r] || ["Overview"];
  return list.length > 0 ? list : ["Overview"];
};

const PAGE_TO_SLUG = {
  Overview: "overview",
  Generate: "generate",
  Schedule: "schedule",
  "Manual upload": "manual-upload",
  History: "history",
  Analytics: "analytics",
  "Voice profiles": "voices",
  Customization: "customization",
  Secrets: "secrets",
  "Traces & APM": "traces",
  "Users & roles": "users",
  "Security audit": "security-audit",
};

const SLUG_TO_PAGE = Object.fromEntries(Object.entries(PAGE_TO_SLUG).map(([k, v]) => [v, k]));

const buildPageHref = (pageName, subTab = "") => {
  const slug = PAGE_TO_SLUG[pageName] || "overview";
  return subTab ? `#/${slug}/${encodeURIComponent(subTab)}` : `#/${slug}`;
};

const parseRouteFromHash = () => {
  const raw = String(window.location.hash || "").replace(/^#\/?/, "").trim();
  if (!raw) return null;
  const [slugPart, subPart = ""] = raw.split("/");
  const matchedPage = SLUG_TO_PAGE[slugPart.toLowerCase()];
  if (!matchedPage || !validPages.has(matchedPage)) return null;
  return { page: matchedPage, subTab: decodeURIComponent(subPart || "") };
};

const FALLBACK_TIMEZONES = [
  "UTC",
  "Pacific/Honolulu",
  "America/Anchorage",
  "America/Los_Angeles",
  "America/Denver",
  "America/Chicago",
  "America/New_York",
  "America/Toronto",
  "America/Sao_Paulo",
  "Atlantic/Azores",
  "Europe/London",
  "Europe/Paris",
  "Europe/Berlin",
  "Africa/Cairo",
  "Africa/Johannesburg",
  "Europe/Moscow",
  "Asia/Riyadh",
  "Asia/Dubai",
  "Asia/Karachi",
  "Asia/Kolkata",
  "Asia/Kathmandu",
  "Asia/Dhaka",
  "Asia/Bangkok",
  "Asia/Singapore",
  "Asia/Hong_Kong",
  "Asia/Shanghai",
  "Asia/Tokyo",
  "Asia/Seoul",
  "Australia/Sydney",
  "Pacific/Auckland",
];

const buildAllTimezoneOptions = () => {
  const now = new Date();
  let rawZones = FALLBACK_TIMEZONES;
  try {
    if (typeof Intl !== "undefined" && typeof Intl.supportedValuesOf === "function") {
      const supported = Intl.supportedValuesOf("timeZone");
      if (Array.isArray(supported) && supported.length > 20) {
        rawZones = supported.includes("UTC") ? supported : ["UTC", ...supported];
      }
    }
  } catch {}

  const parseOffsetMins = (gmtStr) => {
    const m = String(gmtStr || "").match(/GMT([+-])(\d{1,2})(?::?(\d{2}))?/);
    if (!m) return 0;
    const sign = m[1] === "-" ? -1 : 1;
    return sign * (parseInt(m[2], 10) * 60 + parseInt(m[3] || "0", 10));
  };

  return rawZones
    .map((tz) => {
      let gmt = "GMT+00:00";
      let shortName = "";
      try {
        const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "longOffset" }).formatToParts(now);
        const off = parts.find((p) => p.type === "timeZoneName")?.value || "GMT+00:00";
        gmt = off === "GMT" ? "GMT+00:00" : off;
      } catch {}
      try {
        const sp = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "short" }).formatToParts(now);
        const sn = sp.find((p) => p.type === "timeZoneName")?.value || "";
        if (sn && !sn.startsWith("GMT") && !sn.startsWith("UTC")) shortName = sn;
      } catch {}
      const prettyZone = tz.replaceAll("_", " ");
      const label = tz === "UTC"
        ? "GMT+00:00 · UTC (Coordinated Universal Time)"
        : shortName
        ? `${gmt} · ${prettyZone} (${shortName})`
        : `${gmt} · ${prettyZone}`;
      return { value: tz, label, offsetMins: parseOffsetMins(gmt) };
    })
    .sort((a, b) => a.offsetMins - b.offsetMins || a.value.localeCompare(b.value));
};

const TIMEZONE_OPTIONS = buildAllTimezoneOptions();

function LiveClockBadge({ timezone }) {
  const tz = timezone || "Asia/Kolkata";
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);

  let timeStr = "";
  let shortTz = tz;
  try {
    timeStr = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: true,
    }).format(now);
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "short" }).formatToParts(now);
    const sn = parts.find((p) => p.type === "timeZoneName")?.value;
    const city = tz.includes("/") ? tz.split("/").pop().replaceAll("_", " ") : tz;
    shortTz = sn ? `${city} (${sn})` : city;
  } catch {
    timeStr = now.toLocaleTimeString();
  }

  return (
    <span
      className="tz-label"
      title={`Current live time in ${tz}`}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: "6px",
        fontVariantNumeric: "tabular-nums",
        fontWeight: 600,
      }}
    >
      <span>🕒 {timeStr}</span>
      <span style={{ opacity: 0.72, fontWeight: 500 }}>· {shortTz}</span>
    </span>
  );
}

const dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DURATION_OPTIONS = [
  { value: "auto", label: "Auto / Random (20s+ based on content)" },
  { value: 20, label: "20 seconds (Quick short)" },
  { value: 30, label: "30 seconds (Crisp brief)" },
  { value: 45, label: "45 seconds (Standard Short)" },
  { value: 60, label: "60 seconds (1 min)" },
  { value: 90, label: "90 seconds (1.5 min)" },
  { value: 120, label: "120 seconds (2 min)" },
  { value: 180, label: "180 seconds (3 min)" },
  { value: 240, label: "240 seconds (4 min)" },
  { value: 300, label: "300 seconds (5 min)" },
  { value: 420, label: "420 seconds (7 min)" },
  { value: 600, label: "600 seconds (10 min)" },
];
const PRESET_DURATIONS = [20, 30, 45, 60, 90, 120, 180, 240, 300, 420, 600];
const parseDurationChoice = (v) => {
  if (String(v) === "auto" || String(v) === "0") return "auto";
  const num = Number(v);
  if (!Number.isFinite(num) || num <= 0) return 45;
  return Math.max(20, Math.round(num));
};
const formatDurationTag = (v) => {
  if (String(v) === "auto" || String(v) === "0") return "Auto (20s+)";
  const n = Math.max(20, Number(v || 45));
  return n >= 60 ? `${n % 60 === 0 ? `${n / 60}m` : `${(n / 60).toFixed(1)}m`} (${n}s)` : `${n}s`;
};

const parseBriefDurationOverride = (rawText, currentDuration) => {
  const txt = String(rawText || "");
  const minMatch = txt.match(/\b(\d+(?:\.\d+)?)\s*(?:m|min|mins|minute|minutes)\b/i);
  if (minMatch) return Math.max(20, Math.round(parseFloat(minMatch[1]) * 60));
  const secMatch = txt.match(/\b(\d{2,4})\s*(?:s|sec|secs|second|seconds)\b/i);
  if (secMatch) return Math.max(20, Math.round(parseFloat(secMatch[1])));
  return currentDuration === "auto" || String(currentDuration) === "0"
    ? "auto"
    : Math.max(20, Number(currentDuration || 45));
};

// Pure creative/fiction stories bypass live web search; EVERYTHING ELSE (news, entertainment, Bigg Boss, promos, spoilers, sports, tech, finance) uses live web/Tavily search!
const isPureCreativeFictionIntent = (rawText) => {
  const t = String(rawText || "").trim();
  if (!t) return false;
  return /\b(kids?\s+rhyme|nursery\s+rhyme|rhyme|poem|poetry|fairy\s*tale|moral\s+story|bedtime\s+story|fable|folktale|parable|fictional\s+story|sci[-\s]?fi\s+story|fantasy\s+story|lullaby)\b/i.test(t);
};

// True when user asks for generic daily/today's rolling news (e.g. in Schedule so tomorrow fetches tomorrow's headlines)
const isGenericDailyNewsDigest = (rawText) => {
  const t = String(rawText || "").trim();
  if (!t) return false;
  return /\b(today'?s\s+news|daily\s+news|most\s+important\s+news|top\s+news\s+today|breaking\s+news\s+today|latest\s+headlines|आज\s+का\s+.*समाचार|आज\s+की\s+.*खबर)\b/i.test(t);
};

// True whenever the prompt is about real-world facts, entertainment, TV/reality shows, movies, sports, politics, tech, or news
const isLiveSearchTopicIntent = (rawText) => {
  const t = String(rawText || "").trim();
  if (!t) return false;
  if (isPureCreativeFictionIntent(t)) return false;
  return true;
};

// Extract parsed duration from AI's response when Duration === "auto" (e.g. last timestamp `72-85s` or `90-second`)
const inferAutoDurationFromScript = (guidanceText) => {
  const txt = String(guidanceText || "");
  let maxEndSec = 0;
  const rangeMatches = txt.matchAll(/\b(\d{1,3})\s*[-–—to]+\s*(\d{2,4})\s*s(?:ec|ecs|econds)?\b/gi);
  for (const m of rangeMatches) {
    const endVal = Number(m[2]);
    if (Number.isFinite(endVal) && endVal >= 20 && endVal <= 3600 && endVal > maxEndSec) {
      maxEndSec = endVal;
    }
  }
  if (maxEndSec >= 20) return maxEndSec;
  const wordCount = txt.split(/\s+/).filter(Boolean).length;
  if (wordCount >= 60) {
    return Math.max(25, Math.min(600, Math.round((wordCount / 135) * 60)));
  }
  return 0;
};

const buildDurationPacingDirective = (durationVal, audioLang = "English", isFilm = false, rawContext = "") => {
  const isAuto = String(durationVal) === "auto" || String(durationVal) === "0";
  const wpm = String(audioLang).toLowerCase() === "hindi" ? 130 : 145;
  const todayAnchor = "Current date context: December 2026. STRICT FACTUALITY RULE: Use ONLY verified real-world names, real dates, and live facts—NEVER invent fake October premiere dates, unnamed 'controversial influencers', generic 'Power vs Secrets' themes, or 'school assembly / Your Daily Brief' filler.";

  if (isAuto) {
    if (isFilm) {
      return `[AUTO DURATION & PACING MANDATE: Duration is set to AUTO (unbounded 20s+ — do NOT default to 60s!). Dynamically choose the ideal natural film length based on topic depth (e.g., 28s, 42s, 75s, 95s, 135s, or 180s+ at ~${wpm} spoken words/min in ${audioLang}, ~7–8s per shot). State your exact shot timestamps up to your chosen total duration, expand even a 1-word seed into a complete concrete 9:16 film script with real named subjects, camera motion, lighting, and full spoken narration. ${todayAnchor}]`;
    }
    return `[AUTO DURATION & DEPTH MANDATE: Duration is set to AUTO (unbounded 20s+ — do NOT cap or default to 60s!). Dynamically pick the exact natural duration that fits all key facts of "${String(rawContext || "this topic").slice(0, 80)}" (whether 32s for a quick update, 75s–110s for a full promo/spoiler/news breakdown, or 150s+ for a deep explainer, at ~${wpm} words/min in ${audioLang}, ~7–8s per beat). Label every beat with exact timestamps (0-4s, 4-12s, ... up to your chosen end second), write 2–3 complete fact-packed spoken sentences + concrete visual scene cue per beat. ${todayAnchor}]`;
  }

  const sec = Math.max(20, Number(durationVal || 45));
  const targetWords = Math.max(45, Math.round((sec / 60) * wpm));
  const beatCount = Math.max(4, Math.min(48, Math.round(sec / 8.0)));
  const secPerBeat = Math.round(sec / beatCount);
  if (isFilm) {
    return `[STRICT DURATION MANDATE: Total duration = ~${sec} seconds (+/- 5-10s is fine; DO NOT stop early at 60s or 90s!). Write ${beatCount} continuous shots (~${secPerBeat}s per shot, ~${targetWords} spoken words total in ${audioLang}) with timestamps reaching ${Math.max(20, sec - 10)}-${sec}s. Expand into a complete, richly detailed ${sec}-second 9:16 film script. ${todayAnchor}]`;
  }
  return `[STRICT DURATION & DEPTH MANDATE: Target video length = ~${sec} seconds (+/- 5-10s is fine; DO NOT stop early at 60s or 90s!). Write ${beatCount} distinct scene beats (~${secPerBeat}s per beat, ~${targetWords} spoken words total in ${audioLang}) with timestamps running all the way from 0s to ${Math.max(20, sec - 10)}-${sec}s. Add deeper storytelling, examples, and visual cues per beat to naturally fill ${sec}s. ${todayAnchor}]`;
};

function DurationPicker({ label = "Duration", value, onChange, disabled = false }) {
  const isAuto = String(value) === "auto" || String(value) === "0";
  const numericVal = isAuto ? 45 : Math.max(20, Number(value || 45));
  const [unit, setUnit] = useState(() => (!isAuto && numericVal >= 120 && numericVal % 60 === 0 ? "min" : "sec"));
  const [customDraft, setCustomDraft] = useState(() =>
    isAuto ? "" : String(unit === "min" ? numericVal / 60 : numericVal)
  );
  const [showCustom, setShowCustom] = useState(() => !isAuto && !PRESET_DURATIONS.includes(numericVal));

  useEffect(() => {
    if (String(value) === "auto" || String(value) === "0") return;
    const secNow = Math.max(20, Number(value || 45));
    setCustomDraft(String(unit === "min" ? Number((secNow / 60).toFixed(2)) : secNow));
  }, [value, unit]);

  const applyCustom = (rawStr, curUnit) => {
    setCustomDraft(rawStr);
    const parsed = parseFloat(rawStr);
    if (!Number.isFinite(parsed) || parsed <= 0) return;
    const seconds = curUnit === "min" ? Math.round(parsed * 60) : Math.round(parsed);
    onChange(Math.max(20, seconds));
  };

  return (
    <label style={{ opacity: disabled ? 0.55 : 1 }}>
      <span className="duration-label-row">
        <span>{label}</span>
        <button
          type="button"
          className="duration-toggle-btn"
          disabled={disabled}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            if (!showCustom) {
              const base = isAuto ? 90 : numericVal;
              setShowCustom(true);
              setCustomDraft(String(unit === "min" ? Number((base / 60).toFixed(2)) : base));
              onChange(Math.max(20, base));
            } else {
              setShowCustom(false);
            }
          }}
        >
          {showCustom ? "Presets" : "Custom"}
        </button>
      </span>

      {!showCustom ? (
        <select
          disabled={disabled}
          value={isAuto ? "auto" : numericVal}
          onChange={(e) => onChange(parseDurationChoice(e.target.value))}
        >
          {DURATION_OPTIONS.map((d) => (
            <option value={d.value} key={d.value}>{d.label}</option>
          ))}
        </select>
      ) : (
        <div className="duration-custom-grid">
          <input
            type="number"
            min={unit === "min" ? "0.4" : "20"}
            step={unit === "min" ? "0.25" : "1"}
            disabled={disabled}
            value={customDraft}
            onChange={(e) => applyCustom(e.target.value, unit)}
            onBlur={() => {
              const parsed = parseFloat(customDraft);
              const sec = unit === "min" ? (Number.isFinite(parsed) ? Math.round(parsed * 60) : 90) : (Number.isFinite(parsed) ? Math.round(parsed) : 90);
              const clamped = Math.max(20, sec);
              onChange(clamped);
              setCustomDraft(String(unit === "min" ? Number((clamped / 60).toFixed(2)) : clamped));
            }}
            placeholder={unit === "min" ? "e.g. 2.5" : "e.g. 90"}
          />
          <select
            disabled={disabled}
            value={unit}
            onChange={(e) => {
              const nextUnit = e.target.value;
              setUnit(nextUnit);
              const curSec = Math.max(20, Number(value === "auto" ? 90 : value || 90));
              setCustomDraft(String(nextUnit === "min" ? Number((curSec / 60).toFixed(2)) : curSec));
            }}
          >
            <option value="sec">Sec</option>
            <option value="min">Min</option>
          </select>
        </div>
      )}
    </label>
  );
}

const BASE_CINEMATIC_MODELS = [
  {
    value: "free-flux-cinema",
    label: "Topic-Locked Subject Photos + 9:16 AI Cinema Dolly-Zoom (100% Matched to Topic & Audio · Free)",
  },
  {
    value: "free-stock-video",
    label: "Verified HD Stock Motion Clips · Pexels / Pixabay 720p+ Vision-Checked (Optional PIXABAY_API_KEY)",
  },
  {
    value: "free-ltx-zerogpu",
    label: "Free True AI Video · Lightricks LTX-Video on HF ZeroGPU (Uses Free HF_TOKEN)",
  },
  {
    value: "fal-ltx-fast",
    label: "LTX-Video True AI Motion · fal-ai/ltx-video (Requires FAL_KEY · Ultra-cheap ~$0.02/clip)",
  },
  {
    value: "fal-wan-video",
    label: "Alibaba Wan 2.6 True AI Cinema · fal-ai/wan (Requires FAL_KEY · Real dancing/acting motion)",
  },
  {
    value: "fal-kling-pro",
    label: "Kling v2.1 Master Cinema · fal-ai/kling-video (Requires FAL_KEY · Best Hollywood motion)",
  },
  {
    value: "gemini-veo",
    label: "Google Veo 3 · veo-3.0-generate-001 (Requires Paid GEMINI_API_KEY)",
  },
];

const BASE_PROVIDER_CONFIG = {
  groq: {
    label: "Groq",
    secretKey: "GROQ_API_KEY",
    defaultModel: "openai/gpt-oss-120b",
    models: [
      { value: "openai/gpt-oss-120b", label: "openai/gpt-oss-120b (Free · Recommended)" },
      { value: "openai/gpt-oss-20b", label: "openai/gpt-oss-20b (Free · Ultra-fast)" },
      { value: "llama-3.1-8b-instant", label: "llama-3.1-8b-instant (Free · Lightweight)" },
    ],
  },
  gemini: {
    label: "Gemini",
    secretKey: "GEMINI_API_KEY",
    defaultModel: "gemini-3.5-flash-lite",
    models: [
      { value: "gemini-3.5-flash-lite", label: "gemini-3.5-flash-lite (Active · Recommended)" },
      { value: "gemini-3.8-flash", label: "gemini-3.8-flash (Active · Pro Replacement)" },
      { value: "gemini-2.5-flash-lite", label: "gemini-2.5-flash-lite (Legacy Lite · If Enabled)" },
    ],
  },
  openrouter: {
    label: "OpenRouter",
    secretKey: "OPENROUTER_API_KEY",
    defaultModel: "meta-llama/llama-3.3-70b-instruct:free",
    models: [
      { value: "meta-llama/llama-3.3-70b-instruct:free", label: "meta-llama/llama-3.3-70b-instruct:free (Recommended)" },
      { value: "google/gemma-3-27b-it:free", label: "google/gemma-3-27b-it:free (Fast & stable)" },
      { value: "qwen/qwen3-235b-a22b:free", label: "qwen/qwen3-235b-a22b:free (High quality)" },
      { value: "deepseek/deepseek-chat-v3-0324:free", label: "deepseek/deepseek-chat-v3-0324:free" },
      { value: "openrouter/free", label: "openrouter/free (Auto router — can rate-limit)" },
    ],
  },
  openai: {
    label: "OpenAI",
    secretKey: "OPENAI_API_KEY",
    defaultModel: "gpt-4o-mini",
    models: [
      { value: "gpt-4o-mini", label: "gpt-4o-mini" },
      { value: "gpt-4.1-mini", label: "gpt-4.1-mini" },
    ],
  },
  anthropic: {
    label: "Anthropic",
    secretKey: "ANTHROPIC_API_KEY",
    defaultModel: "claude-sonnet-4-5",
    models: [
      { value: "claude-sonnet-4-5", label: "claude-sonnet-4-5" },
      { value: "claude-haiku-4-5", label: "claude-haiku-4-5" },
    ],
  },
};

function buildProviderConfig(src = {}) {
  const merged = { ...BASE_PROVIDER_CONFIG };
  const customList = Array.isArray(src?.custom_ai_providers) ? src.custom_ai_providers : [];
  for (const item of customList) {
    if (!item?.id) continue;
    const key = String(item.id).startsWith("custom:") ? String(item.id) : `custom:${String(item.id)}`;
    const defaultModel = String(item.default_model || "default").trim();
    merged[key] = {
      label: key,
      secretKey: String(item.secret_key || "CUSTOM_AI_KEY").trim().toUpperCase(),
      defaultModel,
      models: [{ value: defaultModel, label: `${defaultModel} (${item.display_name || key})` }],
      customMeta: item,
    };
  }
  return merged;
}

function buildCinematicModels(src = {}) {
  const list = [...BASE_CINEMATIC_MODELS];
  const customVideos = Array.isArray(src?.custom_video_generators) ? src.custom_video_generators : [];
  for (const vid of customVideos) {
    if (!vid?.id) continue;
    const val = String(vid.id);
    if (!list.some((x) => x.value === val)) {
      list.push({
        value: val,
        label: `${vid.display_name || val} · Custom Video API (${vid.secret_key || "API Key"})`,
      });
    }
  }
  return list;
}

const MOBILE_AND_ENHANCEMENT_CSS = `
@keyframes amRefreshSpin { 0% { transform: rotate(0deg); } 100% { transform: rotate(360deg); } }

.appearance-submenu {
  margin: 4px 10px 8px 22px;
  padding: 6px;
  border-radius: 10px;
  border-left: 3px solid var(--accent, #2563eb);
  background: rgba(148, 163, 184, 0.16);
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.appearance-submenu button {
  display: flex;
  align-items: center;
  justify-content: space-between;
  text-align: left;
  padding: 7px 10px;
  border-radius: 8px;
  border: 1px solid transparent;
  background: transparent;
  color: inherit;
  cursor: pointer;
  font-size: 0.85rem;
}
.appearance-submenu button:hover { background: rgba(37, 99, 235, 0.14); }
.appearance-submenu button.active { background: var(--accent, #2563eb); color: #fff; font-weight: 600; }
.session-timer-pill {
  font-size: 0.78rem;
  font-weight: 600;
  padding: 5px 10px;
  border-radius: 999px;
  border: 1px solid rgba(148, 163, 184, 0.35);
  background: rgba(37, 99, 235, 0.08);
  white-space: nowrap;
}
.session-timer-pill.warn {
  border-color: rgba(220, 38, 38, 0.5);
  background: rgba(220, 38, 38, 0.14);
  color: #ef4444;
}
.idea-field-block { display: flex; flex-direction: column; gap: 8px; margin-top: 14px; }
.idea-header-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.ai-idea-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 7px 14px;
  font-size: 0.82rem;
  font-weight: 600;
  border-radius: 999px;
  border: 1px solid rgba(37, 99, 235, 0.35);
  background: linear-gradient(180deg, rgba(37,99,235,0.10), rgba(37,99,235,0.18));
  color: var(--accent, #2563eb);
  cursor: pointer;
  white-space: nowrap;
}
.ai-idea-btn:hover:not(:disabled) { background: rgba(37, 99, 235, 0.24); }
.ai-idea-box {
  margin-top: 10px;
  padding: 12px 14px;
  border-radius: 12px;
  border: 1px solid rgba(37, 99, 235, 0.25);
  background: rgba(37, 99, 235, 0.05);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.headline-pills { display: flex; flex-direction: column; gap: 6px; margin-top: 4px; }
.headline-pill {
  font-size: 0.82rem;
  padding: 7px 11px;
  border-radius: 8px;
  border: 1px solid rgba(148, 163, 184, 0.35);
  background: var(--surface, #fff);
  color: inherit;
  cursor: pointer;
  text-align: left;
}
.headline-pill:hover:not(:disabled) {
  border-color: var(--blue, #2563eb);
  background: rgba(37, 99, 235, 0.06);
}
.upload-dropzone {
  border: 2px dashed var(--input-border, #ced9e8);
  border-radius: 14px;
  padding: 24px 18px;
  text-align: center;
  background: var(--surface-subtle, #f8fafd);
  cursor: pointer;
  transition: border-color 0.18s ease, background 0.18s ease;
}
.upload-dropzone.dragging,
.upload-dropzone:hover {
  border-color: var(--blue, #2563eb);
  background: rgba(37, 99, 235, 0.05);
}
.info-icon-btn {
  display: inline-grid;
  place-items: center;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  border: 1px solid var(--line, #dbe3f0);
  background: var(--surface-subtle, #f8fafd);
  color: var(--muted, #64748b);
  font-size: 0.78rem;
  font-weight: 700;
  padding: 0;
}
.info-icon-btn:hover {
  border-color: var(--blue, #2563eb);
  color: var(--blue, #2563eb);
}

.secret-setup-card {
  padding: 18px;
  border-radius: 14px;
  border: 1px solid var(--line, #dbe3f0);
  background: var(--surface, #ffffff);
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}
.secret-subbox {
  padding: 13px 14px;
  border-radius: 11px;
  border: 1px solid rgba(37, 99, 235, 0.22);
  background: rgba(37, 99, 235, 0.04);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.secret-field {
  display: flex !important;
  flex-direction: column !important;
  align-items: stretch !important;
  gap: 6px !important;
  margin: 0 !important;
  font-size: 0.84rem;
  font-weight: 600;
  color: inherit;
  min-width: 0;
}
.secret-field-hint {
  font-size: 0.77rem;
  font-weight: 400;
  color: var(--muted, #64748b);
  line-height: 1.4;
}
.secret-input-row {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-width: 0;
}
.secret-input-row > input,
.secret-field > input,
.secret-field > select {
  flex: 1 1 0% !important;
  min-width: 0 !important;
  width: 100% !important;
  height: 40px !important;
  padding: 8px 12px !important;
  border-radius: 10px !important;
  border: 1px solid var(--input-border, #cbd5e1) !important;
  background: var(--surface, #ffffff) !important;
  color: inherit !important;
  font-size: 0.87rem !important;
  font-weight: 400 !important;
  box-sizing: border-box !important;
  outline: none;
  transition: border-color 0.16s ease, box-shadow 0.16s ease;
}
.secret-input-row > input[readonly],
.secret-field > input[readonly] {
  background: var(--surface-subtle, #f8fafc) !important;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace !important;
  font-size: 0.81rem !important;
}
.secret-input-row > input:focus,
.secret-field > input:focus,
.secret-field > select:focus {
  border-color: var(--blue, #2563eb) !important;
  box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.12) !important;
}
.secret-input-row > button {
  flex-shrink: 0 !important;
  height: 40px !important;
  white-space: nowrap !important;
}
.secret-status-strip {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}
.secret-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 10px;
  border-radius: 999px;
  font-size: 0.76rem;
  font-weight: 700;
  line-height: 1.3;
}
.secret-pill.ok { background: rgba(15, 159, 110, 0.14); color: #0f766e; }
.secret-pill.warn { background: rgba(245, 158, 11, 0.15); color: #b45309; }
.secret-pill.err { background: rgba(220, 38, 38, 0.13); color: #b91c1c; }
.secret-pill.neutral { background: rgba(148, 163, 184, 0.16); color: #475569; }

.conflict-box {
  margin-top: 14px;
  padding: 14px;
  border-radius: 12px;
  border: 1px solid rgba(217, 119, 6, 0.45);
  background: rgba(245, 158, 11, 0.08);
}

@keyframes studioShimmer {
  0% { background-position: 200% 0; }
  100% { background-position: -200% 0; }
}
.page-refresh-ribbon {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 14px;
  margin-bottom: 12px;
  border-radius: 10px;
  border: 1px solid var(--line, #e2e8f0);
  background: var(--surface-subtle, #f8fafc);
  font-size: 0.81rem;
  font-weight: 500;
  color: var(--muted, #64748b);
}
.shimmer-line {
  height: 16px;
  border-radius: 8px;
  background: linear-gradient(90deg, rgba(148,163,184,0.12) 25%, rgba(148,163,184,0.24) 50%, rgba(148,163,184,0.12) 75%);
  background-size: 200% 100%;
  animation: studioShimmer 1.35s ease-in-out infinite;
}
.shimmer-block {
  height: 86px;
  border-radius: 12px;
  background: linear-gradient(90deg, rgba(148,163,184,0.10) 25%, rgba(148,163,184,0.22) 50%, rgba(148,163,184,0.10) 75%);
  background-size: 200% 100%;
  animation: studioShimmer 1.35s ease-in-out infinite;
}

/* YouTube-style top loading progress bar + Overview shadow skeleton shimmer */
@keyframes ytProgressIndeterminate {
  0% { transform: translateX(-100%) scaleX(0.35); }
  50% { transform: translateX(15%) scaleX(0.65); }
  100% { transform: translateX(120%) scaleX(0.4); }
}
.yt-top-progress-track {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  height: 3px;
  z-index: 9999;
  background: transparent;
  overflow: hidden;
  pointer-events: none;
}
.yt-top-progress-bar {
  width: 100%;
  height: 100%;
  background: linear-gradient(90deg, #2563eb, #38bdf8, #2563eb);
  transform-origin: left center;
  animation: ytProgressIndeterminate 1.15s cubic-bezier(0.4, 0, 0.2, 1) infinite;
}

/* Unified Overview-style shadow skeleton structure for ALL pages */
.loading-skeleton {
  display: flex;
  flex-direction: column;
  gap: 16px;
  width: 100%;
}
.loading-skeleton .skeleton-card,
.loading-skeleton .skeleton-box {
  position: relative;
  overflow: hidden;
  border-radius: 16px;
  border: 1px solid var(--line, #e2e8f0);
  background: linear-gradient(
    90deg,
    var(--surface, #ffffff) 0%,
    var(--surface-subtle, #f1f5f9) 48%,
    var(--surface, #ffffff) 100%
  ) !important;
  background-size: 220% 100% !important;
  animation: studioShimmer 1.45s ease-in-out infinite !important;
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.03);
}
[data-theme="dark"] .loading-skeleton .skeleton-card,
[data-theme="dark"] .loading-skeleton .skeleton-box {
  background: linear-gradient(
    90deg,
    rgba(30, 41, 59, 0.72) 0%,
    rgba(51, 65, 85, 0.88) 50%,
    rgba(30, 41, 59, 0.72) 100%
  ) !important;
  background-size: 220% 100% !important;
}
.loading-skeleton .skeleton-card {
  min-height: 210px;
}
.loading-skeleton .skeleton-card.tall {
  min-height: 290px;
}
.loading-skeleton .skeleton-card.compact {
  min-height: 78px;
}
.loading-skeleton .skeleton-metrics {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 14px;
}
.loading-skeleton .skeleton-two-col {
  display: grid;
  grid-template-columns: 1.55fr 1fr;
  gap: 16px;
}
.loading-skeleton .skeleton-three-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 14px;
}
.loading-skeleton .skeleton-box {
  min-height: 112px;
}

/* Sidebar dark navigation anchor links — exact native button look, zero underlines or purple/blue link colors! */
.sidebar nav {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.sidebar nav a.nav-link-item,
.sidebar nav a.nav-link-item:link,
.sidebar nav a.nav-link-item:visited {
  display: flex !important;
  align-items: center !important;
  width: 100% !important;
  text-align: left !important;
  text-decoration: none !important;
  padding: 10px 14px !important;
  border-radius: 10px !important;
  font-family: inherit !important;
  font-size: 0.92rem !important;
  font-weight: 500 !important;
  line-height: 1.35 !important;
  color: rgba(226, 232, 240, 0.82) !important;
  background: transparent !important;
  border: 1px solid transparent !important;
  cursor: pointer !important;
  transition: background 0.15s ease, color 0.15s ease, border-color 0.15s ease !important;
  box-sizing: border-box !important;
  outline: none !important;
}
.sidebar nav a.nav-link-item:hover {
  background: rgba(255, 255, 255, 0.08) !important;
  color: #ffffff !important;
  text-decoration: none !important;
}
.sidebar nav a.nav-link-item.active {
  background: rgba(37, 99, 235, 0.24) !important;
  color: #ffffff !important;
  font-weight: 600 !important;
  border-color: rgba(96, 165, 250, 0.34) !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.08) !important;
  text-decoration: none !important;
}

/* Minimal ChatGPT-style neutral monochrome Users & Roles + Security Audit UI (no loud blue filter pills!) */
.gpt-minimal-panel {
  border: 1px solid var(--line, #e5e7eb) !important;
  box-shadow: none !important;
}
.gpt-minimal-panel .primary {
  background: #111827 !important;
  border-color: #111827 !important;
  color: #ffffff !important;
  box-shadow: none !important;
}
.gpt-minimal-panel .primary:hover:not(:disabled) {
  background: #1f2937 !important;
}
[data-theme="dark"] .gpt-minimal-panel .primary {
  background: #f3f4f6 !important;
  border-color: #f3f4f6 !important;
  color: #111827 !important;
}
.gpt-minimal-panel .lm-pill-select {
  background: var(--surface-subtle, #f8fafc) !important;
  color: var(--ink, #111827) !important;
  border: 1px solid var(--line, #e2e8f0) !important;
  border-radius: 8px !important;
  padding: 4px 10px !important;
  box-shadow: none !important;
}
[data-theme="dark"] .gpt-minimal-panel .lm-pill-select {
  background: rgba(255, 255, 255, 0.05) !important;
  color: #e5e7eb !important;
  border-color: rgba(255, 255, 255, 0.14) !important;
}
.gpt-minimal-panel .lm-pill-select span {
  color: var(--muted, #64748b) !important;
  font-weight: 500 !important;
}
.gpt-minimal-panel .lm-pill-select select {
  background: transparent !important;
  color: inherit !important;
  font-weight: 600 !important;
  border: none !important;
}
.gpt-minimal-panel .lm-search-box {
  background: var(--surface, #ffffff) !important;
  border: 1px solid var(--line, #e2e8f0) !important;
  border-radius: 8px !important;
}
[data-theme="dark"] .gpt-minimal-panel .lm-search-box {
  background: rgba(255, 255, 255, 0.04) !important;
  border-color: rgba(255, 255, 255, 0.14) !important;
}
.gpt-role-chip {
  display: inline-flex;
  align-items: center;
  padding: 3px 9px;
  border-radius: 6px;
  font-size: 0.76rem;
  font-weight: 500;
  letter-spacing: 0.01em;
  text-transform: capitalize;
  border: 1px solid var(--line, #e5e7eb);
  background: var(--surface-subtle, #f9fafb);
  color: inherit;
}
.gpt-status-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 9px;
  border-radius: 999px;
  font-size: 0.76rem;
  font-weight: 500;
  border: 1px solid var(--line, #e5e7eb);
  background: transparent;
  color: inherit;
}
.gpt-status-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #9ca3af;
}
.gpt-status-dot.active { background: #10a37f; }
.gpt-status-dot.suspended { background: #9ca3af; }
.gpt-status-dot.deleted { background: #ef4444; }

.editorial-rule-preview {
  margin-bottom: 10px;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid var(--line, #dbe3f0);
  background: var(--surface-subtle, rgba(148, 163, 184, 0.07));
  font-size: 0.81rem;
  line-height: 1.45;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

@media (max-width: 820px) {
  html { font-size: 14px; }
  .login-shell { grid-template-columns: 1fr !important; padding: 16px !important; gap: 16px !important; }
  .workspace { padding: 12px !important; width: 100% !important; max-width: 100vw !important; overflow-x: hidden !important; }
  .sidebar {
    position: fixed !important;
    top: 0 !important;
    bottom: 0 !important;
    left: 0 !important;
    width: min(272px, 82vw) !important;
    z-index: 1200 !important;
    transform: translateX(-104%);
    transition: transform 0.22s cubic-bezier(0.4, 0, 0.2, 1) !important;
    overflow-y: auto !important;
  }
  .sidebar.open {
    transform: translateX(0) !important;
    box-shadow: 0 20px 50px rgba(0, 0, 0, 0.45) !important;
  }
  .page-header { flex-direction: column !important; align-items: stretch !important; gap: 10px !important; padding-bottom: 12px !important; }
  .header-actions { display: flex !important; flex-wrap: wrap !important; justify-content: space-between !important; gap: 8px !important; width: 100% !important; }
  .tz-label { display: none !important; }
  .overview-grid, .generate-layout, .analytics-grid, .two-col, .metrics-grid, .secret-grid, .voice-grid,
  .loading-skeleton .skeleton-metrics, .loading-skeleton .skeleton-two-col, .loading-skeleton .skeleton-three-grid {
    grid-template-columns: 1fr !important;
    gap: 12px !important;
  }
  .lm-toolbar, .lm-filter-group {
    flex-direction: column !important;
    align-items: stretch !important;
    gap: 8px !important;
    width: 100% !important;
  }
  .lm-search-box, .lm-pill-select {
    width: 100% !important;
    box-sizing: border-box !important;
  }
  .lm-pill-select {
    justify-content: space-between !important;
  }
  .modal-card {
    width: calc(100vw - 24px) !important;
    max-width: calc(100vw - 24px) !important;
    max-height: 90vh !important;
    overflow-y: auto !important;
    padding: 16px !important;
  }
  .lm-tabs {
    display: flex !important;
    overflow-x: auto !important;
    -webkit-overflow-scrolling: touch;
    white-space: nowrap !important;
    max-width: 100% !important;
    padding-bottom: 4px !important;
  }
  .button-row, .live-check-bar {
    flex-wrap: wrap !important;
    width: 100% !important;
  }
  .span-two { grid-column: span 1 !important; }
  .panel { padding: 14px !important; border-radius: 12px !important; max-width: 100% !important; overflow-x: hidden !important; }
  .table-scroll { width: 100% !important; overflow-x: auto !important; -webkit-overflow-scrolling: touch; }
}
`;

const ACTIVE_RUNS_STORAGE_KEY = "studio_concurrent_runs_v1";

const getTrackedRunsKey = () => {
  try {
    const u = JSON.parse(localStorage.getItem("admin_user") || "null");
    return u?.username ? `${ACTIVE_RUNS_STORAGE_KEY}_${u.username.toLowerCase()}` : ACTIVE_RUNS_STORAGE_KEY;
  } catch {
    return ACTIVE_RUNS_STORAGE_KEY;
  }
};

const readTrackedRuns = () => {
  try {
    const raw = JSON.parse(sessionStorage.getItem(getTrackedRunsKey()) || "[]");
    const cutoff = Date.now() - 15 * 60_000;
    return Array.isArray(raw) ? raw.filter((r) => r && Number(r.ts || 0) > cutoff) : [];
  } catch {
    return [];
  }
};


function LmRailIcon({ name }) {
  const key = String(name || "").trim().toLowerCase();
  const props = {
    width: 19,
    height: 19,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.85,
    strokeLinecap: "round",
    strokeLinejoin: "round",
    style: { flexShrink: 0, display: "block" },
  };

  if (key === "overview" || key.includes("dashboard") || key.includes("home")) {
    return (
      <svg {...props}>
        <rect x="3" y="3" width="8" height="9" rx="1.8" fill="currentColor" fillOpacity="0.22" />
        <rect x="13" y="3" width="8" height="5" rx="1.8" />
        <rect x="13" y="10" width="8" height="11" rx="1.8" fill="currentColor" fillOpacity="0.22" />
        <rect x="3" y="14" width="8" height="7" rx="1.8" />
      </svg>
    );
  }
  if (key === "generate" || key.includes("create") || key.includes("film") || key.includes("video")) {
    return (
      <svg {...props}>
        <rect x="3" y="5" width="18" height="15" rx="2.5" />
        <path d="M10 10l5 3-5 3v-6z" fill="currentColor" fillOpacity="0.26" />
        <path d="M7 5l2 3M14 5l2 3" />
      </svg>
    );
  }
  if (key === "schedule" || key.includes("calendar") || key.includes("cron")) {
    return (
      <svg {...props}>
        <rect x="3" y="4" width="18" height="17" rx="2.5" />
        <path d="M8 2v4M16 2v4M3 9h18" />
        <path d="M12 13v3l2.2 1.3" />
      </svg>
    );
  }
  if (key === "manual upload" || key.includes("upload") || key.includes("import")) {
    return (
      <svg {...props}>
        <path d="M7 18a4.5 4.5 0 0 1-.8-8.92A6 6 0 0 1 17.8 8a4 4 0 0 1 .7 7.94" />
        <path d="M12 12v8M9 15l3-3 3 3" />
      </svg>
    );
  }
  if (key === "history" || key.includes("archive") || key.includes("library")) {
    return (
      <svg {...props}>
        <line x1="4" y1="6" x2="14" y2="6" />
        <line x1="8" y1="10" x2="20" y2="10" />
        <line x1="4" y1="14" x2="16" y2="14" />
        <line x1="8" y1="18" x2="20" y2="18" />
      </svg>
    );
  }
  if (key === "analytics" || key.includes("metric") || key.includes("stat") || key.includes("insight")) {
    return (
      <svg {...props}>
        <polyline points="2 13 7 13 10 5 14 19 17 11 22 11" />
      </svg>
    );
  }
  if (key === "voice profiles" || key.includes("voice") || key.includes("audio") || key.includes("tts")) {
    return (
      <svg {...props}>
        <rect x="9" y="3" width="6" height="11" rx="3" />
        <path d="M5 11a7 7 0 0 0 14 0M12 18v3M8 21h8" />
      </svg>
    );
  }
  if (key === "customization" || key.includes("custom") || key.includes("brand") || key.includes("tune")) {
    return (
      <svg {...props}>
        <line x1="4" y1="6" x2="20" y2="6" />
        <circle cx="9" cy="6" r="2.2" fill="currentColor" />
        <line x1="4" y1="12" x2="20" y2="12" />
        <circle cx="15" cy="12" r="2.2" fill="currentColor" />
        <line x1="4" y1="18" x2="20" y2="18" />
        <circle cx="10" cy="18" r="2.2" fill="currentColor" />
      </svg>
    );
  }
  if (key === "traces & apm" || key.includes("trace") || key.includes("apm") || key.includes("otel")) {
    return (
      <svg {...props}>
        <circle cx="5" cy="6" r="2.2" fill="currentColor" fillOpacity="0.28" />
        <circle cx="19" cy="6" r="2.2" />
        <circle cx="12" cy="18" r="2.4" fill="currentColor" fillOpacity="0.28" />
        <path d="M7.2 6h9.6M6.4 7.8l4.3 8.2M17.6 7.8l-4.3 8.2" />
      </svg>
    );
  }
  if (key === "secrets" || key.includes("secret") || key.includes("vault") || key.includes("key") || key.includes("token")) {
    return (
      <svg {...props}>
        <path d="M12 2l7 3v6c0 5-3.2 8.8-7 10-3.8-1.2-7-5-7-10V5l7-3z" />
        <circle cx="12" cy="10" r="2" />
        <path d="M12 12v3" />
      </svg>
    );
  }
  if (key === "users & roles" || key.includes("user") || key.includes("role") || key.includes("team")) {
    return (
      <svg {...props}>
        <circle cx="9" cy="8" r="3.4" />
        <path d="M3 19c0-3.1 2.7-5.5 6-5.5s6 2.4 6 5.5" />
        <circle cx="17" cy="9" r="2.4" />
        <path d="M17.5 14c2.1.3 3.5 1.9 3.5 4.2" />
      </svg>
    );
  }
  if (key === "security audit" || key.includes("audit") || key.includes("security") || key.includes("log")) {
    return (
      <svg {...props}>
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
        <polyline points="14 2 14 8 20 8" />
        <path d="M9 15l2 2 4-4" />
      </svg>
    );
  }
  if (key === "more") {
    return (
      <svg {...props}>
        <circle cx="12" cy="5" r="1.6" fill="currentColor" stroke="none" />
        <circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none" />
        <circle cx="12" cy="19" r="1.6" fill="currentColor" stroke="none" />
      </svg>
    );
  }
  // Smart automatic icon for any future menu item added to navItems
  return (
    <svg {...props}>
      <polygon points="12 2 19 6 19 14 12 18 5 14 5 6 12 2" />
      <polyline points="5 6 12 10 19 6" />
      <line x1="12" y1="10" x2="12" y2="18" />
    </svg>
  );
}

function LogicMonitorSidebar({
  menu,
  isMobile,
  page,
  navItems,
  prefs,
  onNavigate,
}) {
  const [moreOpen, setMoreOpen] = useState(false);
  const [hoveredKey, setHoveredKey] = useState("");
  const [visibleCount, setVisibleCount] = useState(() => navItems.length);
  const [flyoutPos, setFlyoutPos] = useState({ left: 104, bottom: 16 });
  const navSlotRef = useRef(null);
  const measureRef = useRef(null);
  const moreWrapRef = useRef(null);
  const moreBtnRef = useRef(null);

  const recalcFit = useCallback(() => {
    if (isMobile) {
      setVisibleCount(navItems.length);
      return;
    }
    const slotEl = navSlotRef.current;
    const mEl = measureRef.current;
    if (!slotEl || !mEl) return;

    const availH = slotEl.clientHeight;
    if (availH <= 0) return;

    const itemNodes = Array.from(mEl.querySelectorAll('[data-measure-item="1"]'));
    const moreNode = mEl.querySelector('[data-measure-more="1"]');
    if (itemNodes.length !== navItems.length) return;

    const gap = 3;
    const heights = itemNodes.map((n) => n.getBoundingClientRect().height);
    const moreH = moreNode ? moreNode.getBoundingClientRect().height : 48;

    const totalAll = heights.reduce((acc, h, idx) => acc + h + (idx > 0 ? gap : 0), 0);
    if (totalAll <= availH + 1.5) {
      setVisibleCount((prev) => (prev === navItems.length ? prev : navItems.length));
      return;
    }

    let used = 0;
    let fit = 0;
    for (let i = 0; i < heights.length; i++) {
      const nextUsed = used + (i > 0 ? gap : 0) + heights[i];
      if (nextUsed + gap + moreH <= availH + 1.5) {
        used = nextUsed;
        fit = i + 1;
      } else {
        break;
      }
    }
    const clamped = Math.max(1, Math.min(navItems.length - 1, fit));
    setVisibleCount((prev) => (prev === clamped ? prev : clamped));
  }, [isMobile, navItems]);

  useLayoutEffect(() => {
    recalcFit();
  }, [recalcFit]);

  useEffect(() => {
    recalcFit();
    const slotEl = navSlotRef.current;
    let ro = null;
    if (typeof ResizeObserver !== "undefined" && slotEl) {
      ro = new ResizeObserver(() => recalcFit());
      ro.observe(slotEl);
    }
    window.addEventListener("resize", recalcFit);
    window.visualViewport?.addEventListener("resize", recalcFit);
    document.fonts?.ready?.then(() => recalcFit()).catch(() => {});
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", recalcFit);
      window.visualViewport?.removeEventListener("resize", recalcFit);
    };
  }, [recalcFit]);

  const safeVisibleCount = isMobile ? navItems.length : Math.min(navItems.length, Math.max(1, visibleCount));
  const primaryItems = navItems.slice(0, safeVisibleCount);
  const overflowItems = isMobile ? [] : navItems.slice(safeVisibleCount);
  const hasOverflow = overflowItems.length > 0;
  const isOverflowActive = hasOverflow && overflowItems.includes(page);

  useEffect(() => {
    if (!hasOverflow && moreOpen) setMoreOpen(false);
  }, [hasOverflow, moreOpen]);

  useEffect(() => {
    if (!moreOpen) return;
    const onDoc = (ev) => {
      if (moreWrapRef.current && !moreWrapRef.current.contains(ev.target)) {
        setMoreOpen(false);
      }
    };
    document.addEventListener("pointerdown", onDoc);
    return () => document.removeEventListener("pointerdown", onDoc);
  }, [moreOpen]);

  const railW = "96px";

  const getTileStyle = (isActive, isHovered) => ({
    display: "flex",
    flexDirection: isMobile ? "row" : "column",
    alignItems: "center",
    justifyContent: isMobile ? "flex-start" : "center",
    gap: isMobile ? "10px" : "3px",
    width: "100%",
    padding: isMobile ? "9px 12px" : "6px 4px",
    margin: 0,
    borderRadius: "10px",
    border: isActive ? "1px solid rgba(147, 197, 253, 0.36)" : "1px solid transparent",
    background: isActive ? "#0866ff" : isHovered ? "rgba(255, 255, 255, 0.10)" : "transparent",
    color: isActive || isHovered ? "#ffffff" : "#b8c7e0",
    textDecoration: "none",
    fontFamily: "inherit",
    fontSize: isMobile ? "0.85rem" : "0.68rem",
    fontWeight: isActive ? 600 : 500,
    lineHeight: 1.18,
    letterSpacing: "-0.01em",
    textAlign: isMobile ? "left" : "center",
    cursor: "pointer",
    boxSizing: "border-box",
    boxShadow: isActive ? "0 6px 16px rgba(8, 102, 255, 0.36)" : "none",
    outline: "none",
    transition: "background 0.14s ease, color 0.14s ease",
    flexShrink: 0,
  });

  const labelSpanStyle = {
    display: "block",
    width: "100%",
    whiteSpace: isMobile ? "nowrap" : "normal",
    wordBreak: "normal",
    overflowWrap: "break-word",
  };

  const asideStyle = isMobile
    ? {
        position: "fixed",
        top: 0,
        bottom: 0,
        left: 0,
        width: "248px",
        maxWidth: "82vw",
        height: "100dvh",
        zIndex: 1200,
        transform: menu ? "translateX(0)" : "translateX(-105%)",
        transition: "transform 0.22s cubic-bezier(0.4, 0, 0.2, 1)",
        background: "linear-gradient(180deg, #04103b 0%, #051346 55%, #030a28 100%)",
        borderRight: "1px solid rgba(96, 165, 250, 0.18)",
        padding: "12px 10px",
        display: "flex",
        flexDirection: "column",
        gap: "8px",
        boxSizing: "border-box",
        overflow: "hidden",
      }
    : {
        position: "relative",
        top: "auto",
        bottom: "auto",
        left: "auto",
        transform: "none",
        width: railW,
        minWidth: railW,
        maxWidth: railW,
        height: "100dvh",
        maxHeight: "100dvh",
        background: "linear-gradient(180deg, #04103b 0%, #051346 55%, #030a28 100%)",
        borderRight: "1px solid rgba(96, 165, 250, 0.18)",
        padding: "8px 5px",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: "6px",
        boxSizing: "border-box",
        overflow: "hidden",
        zIndex: 50,
      };

  const handleToggleMore = () => {
    if (!moreOpen && moreBtnRef.current) {
      const r = moreBtnRef.current.getBoundingClientRect();
      const bottomOffset = Math.max(10, Math.min(window.innerHeight - 60, Math.round(window.innerHeight - r.bottom)));
      setFlyoutPos({ left: Math.round(r.right + 8), bottom: bottomOffset });
    }
    setMoreOpen((v) => !v);
  };

  return (
    <aside className={isMobile ? `sidebar ${menu ? "open" : ""}` : "studio-left-rail"} style={asideStyle}>
      <div
        onClick={() => onNavigate(navItems.includes(prefs?.landingPage) ? prefs.landingPage : "Overview")}
        title={`Arshad Media Studio — Go to ${navItems.includes(prefs?.landingPage) ? prefs.landingPage : "Overview"}`}
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: isMobile ? "flex-start" : "center",
          gap: "10px",
          width: "100%",
          padding: isMobile ? "2px 6px 4px" : "2px 0",
          cursor: "pointer",
          flexShrink: 0,
          boxSizing: "border-box",
        }}
      >
        <span
          style={{
            width: "36px",
            height: "36px",
            borderRadius: "10px",
            display: "grid",
            placeItems: "center",
            fontWeight: 800,
            fontSize: "0.84rem",
            letterSpacing: "0.02em",
            background: "linear-gradient(135deg, #0866ff 0%, #38bdf8 100%)",
            color: "#ffffff",
            boxShadow: "0 6px 16px rgba(8, 102, 255, 0.38)",
            flexShrink: 0,
          }}
        >
          AM
        </span>
        {isMobile && (
          <div style={{ display: "flex", flexDirection: "column", lineHeight: 1.15, minWidth: 0 }}>
            <strong style={{ color: "#ffffff", fontSize: "0.85rem", letterSpacing: "0.03em", whiteSpace: "nowrap" }}>
              ARSHAD MEDIA
            </strong>
            <small style={{ color: "#93c5fd", fontSize: "0.68rem", fontWeight: 600 }}>STUDIO</small>
          </div>
        )}
      </div>

      <div
        ref={navSlotRef}
        style={{
          flex: "1 1 0%",
          minHeight: 0,
          width: "100%",
          position: "relative",
          display: "flex",
          flexDirection: "column",
        }}
      >
        {!isMobile && (
          <div
            ref={measureRef}
            aria-hidden="true"
            style={{
              position: "absolute",
              top: 0,
              left: 0,
              right: 0,
              visibility: "hidden",
              pointerEvents: "none",
              zIndex: -1,
              display: "flex",
              flexDirection: "column",
              gap: "3px",
            }}
          >
            {navItems.map((item) => (
              <div key={`measure-${item}`} data-measure-item="1" style={getTileStyle(false, false)}>
                <LmRailIcon name={item} />
                <span style={labelSpanStyle}>{item}</span>
              </div>
            ))}
            <div data-measure-more="1" style={getTileStyle(false, false)}>
              <LmRailIcon name="More" />
              <span style={labelSpanStyle}>More</span>
            </div>
          </div>
        )}

        <nav
          style={{
            width: "100%",
            flex: isMobile ? "1 1 0%" : "0 0 auto",
            minHeight: 0,
            overflowY: isMobile ? "auto" : "hidden",
            overflowX: "hidden",
            scrollbarWidth: "none",
            display: "flex",
            flexDirection: "column",
            gap: "3px",
            padding: 0,
            margin: 0,
          }}
        >
          {primaryItems.map((item) => {
            const isActive = page === item;
            const isHov = hoveredKey === item;
            return (
              <a
                key={item}
                href={buildPageHref(item)}
                title={item}
                style={getTileStyle(isActive, isHov)}
                onMouseEnter={() => setHoveredKey(item)}
                onMouseLeave={() => setHoveredKey("")}
                onClick={(e) => {
                  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button === 1) return;
                  e.preventDefault();
                  setMoreOpen(false);
                  onNavigate(item);
                }}
              >
                <LmRailIcon name={item} />
                <span style={labelSpanStyle}>{item}</span>
              </a>
            );
          })}

          {hasOverflow && (
            <div ref={moreWrapRef} style={{ width: "100%", marginTop: 0 }}>
              <button
                ref={moreBtnRef}
                type="button"
                title={`More (${overflowItems.join(", ")})`}
                style={getTileStyle(isOverflowActive || moreOpen, hoveredKey === "__more__")}
                onMouseEnter={() => setHoveredKey("__more__")}
                onMouseLeave={() => setHoveredKey("")}
                onClick={handleToggleMore}
              >
                <LmRailIcon name="More" />
                <span style={labelSpanStyle}>{isOverflowActive ? page : "More"}</span>
              </button>

              {moreOpen && (
                <div
                  style={{
                    position: "fixed",
                    left: `${flyoutPos.left}px`,
                    bottom: `${flyoutPos.bottom}px`,
                    maxHeight: "calc(100dvh - 20px)",
                    overflowY: "auto",
                    zIndex: 9850,
                    minWidth: "205px",
                    padding: "7px",
                    borderRadius: "12px",
                    background: "#061547",
                    border: "1px solid rgba(96, 165, 250, 0.34)",
                    boxShadow: "0 20px 48px rgba(2, 6, 23, 0.6)",
                    display: "flex",
                    flexDirection: "column",
                    gap: "3px",
                  }}
                >
                  {overflowItems.map((op) => {
                    const actOp = page === op;
                    return (
                      <button
                        key={op}
                        type="button"
                        onClick={() => {
                          setMoreOpen(false);
                          onNavigate(op);
                        }}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: "10px",
                          width: "100%",
                          minHeight: "38px",
                          padding: "8px 12px",
                          margin: 0,
                          borderRadius: "8px",
                          border: "none",
                          boxShadow: "none",
                          background: actOp ? "#0866ff" : "transparent",
                          color: "#ffffff",
                          fontSize: "0.83rem",
                          fontWeight: actOp ? 600 : 500,
                          textAlign: "left",
                          cursor: "pointer",
                        }}
                      >
                        <LmRailIcon name={op} />
                        <span>{op}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </nav>
      </div>
    </aside>
  );
}

const openRegenerateModal = (jobObj) => {
  if (!jobObj?.id) return;
  window.dispatchEvent(new CustomEvent("studio:open-regenerate", { detail: jobObj }));
};

function RegenerateJobModal({ session, settings, jobs = [], notify, onDone }) {
  const [targetJob, setTargetJob] = useState(null);
  const [mode, setMode] = useState("same_topic");
  const [aiFilmMode, setAiFilmMode] = useState(false);
  const [topicDraft, setTopicDraft] = useState("");
  const [guidanceDraft, setGuidanceDraft] = useState("");
  const [extraNote, setExtraNote] = useState("");
  const [audioLang, setAudioLang] = useState("Hindi");
  const [subLang, setSubLang] = useState("Hindi");
  const [duration, setDuration] = useState(45);
  const [llmProvider, setLlmProvider] = useState("groq");
  const [llmModel, setLlmModel] = useState("openai/gpt-oss-120b");
  const [singleImg, setSingleImg] = useState(false);
  const [replaceOld, setReplaceOld] = useState(true);
  const [ideaBusy, setIdeaBusy] = useState(false);
  const [ideaPreview, setIdeaPreview] = useState(null);
  const [submitting, setSubmitting] = useState(false);

  const jobsRef = useRef(jobs);
  const settingsRef = useRef(settings);
  useEffect(() => {
    jobsRef.current = jobs;
    settingsRef.current = settings;
  }, [jobs, settings]);

  useEffect(() => {
    const handler = (ev) => {
      const rawJ = ev?.detail;
      if (!rawJ?.id) return;
      const fullJ = (jobsRef.current || []).find((x) => String(x.id) === String(rawJ.id)) || rawJ;
      const s = settingsRef.current || {};
      const cleanTopic = (fullJ.topic && fullJ.topic !== "Automatic topic" ? fullJ.topic : fullJ.title) || "";
      const isFilm = fullJ.visual_mode === "100% AI Film" || Boolean(fullJ.cinematic_model);
      const looksCreative = isFilm || isPureCreativeFictionIntent(`${cleanTopic} ${fullJ.title || ""}`);
      const prov = fullJ.llm_provider || s.llm_provider || "groq";
      const mod = fullJ.llm_model ? String(fullJ.llm_model).split(" (")[0].trim() : getModelForProvider(prov, s);
      const words = String(fullJ.script || "").trim().split(/\s+/).filter(Boolean).length;
      const estDur = words >= 40 ? Math.max(25, Math.min(300, Math.round((words / 135) * 60))) : parseDurationChoice(s.duration ?? 45);

      setTargetJob(fullJ);
      setMode(looksCreative ? "new_story" : "same_topic");
      setAiFilmMode(isFilm);
      setTopicDraft(cleanTopic);
      setGuidanceDraft("");
      setExtraNote("");
      setIdeaPreview(null);
      setAudioLang(["English", "Hindi"].includes(fullJ.narration_language) ? fullJ.narration_language : (s.audio_language || "Hindi"));
      setSubLang(["English", "Hindi", "None"].includes(fullJ.subtitle_language) ? fullJ.subtitle_language : (s.subtitle_language || "Hindi"));
      setDuration(estDur);
      setLlmProvider(prov);
      setLlmModel(mod);
      setSingleImg(false);
      setReplaceOld(true);
    };
    window.addEventListener("studio:open-regenerate", handler);
    return () => window.removeEventListener("studio:open-regenerate", handler);
  }, []);

  if (!targetJob) return null;

  const providerConfig = buildProviderConfig(settings || {});
  const activeProvCfg = providerConfig[llmProvider] || BASE_PROVIDER_CONFIG.groq;
  const oldStoryAvoid = `${targetJob.title || ""} — ${String(targetJob.script || "").slice(0, 220)}`.trim();

  const switchMode = (nextMode) => {
    setMode(nextMode);
    setIdeaPreview(null);
    setGuidanceDraft("");
    const origTopic = (targetJob.topic && targetJob.topic !== "Automatic topic" ? targetJob.topic : targetJob.title) || "";
    if (nextMode === "new_trending") {
      setTopicDraft("");
    } else if (!topicDraft.trim()) {
      setTopicDraft(origTopic);
    }
  };

  const handleGenerateRegenIdea = async (forcedHeadline = "") => {
    const forced = typeof forcedHeadline === "string" ? forcedHeadline.trim() : "";
    setIdeaBusy(true);
    try {
      const effDur = parseBriefDurationOverride(`${topicDraft} ${extraNote}`, duration);
      if (effDur !== duration) setDuration(effDur);

      const seedText =
        forced ||
        (mode === "new_trending"
          ? topicDraft.trim()
          : [topicDraft.trim(), extraNote.trim()].filter(Boolean).join(" — "));
      const pacingMandate = buildDurationPacingDirective(effDur, audioLang, aiFilmMode, seedText);
      const isCreative = aiFilmMode || mode === "new_story" || isPureCreativeFictionIntent(seedText);

      const res = await callApi(
        "generate_idea",
        {
          target: "generate",
          regenerate_mode: forced ? "same_topic" : mode,
          avoid_previous_story: oldStoryAvoid,
          previous_script_context: mode === "same_topic" ? String(targetJob.script || "").slice(0, 500) : "",
          ai_film_mode: aiFilmMode,
          selected_headline: forced,
          story_background: isCreative ? `${seedText}\n\n${pacingMandate}` : (mode === "new_trending" ? "" : seedText),
          manual_topic: forced || (mode === "new_trending" ? topicDraft.trim() : topicDraft.trim()),
          current_guidance: pacingMandate,
          cities: mode === "new_trending" && !topicDraft.trim() ? parseCities(settings) : [],
          country: settings?.country || "IN",
          duration: effDur === "auto" ? "auto" : Number(effDur || 45),
          duration_mode: effDur === "auto" ? "auto" : "fixed",
          require_live_search: !isCreative,
          audio_language: audioLang,
          llm_provider: llmProvider,
          llm_model: llmModel,
        },
        session
      );

      const nextTopic = forced || res.topic || topicDraft;
      const nextGuid = String(res.guidance || "").trim();
      setIdeaPreview({
        provider: res.provider || llmProvider,
        model: res.model || llmModel,
        headlines: aiFilmMode ? [] : res.headlines || [],
      });
      if (nextTopic) setTopicDraft(nextTopic);
      if (nextGuid) setGuidanceDraft(nextGuid);
      notify(
        mode === "new_story"
          ? `✨ Brand-new AI story crafted (${res.provider || llmProvider})! Review below or click Regenerate.`
          : mode === "new_trending"
          ? `⚡ Fresh trending story ready (${res.provider || llmProvider})!`
          : `🎯 Polished AI script ready (${res.provider || llmProvider})!`
      );
    } catch (err) {
      notify(err.message, "error");
    } finally {
      setIdeaBusy(false);
    }
  };

  const submitRegen = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const isAutoDur = duration === "auto" || String(duration) === "0";
      const res = await callApi(
        "regenerate_job",
        {
          job_id: targetJob.id,
          regen_mode: mode,
          pick_new_trending: mode === "new_trending" && !topicDraft.trim(),
          ai_film_mode: aiFilmMode,
          topic: topicDraft.trim(),
          guidance: guidanceDraft.trim(),
          extra_guidance: extraNote.trim(),
          audio_language: audioLang,
          subtitle_language: subLang,
          duration: isAutoDur ? "auto" : Math.max(20, Number(duration || 45)),
          llm_provider: llmProvider,
          llm_model: llmModel,
          single_image: singleImg,
          replace_old_draft: replaceOld,
        },
        session
      );
      const runTitle =
        topicDraft.trim() ||
        (mode === "new_trending" ? "Fresh trending video" : targetJob.title || "Regenerated video");
      recordTrackedRun({
        id: `regen-${Date.now()}`,
        kind: "generate",
        label: "Regenerating",
        title: runTitle,
        status: "running",
        stage: `Regenerating: ${runTitle}`,
        progress: 10,
        started_at: new Date().toISOString(),
      });
      notify(res.message || "Regeneration queued in GitHub Actions!");
      setTargetJob(null);
      onDone?.();
    } catch (err) {
      notify(err.message, "error");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 10005,
        background: "rgba(15, 23, 42, 0.62)",
        backdropFilter: "blur(6px)",
        WebkitBackdropFilter: "blur(6px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "16px",
      }}
      onClick={() => !submitting && !ideaBusy && setTargetJob(null)}
    >
      <div
        className="modal-card"
        style={{
          maxWidth: "660px",
          width: "100%",
          maxHeight: "90vh",
          overflowY: "auto",
          padding: "22px 24px",
          borderRadius: "16px",
          background: "var(--surface, #ffffff)",
          border: "1px solid var(--line, #dbe3f0)",
          boxShadow: "0 24px 64px rgba(15, 23, 42, 0.34)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head" style={{ marginBottom: "12px" }}>
          <div>
            <span className="section-label" style={{ display: "block", marginBottom: "3px" }}>
              AI DRAFT REGENERATION STUDIO
            </span>
            <h3 style={{ margin: 0 }}>🔄 Regenerate Video</h3>
          </div>
          <button
            type="button"
            className="toast-close"
            disabled={submitting}
            onClick={() => setTargetJob(null)}
            aria-label="Close modal"
          >
            ×
          </button>
        </div>

        <div
          style={{
            padding: "10px 13px",
            borderRadius: "11px",
            border: "1px solid var(--line, #e2e8f0)",
            background: "var(--surface-subtle, rgba(148,163,184,0.08))",
            marginBottom: "14px",
            fontSize: "0.82rem",
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
            <strong style={{ fontSize: "0.88rem" }}>{targetJob.title || "Current pending draft"}</strong>
            <span
              style={{
                padding: "2px 9px",
                borderRadius: "999px",
                fontSize: "0.73rem",
                fontWeight: 700,
                background: aiFilmMode ? "rgba(124,58,237,0.14)" : "rgba(37,99,235,0.12)",
                color: aiFilmMode ? "#6d28d9" : "#1d4ed8",
              }}
            >
              {aiFilmMode ? "🎬 100% AI Film" : "📱 9:16 Short"}
            </span>
          </div>
          {targetJob.script && (
            <details style={{ marginTop: "6px" }}>
              <summary style={{ cursor: "pointer", fontSize: "0.77rem", color: "var(--muted, #64748b)", fontWeight: 600 }}>
                ▸ View current draft script ({String(targetJob.script).trim().split(/\s+/).length} words)
              </summary>
              <p
                className="muted"
                style={{
                  margin: "6px 0 0",
                  padding: "8px 10px",
                  borderRadius: "8px",
                  background: "var(--surface, #ffffff)",
                  border: "1px solid var(--line, #e2e8f0)",
                  whiteSpace: "pre-line",
                  maxHeight: "110px",
                  overflowY: "auto",
                  fontSize: "0.78rem",
                  lineHeight: 1.45,
                }}
              >
                {targetJob.script}
              </p>
            </details>
          )}
        </div>

        <form onSubmit={submitRegen}>
          <div className="segmented" style={{ marginBottom: "8px" }}>
            <button
              type="button"
              className={mode === "same_topic" ? "active" : ""}
              onClick={() => switchMode("same_topic")}
            >
              🎯 Polish This Story
            </button>
            <button
              type="button"
              className={mode === "new_story" ? "active" : ""}
              onClick={() => switchMode("new_story")}
            >
              ✨ New AI Story (Same Theme)
            </button>
            <button
              type="button"
              className={mode === "new_trending" ? "active" : ""}
              onClick={() => switchMode("new_trending")}
            >
              ⚡ New Trending News
            </button>
          </div>

          <small
            className="muted"
            style={{
              display: "block",
              marginBottom: "12px",
              padding: "7px 11px",
              borderRadius: "8px",
              background: "rgba(37, 99, 235, 0.06)",
              border: "1px solid rgba(37, 99, 235, 0.18)",
              lineHeight: 1.4,
            }}
          >
            {mode === "same_topic"
              ? "🎯 Keeps the same topic & core facts, rewrites a sharper script hook/pacing, and generates brand-new 9:16 visuals."
              : mode === "new_story"
              ? "✨ Invents a 100% brand-new protagonist, new plot, new title, and new 9:16 visuals on your theme (never repeats the current draft's story!)."
              : "⚡ Skips this draft's topic completely and picks a brand-new live trending news story."}
          </small>

          <label>
            {mode === "new_story"
              ? "Story theme / genre seed (AI invents a brand-new story & character from this)"
              : mode === "new_trending"
              ? "Optional topic filter (leave blank for automatic top trending news, or click ✨ Generate AI Idea)"
              : "Story topic / headline"}
            <input
              required={mode !== "new_trending"}
              maxLength="160"
              value={topicDraft}
              onChange={(e) => setTopicDraft(e.target.value)}
              placeholder={
                mode === "new_story"
                  ? "Example: 1990s Indian village motivational struggle story…"
                  : mode === "new_trending"
                  ? "Leave blank to auto-pick a fresh trending story…"
                  : "Enter or tweak story topic…"
              }
            />
          </label>

          <label style={{ marginTop: "10px" }}>
            Optional direction / tweak note
            <input
              maxLength="500"
              value={extraNote}
              onChange={(e) => setExtraNote(e.target.value)}
              placeholder={
                mode === "new_story"
                  ? "Optional: e.g. Make it about a railway tea-seller's son studying at night…"
                  : "Optional: e.g. Stronger 3-second curiosity hook, close-up visuals, faster pacing…"
              }
            />
          </label>

          <div className="idea-field-block" style={{ marginTop: "12px" }}>
            <div className="idea-header-row">
              <span style={{ fontWeight: 600, fontSize: "0.88rem" }}>
                {aiFilmMode ? "AI Cinematic Shot Blueprint" : "AI Script & Visual Blueprint"}{" "}
                <span className="optional">(click ✨ to preview &amp; edit before regenerating)</span>
              </span>
              <button
                type="button"
                className="ai-idea-btn"
                disabled={ideaBusy || submitting}
                onClick={() => handleGenerateRegenIdea("")}
              >
                {ideaBusy
                  ? "✨ Writing with AI…"
                  : aiFilmMode
                  ? "🎬 Generate AI Film Prompt"
                  : mode === "new_story"
                  ? "✨ Invent New AI Story"
                  : "✨ Generate AI Idea"}
              </button>
            </div>
            <textarea
              rows={4}
              maxLength="2000"
              value={guidanceDraft}
              onChange={(e) => setGuidanceDraft(e.target.value)}
              placeholder={
                mode === "new_story"
                  ? "Click '✨ Invent New AI Story' above to preview & edit a brand-new protagonist and plot right here—or leave blank and click Regenerate Now to let the worker AI invent it automatically…"
                  : "Click '✨ Generate AI Idea' above to preview & edit the AI script blueprint right here—or leave blank for automatic AI regeneration…"
              }
            />
            {ideaPreview && (
              <div className="ai-idea-box" style={{ marginTop: "6px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                  <small style={{ fontWeight: 600 }}>
                    ✨ Crafted by <strong>{ideaPreview.provider}</strong>
                    {ideaPreview.model ? <> · <code>{ideaPreview.model}</code></> : null}
                  </small>
                  <button
                    type="button"
                    className="text-action"
                    style={{ padding: 0, fontSize: "0.78rem" }}
                    onClick={() => setIdeaPreview(null)}
                  >
                    Hide
                  </button>
                </div>
                {Array.isArray(ideaPreview.headlines) && ideaPreview.headlines.length > 0 && (
                  <div className="headline-pills">
                    <small className="muted">Or switch to another live trending headline:</small>
                    {ideaPreview.headlines.slice(0, 4).map((hl) => (
                      <button
                        type="button"
                        key={hl}
                        className="headline-pill"
                        disabled={ideaBusy}
                        onClick={() => handleGenerateRegenIdea(hl)}
                      >
                        📰 {hl}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="two-col" style={{ marginTop: "12px" }}>
            <label>
              Audio language
              <select value={audioLang} onChange={(e) => setAudioLang(e.target.value)}>
                <option value="Hindi">Hindi</option>
                <option value="English">English</option>
              </select>
            </label>
            <label>
              Subtitles / captions
              <select value={subLang} onChange={(e) => setSubLang(e.target.value)}>
                <option value="Hindi">Hindi</option>
                <option value="English">English</option>
                <option value="None">None (No captions)</option>
              </select>
            </label>
            <label>
              AI Writer
              <select
                value={llmProvider}
                onChange={(e) => {
                  const nextP = e.target.value;
                  setLlmProvider(nextP);
                  setLlmModel(getModelForProvider(nextP, settings || {}));
                }}
              >
                {Object.entries(providerConfig).map(([k, cfg]) => (
                  <option value={k} key={k}>{cfg.label}</option>
                ))}
              </select>
            </label>
            <label>
              {activeProvCfg.label} model
              <input
                list="regen-provider-models"
                value={llmModel}
                onChange={(e) => setLlmModel(e.target.value)}
              />
              <datalist id="regen-provider-models">
                {(activeProvCfg.models || []).map((m) => (
                  <option value={m.value} key={m.value}>{m.label}</option>
                ))}
              </datalist>
            </label>
            <DurationPicker
              label="Target duration"
              value={duration}
              onChange={(val) => setDuration(val)}
            />
            <label style={{ justifyContent: "end" }}>
              Render mode
              <select
                value={aiFilmMode ? "film" : "short"}
                onChange={(e) => setAiFilmMode(e.target.value === "film")}
              >
                <option value="short">📱 Standard 9:16 Short</option>
                <option value="film">🎬 100% AI Cinematic Film</option>
              </select>
            </label>
          </div>

          <div
            style={{
              marginTop: "12px",
              padding: "10px 12px",
              borderRadius: "10px",
              border: "1px solid var(--line, #e2e8f0)",
              background: "var(--surface-subtle, rgba(148,163,184,0.05))",
              display: "grid",
              gap: "6px",
            }}
          >
            <label className="check" style={{ margin: 0, fontSize: "0.84rem" }}>
              <input type="checkbox" checked={singleImg} onChange={(e) => setSingleImg(e.target.checked)} />
              <span>🖼️ Single hero image across full video (unchecked = multi-scene 1:1 visuals)</span>
            </label>
            <label className="check" style={{ margin: 0, fontSize: "0.84rem" }}>
              <input type="checkbox" checked={replaceOld} onChange={(e) => setReplaceOld(e.target.checked)} />
              <span>🧹 Delete old pending draft + clean its video &amp; thumbnail from Cloudinary</span>
            </label>
          </div>

          <div className="button-row form-actions-row" style={{ marginTop: "16px", justifyContent: "flex-end" }}>
            <button type="button" className="secondary" disabled={submitting} onClick={() => setTargetJob(null)}>
              Cancel
            </button>
            <button type="submit" className="primary" disabled={submitting || ideaBusy}>
              {submitting
                ? "Queuing regeneration…"
                : mode === "new_story"
                ? `✨ Generate New ${formatDurationTag(duration)} Story`
                : mode === "new_trending"
                ? `⚡ Generate Fresh Trending Video`
                : `🔄 Regenerate ${formatDurationTag(duration)} Video`}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

const recordTrackedRun = (entry) => {
  try {
    const prev = readTrackedRuns().filter((r) => r.id !== entry.id && !(r.kind === entry.kind && r.title === entry.title));
    const next = [{ ...entry, ts: Date.now() }, ...prev].slice(0, 5);
    sessionStorage.setItem(getTrackedRunsKey(), JSON.stringify(next));
  } catch {}
};

const clearTrackedRuns = () => {
  try {
    sessionStorage.removeItem(getTrackedRunsKey());
    sessionStorage.removeItem(ACTIVE_RUNS_STORAGE_KEY);
  } catch {}
};

const readPrefs = (forUser = null) => {
  try {
    const activeUser = forUser || JSON.parse(localStorage.getItem("admin_user") || "null");
    const role = activeUser?.role || "";
    const userKey = activeUser?.username ? `studio_prefs_${activeUser.username.toLowerCase()}` : "studio_prefs";
    const parsed = JSON.parse(localStorage.getItem(userKey) || localStorage.getItem("studio_prefs") || "{}");
    const allowed = activeUser ? getAllowedPagesForRole(activeUser) : Array.from(validPages);
    const rawLanding = parsed.landingPage;
    return {
      timezone: parsed.timezone || activeUser?.timezone || "Asia/Kolkata",
      landingPage: allowed.includes(rawLanding) ? rawLanding : (allowed[0] || "Overview"),
    };
  } catch {
    return { timezone: "Asia/Kolkata", landingPage: "Overview" };
  }
};

const formatDate = (value) => {
  if (!value) return "—";
  const tz = readPrefs().timezone || "Asia/Kolkata";
  try {
    return new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: tz }).format(
      new Date(value)
    );
  } catch {
    return new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
  }
};

const getModelForProvider = (provider, src = {}) => {
  const cfgMap = buildProviderConfig(src);
  if (String(provider || "").startsWith("custom:")) {
    return src?.custom_ai_models?.[provider] || cfgMap[provider]?.defaultModel || "default";
  }
  if (provider === "anthropic") return src.anthropic_model || BASE_PROVIDER_CONFIG.anthropic.defaultModel;
  if (provider === "groq") {
    const m = src.groq_model || BASE_PROVIDER_CONFIG.groq.defaultModel;
    return m === "llama-3.3-70b-versatile" ? "openai/gpt-oss-120b" : m;
  }
  if (provider === "openrouter") return src.openrouter_model || BASE_PROVIDER_CONFIG.openrouter.defaultModel;
  if (provider === "openai") return src.openai_model || BASE_PROVIDER_CONFIG.openai.defaultModel;
  return src.gemini_model || BASE_PROVIDER_CONFIG.gemini.defaultModel;
};

function getUpcomingRunsIST(schedule, count = 3) {
  if (!schedule?.enabled) return [];
  const allowedDays = Array.isArray(schedule.days) && schedule.days.length ? schedule.days : [0, 1, 2, 3, 4, 5, 6];
  const [hh, mm] = String(schedule.time || "09:00").split(":").map(Number);
  const now = new Date();
  const results = [];

  for (let offset = 0; offset < 14 && results.length < count; offset++) {
    const candidate = new Date(now.getTime() + offset * 86400_000);
    const istParts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(candidate);
    const runDate = new Date(`${istParts}T${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:00+05:30`);
    const istWeekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(
      new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Kolkata", weekday: "short" }).format(runDate)
    );
    if (allowedDays.includes(istWeekday) && runDate.getTime() > now.getTime()) {
      results.push(runDate);
    }
  }
  return results;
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

const readCachedUser = () => {
  try {
    const raw = localStorage.getItem("admin_user");
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
};

const readSavedPage = () => {
  const cachedUser = readCachedUser();
  const allowed = cachedUser?.role ? getAllowedPagesForRole(cachedUser) : Array.from(validPages);
  const fromUrl = parseRouteFromHash();
  if (fromUrl?.page && allowed.includes(fromUrl.page)) return fromUrl.page;
  const prefsLanding = readPrefs(cachedUser).landingPage;
  const saved = localStorage.getItem("admin_active_page") || prefsLanding || "Overview";
  return allowed.includes(saved) ? saved : (allowed.includes(prefsLanding) ? prefsLanding : "Overview");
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
    schedule: { enabled: false, time: "09:00", days: [0, 1, 2, 3, 4, 5, 6], timezone: "Asia/Kolkata" },
    selection: {
      audio: "English",
      subtitles: "Hindi",
      privacy: "private",
      visuals: "Multi-source images",
      voice: "Automatic",
      duration: 45,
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
    events_log: [],
  },
  voices: [],
  settings: {
    audio_language: "English",
    subtitle_language: "Hindi",
    privacy: "private",
    duration: 45,
    country: "IN",
    city: "",
    cities: [],
    visual_mode: "multi_source",
    cinematic_model: "free-flux-cinema",
    llm_provider: "groq",
    gemini_model: "gemini-3.5-flash-lite",
    gemini_fallback_model: "gemini-3.5-flash-lite",
    anthropic_model: "claude-sonnet-4-5",
    groq_model: "openai/gpt-oss-120b",
    openrouter_model: "openrouter/free",
    openai_model: "gpt-4o-mini",
    tts_provider: "local",
    ai_savings_percent: 0,
    family_safe: true,
    custom_ai_providers: [],
    custom_ai_models: {},
    custom_video_generators: [],
    publish_to_youtube: true,
    publish_to_instagram: false,
    instagram_share_to_feed: true,
  },
  secrets: {},
  secretLocations: {},
  secretDetails: {},
  workflowCron: "",
  secretsCheckedAt: "",
  user: readCachedUser(),
};

const demo = {
  ...emptyStore,
  overview: {
    ...emptyStore.overview,
    status: "idle",
    stage: "Latest video published on YouTube",
    total: 1,
    uploaded: 1,
    schedule: { enabled: true, time: "09:00", days: [1, 2, 3, 4, 5], github_synced: true },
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
  },
  user: { username: "superadmin", display_name: "Super Administrator", role: "superadmin" },
};

const genBrowserHex = (bytesLen) => {
  const arr = crypto.getRandomValues(new Uint8Array(bytesLen));
  return [...arr].map((b) => b.toString(16).padStart(2, "0")).join("");
};

async function callApi(action, payload = {}, session = "") {
  if (PREVIEW) {
    if (action === "history") return { jobs: demo.jobs, schedule_history: demo.scheduleHistory };
    if (action === "secrets_status")
      return { secrets: demo.secrets, locations: {}, details: {}, checked_at: new Date().toISOString() };
    if (action === "me") return { user: demo.user, session_timeout_minutes: 15 };
    if (action === "request_password_otp") return { challenge_id: "demo-cid" };
    if (action === "generate_idea") {
      return {
        topic: payload.selected_headline || "Pune Metro Phase 2 Corridor Expansion Approved",
        guidance: "Start with daily commuter time saved, highlight 3 station milestones with verified figures, close with expected launch timeline.",
        headlines: ["Pune Metro Phase 2 Corridor Expansion Approved"],
        provider: "Groq",
        model: "openai/gpt-oss-120b",
      };
    }
    return demo[action] ?? { ok: true };
  }
  if (!PUBLIC_KEY) throw new Error("Dashboard public key is not configured yet.");

  const controller = new AbortController();
  const timeoutMs = ["sync_all_secrets", "save_provider_keys", "delete_secret", "secrets_status", "cleanup_cloudinary", "test_logicmonitor_traces", "get_tracing_config", "save_tracing_config", "sync_lm_secrets_now", "clear_trace_export_log"].includes(action)
    ? 45000
    : ["request_otp", "request_password_otp", "verify_otp", "test_whatsapp_config", "subscribe_whatsapp_waba", "create_whatsapp_otp_template", "test_telegram_config", "configure_telegram_webhook", "detect_telegram_chat_id", "generate_idea", "sync_youtube_channel", "youtube_oauth_url", "youtube_oauth_exchange", "youtube_analytics", "sync_instagram_account", "instagram_analytics", "update_instagram_media", "delete_instagram_media", "publish_instagram", "generate", "regenerate_job", "run_schedule_now"].includes(action)
    ? 25000
    : 12000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const traceparent = `00-${genBrowserHex(16)}-${genBrowserHex(8)}-01`;

  try {
    const response = await fetch(API_URL, {
      method: "POST",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        apikey: PUBLIC_KEY,
        traceparent,
        ...(session ? { Authorization: `Bearer ${session}` } : {}),
      },
      body: JSON.stringify({ action, device: deviceMeta(), ...payload }),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (
        session &&
        (response.status === 401 ||
          body?.force_logout ||
          /suspended|disabled|session expired|signed in elsewhere/i.test(String(body?.error || "")))
      ) {
        window.dispatchEvent(
          new CustomEvent("studio:force-logout", { detail: body?.error || "Session ended." })
        );
      }
      throw new Error(body.error || `Request failed (${response.status})`);
    }
    return body;
  } catch (err) {
    if (err.name === "AbortError") throw new Error(`Request timed out (${action}).`);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function ToastBanner({ toast, onClose }) {
  if (!toast?.text) return null;
  return (
    <div
      className={`top-toast ${toast.type || "success"}`}
      role="status"
      aria-live="polite"
      style={{
        width: "fit-content",
        maxWidth: "min(400px, calc(100vw - 32px))",
        padding: "7px 12px",
        borderRadius: "10px",
        fontSize: "0.8rem",
        lineHeight: 1.35,
        gap: "8px",
        boxShadow: "0 8px 22px rgba(15, 23, 42, 0.18)",
      }}
    >
      <span className="toast-icon" style={{ width: "18px", height: "18px", fontSize: "0.7rem", flexShrink: 0 }}>
        {toast.type === "error" ? "!" : "✓"}
      </span>
      <span className="toast-message" style={{ fontSize: "0.8rem", fontWeight: 500 }}>
        {toast.text}
      </span>
      <button
        type="button"
        className="toast-close"
        aria-label="Dismiss notification"
        onClick={onClose}
        style={{ fontSize: "1rem", padding: "0 2px", lineHeight: 1 }}
      >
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
  const [conflict, setConflict] = useState(null);
  const [credentials, setCredentials] = useState({ username: "", password: "" });
  const [nextPassword, setNextPassword] = useState({ password: "", confirm: "" });

  const requestOtp = async (takeover = false) => {
    setBusy(true);
    setError("");
    if (!takeover) setConflict(null);
    try {
      const data = await callApi("request_otp", { ...credentials, takeover });
      if (data?.direct_session_conflict) {
        setConflict(data);
        setChallenge("__direct_mfa_off__");
        return;
      }
      if (data?.direct_login && data?.session_token) {
        if (mode === "change") {
          if (nextPassword.password !== nextPassword.confirm) throw new Error("New passwords do not match.");
          await callApi(
            "change_own_password",
            { current_password: credentials.password, new_password: nextPassword.password },
            data.session_token
          );
          await callApi("logout", {}, data.session_token);
          setChallenge("");
          setConflict(null);
          setMode("login");
          setCredentials({ username: credentials.username, password: "" });
          setNextPassword({ password: "", confirm: "" });
          setNotice("Password updated. Sign in with your new password.");
          return;
        }
        if (data?.role_permissions) {
          localStorage.setItem("studio_role_permissions", JSON.stringify(data.role_permissions));
        }
        onLogin(data.session_token, data.user, data.session_timeout_minutes || 15);
        return;
      }
      setChallenge(data.challenge_id);
      setNotice(`6-digit OTP sent instantly via ${data.delivered_via || "Telegram / WhatsApp"} (valid 15 min on this device).`);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const submitOtpVerification = async (takeover = false) => {
    setBusy(true);
    setError("");
    try {
      const data = PREVIEW
        ? { session_token: "preview", user: demo.user, session_timeout_minutes: 15 }
        : await callApi("verify_otp", { challenge_id: challenge, code, takeover });

      if (data?.session_conflict) {
        setConflict(data);
        return;
      }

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
        setConflict(null);
        setMode("login");
        setCredentials({ username: credentials.username, password: "" });
        setNextPassword({ password: "", confirm: "" });
        setNotice("Password changed and notified on Telegram. Sign in with your new password.");
        return;
      }
      if (data?.role_permissions) {
        localStorage.setItem("studio_role_permissions", JSON.stringify(data.role_permissions));
      }
      onLogin(data.session_token, data.user, data.session_timeout_minutes || 15);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const verify = async (event) => {
    event.preventDefault();
    await submitOtpVerification(false);
  };

  return (
    <main className="login-shell">
      <style>{MOBILE_AND_ENHANCEMENT_CSS}</style>
      <section className="login-brand">
        <div style={{ display: "inline-flex", alignItems: "center", gap: "12px", marginBottom: "14px" }}>
          <span className="brand-mark" style={{ boxShadow: "0 10px 28px rgba(37,99,235,0.38)" }}>AM</span>
          <span
            style={{
              padding: "5px 13px",
              borderRadius: "999px",
              border: "1px solid rgba(56,189,248,0.38)",
              background: "rgba(56,189,248,0.12)",
              color: "#7dd3fc",
              fontSize: "0.79rem",
              fontWeight: 700,
              letterSpacing: "0.03em",
            }}
          >
            @arshadMediaStudio
          </span>
        </div>
        <p style={{ letterSpacing: "0.14em", color: "#94a3b8", fontWeight: 700, fontSize: "0.76rem" }}>
          BROADCAST &amp; AI CINEMA STUDIO
        </p>
        <h1 style={{ letterSpacing: "-0.02em", marginBottom: "10px" }}>Arshad Media Studio</h1>
        <p className="login-copy" style={{ maxWidth: "430px", lineHeight: 1.55, opacity: 0.9 }}>
          Automated 9:16 Shorts &amp; Instagram Reels production, approvals, and live analytics.
        </p>
        <div
          style={{
            marginTop: "22px",
            paddingTop: "14px",
            borderTop: "1px solid rgba(148,163,184,0.18)",
            display: "flex",
            flexWrap: "wrap",
            gap: "10px",
            fontSize: "0.77rem",
            color: "#cbd5e1",
          }}
        >
          <span>🎬 YouTube Shorts</span>
          <span>·</span>
          <span>📸 Instagram Reels</span>
          <span>·</span>
          <span>⚡ Instant OTP Security</span>
        </div>
      </section>
      <section className="login-card">
        <span className="eyebrow">STUDIO ACCESS</span>
        <h2>{mode === "change" ? "Change password" : "Sign in"}</h2>
        <p className="muted" style={{ fontSize: "0.86rem" }}>
          {mode === "change"
            ? "Verify with instant OTP to update your password."
            : "Instant Telegram / WhatsApp OTP · Single active session."}
        </p>
        {!challenge ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (mode === "change" && nextPassword.password !== nextPassword.confirm) {
                setError("New passwords do not match.");
                return;
              }
              PREVIEW ? onLogin("preview", demo.user, 15) : requestOtp();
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
              {busy ? "Signing in…" : PREVIEW ? "Open preview dashboard" : "Sign In"}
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
        ) : conflict ? (
          <div className="conflict-box">
            <h3 style={{ margin: "0 0 8px" }}>Active session already open</h3>
            <p className="muted" style={{ margin: "0 0 12px" }}>
              {conflict.message || "Another session is currently active for this account."}
              {conflict.last_seen_at ? ` (Last active: ${formatDate(conflict.last_seen_at)})` : ""}
            </p>
            <div className="button-row">
              <button
                type="button"
                className="primary"
                disabled={busy}
                onClick={() => (challenge === "__direct_mfa_off__" ? requestOtp(true) : submitOtpVerification(true))}
              >
                {busy ? "Taking over…" : "Take over session"}
              </button>
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => {
                  setConflict(null);
                  setChallenge("");
                  setCode("");
                  setNotice("Sign-in cancelled. The existing session remains active.");
                }}
              >
                Cancel
              </button>
            </div>
          </div>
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
                setConflict(null);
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

function YoutubeTokenRefreshModal({ open, onClose, session, notify, onSaved }) {
  const [redirectInput, setRedirectInput] = useState("");
  const [redirectUri, setRedirectUri] = useState("");
  const [busyStep, setBusyStep] = useState("");

  if (!open) return null;

  const openGoogleConsent = async () => {
    setBusyStep("url");
    try {
      const res = await callApi("youtube_oauth_url", {}, session);
      if (res?.redirect_uri) setRedirectUri(res.redirect_uri);
      if (res?.auth_url) {
        window.open(res.auth_url, "_blank", "noopener,noreferrer");
        notify("Google consent opened! Approve access, then copy the http://localhost/?code=... URL from that tab's address bar.");
      }
    } catch (err) {
      notify(err.message, "error");
    } finally {
      setBusyStep("");
    }
  };

  const exchangeAndSave = async (e) => {
    e?.preventDefault?.();
    if (!redirectInput.trim()) {
      notify("Paste the redirected http://localhost/?code=... URL (or code) first.", "error");
      return;
    }
    setBusyStep("save");
    try {
      const res = await callApi(
        "youtube_oauth_exchange",
        { code_or_url: redirectInput.trim(), redirect_uri: redirectUri },
        session
      );
      setRedirectInput("");
      notify(res.message || "Permanent YouTube OAuth token saved & synced everywhere!");
      await onSaved?.();
      onClose?.();
    } catch (err) {
      notify(err.message, "error");
    } finally {
      setBusyStep("");
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" style={{ maxWidth: "560px" }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>🔑 Refresh Permanent YouTube Token (20s)</h3>
          <button type="button" className="toast-close" onClick={onClose}>×</button>
        </div>
        <div style={{ display: "grid", gap: "12px", fontSize: "0.86rem", lineHeight: 1.5 }}>
          <div style={{ padding: "10px 12px", borderRadius: "10px", background: "rgba(37,99,235,0.06)", border: "1px solid rgba(37,99,235,0.22)" }}>
            <strong>Step 1:</strong> Click below to open Google YouTube Consent. Sign in with your YouTube channel account (if Google shows an unverified warning, click <strong>Advanced → Go to dsd9talent (unsafe) → Continue</strong>).
            <div style={{ marginTop: "8px" }}>
              <button type="button" className="primary compact-btn" disabled={busyStep === "url"} onClick={openGoogleConsent}>
                {busyStep === "url" ? "Opening Google…" : "1. Open Google YouTube Consent ↗"}
              </button>
            </div>
          </div>
          <form onSubmit={exchangeAndSave} style={{ padding: "10px 12px", borderRadius: "10px", background: "rgba(15,159,110,0.05)", border: "1px solid rgba(15,159,110,0.24)", display: "grid", gap: "8px" }}>
            <div>
              <strong>Step 2:</strong> After clicking Allow, your browser jumps to <code>http://localhost/?code=4/0A...</code> (<em>"This site can't be reached"</em> is <strong>100% normal</strong>!). Copy that entire URL from your browser's top address bar and paste it here:
            </div>
            <input
              required
              value={redirectInput}
              onChange={(e) => setRedirectInput(e.target.value)}
              placeholder="http://localhost/?code=4/0A...&scope=..."
            />
            <div className="button-row" style={{ marginTop: "4px" }}>
              <button type="submit" className="primary compact-btn" disabled={busyStep === "save"}>
                {busyStep === "save" ? "Exchanging & Syncing…" : "2. Verify & Save Permanent YOUTUBE_TOKEN_JSON"}
              </button>
              <button type="button" className="secondary compact-btn" onClick={onClose}>Cancel</button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}

function RefreshArrowIcon({ spinning, size = 16 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={{ display: "block", flexShrink: 0 }}
    >
      <g>
        {spinning && (
          <animateTransform
            attributeName="transform"
            attributeType="XML"
            type="rotate"
            from="0 12 12"
            to="360 12 12"
            dur="0.75s"
            repeatCount="indefinite"
          />
        )}
        <path d="M21 12a9 9 0 1 1-2.64-6.36" />
        <polyline points="21 3 21 9 15 9" />
      </g>
    </svg>
  );
}

const stripInternalScheduleText = (raw) =>
  String(raw || "")
    .replace(/\[(?:STRICT|AUTO)\s+DURATION[\s\S]*?\]/gi, " ")
    .replace(/\[(?:DAILY_RUN_NONCE|DAILY_FRESH_EPISODE|REGENERATE_NONCE|AVOID_TOPIC|AVOID_PREVIOUS_STORY|PREVIOUS_DRAFT_CONTEXT):[^\]]*\]/gi, " ")
    .replace(/\[(?:SCHEDULED_RUN|AUTO_TRENDING_TOPIC|OVERRIDE_LOCATION|SINGLE_IMAGE|AI_FILM_MODE)\]/gi, " ")
    .replace(/^Cover today's most important verified live news stories with real facts and figures\.?\s*$/gim, " ")
    .replace(/^Present today's most important verified breaking news with concrete facts, names, numbers, and citizen impact\.?\s*$/gim, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

function PreferencesModal({ open, onClose, prefs, onSave, allowedPages = ["Overview", "History", "Analytics"] }) {
  const safePages = Array.isArray(allowedPages) && allowedPages.length ? allowedPages : ["Overview", "History", "Analytics"];
  const [draft, setDraft] = useState(() => ({
    timezone: prefs?.timezone || "Asia/Kolkata",
    landingPage: safePages.includes(prefs?.landingPage) ? prefs.landingPage : safePages[0],
  }));

  useEffect(() => {
    if (open) {
      const safeLanding = safePages.includes(prefs?.landingPage) ? prefs.landingPage : safePages[0];
      setDraft({ timezone: prefs?.timezone || "Asia/Kolkata", landingPage: safeLanding });
    }
  }, [open, prefs, allowedPages]);

  if (!open) return null;

  const submit = (e) => {
    e.preventDefault();
    const safeLanding = safePages.includes(draft.landingPage) ? draft.landingPage : safePages[0];
    onSave({ ...draft, landingPage: safeLanding });
    onClose();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>Dashboard preferences</h3>
          <button type="button" className="toast-close" onClick={onClose}>×</button>
        </div>
        <form onSubmit={submit}>
          <label>
            Display timezone
            <select value={draft.timezone} onChange={(e) => setDraft({ ...draft, timezone: e.target.value })}>
              {TIMEZONE_OPTIONS.map((tz) => (
                <option value={tz.value} key={tz.value}>{tz.label}</option>
              ))}
            </select>
          </label>
          <label>
            Default landing page
            <select
              value={safePages.includes(draft.landingPage) ? draft.landingPage : safePages[0]}
              onChange={(e) => setDraft({ ...draft, landingPage: e.target.value })}
            >
              {safePages.map((p) => (
                <option value={p} key={p}>{p}</option>
              ))}
            </select>
          </label>
          <div className="button-row form-actions-row">
            <button className="primary">Save preferences</button>
            <button type="button" className="secondary" onClick={onClose}>Cancel</button>
          </div>
        </form>
      </div>
    </div>
  );
}

function VoicePreviewControls({ language = "Hindi", voiceId = "", voices = [], voiceSpeed = 1.05, voicePitch = 1, onChangeSpeed, onChangePitch, session = "", notify }) {
  const [playing, setPlaying] = useState(false);
  const [loadingAudio, setLoadingAudio] = useState(false);
  const playingRef = useRef(false);
  const restartTimerRef = useRef(null);
  const audioRef = useRef(null);
  const elCacheRef = useRef({});
  const [browserVoices, setBrowserVoices] = useState(() =>
    typeof window !== "undefined" && "speechSynthesis" in window ? window.speechSynthesis.getVoices() || [] : []
  );

  useEffect(() => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    const load = () => setBrowserVoices(window.speechSynthesis.getVoices() || []);
    load();
    window.speechSynthesis.addEventListener?.("voiceschanged", load);
    return () => window.speechSynthesis.removeEventListener?.("voiceschanged", load);
  }, []);

  const selectedObj = (voices || []).find((v) => String(v.id) === String(voiceId));
  const selectedLabel = selectedObj ? selectedObj.name : "Expressive Shorts voice (Auto)";
  const isElevenLabs = Boolean(selectedObj && (selectedObj.provider === "ElevenLabs" || /^\d+$/.test(String(selectedObj.id))));

  const getVoiceProfile = () => {
    const all = browserVoices.length ? browserVoices : (typeof window !== "undefined" && window.speechSynthesis?.getVoices?.() || []);
    const isHi = String(language || "").toLowerCase() === "hindi";
    const idLow = String(voiceId || "").toLowerCase();
    const nameLow = String(selectedLabel || "").toLowerCase();
    const wantMale = /madhur|arjun|prabhat|andrew|ryan|male|en-in-m|roger|adam|josh|daniel|rishi/.test(`${idLow} ${nameLow}`);
    const wantFemale = /swara|aarti|neerja|female|en-in-f|hi-f|rachel|bella|lekha|samantha/.test(`${idLow} ${nameLow}`);

    let chosen = null;
    const nameTokens = ["swara", "madhur", "aarti", "arjun", "neerja", "prabhat", "andrew", "ryan", "lekha", "rishi", "hemant", "kalpana"];
    for (const tok of nameTokens) {
      if (nameLow.includes(tok) || idLow.includes(tok)) {
        const hit = all.find((v) => v.name.toLowerCase().includes(tok));
        if (hit) {
          chosen = hit;
          break;
        }
      }
    }

    let wantLang = isHi ? "hi" : "en-in";
    if (idLow.includes("en-gb") || nameLow.includes("uk")) wantLang = "en-gb";
    else if (idLow.includes("en-us") || nameLow.includes("us")) wantLang = "en-us";
    else if (idLow.includes("en-in") || nameLow.includes("india")) wantLang = isHi ? "hi" : "en-in";

    const langPool = all.filter((v) => v.lang?.toLowerCase().startsWith(wantLang));
    const fallbackPool = langPool.length ? langPool : all.filter((v) => v.lang?.toLowerCase().startsWith(isHi ? "hi" : "en"));

    if (!chosen && fallbackPool.length) {
      if (wantMale) {
        chosen = fallbackPool.find((v) => /male|madhur|prabhat|rishi|hemant|daniel|alex|ryan|andrew|david|mark|arjun/i.test(v.name)) || null;
      } else if (wantFemale) {
        chosen = fallbackPool.find((v) => /female|swara|neerja|lekha|kalpana|samantha|victoria|zira|aria|aarti/i.test(v.name)) || null;
      }
      if (!chosen) {
        const idx = Math.abs(Array.from(String(voiceId || selectedLabel)).reduce((a, c) => a + c.charCodeAt(0), 0)) % fallbackPool.length;
        chosen = fallbackPool[idx];
      }
    }

    // If the OS only has 1 voice for this language (common for Hindi on macOS/Chrome),
    // apply a distinct gender/character pitch offset so switching voices is audibly distinct.
    let basePitchOffset = 0;
    if (fallbackPool.length <= 1) {
      if (wantMale) basePitchOffset = idLow.includes("arjun") ? -0.16 : -0.24;
      else if (wantFemale) basePitchOffset = idLow.includes("aarti") ? 0.12 : 0.04;
    }

    return { chosen, poolCount: fallbackPool.length, basePitchOffset };
  };

  const speakNow = useCallback((spdVal, pitchVal) => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    window.speechSynthesis.cancel();
    const isHi = String(language || "").toLowerCase() === "hindi";
    const sample = isHi
      ? "नमस्ते, यह आपकी वीडियो वॉइस का लाइव प्रीव्यू है। आप यहाँ से स्पीड और पिच सेट कर सकते हैं।"
      : "Hello, this is a live voice pacing preview for your video. Adjust tempo and pitch right here.";
    const { chosen, basePitchOffset } = getVoiceProfile();
    const utter = new SpeechSynthesisUtterance(sample);
    utter.lang = chosen?.lang || (isHi ? "hi-IN" : "en-IN");
    utter.rate = Math.max(0.65, Math.min(1.6, Number(spdVal || 1.05)));
    utter.pitch = Math.max(0.5, Math.min(1.8, 1.0 + basePitchOffset + Number(pitchVal || 0) * 0.1));
    if (chosen) utter.voice = chosen;
    utter.onend = () => {
      playingRef.current = false;
      setPlaying(false);
    };
    utter.onerror = () => {
      playingRef.current = false;
      setPlaying(false);
    };
    playingRef.current = true;
    setPlaying(true);
    window.speechSynthesis.speak(utter);
  }, [language, voiceId, selectedLabel, browserVoices]);

  const stopAllAudio = useCallback(() => {
    clearTimeout(restartTimerRef.current);
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    if (audioRef.current) {
      try {
        audioRef.current.pause();
        audioRef.current.currentTime = 0;
      } catch {}
      audioRef.current = null;
    }
    playingRef.current = false;
    setPlaying(false);
  }, []);

  const playElevenLabsPreview = async () => {
    if (!session) {
      speakNow(voiceSpeed, voicePitch);
      return;
    }
    stopAllAudio();
    const cacheKey = `${voiceId}|${language}`;
    setLoadingAudio(true);
    try {
      let srcUrl = elCacheRef.current[cacheKey];
      if (!srcUrl) {
        const res = await callApi("preview_voice", { voice_id: String(voiceId), language, mode: "free" }, session);
        if (res?.audio_url) {
          srcUrl = res.audio_url;
        } else if (res?.audio_base64) {
          srcUrl = `data:${res.mime || "audio/mpeg"};base64,${res.audio_base64}`;
        } else {
          throw new Error(res?.error || "No preview audio returned.");
        }
        elCacheRef.current[cacheKey] = srcUrl;
      }
      const audio = new Audio(srcUrl);
      audio.playbackRate = Math.max(0.7, Math.min(1.5, Number(voiceSpeed || 1.05)));
      audioRef.current = audio;
      audio.onended = () => {
        playingRef.current = false;
        setPlaying(false);
        audioRef.current = null;
      };
      audio.onerror = () => {
        playingRef.current = false;
        setPlaying(false);
        audioRef.current = null;
      };
      playingRef.current = true;
      setPlaying(true);
      await audio.play();
    } catch (err) {
      notify?.(err.message || "ElevenLabs preview unavailable; using browser preview.", "error");
      speakNow(voiceSpeed, voicePitch);
    } finally {
      setLoadingAudio(false);
    }
  };

  const togglePreview = () => {
    if (playingRef.current) {
      stopAllAudio();
      return;
    }
    if (isElevenLabs && session) {
      playElevenLabsPreview();
      return;
    }
    speakNow(voiceSpeed, voicePitch);
  };

  // Live-update playback immediately when tempo, pitch, or selected voice changes while playing
  useEffect(() => {
    if (!playingRef.current) return;
    if (audioRef.current) {
      audioRef.current.playbackRate = Math.max(0.7, Math.min(1.5, Number(voiceSpeed || 1.05)));
      return;
    }
    clearTimeout(restartTimerRef.current);
    restartTimerRef.current = setTimeout(() => {
      if (playingRef.current && !audioRef.current) speakNow(voiceSpeed, voicePitch);
    }, 160);
    return () => clearTimeout(restartTimerRef.current);
  }, [voiceSpeed, voicePitch, voiceId, language, speakNow]);

  useEffect(() => {
    stopAllAudio();
  }, [voiceId, language, stopAllAudio]);

  useEffect(() => () => stopAllAudio(), [stopAllAudio]);

  const { chosen, poolCount } = getVoiceProfile();
  const pct = Math.round((Number(voiceSpeed || 1.05) - 1) * 100);
  const pctLabel = `${pct >= 0 ? "+" : ""}${pct}%`;
  const pitchNum = Number(voicePitch || 0);
  const pitchLabel = `${pitchNum >= 0 ? "+" : ""}${pitchNum}Hz`;

  return (
    <div
      className="span-two"
      style={{
        padding: "10px 12px",
        borderRadius: "10px",
        border: "1px solid var(--line, #dbe3f0)",
        background: "var(--surface-subtle, rgba(148,163,184,0.06))",
        display: "grid",
        gap: "8px",
      }}
    >
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
        <span style={{ fontSize: "0.82rem", fontWeight: 600 }}>
          Voice Tempo ({Number(voiceSpeed || 1.05).toFixed(2)}x · {pctLabel}) &amp; Pitch ({pitchLabel})
        </span>
        <button
          type="button"
          className={playing ? "danger compact-btn" : "secondary compact-btn"}
          style={{ padding: "4px 10px", fontSize: "0.78rem" }}
          disabled={loadingAudio}
          onClick={togglePreview}
        >
          {loadingAudio ? "⏳ Loading…" : playing ? "⏹ Stop Preview" : isElevenLabs ? "▶ Test ElevenLabs" : "▶ Test Voice"}
        </button>
      </div>
      <div className="two-col" style={{ gap: "10px" }}>
        <label style={{ margin: 0, fontSize: "0.78rem" }}>
          Tempo / Speed: <strong>{Number(voiceSpeed || 1.05).toFixed(2)}x</strong>
          <input
            type="range"
            min="0.85"
            max="1.25"
            step="0.05"
            value={Number(voiceSpeed || 1.05)}
            onChange={(e) => onChangeSpeed(Number(e.target.value))}
          />
        </label>
        <label style={{ margin: 0, fontSize: "0.78rem" }}>
          Pitch: <strong>{pitchLabel}</strong>
          <input
            type="range"
            min="-4"
            max="4"
            step="1"
            value={pitchNum}
            onChange={(e) => onChangePitch(Number(e.target.value))}
          />
        </label>
      </div>
      <small className="muted" style={{ fontSize: "0.73rem" }}>
        {isElevenLabs
          ? `Real ElevenLabs voice preview (0 credits · live tempo slider): ${selectedLabel}`
          : poolCount <= 1
          ? `Browser has ${poolCount || 0} ${language} voice (${chosen?.name || "system default"}) — simulated pitch preview. Final video uses exact ${selectedLabel}.`
          : `Live preview: ${chosen?.name || selectedLabel}`}
      </small>
    </div>
  );
}

function Header({
  title,
  subtitle,
  user,
  theme,
  prefs,
  remainingSec,
  isMobile = false,
  onToggleTheme,
  onRefresh,
  onLogout,
  manualRefreshing,
  onMenu,
  onOpenPasswordModal,
  onOpenPreferencesModal,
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

  const tzLabel = TIMEZONE_OPTIONS.find((t) => t.value === prefs?.timezone)?.label || "GMT+05:30 (IST)";
  const mins = Math.floor(Math.max(0, remainingSec) / 60);
  const secs = String(Math.max(0, remainingSec) % 60).padStart(2, "0");

  return (
    <header
      className="page-header"
      style={{
        flex: "0 0 auto",
        width: "100%",
        maxWidth: "none",
        margin: 0,
        padding: isMobile ? "12px 14px" : "16px 28px 14px",
        borderBottom: "1px solid var(--line, rgba(148, 163, 184, 0.24))",
        background: theme === "dark" ? "var(--bg, #0b1120)" : "var(--bg, #f4f7fb)",
        zIndex: 40,
        boxSizing: "border-box",
      }}
    >
      <div>
        <button
          type="button"
          className="menu-button"
          onClick={onMenu}
          style={{ display: isMobile ? "inline-flex" : "none", marginBottom: "6px" }}
        >
          ☰ Menu
        </button>
        <h1>{title}</h1>
        <p>{subtitle}</p>
      </div>
      <div className="header-actions">
        <LiveClockBadge timezone={prefs?.timezone} />
        <span
          className={`session-timer-pill ${remainingSec <= 120 ? "warn" : ""}`}
          title="Session auto-logout countdown (resets on activity)"
        >
          ⏱ {mins}m {secs}s
        </span>
        <button
          type="button"
          className="secondary"
          onClick={onRefresh}
          disabled={manualRefreshing}
          aria-label="Refresh"
          title="Refresh"
          style={{
            display: "inline-grid",
            placeItems: "center",
            width: "38px",
            height: "38px",
            padding: 0,
            borderRadius: "10px",
          }}
        >
          <RefreshArrowIcon spinning={manualRefreshing} />
        </button>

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
                  <small>@{user?.username || "user"} · {user?.role || "admin"}</small>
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
                  onOpenPreferencesModal();
                }}
              >
                <span className="menu-icon">🧭</span>
                <span>Preferences</span>
              </button>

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
                    <span>☀️ Light theme</span>
                    {theme === "light" && <span>✓</span>}
                  </button>
                  <button
                    type="button"
                    className={theme === "dark" ? "active" : ""}
                    onClick={() => onToggleTheme("dark")}
                  >
                    <span>🌙 Dark theme</span>
                    {theme === "dark" && <span>✓</span>}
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
  const [challengeId, setChallengeId] = useState("");
  const [otpCode, setOtpCode] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) {
      setChallengeId("");
      setOtpCode("");
      setOwn({ current_password: "", new_password: "", confirm: "" });
    }
  }, [open]);

  if (!open) return null;

  const currentUserMfaOff = readCachedUser()?.mfa_enabled === false;

  const requestOtpStep = async (e) => {
    e.preventDefault();
    if (own.new_password !== own.confirm) {
      notify("New passwords do not match.", "error");
      return;
    }
    setSaving(true);
    try {
      if (currentUserMfaOff) {
        await callApi(
          "change_own_password",
          {
            current_password: own.current_password,
            new_password: own.new_password,
            require_otp: false,
          },
          session
        );
        notify("Password updated.");
        onClose();
        return;
      }
      const res = await callApi(
        "request_password_otp",
        { current_password: own.current_password, new_password: own.new_password },
        session
      );
      setChallengeId(res.challenge_id);
      notify(`6-digit verification OTP sent via ${res.delivered_via || "your configured OTP channel"}.`);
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
          require_otp: true,
        },
        session
      );
      notify("Password updated after OTP verification. Security confirmation sent to Telegram.");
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
          <h3>{challengeId ? "Enter Telegram OTP to confirm" : "Change password (requires Telegram OTP)"}</h3>
          <button type="button" className="toast-close" onClick={onClose}>×</button>
        </div>

        {!challengeId ? (
          <>
            <p className="muted">
              Step 1 of 2: Verify your current password and choose a new password. We will send a 6-digit OTP to Telegram before applying the change.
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
                <button type="button" className="secondary" onClick={onClose}>Cancel</button>
              </div>
            </form>
          </>
        ) : (
          <>
            <p className="muted">
              Step 2 of 2: Enter the 6-digit OTP sent to your Telegram chat to finalize your password update.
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
                  {saving ? "Verifying & updating…" : "Verify OTP & Save Password"}
                </button>
                <button type="button" className="secondary" onClick={() => setChallengeId("")}>Back</button>
              </div>
            </form>
          </>
        )}
      </div>
    </div>
  );
}

function StatusPill({ status, label }) {
  const key = String(status || "unknown").toLowerCase();
  const text = label || key.replaceAll("_", " ");
  const isGreen = ["active", "uploaded", "approved", "completed"].includes(key);
  const isRed = ["deleted", "failed", "upload_failed", "rejected", "expired", "error", "blocked", "stale"].includes(key);

  const badgeStyle = isGreen
    ? { backgroundColor: "rgba(16, 185, 129, 0.18)", color: "#047857", border: "1px solid rgba(16, 185, 129, 0.42)" }
    : isRed
    ? { backgroundColor: "rgba(239, 68, 68, 0.18)", color: "#b91c1c", border: "1px solid rgba(239, 68, 68, 0.45)" }
    : { backgroundColor: "rgba(245, 158, 11, 0.22)", color: "#b45309", border: "1px solid rgba(245, 158, 11, 0.48)" };

  return (
    <span className={`status ${key}`} style={badgeStyle}>
      {text}
    </span>
  );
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

function PageStructureSkeleton({ page = "Overview" }) {
  if (page === "Generate" || page === "Schedule") {
    return (
      <div className="loading-skeleton" aria-busy="true">
        <div className="generate-layout" style={{ gap: "16px" }}>
          <div className="skeleton-card" style={{ minHeight: "380px" }} />
          <div className="skeleton-card" style={{ minHeight: "380px" }} />
        </div>
      </div>
    );
  }
  if (page === "Users & roles" || page === "Security audit") {
    return (
      <div className="loading-skeleton" aria-busy="true">
        <div className="skeleton-card" style={{ minHeight: "84px" }} />
        <div className="skeleton-card" style={{ minHeight: "320px" }} />
      </div>
    );
  }
  if (page === "Secrets" || page === "Traces & APM") {
    return (
      <div className="loading-skeleton" aria-busy="true">
        <div className="skeleton-card" style={{ minHeight: "96px" }} />
        <div className="skeleton-metrics">
          <div className="skeleton-box" />
          <div className="skeleton-box" />
          <div className="skeleton-box" />
          <div className="skeleton-box" />
        </div>
        <div className="skeleton-card" style={{ minHeight: "220px" }} />
      </div>
    );
  }
  if (page === "Analytics") {
    return (
      <div className="loading-skeleton" aria-busy="true">
        <div className="skeleton-card" style={{ minHeight: "76px" }} />
        <div className="skeleton-metrics">
          <div className="skeleton-box" />
          <div className="skeleton-box" />
          <div className="skeleton-box" />
          <div className="skeleton-box" />
        </div>
        <div className="analytics-grid" style={{ gap: "16px" }}>
          <div className="skeleton-card" style={{ minHeight: "220px" }} />
          <div className="skeleton-card" style={{ minHeight: "220px" }} />
        </div>
      </div>
    );
  }
  if (page === "History" || page === "Voice profiles") {
    return (
      <div className="loading-skeleton" aria-busy="true">
        <div className="skeleton-card" style={{ minHeight: "76px" }} />
        <div className="skeleton-metrics">
          <div className="skeleton-box" style={{ minHeight: "180px" }} />
          <div className="skeleton-box" style={{ minHeight: "180px" }} />
          <div className="skeleton-box" style={{ minHeight: "180px" }} />
          <div className="skeleton-box" style={{ minHeight: "180px" }} />
        </div>
      </div>
    );
  }
  if (page === "Customization" || page === "Manual upload") {
    return (
      <div className="loading-skeleton" aria-busy="true">
        <div className="skeleton-card" style={{ minHeight: "180px" }} />
        <div className="skeleton-card" style={{ minHeight: "220px" }} />
      </div>
    );
  }
  return (
    <div className="loading-skeleton" aria-busy="true">
      <div className="skeleton-card" />
      <div className="skeleton-metrics">
        <div className="skeleton-box" />
        <div className="skeleton-box" />
        <div className="skeleton-box" />
        <div className="skeleton-box" />
      </div>
    </div>
  );
}

function SectionSkeleton({ page = "Overview" }) {
  return <PageStructureSkeleton page={page} />;
}

function Overview({ data, jobs = [], settings, navigate, user, session, notify, reload }) {
  const [selectedRunIdx, setSelectedRunIdx] = useState(0);
  const [triggering, setTriggering] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const current = data.selection || {};
  const steps = ["Queued", "Research", "Video", "Your approval", "YouTube"];
  const progress = Math.max(0, Math.min(100, Number(data.progress || 0)));

  const sched = settings?.schedule || data.schedule || { enabled: false, time: "09:00", days: [0, 1, 2, 3, 4, 5, 6] };
  const nextRuns = getUpcomingRunsIST(sched, 2);

  const updatedAgeMs = data.updated_at || data.started_at
    ? Date.now() - new Date(data.updated_at || data.started_at).getTime()
    : 0;
  const looksStuck =
    ["queued", "running", "uploading"].includes(data.status) &&
    (Boolean(data.error) || updatedAgeMs > 12 * 60 * 1000);

  const hasLiveActiveRunItem =
    Array.isArray(data.active_runs) &&
    data.active_runs.some((r) => ["queued", "running", "approved", "uploading"].includes(r?.status));
  const isFailedState = (data.status === "failed" || looksStuck) && !hasLiveActiveRunItem;
  const isRunningNow =
    (["queued", "running", "approved", "uploading"].includes(data.status) || hasLiveActiveRunItem) && !isFailedState;

  const canCancelQueue =
    (["queued", "running", "uploading", "stale"].includes(data.status) || hasLiveActiveRunItem) &&
    user?.role !== "viewer";
  const canClearFailed =
    (isFailedState || Boolean(data.error)) && user?.role !== "viewer";

  const latestUploaded =
    data.status === "uploaded" ||
    (data.status === "idle" &&
      (data.latest_job?.status === "uploaded" ||
        data.current_job?.status === "uploaded" ||
        /uploaded to youtube/i.test(String(data.stage || ""))));

  const active = isRunningNow
    ? ["approved", "uploading"].includes(data.status)
      ? 4
      : progress >= 94
      ? 3
      : progress >= 55
      ? 2
      : progress >= 5
      ? 1
      : 0
    : data.pending > 0 || data.status === "awaiting_approval"
    ? 3
    : latestUploaded
    ? 5
    : -1;

  const displayHeadline = isRunningNow
    ? data.stage || "Video generation in progress"
    : sched?.enabled && nextRuns[0]
    ? `Next scheduled video: ${formatDate(nextRuns[0])}`
    : latestUploaded
    ? "Latest video published on YouTube"
    : data.stage || "Ready for a new video";

  const triggerScheduledNow = async () => {
    setTriggering(true);
    try {
      const res = await callApi("run_schedule_now", {}, session);
      recordTrackedRun({
        id: `sched-${Date.now()}`,
        kind: "generate",
        label: "Generating",
        title: "Scheduled video run",
        status: "running",
        stage: "Scheduled video generation started",
        progress: 10,
        started_at: new Date().toISOString(),
      });
      notify(res.message || "Scheduled video generation started now!");
      reload?.();
    } catch (e) {
      notify(e.message, "error");
    } finally {
      setTriggering(false);
    }
  };

  const cancelQueue = async () => {
    if (!confirm("Stop active GitHub runner(s) and clear the current queue?")) return;
    setCancelling(true);
    try {
      const res = await callApi("cancel_queue", {}, session);
      clearTrackedRuns();
      notify(res.message || "Queue cleared.");
      reload?.();
    } catch (e) {
      notify(e.message, "error");
    } finally {
      setCancelling(false);
    }
  };

  const clearFailedStatus = async () => {
    setCancelling(true);
    try {
      await callApi("cancel_queue", {}, session);
      notify("Status cleared.");
      reload?.();
    } catch (e) {
      notify(e.message, "error");
    } finally {
      setCancelling(false);
    }
  };

  const activeProvider = settings?.llm_provider || "groq";
  const activeModel = getModelForProvider(activeProvider, settings);

  // Helper: extract topic from stage like `MANUAL · AI FILM: kids tangling legs (20s) — GitHub runner starting`
  const parseTopicFromStage = (stageStr) => {
    const raw = String(stageStr || "").trim();
    if (!raw) return "";
    const dispatchMatch = raw.match(/^(?:ADHOC|MANUAL|SCHEDULED)(?:\s*·\s*AI FILM)?:\s*(.+?)(?:\s*\(\d+s\))?(?:\s*—.*)?$/i);
    if (dispatchMatch?.[1]) return dispatchMatch[1].trim();
    const quotedMatch = raw.match(/"([^"]{3,120})"/);
    if (quotedMatch?.[1]) return quotedMatch[1].trim();
    return "";
  };

  // Unified multi-tab active items across Superadmin (sees all studio runs & pending approvals),
  // Viewer (sees all studio runs read-only), and Operator (sees strictly their own runs & pending approvals).
  const trackedLocalRuns = readTrackedRuns();
  const activeRunItems = [];

  const isGenericWorkflowTitle = (t) =>
    /^(?:upload[-_ ]approved(?:[-_ ]video)?|upload[-_ ]video|generate[-_ ]video|daily[-_ ]news[-_ ]video|publishing[-_ ]video|active[-_ ]video[-_ ]generation|video[-_ ]job)$/i.test(
      String(t || "").trim()
    );

  if (Array.isArray(data.active_runs) && data.active_runs.length > 0) {
    for (const srvItem of data.active_runs) {
      const dupIdx = activeRunItems.findIndex(
        (existing) =>
          String(existing.id) === String(srvItem.id) ||
          (existing.kind === srvItem.kind &&
            existing.kind !== "approval" &&
            (existing.title === srvItem.title ||
              isGenericWorkflowTitle(existing.title) ||
              isGenericWorkflowTitle(srvItem.title) ||
              String(existing.id || "").startsWith("gh-") ||
              String(srvItem.id || "").startsWith("gh-")))
      );
      if (dupIdx >= 0) {
        const prev = activeRunItems[dupIdx];
        const preferNew = isGenericWorkflowTitle(prev.title) && !isGenericWorkflowTitle(srvItem.title);
        activeRunItems[dupIdx] = preferNew
          ? { ...prev, ...srvItem, progress: Math.max(Number(prev.progress || 0), Number(srvItem.progress || 0)) }
          : {
              ...srvItem,
              ...prev,
              title: !isGenericWorkflowTitle(prev.title) ? prev.title : srvItem.title,
              progress: Math.max(Number(prev.progress || 0), Number(srvItem.progress || 0)),
            };
      } else {
        activeRunItems.push({ ...srvItem });
      }
    }
  } else if (isRunningNow) {
    const isUploadState = ["approved", "uploading"].includes(data.status) || /upload|publish/i.test(String(data.stage || ""));
    const ar = data.active_run || null;
    const startedMs = data.started_at ? new Date(data.started_at).getTime() : 0;
    const cjRaw = data.current_job || null;
    // CRITICAL: Never use an older `uploaded` or `awaiting_approval` video's title inside the `Generating` tab!
    const cjMatchesThisRun =
      cjRaw &&
      (isUploadState
        ? ["approved", "uploading"].includes(cjRaw.status)
        : !["uploaded", "failed", "upload_failed", "rejected", "expired", "awaiting_approval"].includes(cjRaw.status) &&
          startedMs > 0 &&
          new Date(cjRaw.created_at || 0).getTime() >= startedMs - 5000);
    const safeCj = cjMatchesThisRun ? cjRaw : {};

    const matchingTracked = trackedLocalRuns.find((tr) => tr.kind === (isUploadState ? "upload" : "generate"));
    const parsedStageTopic = parseTopicFromStage(data.stage);
    const resolvedLiveTitle =
      ar?.title ||
      safeCj.title ||
      parsedStageTopic ||
      matchingTracked?.title ||
      data.stage ||
      (isUploadState ? "Publishing video" : "Active video generation");

    activeRunItems.push({
      id: ar?.id || safeCj.id || "live-runner",
      kind: isUploadState ? "upload" : "generate",
      label: isUploadState ? "Uploading" : "Generating",
      title: resolvedLiveTitle,
      topic: ar?.topic || safeCj.topic || (isUploadState ? "Publishing" : data.trigger || "Video generation"),
      status: data.status,
      stage: data.stage || "In progress",
      progress,
      started_at: data.started_at,
      updated_at: data.updated_at,
      narration_language: ar?.narration_language || safeCj.narration_language || matchingTracked?.narration_language || current.audio || "",
      subtitle_language: ar?.subtitle_language || safeCj.subtitle_language || matchingTracked?.subtitle_language || current.subtitles || "",
      privacy_status: ar?.privacy_status || safeCj.privacy_status || matchingTracked?.privacy_status || current.privacy || "",
      voice_label: ar?.voice_label || safeCj.voice_label || current.voice || "",
      visual_mode: ar?.visual_mode || safeCj.visual_mode || "",
      llm_provider: ar?.llm_provider || safeCj.llm_provider || activeProvider || "",
      llm_model: ar?.llm_model || safeCj.llm_model || activeModel || "",
      upload_target: ar?.upload_target || safeCj.upload_target || "",
      username: ar?.username || null,
    });
  }

  if (!isRunningNow && (data.status === "idle" || isFailedState)) {
    if (trackedLocalRuns.length > 0) clearTrackedRuns();
  }

  // Merge active DB jobs AND awaiting_approval videos as separate clickable tabs so Superadmin, Operator & Viewer
  // ALL get the clean multi-tab switcher (Generating / Uploading / Awaiting approval) without polluting each other's titles!
  for (const j of Array.isArray(jobs) ? jobs : []) {
    if (["queued", "running", "uploading", "approved", "awaiting_approval"].includes(j.status)) {
      const isUp = ["uploading", "approved"].includes(j.status);
      const isAwait = j.status === "awaiting_approval";
      const jKind = isUp ? "upload" : isAwait ? "approval" : "generate";
      const existingIdx = activeRunItems.findIndex(
        (item) =>
          String(item.id) === String(j.id) ||
          (!isAwait &&
            item.kind === jKind &&
            (item.title === j.title ||
              isGenericWorkflowTitle(item.title) ||
              String(item.id || "").startsWith("gh-") ||
              String(item.id || "").startsWith("live-")))
      );
      if (existingIdx >= 0) {
        const prevItem = activeRunItems[existingIdx];
        const realTitle = !isGenericWorkflowTitle(prevItem.title) ? prevItem.title : (j.title || prevItem.title);
        // Replace generic workflow placeholder (`Upload approved video`) with the real DB video title & metadata!
        activeRunItems[existingIdx] = {
          ...j,
          ...prevItem,
          id: j.id || prevItem.id,
          title: realTitle,
          stage: isUp ? `Uploading: ${realTitle}` : (isGenericWorkflowTitle(prevItem.title) ? (j.title || prevItem.stage) : prevItem.stage),
          progress: isUp ? Math.max(92, Number(prevItem.progress || 0)) : Number(prevItem.progress || 45),
          started_at: j.created_at || prevItem.started_at,
          username: prevItem.username || j.created_by_username || null,
          llm_model: prevItem.llm_model || j.llm_model || "",
          video_path: j.video_path || prevItem.video_path || "",
        };
      } else {
        activeRunItems.push({
          id: j.id,
          kind: jKind,
          label: isUp ? "Uploading" : isAwait ? "Awaiting approval" : "Generating",
          title: j.title || j.topic || "Video job",
          topic: j.topic || "Video job",
          status: j.status,
          stage: isUp ? `Uploading: ${j.title || "video"}` : isAwait ? "Rendered & ready for approval" : (j.title || j.status),
          progress: isUp ? 92 : isAwait ? 100 : 45,
          started_at: j.created_at,
          updated_at: j.updated_at || j.created_at,
          narration_language: j.narration_language || "",
          subtitle_language: j.subtitle_language || "",
          privacy_status: j.privacy_status || "",
          voice_label: j.voice_label || "",
          visual_mode: j.visual_mode || "",
          llm_provider: j.llm_provider || "",
          llm_model: j.llm_model || "",
          upload_target: j.upload_target || "",
          video_path: j.video_path || "",
          username: j.created_by_username || null,
        });
      }
    }
  }

  // Drop any stale `Generating` ghost (e.g. 88% GitHub VM teardown) if a finished/awaiting_approval video created during that run ALREADY exists in History (`jobs`)!
  for (let idx = activeRunItems.length - 1; idx >= 0; idx--) {
    const it = activeRunItems[idx];
    if (it.kind !== "generate") continue;
    const itStartMs = it.started_at ? new Date(it.started_at).getTime() : 0;
    const normItTitle = String(it.title || "").trim().toLowerCase();
    const finishedMatch = (Array.isArray(jobs) ? jobs : []).some((j) => {
      if (!["awaiting_approval", "approved", "uploading", "uploaded", "failed", "upload_failed"].includes(j.status)) return false;
      if (/^(?:yt-|ig-|manual-)/.test(String(j.id || ""))) return false;
      const jMs = new Date(j.created_at || 0).getTime();
      if (itStartMs > 0 && jMs >= itStartMs - 15_000) return true;
      const normJTitle = String(j.title || "").trim().toLowerCase();
      return Boolean(normItTitle && normJTitle && normItTitle === normJTitle);
    });
    if (finishedMatch) {
      activeRunItems.splice(idx, 1);
    }
  }

  // Include local tracked run if another run is currently occupying `data.status` (e.g. Uploading while Generating just dispatched < 3 min ago)
  if (isRunningNow) {
    for (const tr of trackedLocalRuns) {
      if (Date.now() - Number(tr.ts || 0) > 3 * 60_000) continue;
      if (activeRunItems.some((item) => item.kind === tr.kind)) continue;
      const alreadyInJobs = (Array.isArray(jobs) ? jobs : []).some(
        (j) => new Date(j.created_at || 0).getTime() > Number(tr.ts || 0) - 5000
      );
      if (!alreadyInJobs) {
        activeRunItems.push({
          topic: tr.kind === "upload" ? "Publishing" : "Queued generation",
          narration_language: current.audio || "",
          subtitle_language: current.subtitles || "",
          privacy_status: current.privacy || "",
          ...tr,
        });
      }
    }
  }

  const safeRunIdx = selectedRunIdx < activeRunItems.length ? selectedRunIdx : 0;
  const activeView = activeRunItems[safeRunIdx] || null;
  const showingAltRun = Boolean(activeView) && (safeRunIdx > 0 || (!isRunningNow && activeView.status === "awaiting_approval"));
  const viewingApprovalTab = activeView?.status === "awaiting_approval";
  const viewingUploadTab = Boolean(activeView) && (activeView.kind === "upload" || ["approved", "uploading"].includes(activeView.status));
  const activeViewProgress = activeView ? Math.max(0, Math.min(100, Number(activeView.progress ?? progress ?? 0))) : progress;
  const viewStepIndex = viewingApprovalTab
    ? 3
    : viewingUploadTab
    ? 4
    : activeView && activeView.kind === "generate"
    ? activeViewProgress >= 94
      ? 3
      : activeViewProgress >= 55
      ? 2
      : activeViewProgress >= 12
      ? 1
      : 0
    : active;
  const compactTopicText = (raw, maxLen = 84) => {
    const clean = String(raw || "")
      .replace(/\[(?:OVERRIDE_LOCATION|AI_FILM_MODE)[^\]]*\]/gi, "")
      .replace(/^(?:ADHOC|MANUAL|SCHEDULED)(?:\s*·\s*AI FILM)?:\s*/i, "")
      .replace(/\s+/g, " ")
      .trim();
    return clean.length > maxLen ? `${clean.slice(0, maxLen).trim()}…` : clean;
  };
  const headlineText = isFailedState && !showingAltRun
    ? data.stage && !/progress|running|queued/i.test(data.stage)
      ? compactTopicText(data.stage, 90)
      : "Video generation failed"
    : activeView && (isRunningNow || activeRunItems.length > 0)
    ? `${activeView.label}: ${compactTopicText(activeView.title, 78)}`
    : displayHeadline;

  return (
    <>
      <section className="overview-grid">
        <article className="panel status-panel">
          {activeRunItems.length > 1 && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", marginBottom: "10px" }}>
              {activeRunItems.map((item, idx) => (
                <button
                  key={item.id || idx}
                  type="button"
                  onClick={() => setSelectedRunIdx(idx)}
                  className={idx === (selectedRunIdx < activeRunItems.length ? selectedRunIdx : 0) ? "primary compact-btn" : "secondary compact-btn"}
                  style={{ padding: "4px 10px", fontSize: "0.76rem", borderRadius: "999px" }}
                >
                  {item.label}: {compactTopicText(item.title, 26)}
                </button>
              ))}
            </div>
          )}
          <div className="status-line" style={{ flexWrap: "wrap", gap: "8px" }}>
            <StatusPill
              status={
                activeView
                  ? activeView.status
                  : isRunningNow
                  ? data.status
                  : isFailedState
                  ? "failed"
                  : latestUploaded
                  ? "uploaded"
                  : "idle"
              }
              label={
                activeView
                  ? undefined
                  : isRunningNow
                  ? undefined
                  : isFailedState
                  ? looksStuck && data.status !== "failed"
                    ? "failed / stalled"
                    : "failed"
                  : sched?.enabled && !latestUploaded
                  ? "scheduled"
                  : undefined
              }
            />
            {activeView?.username && user?.role === "superadmin" && (
              <span className="pill" style={{ fontSize: "0.74rem", padding: "2px 8px", background: "rgba(37,99,235,0.10)", color: "#1d4ed8", fontWeight: 600 }}>
                by @{activeView.username}
              </span>
            )}
            {activeView?.started_at ? (
              <span>{viewingApprovalTab ? "Created" : "Started"} {formatDate(activeView.started_at)}</span>
            ) : isRunningNow && data.started_at ? (
              <span>Started {formatDate(data.started_at)}</span>
            ) : (
              data.started_at && <span>Last run {formatDate(data.updated_at || data.started_at)}</span>
            )}
          </div>
          <h3
            style={{
              margin: "6px 0 8px",
              fontSize: "1.08rem",
              fontWeight: 700,
              lineHeight: 1.35,
              wordBreak: "break-word",
            }}
          >
            {headlineText}
          </h3>
          {activeView && (isRunningNow || activeRunItems.length > 0) && (
            <details
              style={{
                marginBottom: "10px",
                padding: "7px 11px",
                borderRadius: "9px",
                border: "1px solid var(--line, #dbe3f0)",
                background: "var(--surface-subtle, rgba(148,163,184,0.06))",
                fontSize: "0.8rem",
              }}
            >
              <summary style={{ cursor: "pointer", fontWeight: 600, display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
                <span>▸ Active run details &amp; metadata ({activeView.label})</span>
                <span className="muted" style={{ fontWeight: 400, fontSize: "0.74rem" }}>Expand</span>
              </summary>
              <div style={{ marginTop: "8px", paddingTop: "8px", borderTop: "1px solid var(--line, #e2e8f0)", display: "grid", gap: "6px", lineHeight: 1.4 }}>
                <div>
                  <strong>Topic / Title:</strong>{" "}
                  <span className="muted">{activeView.title || "—"}</span>
                </div>
                {activeView.stage && activeView.stage !== activeView.title && (
                  <div>
                    <strong>Stage:</strong>{" "}
                    <span className="muted">{activeView.stage}</span>
                  </div>
                )}
                <div className="chips" style={{ marginTop: "2px" }}>
                  {activeView.topic && <span>Category: {activeView.topic}</span>}
                  {activeView.narration_language && <span>Audio: {activeView.narration_language}</span>}
                  {activeView.subtitle_language && <span>Subs: {activeView.subtitle_language}</span>}
                  {activeView.privacy_status && <span>Privacy: {activeView.privacy_status}</span>}
                  {activeView.llm_model && <span>AI: {activeView.llm_model}</span>}
                  {activeView.voice_label && <span>Voice: {activeView.voice_label}</span>}
                  {activeView.upload_target && <span>Target: {activeView.upload_target}</span>}
                </div>
              </div>
            </details>
          )}
          <p>
            {viewingApprovalTab
              ? "This video finished rendering (100%) and is waiting for your review & approval before publishing."
              : isRunningNow
              ? "Live status refreshes every 5 seconds while GitHub Actions processes your video."
              : isFailedState
              ? "The latest run did not finish normally. Review the error below or clear it to run again."
              : sched?.enabled
              ? `Automatic schedule is set for ${sched.time} IST (${(sched.days || []).map((d) => dayNames[d]).join(", ")}) using your ${formatDurationTag(settings?.duration ?? current.duration ?? 45)} default.`
              : "Automatic schedule is paused. Create a video anytime or enable daily scheduling."}
          </p>
          {isRunningNow && !viewingApprovalTab && (
            <div className="live-progress">
              <div>
                <span>{activeView ? `${activeView.label} progress` : "Overall progress"}</span>
                <strong>{activeViewProgress}%</strong>
              </div>
              <progress max="100" value={activeViewProgress} />
              <small>Last update: {formatDate(activeView?.updated_at || data.updated_at || data.started_at)}</small>
            </div>
          )}
          {isFailedState && (
            <p className="notice error">
              {data.error ||
                (looksStuck
                  ? "Run stopped or timed out without reporting completion. Check GitHub Actions logs or click Clear error."
                  : "Generation failed. Check GitHub Actions logs for details.")}
            </p>
          )}
          {data.error && !isFailedState && <p className="notice error">{data.error}</p>}
 <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: "12px", marginBottom: "6px", fontSize: "0.82rem" }}>
  <span style={{ fontWeight: 600 }}>
    {isRunningNow
      ? viewingUploadTab
        ? `Active upload: ${activeView?.stage || data.stage || "Uploading approved video…"}`
        : `Active generation: ${activeView?.stage || data.stage || "Preparing new video…"}`
      : data.pending > 0 || data.status === "awaiting_approval"
      ? `Awaiting approval: ${activeView?.title || data.current_job?.title || data.latest_job?.title || "Latest video"}`
      : latestUploaded
      ? `Last completed video: ${data.latest_job?.title || data.current_job?.title || "Latest video"}`
      : "No active generation"}
  </span>
  <span className="muted">
    {sched?.enabled && nextRuns[0] ? `Next schedule: ${formatDate(nextRuns[0])}` : ""}
  </span>
</div>


          <ol className="stage-track">
            {steps.map((label, index) => (
              <li key={label} className={index < viewStepIndex ? "done" : index === viewStepIndex ? "active" : ""}>
                <span>{index < viewStepIndex ? "✓" : index + 1}</span>
                <small>{label}</small>
              </li>
            ))}
          </ol>
          <div className="button-row">
            {user?.role !== "viewer" && (
              <button className="primary" onClick={() => navigate("Generate")}>Create video</button>
            )}
            {viewingApprovalTab && activeView?.id && user?.role !== "viewer" && (
              <>
                <button
                  type="button"
                  className="secondary"
                  onClick={async () => {
                    try {
                      const res = await callApi("approve_and_upload", { job_id: activeView.id }, session);
                      notify(res.message || "Approved! Upload started.");
                      reload?.();
                    } catch (err) {
                      notify(err.message, "error");
                    }
                  }}
                >
                  ✓ Approve &amp; Upload
                </button>
                <button type="button" className="secondary" onClick={() => openRegenerateModal(activeView)}>
                  🔄 Regenerate
                </button>
              </>
            )}
            {viewingApprovalTab && activeView?.video_path?.startsWith("http") && (
              <a className="secondary button-link" href={activeView.video_path} target="_blank" rel="noreferrer">
                Preview MP4
              </a>
            )}
            {user?.role === "superadmin" && (
              <button className="secondary" onClick={() => navigate("Schedule")}>
                {sched?.enabled ? `Scheduled · ${sched.time} IST` : "Set up schedule"}
              </button>
            )}
            {(viewingApprovalTab || (!isRunningNow && data.current_job)) && (
              <button className="secondary" onClick={() => navigate("History", "adhoc")}>View in History</button>
            )}
            {canCancelQueue && !viewingApprovalTab && (
              <button className="danger" disabled={cancelling} onClick={cancelQueue}>
                {cancelling ? "Stopping…" : "Cancel queue"}
              </button>
            )}
            {canClearFailed && (
              <button className="secondary" disabled={cancelling} onClick={clearFailedStatus}>
                {cancelling ? "Clearing…" : "Clear error"}
              </button>
            )}
          </div>
        </article>

        <article className="panel selection-card">
          <span className="section-label">CURRENT DEFAULTS</span>
          <dl>
            <div><dt>Audio</dt><dd>{current.audio || "English"}</dd></div>
            <div><dt>Subtitles</dt><dd>{current.subtitles || "Hindi"}</dd></div>
            <div><dt>Privacy</dt><dd>{current.privacy || "private"}</dd></div>
            <div><dt>AI Writer & Model</dt><dd>{activeModel}</dd></div>
            <div><dt>Voice</dt><dd>{current.voice || "Automatic"}</dd></div>
            <div><dt>Length / coverage</dt><dd>{formatDurationTag(current.duration ?? 45)} · {current.city || "Nationwide"}</dd></div>
          </dl>
          {user?.role === "superadmin" && (
            <button className="text-action" onClick={() => navigate("Customization")}>Change defaults & models</button>
          )}
        </article>
      </section>

      <article className="panel current-job schedule-overview-card">
        <div>
          <span className="section-label">SCHEDULED VIDEO AUTOMATION</span>
          <h3>
            {sched?.enabled
              ? nextRuns[0]
                ? `Upcoming run: ${formatDate(nextRuns[0])}`
                : `Scheduled at ${sched.time} IST`
              : "No automatic schedule enabled"}
          </h3>
          <p>
            {sched?.enabled ? (
              <>
                Days: <strong>{(sched.days || []).map((d) => dayNames[d]).join(", ")}</strong> ·{" "}
                <span style={{ color: "var(--green)" }}>Exact-minute scheduler active</span>
                {data.last_scheduled_run_at && (
                  <> · Last scheduled run: {formatDate(data.last_scheduled_run_at)} ({data.last_scheduled_status || "done"})</>
                )}
              </>
            ) : (
              "Turn on automatic scheduling to generate daily drafts at your preferred IST time."
            )}
          </p>
        </div>
        <div className="button-row">
          {user?.role === "superadmin" && (
            <>
              <button className="secondary compact-btn" disabled={triggering} onClick={triggerScheduledNow}>
                {triggering ? "Starting…" : "Run scheduled job now"}
              </button>
              <button className="primary compact-btn" onClick={() => navigate("Schedule")}>Configure schedule</button>
            </>
          )}
        </div>
      </article>

      <section className="metrics-grid">
        <Metric label="Completed videos" value={data.total} />
        <Metric label="Awaiting your approval" value={data.pending} />
        <Metric label="Uploaded" value={data.uploaded} />
        <Metric label="Failed / Needs attention" value={data.failed} />
      </section>

      {(data.latest_job || data.current_job) && (
        <article className="panel current-job">
          <div>
            <span className="section-label">LATEST COMPLETED VIDEO</span>
            <h3>{(data.latest_job || data.current_job).title}</h3>
            <p>{((data.latest_job || data.current_job).topic || "Video generation").slice(0, 90)} · {formatDate((data.latest_job || data.current_job).created_at)}</p>
          </div>
          <div>
            <StatusPill status={(data.latest_job || data.current_job).status} />
            <button className="text-action" onClick={() => navigate("History", "adhoc")}>View details</button>
          </div>
        </article>
      )}
    </>
  );
}

function Generate({ data, voices, session, onDone, notify, navigate }) {
  const defaults = data || emptyStore.settings;
  const providerConfig = buildProviderConfig(defaults);
  const cinematicModels = buildCinematicModels(defaults);
  const initialProvider = defaults.llm_provider || "groq";

  const [form, setForm] = useState({
    ai_film_mode: false,
    single_image: false,
    topic_mode: "auto",
    manual_topic: "",
    story_background: "",
    guidance: "",
    audio_language: defaults.audio_language || "English",
    subtitle_language: defaults.subtitle_language || "Hindi",
    privacy: defaults.privacy || "private",
    duration: parseDurationChoice(defaults.duration),
    voice_id: "",
    voice_speed: Number(defaults.voice_speed || 1.05),
    voice_pitch: Number(defaults.voice_pitch ?? 1),
    visual_mode: defaults.visual_mode || "multi_source",
    llm_provider: initialProvider,
    llm_model: getModelForProvider(initialProvider, defaults),
    cities: parseCities(defaults),
    country: defaults.country || "IN",
    allow_another_today: true,
    ai_savings_percent: Number(defaults.ai_savings_percent || 0),
    cinematic_model: defaults.cinematic_model || "free-flux-cinema",
    publish_to_youtube: defaults.publish_to_youtube !== false,
    publish_to_instagram: Boolean(defaults.publish_to_instagram),
    instagram_share_to_feed: defaults.instagram_share_to_feed !== false,
    instagram_caption: "",
  });

  const [ideaBusy, setIdeaBusy] = useState(false);
  const [ideaPreview, setIdeaPreview] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!data) return;
    const prov = data.llm_provider || "groq";
    setForm((prev) => ({
      ...prev,
      audio_language: data.audio_language || prev.audio_language,
      subtitle_language: data.subtitle_language || prev.subtitle_language,
      privacy: data.privacy || prev.privacy,
      duration: parseDurationChoice(data.duration ?? prev.duration),
      visual_mode: data.visual_mode || prev.visual_mode,
      llm_provider: prov,
      llm_model: getModelForProvider(prov, data),
      country: data.country || prev.country || "IN",
      cities: parseCities(data),
      ai_savings_percent: Number(data.ai_savings_percent ?? prev.ai_savings_percent ?? 0),
      cinematic_model: data.cinematic_model || prev.cinematic_model || "free-flux-cinema",
      publish_to_youtube: data.publish_to_youtube !== undefined ? data.publish_to_youtube !== false : prev.publish_to_youtube,
      publish_to_instagram: data.publish_to_instagram !== undefined ? Boolean(data.publish_to_instagram) : prev.publish_to_instagram,
      instagram_share_to_feed: data.instagram_share_to_feed !== undefined ? data.instagram_share_to_feed !== false : prev.instagram_share_to_feed,
    }));
  }, [data]);

  const set = (key, value) => setForm((v) => ({ ...v, [key]: value }));
  const isFilm = Boolean(form.ai_film_mode);
  const hasCustomBgText = Boolean((form.story_background || "").trim());
  // Ignore stale AI-generated previous topic in `manual_topic` if user typed a brand-new brief in `story_background`!
  const activeTopicOnly = hasCustomBgText && form.manual_topic === (ideaPreview?.topic || "")
    ? ""
    : (form.manual_topic || "").trim();
  const combinedBrief = `${activeTopicOnly} ${(form.story_background || "").trim()}`.trim();
  const bgIsGenericDailyNews = !isFilm && isGenericDailyNewsDigest(combinedBrief);
  const bgIsCreativeFiction = !isFilm && isPureCreativeFictionIntent(combinedBrief);
  const bgIsLiveSearchTopic = !isFilm && !bgIsCreativeFiction && isLiveSearchTopicIntent(combinedBrief);
  // ALWAYS disable Target cities whenever AI Film is active OR anything is typed in Custom background (never flip back on!)
  const hasBackgroundOverride = isFilm || hasCustomBgText;

  const switchTopicMode = (mode) => {
    if (mode === "auto") {
      setIdeaPreview(null);
      setForm((prev) => ({ ...prev, topic_mode: "auto", manual_topic: "" }));
    } else {
      setForm((prev) => ({ ...prev, topic_mode: "manual" }));
    }
  };

  const handleGenerateIdea = async (selectedHeadline = "") => {
    const forced = typeof selectedHeadline === "string" ? selectedHeadline.trim() : "";
    setIdeaBusy(true);

    const effectiveDuration = parseBriefDurationOverride(combinedBrief, form.duration);
    if (effectiveDuration !== form.duration) {
      setForm((prev) => ({ ...prev, duration: effectiveDuration }));
    }

    if (forced) {
      setForm((prev) => ({
        ...prev,
        topic_mode: "manual",
        manual_topic: forced.slice(0, 160),
        guidance: "Writing tailored direction…",
      }));
    }

    try {
      const rawBg = (form.story_background || "").trim();
      const rawTopic = rawBg && form.manual_topic === (ideaPreview?.topic || "")
        ? ""
        : (form.manual_topic || "").trim();
      const rawGuid = rawBg && form.guidance === (ideaPreview?.guidance || "")
        ? ""
        : (form.guidance || "").trim();
      const userSubject = forced || (rawTopic && rawBg ? `${rawTopic} — ${rawBg}` : rawBg || rawTopic);
      const pacingMandate = buildDurationPacingDirective(effectiveDuration, form.audio_language, isFilm, userSubject || rawGuid);
      const isRepeatClick = !forced && !rawBg && Boolean(ideaPreview) && (form.manual_topic || "").trim() === (ideaPreview.topic || "");

      // CRITICAL:
      // 1. Target cities stays 100% DISABLED & empty (`cities: []`) whenever Custom background has text (`hasBackgroundOverride`).
      // 2. If `admin-api` only honors user's custom topic when `story_background` OR `selected_headline` is passed (otherwise picking random RSS like "Telangana Nipah Virus"),
      //    we pass `userSubject` in BOTH `manual_topic` AND `story_background` (when non-generic-daily-news) so `admin-api` NEVER ignores your query or replaces it with random Telangana news!
      const isSpecificUserQuery = Boolean(userSubject) && !bgIsGenericDailyNews && !isRepeatClick;

      const effectiveStoryBg = (isFilm || bgIsCreativeFiction)
        ? `${userSubject || rawGuid}

${pacingMandate}`
        : isSpecificUserQuery
        ? rawBg || userSubject
        : "";

      const effectiveManualTopic = forced
        ? forced
        : bgIsGenericDailyNews || isRepeatClick
        ? ""
        : userSubject;

      const effectiveGuidanceSeed = (isFilm || bgIsCreativeFiction)
        ? (rawGuid && !isRepeatClick ? rawGuid : pacingMandate)
        : bgIsGenericDailyNews
        ? `Fetch and cover today's most important verified live news (${userSubject || "top national & global stories"}). ${pacingMandate}`
        : isSpecificUserQuery
        ? `Write ONLY about "${userSubject}" using verified current December 2026 facts and real names—NEVER substitute unrelated news headlines. ${pacingMandate}`
        : `${rawGuid && !isRepeatClick ? `${rawGuid}

` : ""}${pacingMandate}`;

      const res = await callApi(
        "generate_idea",
        {
          target: "generate",
          ai_film_mode: isFilm,
          selected_headline: forced,
          story_background: effectiveStoryBg,
          manual_topic: effectiveManualTopic,
          current_guidance: forced ? pacingMandate : effectiveGuidanceSeed,
          cities: (hasBackgroundOverride || Boolean(effectiveManualTopic)) ? [] : form.cities,
          country: form.country,
          duration: effectiveDuration === "auto" ? "auto" : Number(effectiveDuration || 45),
          duration_mode: effectiveDuration === "auto" ? "auto" : "fixed",
          require_live_search: !isFilm && !bgIsCreativeFiction,
          audio_language: form.audio_language,
          llm_provider: form.llm_provider,
          llm_model: form.llm_model,
        },
        session
      );

      const finalTopic = forced || res.topic || effectiveManualTopic || "";
      let cleanedGuidance = String(res.guidance || "");
      if (effectiveDuration !== "auto") {
        cleanedGuidance = cleanedGuidance.replace(
          /^(?:Ten|Fifteen|Twenty|Thirty|Forty-five|Sixty|\d+)-second\b/i,
          `${effectiveDuration}-second`
        );
      }
      const autoInferredSec = effectiveDuration === "auto" ? inferAutoDurationFromScript(cleanedGuidance) : 0;

      setIdeaPreview({
        ...res,
        topic: finalTopic,
        guidance: cleanedGuidance,
        inferred_seconds: autoInferredSec,
        provider: res.provider || form.llm_provider,
        model: res.model || form.llm_model,
        headlines: isFilm ? [] : res.headlines || [],
      });
      setForm((prev) => ({
        ...prev,
        duration: effectiveDuration,
        topic_mode: finalTopic ? "manual" : prev.topic_mode,
        manual_topic: finalTopic || prev.manual_topic,
        guidance: cleanedGuidance,
      }));
      const modelTag = res.model ? `${res.provider} · ${res.model}` : res.provider || form.llm_provider;
      const durToast = effectiveDuration === "auto"
        ? (autoInferredSec ? `Auto (~${autoInferredSec}s)` : "Auto (20s+)")
        : `${effectiveDuration}s`;
      notify(isFilm ? `🎬 ${durToast} AI Film prompt ready (${modelTag})!` : `✨ ${durToast} AI script ready (${modelTag})!`);
    } catch (err) {
      notify(err.message, "error");
    } finally {
      setIdeaBusy(false);
    }
  };

  const submit = async (e) => {
    e.preventDefault();
    if (!form.publish_to_youtube && !form.publish_to_instagram) {
      notify("Select at least YouTube or Instagram as a publish destination.", "error");
      return;
    }
    setBusy(true);
    try {
      const rawStoryBg = (form.story_background || "").trim();
      const cleanManualTopic = rawStoryBg && form.manual_topic === (ideaPreview?.topic || "")
        ? ""
        : (form.manual_topic || "").trim();
      const subjectCombined = cleanManualTopic && rawStoryBg
        ? `${cleanManualTopic} — ${rawStoryBg}`
        : cleanManualTopic || rawStoryBg;
      const pacingNote = buildDurationPacingDirective(form.duration, form.audio_language, isFilm, subjectCombined);

      const cleanStoryBg = (isFilm || bgIsCreativeFiction) ? rawStoryBg : "";
      const routedManualTopic = bgIsGenericDailyNews
        ? ""
        : (isFilm || bgIsCreativeFiction)
        ? cleanManualTopic
        : subjectCombined;

      const hasPromptInput =
        !bgIsGenericDailyNews &&
        (hasBackgroundOverride || Boolean(routedManualTopic) || (form.guidance || "").trim().length >= 24);

      const existingGuidance = (form.guidance || "").trim();
      const mergedGuidance = existingGuidance
        ? (existingGuidance.includes("DURATION &") ? existingGuidance : `${existingGuidance}

${pacingNote}`)
        : bgIsGenericDailyNews && rawStoryBg
        ? `Cover today's most important verified breaking news (${rawStoryBg}).

${pacingNote}`
        : routedManualTopic && bgIsLiveSearchTopic
        ? `Research live current facts and verified details for "${routedManualTopic}".

${pacingNote}`
        : pacingNote;

      const isAutoDur = form.duration === "auto" || String(form.duration) === "0";
      const payload = {
        ...form,
        single_image: Boolean(form.single_image),
        duration: isAutoDur ? "auto" : Math.max(20, Number(form.duration || 45)),
        duration_mode: isAutoDur ? "auto" : "fixed",
        require_live_search: !isFilm && !bgIsCreativeFiction,
        topic_mode: bgIsGenericDailyNews ? "auto" : hasPromptInput ? "manual" : form.topic_mode,
        manual_topic: bgIsGenericDailyNews ? "" : hasPromptInput ? routedManualTopic : "",
        story_background: cleanStoryBg,
        guidance: mergedGuidance,
        cities: (hasBackgroundOverride || hasPromptInput || Boolean(routedManualTopic)) ? [] : form.cities,
        city: (hasBackgroundOverride || hasPromptInput || Boolean(routedManualTopic)) ? "" : form.cities.join(", "),
        ai_savings_percent: isFilm ? 0 : form.ai_savings_percent,
      };
      const result = await callApi("generate", { inputs: payload }, session);
      recordTrackedRun({
        id: `gen-${Date.now()}`,
        kind: "generate",
        label: "Generating",
        title: payload.manual_topic || payload.story_background || "New video generation",
        status: "running",
        stage: `Generating: ${payload.manual_topic || payload.story_background || "New video"}`,
        progress: 12,
        started_at: new Date().toISOString(),
      });
      notify(result.message || "Generation queued in GitHub Actions.");
      onDone?.();
    } catch (err) {
      notify(err.message, "error");
    } finally {
      setBusy(false);
    }
  };

  const compatible = voices.filter((v) => v.language === form.audio_language || v.language === "Multilingual");
  const activeProviderCfg = providerConfig[form.llm_provider] || BASE_PROVIDER_CONFIG.groq;

  return (
    <form className="generate-layout" onSubmit={submit}>
      <article className="panel form-panel">
        <span className="section-label">CONTENT & AI STUDIO</span>
        <h2>{isFilm ? "Create a 100% AI Cinematic Film" : "Create an engaging Short"}</h2>

        <label
          className="check"
          style={{
            padding: "12px 14px",
            borderRadius: "12px",
            border: isFilm ? "2px solid #7c3aed" : "1px solid rgba(148,163,184,0.35)",
            background: isFilm ? "rgba(124, 58, 237, 0.09)" : "rgba(148,163,184,0.06)",
            marginBottom: "14px",
            cursor: "pointer",
          }}
        >
          <input type="checkbox" checked={isFilm} onChange={(e) => set("ai_film_mode", e.target.checked)} />
          <div>
            <strong style={{ color: isFilm ? "#6d28d9" : "inherit" }}>
              🎬 100% AI Cinematic Film Mode (Real-motion Reels / Movie Short — No slides or cards)
            </strong>
            <small className="muted" style={{ display: "block", marginTop: "2px" }}>
              Generates lifelike 9:16 cinema visuals & camera motion with your chosen narrator voice, tempo & pitch from the Output panel.
            </small>
          </div>
        </label>

        <label
          className="check"
          style={{
            padding: "10px 14px",
            borderRadius: "12px",
            border: form.single_image ? "2px solid #0284c7" : "1px solid rgba(148,163,184,0.35)",
            background: form.single_image ? "rgba(2, 132, 199, 0.08)" : "rgba(148,163,184,0.04)",
            marginBottom: "14px",
            cursor: "pointer",
          }}
        >
          <input type="checkbox" checked={Boolean(form.single_image)} onChange={(e) => set("single_image", e.target.checked)} />
          <div>
            <strong style={{ color: form.single_image ? "#0369a1" : "inherit" }}>
              🖼️ Single Best-Match Image Mode (Hold 1 uncropped HD image across the entire video)
            </strong>
            <small className="muted" style={{ display: "block", marginTop: "2px" }}>
              Leave unchecked for multi-scene visuals (1 fresh image per beat). Check only when you want a single cohesive backdrop for a story or update.
            </small>
          </div>
        </label>

        <fieldset disabled={isFilm} style={{ border: "none", padding: 0, margin: 0, opacity: isFilm ? 0.42 : 1 }}>
          <div className="segmented">
            <button type="button" className={form.topic_mode === "auto" ? "active" : ""} onClick={() => switchTopicMode("auto")}>
              ⚡ Automatic trending topic
            </button>
            <button type="button" className={form.topic_mode === "manual" ? "active" : ""} onClick={() => switchTopicMode("manual")}>
              ✍️ Custom / picked topic
            </button>
          </div>
        </fieldset>

        {(form.topic_mode === "manual" || isFilm) && (
          <label style={{ marginTop: "10px" }}>
            {isFilm ? "Film title / core subject" : "Topic or title"}
            <input
              required={!hasBackgroundOverride}
              value={form.manual_topic}
              onChange={(e) => set("manual_topic", e.target.value)}
              placeholder={isFilm ? "Example: Minimalist Matte-White Speaker at Dawn" : "Example: Twinkle Star Kids Rhyme or Pune Metro Update"}
              maxLength="160"
            />
          </label>
        )}

        <label style={{ marginTop: "10px" }}>
          {isFilm ? "Film concept / scene & mood brief (AI expands this into a full shot prompt)" : "Custom background / creative brief (kids rhyme, story, global topic — overrides cities)"}
          <textarea
            required={isFilm && !form.manual_topic.trim() && !form.guidance.trim()}
            value={form.story_background}
            onChange={(e) => set("story_background", e.target.value)}
            placeholder={
              isFilm
                ? "Describe subject, mood, lighting, action, or spoken line (e.g. Compact matte-white speaker on stone desk at dawn, slow macro pullback, warm glow)…"
                : "Enter a kids rhyme, story, product concept, or out-of-city facts. Non-news stays 100% creative (never turned into news) and ignores city filters…"
            }
            maxLength="1200"
            rows={3}
          />
        </label>

        <fieldset
          disabled={hasBackgroundOverride}
          style={{ border: "none", padding: 0, margin: "8px 0 0", opacity: hasBackgroundOverride ? 0.4 : 1 }}
        >
          <label>
            Target cities <span className="optional">{hasBackgroundOverride ? "(disabled while custom background / AI Film is active)" : `(blank covers ${form.country || "IN"} nationwide)`}</span>
            <CityMultiInput cities={form.cities} country={form.country} onChange={(next) => set("cities", next)} />
          </label>
        </fieldset>

        <div className="idea-field-block">
          {!isFilm && (
            <details
              style={{
                marginBottom: "8px",
                padding: "8px 12px",
                borderRadius: "10px",
                border: "1px solid var(--line, #dbe3f0)",
                background: "var(--surface-subtle, #f8fafc)",
                fontSize: "0.81rem",
              }}
            >
              <summary style={{ cursor: "pointer", fontWeight: 600, listStyle: "none", display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
                <span>▸ Video tone &amp; editorial rule {!form.guidance.trim() ? "(Using Customization default)" : "(Custom direction active)"}</span>
                <span className="muted" style={{ fontWeight: 400, fontSize: "0.75rem" }}>Click to view</span>
              </summary>
              <div style={{ marginTop: "8px", paddingTop: "8px", borderTop: "1px solid var(--line, #e2e8f0)", display: "flex", flexDirection: "column", gap: "8px" }}>
                <span className="muted" style={{ whiteSpace: "pre-wrap", lineHeight: 1.45 }}>
                  {(defaults.editorial_rule || "Informative, family-safe, source-backed and useful.").trim()}
                </span>
                <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                  {!form.guidance.trim() && (defaults.editorial_rule || "").trim() && (
                    <button
                      type="button"
                      className="secondary compact-btn"
                      style={{ padding: "4px 10px", fontSize: "0.76rem" }}
                      onClick={() => set("guidance", defaults.editorial_rule)}
                    >
                      Copy into script box
                    </button>
                  )}
                  {navigate && readCachedUser()?.role === "superadmin" && (
                    <button
                      type="button"
                      className="secondary compact-btn"
                      style={{ padding: "4px 10px", fontSize: "0.76rem" }}
                      onClick={() => navigate("Customization")}
                    >
                      Edit in Customization
                    </button>
                  )}
                </div>
              </div>
            </details>
          )}
          <div
            className="idea-header-row"
            style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px", flexWrap: "wrap", marginBottom: "6px" }}
          >
            <span style={{ fontWeight: 600, fontSize: "0.92rem" }}>
              {isFilm ? "Cinematic Director Prompt (camera, lighting, dialogue & SFX)" : "Script & visual direction"}
            </span>
            <button
              type="button"
              className="ai-idea-btn"
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "6px",
                padding: "7px 14px",
                fontSize: "0.82rem",
                fontWeight: 600,
                borderRadius: "999px",
                border: "1px solid rgba(37, 99, 235, 0.35)",
                background: "rgba(37, 99, 235, 0.1)",
                color: "#2563eb",
                cursor: ideaBusy ? "wait" : "pointer",
              }}
              disabled={ideaBusy}
              onClick={() => handleGenerateIdea("")}
            >
              {ideaBusy ? "✨ Writing…" : isFilm ? "🎬 Generate AI Film Prompt" : "✨ Generate AI Idea"}
            </button>
          </div>
          <textarea
            value={form.guidance}
            onChange={(e) => set("guidance", e.target.value)}
            placeholder={
              isFilm
                ? "Click '🎬 Generate AI Film Prompt' to craft a full 9:16 shot direction prompt…"
                : `Leave blank to use your Default Editorial Rule above, or click '✨ Generate AI Idea' / type custom direction…`
            }
            maxLength="6000"
            rows={6}
          />

          {ideaPreview && (
            <div
              className="ai-idea-box"
              style={{
                marginTop: "10px",
                padding: "12px 14px",
                borderRadius: "12px",
                border: "1px solid rgba(37, 99, 235, 0.25)",
                background: "rgba(37, 99, 235, 0.05)",
                display: "flex",
                flexDirection: "column",
                gap: "8px",
                position: "relative",
                zIndex: 1,
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                <small style={{ fontWeight: 600 }}>
                  ✨ Generated by: <strong>{ideaPreview.provider}</strong>
                  {ideaPreview.model ? <> · <code>{ideaPreview.model}</code></> : null}
                </small>
                <button
                  type="button"
                  style={{
                    border: "none",
                    background: "transparent",
                    color: "#2563eb",
                    fontWeight: 600,
                    fontSize: "0.8rem",
                    cursor: "pointer",
                    padding: "2px 6px",
                  }}
                  onClick={() => setIdeaPreview(null)}
                >
                  Hide
                </button>
              </div>
              {Array.isArray(ideaPreview.headlines) && ideaPreview.headlines.length > 0 && (
                <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                  <small className="muted">Or click a live headline to switch topic:</small>
                  {ideaPreview.headlines.slice(0, 4).map((hl) => (
                    <button
                      type="button"
                      key={hl}
                      disabled={ideaBusy}
                      onClick={() => handleGenerateIdea(hl)}
                      style={{
                        display: "block",
                        width: "100%",
                        textAlign: "left",
                        fontSize: "0.82rem",
                        lineHeight: 1.35,
                        padding: "8px 11px",
                        borderRadius: "8px",
                        border: "1px solid rgba(148, 163, 184, 0.38)",
                        background: "var(--surface, #ffffff)",
                        color: "inherit",
                        cursor: ideaBusy ? "wait" : "pointer",
                        whiteSpace: "normal",
                      }}
                    >
                      📰 {hl}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </article>

      <aside className="panel form-panel">
        <span className="section-label">OUTPUT</span>
        <h2>{isFilm ? "AI Film output" : "Video settings"}</h2>

        <div className="details-body two-col">
          <label>
            Audio / Dialogue language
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
            Subtitles / Captions
            <select value={form.subtitle_language} onChange={(e) => set("subtitle_language", e.target.value)}>
              <option value="Hindi">Hindi</option>
              <option value="English">English</option>
              <option value="None">None (No captions on video)</option>
            </select>
          </label>

          <label>
            AI Director / Writer
            <select
              value={form.llm_provider}
              onChange={(e) => {
                const nextProv = e.target.value;
                setForm((prev) => ({
                  ...prev,
                  llm_provider: nextProv,
                  llm_model: getModelForProvider(nextProv, defaults),
                }));
              }}
            >
              {Object.entries(providerConfig).map(([k, cfg]) => (
                <option value={k} key={k}>{cfg.label}</option>
              ))}
            </select>
          </label>

          <label>
            {activeProviderCfg.label} model
            <input
              list="generate-provider-models"
              value={form.llm_model}
              onChange={(e) => set("llm_model", e.target.value)}
            />
            <datalist id="generate-provider-models">
              {(activeProviderCfg.models || []).map((m) => (
                <option value={m.value} key={m.value}>{m.label}</option>
              ))}
            </datalist>
          </label>

          <DurationPicker
            label="Duration"
            value={form.duration}
            onChange={(val) => set("duration", val)}
          />

          <label>
            After approval
            <select value={form.privacy} onChange={(e) => set("privacy", e.target.value)}>
              <option value="private">Private</option>
              <option value="unlisted">Unlisted</option>
              <option value="public">Public</option>
            </select>
          </label>
        </div>

        <div className="two-col" style={{ margin: "12px 0" }}>
          <label className="span-two">
            {isFilm ? "🎬 Cinematic Narrator Voice" : "Voice"}
            <select value={form.voice_id} onChange={(e) => set("voice_id", e.target.value)}>
              <option value="">{isFilm ? "Auto Cinema Cast (Multi-Character Dialogue + Deep Narrator)" : "Expressive Shorts voice (Auto)"}</option>
              {compatible.map((v) => (
                <option value={v.id} key={v.id}>{v.name} · {v.provider}</option>
              ))}
            </select>
          </label>
          <VoicePreviewControls
            language={form.audio_language}
            voiceId={form.voice_id}
            voices={compatible}
            voiceSpeed={form.voice_speed}
            voicePitch={form.voice_pitch}
            onChangeSpeed={(v) => set("voice_speed", v)}
            onChangePitch={(v) => set("voice_pitch", v)}
            session={session}
            notify={notify}
          />
          <label className="span-two" style={{ opacity: isFilm ? 0.42 : 1 }}>
            Credit savings {isFilm ? "(Disabled in AI Film Mode)" : ""}: <strong>{isFilm ? 0 : form.ai_savings_percent || 0}%</strong>
            <input
              type="range"
              min="0"
              max="90"
              step="10"
              disabled={isFilm}
              value={isFilm ? 0 : form.ai_savings_percent || 0}
              onChange={(e) => set("ai_savings_percent", Number(e.target.value))}
            />
          </label>
        </div>

        {isFilm && (
          <label style={{ display: "block", marginBottom: "12px" }}>
            🎬 Cinematic Video Engine
            <select value={form.cinematic_model} onChange={(e) => set("cinematic_model", e.target.value)}>
              {cinematicModels.map((cm) => (
                <option value={cm.value} key={cm.value}>{cm.label}</option>
              ))}
            </select>
            <small className="muted">
              Prompt & dialogue are written by <strong>{activeProviderCfg.label} ({form.llm_model})</strong> with 4x auto-retry.
            </small>
          </label>
        )}

        <div
          style={{
            marginTop: "12px",
            marginBottom: "14px",
            padding: "12px",
            borderRadius: "10px",
            border: "1px solid rgba(148,163,184,0.35)",
            background: "rgba(148,163,184,0.05)",
          }}
        >
          <span className="section-label" style={{ display: "block", marginBottom: "8px" }}>
            PUBLISH DESTINATIONS (AFTER APPROVAL)
          </span>
          <div style={{ display: "flex", flexDirection: "column", gap: "4px", alignItems: "flex-start" }}>
            <label className="check" style={{ minHeight: "34px" }}>
              <input
                type="checkbox"
                checked={Boolean(form.publish_to_youtube)}
                onChange={(e) => set("publish_to_youtube", e.target.checked)}
              />
              <span>▶ YouTube Shorts</span>
            </label>
            <label className="check" style={{ minHeight: "34px" }}>
              <input
                type="checkbox"
                checked={Boolean(form.publish_to_instagram)}
                onChange={(e) => set("publish_to_instagram", e.target.checked)}
              />
              <span>📸 Instagram Professional Account (Reels)</span>
            </label>
          </div>
          {form.publish_to_instagram && (
            <div style={{ marginTop: "8px", display: "grid", gap: "8px" }}>
              <label className="check" style={{ fontSize: "0.84rem" }}>
                <input
                  type="checkbox"
                  checked={Boolean(form.instagram_share_to_feed)}
                  onChange={(e) => set("instagram_share_to_feed", e.target.checked)}
                />
                <span>Share Reel to main profile grid</span>
              </label>
              <label style={{ margin: 0, fontSize: "0.84rem" }}>
                Instagram caption override <span className="optional">(optional — defaults to title + description)</span>
                <textarea
                  rows={2}
                  maxLength={2200}
                  value={form.instagram_caption}
                  onChange={(e) => set("instagram_caption", e.target.value)}
                  placeholder="Optional Reels caption & hashtags…"
                />
              </label>
            </div>
          )}
        </div>

        <button className="primary wide" disabled={busy}>
          {busy ? "Queuing…" : isFilm ? `🎬 Generate ${formatDurationTag(form.duration)} AI Cinematic Film` : `Generate ${formatDurationTag(form.duration)} Short`}
        </button>
      </aside>
    </form>
  );
}

function ManualUpload({ session, onDone, notify }) {
  const [flow, setFlow] = useState("approval"); // "approval" (Cloudinary + Telegram approval) | "direct" (Publish immediately)
  const [form, setForm] = useState({
    title: "",
    description: "",
    privacy: "private",
    file: null,
    publish_to_youtube: true,
    publish_to_instagram: false,
    instagram_share_to_feed: true,
    instagram_caption: "",
  });
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [dragging, setDragging] = useState(false);
  const fileInputRef = useRef(null);

  const pickFile = (file) => {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith(".mp4") && file.type !== "video/mp4") {
      notify("Please select an MP4 video file.", "error");
      return;
    }
    setForm((prev) => ({
      ...prev,
      file,
      title: prev.title || file.name.replace(/\.mp4$/i, "").replace(/[_-]+/g, " ").slice(0, 120),
    }));
  };

  const uploadToCloudinary = async (file) => {
    const signed = await callApi("manual_upload_signature", {}, session);
    const body = new FormData();
    body.append("file", file);
    for (const key of ["api_key", "timestamp", "folder", "public_id", "signature"]) {
      body.append(key, String(signed[key]));
    }
    return await new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", `https://api.cloudinary.com/v1_1/${signed.cloud_name}/video/upload`);
      xhr.upload.onprogress = (event) =>
        event.lengthComputable && setProgress(Math.round((event.loaded / event.total) * 100));
      xhr.onload = () => {
        let parsed = {};
        try {
          parsed = JSON.parse(xhr.responseText || "{}");
        } catch {}
        if (xhr.status < 300) resolve(parsed);
        else reject(new Error(parsed?.error?.message || `Cloudinary upload failed (${xhr.status}).`));
      };
      xhr.onerror = () => reject(new Error("Network error while uploading to Cloudinary."));
      xhr.send(body);
    });
  };

  const submit = async (e) => {
    e.preventDefault();
    if (!form.file) {
      notify("Choose an MP4 video file first.", "error");
      return;
    }
    if (!form.publish_to_youtube && !form.publish_to_instagram) {
      notify("Select at least YouTube Shorts or Instagram Reels.", "error");
      return;
    }
    setBusy(true);
    setProgress(0);
    try {
      // Fast direct browser upload when ONLY YouTube is selected in Direct mode
      if (flow === "direct" && form.publish_to_youtube && !form.publish_to_instagram) {
        const init = await callApi(
          "manual_youtube_upload_init",
          {
            title: form.title,
            description: form.description,
            privacy: form.privacy,
            file_size: form.file.size,
          },
          session
        );
        const ytRes = await new Promise((resolve, reject) => {
          const xhr = new XMLHttpRequest();
          xhr.open("PUT", init.upload_url);
          xhr.setRequestHeader("Content-Type", "video/mp4");
          xhr.upload.onprogress = (event) =>
            event.lengthComputable && setProgress(Math.round((event.loaded / event.total) * 100));
          xhr.onload = () => {
            let parsed = {};
            try {
              parsed = JSON.parse(xhr.responseText || "{}");
            } catch {}
            if (xhr.status < 300 && parsed.id) resolve(parsed);
            else reject(new Error(parsed?.error?.message || `YouTube upload failed (${xhr.status}).`));
          };
          xhr.onerror = () => reject(new Error("Network error while uploading directly to YouTube."));
          xhr.send(form.file);
        });
        await callApi(
          "manual_youtube_upload_complete",
          {
            video_id: ytRes.id,
            title: form.title,
            description: form.description,
            privacy: form.privacy,
          },
          session
        );
        notify("Uploaded directly to YouTube and sent confirmation to Telegram!");
      } else {
        // Cloudinary upload (required for Telegram approval and/or Instagram Reels public HTTPS URL)
        const upload = await uploadToCloudinary(form.file);
        const res = await callApi(
          "manual_upload_complete",
          {
            title: form.title,
            description: form.description,
            privacy: form.privacy,
            video_url: upload.secure_url,
            public_id: upload.public_id,
            publish_to_youtube: Boolean(form.publish_to_youtube),
            publish_to_instagram: Boolean(form.publish_to_instagram),
            instagram_share_to_feed: Boolean(form.instagram_share_to_feed),
            instagram_caption: form.instagram_caption,
            skip_approval: flow === "direct",
          },
          session
        );
        notify(
          res.message ||
            (flow === "direct"
              ? "Video uploaded and direct publish started!"
              : "Video uploaded to Cloudinary and sent to Telegram for approval.")
        );
      }

      setForm({
        title: "",
        description: "",
        privacy: "private",
        file: null,
        publish_to_youtube: true,
        publish_to_instagram: false,
        instagram_share_to_feed: true,
        instagram_caption: "",
      });
      setProgress(0);
      onDone?.();
    } catch (error) {
      notify(error.message, "error");
    } finally {
      setBusy(false);
    }
  };

  const fileSizeMb = form.file ? (form.file.size / (1024 * 1024)).toFixed(1) : "";
  const destLabel =
    form.publish_to_youtube && form.publish_to_instagram
      ? "YouTube + Instagram Reels"
      : form.publish_to_instagram
      ? "Instagram Reels"
      : "YouTube";

  return (
    <section className="panel form-panel" style={{ width: "100%" }}>
      <span className="section-label">EXISTING MP4</span>
      <h2>Upload a finished video</h2>

      <div className="segmented" style={{ marginTop: "10px", marginBottom: "10px" }}>
        <button type="button" className={flow === "approval" ? "active" : ""} onClick={() => setFlow("approval")}>
          ☁️ Via Cloudinary + Telegram approval
        </button>
        <button type="button" className={flow === "direct" ? "active" : ""} onClick={() => setFlow("direct")}>
          ⚡ Direct Publish (Skip Telegram approval)
        </button>
      </div>

      <p className="muted">
        {flow === "approval"
          ? "Uploads your MP4 to Cloudinary and sends Approve / Reject buttons to Telegram before publishing to your selected platform(s)."
          : form.publish_to_instagram
          ? "Uploads via Cloudinary (required by Meta Reels API) and immediately publishes to your selected platform(s) without waiting for Telegram approval."
          : "Streams your MP4 straight to YouTube, logs it in History, and sends the live link to Telegram."}
      </p>

      <form onSubmit={submit} style={{ display: "grid", gap: "14px", marginTop: "14px" }}>
        <div
          style={{
            padding: "12px 14px",
            borderRadius: "12px",
            border: "1px solid rgba(148,163,184,0.35)",
            background: "rgba(148,163,184,0.05)",
          }}
        >
          <span className="section-label" style={{ display: "block", marginBottom: "6px" }}>
            PUBLISH DESTINATIONS
          </span>
          <div style={{ display: "flex", flexWrap: "wrap", gap: "18px", alignItems: "center" }}>
            <label className="check" style={{ minHeight: "34px" }}>
              <input
                type="checkbox"
                checked={Boolean(form.publish_to_youtube)}
                onChange={(e) => setForm({ ...form, publish_to_youtube: e.target.checked })}
              />
              <span>▶ YouTube Shorts</span>
            </label>
            <label className="check" style={{ minHeight: "34px" }}>
              <input
                type="checkbox"
                checked={Boolean(form.publish_to_instagram)}
                onChange={(e) => setForm({ ...form, publish_to_instagram: e.target.checked })}
              />
              <span>📸 Instagram Professional Account (Reels)</span>
            </label>
          </div>
          {form.publish_to_instagram && (
            <div style={{ marginTop: "8px", display: "grid", gap: "8px" }}>
              <label className="check" style={{ minHeight: "30px", fontSize: "0.85rem" }}>
                <input
                  type="checkbox"
                  checked={Boolean(form.instagram_share_to_feed)}
                  onChange={(e) => setForm({ ...form, instagram_share_to_feed: e.target.checked })}
                />
                <span>Share Reel to main profile grid</span>
              </label>
              <label style={{ margin: 0, fontSize: "0.85rem" }}>
                Instagram caption override <span className="optional">(optional — defaults to title + description)</span>
                <textarea
                  rows={2}
                  maxLength={2200}
                  value={form.instagram_caption}
                  onChange={(e) => setForm({ ...form, instagram_caption: e.target.value })}
                  placeholder="Optional Reels caption & hashtags…"
                />
              </label>
            </div>
          )}
        </div>

        <div
          className={`upload-dropzone ${dragging ? "dragging" : ""}`}
          style={{
            border: dragging ? "2px dashed #2563eb" : "2px dashed #cbd5e1",
            borderRadius: "14px",
            padding: "22px 18px",
            background: dragging ? "rgba(37,99,235,0.06)" : "var(--surface-subtle, #f8fafd)",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: "10px",
          }}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            pickFile(e.dataTransfer.files?.[0]);
          }}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept="video/mp4"
            style={{ display: "none" }}
            onChange={(e) => pickFile(e.target.files?.[0])}
          />
          {form.file ? (
            <>
              <strong style={{ fontSize: "0.96rem" }}>🎬 {form.file.name} ({fileSizeMb} MB)</strong>
              <button type="button" className="secondary compact-btn" onClick={() => fileInputRef.current?.click()}>
                Change MP4 file
              </button>
            </>
          ) : (
            <>
              <strong style={{ fontSize: "0.96rem" }}>Drag & drop your MP4 video here</strong>
              <small className="muted">Vertical 9:16 MP4 recommended for YouTube Shorts & Instagram Reels</small>
              <button type="button" className="secondary compact-btn" onClick={() => fileInputRef.current?.click()}>
                Browse MP4 file
              </button>
            </>
          )}
        </div>

        <div className="two-col">
          <label style={{ marginTop: 0 }}>
            Video title
            <input
              required
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
              placeholder="Enter a clear video title"
            />
          </label>
          <label style={{ marginTop: 0 }}>
            YouTube privacy
            <select
              disabled={!form.publish_to_youtube}
              value={form.privacy}
              onChange={(e) => setForm({ ...form, privacy: e.target.value })}
            >
              <option value="private">Private</option>
              <option value="unlisted">Unlisted</option>
              <option value="public">Public</option>
            </select>
          </label>
        </div>

        <label style={{ marginTop: 0 }}>
          Description
          <textarea
            required
            rows={4}
            value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
            placeholder="Video description and hashtags…"
          />
        </label>

        {busy && (
          <div className="live-progress" style={{ margin: 0 }}>
            <div>
              <span>
                {flow === "direct" && form.publish_to_youtube && !form.publish_to_instagram
                  ? "Uploading directly to YouTube…"
                  : "Uploading to Cloudinary…"}
              </span>
              <strong>{progress}%</strong>
            </div>
            <progress max="100" value={progress} />
          </div>
        )}

        <div className="button-row">
          <button className="primary" disabled={busy || !form.file}>
            {busy
              ? `Uploading ${progress}%…`
              : flow === "direct"
              ? `Publish directly to ${destLabel}`
              : `Upload & request Telegram approval (${destLabel})`}
          </button>
          {form.file && !busy && (
            <button type="button" className="secondary" onClick={() => setForm({ ...form, file: null })}>
              Clear file
            </button>
          )}
        </div>
      </form>
    </section>
  );
}

function History({ jobs, scheduleHistory = [], settings, user, session, reload, notify, initialTab, onConsumeTab }) {
  const validTabs = ["adhoc", "youtube", "instagram", "failed", "schedule"];
  const [tab, setTab] = useState(() => {
    if (initialTab && validTabs.includes(initialTab)) return initialTab;
    const saved = localStorage.getItem("admin_history_tab");
    return saved && validTabs.includes(saved) ? saved : "adhoc";
  });
  const [query, setQuery] = useState("");
  const [timeRange, setTimeRange] = useState("all");
  const [customStart, setCustomStart] = useState("");
  const [customEnd, setCustomEnd] = useState("");
  const [status, setStatus] = useState("all");
  const [sourceFilter, setSourceFilter] = useState("all");
  const [ytSourceFilter, setYtSourceFilter] = useState("all");
  const [igStatusFilter, setIgStatusFilter] = useState("all");
  const [igSourceFilter, setIgSourceFilter] = useState("all");

  const matchesHistoryTime = useCallback((isoStr) => {
    if (timeRange === "all") return true;
    if (!isoStr) return false;
    const ts = new Date(isoStr).getTime();
    if (!Number.isFinite(ts)) return false;
    if (timeRange === "custom") {
      const sMs = customStart ? new Date(customStart).getTime() : null;
      const eMs = customEnd ? new Date(customEnd).getTime() : null;
      if (sMs !== null && Number.isFinite(sMs) && ts < sMs) return false;
      if (eMs !== null && Number.isFinite(eMs) && ts > eMs) return false;
      return true;
    }
    const hrs = { "1h": 1, "2h": 2, "6h": 6, "12h": 12, "24h": 24, "2d": 48, "7d": 168, "30d": 720 }[timeRange];
    return hrs ? ts >= Date.now() - hrs * 3600_000 : true;
  }, [timeRange, customStart, customEnd]);
  const [working, setWorking] = useState("");
  const [syncingYt, setSyncingYt] = useState(false);
  const [showYtTokenModal, setShowYtTokenModal] = useState(false);
  const [syncingIg, setSyncingIg] = useState(false);
  const [infoJob, setInfoJob] = useState(null);
  const [igViewJob, setIgViewJob] = useState(null);
  const [igEditJob, setIgEditJob] = useState(null);

  useEffect(() => {
    if (initialTab && validTabs.includes(initialTab)) {
      setTab(initialTab);
      setStatus("all");
      localStorage.setItem("admin_history_tab", initialTab);
      onConsumeTab?.();
    }
  }, [initialTab, onConsumeTab]);

  // Auto-sync YouTube & Instagram quietly when opening History (3-minute cooldown; safe unmount tracking)
  const autoSyncedRef = useRef(false);
  const mountedRef = useRef(true);
  const reloadRef = useRef(reload);
  useEffect(() => {
    reloadRef.current = reload;
  }, [reload]);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  useEffect(() => {
    if (autoSyncedRef.current || !session || user?.role !== "superadmin" || PREVIEW) return;
    const lastTs = Number(sessionStorage.getItem("history_auto_sync_ts") || 0);
    if (Date.now() - lastTs < 3 * 60_000) return;
    autoSyncedRef.current = true;
    sessionStorage.setItem("history_auto_sync_ts", String(Date.now()));

    (async () => {
      if (mountedRef.current) {
        setSyncingYt(true);
        setSyncingIg(true);
      }
      try {
        const results = await Promise.allSettled([
          callApi("sync_youtube_channel", {}, session),
          callApi("sync_instagram_account", {}, session),
        ]);
        const changed = results.some(
          (r) => r.status === "fulfilled" && ((r.value?.imported || 0) > 0 || (r.value?.updated || 0) > 0)
        );
        if (mountedRef.current && changed) {
          await reloadRef.current?.();
        }
      } finally {
        if (mountedRef.current) {
          setSyncingYt(false);
          setSyncingIg(false);
        }
      }
    })();
  }, [session, user?.role]);

  const selectTab = (nextTab) => {
    setTab(nextTab);
    setStatus("all");
    localStorage.setItem("admin_history_tab", nextTab);
  };

  const getJobSource = (j) => {
    if (String(j.id || "").startsWith("ig-") || j.topic === "Synced from Instagram" || j.trigger_source === "instagram_sync") {
      return "instagram_sync";
    }
    if (String(j.id || "").startsWith("yt-") || j.topic === "Synced from YouTube" || j.trigger_source === "youtube_sync") {
      return "youtube_sync";
    }
    if (String(j.id || "").startsWith("manual-") || j.visual_mode === "Manual upload") {
      return "manual";
    }
    return j.trigger_source || "adhoc";
  };

  const sourceBadge = (src) => {
    if (src === "scheduled") return { label: "⏰ Scheduled", bg: "rgba(37, 99, 235, 0.14)", color: "#1d4ed8" };
    if (src === "manual") return { label: "✍️ Manual", bg: "rgba(124, 58, 237, 0.14)", color: "#6d28d9" };
    if (src === "instagram_sync") return { label: "📸 Instagram Sync", bg: "rgba(219, 39, 119, 0.14)", color: "#be185d" };
    if (src === "youtube_sync") return { label: "▶ YouTube Sync", bg: "rgba(220, 38, 38, 0.12)", color: "#b91c1c" };
    return { label: "⚡ Ad-hoc", bg: "rgba(15, 159, 110, 0.14)", color: "#0f766e" };
  };

  const failedStatuses = new Set(["failed", "upload_failed", "rejected", "expired"]);
  const failedList = jobs.filter((j) => failedStatuses.has(j.status));
  const nonFailed = jobs.filter((j) => !failedStatuses.has(j.status));

  const studioJobs = nonFailed.filter((j) => !["youtube_sync", "instagram_sync"].includes(getJobSource(j)));
  const extractYtId = (url) => {
    const m = String(url || "").match(/(?:v=|youtu\.be\/|shorts\/)([A-Za-z0-9_-]{11})/);
    return m ? m[1] : "";
  };
  const youtubeChannelJobs = (() => {
    const allYt = nonFailed.filter(
      (j) => getJobSource(j) === "youtube_sync" || (Boolean(j.youtube_url) && j.youtube_url !== "#")
    );
    const seen = new Map();
    for (const j of allYt) {
      const vid = extractYtId(j.youtube_url) || j.id;
      const existing = seen.get(vid);
      if (!existing || (getJobSource(existing) === "youtube_sync" && getJobSource(j) !== "youtube_sync")) {
        seen.set(vid, j);
      }
    }
    return [...seen.values()];
  })();
  const instagramJobs = jobs.filter(
    (j) =>
      getJobSource(j) === "instagram_sync" ||
      Boolean(j.publish_to_instagram) ||
      Boolean(j.instagram_media_id) ||
      Boolean(j.instagram_url)
  );

  const visibleStudio = studioJobs.filter(
    (j) =>
      matchesHistoryTime(j.created_at) &&
      (status === "all" || j.status === status) &&
      (sourceFilter === "all" || getJobSource(j) === sourceFilter) &&
      `${j.title || ""} ${j.topic || ""}`.toLowerCase().includes(query.toLowerCase())
  );

  const visibleYoutube = youtubeChannelJobs.filter((j) => {
    if (!matchesHistoryTime(j.created_at)) return false;
    const isExt = getJobSource(j) === "youtube_sync";
    const matchSrc =
      ytSourceFilter === "all" ||
      (ytSourceFilter === "studio" && !isExt) ||
      (ytSourceFilter === "external" && isExt);
    const matchQ = `${j.title || ""} ${j.description || ""}`.toLowerCase().includes(query.toLowerCase());
    return matchSrc && matchQ;
  });

  const visibleInstagram = instagramJobs.filter((j) => {
    if (!matchesHistoryTime(j.created_at)) return false;
    const isSync = getJobSource(j) === "instagram_sync";
    const effStatus = j.instagram_status || (j.instagram_media_id ? "published" : "pending");
    const matchStatus = igStatusFilter === "all" || effStatus === igStatusFilter;
    const matchSrc =
      igSourceFilter === "all" ||
      (igSourceFilter === "studio" && !isSync) ||
      (igSourceFilter === "sync" && isSync);
    const matchQ = `${j.title || ""} ${j.instagram_caption || ""} ${j.description || ""}`
      .toLowerCase()
      .includes(query.toLowerCase());
    return matchStatus && matchSrc && matchQ;
  });

  const visibleFailed = failedList.filter(
    (j) =>
      matchesHistoryTime(j.created_at) &&
      (status === "all" || j.status === status) &&
      `${j.title || ""} ${j.topic || ""} ${j.error || ""}`.toLowerCase().includes(query.toLowerCase())
  );

  const visibleSchedule = scheduleHistory.filter((item) => matchesHistoryTime(item.created_at));

  const testInstagramToken = async () => {
    setWorking("test_ig_token");
    try {
      const res = await callApi("test_instagram_token", {}, session);
      notify(res.message || "Instagram token checked.", res.ok ? "success" : "error");
    } catch (e) {
      notify(e.message, "error");
    } finally {
      setWorking("");
    }
  };

  const syncInstagram = async () => {
    setSyncingIg(true);
    try {
      const res = await callApi("sync_instagram_account", {}, session);
      notify(res.message || "Instagram account synced!");
      await reload();
    } catch (e) {
      notify(e.message, "error");
    } finally {
      setSyncingIg(false);
    }
  };

  const saveIgEdit = async (e) => {
    e.preventDefault();
    if (!igEditJob) return;
    setWorking(`ig_edit_${igEditJob.id}`);
    try {
      const res = await callApi(
        "update_instagram_media",
        {
          job_id: igEditJob.id,
          instagram_caption: igEditJob.instagram_caption,
          instagram_share_to_feed: igEditJob.instagram_share_to_feed,
          instagram_comment_enabled: igEditJob.instagram_comment_enabled,
        },
        session
      );
      notify(res.message || "Instagram settings updated.", res.warning ? "error" : "success");
      setIgEditJob(null);
      await reload();
    } catch (err) {
      notify(err.message, "error");
    } finally {
      setWorking("");
    }
  };

  const deleteFromInstagram = async (job, removeFromStudio = false) => {
    const isPublished = Boolean(job.instagram_media_id);
    const msg = removeFromStudio
      ? isPublished
        ? `Permanently delete "${job.title}" from BOTH Instagram AND Dashboard History?`
        : `Remove "${job.title}" from Dashboard History?`
      : isPublished
      ? `Delete "${job.title}" from your Instagram account? (Studio/YouTube record will remain.)`
      : `Remove "${job.title}" from the Instagram tab? (Your Studio/YouTube record will remain safe.)`;
    if (!confirm(msg)) return;
    setWorking(`ig_del_${job.id}`);
    try {
      const res = await callApi(
        "delete_instagram_media",
        {
          job_id: job.id,
          remove_from_studio: removeFromStudio,
          clear_from_ig_tab: !isPublished,
        },
        session
      );
      notify(res.message || "Updated Instagram list.");
      await reload();
    } catch (err) {
      notify(err.message, "error");
    } finally {
      setWorking("");
    }
  };

  const publishToInstagram = async (job) => {
    setWorking(`ig_pub_${job.id}`);
    try {
      const res = await callApi("publish_instagram", { job_id: job.id }, session);
      notify(res.message || "Publishing Reel to Instagram…");
      await reload();
    } catch (err) {
      notify(err.message, "error");
    } finally {
      setWorking("");
    }
  };

  const syncYoutube = async () => {
    setSyncingYt(true);
    try {
      const res = await callApi("sync_youtube_channel", {}, session);
      notify(res.message || "YouTube channel synced!");
      await reload();
    } catch (e) {
      notify(e.message, "error");
      if (/invalid_grant|expired|revoked|YOUTUBE_TOKEN_JSON/i.test(String(e.message || "")) && user?.role === "superadmin") {
        setShowYtTokenModal(true);
      }
    } finally {
      setSyncingYt(false);
    }
  };

  const clearAllFailed = async () => {
    if (!confirm(`Clear all ${failedList.length} failed job logs?`)) return;
    setWorking("clear_all_failed");
    try {
      const res = await callApi("clear_failed_jobs", {}, session);
      notify(res.message || "Cleared failed jobs.");
      await reload();
    } catch (e) {
      notify(e.message, "error");
    } finally {
      setWorking("");
    }
  };

  const act = async (action, job, alsoYoutube = false) => {
    if (action === "delete_job") {
      const msg = alsoYoutube
        ? `Permanently delete "${job.title}" from BOTH YouTube AND Dashboard History?`
        : `Remove "${job.title}" from Cloudinary & Dashboard History?`;
      if (!confirm(msg)) return;
    }
    setWorking(job.id + action + (alsoYoutube ? "_yt" : ""));
    try {
      const res = await callApi(action, { job_id: job.id, delete_from_youtube: alsoYoutube }, session);
      notify(res.message || "Updated.");
      await reload();
    } catch (e) {
      notify(e.message, "error");
    } finally {
      setWorking("");
    }
  };

  const isScheduleEntryActive = (item, idx) => {
    if (!item) return false;
    const activeRunStates = ["dispatched", "queued", "running", "approved", "uploading"];
    if (item.kind === "run") {
      const st = String(item.status || "").toLowerCase();
      const ageMs = Date.now() - new Date(item.created_at || 0).getTime();
      if (!item.job_id && st === "dispatched" && ageMs > 60 * 60_000) return false;
      return activeRunStates.includes(st);
    }
    const st = item.status || (idx === 0 && item.enabled ? "active" : item.enabled ? "superseded" : "disabled");
    return Boolean(settings?.schedule?.enabled) && st === "active";
  };

  const handleProtectedActiveSchedulePrompt = async (item) => {
    if (item?.kind === "run") {
      if (
        confirm(
          "This scheduled run is currently active and cannot be deleted while running.\n\nWould you like to cancel the active run now?"
        )
      ) {
        await cancelLiveRun();
      }
      return;
    }
    if (
      confirm(
        "Active scheduled configuration cannot be deleted while the daily schedule is enabled.\n\nWould you like to pause/cancel the active schedule first?"
      )
    ) {
      setWorking(item?.id || "pause_sched");
      try {
        const curSched = settings?.schedule || {};
        await callApi("save_schedule", { ...curSched, enabled: false }, session);
        notify("Active schedule paused. You can now delete old schedule logs or re-enable anytime.");
        await reload();
      } catch (err) {
        notify(err.message, "error");
      } finally {
        setWorking("");
      }
    }
  };

  const deleteScheduleLog = async (id, clearAll = false, itemObj = null, idx = -1) => {
    if (!clearAll && itemObj && isScheduleEntryActive(itemObj, idx)) {
      await handleProtectedActiveSchedulePrompt(itemObj);
      return;
    }
    if (
      clearAll &&
      !confirm("Clear past schedule logs? (Any currently active schedule or in-progress run will stay protected unless cancelled first.)")
    ) {
      return;
    }
    setWorking(clearAll ? "clear_sched" : id);
    try {
      const res = await callApi("delete_schedule_history", clearAll ? { clear_all: true } : { id }, session);
      notify(res.message || "Schedule history updated.");
      await reload();
    } catch (e) {
      if (/active|cancel|pause/i.test(String(e.message || "")) && itemObj) {
        await handleProtectedActiveSchedulePrompt(itemObj);
      } else {
        notify(e.message, "error");
      }
    } finally {
      setWorking("");
    }
  };

  const nextScheduleSlots = getUpcomingRunsIST(settings?.schedule, 2);

  const cancelLiveRun = async () => {
    if (!confirm("Stop active GitHub runner(s) and clear the current queue?")) return;
    setWorking("cancel_live");
    try {
      const res = await callApi("cancel_queue", {}, session);
      clearTrackedRuns();
      notify(res.message || "Queue cleared.");
      await reload();
    } catch (e) {
      notify(e.message, "error");
    } finally {
      setWorking("");
    }
  };

  const getJobThumbnail = (job) => {
    // Always prefer permanent YouTube CDN thumbnail first (survives Cloudinary auto-cleanup!)
    const ytId = extractYtId(job.youtube_url);
    if (ytId) return `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`;
    if (job.thumbnail_path && String(job.thumbnail_path).startsWith("http")) return job.thumbnail_path;
    const vp = String(job.video_path || "");
    if (vp.includes("res.cloudinary.com") && vp.includes("/video/upload/")) {
      return vp
        .replace("/video/upload/", "/video/upload/so_1,w_320,h_180,c_fill,q_auto/")
        .replace(/\.mp4(\?.*)?$/i, ".jpg");
    }
    return "";
  };

  const getYoutubeChip = (job, src) => {
    if (src === "instagram_sync") return null;
    if (job.youtube_url && job.youtube_url !== "#") {
      return { label: "▶ YT: published", bg: "rgba(16, 185, 129, 0.14)", color: "#047857" };
    }
    if (job.status === "uploading") {
      return { label: "▶ YT: uploading…", bg: "rgba(245, 158, 11, 0.16)", color: "#b45309" };
    }
    if (job.status === "upload_failed") {
      return { label: "▶ YT: failed", bg: "rgba(220, 38, 38, 0.14)", color: "#b91c1c" };
    }
    if (job.publish_to_youtube !== false && ["awaiting_approval", "approved", "queued", "running"].includes(job.status)) {
      return { label: "▶ YT: pending", bg: "rgba(37, 99, 235, 0.12)", color: "#1d4ed8" };
    }
    return null;
  };

  const renderVideoCard = (job) => {
    const src = getJobSource(job);
    const badge = sourceBadge(src);
    const thumbUrl = getJobThumbnail(job);
    const ytChip = getYoutubeChip(job, src);
    const thumbLink = (job.youtube_url && job.youtube_url !== "#" ? job.youtube_url : job.video_path) || "";
    return (
      <article
        className="history-row"
        key={job.id}
        style={{
          display: "grid",
          gridTemplateColumns: "124px minmax(0, 1fr) auto",
          alignItems: "center",
          gap: "16px",
        }}
      >
        <a
          href={thumbLink || undefined}
          target={thumbLink ? "_blank" : undefined}
          rel={thumbLink ? "noreferrer" : undefined}
          style={{
            width: "124px",
            height: "74px",
            borderRadius: "10px",
            overflow: "hidden",
            flexShrink: 0,
            background: "linear-gradient(135deg, #0f172a 0%, #1e3a8a 100%)",
            border: "1px solid var(--line, #e2e8f0)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            position: "relative",
            textDecoration: "none",
          }}
          title={thumbLink ? "Open video" : job.title}
        >
          {thumbUrl ? (
            <img
              src={thumbUrl}
              alt=""
              loading="lazy"
              onError={(e) => {
                const ytFallbackId = extractYtId(job.youtube_url);
                const ytThumb = ytFallbackId ? `https://i.ytimg.com/vi/${ytFallbackId}/hqdefault.jpg` : "";
                if (ytThumb && e.currentTarget.src !== ytThumb) {
                  e.currentTarget.src = ytThumb;
                } else {
                  e.currentTarget.style.display = "none";
                  if (e.currentTarget.nextSibling) e.currentTarget.nextSibling.style.display = "inline";
                }
              }}
              style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
            />
          ) : null}
          <span
            style={{
              display: thumbUrl ? "none" : "inline",
              color: "#93c5fd",
              fontSize: "1.25rem",
              fontWeight: 700,
            }}
          >
            ▶
          </span>
        </a>
        <div className="history-main">
          <div className="history-title">
            <h3>{job.title}</h3>
            {job.status === "uploaded" && job.instagram_status === "failed" ? (
              <span
                className="pill"
                style={{ background: "rgba(220, 38, 38, 0.14)", color: "#b91c1c", fontWeight: 700 }}
              >
                {job.youtube_url ? "YT Uploaded · IG Failed" : "IG Failed"}
              </span>
            ) : (
              <StatusPill status={job.status} />
            )}
            <button
  type="button"
  title="View video metadata & settings"
  aria-label="View video metadata"
  onClick={() => setInfoJob(job)}
  style={{
    display: "inline-grid",
    placeItems: "center",
    width: "24px",
    height: "24px",
    borderRadius: "50%",
    border: "1px solid var(--line, #dbe3f0)",
    background: "var(--surface-subtle, #f8fafd)",
    color: "var(--muted, #64748b)",
    padding: 0,
    flexShrink: 0,
  }}
>
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="12" cy="12" r="10" />
    <line x1="12" y1="16" x2="12" y2="12" />
    <line x1="12" y1="8" x2="12.01" y2="8" />
  </svg>
</button>


          </div>
          <p>{job.topic} · {formatDate(job.created_at)}</p>
          <div className="chips">
            <span style={{ background: badge.bg, color: badge.color, fontWeight: 700 }}>{badge.label}</span>
            {src !== "youtube_sync" && <span>{job.narration_language || "Audio"}</span>}
            {src !== "youtube_sync" && <span>Subtitles: {job.subtitle_language || "—"}</span>}
            <span>{job.privacy_status || "private"}</span>
            {job.visual_mode && <span>{job.visual_mode}</span>}
            {ytChip && (
              <span style={{ background: ytChip.bg, color: ytChip.color, fontWeight: 700 }}>
                {ytChip.label}
              </span>
            )}
            {job.instagram_status && (
              <span style={{ background: "rgba(219, 39, 119, 0.14)", color: "#be185d", fontWeight: 700 }}>
                📸 IG: {job.instagram_status}
              </span>
            )}
          </div>
          {job.instagram_error && <p className="notice error" style={{ marginTop: "8px" }}>{job.instagram_error}</p>}
          {job.error && !job.instagram_error && <p className="notice error" style={{ marginTop: "8px" }}>{job.error}</p>}
          {job.description && (() => {
            const cleanedDesc = String(job.description || "")
              .split("\n")
              .filter((ln) => !/studio\.local/i.test(ln))
              .join("\n")
              .replace(/\n{2,}Sources(?:\s*&\s*References)?:\s*$/i, "")
              .trim();
            let realSrcs = [];
            try {
              const parsedSrcs = JSON.parse(job.sources_json || "[]");
              if (Array.isArray(parsedSrcs)) {
                realSrcs = parsedSrcs.filter(
                  (s) => s?.url && /^https?:\/\//i.test(String(s.url)) && !/studio\.local/i.test(String(s.url))
                );
              }
            } catch {}
            if (!cleanedDesc && !realSrcs.length) return null;
            return (
              <details className="dropdown-details">
                <summary>{realSrcs.length > 0 ? `Description & verified sources (${realSrcs.length})` : "Description"}</summary>
                <div className="details-body">
                  {cleanedDesc && <p style={{ whiteSpace: "pre-line", margin: 0 }}>{cleanedDesc}</p>}
                  {realSrcs.length > 0 && !/Sources\s*&\s*References:/i.test(cleanedDesc) && (
                    <div style={{ marginTop: cleanedDesc ? "10px" : 0, fontSize: "0.81rem" }}>
                      <strong style={{ display: "block", marginBottom: "4px" }}>Verified Sources:</strong>
                      <ul style={{ margin: 0, paddingLeft: "18px", display: "grid", gap: "4px" }}>
                        {realSrcs.map((s, sIdx) => (
                          <li key={`${s.url}-${sIdx}`}>
                            <a href={s.url} target="_blank" rel="noreferrer" style={{ wordBreak: "break-all" }}>
                              {s.title || s.publisher || s.url}
                            </a>
                            {s.publisher && s.title && !String(s.title).toLowerCase().includes(String(s.publisher).toLowerCase())
                              ? ` (${s.publisher})`
                              : ""}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              </details>
            );
          })()}
        </div>
        <div
          className="row-actions"
          style={{
            display: "flex",
            flexWrap: "wrap",
            justifyContent: "flex-end",
            alignItems: "center",
            gap: "6px",
            maxWidth: "240px",
          }}
        >
          {!job.is_live_progress ? (
            <>
              {job.video_path && src !== "youtube_sync" && (
                <a className="secondary button-link compact-btn" href={job.video_path} target="_blank" rel="noreferrer">Preview</a>
              )}
              {job.youtube_url && job.youtube_url !== "#" && (
                <a className="secondary button-link compact-btn" href={job.youtube_url} target="_blank" rel="noreferrer">YouTube</a>
              )}
              {job.instagram_url && (
                <a className="secondary button-link compact-btn" href={job.instagram_url} target="_blank" rel="noreferrer">Instagram</a>
              )}
              {(!job.youtube_url || job.youtube_url === "#") && job.video_path?.startsWith("https://") && src !== "instagram_sync" && user?.role !== "viewer" && (
                <button
                  className="secondary compact-btn"
                  disabled={Boolean(working)}
                  onClick={() => act(job.status === "awaiting_approval" ? "approve_and_upload" : "retry_upload", job)}
                >
                  ▶ Post to YT
                </button>
              )}
              {!job.instagram_media_id && job.video_path?.startsWith("https://") && src !== "youtube_sync" && user?.role !== "viewer" && (
                <button className="secondary compact-btn" disabled={Boolean(working)} onClick={() => publishToInstagram(job)}>
                  📸 Post to IG
                </button>
              )}
              {job.status === "awaiting_approval" && user?.role !== "viewer" && (
                <button className="primary compact-btn" disabled={Boolean(working)} onClick={() => act("approve_and_upload", job)}>
                  ✓ Approve & Upload
                </button>
              )}
              {["awaiting_approval", "rejected", "failed"].includes(job.status) &&
                src !== "youtube_sync" &&
                src !== "instagram_sync" &&
                user?.role !== "viewer" && (
                  <button
                    type="button"
                    className="secondary compact-btn"
                    disabled={Boolean(working)}
                    onClick={() => openRegenerateModal(job)}
                  >
                    🔄 Regenerate
                  </button>
                )}
              {["approved", "upload_failed"].includes(job.status) && (
                <button className="primary compact-btn" disabled={Boolean(working)} onClick={() => act("retry_upload", job)}>Upload</button>
              )}
              {["awaiting_approval", "approved"].includes(job.status) && (
                <button className="secondary compact-btn" disabled={Boolean(working)} onClick={() => act("resend_approval", job)}>Resend Telegram</button>
              )}
              {job.youtube_url && job.youtube_url !== "#" && user?.role === "superadmin" && (
                <button className="danger compact-btn" disabled={Boolean(working)} onClick={() => act("delete_job", job, true)}>
                  Delete + YouTube
                </button>
              )}
              <button className="secondary compact-btn" disabled={Boolean(working)} onClick={() => act("delete_job", job, false)}>
                Delete from Studio
              </button>
            </>
          ) : user?.role !== "viewer" ? (
            <button
              type="button"
              className="danger compact-btn"
              disabled={working === "cancel_live"}
              onClick={cancelLiveRun}
            >
              {working === "cancel_live" ? "Stopping…" : "Stop run"}
            </button>
          ) : (
            <span className="muted" style={{ fontSize: "0.82rem", fontWeight: 600 }}>⏳ Rendering…</span>
          )}
        </div>

      </article>
    );
  };

  return (
    <section className="panel history-panel">
      <div className="panel-heading" style={{ alignItems: "center", marginBottom: "12px", flexWrap: "wrap", gap: "10px" }}>
        <div className="lm-tabs" style={{ marginBottom: 0 }}>
          <button type="button" className={tab === "adhoc" ? "active" : ""} onClick={() => selectTab("adhoc")}>
            Studio videos ({studioJobs.length})
          </button>
          <button type="button" className={tab === "youtube" ? "active" : ""} onClick={() => selectTab("youtube")}>
            YouTube channel ({youtubeChannelJobs.length})
          </button>
          <button type="button" className={tab === "instagram" ? "active" : ""} onClick={() => selectTab("instagram")}>
            Instagram ({instagramJobs.length})
          </button>
          <button type="button" className={tab === "failed" ? "active" : ""} onClick={() => selectTab("failed")}>
            Failed jobs ({failedList.length})
          </button>
          <button type="button" className={tab === "schedule" ? "active" : ""} onClick={() => selectTab("schedule")}>
            Schedule history ({scheduleHistory.length})
          </button>
        </div>

        <div className="button-row">
          {user?.role === "operator" && (
            <span className="pill" style={{ background: "rgba(37,99,235,0.1)", color: "#1d4ed8", fontWeight: 600 }}>
              🔒 Personal workspace (@{user.username})
            </span>
          )}
          {user?.role === "superadmin" && (
            <button
              type="button"
              className="secondary compact-btn"
              disabled={working === "cleanup_cloudinary"}
              title="Delete all stale/orphaned videos, thumbnails & empty folders from Cloudinary"
              onClick={async () => {
                setWorking("cleanup_cloudinary");
                try {
                  const res = await callApi("cleanup_cloudinary", {}, session);
                  notify(res.message || "Cleaned stale videos & thumbnails from Cloudinary!");
                  await reload();
                } catch (e) {
                  notify(e.message, "error");
                } finally {
                  setWorking("");
                }
              }}
            >
              {working === "cleanup_cloudinary" ? "Cleaning…" : "🧹 Clean Cloudinary"}
            </button>
          )}
          {tab === "youtube" && user?.role === "superadmin" && (
            <>
              <button type="button" className="primary compact-btn" onClick={() => setShowYtTokenModal(true)}>
                🔑 Refresh YT Token
              </button>
              <button type="button" className="secondary compact-btn" disabled={syncingYt} onClick={syncYoutube}>
                {syncingYt ? "Syncing YouTube…" : "↻ Sync YouTube Channel"}
              </button>
            </>
          )}
          {tab === "instagram" && user?.role === "superadmin" && (
            <>
              <button
                type="button"
                className="secondary compact-btn"
                disabled={working === "test_ig_token"}
                onClick={testInstagramToken}
              >
                {working === "test_ig_token" ? "Checking Token…" : "🔍 Test IG Token"}
              </button>
              <button type="button" className="secondary compact-btn" disabled={syncingIg} onClick={syncInstagram}>
                {syncingIg ? "Syncing Instagram…" : "↻ Sync Instagram Account"}
              </button>
            </>
          )}
          {tab === "failed" && failedList.length > 0 && user?.role === "superadmin" && (
            <button type="button" className="danger compact-btn" disabled={Boolean(working)} onClick={clearAllFailed}>
              {working === "clear_all_failed" ? "Clearing…" : `Clear all failed (${failedList.length})`}
            </button>
          )}
        </div>
      </div>

      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "8px",
          padding: "9px 12px",
          marginBottom: "12px",
          borderRadius: "11px",
          border: "1px solid var(--line, #e2e8f0)",
          background: "var(--surface-subtle, rgba(148,163,184,0.06))",
        }}
      >
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "5px" }}>
          <span style={{ fontSize: "0.78rem", fontWeight: 700, color: "var(--muted, #64748b)", marginRight: "4px" }}>
            ⏱ Time window:
          </span>
          {[
            ["all", "All"],
            ["1h", "Last 1h"],
            ["2h", "Last 2h"],
            ["6h", "Last 6h"],
            ["12h", "Last 12h"],
            ["24h", "Last 24h"],
            ["2d", "2d"],
            ["7d", "7d"],
            ["30d", "30d"],
            ["custom", "Custom"],
          ].map(([k, lbl]) => {
            const act = timeRange === k;
            return (
              <button
                key={k}
                type="button"
                onClick={() => setTimeRange(k)}
                style={{
                  padding: "4px 10px",
                  minHeight: "28px",
                  borderRadius: "999px",
                  fontSize: "0.76rem",
                  fontWeight: 600,
                  cursor: "pointer",
                  border: act ? "1px solid #2563eb" : "1px solid var(--line, #cbd5e1)",
                  background: act ? "rgba(37, 99, 235, 0.14)" : "var(--surface, transparent)",
                  color: act ? "#1d4ed8" : "inherit",
                  boxShadow: "none",
                }}
              >
                {lbl}
              </button>
            );
          })}
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px" }}>
          <select
            value={timeRange}
            onChange={(e) => setTimeRange(e.target.value)}
            aria-label="History time window"
            style={{ height: "34px", fontSize: "0.81rem", padding: "4px 10px", borderRadius: "8px" }}
          >
            <option value="all">All time</option>
            <option value="1h">Last 1 hour</option>
            <option value="2h">Last 2 hours</option>
            <option value="6h">Last 6 hours</option>
            <option value="12h">Last 12 hours</option>
            <option value="24h">Last 24 hours</option>
            <option value="2d">2 days (48h)</option>
            <option value="7d">Last 7 days</option>
            <option value="30d">Month (30 days)</option>
            <option value="custom">Custom date &amp; time</option>
          </select>
          {timeRange === "custom" && (
            <>
              <input
                type="datetime-local"
                value={customStart}
                onChange={(e) => setCustomStart(e.target.value)}
                aria-label="From date and time"
                style={{ height: "34px", fontSize: "0.8rem", padding: "4px 8px", borderRadius: "8px" }}
              />
              <span className="muted" style={{ fontSize: "0.78rem" }}>to</span>
              <input
                type="datetime-local"
                value={customEnd}
                onChange={(e) => setCustomEnd(e.target.value)}
                aria-label="To date and time"
                style={{ height: "34px", fontSize: "0.8rem", padding: "4px 8px", borderRadius: "8px" }}
              />
            </>
          )}
          {timeRange !== "all" && (
            <button
              type="button"
              className="secondary compact-btn"
              onClick={() => {
                setTimeRange("all");
                setCustomStart("");
                setCustomEnd("");
              }}
            >
              Reset
            </button>
          )}
        </div>
      </div>

      {tab === "adhoc" ? (
        <>
          <div className="toolbar">
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search Studio-generated videos…" />
            <select value={sourceFilter} onChange={(e) => setSourceFilter(e.target.value)}>
              <option value="all">All Studio modes</option>
              <option value="adhoc">⚡ Ad-hoc (Auto topic)</option>
              <option value="manual">✍️ Manual (Picked / Uploaded)</option>
              <option value="scheduled">⏰ Scheduled</option>
            </select>
            <select value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="all">All statuses</option>
              <option value="awaiting_approval">Awaiting approval</option>
              <option value="approved">Approved</option>
              <option value="uploading">Uploading</option>
              <option value="uploaded">Uploaded / Live on YouTube</option>
            </select>
          </div>
          <div className="history-list">
            {visibleStudio.map(renderVideoCard)}
            {!visibleStudio.length && (
              <div className="empty-state">
                <h3>No Studio videos match</h3>
                <p>Videos created via Ad-hoc, Manual, or Scheduled runs appear here separately from external YouTube uploads.</p>
              </div>
            )}
          </div>
        </>
      ) : tab === "youtube" ? (
        <>
          <div className="toolbar">
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search all YouTube channel videos (Studio + external)…" />
            <select value={ytSourceFilter} onChange={(e) => setYtSourceFilter(e.target.value)}>
              <option value="all">All YouTube videos</option>
              <option value="studio">✨ Created in Studio</option>
              <option value="external">▶ Synced from YouTube</option>
            </select>
          </div>
          <div className="history-list">
            {visibleYoutube.map(renderVideoCard)}
            {!visibleYoutube.length && (
              <div className="empty-state">
                <h3>No external YouTube videos</h3>
                <p>Click "↻ Sync YouTube Channel" above to import videos published on your YouTube channel outside Studio.</p>
              </div>
            )}
          </div>
        </>
      ) : tab === "instagram" ? (
        <>
          <div className="toolbar">
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search Instagram Reels & posts…" />
            <select value={igSourceFilter} onChange={(e) => setIgSourceFilter(e.target.value)}>
              <option value="all">All Instagram sources</option>
              <option value="studio">✨ Created in Studio</option>
              <option value="sync">📸 Synced from Instagram</option>
            </select>
            <select value={igStatusFilter} onChange={(e) => setIgStatusFilter(e.target.value)}>
              <option value="all">All IG statuses</option>
              <option value="published">Published</option>
              <option value="pending">Pending</option>
              <option value="failed">Failed</option>
              <option value="deleted">Deleted</option>
            </select>
          </div>
          <div className="history-list">
            {visibleInstagram.map((job) => {
              const isPublished = Boolean(job.instagram_media_id);
              const isSync = getJobSource(job) === "instagram_sync";
              return (
                <article className="history-row" key={job.id}>
                  <div className="history-main">
                    <div className="history-title">
                      <h3>{job.title}</h3>
                      <StatusPill
                        status={
                          job.instagram_status === "published"
                            ? "uploaded"
                            : job.instagram_status === "failed" || job.instagram_status === "deleted"
                            ? "failed"
                            : "paused"
                        }
                        label={`IG · ${job.instagram_status || (isPublished ? "published" : "pending")}`}
                      />
                    </div>
                    <p>
                      {isSync ? "📸 Synced from Instagram" : "✨ Created in Studio"} · {formatDate(job.created_at)}
                    </p>
                    <div className="chips">
                      <span>Comments: {job.instagram_comment_enabled !== false ? "Enabled" : "Disabled"}</span>
                      <span>Feed grid: {job.instagram_share_to_feed !== false ? "Yes" : "Reels only"}</span>
                      {job.instagram_media_id && <span>ID: {job.instagram_media_id}</span>}
                    </div>
                    {job.instagram_error && <p className="notice error">{job.instagram_error}</p>}
                  </div>
                  <div
          className="row-actions"
          style={{
            display: "flex",
            flexWrap: "wrap",
            justifyContent: "flex-end",
            alignItems: "center",
            gap: "6px",
            maxWidth: "240px",
          }}
        >
                    <button type="button" className="secondary compact-btn" onClick={() => setIgViewJob(job)}>
                      View
                    </button>
                    {user?.role !== "viewer" && (
                      <button
                        type="button"
                        className="secondary compact-btn"
                        onClick={() =>
                          setIgEditJob({
                            id: job.id,
                            title: job.title,
                            isPublished,
                            instagram_url: job.instagram_url,
                            instagram_caption:
                              job.instagram_caption ||
                              String(job.description || "")
                                .split("\n")
                                .filter((ln) => !/studio\.local/i.test(ln))
                                .join("\n")
                                .replace(/\n{2,}Sources(?:\s*&\s*References)?:\s*$/i, "")
                                .trim() ||
                              job.title ||
                              "",
                            instagram_share_to_feed: job.instagram_share_to_feed !== false,
                            instagram_comment_enabled: job.instagram_comment_enabled !== false,
                          })
                        }
                      >
                        Edit
                      </button>
                    )}
                    {job.instagram_url && (
                      <a className="secondary button-link compact-btn" href={job.instagram_url} target="_blank" rel="noreferrer">
                        Open IG ↗
                      </a>
                    )}
                    {!isPublished && job.video_path?.startsWith("https://") && user?.role !== "viewer" && (
                      <button
                        type="button"
                        className="primary compact-btn"
                        disabled={Boolean(working)}
                        onClick={() => publishToInstagram(job)}
                      >
                        {job.instagram_status === "failed" ? "Retry IG" : "Publish to IG"}
                      </button>
                    )}
                    {(user?.role === "superadmin" || (!isPublished && user?.role === "operator")) && (
                      <button
                        type="button"
                        className="danger compact-btn"
                        disabled={Boolean(working)}
                        onClick={() => deleteFromInstagram(job, isSync)}
                      >
                        {isPublished ? "Delete from IG" : "Remove"}
                      </button>
                    )}
                  </div>
                </article>
              );
            })}
            {!visibleInstagram.length && (
              <div className="empty-state">
                <h3>No Instagram videos yet</h3>
                <p>Select Instagram when generating a video, or click "↻ Sync Instagram Account" above to import your Reels.</p>
              </div>
            )}
          </div>
        </>
      ) : tab === "failed" ? (
        <>
          <div className="toolbar">
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search failed jobs by title, topic, or error…" />
            <select value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="all">All failed statuses</option>
              <option value="failed">Failed</option>
              <option value="upload_failed">Upload failed</option>
              <option value="rejected">Rejected</option>
              <option value="expired">Expired</option>
            </select>
          </div>
          <div className="history-list">
            {visibleFailed.map((job) => {
                const badge = sourceBadge(getJobSource(job));
                return (
                  <article className="history-row" key={job.id}>
                    <div className="history-main">
                      <div className="history-title">
                        <h3>{job.title || "Untitled failed job"}</h3>
                        <StatusPill status={job.status} />
                        <button
  type="button"
  title="View video metadata & settings"
  aria-label="View video metadata"
  onClick={() => setInfoJob(job)}
  style={{
    display: "inline-grid",
    placeItems: "center",
    width: "24px",
    height: "24px",
    borderRadius: "50%",
    border: "1px solid var(--line, #dbe3f0)",
    background: "var(--surface-subtle, #f8fafd)",
    color: "var(--muted, #64748b)",
    padding: 0,
    flexShrink: 0,
  }}
>
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="12" cy="12" r="10" />
    <line x1="12" y1="16" x2="12" y2="12" />
    <line x1="12" y1="8" x2="12.01" y2="8" />
  </svg>
</button>

                      </div>
                      <p>
                        <strong style={{ color: badge.color }}>{badge.label}</strong> · {job.topic || "Video generation"} · {formatDate(job.created_at)}
                      </p>
                      {job.error && <p className="notice error">{job.error}</p>}
                    </div>
                    <div
          className="row-actions"
          style={{
            display: "flex",
            flexWrap: "wrap",
            justifyContent: "flex-end",
            alignItems: "center",
            gap: "6px",
            maxWidth: "240px",
          }}
        >
                      {job.status === "upload_failed" && (
                        <button className="primary compact-btn" disabled={Boolean(working)} onClick={() => act("retry_upload", job)}>Retry upload</button>
                      )}
                      {["failed", "rejected", "expired"].includes(job.status) && user?.role !== "viewer" && (
                        <button type="button" className="secondary compact-btn" disabled={Boolean(working)} onClick={() => openRegenerateModal(job)}>
                          🔄 Regenerate
                        </button>
                      )}
                      <button className="danger compact-btn" disabled={Boolean(working)} onClick={() => act("delete_job", job, false)}>Delete</button>
                    </div>
                  </article>
                );
              })}
            {!visibleFailed.length && (
              <div className="empty-state">
                <h3>No failed jobs</h3>
                <p>Failed, rejected, or expired runs will appear here.</p>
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
                {settings?.schedule?.enabled
                  ? `Scheduled daily at ${settings?.schedule?.time || "09:00"} IST`
                  : "Automatic schedule is paused"}
              </h3>
              <p className="muted">
                {settings?.schedule?.enabled && nextScheduleSlots[0] ? `Next automatic run: ${formatDate(nextScheduleSlots[0])} · ` : ""}
                Days: {(settings?.schedule?.days || [0, 1, 2, 3, 4, 5, 6]).map((d) => dayNames[d]).join(", ")} ·{" "}
                {settings?.schedule?.audio_language || settings?.audio_language || "English"} audio /{" "}
                {settings?.schedule?.subtitle_language || settings?.subtitle_language || "Hindi"} subs ·{" "}
                {formatDurationTag(settings?.schedule?.duration ?? settings?.duration ?? 45)} · Coverage:{" "}
                {formatCitySummary(parseCities(settings), settings?.country)}
              </p>
            </div>
            <StatusPill
              status={settings?.schedule?.enabled ? "active" : "paused"}
              label={settings?.schedule?.enabled ? "Active" : "Paused"}
            />
          </div>

          <div className="panel-heading" style={{ alignItems: "center", marginBottom: "10px" }}>
            <h3 className="sub-heading" style={{ margin: 0 }}>Scheduled runs & configuration log</h3>
            {user?.role === "superadmin" && scheduleHistory.length > 0 && (
              <button type="button" className="danger compact-btn" disabled={Boolean(working)} onClick={() => deleteScheduleLog("", true)}>
                Clear all logs
              </button>
            )}
          </div>

          {visibleSchedule.length ? (
            <div className="table-scroll">
              <table className="lm-table">
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Type / By</th>
                    <th>Status</th>
                    <th>Slot (IST)</th>
                    <th>Days</th>
                    <th>Outcome / Details</th>
                    {user?.role === "superadmin" && <th>Action</th>}
                  </tr>
                </thead>
                <tbody>
                  {visibleSchedule.map((item, idx) => {
                    const isRun = item.kind === "run";
                    const st = item.status || (idx === 0 && item.enabled ? "active" : item.enabled ? "superseded" : "disabled");
                    const pillKind = isRun
                      ? ["failed", "upload_failed", "rejected", "expired"].includes(st)
                        ? "failed"
                        : ["uploaded", "awaiting_approval", "approved"].includes(st)
                        ? "uploaded"
                        : "running"
                      : st === "active"
                      ? "active"
                      : "paused";
                    const pillLabel = isRun
                      ? `Run · ${String(st).replaceAll("_", " ")}`
                      : st === "active"
                      ? "Active Schedule"
                      : st === "disabled"
                      ? "Disabled"
                      : "Superseded (Replaced)";

                    return (
                      <tr key={item.id || idx} style={{ opacity: !isRun && st === "superseded" ? 0.68 : 1 }}>
                        <td>{formatDate(item.created_at)}</td>
                        <td>{isRun ? "⏰ Auto Scheduler" : `@${item.username || "superadmin"}`}</td>
                        <td><StatusPill status={pillKind} label={pillLabel} /></td>
                        <td>{item.time || "09:00"}</td>
                        <td>{(item.days || []).map((d) => dayNames[d]).join(", ") || "All days"}</td>
                        <td>
                          {isRun && item.job_title ? (
                            <strong>Generated: {item.job_title}</strong>
                          ) : (
                            <span style={{ color: st === "superseded" ? "var(--muted)" : "var(--green)", fontWeight: 600 }}>
                              {st === "superseded" ? `Replaced by newer schedule (${item.note || "Old config"})` : item.note || "Synced"}
                            </span>
                          )}
                        </td>
                        {user?.role === "superadmin" && (
                          <td>
                            {item.id && (
                              <button
                                type="button"
                                className={isScheduleEntryActive(item, idx) ? "secondary compact-btn" : "danger compact-btn"}
                                title={isScheduleEntryActive(item, idx) ? "Active schedule/run — click to cancel or pause first" : "Delete log entry"}
                                disabled={Boolean(working)}
                                onClick={() => deleteScheduleLog(item.id, false, item, idx)}
                              >
                                {isScheduleEntryActive(item, idx) ? "Cancel / Pause" : "Delete"}
                              </button>
                            )}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="muted">No schedule updates or runs recorded yet.</p>
          )}
        </div>
      )}

      <div
        style={{
          marginTop: "16px",
          paddingTop: "12px",
          borderTop: "1px solid var(--line, #e2e8f0)",
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: "8px",
          fontSize: "0.8rem",
          color: "var(--muted, #64748b)",
        }}
      >
        <span>
          {tab === "adhoc"
            ? `Showing ${visibleStudio.length} of ${studioJobs.length} Studio videos`
            : tab === "youtube"
            ? `Showing ${visibleYoutube.length} of ${youtubeChannelJobs.length} YouTube channel videos`
            : tab === "instagram"
            ? `Showing ${visibleInstagram.length} of ${instagramJobs.length} Instagram Reels & posts`
            : tab === "failed"
            ? `Showing ${visibleFailed.length} of ${failedList.length} failed job log(s)`
            : `Showing ${visibleSchedule.length} of ${scheduleHistory.length} schedule event(s)`}
        </span>
        <span>@arshadMediaStudio · History</span>
      </div>

      <YoutubeTokenRefreshModal
        open={showYtTokenModal}
        onClose={() => setShowYtTokenModal(false)}
        session={session}
        notify={notify}
        onSaved={syncYoutube}
      />

      {infoJob && (
        <div className="modal-backdrop" onClick={() => setInfoJob(null)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>Video metadata & settings</h3>
              <button type="button" className="toast-close" onClick={() => setInfoJob(null)}>×</button>
            </div>
            <p style={{ fontWeight: 600, marginBottom: "12px" }}>{infoJob.title}</p>
            <div className="selection-card">
              <dl>
                <div><dt>Job ID</dt><dd><code>{infoJob.id}</code></dd></div>
                <div><dt>Status</dt><dd>{infoJob.status}</dd></div>
                <div><dt>Trigger Source</dt><dd>{getJobSource(infoJob)}</dd></div>
                <div><dt>Created</dt><dd>{formatDate(infoJob.created_at)}</dd></div>
                <div><dt>AI Director</dt><dd>{infoJob.llm_provider || "—"}</dd></div>
                <div><dt>AI Model</dt><dd>{infoJob.llm_model || "—"}</dd></div>
                <div><dt>Publish Targets</dt><dd>{infoJob.upload_target || "—"}</dd></div>
                <div><dt>Video Engine</dt><dd>{infoJob.cinematic_model || infoJob.visual_mode || "—"}</dd></div>
                <div><dt>Audio Language</dt><dd>{infoJob.narration_language || "—"}</dd></div>
                <div><dt>Subtitles</dt><dd>{infoJob.subtitle_language || "—"}</dd></div>
                <div><dt>Voice Profile</dt><dd>{infoJob.voice_label || "—"}</dd></div>
                <div><dt>Visual / Engine</dt><dd>{infoJob.visual_mode || "—"}</dd></div>
                <div><dt>Privacy</dt><dd>{infoJob.privacy_status || "—"}</dd></div>
                <div><dt>Topic</dt><dd>{infoJob.topic || "—"}</dd></div>
              </dl>
            </div>
            {infoJob.video_path && (
              <p className="muted" style={{ fontSize: "0.8rem", wordBreak: "break-all" }}>
                <strong>Media URL:</strong> <a href={infoJob.video_path} target="_blank" rel="noreferrer">{infoJob.video_path}</a>
              </p>
            )}
            {infoJob.youtube_url && infoJob.youtube_url !== "#" && (
              <p className="muted" style={{ fontSize: "0.8rem", wordBreak: "break-all" }}>
                <strong>YouTube URL:</strong> <a href={infoJob.youtube_url} target="_blank" rel="noreferrer">{infoJob.youtube_url}</a>
              </p>
            )}
            {infoJob.instagram_url && (
              <p className="muted" style={{ fontSize: "0.8rem", wordBreak: "break-all" }}>
                <strong>Instagram URL:</strong> <a href={infoJob.instagram_url} target="_blank" rel="noreferrer">{infoJob.instagram_url}</a>
              </p>
            )}
          </div>
        </div>
      )}

      {igViewJob && (
        <div className="modal-backdrop" onClick={() => setIgViewJob(null)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>Instagram Reel details</h3>
              <button type="button" className="toast-close" onClick={() => setIgViewJob(null)}>×</button>
            </div>
            {igViewJob.thumbnail_path && (
              <img
                src={igViewJob.thumbnail_path}
                alt={igViewJob.title}
                style={{ width: "100%", maxHeight: "260px", objectFit: "cover", borderRadius: "10px", marginBottom: "12px" }}
              />
            )}
            <p style={{ fontWeight: 700, marginBottom: "6px" }}>{igViewJob.title}</p>
            <p className="muted" style={{ whiteSpace: "pre-wrap", fontSize: "0.86rem", maxHeight: "160px", overflowY: "auto" }}>
              {igViewJob.instagram_caption || igViewJob.description || "No caption."}
            </p>
            <div className="selection-card" style={{ marginTop: "10px" }}>
              <dl>
                <div><dt>Status</dt><dd>{igViewJob.instagram_status || "published"}</dd></div>
                <div><dt>Instagram Media ID</dt><dd><code>{igViewJob.instagram_media_id || "Not published yet"}</code></dd></div>
                <div><dt>Comments</dt><dd>{igViewJob.instagram_comment_enabled !== false ? "Enabled" : "Disabled"}</dd></div>
                <div><dt>Published / Created</dt><dd>{formatDate(igViewJob.created_at)}</dd></div>
              </dl>
            </div>
            <div className="button-row form-actions-row">
              {igViewJob.instagram_url && (
                <a className="primary button-link" href={igViewJob.instagram_url} target="_blank" rel="noreferrer">
                  View on Instagram ↗
                </a>
              )}
              {igViewJob.video_path?.startsWith("https://") && (
                <a className="secondary button-link" href={igViewJob.video_path} target="_blank" rel="noreferrer">
                  Preview MP4
                </a>
              )}
            </div>
          </div>
        </div>
      )}

      {igEditJob && (
        <div className="modal-backdrop" onClick={() => setIgEditJob(null)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>Edit Instagram settings</h3>
              <button type="button" className="toast-close" onClick={() => setIgEditJob(null)}>×</button>
            </div>
            <form onSubmit={saveIgEdit}>
              {igEditJob.isPublished && (
                <p className="notice warning" style={{ fontSize: "0.82rem", marginBottom: "10px" }}>
                  Meta Graph API allows toggling <strong>Comments</strong> live on published Reels, but blocks remote caption edits. Caption edits below save as Studio notes—use{" "}
                  {igEditJob.instagram_url ? (
                    <a href={igEditJob.instagram_url} target="_blank" rel="noreferrer">Open on Instagram</a>
                  ) : (
                    "the Instagram app"
                  )}{" "}
                  to edit live caption text.
                </p>
              )}
              <label>
                {igEditJob.isPublished ? "Local caption / notes" : "Instagram Reels caption (max 2,200 chars)"}
                <textarea
                  rows={5}
                  maxLength={2200}
                  value={igEditJob.instagram_caption}
                  onChange={(e) => setIgEditJob({ ...igEditJob, instagram_caption: e.target.value })}
                />
              </label>
              {!igEditJob.isPublished && (
                <label className="check" style={{ marginTop: "8px" }}>
                  <input
                    type="checkbox"
                    checked={Boolean(igEditJob.instagram_share_to_feed)}
                    onChange={(e) => setIgEditJob({ ...igEditJob, instagram_share_to_feed: e.target.checked })}
                  />
                  <span>Share Reel to main profile grid</span>
                </label>
              )}
              {igEditJob.isPublished && (
                <label className="check" style={{ marginTop: "8px" }}>
                  <input
                    type="checkbox"
                    checked={Boolean(igEditJob.instagram_comment_enabled)}
                    onChange={(e) => setIgEditJob({ ...igEditJob, instagram_comment_enabled: e.target.checked })}
                  />
                  <span>Allow comments on Instagram (updates live via Meta API)</span>
                </label>
              )}
              <div className="button-row form-actions-row">
                <button className="primary" disabled={Boolean(working)}>
                  {working ? "Saving…" : "Save changes"}
                </button>
                <button type="button" className="secondary" onClick={() => setIgEditJob(null)}>Cancel</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </section>
  );
}

const palette = [
  "#2563eb", "#0f9f6e", "#d97706", "#db2777", "#7c3aed", "#dc2626",
  "#0891b2", "#4f46e5", "#65a30d", "#ea580c", "#0284c7", "#9333ea",
  "#16a34a", "#e11d48",
];

function LineChart({ points = [], label, empty = "No activity in this period.", allowExpand = true }) {
  const [hoverIndex, setHoverIndex] = useState(null);
  const [normalizeScale, setNormalizeScale] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [hiddenSeries, setHiddenSeries] = useState(() => new Set());

  useEffect(() => {
    if (!expanded) return;
    const onKey = (e) => {
      if (e.key === "Escape") setExpanded(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [expanded]);

  const totals = new Map();
  const exactMap = new Map();
  const seriesTotalMap = new Map();

  points.forEach((p) => {
    const val = Number(p.total || 0);
    if (!Number.isFinite(val) || val <= 0) return;
    const name = p.series || "Total";
    const k = `${p.day}|${name}`;
    totals.set(k, (totals.get(k) || 0) + val);
    seriesTotalMap.set(name, (seriesTotalMap.get(name) || 0) + val);
    if (p.exact_at && !exactMap.has(p.day)) {
      exactMap.set(p.day, p.exact_at);
    }
  });

  // Only include series that actually have >0 value in this period
  const allSeries = [...seriesTotalMap.entries()]
    .filter(([, sum]) => sum > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([name]) => name);

  const visibleSeries = allSeries.filter((s) => !hiddenSeries.has(s));
  const days = [...new Set(points.filter((p) => Number(p.total || 0) > 0).map((p) => p.day))].sort();

  const toggleSeries = (name) => {
    setHiddenSeries((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else if (allSeries.length - next.size > 1) next.add(name);
      return next;
    });
  };

  const grandTotal = [...seriesTotalMap.values()].reduce((a, b) => a + b, 0);

  const visibleValues = [];
  const seriesMaxMap = new Map();
  visibleSeries.forEach((name) => {
    let smax = 0;
    days.forEach((d) => {
      const v = totals.get(`${d}|${name}`) || 0;
      if (v > 0) {
        visibleValues.push(v);
        if (v > smax) smax = v;
      }
    });
    seriesMaxMap.set(name, Math.max(smax, 1));
  });

  const globalMax = Math.max(...visibleValues, 1);
  const minSeriesPeak = visibleSeries.length > 1 ? Math.min(...visibleSeries.map((s) => seriesMaxMap.get(s) || 1)) : globalMax;
  const hasHugeSpread = visibleSeries.length > 1 && globalMax / Math.max(minSeriesPeak, 1) > 15;

  const formatTick = (n) => {
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
    if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
    return String(Math.round(n));
  };

  const renderChartSvg = (isModal = false) => {
    const W = isModal ? 1120 : 840;
    const H = isModal ? 440 : 250;
    const padL = 56;
    const padR = 22;
    const padT = 22;
    const padB = 34;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const xForIdx = (idx) => (days.length <= 1 ? padL + plotW / 2 : padL + (idx * plotW) / (days.length - 1));
    const yForVal = (val, denom) => padT + plotH - (val / Math.max(denom, 1)) * plotH;

    const handleMove = (e) => {
      if (!days.length) return;
      const rect = e.currentTarget.getBoundingClientRect();
      const relX = ((e.clientX - rect.left) / rect.width) * W;
      if (days.length === 1) {
        setHoverIndex(0);
        return;
      }
      let closest = 0;
      let bestDist = Infinity;
      days.forEach((_, idx) => {
        const dist = Math.abs(xForIdx(idx) - relX);
        if (dist < bestDist) {
          bestDist = dist;
          closest = idx;
        }
      });
      setHoverIndex(closest);
    };

    const activeDay = hoverIndex !== null && days[hoverIndex] ? days[hoverIndex] : null;
    const activeExactIso = activeDay ? exactMap.get(activeDay) : null;
    const activeTimestampLabel = activeExactIso
      ? new Intl.DateTimeFormat("en-IN", {
          timeZone: readPrefs().timezone || "Asia/Kolkata",
          dateStyle: "medium",
          timeStyle: "medium",
        }).format(new Date(activeExactIso))
      : activeDay;

    const activeX = hoverIndex !== null && days.length ? xForIdx(hoverIndex) : null;

    // ONLY include metrics with value > 0 in the hover tooltip (zero clutter!)
    const activeRows = activeDay
      ? visibleSeries
          .map((name) => {
            const colorIdx = allSeries.indexOf(name);
            return {
              name,
              color: palette[colorIdx % palette.length],
              value: totals.get(`${activeDay}|${name}`) || 0,
            };
          })
          .filter((r) => r.value > 0)
          .sort((a, b) => b.value - a.value)
      : [];

    const yTicks = [1, 0.75, 0.5, 0.25, 0];
    const xLabelIdxs =
      days.length <= 5
        ? days.map((_, i) => i)
        : [0, Math.floor((days.length - 1) * 0.25), Math.floor((days.length - 1) * 0.5), Math.floor((days.length - 1) * 0.75), days.length - 1];

    return (
      <div
        className="chart-stage"
        style={{ position: "relative", width: "100%", userSelect: "none" }}
        onMouseMove={handleMove}
        onMouseLeave={() => setHoverIndex(null)}
      >
        <svg viewBox={`0 0 ${W} ${H}`} style={{ width: "100%", height: "auto", display: "block", overflow: "visible" }} role="img" aria-label={label}>
          {yTicks.map((ratio) => {
            const y = padT + plotH * (1 - ratio);
            const tickText = normalizeScale && visibleSeries.length > 1 ? `${Math.round(ratio * 100)}%` : formatTick(globalMax * ratio);
            return (
              <g key={ratio}>
                <line x1={padL} y1={y} x2={W - padR} y2={y} stroke="rgba(148,163,184,0.22)" strokeWidth="1" strokeDasharray={ratio === 0 ? undefined : "3 3"} />
                <text x={padL - 8} y={y + 4} textAnchor="end" fontSize="10.5" fill="#64748b">
                  {tickText}
                </text>
              </g>
            );
          })}

          {activeX !== null && (
            <line x1={activeX} y1={padT} x2={activeX} y2={padT + plotH} stroke="#64748b" strokeWidth="1" strokeDasharray="3 3" />
          )}

          {visibleSeries.map((name) => {
            const colorIdx = allSeries.indexOf(name);
            const color = palette[colorIdx % palette.length];
            const denom = normalizeScale && visibleSeries.length > 1 ? seriesMaxMap.get(name) || 1 : globalMax;
            // Connect ONLY timestamps where this series actually has >0 data (clean LogicMonitor-style trend without 0-drop sawtooth!)
            const pts = [];
            days.forEach((d, idx) => {
              const v = totals.get(`${d}|${name}`) || 0;
              if (v > 0) {
                pts.push({ x: xForIdx(idx), y: yForVal(v, denom), value: v, idx, day: d });
              }
            });
            return (
              <g key={name}>
                {pts.length > 1 && (
                  <polyline
                    points={pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ")}
                    fill="none"
                    stroke={color}
                    strokeWidth={isModal ? "1.8" : "1.35"}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                  />
                )}
                {pts.map((p) => {
                  const isHov = p.idx === hoverIndex;
                  return (
                    <circle
                      key={p.day}
                      cx={p.x}
                      cy={p.y}
                      r={isHov ? "4.8" : pts.length === 1 ? "3.8" : "2.4"}
                      fill={color}
                      stroke="#ffffff"
                      strokeWidth="1.2"
                    />
                  );
                })}
              </g>
            );
          })}

          {[...new Set(xLabelIdxs)].map((idx) => (
            <text
              key={idx}
              x={xForIdx(idx)}
              y={H - 10}
              textAnchor={idx === 0 ? "start" : idx === days.length - 1 ? "end" : "middle"}
              fontSize="10.5"
              fill="#64748b"
            >
              {days[idx] || ""}
            </text>
          ))}
        </svg>

        {activeDay && activeRows.length > 0 && (
          <div
            style={{
              position: "absolute",
              top: "8px",
              left: activeX / W > 0.62 ? "auto" : `${Math.min(Math.max((activeX / W) * 100 + 2, 4), 60)}%`,
              right: activeX / W > 0.62 ? `${Math.min(Math.max((1 - activeX / W) * 100 + 2, 4), 60)}%` : "auto",
              background: "rgba(15, 23, 42, 0.94)",
              color: "#f8fafc",
              padding: "9px 12px",
              borderRadius: "10px",
              fontSize: "0.78rem",
              minWidth: "185px",
              maxWidth: "280px",
              boxShadow: "0 10px 28px rgba(15, 23, 42, 0.28)",
              pointerEvents: "none",
              zIndex: 20,
              border: "1px solid rgba(255,255,255,0.12)",
            }}
          >
            <div style={{ fontWeight: 700, marginBottom: "6px", fontSize: "0.74rem", color: "#93c5fd" }}>{activeTimestampLabel}</div>
            {activeRows.map((row) => (
              <div key={row.name} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "12px", marginTop: "3px" }}>
                <span style={{ display: "inline-flex", alignItems: "center", gap: "6px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  <i style={{ width: "8px", height: "8px", borderRadius: "50%", background: row.color, flexShrink: 0 }} />
                  {row.name}
                </span>
                <strong style={{ flexShrink: 0 }}>{row.value.toLocaleString()}</strong>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  };

  const renderLegend = () => (
    <div style={{ display: "flex", flexWrap: "wrap", gap: "6px 10px", marginBottom: "10px" }}>
      {allSeries.map((name, i) => {
        const isHidden = hiddenSeries.has(name);
        const sumVal = seriesTotalMap.get(name) || 0;
        return (
          <button
            key={name}
            type="button"
            onClick={() => toggleSeries(name)}
            title={isHidden ? `Show ${name}` : `Hide ${name}`}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "6px",
              padding: "3px 8px",
              borderRadius: "6px",
              border: "1px solid var(--line, #e2e8f0)",
              background: isHidden ? "transparent" : "var(--surface-subtle, #f8fafc)",
              color: "inherit",
              opacity: isHidden ? 0.42 : 1,
              fontSize: "0.74rem",
              fontWeight: 500,
              cursor: "pointer",
            }}
          >
            <i style={{ width: "8px", height: "8px", borderRadius: "50%", background: palette[i % palette.length], flexShrink: 0 }} />
            <span>{name}</span>
            <strong style={{ fontSize: "0.72rem", opacity: 0.78 }}>{formatTick(sumVal)}</strong>
          </button>
        );
      })}
    </div>
  );

  return (
    <div className="chart">
      <div className="chart-heading" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "8px", marginBottom: "10px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
          <span style={{ fontWeight: 600 }}>{label}</span>
          {hasHugeSpread && (
            <button
              type="button"
              onClick={() => setNormalizeScale(!normalizeScale)}
              style={{
                padding: "3px 9px",
                borderRadius: "6px",
                border: "1px solid var(--line, #cbd5e1)",
                background: normalizeScale ? "rgba(37, 99, 235, 0.1)" : "transparent",
                color: normalizeScale ? "#2563eb" : "inherit",
                fontSize: "0.74rem",
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              {normalizeScale ? "Scale: Normalized %" : "Scale: Raw"}
            </button>
          )}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
          <strong style={{ fontSize: "1.15rem" }}>{grandTotal.toLocaleString()}</strong>
          {allowExpand && allSeries.length > 0 && (
            <button
              type="button"
              onClick={() => setExpanded(true)}
              title="Expand chart to full window"
              style={{
                padding: "4px 9px",
                borderRadius: "7px",
                border: "1px solid var(--line, #cbd5e1)",
                background: "var(--surface-subtle, #f8fafc)",
                color: "inherit",
                fontSize: "0.75rem",
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              ⤢ Expand
            </button>
          )}
        </div>
      </div>

      {allSeries.length > 0 ? (
        <>
          {renderLegend()}
          {renderChartSvg(false)}
        </>
      ) : (
        <div className="chart-empty">{empty}</div>
      )}

      {expanded && (
        <div
          className="modal-backdrop"
          style={{ position: "fixed", inset: 0, zIndex: 9000, background: "rgba(15, 23, 42, 0.65)", display: "flex", alignItems: "center", justifyContent: "center", padding: "18px" }}
          onClick={() => setExpanded(false)}
        >
          <div
            className="panel"
            style={{
              width: "min(96vw, 1360px)",
              maxHeight: "92vh",
              overflowY: "auto",
              padding: "22px 24px",
              borderRadius: "16px",
              background: "var(--surface, #ffffff)",
              boxShadow: "0 24px 64px rgba(15, 23, 42, 0.35)",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "10px", marginBottom: "14px" }}>
              <div>
                <span className="section-label">FULL-WINDOW METRICS VIEW</span>
                <h3 style={{ margin: "2px 0 0" }}>{label}</h3>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                {hasHugeSpread && (
                  <button
                    type="button"
                    className="secondary compact-btn"
                    onClick={() => setNormalizeScale(!normalizeScale)}
                  >
                    {normalizeScale ? "Switch to Raw Values" : "Switch to Normalized %"}
                  </button>
                )}
                {hiddenSeries.size > 0 && (
                  <button
                    type="button"
                    className="secondary compact-btn"
                    onClick={() => setHiddenSeries(new Set())}
                  >
                    Show all ({allSeries.length})
                  </button>
                )}
                <button type="button" className="secondary compact-btn" onClick={() => setExpanded(false)}>
                  ✕ Close
                </button>
              </div>
            </div>
            {renderLegend()}
            {renderChartSvg(true)}
          </div>
        </div>
      )}
    </div>
  );
}

function Analytics({ data, reload, session, notify, refreshing = false, onBusyChange }) {
  const [subTab, setSubTab] = useState("system");
  const [range, setRange] = useState("24h");
  const [customStart, setCustomStart] = useState("");
  const [customEnd, setCustomEnd] = useState("");
  const [provider, setProvider] = useState("all");
  const [metric, setMetric] = useState("all");
  const [failoverFilter, setFailoverFilter] = useState("all");
  const [logSearch, setLogSearch] = useState("");

  const [ytData, setYtData] = useState(null);
  const [ytLoading, setYtLoading] = useState(false);
  const [showYtTokenModal, setShowYtTokenModal] = useState(false);
  const [ytPeriod, setYtPeriod] = useState("all");
  const [ytPrivacy, setYtPrivacy] = useState("all");
  const [ytSource, setYtSource] = useState("all");
  const [ytSort, setYtSort] = useState("views");
  const [ytQuery, setYtQuery] = useState("");

  const [igData, setIgData] = useState(null);
  const [igLoading, setIgLoading] = useState(false);
  const [igPeriod, setIgPeriod] = useState("all");
  const [igType, setIgType] = useState("all");
  const [igSource, setIgSource] = useState("all");
  const [igSort, setIgSort] = useState("views");
  const [igQuery, setIgQuery] = useState("");

  const [ytRecentWindow, setYtRecentWindow] = useState("24h");
  const [igRecentWindow, setIgRecentWindow] = useState("24h");

  const socialAutoFetchedRef = useRef({ yt: false, ig: false });

  const loadYoutubeStats = useCallback(async (silent = false) => {
    if (!session) return;
    setYtLoading(true);
    try {
      const res = await callApi("youtube_analytics", {}, session);
      setYtData(res);
    } catch (e) {
      if (!silent) {
        notify?.(e.message, "error");
        if (/invalid_grant|expired|revoked|YOUTUBE_TOKEN_JSON/i.test(String(e.message || "")) && readCachedUser()?.role === "superadmin") {
          setShowYtTokenModal(true);
        }
      }
    } finally {
      setYtLoading(false);
    }
  }, [session, notify]);

  const loadInstagramStats = useCallback(async (silent = false) => {
    if (!session) return;
    setIgLoading(true);
    try {
      const res = await callApi("instagram_analytics", {}, session);
      setIgData(res);
    } catch (e) {
      if (!silent) notify?.(e.message, "error");
    } finally {
      setIgLoading(false);
    }
  }, [session, notify]);

  useEffect(() => {
    if (!session) return;
    if (subTab === "youtube" && !socialAutoFetchedRef.current.yt && !ytData && !ytLoading) {
      socialAutoFetchedRef.current.yt = true;
      loadYoutubeStats(false);
    }
    if (subTab === "instagram" && !socialAutoFetchedRef.current.ig && !igData && !igLoading) {
      socialAutoFetchedRef.current.ig = true;
      loadInstagramStats(false);
    }
  }, [session, subTab, ytData, ytLoading, igData, igLoading, loadYoutubeStats, loadInstagramStats]);

  const applyFilters = () => {
    const daysMap = { "1d": 1, "2d": 2, "7d": 7, week: 7, month: 30 };
    reload({
      range,
      days: daysMap[range] || 1,
      start_at: range === "custom" && customStart ? new Date(customStart).toISOString() : undefined,
      end_at: range === "custom" && customEnd ? new Date(customEnd).toISOString() : undefined,
      provider,
      metric,
      timezone: readPrefs().timezone || "Asia/Kolkata",
    });
  };

  const ytFilteredVideos = (ytData?.videos || [])
    .filter((v) => {
      if (ytPrivacy !== "all" && v.privacy !== ytPrivacy) return false;
      if (ytSource !== "all" && v.source !== ytSource) return false;
      if (ytQuery && !String(v.title || "").toLowerCase().includes(ytQuery.toLowerCase())) return false;
      if (ytPeriod !== "all" && v.published_at) {
        const hoursMap = { "1h": 1, "2h": 2, "6h": 6, "12h": 12, "24h": 24, "7d": 168, "30d": 720, "90d": 2160, "365d": 8760 };
        const cutoff = Date.now() - (hoursMap[ytPeriod] || 87600) * 3600_000;
        if (new Date(v.published_at).getTime() < cutoff) return false;
      }
      return true;
    })
    .sort((a, b) => {
      if (ytSort === "likes") return b.likes - a.likes;
      if (ytSort === "comments") return b.comments - a.comments;
      if (ytSort === "newest") return new Date(b.published_at || 0).getTime() - new Date(a.published_at || 0).getTime();
      return b.views - a.views;
    });

  const filteredViews = ytFilteredVideos.reduce((s, v) => s + v.views, 0);
  const filteredLikes = ytFilteredVideos.reduce((s, v) => s + v.likes, 0);
  const filteredComments = ytFilteredVideos.reduce((s, v) => s + v.comments, 0);
  const engagementPct = filteredViews > 0 ? (((filteredLikes + filteredComments) / filteredViews) * 100).toFixed(2) : "0.00";

  const ytTimelinePoints = [...ytFilteredVideos]
    .filter((v) => v.published_at)
    .sort((a, b) => new Date(a.published_at).getTime() - new Date(b.published_at).getTime())
    .flatMap((v) => {
      const slot = String(v.published_at).slice(0, 10);
      return [
        { day: slot, exact_at: v.published_at, series: "Video views", total: v.views },
        { day: slot, exact_at: v.published_at, series: "Likes", total: v.likes },
      ];
    });

  const topTenVideos = [...ytFilteredVideos].sort((a, b) => b.views - a.views).slice(0, 8);
  const maxTopViews = Math.max(...topTenVideos.map((v) => v.views), 1);

  const igFilteredMedia = (igData?.media || [])
    .filter((m) => {
      if (igType !== "all" && m.media_type !== igType) return false;
      if (igSource !== "all" && m.source !== igSource) return false;
      if (igQuery && !`${m.title || ""} ${m.caption || ""}`.toLowerCase().includes(igQuery.toLowerCase())) return false;
      if (igPeriod !== "all" && m.published_at) {
        const hoursMap = { "1h": 1, "2h": 2, "6h": 6, "12h": 12, "24h": 24, "7d": 168, "30d": 720, "90d": 2160, "365d": 8760 };
        const cutoff = Date.now() - (hoursMap[igPeriod] || 87600) * 3600_000;
        if (new Date(m.published_at).getTime() < cutoff) return false;
      }
      return true;
    })
    .sort((a, b) => {
      if (igSort === "reach") return b.reach - a.reach;
      if (igSort === "likes") return b.likes - a.likes;
      if (igSort === "shares") return b.shares - a.shares;
      if (igSort === "saved") return b.saved - a.saved;
      if (igSort === "comments") return b.comments - a.comments;
      if (igSort === "newest") return new Date(b.published_at || 0).getTime() - new Date(a.published_at || 0).getTime();
      return b.views - a.views;
    });

  const igViews = igFilteredMedia.reduce((s, m) => s + m.views, 0);
  const igReach = igFilteredMedia.reduce((s, m) => s + m.reach, 0);
  const igLikes = igFilteredMedia.reduce((s, m) => s + m.likes, 0);
  const igComments = igFilteredMedia.reduce((s, m) => s + m.comments, 0);
  const igShares = igFilteredMedia.reduce((s, m) => s + m.shares, 0);
  const igSaves = igFilteredMedia.reduce((s, m) => s + m.saved, 0);
  const igEngPct =
    igReach > 0 ? (((igLikes + igComments + igShares + igSaves) / igReach) * 100).toFixed(2) : "0.00";

  const igTimelinePoints = [...igFilteredMedia]
    .filter((m) => m.published_at)
    .sort((a, b) => new Date(a.published_at).getTime() - new Date(b.published_at).getTime())
    .flatMap((m) => {
      const slot = String(m.published_at).slice(0, 10);
      return [
        { day: slot, exact_at: m.published_at, series: "Views", total: m.views },
        { day: slot, exact_at: m.published_at, series: "Reach", total: m.reach },
        { day: slot, exact_at: m.published_at, series: "Likes", total: m.likes },
      ];
    });

  const topIgPosts = [...igFilteredMedia].sort((a, b) => b.views - a.views).slice(0, 8);
  const maxTopIgViews = Math.max(...topIgPosts.map((m) => m.views), 1);

  useEffect(() => {
    const busyNow = Boolean(ytLoading || igLoading);
    onBusyChange?.(busyNow);
    return () => onBusyChange?.(false);
  }, [ytLoading, igLoading, onBusyChange]);

  if (refreshing && (!data || (!data.summary?.length && !data.usage_daily?.length && !data.events_log?.length))) {
    return <PageStructureSkeleton page="Analytics" />;
  }

  const RECENT_WINDOW_OPTIONS = [
    { key: "1h", hours: 1, short: "Last 1h", full: "LAST 1 HOUR" },
    { key: "2h", hours: 2, short: "Last 2h", full: "LAST 2 HOURS" },
    { key: "6h", hours: 6, short: "Last 6h", full: "LAST 6 HOURS" },
    { key: "12h", hours: 12, short: "Last 12h", full: "LAST 12 HOURS" },
    { key: "24h", hours: 24, short: "Last 24h", full: "LAST 24 HOURS" },
  ];
  const ytWinMeta = RECENT_WINDOW_OPTIONS.find((w) => w.key === ytRecentWindow) || RECENT_WINDOW_OPTIONS[4];
  const igWinMeta = RECENT_WINDOW_OPTIONS.find((w) => w.key === igRecentWindow) || RECENT_WINDOW_OPTIONS[4];

  const ytWinCutoffMs = Date.now() - ytWinMeta.hours * 3600_000;
  const igWinCutoffMs = Date.now() - igWinMeta.hours * 3600_000;

  const ytRecentList = (ytData?.videos || []).filter(
    (v) => v.published_at && new Date(v.published_at).getTime() >= ytWinCutoffMs
  );
  const igRecentList = (igData?.media || []).filter(
    (m) => m.published_at && new Date(m.published_at).getTime() >= igWinCutoffMs
  );

  const ytRecent = {
    count: ytRecentList.length,
    views: ytRecentList.reduce((s, v) => s + Number(v.views || 0), 0),
    likes: ytRecentList.reduce((s, v) => s + Number(v.likes || 0), 0),
    comments: ytRecentList.reduce((s, v) => s + Number(v.comments || 0), 0),
  };
  const igRecent = {
    count: igRecentList.length,
    views: igRecentList.reduce((s, m) => s + Number(m.views || 0), 0),
    likes: igRecentList.reduce((s, m) => s + Number(m.likes || 0), 0),
    comments: igRecentList.reduce((s, m) => s + Number(m.comments || 0), 0),
    reach: igRecentList.reduce((s, m) => s + Number(m.reach || 0), 0),
  };

  return (
    <>
      <YoutubeTokenRefreshModal
        open={showYtTokenModal}
        onClose={() => setShowYtTokenModal(false)}
        session={session}
        notify={notify}
        onSaved={() => loadYoutubeStats(false)}
      />
      <div className="panel" style={{ marginBottom: "16px", padding: "12px 16px", display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "10px" }}>
        <div className="lm-tabs" style={{ marginBottom: 0 }}>
          <button type="button" className={subTab === "system" ? "active" : ""} onClick={() => setSubTab("system")}>
            AI & Token Analytics
          </button>
          <button type="button" className={subTab === "youtube" ? "active" : ""} onClick={() => setSubTab("youtube")}>
            ▶ YouTube Views & Engagement
          </button>
          <button type="button" className={subTab === "instagram" ? "active" : ""} onClick={() => setSubTab("instagram")}>
            📸 Instagram Views & Engagement
          </button>
        </div>
        {subTab === "youtube" && (
          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
            {readCachedUser()?.role === "superadmin" && (
              <button type="button" className="primary compact-btn" onClick={() => setShowYtTokenModal(true)}>
                🔑 Refresh YT Token
              </button>
            )}
            <button type="button" className="secondary compact-btn" disabled={ytLoading} onClick={() => loadYoutubeStats(false)}>
              {ytLoading ? "Refreshing YouTube…" : "↻ Refresh YouTube Stats"}
            </button>
          </div>
        )}
        {subTab === "instagram" && (
          <button type="button" className="secondary compact-btn" disabled={igLoading} onClick={() => loadInstagramStats(false)}>
            {igLoading ? "Refreshing Instagram…" : "↻ Refresh Instagram Stats"}
          </button>
        )}
      </div>

      {subTab === "instagram" ? (
        <>
          <article className="panel" style={{ marginBottom: "16px", padding: "16px 20px", borderLeft: "4px solid #db2777" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "12px", flexWrap: "wrap" }}>
              <div>
                <span className="section-label">
                  📸 INSTAGRAM · {igWinMeta.full} ({igLoading && !igData ? "Loading…" : `${igRecent.count} ${igRecent.count === 1 ? "Reel/Post" : "Reels/Posts"}`})
                </span>
                <small className="muted" style={{ display: "block", marginTop: "2px", fontSize: "0.78rem" }}>
                  Live engagement on Instagram posts published in {igWinMeta.short.toLowerCase()}
                  {igRecent.reach > 0 ? ` · Reach: ${igRecent.reach.toLocaleString()}` : ""}
                </small>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                {RECENT_WINDOW_OPTIONS.map((opt) => {
                  const active = igRecentWindow === opt.key;
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      onClick={() => setIgRecentWindow(opt.key)}
                      style={{
                        padding: "5px 11px",
                        borderRadius: "999px",
                        fontSize: "0.78rem",
                        fontWeight: 600,
                        cursor: "pointer",
                        border: active ? "1px solid #db2777" : "1px solid var(--line, #cbd5e1)",
                        background: active ? "rgba(219, 39, 119, 0.14)" : "var(--surface-subtle, transparent)",
                        color: active ? "#be185d" : "inherit",
                      }}
                    >
                      {opt.short}
                    </button>
                  );
                })}
                <button
                  type="button"
                  className="secondary compact-btn"
                  style={{ marginLeft: "4px", fontSize: "0.76rem", padding: "5px 10px" }}
                  onClick={() => setIgPeriod(igPeriod === igRecentWindow ? "all" : igRecentWindow)}
                >
                  {igPeriod === igRecentWindow ? "Show all in table" : `Filter table (${igWinMeta.short})`}
                </button>
              </div>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: "14px", marginTop: "14px", paddingTop: "12px", borderTop: "1px solid var(--line, #e2e8f0)" }}>
              <div>
                <small className="muted">{igWinMeta.short} Views</small>
                <strong style={{ display: "block", fontSize: "1.38rem", marginTop: "2px" }}>
                  {igLoading && !igData ? "…" : igRecent.views.toLocaleString()}
                </strong>
              </div>
              <div>
                <small className="muted">{igWinMeta.short} Likes</small>
                <strong style={{ display: "block", fontSize: "1.38rem", marginTop: "2px" }}>
                  {igLoading && !igData ? "…" : igRecent.likes.toLocaleString()}
                </strong>
              </div>
              <div>
                <small className="muted">{igWinMeta.short} Comments</small>
                <strong style={{ display: "block", fontSize: "1.38rem", marginTop: "2px" }}>
                  {igLoading && !igData ? "…" : igRecent.comments.toLocaleString()}
                </strong>
              </div>
            </div>
          </article>

          <section className="panel filter-bar" style={{ marginBottom: "16px" }}>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "12px", alignItems: "flex-end", width: "100%" }}>
              <label>
                Published period
                <select value={igPeriod} onChange={(e) => setIgPeriod(e.target.value)}>
                  <option value="all">All time</option>
                  <option value="1h">Last 1 hour</option>
                  <option value="2h">Last 2 hours</option>
                  <option value="6h">Last 6 hours</option>
                  <option value="12h">Last 12 hours</option>
                  <option value="24h">Last 24 hours</option>
                  <option value="7d">Last 7 days</option>
                  <option value="30d">Last 30 days</option>
                  <option value="90d">Last 90 days</option>
                  <option value="365d">Last 1 year</option>
                </select>
              </label>
              <label>
                Format
                <select value={igType} onChange={(e) => setIgType(e.target.value)}>
                  <option value="all">All formats</option>
                  <option value="REELS">Reels</option>
                  <option value="FEED">Feed</option>
                  <option value="CAROUSEL_ALBUM">Carousel</option>
                </select>
              </label>
              <label>
                Origin
                <select value={igSource} onChange={(e) => setIgSource(e.target.value)}>
                  <option value="all">All account posts</option>
                  <option value="studio">Created by Studio</option>
                  <option value="external">External Instagram uploads</option>
                </select>
              </label>
              <label>
                Sort by
                <select value={igSort} onChange={(e) => setIgSort(e.target.value)}>
                  <option value="views">Highest views</option>
                  <option value="reach">Highest reach</option>
                  <option value="likes">Most likes</option>
                  <option value="shares">Most shares</option>
                  <option value="saved">Most saves</option>
                  <option value="comments">Most comments</option>
                  <option value="newest">Newest published</option>
                </select>
              </label>
              <label style={{ flex: "1 1 200px" }}>
                Search caption
                <input value={igQuery} onChange={(e) => setIgQuery(e.target.value)} placeholder="Filter by caption…" />
              </label>
            </div>
          </section>

          {igData?.account && (
            <section className="metrics-grid">
              <Metric
                label="Filtered Views"
                value={igViews.toLocaleString()}
                hint={`Reach: ${igReach.toLocaleString()} · @${igData.account.username}`}
              />
              <Metric
                label="Followers"
                value={igData.account.followers.toLocaleString()}
                hint={`Total posts: ${igData.account.media_count.toLocaleString()}`}
              />
              <Metric
                label="Likes / Shares / Saves"
                value={`${igLikes.toLocaleString()} / ${igShares.toLocaleString()} / ${igSaves.toLocaleString()}`}
                hint={`Comments: ${igComments.toLocaleString()} · Eng rate: ${igEngPct}%`}
              />
              <Metric
                label="Matched Posts"
                value={`${igFilteredMedia.length} of ${igData.media?.length || 0}`}
                hint={`Avg ${igFilteredMedia.length ? Math.round(igViews / igFilteredMedia.length).toLocaleString() : 0} views/post`}
              />
            </section>
          )}

          <section className="analytics-grid" style={{ marginTop: "16px" }}>
            <article className="panel">
              <LineChart
                points={igTimelinePoints}
                label="Views, reach & likes across publish dates (hover for details)"
                empty="No matching Instagram posts in this filter."
              />
            </article>

            <article className="panel">
              <div className="chart-heading">
                <span>Top performing Reels & posts (views)</span>
                <strong>{igViews.toLocaleString()} total</strong>
              </div>
              {topIgPosts.map((m) => (
                <div key={m.media_id} style={{ margin: "12px 0" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: "8px", fontSize: ".83rem", marginBottom: "4px" }}>
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {m.title} <small className="muted">({m.media_type})</small>
                    </span>
                    <strong>{m.views.toLocaleString()}</strong>
                  </div>
                  <progress style={{ width: "100%", height: "8px", accentColor: "#db2777" }} max={maxTopIgViews} value={m.views} />
                </div>
              ))}
              {!topIgPosts.length && <p className="muted">No posts match the current filters.</p>}
            </article>
          </section>

          <section className="panel" style={{ marginTop: "16px" }}>
            <span className="section-label">INSTAGRAM ACCOUNT BREAKDOWN</span>
            <h2>Views, reach, likes, shares, saves & Studio origin ({igFilteredMedia.length})</h2>
            {igLoading && !igData ? (
              <PageStructureSkeleton page="Analytics" />
            ) : igFilteredMedia.length ? (
              <div className="table-scroll">
                <table className="lm-table">
                  <thead>
                    <tr>
                      <th>Reel / Post</th>
                      <th>Origin</th>
                      <th>Published</th>
                      <th>Views</th>
                      <th>Reach</th>
                      <th>Likes</th>
                      <th>Comments</th>
                      <th>Shares</th>
                      <th>Saves</th>
                    </tr>
                  </thead>
                  <tbody>
                    {igFilteredMedia.map((m) => (
                      <tr key={m.media_id}>
                        <td style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                          {m.thumbnail && (
                            <img src={m.thumbnail} alt="" style={{ width: "36px", height: "44px", objectFit: "cover", borderRadius: "6px", flexShrink: 0 }} />
                          )}
                          <a href={m.url} target="_blank" rel="noreferrer" style={{ fontWeight: 600 }}>{m.title}</a>
                        </td>
                        <td>
                          <span style={{ fontSize: "0.76rem", fontWeight: 600, color: m.source === "studio" ? "#db2777" : "#64748b" }}>
                            {m.source === "studio" ? "✨ Studio" : "📸 External"}
                          </span>
                        </td>
                        <td>{formatDate(m.published_at)}</td>
                        <td><strong>{m.views.toLocaleString()}</strong></td>
                        <td>{m.reach.toLocaleString()}</td>
                        <td>{m.likes.toLocaleString()}</td>
                        <td>{m.comments.toLocaleString()}</td>
                        <td>{m.shares.toLocaleString()}</td>
                        <td>{m.saved.toLocaleString()}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="muted">No posts match your filter—or add INSTAGRAM_ACCOUNT_ID and INSTAGRAM_ACCESS_TOKEN in Secrets.</p>
            )}
          </section>
        </>
      ) : subTab === "youtube" ? (
        <>
          <article className="panel" style={{ marginBottom: "16px", padding: "16px 20px", borderLeft: "4px solid #dc2626" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "12px", flexWrap: "wrap" }}>
              <div>
                <span className="section-label">
                  ▶ YOUTUBE · {ytWinMeta.full} ({ytLoading && !ytData ? "Loading…" : `${ytRecent.count} ${ytRecent.count === 1 ? "video" : "videos"}`})
                </span>
                <small className="muted" style={{ display: "block", marginTop: "2px", fontSize: "0.78rem" }}>
                  Live engagement on YouTube videos published in {ytWinMeta.short.toLowerCase()} (incl. Public, Unlisted &amp; Private)
                </small>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                {RECENT_WINDOW_OPTIONS.map((opt) => {
                  const active = ytRecentWindow === opt.key;
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      onClick={() => setYtRecentWindow(opt.key)}
                      style={{
                        padding: "5px 11px",
                        borderRadius: "999px",
                        fontSize: "0.78rem",
                        fontWeight: 600,
                        cursor: "pointer",
                        border: active ? "1px solid #dc2626" : "1px solid var(--line, #cbd5e1)",
                        background: active ? "rgba(220, 38, 38, 0.13)" : "var(--surface-subtle, transparent)",
                        color: active ? "#b91c1c" : "inherit",
                      }}
                    >
                      {opt.short}
                    </button>
                  );
                })}
                <button
                  type="button"
                  className="secondary compact-btn"
                  style={{ marginLeft: "4px", fontSize: "0.76rem", padding: "5px 10px" }}
                  onClick={() => setYtPeriod(ytPeriod === ytRecentWindow ? "all" : ytRecentWindow)}
                >
                  {ytPeriod === ytRecentWindow ? "Show all in table" : `Filter table (${ytWinMeta.short})`}
                </button>
              </div>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: "14px", marginTop: "14px", paddingTop: "12px", borderTop: "1px solid var(--line, #e2e8f0)" }}>
              <div>
                <small className="muted">{ytWinMeta.short} Views</small>
                <strong style={{ display: "block", fontSize: "1.38rem", marginTop: "2px" }}>
                  {ytLoading && !ytData ? "…" : ytRecent.views.toLocaleString()}
                </strong>
              </div>
              <div>
                <small className="muted">{ytWinMeta.short} Likes</small>
                <strong style={{ display: "block", fontSize: "1.38rem", marginTop: "2px" }}>
                  {ytLoading && !ytData ? "…" : ytRecent.likes.toLocaleString()}
                </strong>
              </div>
              <div>
                <small className="muted">{ytWinMeta.short} Comments</small>
                <strong style={{ display: "block", fontSize: "1.38rem", marginTop: "2px" }}>
                  {ytLoading && !ytData ? "…" : ytRecent.comments.toLocaleString()}
                </strong>
              </div>
            </div>
          </article>

          <section className="panel filter-bar" style={{ marginBottom: "16px" }}>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "12px", alignItems: "flex-end", width: "100%" }}>
              <label>
                Published period
                <select value={ytPeriod} onChange={(e) => setYtPeriod(e.target.value)}>
                  <option value="all">All time</option>
                  <option value="1h">Last 1 hour</option>
                  <option value="2h">Last 2 hours</option>
                  <option value="6h">Last 6 hours</option>
                  <option value="12h">Last 12 hours</option>
                  <option value="24h">Last 24 hours</option>
                  <option value="7d">Last 7 days</option>
                  <option value="30d">Last 30 days</option>
                  <option value="90d">Last 90 days</option>
                  <option value="365d">Last 1 year</option>
                </select>
              </label>
              <label>
                Privacy
                <select value={ytPrivacy} onChange={(e) => setYtPrivacy(e.target.value)}>
                  <option value="all">All (Public + Private + Unlisted)</option>
                  <option value="public">Public only</option>
                  <option value="private">Private only</option>
                  <option value="unlisted">Unlisted only</option>
                </select>
              </label>
              <label>
                Origin
                <select value={ytSource} onChange={(e) => setYtSource(e.target.value)}>
                  <option value="all">All channel videos</option>
                  <option value="studio">Created by Studio</option>
                  <option value="external">External YouTube uploads</option>
                </select>
              </label>
              <label>
                Sort by
                <select value={ytSort} onChange={(e) => setYtSort(e.target.value)}>
                  <option value="views">Highest views</option>
                  <option value="likes">Most likes</option>
                  <option value="comments">Most comments</option>
                  <option value="newest">Newest published</option>
                </select>
              </label>
              <label style={{ flex: "1 1 200px" }}>
                Search video
                <input value={ytQuery} onChange={(e) => setYtQuery(e.target.value)} placeholder="Filter by title…" />
              </label>
            </div>
          </section>

          {ytData?.channel && (
            <section className="metrics-grid">
              <Metric
                label="Filtered Video Views (Incl. Private)"
                value={filteredViews.toLocaleString()}
                hint={`Public-only counter: ${(ytData.channel.public_channel_views ?? 0).toLocaleString()} · Channel: ${ytData.channel.title}`}
              />
              <Metric label="Subscribers" value={ytData.channel.subscribers.toLocaleString()} />
              <Metric
                label="Likes & Comments"
                value={`${filteredLikes.toLocaleString()} / ${filteredComments.toLocaleString()}`}
                hint={`Engagement rate: ${engagementPct}%`}
              />
              <Metric
                label="Matched Videos"
                value={`${ytFilteredVideos.length} of ${ytData.videos?.length || 0}`}
                hint={`Avg ${ytFilteredVideos.length ? Math.round(filteredViews / ytFilteredVideos.length).toLocaleString() : 0} views/video`}
              />
            </section>
          )}

          <section className="analytics-grid" style={{ marginTop: "16px" }}>
            <article className="panel">
              <LineChart
                points={ytTimelinePoints}
                label="Views & likes across publish dates (hover for details)"
                empty="No matching YouTube videos in this filter."
              />
            </article>

            <article className="panel">
              <div className="chart-heading">
                <span>Top performing videos (views)</span>
                <strong>{filteredViews.toLocaleString()} total</strong>
              </div>
              {topTenVideos.map((v) => (
                <div key={v.video_id} style={{ margin: "12px 0" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: "8px", fontSize: ".83rem", marginBottom: "4px" }}>
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {v.title} <small className="muted">({v.privacy})</small>
                    </span>
                    <strong>{v.views.toLocaleString()}</strong>
                  </div>
                  <progress style={{ width: "100%", height: "8px", accentColor: "#2563eb" }} max={maxTopViews} value={v.views} />
                </div>
              ))}
              {!topTenVideos.length && <p className="muted">No videos match the current filters.</p>}
            </article>
          </section>

          <section className="panel" style={{ marginTop: "16px" }}>
            <span className="section-label">YOUTUBE CHANNEL VIDEO BREAKDOWN</span>
            <h2>Video views, likes, privacy & Studio origin ({ytFilteredVideos.length})</h2>
            {ytLoading && !ytData ? (
              <PageStructureSkeleton page="Analytics" />
            ) : ytFilteredVideos.length ? (
              <div className="table-scroll">
                <table className="lm-table">
                  <thead>
                    <tr>
                      <th>Video</th>
                      <th>Origin</th>
                      <th>Published</th>
                      <th>Privacy</th>
                      <th>Views</th>
                      <th>Likes</th>
                      <th>Comments</th>
                    </tr>
                  </thead>
                  <tbody>
                    {ytFilteredVideos.map((v) => (
                      <tr key={v.video_id}>
                        <td style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                          {v.thumbnail && (
                            <img src={v.thumbnail} alt="" style={{ width: "44px", height: "32px", objectFit: "cover", borderRadius: "6px", flexShrink: 0 }} />
                          )}
                          <a href={v.url} target="_blank" rel="noreferrer" style={{ fontWeight: 600 }}>{v.title}</a>
                        </td>
                        <td>
                          <span style={{ fontSize: "0.76rem", fontWeight: 600, color: v.source === "studio" ? "#2563eb" : "#64748b" }}>
                            {v.source === "studio" ? "✨ Studio" : "▶ External"}
                          </span>
                        </td>
                        <td>{formatDate(v.published_at)}</td>
                        <td><StatusPill status={v.privacy === "public" ? "active" : "paused"} label={v.privacy} /></td>
                        <td><strong>{v.views.toLocaleString()}</strong></td>
                        <td>{v.likes.toLocaleString()}</td>
                        <td>{v.comments.toLocaleString()}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="muted">No videos match your filter—or add YOUTUBE_TOKEN_JSON in Secrets.</p>
            )}
          </section>
        </>
      ) : (
        <>
          <section className="panel filter-bar">
            <div style={{ display: "flex", flexWrap: "wrap", gap: "12px", alignItems: "flex-end" }}>
              <label>
                Time window
                <select value={range} onChange={(e) => setRange(e.target.value)}>
                  <option value="1h">Last 1 hour</option>
                  <option value="2h">Last 2 hours</option>
                  <option value="6h">Last 6 hours</option>
                  <option value="12h">Last 12 hours</option>
                  <option value="24h">Last 24 hours</option>
                  <option value="1d">1 day (24h)</option>
                  <option value="2d">2 days (48h)</option>
                  <option value="7d">Last 7 days</option>
                  <option value="week">Week (7 days)</option>
                  <option value="month">Month (30 days)</option>
                  <option value="custom">Custom date & time</option>
                </select>
              </label>

              {range === "custom" && (
                <>
                  <label>
                    From
                    <input type="datetime-local" value={customStart} onChange={(e) => setCustomStart(e.target.value)} />
                  </label>
                  <label>
                    To
                    <input type="datetime-local" value={customEnd} onChange={(e) => setCustomEnd(e.target.value)} />
                  </label>
                </>
              )}
              <label>
                Provider
                <select value={provider} onChange={(e) => setProvider(e.target.value)}>
                  <option value="all">All providers</option>
                  {(data.providers || []).map((x) => (
                    <option key={x} value={x}>{x}</option>
                  ))}
                </select>
              </label>
              <label>
                Metric
                <select value={metric} onChange={(e) => setMetric(e.target.value)}>
                  <option value="all">All metrics</option>
                  {(data.metrics || []).map((x) => (
                    <option key={x} value={x}>{x.replaceAll("_", " ")}</option>
                  ))}
                </select>
              </label>
            </div>
            <button className="primary" onClick={applyFilters}>Apply filters</button>
          </section>

          {(() => {
            const friendlyProviderName = (pRaw, detRaw = "") => {
              const p = String(pRaw || "");
              const mCf = p.match(/^cloudflare_flux_([1-5])$/) || (p === "cloudflare_flux" ? String(detRaw || "").match(/(?:cf_|CF\s*#?)([1-5])/i) : null);
              if (mCf) return `Cloudflare Token #${mCf[1]}`;
              const numberedMap = [
                [/^elevenlabs_([1-5])$/, "ElevenLabs Key"],
                [/^hf_zerogpu_flux_([1-5])$/, "HF ZeroGPU Token"],
                [/^hf_flux_([1-5])$/, "HF Router Token"],
                [/^fal_flux_([1-5])$/, "Fal.ai Key"],
                [/^pollinations_flux_([1-5])$/, "Pollinations Key"],
                [/^groq_([1-5])$/, "Groq Key"],
                [/^gemini_([1-5])$/, "Gemini Key"],
                [/^openrouter_([1-5])$/, "OpenRouter Key"],
                [/^openai_([1-5])$/, "OpenAI Key"],
                [/^anthropic_([1-5])$/, "Anthropic Key"],
                [/^tavily_([1-5])$/, "Tavily Key"],
              ];
              for (const [rx, labelBase] of numberedMap) {
                const m = p.match(rx);
                if (m) return `${labelBase} #${m[1]}`;
              }
              const map = {
                cloudflare_flux: "Cloudflare Token #1",
                hf_zerogpu_flux: "HF ZeroGPU Flux",
                hf_flux: "HF Inference Router",
                fal_flux: "Fal.ai Flux",
                pollinations_flux: "Pollinations Flux",
                image_router: "Image Fallback Router",
                tavily_images: "Tavily News Photos",
                pixabay: "Pixabay HD Photos",
                unsplash: "Unsplash HD Photos",
                llm_failover: "AI Writer Failover",
                system_tts: "Indian Neural TTS",
                elevenlabs: "ElevenLabs TTS",
                tavily: "Tavily Search",
                slicer_rss: "Free Google News RSS",
                groq: "Groq AI",
                gemini: "Google Gemini",
                openrouter: "OpenRouter",
                openai: "OpenAI",
                anthropic: "Claude / Anthropic",
              };
              return map[p] || p;
            };

            const parseClientFailover = (fo) => {
              if (fo?.from_source && fo?.to_target) return fo;
              const prov = String(fo?.provider || "");
              const det = String(fo?.details || "").trim();
              const cfM = prov.match(/^cloudflare_flux_([1-5])$/) || det.match(/(?:cf_|CF\s*#?)([1-5])/i);
              const cfSlot = cfM ? Number(cfM[1]) : 0;
              let stage = "Pipeline Fallback";
              if (prov === "llm_failover") stage = "AI Writer (LLM)";
              else if (cfSlot) stage = `Cloudflare #${cfSlot} (Image)`;
              else if (["fal_flux", "hf_flux", "hf_zerogpu_flux", "pollinations_flux", "image_router", "openrouter", "gemini", "openai"].includes(prov)) stage = "Scene Image Gen";
              else if (prov === "system_tts" || prov === "elevenlabs") stage = "Voice / TTS";
              else if (prov === "tavily" || prov === "slicer_rss") stage = "News Search";

              const parts = det.split("|").map((s) => s.trim()).filter(Boolean);
              const routeSeg = parts[0] || det;
              const arrowM = routeSeg.match(/^(.+?)\s*(?:->|→)\s*(.+)$/);
              const fromSource = arrowM ? arrowM[1].trim() : (cfSlot ? `CF Token #${cfSlot}` : friendlyProviderName(prov, det));
              const toTarget = arrowM ? arrowM[2].trim() : (det.includes("next CF") ? `CF Token #${cfSlot + 1}` : "Configured Backup");
              let reason = "";
              let chain = "";
              for (const seg of parts.slice(1)) {
                if (/^reason:/i.test(seg)) reason = seg.replace(/^reason:\s*/i, "").trim();
                else if (/^(?:chain|tried):/i.test(seg)) chain = seg.replace(/^(?:chain|tried):\s*/i, "").trim();
                else if (!reason) reason = seg;
              }
              if (!reason && !arrowM) reason = det;
              return { ...fo, cf_slot: cfSlot, stage, from_source: fromSource, to_target: toTarget, reason: reason || "Quota / network fallback", chain };
            };

            // Build Cloudflare #1, #2, #3 cards (uses server `cloudflare_pool` or derives from `events_log` if Edge hasn't redeployed yet)
            const cfPoolCards = Array.isArray(data.cloudflare_pool) && data.cloudflare_pool.length > 0
              ? data.cloudflare_pool
              : [1, 2, 3].map((slotNum) => {
                  let imgs = 0;
                  let fbs = 0;
                  let lastAt = "";
                  let lastOk = "";
                  let lastFb = "";
                  for (const ev of data.events_log || []) {
                    const p = String(ev.provider || "");
                    const d = String(ev.details || "");
                    const matchSlot =
                      p === `cloudflare_flux_${slotNum}` ||
                      (p === "cloudflare_flux" && (d.includes(`cf_${slotNum}`) || d.includes(`CF #${slotNum}`) || (slotNum === 1 && !/cf_[2-5]|CF #[2-5]/i.test(d))));
                    if (!matchSlot) continue;
                    if (ev.metric === "generated_images") {
                      imgs += Number(ev.amount || 0);
                      if (!lastAt) lastAt = ev.created_at;
                      if (!lastOk) lastOk = d;
                    } else if (ev.metric === "fallbacks" || ev.metric === "failover") {
                      fbs += Number(ev.amount || 0);
                      if (!lastAt) lastAt = ev.created_at;
                      if (!lastFb) lastFb = d;
                    }
                  }
                  return {
                    slot: slotNum,
                    provider_id: `cloudflare_flux_${slotNum}`,
                    status: fbs > 0 ? "fallback" : imgs > 0 ? "active" : "standby",
                    configured: imgs > 0 || fbs > 0,
                    token_key: slotNum === 1 ? "CLOUDFLARE_API_TOKEN" : `CLOUDFLARE_API_TOKEN_${slotNum}`,
                    account_hint: "",
                    token_hint: "",
                    images_generated: imgs,
                    fallbacks: fbs,
                    last_used_at: lastAt,
                    last_success_detail: lastOk,
                    last_fallback_detail: lastFb,
                  };
                });

            const parsedFailovers = (data.failovers || []).map(parseClientFailover);
            const filteredFailovers = parsedFailovers.filter((fo) => {
              if (failoverFilter === "all") return true;
              if (failoverFilter === "cloudflare") return Boolean(fo.cf_slot) || /cloudflare|CF\s*#?[1-5]/i.test(`${fo.provider} ${fo.details}`);
              if (failoverFilter === "image") return /Image|Cloudflare|Video/i.test(fo.stage);
              if (failoverFilter === "llm") return fo.provider === "llm_failover" || /Writer/i.test(fo.stage);
              if (failoverFilter === "tts") return /Voice|TTS/i.test(fo.stage);
              if (failoverFilter === "search") return /Search/i.test(fo.stage);
              return true;
            });

            const filteredEvents = (data.events_log || []).filter((ev) => {
              if (!logSearch.trim()) return true;
              const q = logSearch.trim().toLowerCase();
              const friendly = friendlyProviderName(ev.provider, ev.details);
              return `${ev.provider} ${friendly} ${ev.metric} ${ev.details || ""}`.toLowerCase().includes(q);
            });

            const exactTimeFmt = (iso) => {
              if (!iso) return "—";
              try {
                return new Intl.DateTimeFormat("en-IN", {
                  timeZone: readPrefs().timezone || "Asia/Kolkata",
                  dateStyle: "medium",
                  timeStyle: "medium",
                }).format(new Date(iso));
              } catch {
                return formatDate(iso);
              }
            };

            const totalTokens = (data.summary || [])
              .filter((s) => s.metric === "input_tokens" || s.metric === "output_tokens")
              .reduce((acc, s) => acc + Number(s.total || 0), 0);
            const totalImages = (data.summary || [])
              .filter((s) => s.metric === "generated_images" || s.metric === "fetched_images")
              .reduce((acc, s) => acc + Number(s.total || 0), 0);
            const totalVideos = (data.status_totals || []).reduce((acc, s) => acc + Number(s.total || 0), 0);
            const totalFailures = (data.failures || []).reduce((acc, r) => acc + Number(r.total || 0), 0);

            // Keep the main chart clean: exclude internal debug/fallback noise unless user explicitly filters for it,
            // and cap to the top 6 active series so the legend never explodes into 22 pills!
            const rawUsagePts = data.usage_daily || [];
            const noisyMetrics = new Set(["fallbacks", "failover", "token_status", "duplicates_prevented"]);
            const filteredUsagePts =
              metric !== "all"
                ? rawUsagePts
                : rawUsagePts.filter((p) => !noisyMetrics.has(String(p.metric || "")));
            const seriesSums = new Map();
            for (const p of filteredUsagePts) {
              const sName = p.series || "Total";
              seriesSums.set(sName, (seriesSums.get(sName) || 0) + Number(p.total || 0));
            }
            const topSixSeries = new Set(
              [...seriesSums.entries()]
                .sort((a, b) => b[1] - a[1])
                .slice(0, 6)
                .map(([k]) => k)
            );
            const cleanUsageDaily = filteredUsagePts.filter((p) => topSixSeries.has(p.series || "Total"));

            return (
              <>
                {refreshing && !(data.summary || []).length ? (
                  <PageStructureSkeleton page="Analytics" />
                ) : (
                  <section className="metrics-grid compact-metrics" style={{ marginBottom: "16px" }}>
                    <Metric label="AI Tokens Used" value={totalTokens.toLocaleString()} hint="Input + Output tokens" />
                    <Metric label="Images & Visuals" value={totalImages.toLocaleString()} hint="Generated + Editorial photos" />
                    <Metric label="Videos Processed" value={totalVideos.toLocaleString()} hint={totalFailures === 0 ? "100% healthy" : `${totalFailures} failed`} />
                    <Metric
                      label="Failures"
                      value={totalFailures.toLocaleString()}
                      hint={parsedFailovers.length > 0 ? `${parsedFailovers.length} auto-fallback(s)` : "Zero fallbacks"}
                    />
                  </section>
                )}

                <section className="analytics-grid" style={{ marginBottom: "16px" }}>
                  <article className="panel" style={{ gridColumn: "1 / -1" }}>
                    <LineChart
                      points={cleanUsageDaily}
                      label="Top AI & media usage over time (hover for exact values)"
                      empty="No usage recorded in this time window."
                    />
                  </article>

                  <article className="panel" style={totalFailures === 0 ? { gridColumn: "1 / -1" } : undefined}>
                    <LineChart
                      points={data.job_daily || []}
                      label="Video outcomes over time"
                      empty="No video runs in this period."
                    />
                  </article>

                  {totalFailures > 0 && (
                    <article className="panel">
                      <div className="chart-heading">
                        <span>Failure reasons</span>
                        <strong>{totalFailures}</strong>
                      </div>
                      {(data.failures || []).map((row) => (
                        <div key={row.reason} style={{ margin: "12px 0" }}>
                          <div style={{ display: "flex", justifyContent: "space-between", fontSize: ".84rem", marginBottom: "6px" }}>
                            <span>{row.reason}</span>
                            <strong>{row.total}</strong>
                          </div>
                          <progress
                            style={{ width: "100%", height: "8px", accentColor: "var(--danger)" }}
                            max={Math.max(...data.failures.map((r) => r.total), 1)}
                            value={row.total}
                          />
                        </div>
                      ))}
                    </article>
                  )}
                </section>

                <details className="panel" style={{ marginBottom: "14px", padding: "12px 16px" }}>
                  <summary style={{ cursor: "pointer", fontWeight: 600, display: "flex", justifyContent: "space-between", alignItems: "center", gap: "10px", listStyle: "none" }}>
                    <span>▸ API Key Pools Health (Cloudflare #1–#3{(data.multi_key_pools || []).length ? ` · ${data.multi_key_pools.map((g) => g.title).join(", ")}` : ""})</span>
                    <span style={{ display: "inline-flex", gap: "6px", flexWrap: "wrap" }}>
                      {cfPoolCards.map((cf) => (
                        <span
                          key={cf.slot}
                          style={{
                            fontSize: "0.72rem",
                            fontWeight: 600,
                            padding: "2px 8px",
                            borderRadius: "999px",
                            background: cf.status === "active" ? "rgba(16,185,129,0.14)" : cf.status === "fallback" ? "rgba(245,158,11,0.16)" : "rgba(148,163,184,0.15)",
                            color: cf.status === "active" ? "#047857" : cf.status === "fallback" ? "#b45309" : "#64748b",
                          }}
                        >
                          CF #{cf.slot}: {Number(cf.images_generated || 0)} img
                        </span>
                      ))}
                    </span>
                  </summary>

                  <div style={{ marginTop: "14px", display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "10px" }}>
                    {cfPoolCards.map((cf) => (
                      <div
                        key={cf.slot}
                        style={{
                          padding: "10px 12px",
                          borderRadius: "10px",
                          border: "1px solid var(--line, #e2e8f0)",
                          background: "var(--surface-subtle, rgba(148,163,184,0.04))",
                          fontSize: "0.82rem",
                          display: "grid",
                          gap: "4px",
                        }}
                      >
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                          <strong>Cloudflare #{cf.slot}</strong>
                          <span className="muted" style={{ fontSize: "0.73rem" }}>{cf.status}</span>
                        </div>
                        <div className="muted" style={{ fontSize: "0.76rem" }}>
                          Images: <strong>{Number(cf.images_generated || 0)}</strong> · Fallbacks: <strong>{Number(cf.fallbacks || 0)}</strong>
                        </div>
                      </div>
                    ))}
                    {(data.multi_key_pools || []).flatMap((grp) =>
                      grp.slots.map((sl) => (
                        <div
                          key={`${grp.id}-${sl.slot}`}
                          style={{
                            padding: "10px 12px",
                            borderRadius: "10px",
                            border: "1px solid var(--line, #e2e8f0)",
                            background: "var(--surface-subtle, rgba(148,163,184,0.04))",
                            fontSize: "0.82rem",
                            display: "grid",
                            gap: "4px",
                          }}
                        >
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                            <strong>{grp.title} #{sl.slot}</strong>
                            <span className="muted" style={{ fontSize: "0.73rem" }}>{sl.status}</span>
                          </div>
                          <div className="muted" style={{ fontSize: "0.76rem" }}>
                            {grp.unit_label}: <strong>{Number(sl.usage_total || 0).toLocaleString()}</strong> · Fallbacks: <strong>{Number(sl.fallbacks || 0)}</strong>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </details>

                <details className="panel" style={{ marginBottom: "14px", padding: "12px 16px" }}>
                  <summary style={{ cursor: "pointer", fontWeight: 600, display: "flex", justifyContent: "space-between", alignItems: "center", listStyle: "none" }}>
                    <span>▸ Auto-Fallback &amp; Routing History ({parsedFailovers.length})</span>
                    <span className="muted" style={{ fontSize: "0.78rem" }}>Click to expand</span>
                  </summary>
                  <div style={{ marginTop: "12px" }}>
                    {parsedFailovers.length > 0 && (
                      <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", marginBottom: "10px" }}>
                        {[
                          ["all", `All (${parsedFailovers.length})`],
                          ["cloudflare", "Cloudflare"],
                          ["image", "Images"],
                          ["llm", "AI Writer"],
                          ["tts", "Voice"],
                          ["search", "Search"],
                        ].map(([fk, flabel]) => (
                          <button
                            key={fk}
                            type="button"
                            onClick={() => setFailoverFilter(fk)}
                            style={{
                              padding: "3px 9px",
                              borderRadius: "999px",
                              fontSize: "0.74rem",
                              fontWeight: 600,
                              cursor: "pointer",
                              border: failoverFilter === fk ? "1px solid #2563eb" : "1px solid var(--line, #cbd5e1)",
                              background: failoverFilter === fk ? "rgba(37,99,235,0.12)" : "transparent",
                              color: failoverFilter === fk ? "#1d4ed8" : "inherit",
                            }}
                          >
                            {flabel}
                          </button>
                        ))}
                      </div>
                    )}
                    {filteredFailovers.length > 0 ? (
                      <div className="table-scroll" style={{ maxHeight: "300px", overflowY: "auto" }}>
                        <table className="lm-table">
                          <thead>
                            <tr>
                              <th>Time</th>
                              <th>Stage</th>
                              <th>From → To</th>
                              <th>Reason</th>
                            </tr>
                          </thead>
                          <tbody>
                            {filteredFailovers.slice(0, 60).map((fo, idx) => (
                              <tr key={`${fo.created_at}-${idx}`}>
                                <td style={{ whiteSpace: "nowrap", fontSize: "0.78rem" }}>{exactTimeFmt(fo.created_at)}</td>
                                <td style={{ fontSize: "0.78rem", fontWeight: 600 }}>{fo.stage}</td>
                                <td style={{ fontSize: "0.78rem" }}>{fo.from_source} → {fo.to_target}</td>
                                <td className="muted" style={{ fontSize: "0.78rem" }}>{fo.reason}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ) : (
                      <p className="muted" style={{ margin: 0, fontSize: "0.84rem" }}>No fallbacks recorded in this window.</p>
                    )}
                  </div>
                </details>

                {data.events_log?.length > 0 && (
                  <details className="panel" style={{ padding: "12px 16px" }}>
                    <summary style={{ cursor: "pointer", fontWeight: 600, display: "flex", justifyContent: "space-between", alignItems: "center", listStyle: "none" }}>
                      <span>▸ Raw API Transaction Log ({filteredEvents.length})</span>
                      <span className="muted" style={{ fontSize: "0.78rem" }}>Click to expand</span>
                    </summary>
                    <div style={{ marginTop: "12px" }}>
                      <input
                        style={{ maxWidth: "300px", width: "100%", marginBottom: "10px" }}
                        value={logSearch}
                        onChange={(e) => setLogSearch(e.target.value)}
                        placeholder="Filter transactions…"
                      />
                      <div className="table-scroll" style={{ maxHeight: "320px", overflowY: "auto" }}>
                        <table className="lm-table">
                          <thead>
                            <tr>
                              <th>Time</th>
                              <th>Provider</th>
                              <th>Metric</th>
                              <th>Amount</th>
                              <th>Details</th>
                            </tr>
                          </thead>
                          <tbody>
                            {filteredEvents.slice(0, 100).map((ev, idx) => (
                              <tr key={`${ev.created_at}-${idx}`}>
                                <td style={{ whiteSpace: "nowrap", fontSize: "0.78rem" }}>{exactTimeFmt(ev.created_at)}</td>
                                <td style={{ fontSize: "0.8rem", fontWeight: 600 }}>{friendlyProviderName(ev.provider, ev.details)}</td>
                                <td style={{ fontSize: "0.78rem" }}>{String(ev.metric || "").replaceAll("_", " ")}</td>
                                <td style={{ fontSize: "0.8rem" }}><strong>{Number(ev.amount || 0).toLocaleString()}</strong></td>
                                <td className="muted" style={{ fontSize: "0.78rem", wordBreak: "break-word" }}>{ev.details || "—"}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  </details>
                )}
              </>
            );
          })()}
        </>
      )}
    </>
  );
}

function Voices({ voices, session, reload, notify }) {
  const [filter, setFilter] = useState("All");
  const [form, setForm] = useState({ name: "", language: "English", voice_id: "" });
  const [editing, setEditing] = useState(null);
  const [busy, setBusy] = useState(false);

  const filtered = voices.filter((v) => filter === "All" || v.language === filter);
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
              <button key={x} type="button" className={filter === x ? "active" : ""} onClick={() => setFilter(x)}>
                {x}
              </button>
            ))}
          </div>
        </div>

        <div className="voice-grid">
          {filtered.map((v) => {
            const custom = isCustomVoice(v);
            return (
              <article className="voice-card" key={v.id}>
                <span className="voice-avatar">{v.name.slice(0, 2).toUpperCase()}</span>
                <div className="voice-info">
                  <strong>{v.name}</strong>
                  <p>{v.language} · {v.provider || "Saved profile"}</p>
                  {custom && v.voice_id && <small className="voice-id-chip">ID: {v.voice_id}</small>}
                </div>
                {custom && (
                  <div className="voice-actions">
                    <button
                      type="button"
                      className="secondary compact-btn"
                      disabled={busy}
                      onClick={() => setEditing({ id: v.id, name: v.name, language: v.language || "English", voice_id: v.voice_id || "" })}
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
              <button className="primary" disabled={busy}>Save changes</button>
              <button type="button" className="secondary" onClick={() => setEditing(null)}>Cancel</button>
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
            <input required placeholder="Paste voice ID from ElevenLabs" value={form.voice_id} onChange={(e) => setForm({ ...form, voice_id: e.target.value })} />
          </label>
          <div className="span-two form-actions-row">
            <button className="primary" disabled={busy}>Save voice</button>
          </div>
        </form>
      </details>
    </>
  );
}

function Customization({ settings, session, reload, notify, navigate }) {
  const [form, setForm] = useState(() => ({
    ...emptyStore.settings,
    ...(settings || {}),
    cities: parseCities(settings),
  }));
  const [editorialSeed, setEditorialSeed] = useState("");
  const [ideaBusy, setIdeaBusy] = useState(false);

  useEffect(() => {
    setForm({
      ...emptyStore.settings,
      ...(settings || {}),
      cities: parseCities(settings),
    });
  }, [settings]);

  const change = (k, v) => setForm((x) => ({ ...x, [k]: v }));
  const providerConfig = buildProviderConfig(form);
  const cinematicModels = buildCinematicModels(form);
  const selectedProvider = form.llm_provider || "groq";
  const providerMeta = providerConfig[selectedProvider] || BASE_PROVIDER_CONFIG.groq;

  const currentModelField = String(selectedProvider).startsWith("custom:")
    ? "custom_active_model"
    : selectedProvider === "anthropic"
    ? "anthropic_model"
    : selectedProvider === "groq"
    ? "groq_model"
    : selectedProvider === "openrouter"
    ? "openrouter_model"
    : selectedProvider === "openai"
    ? "openai_model"
    : "gemini_model";

  const currentModelValue = String(selectedProvider).startsWith("custom:")
    ? form.custom_ai_models?.[selectedProvider] || providerMeta.defaultModel
    : form[currentModelField] || providerMeta.defaultModel;

  const generateEditorialRule = async () => {
    setIdeaBusy(true);
    try {
      const rawSeed = editorialSeed.trim();
      const isAutoDur = form.duration === "auto" || String(form.duration) === "0";
      const effDur = isAutoDur ? "auto" : Math.max(20, Number(form.duration || 45));
      const durDesc = isAutoDur ? "flexible Auto-duration (20s+ scaled dynamically to story depth — never artificially capped at 60s)" : `${effDur}-second (${Math.max(4, Math.round(Number(effDur) / 7.5))} scene beats)`;
      const pacingSpec = buildDurationPacingDirective(effDur, form.audio_language, false, rawSeed);
      const expandedSeed = rawSeed
        ? `User request: "${rawSeed}". Expand this (even if 1 word, entertainment, news, sports, or explainer) into a complete, actionable ${durDesc} broadcast editorial & pacing rule in ${form.audio_language} covering hook style, beat-by-beat factual depth with real names/dates, visual framing, and closing CTA. ${pacingSpec}`
        : `Create a high-retention ${durDesc} broadcast editorial rule for ${form.country || "IN"} in ${form.audio_language} covering news, entertainment, tech, and culture with real verified facts. ${pacingSpec}`;
      const res = await callApi(
        "generate_idea",
        {
          target: "editorial",
          editorial_seed: expandedSeed,
          current_guidance: rawSeed ? "" : (form.editorial_rule || ""),
          cities: form.cities,
          country: form.country,
          duration: effDur,
          duration_mode: isAutoDur ? "auto" : "fixed",
          audio_language: form.audio_language,
          llm_provider: selectedProvider,
          llm_model: currentModelValue,
        },
        session
      );
      if (res.guidance) {
        change("editorial_rule", res.guidance);
        notify(`Generated ${formatDurationTag(effDur)} editorial rule from "${rawSeed || "defaults"}"! Click Save customization to keep it.`);
      }
    } catch (err) {
      notify(err.message, "error");
    } finally {
      setIdeaBusy(false);
    }
  };

  const save = async (e) => {
    e.preventDefault();
    try {
      const nextCustomModels = String(selectedProvider).startsWith("custom:")
        ? { ...(form.custom_ai_models || {}), [selectedProvider]: currentModelValue }
        : form.custom_ai_models || {};

      const payload = {
        ...form,
        cities: form.cities,
        city: form.cities.join(", "),
        custom_ai_models: nextCustomModels,
        active_model: currentModelValue,
      };
      await callApi("save_settings", { settings: payload }, session);
      notify(`Saved ${providerMeta.label} (${currentModelValue}) · ${formatDurationTag(form.duration)} default.`);
      reload();
    } catch (err) {
      notify(err.message, "error");
    } finally {
      setIdeaBusy(false);
    }
  };

  return (
    <form onSubmit={save}>
      <details className="panel collapsible" open>
        <summary>1. Default video output (used by Scheduled runs, Generate form & AI Rule)</summary>
        <div className="details-body two-col">
          <label>
            Audio
            <select value={form.audio_language} onChange={(e) => change("audio_language", e.target.value)}>
              <option>English</option>
              <option>Hindi</option>
            </select>
          </label>
          <label>
            Subtitles / Captions
            <select value={form.subtitle_language} onChange={(e) => change("subtitle_language", e.target.value)}>
              <option value="Hindi">Hindi</option>
              <option value="English">English</option>
              <option value="None">None (No captions on video)</option>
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
          <DurationPicker
            label="Default duration (20s+ or auto)"
            value={form.duration}
            onChange={(val) => change("duration", val)}
          />
          <div className="span-two" style={{ display: "flex", flexWrap: "wrap", gap: "18px", paddingTop: "6px" }}>
            <label className="check" style={{ margin: 0 }}>
              <input
                type="checkbox"
                checked={form.publish_to_youtube !== false}
                onChange={(e) => change("publish_to_youtube", e.target.checked)}
              />
              <span>▶ Default publish to YouTube Shorts</span>
            </label>
            <label className="check" style={{ margin: 0 }}>
              <input
                type="checkbox"
                checked={Boolean(form.publish_to_instagram)}
                onChange={(e) => change("publish_to_instagram", e.target.checked)}
              />
              <span>📸 Default publish to Instagram Professional Account (Reels)</span>
            </label>
            <label className="check" style={{ margin: 0 }}>
              <input
                type="checkbox"
                checked={form.instagram_share_to_feed !== false}
                onChange={(e) => change("instagram_share_to_feed", e.target.checked)}
              />
              <span>Share Reels to Instagram main grid</span>
            </label>
          </div>
        </div>
      </details>

      <details className="panel collapsible" open>
        <summary>2. Content, country, multi-city coverage & editorial rule</summary>
        <div className="details-body two-col">
          <label>
            Country
            <select value={form.country || "IN"} onChange={(e) => change("country", e.target.value)}>
              <option value="IN">India (IN)</option>
              <option value="US">United States (US)</option>
              <option value="GB">United Kingdom (GB)</option>
              <option value="AE">UAE (AE)</option>
              <option value="SG">Singapore (SG)</option>
            </select>
          </label>
          <div className="span-two">
            <label>
              Cities <span className="optional">(add multiple cities or leave empty for entire nation)</span>
              <CityMultiInput cities={form.cities || []} country={form.country || "IN"} onChange={(next) => change("cities", next)} />
            </label>
          </div>
          <div className="span-two idea-field-block">
            <label style={{ marginBottom: "4px" }}>
              Rule prompt / style direction <span className="optional">(uses {form.audio_language} · {formatDurationTag(form.duration)} · {form.country || "IN"} above)</span>
              <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", marginTop: "6px" }}>
                <input
                  style={{ flex: "1 1 280px" }}
                  value={editorialSeed}
                  onChange={(e) => setEditorialSeed(e.target.value)}
                  placeholder="Example: Fast investigative tone, highlight citizen wallet impact, zero filler…"
                />
                <button
                  type="button"
                  className="ai-idea-btn"
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "6px",
                    padding: "7px 14px",
                    fontSize: "0.82rem",
                    fontWeight: 600,
                    borderRadius: "999px",
                    border: "1px solid rgba(37, 99, 235, 0.35)",
                    background: "rgba(37, 99, 235, 0.1)",
                    color: "#2563eb",
                    cursor: ideaBusy ? "wait" : "pointer",
                  }}
                  disabled={ideaBusy}
                  onClick={generateEditorialRule}
                >
                  {ideaBusy ? "✨ Writing rule…" : "✨ AI Generate Rule"}
                </button>
              </div>
            </label>
            <span style={{ fontWeight: 600, fontSize: "0.92rem" }}>Default editorial rule</span>
            <textarea
              value={form.editorial_rule ?? "Informative, family-safe, source-backed and useful."}
              onChange={(e) => change("editorial_rule", e.target.value)}
              maxLength="1200"
              rows={5}
            />
          </div>
        </div>
      </details>


      <details className="panel collapsible" open>
        <summary>AI model & narration provider</summary>
        <div className="details-body two-col">
          <label>
            AI provider (includes custom: providers)
            <select
              value={selectedProvider}
              onChange={(e) => {
                const nextProv = e.target.value;
                const cfg = providerConfig[nextProv] || BASE_PROVIDER_CONFIG.groq;
                if (nextProv.startsWith("custom:")) {
                  setForm((prev) => ({
                    ...prev,
                    llm_provider: nextProv,
                    custom_ai_models: {
                      ...(prev.custom_ai_models || {}),
                      [nextProv]: prev.custom_ai_models?.[nextProv] || cfg.defaultModel,
                    },
                  }));
                  return;
                }
                const field =
                  nextProv === "anthropic"
                    ? "anthropic_model"
                    : nextProv === "groq"
                    ? "groq_model"
                    : nextProv === "openrouter"
                    ? "openrouter_model"
                    : nextProv === "openai"
                    ? "openai_model"
                    : "gemini_model";
                setForm((prev) => ({
                  ...prev,
                  llm_provider: nextProv,
                  [field]: prev[field] || cfg.defaultModel,
                }));
              }}
            >
              {Object.entries(providerConfig).map(([key, cfg]) => (
                <option value={key} key={key}>{cfg.label}</option>
              ))}
            </select>
          </label>

          <label>
            Narration provider
            <select value={form.tts_provider || "local"} onChange={(e) => change("tts_provider", e.target.value)}>
              <option value="local">Free natural / local voice</option>
              <option value="auto">ElevenLabs with local fallback</option>
              <option value="elevenlabs">ElevenLabs only</option>
            </select>
          </label>

          <label>
            {providerMeta.label} model (preset)
            <select
              value={providerMeta.models.some((m) => m.value === currentModelValue) ? currentModelValue : ""}
              onChange={(e) => {
                if (!e.target.value) return;
                if (String(selectedProvider).startsWith("custom:")) {
                  setForm((prev) => ({
                    ...prev,
                    custom_ai_models: { ...(prev.custom_ai_models || {}), [selectedProvider]: e.target.value },
                  }));
                } else {
                  change(currentModelField, e.target.value);
                }
              }}
            >
              {providerMeta.models.map((m) => (
                <option value={m.value} key={m.value}>{m.label}</option>
              ))}
              {!providerMeta.models.some((m) => m.value === currentModelValue) && (
                <option value="">Custom: {currentModelValue}</option>
              )}
            </select>
          </label>

          <label>
            Selected {providerMeta.label} model ID (editable)
            <input
              value={currentModelValue}
              onChange={(e) => {
                if (String(selectedProvider).startsWith("custom:")) {
                  setForm((prev) => ({
                    ...prev,
                    custom_ai_models: { ...(prev.custom_ai_models || {}), [selectedProvider]: e.target.value },
                  }));
                } else {
                  change(currentModelField, e.target.value);
                }
              }}
              placeholder={providerMeta.defaultModel}
            />
          </label>

          {selectedProvider === "gemini" && (
            <label className="span-two">
              Gemini fallback model ID
              <input
                value={form.gemini_fallback_model || "gemini-3.5-flash-lite"}
                onChange={(e) => change("gemini_fallback_model", e.target.value)}
                placeholder="gemini-3.5-flash-lite"
              />
            </label>
          )}

          <label className="span-two">
            Default 100% AI Cinematic Film Engine (includes custom Video APIs)
            <select
              value={form.cinematic_model || "free-flux-cinema"}
              onChange={(e) => change("cinematic_model", e.target.value)}
            >
              {cinematicModels.map((cm) => (
                <option value={cm.value} key={cm.value}>{cm.label}</option>
              ))}
            </select>
            <small className="muted">
              Start with <strong>Free Flux Photoreal 9:16</strong> (100% free, zero extra keys). Your selected AI provider ({providerMeta.label}) always writes the cinematic shot prompts.
            </small>
          </label>

          <label className="span-two">
            Default AI & Tavily credit savings: <strong>{form.ai_savings_percent || 0}%</strong>
            <input
              type="range"
              min="0"
              max="90"
              step="10"
              value={form.ai_savings_percent || 0}
              onChange={(e) => change("ai_savings_percent", Number(e.target.value))}
            />
            <small className="muted">
              0% = full AI · 30% = prompt slicer · 60% = free RSS + local subtitle translator · 90% = Python extractive script slicer.
            </small>
          </label>

          <div className="span-two">
            <small className="muted">
              Active model: <strong>{currentModelValue}</strong> · Secret: <strong>{providerMeta.secretKey}</strong> ·{" "}
              <button type="button" className="text-action" style={{ padding: 0 }} onClick={() => navigate("Secrets")}>
                Manage {providerMeta.secretKey} in Secrets →
              </button>
            </small>
          </div>
        </div>
      </details>

      <div className="save-bar">
        <button className="primary">Save customization</button>
      </div>
    </form>
  );
}

function Schedule({ settings, voices = [], session, reload, notify, navigate }) {
  const fallback = { enabled: true, time: "09:00", days: [0, 1, 2, 3, 4, 5, 6], timezone: "Asia/Kolkata" };
  const providerConfig = buildProviderConfig(settings);
  const cinematicModels = buildCinematicModels(settings);
  const initialProv = settings?.schedule?.llm_provider || settings?.llm_provider || "groq";
  const [form, setForm] = useState(settings?.schedule || fallback);
  const [runPrefs, setRunPrefs] = useState({
    ai_film_mode: Boolean(settings?.schedule?.ai_film_mode),
    single_image: Boolean(settings?.schedule?.single_image),
    cinematic_model: settings?.schedule?.cinematic_model || settings?.cinematic_model || "free-flux-cinema",
    audio_language: settings?.schedule?.audio_language || settings?.audio_language || "English",
    subtitle_language: settings?.schedule?.subtitle_language || settings?.subtitle_language || "Hindi",
    voice_id: settings?.schedule?.voice_id ?? "",
    voice_speed: Number(settings?.schedule?.voice_speed ?? settings?.voice_speed ?? 1.05),
    voice_pitch: Number(settings?.schedule?.voice_pitch ?? settings?.voice_pitch ?? 1),
    duration: parseDurationChoice(settings?.schedule?.duration ?? settings?.duration ?? 45),
    privacy: settings?.schedule?.privacy || settings?.privacy || "private",
    llm_provider: initialProv,
    llm_model: settings?.schedule?.llm_model || getModelForProvider(initialProv, settings),
    ai_savings_percent: Number(settings?.schedule?.ai_savings_percent ?? settings?.ai_savings_percent ?? 0),
    visual_mode: settings?.schedule?.visual_mode || settings?.visual_mode || "multi_source",
    topic_mode: settings?.schedule?.topic_mode || "auto",
    manual_topic: settings?.schedule?.manual_topic || "",
    story_background: settings?.schedule?.story_background || "",
    guidance: stripInternalScheduleText(settings?.schedule?.guidance || ""),
    publish_to_youtube: settings?.schedule?.publish_to_youtube !== undefined ? settings.schedule.publish_to_youtube !== false : settings?.publish_to_youtube !== false,
    publish_to_instagram: settings?.schedule?.publish_to_instagram !== undefined ? Boolean(settings.schedule.publish_to_instagram) : Boolean(settings?.publish_to_instagram),
    instagram_share_to_feed: settings?.schedule?.instagram_share_to_feed !== undefined ? settings.schedule.instagram_share_to_feed !== false : settings?.instagram_share_to_feed !== false,
  });

  useEffect(() => {
    const prov = settings?.schedule?.llm_provider || settings?.llm_provider || "groq";
    setForm(settings?.schedule || fallback);
    setRunPrefs({
      ai_film_mode: Boolean(settings?.schedule?.ai_film_mode),
      single_image: Boolean(settings?.schedule?.single_image),
      cinematic_model: settings?.schedule?.cinematic_model || settings?.cinematic_model || "free-flux-cinema",
      audio_language: settings?.schedule?.audio_language || settings?.audio_language || "English",
      subtitle_language: settings?.schedule?.subtitle_language || settings?.subtitle_language || "Hindi",
      voice_id: settings?.schedule?.voice_id ?? "",
      voice_speed: Number(settings?.schedule?.voice_speed ?? settings?.voice_speed ?? 1.05),
      voice_pitch: Number(settings?.schedule?.voice_pitch ?? settings?.voice_pitch ?? 1),
      duration: parseDurationChoice(settings?.schedule?.duration ?? settings?.duration ?? 45),
      privacy: settings?.schedule?.privacy || settings?.privacy || "private",
      llm_provider: prov,
      llm_model: settings?.schedule?.llm_model || getModelForProvider(prov, settings),
      ai_savings_percent: Number(settings?.schedule?.ai_savings_percent ?? settings?.ai_savings_percent ?? 0),
      visual_mode: settings?.schedule?.visual_mode || settings?.visual_mode || "multi_source",
      topic_mode: settings?.schedule?.topic_mode || "auto",
      manual_topic: settings?.schedule?.manual_topic || "",
      story_background: settings?.schedule?.story_background || "",
      guidance: stripInternalScheduleText(settings?.schedule?.guidance || ""),
      publish_to_youtube: settings?.schedule?.publish_to_youtube !== undefined ? settings.schedule.publish_to_youtube !== false : settings?.publish_to_youtube !== false,
      publish_to_instagram: settings?.schedule?.publish_to_instagram !== undefined ? Boolean(settings.schedule.publish_to_instagram) : Boolean(settings?.publish_to_instagram),
      instagram_share_to_feed: settings?.schedule?.instagram_share_to_feed !== undefined ? settings.schedule.instagram_share_to_feed !== false : settings?.instagram_share_to_feed !== false,
    });
  }, [settings]);

  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [ideaBusy, setIdeaBusy] = useState(false);
  const [ideaPreview, setIdeaPreview] = useState(null);

  const isFilm = Boolean(runPrefs.ai_film_mode);
  const hasSchedBgText = Boolean((runPrefs.story_background || "").trim());
  const activeSchedManual = hasSchedBgText && runPrefs.manual_topic === (ideaPreview?.topic || "")
    ? ""
    : (runPrefs.manual_topic || "").trim();
  const schedCombined = `${activeSchedManual} ${(runPrefs.story_background || "").trim()}`.trim();
  const schedIsGenericDailyNews = !isFilm && isGenericDailyNewsDigest(schedCombined);
  const schedIsCreativeFiction = !isFilm && isPureCreativeFictionIntent(schedCombined);
  // ALWAYS show Custom background override active whenever AI Film is on OR Custom background has text!
  const hasSchedBackgroundOverride = isFilm || hasSchedBgText;
  const upcoming = getUpcomingRunsIST(form, 5);
  const activeProvCfg = providerConfig[runPrefs.llm_provider] || BASE_PROVIDER_CONFIG.groq;
  const compatibleVoices = (voices || []).filter(
    (v) => v.language === runPrefs.audio_language || v.language === "Multilingual"
  );

  const toggle = (day) =>
    setForm((x) => ({
      ...x,
      days: x.days.includes(day) ? x.days.filter((d) => d !== day) : [...x.days, day].sort(),
    }));

  const generateScheduleIdea = async (selectedHeadline = "") => {
    const forced = typeof selectedHeadline === "string" ? selectedHeadline.trim() : "";
    setIdeaBusy(true);
    const effectiveDuration = parseBriefDurationOverride(schedCombined, runPrefs.duration);

    if (forced) {
      setRunPrefs((p) => ({
        ...p,
        topic_mode: "manual",
        manual_topic: forced.slice(0, 160),
        guidance: "Writing tailored direction…",
      }));
    }

    try {
      const bg = (runPrefs.story_background || "").trim();
      const rawManual = bg && runPrefs.manual_topic === (ideaPreview?.topic || "")
        ? ""
        : (runPrefs.manual_topic || "").trim();
      const rawGuid = bg && runPrefs.guidance === (ideaPreview?.guidance || "")
        ? ""
        : (runPrefs.guidance || "").trim();
      const schedSubject = forced || (rawManual && bg ? `${rawManual} — ${bg}` : bg || rawManual);
      const pacingMandate = buildDurationPacingDirective(effectiveDuration, runPrefs.audio_language, isFilm, schedSubject || rawGuid);
      const isRepeatClick = !forced && !bg && Boolean(ideaPreview) && (runPrefs.manual_topic || "").trim() === (ideaPreview.topic || "");
      const isSpecificSchedQuery = Boolean(schedSubject) && !schedIsGenericDailyNews && !isRepeatClick;

      const effectiveStoryBg = (isFilm || schedIsCreativeFiction)
        ? `${schedSubject || rawGuid}

${pacingMandate}`
        : isSpecificSchedQuery
        ? bg || schedSubject
        : "";

      const effectiveManualTopic = forced
        ? forced
        : schedIsGenericDailyNews || isRepeatClick
        ? ""
        : (isFilm || schedIsCreativeFiction)
        ? rawManual
        : schedSubject;

      const effectiveGuidance = (isFilm || schedIsCreativeFiction)
        ? (rawGuid && !isRepeatClick ? rawGuid : pacingMandate)
        : schedIsGenericDailyNews
        ? `Fetch and present today's #1 most important verified breaking news story (${schedSubject || "top national & global impact"}). Do NOT lock to old dates or school-assembly digests. ${pacingMandate}`
        : schedSubject
        ? `Research LIVE current December 2026 web facts, real names, and verified updates for: "${schedSubject}". Answer directly with concrete names and facts. ${pacingMandate}`
        : `${rawGuid && !isRepeatClick ? `${rawGuid}

` : ""}${pacingMandate}`;

      const res = await callApi(
        "generate_idea",
        {
          target: "generate",
          ai_film_mode: isFilm,
          selected_headline: forced,
          story_background: effectiveStoryBg,
          manual_topic: effectiveManualTopic,
          current_guidance: forced ? pacingMandate : effectiveGuidance,
          cities: (hasSchedBackgroundOverride || Boolean(effectiveManualTopic)) ? [] : parseCities(settings),
          country: settings?.country || "IN",
          duration: effectiveDuration === "auto" ? "auto" : Number(effectiveDuration || 45),
          duration_mode: effectiveDuration === "auto" ? "auto" : "fixed",
          require_live_search: !isFilm && !schedIsCreativeFiction,
          audio_language: runPrefs.audio_language,
          llm_provider: runPrefs.llm_provider,
          llm_model: runPrefs.llm_model,
        },
        session
      );
      const finalTopic = forced || res.topic || effectiveManualTopic || "";
      let cleanedGuidance = String(res.guidance || "");
      if (effectiveDuration !== "auto") {
        cleanedGuidance = cleanedGuidance.replace(
          /^(?:Ten|Fifteen|Twenty|Thirty|Forty-five|Sixty|\d+)-second\b/i,
          `${effectiveDuration}-second`
        );
      }
      setIdeaPreview({
        ...res,
        topic: finalTopic,
        guidance: cleanedGuidance,
        provider: res.provider || runPrefs.llm_provider,
        model: res.model || runPrefs.llm_model,
        headlines: isFilm ? [] : res.headlines || [],
      });
      setRunPrefs((p) => {
        const keepRollingDailyAuto =
          p.topic_mode === "auto" && !forced && (schedIsGenericDailyNews || isFilm || schedIsCreativeFiction || Boolean((p.story_background || "").trim()));
        return {
          ...p,
          duration: effectiveDuration,
          topic_mode: keepRollingDailyAuto ? "auto" : finalTopic ? "manual" : p.topic_mode,
          manual_topic: keepRollingDailyAuto ? "" : finalTopic || p.manual_topic,
          guidance: stripInternalScheduleText(cleanedGuidance) || p.guidance,
        };
      });
      const modelTag = res.model ? `${res.provider} · ${res.model}` : res.provider;
      notify(
        isFilm
          ? `🎬 ${formatDurationTag(effectiveDuration)} film prompt generated via ${modelTag}! Click Save schedule to lock it in.`
          : `✨ ${formatDurationTag(effectiveDuration)} scheduled idea generated via ${modelTag}! Click Save schedule to keep it.`
      );
    } catch (e) {
      notify(e.message, "error");
    } finally {
      setIdeaBusy(false);
    }
  };

  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const rawManual = (runPrefs.manual_topic || "").trim();
      const rawBg = (runPrefs.story_background || "").trim();
      const isAutoDur = runPrefs.duration === "auto" || String(runPrefs.duration) === "0";
      const wantAutoMode = (runPrefs.topic_mode === "auto" && !isFilm) || schedIsGenericDailyNews;
      const routedManual = wantAutoMode
        ? ""
        : rawManual || (isFilm || schedIsCreativeFiction ? "" : rawBg.slice(0, 160));
      const cleanScript = stripInternalScheduleText(runPrefs.guidance);

      const payload = {
        ...form,
        ...runPrefs,
        single_image: Boolean(runPrefs.single_image),
        duration: isAutoDur ? "auto" : Math.max(20, Number(runPrefs.duration || 45)),
        duration_mode: isAutoDur ? "auto" : "fixed",
        require_live_search: !isFilm && !schedIsCreativeFiction,
        topic_mode: wantAutoMode ? "auto" : (routedManual ? "manual" : runPrefs.topic_mode),
        manual_topic: routedManual,
        story_background: rawBg,
        guidance: cleanScript,
        ai_savings_percent: isFilm ? 0 : runPrefs.ai_savings_percent,
      };
      const res = await callApi("save_schedule", payload, session);
      setRunPrefs((p) => ({ ...p, guidance: cleanScript }));
      notify(res.message, "success");
      reload();
    } catch (error) {
      notify(error.message, "error");
    } finally {
      setBusy(false);
    }
  };

  const runNow = async () => {
    setTesting(true);
    try {
      const res = await callApi("run_schedule_now", {}, session);
      notify(res.message || "Scheduled generation started now!");
      reload();
      navigate("Overview");
    } catch (e) {
      notify(e.message, "error");
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="generate-layout">
      <section className="panel form-panel">
        <div className="panel-heading">
          <div>
            <span className="section-label">AUTOMATIC VIDEO CREATION · 4X AUTO-RETRY ENABLED</span>
            <h2>Schedule configuration</h2>
          </div>
          <StatusPill status={form.enabled ? "active" : "paused"} label={form.enabled ? "Scheduled" : "Paused"} />
        </div>
        <p className="muted">
          Dispatches at your exact <strong>IST minute</strong> with automatic <strong>4-attempt timeout/error retry</strong> so scheduled runs always complete reliably.
        </p>

        <form onSubmit={save}>
          <label className="check schedule-check">
            <input type="checkbox" checked={Boolean(form.enabled)} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} />
            <span>Enable automatic scheduled video creation</span>
          </label>

          <label className="narrow-field">
            Daily start time (IST)
            <input type="time" required value={form.time || "09:00"} onChange={(e) => setForm({ ...form, time: e.target.value })} />
          </label>

          <label>Active days of week</label>
          <div className="day-picker">
            {dayNames.map((name, index) => (
              <button type="button" key={name} className={form.days?.includes(index) ? "active" : ""} onClick={() => toggle(index)}>
                {name}
              </button>
            ))}
          </div>

          <label
            className="check"
            style={{
              marginTop: "14px",
              padding: "12px 14px",
              borderRadius: "12px",
              border: isFilm ? "2px solid #7c3aed" : "1px solid rgba(148,163,184,0.35)",
              background: isFilm ? "rgba(124, 58, 237, 0.09)" : "rgba(148,163,184,0.06)",
              cursor: "pointer",
            }}
          >
            <input type="checkbox" checked={isFilm} onChange={(e) => setRunPrefs((p) => ({ ...p, ai_film_mode: e.target.checked }))} />
            <div>
              <strong style={{ color: isFilm ? "#6d28d9" : "inherit" }}>
                🎬 100% AI Cinematic Film Mode (Full-screen movie short — No slides or cards)
              </strong>
              <small className="muted" style={{ display: "block", marginTop: "2px" }}>
                Generates lifelike 9:16 cinema visuals & soundscape using your chosen AI writer + Cinematic Engine below.
              </small>
            </div>
          </label>

          <label
            className="check"
            style={{
              marginTop: "10px",
              padding: "10px 14px",
              borderRadius: "12px",
              border: runPrefs.single_image ? "2px solid #0284c7" : "1px solid rgba(148,163,184,0.35)",
              background: runPrefs.single_image ? "rgba(2, 132, 199, 0.08)" : "rgba(148,163,184,0.04)",
              cursor: "pointer",
            }}
          >
            <input
              type="checkbox"
              checked={Boolean(runPrefs.single_image)}
              onChange={(e) => setRunPrefs((p) => ({ ...p, single_image: e.target.checked }))}
            />
            <div>
              <strong style={{ color: runPrefs.single_image ? "#0369a1" : "inherit" }}>
                🖼️ Single Best-Match Image Mode (Hold 1 uncropped HD image across scheduled video)
              </strong>
              <small className="muted" style={{ display: "block", marginTop: "2px" }}>
                Leave unchecked for normal multi-scene daily videos.
              </small>
            </div>
          </label>

          {isFilm && (
            <label style={{ marginTop: "12px", display: "block" }}>
              🎬 Scheduled Cinematic Video Engine
              <select value={runPrefs.cinematic_model} onChange={(e) => setRunPrefs((p) => ({ ...p, cinematic_model: e.target.value }))}>
                {cinematicModels.map((cm) => (
                  <option value={cm.value} key={cm.value}>{cm.label}</option>
                ))}
              </select>
            </label>
          )}

          <div className="two-col" style={{ marginTop: "14px" }}>
            <label>
              Scheduled AI provider (Prompt & Script)
              <select
                value={runPrefs.llm_provider}
                onChange={(e) => {
                  const nextProv = e.target.value;
                  setRunPrefs((p) => ({
                    ...p,
                    llm_provider: nextProv,
                    llm_model: getModelForProvider(nextProv, settings),
                  }));
                }}
              >
                {Object.entries(providerConfig).map(([key, cfg]) => (
                  <option value={key} key={key}>{cfg.label}</option>
                ))}
              </select>
            </label>

            <label>
              {activeProvCfg.label} model
              <input
                list="schedule-provider-models"
                value={runPrefs.llm_model}
                onChange={(e) => setRunPrefs((p) => ({ ...p, llm_model: e.target.value }))}
              />
              <datalist id="schedule-provider-models">
                {(activeProvCfg.models || []).map((m) => (
                  <option value={m.value} key={m.value}>{m.label}</option>
                ))}
              </datalist>
            </label>

            <label>
              Scheduled audio / dialogue
              <select value={runPrefs.audio_language} onChange={(e) => setRunPrefs((p) => ({ ...p, audio_language: e.target.value, voice_id: "" }))}>
                <option value="English">English</option>
                <option value="Hindi">Hindi</option>
              </select>
            </label>

            <label>
              Scheduled subtitles / captions
              <select value={runPrefs.subtitle_language} onChange={(e) => setRunPrefs((p) => ({ ...p, subtitle_language: e.target.value }))}>
                <option value="Hindi">Hindi</option>
                <option value="English">English</option>
                <option value="None">None (No captions on video)</option>
              </select>
            </label>

            <DurationPicker
              label="Scheduled duration"
              value={runPrefs.duration}
              onChange={(val) => setRunPrefs((p) => ({ ...p, duration: val }))}
            />

            <label>
              After approval (YouTube privacy)
              <select value={runPrefs.privacy} onChange={(e) => setRunPrefs((p) => ({ ...p, privacy: e.target.value }))}>
                <option value="private">Private</option>
                <option value="unlisted">Unlisted</option>
                <option value="public">Public</option>
              </select>
            </label>

            <label className="span-two">
              Scheduled topic mode
              <select
                value={runPrefs.topic_mode}
                onChange={(e) =>
                  setRunPrefs((p) => ({
                    ...p,
                    topic_mode: e.target.value,
                    manual_topic: e.target.value === "auto" ? "" : p.manual_topic,
                  }))
                }
              >
                <option value="auto">
                  {isFilm ? "⚡ Auto-invent fresh Cinematic Film concept daily" : "⚡ Automatic trending stories"}
                </option>
                <option value="manual">✍️ Fixed / AI-crafted topic or theme</option>
              </select>
            </label>

            {runPrefs.topic_mode === "manual" && (
              <label className="span-two">
                {isFilm ? "Scheduled Film title / theme" : "Scheduled topic / theme"}
                <input
                  required={!hasSchedBackgroundOverride}
                  maxLength="160"
                  value={runPrefs.manual_topic}
                  onChange={(e) => setRunPrefs((p) => ({ ...p, manual_topic: e.target.value }))}
                  placeholder={isFilm ? "Example: Minimalist Luxury Watch Macro Film at Dusk" : "Example: Daily India Tech & Startup Brief (or leave blank if using Custom background below)"}
                />
              </label>
            )}

            <label className="span-two">
              {isFilm
                ? "Film concept / mood seed (AI expands this into a full shot prompt)"
                : "Custom background / creative theme (kids rhyme, moral story, global topic — overrides cities)"}
              <textarea
                rows={3}
                maxLength="1200"
                value={runPrefs.story_background}
                onChange={(e) => setRunPrefs((p) => ({ ...p, story_background: e.target.value }))}
                placeholder={
                  isFilm
                    ? "Describe subject, mood, lighting, action, or spoken line…"
                    : "Enter a daily moral story theme, kids rhyme, product concept, or out-of-city facts. Leave topic/script blank for AI to craft a brand-new story each day, or click ✨ Generate AI Idea to preview & edit…"
                }
              />
              <small className="muted">
                {hasSchedBackgroundOverride
                  ? "Custom background active — city filters are bypassed and AI generates directly from this theme."
                  : `City coverage active: ${formatCitySummary(parseCities(settings), settings?.country || "IN")}.`}
              </small>
            </label>

            <div className="span-two idea-field-block" style={{ marginTop: 0 }}>
              {!isFilm && (
                <details
                  style={{
                    marginBottom: "8px",
                    padding: "8px 12px",
                    borderRadius: "10px",
                    border: "1px solid var(--line, #dbe3f0)",
                    background: "var(--surface-subtle, #f8fafc)",
                    fontSize: "0.81rem",
                  }}
                >
                  <summary style={{ cursor: "pointer", fontWeight: 600, listStyle: "none", display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
                    <span>▸ Daily schedule fallback rule {!runPrefs.guidance.trim() && !runPrefs.story_background.trim() ? "(Active on auto-runs)" : "(Overridden by schedule brief)"}</span>
                    <span className="muted" style={{ fontWeight: 400, fontSize: "0.75rem" }}>Click to view</span>
                  </summary>
                  <div style={{ marginTop: "8px", paddingTop: "8px", borderTop: "1px solid var(--line, #e2e8f0)", display: "flex", flexDirection: "column", gap: "8px" }}>
                    <span className="muted" style={{ whiteSpace: "pre-wrap", lineHeight: 1.45 }}>
                      {(settings?.editorial_rule || "Informative, family-safe, source-backed and useful.").trim()}
                    </span>
                    <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                      {!runPrefs.guidance.trim() && (settings?.editorial_rule || "").trim() && (
                        <button
                          type="button"
                          className="secondary compact-btn"
                          style={{ padding: "4px 10px", fontSize: "0.76rem" }}
                          onClick={() => setRunPrefs((p) => ({ ...p, guidance: settings.editorial_rule }))}
                        >
                          Copy into schedule angle
                        </button>
                      )}
                      <button
                        type="button"
                        className="secondary compact-btn"
                        style={{ padding: "4px 10px", fontSize: "0.76rem" }}
                        onClick={() => navigate("Customization")}
                      >
                        Edit in Customization
                      </button>
                    </div>
                  </div>
                </details>
              )}
              <div
                className="idea-header-row"
                style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px", flexWrap: "wrap", marginBottom: "6px" }}
              >
                <span style={{ fontWeight: 600, fontSize: "0.9rem" }}>
                  {isFilm ? "Scheduled Cinematic Director Prompt" : "Scheduled script / presentation angle"}
                </span>
                <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" }}>
                  {(runPrefs.guidance.trim() || runPrefs.manual_topic.trim()) && (
                    <button
                      type="button"
                      className="secondary compact-btn"
                      style={{ padding: "5px 10px", fontSize: "0.76rem" }}
                      onClick={() => {
                        setIdeaPreview(null);
                        setRunPrefs((p) => ({ ...p, topic_mode: "auto", manual_topic: "", guidance: "" }));
                      }}
                    >
                      ✕ Clear script (Auto-AI daily)
                    </button>
                  )}
                  <button
                    type="button"
                    className="ai-idea-btn"
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "6px",
                      padding: "7px 14px",
                      fontSize: "0.82rem",
                      fontWeight: 600,
                      borderRadius: "999px",
                      border: "1px solid rgba(37, 99, 235, 0.35)",
                      background: "rgba(37, 99, 235, 0.1)",
                      color: "#2563eb",
                      cursor: ideaBusy ? "wait" : "pointer",
                    }}
                    disabled={ideaBusy}
                    onClick={() => generateScheduleIdea("")}
                  >
                    {ideaBusy ? "✨ Generating…" : isFilm ? "🎬 Generate AI Film Prompt" : "✨ Generate AI Idea"}
                  </button>
                </div>
              </div>
              <textarea
                rows={4}
                maxLength="6000"
                style={{ width: "100%", boxSizing: "border-box", resize: "vertical" }}
                value={runPrefs.guidance}
                onChange={(e) => setRunPrefs((p) => ({ ...p, guidance: e.target.value }))}
                placeholder={
                  isFilm
                    ? "Optional one-time film prompt for the next run (leave blank for automatic daily AI generation)…"
                    : "Leave blank — AI automatically writes a brand-new script each day at run time. (Any one-time script placed here vanishes automatically once the scheduled run executes.)"
                }
              />
              <small className="muted" style={{ fontSize: "0.76rem" }}>
                {runPrefs.guidance.trim()
                  ? "One-time script queued for the next run — it will automatically clear after execution so the following day generates a fresh AI script."
                  : "✓ Auto-AI Daily Mode active: A fresh AI script will be generated automatically when the next schedule runs."}
              </small>
              {!runPrefs.guidance.trim() && settings?.schedule?.last_auto_script && (
                <details style={{ marginTop: "4px", padding: "7px 11px", borderRadius: "9px", border: "1px solid var(--line, #e2e8f0)", fontSize: "0.79rem" }}>
                  <summary style={{ cursor: "pointer", fontWeight: 600 }}>
                    ▸ Last auto-generated script ({settings.schedule.last_auto_topic || "Previous run"} · {formatDate(settings.schedule.last_auto_at)})
                  </summary>
                  <p className="muted" style={{ whiteSpace: "pre-wrap", margin: "6px 0 0", lineHeight: 1.45 }}>
                    {settings.schedule.last_auto_script}
                  </p>
                </details>
              )}
              {ideaPreview && (
                <div className="ai-idea-box">
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                    <small style={{ fontWeight: 600 }}>
                      ✨ Generated by: <strong>{ideaPreview.provider}</strong>
                      {ideaPreview.model ? <> · <code>{ideaPreview.model}</code></> : null}
                    </small>
                    <button
                      type="button"
                      style={{ border: "none", background: "transparent", color: "#2563eb", fontWeight: 600, fontSize: "0.8rem", cursor: "pointer", padding: "2px 6px" }}
                      onClick={() => setIdeaPreview(null)}
                    >
                      Hide
                    </button>
                  </div>
                  {Array.isArray(ideaPreview.headlines) && ideaPreview.headlines.length > 0 && (
                    <div className="headline-pills">
                      <small className="muted">Or click a live headline to switch scheduled topic:</small>
                      {ideaPreview.headlines.slice(0, 4).map((hl) => (
                        <button
                          type="button"
                          key={hl}
                          className="headline-pill"
                          disabled={ideaBusy}
                          onClick={() => generateScheduleIdea(hl)}
                        >
                          📰 {hl}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="two-col" style={{ marginTop: "12px" }}>
            <label>
              {isFilm ? "🎬 Scheduled Cinematic Voice" : "Scheduled voice"}
              <select value={runPrefs.voice_id} onChange={(e) => setRunPrefs((p) => ({ ...p, voice_id: e.target.value }))}>
                <option value="">{isFilm ? "Auto Cinema Cast (Multi-Character Dialogue + Deep Narrator)" : "Expressive Shorts voice (Auto)"}</option>
                {compatibleVoices.map((v) => (
                  <option value={v.id} key={v.id}>{v.name} · {v.provider}</option>
                ))}
              </select>
            </label>

            <label style={{ opacity: isFilm ? 0.42 : 1 }}>
              Visual style {isFilm ? "(AI Film active)" : ""}
              <select disabled={isFilm} value={runPrefs.visual_mode} onChange={(e) => setRunPrefs((p) => ({ ...p, visual_mode: e.target.value }))}>
                <option value="multi_source">Photos + AI scene visuals (No text on cards)</option>
                <option value="cards_only">Pure visual artwork</option>
              </select>
            </label>

            <VoicePreviewControls
              language={runPrefs.audio_language}
              voiceId={runPrefs.voice_id}
              voices={compatibleVoices}
              voiceSpeed={runPrefs.voice_speed}
              voicePitch={runPrefs.voice_pitch}
              onChangeSpeed={(v) => setRunPrefs((p) => ({ ...p, voice_speed: v }))}
              onChangePitch={(v) => setRunPrefs((p) => ({ ...p, voice_pitch: v }))}
              session={session}
              notify={notify}
            />
            <label className="span-two" style={{ opacity: isFilm ? 0.42 : 1 }}>
              Scheduled credit savings {isFilm ? "(Disabled in AI Film Mode)" : ""}: <strong>{isFilm ? 0 : runPrefs.ai_savings_percent || 0}%</strong>
              <input
                type="range"
                min="0"
                max="90"
                step="10"
                disabled={isFilm}
                value={isFilm ? 0 : runPrefs.ai_savings_percent || 0}
                onChange={(e) => setRunPrefs((p) => ({ ...p, ai_savings_percent: Number(e.target.value) }))}
              />
            </label>
          </div>

          <div
            style={{
              marginTop: "14px",
              padding: "12px",
              borderRadius: "10px",
              border: "1px solid rgba(148,163,184,0.35)",
              background: "rgba(148,163,184,0.05)",
              display: "flex",
              flexWrap: "wrap",
              gap: "16px",
            }}
          >
            <label className="check" style={{ margin: 0 }}>
              <input
                type="checkbox"
                checked={Boolean(runPrefs.publish_to_youtube)}
                onChange={(e) => setRunPrefs((p) => ({ ...p, publish_to_youtube: e.target.checked }))}
              />
              <span>▶ Upload scheduled videos to YouTube</span>
            </label>
            <label className="check" style={{ margin: 0 }}>
              <input
                type="checkbox"
                checked={Boolean(runPrefs.publish_to_instagram)}
                onChange={(e) => setRunPrefs((p) => ({ ...p, publish_to_instagram: e.target.checked }))}
              />
              <span>📸 Publish scheduled videos to Instagram Reels</span>
            </label>
          </div>

          <div className="button-row form-actions-row">
            <button className="primary" disabled={busy}>{busy ? "Saving…" : "Save schedule"}</button>
            <button type="button" className="secondary" disabled={testing} onClick={runNow}>
              {testing ? "Triggering…" : "▶ Run scheduled job now"}
            </button>
            <button type="button" className="secondary" onClick={() => navigate("History", "schedule")}>Schedule history</button>
          </div>
        </form>
      </section>

      <aside className="panel">
        <span className="section-label">UPCOMING RUNS & WORKFLOW STATUS</span>
        <h2>Live schedule status</h2>
        <div className="selection-card" style={{ marginBottom: "18px" }}>
          <dl>
            <div><dt>Exact-Minute Trigger</dt><dd style={{ color: "var(--green)" }}>Supabase pg_cron · 4x Auto-Retry</dd></div>
            <div><dt>Render Engine</dt><dd>{isFilm ? `🎬 AI Film (${runPrefs.cinematic_model})` : `${runPrefs.audio_language} · ${runPrefs.subtitle_language} subs`}</dd></div>
            <div><dt>AI Writer</dt><dd>{activeProvCfg.label} · {runPrefs.llm_model}</dd></div>
            <div><dt>Duration & Privacy</dt><dd>{formatDurationTag(runPrefs.duration)} · {runPrefs.privacy}</dd></div>
          </dl>
        </div>

        <h3 className="sub-heading">Next 5 scheduled slots</h3>
        {form.enabled && upcoming.length ? (
          <ul className="upcoming-list">
            {upcoming.map((dt, i) => (
              <li key={dt.toISOString()}>
                <span>#{i + 1}</span>
                <strong>{formatDate(dt)}</strong>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">Enable automatic creation and choose at least one day to preview upcoming slots.</p>
        )}
      </aside>
    </div>
  );
}

function Secrets({ details = {}, checkedAt, session, onCheckLive, notify, user, settings, onSettingsUpdated, refreshTick, onBusyChange }) {
  const [checkingScope, setCheckingScope] = useState(() => (!(Array.isArray(details?.__catalog) && details.__catalog.length > 0) ? "all" : ""));
  const checking = checkingScope === "all";
  const checkingWa = checkingScope === "all" || checkingScope === "whatsapp";
  const checkingTg = checkingScope === "all" || checkingScope === "telegram";
  const [syncingBoth, setSyncingBoth] = useState(false);
  const [savingSecret, setSavingSecret] = useState(false);
  const [deletingKey, setDeletingKey] = useState("");
  const [syncToGitHub, setSyncToGitHub] = useState(true);
  const [activeEditor, setActiveEditor] = useState(null);
  const [secretValue, setSecretValue] = useState("");
  const [customName, setCustomName] = useState("");
  const [catFilter, setCatFilter] = useState("essential_api");
  const [locFilter, setLocFilter] = useState("all");
  const [tzScope, setTzScope] = useState("all");
  const [tzChoice, setTzChoice] = useState(() => settings?.default_timezone || settings?.timezone || readPrefs().timezone || "Asia/Kolkata");

  useEffect(() => {
    const syncedTz = settings?.default_timezone || settings?.timezone || readPrefs().timezone;
    if (syncedTz) setTzChoice(syncedTz);
  }, [settings?.default_timezone, settings?.timezone]);
  const [auditDays, setAuditDays] = useState(3);
  const [auditAuto, setAuditAuto] = useState(true);

  // Strict per-button busy state — clicking a button on WhatsApp NEVER triggers or disables Telegram (and vice versa)
  const [busyAction, setBusyAction] = useState("");

  const [testWaPhone, setTestWaPhone] = useState("");
  const [testTgChat, setTestTgChat] = useState("");
  const [verifyTokenDraft, setVerifyTokenDraft] = useState("");
  const [waResult, setWaResult] = useState(null);
  const [tgResult, setTgResult] = useState(null);
  const [showTgSwitcher, setShowTgSwitcher] = useState(false);
  const [showWaWebhookBox, setShowWaWebhookBox] = useState(false);

  const [tgSetup, setTgSetup] = useState({
    bot_token: "",
    chat_id: "",
    webhook_secret: "",
    webhook_url: "",
    show_token: false,
    show_advanced: false,
  });
  const [waSetup, setWaSetup] = useState({
    access_token: "",
    phone_number_id: "",
    default_admin_phone: "",
    waba_id: "",
    otp_template_name: "",
    otp_template_lang: "",
    show_token: false,
  });

  const [search, setSearch] = useState("");
  const [ytOauthRedirectInput, setYtOauthRedirectInput] = useState("");
  const [ytOauthRedirectUri, setYtOauthRedirectUri] = useState("");
  const [ytOauthOpen, setYtOauthOpen] = useState(false);

  const startYoutubeOauthFlow = async () => {
    setBusyAction("yt_oauth_url");
    try {
      const res = await callApi("youtube_oauth_url", {}, session);
      if (res?.redirect_uri) setYtOauthRedirectUri(res.redirect_uri);
      setYtOauthOpen(true);
      if (res?.auth_url) {
        window.open(res.auth_url, "_blank", "noopener,noreferrer");
        notify("Google consent opened! Approve access, then copy the redirected http://localhost/?code=... URL from that tab's address bar and paste it below.");
      }
    } catch (err) {
      notify(err.message, "error");
    } finally {
      setBusyAction("");
    }
  };

  const finishYoutubeOauthExchange = async (e) => {
    e?.preventDefault?.();
    if (!ytOauthRedirectInput.trim()) {
      notify("Paste the redirected http://localhost/?code=... URL (or code) first.", "error");
      return;
    }
    setBusyAction("yt_oauth_save");
    try {
      const res = await callApi(
        "youtube_oauth_exchange",
        { code_or_url: ytOauthRedirectInput.trim(), redirect_uri: ytOauthRedirectUri },
        session
      );
      setYtOauthRedirectInput("");
      setYtOauthOpen(false);
      await runLiveCheck(false);
      notify(res.message || "Permanent YouTube OAuth token saved everywhere!");
    } catch (err) {
      notify(err.message, "error");
    } finally {
      setBusyAction("");
    }
  };

  const [dismissedEdgeNotice, setDismissedEdgeNotice] = useState(
    () => localStorage.getItem("dismissed_edge_pat_notice") === "1"
  );
  const [showVideoApiModal, setShowVideoApiModal] = useState(false);
  const [videoApiForm, setVideoApiForm] = useState({
    display_name: "",
    secret_key: "",
    secret_value: "",
    api_url: "",
    auth_header: "Authorization",
    auth_prefix: "Bearer ",
    default_model: "",
    register_custom_ai: false,
  });

  useEffect(() => {
    if (details?.__whatsapp_verify_token_hint) {
      setVerifyTokenDraft((prev) => prev || details.__whatsapp_verify_token_hint);
    }
  }, [details?.__whatsapp_verify_token_hint]);

  const formatPhonePreview = (raw) => {
    const digits = String(raw || "").replace(/[^\d]/g, "").replace(/^00+/, "");
    if (/^[6-9]\d{9}$/.test(digits)) return `91${digits}`;
    return digits;
  };

  const runLiveCheck = useCallback(
    async (showToast = false, scope = "all") => {
      const cleanScope = ["all", "whatsapp", "telegram"].includes(scope) ? scope : "all";
      setCheckingScope(cleanScope);
      if (showToast) {
        if (cleanScope !== "telegram") setWaResult(null);
        if (cleanScope !== "whatsapp") setTgResult(null);
      }
      try {
        const res = await onCheckLive?.(cleanScope);
        if (res?.details?.__whatsapp_verify_token_hint) {
          setVerifyTokenDraft(res.details.__whatsapp_verify_token_hint);
        }
        if (showToast) {
          const label = cleanScope === "whatsapp" ? "WhatsApp status" : cleanScope === "telegram" ? "Telegram status" : "all connections";
          notify(`Refreshed ${label}.`);
        }
      } catch (e) {
        if (showToast) notify(e.message, "error");
      } finally {
        setCheckingScope("");
      }
    },
    [onCheckLive, notify]
  );

  const initialCheckedRef = useRef(false);
  const lastRefreshTickRef = useRef(refreshTick);

  useEffect(() => {
    const hasCatalog = Array.isArray(details?.__catalog) && details.__catalog.length > 0;
    const ageMs = checkedAt ? Date.now() - new Date(checkedAt).getTime() : Infinity;
    if (!initialCheckedRef.current && (!hasCatalog || ageMs > 3600_000)) {
      initialCheckedRef.current = true;
      runLiveCheck(false);
      return;
    }
    if (refreshTick !== lastRefreshTickRef.current) {
      lastRefreshTickRef.current = refreshTick;
      runLiveCheck(true);
    }
  }, [checkedAt, details?.__catalog, refreshTick, runLiveCheck]);

  const saveWhatsappQuickConfig = async (e) => {
    e?.preventDefault?.();
    const keysToSave = {};
    if (waSetup.access_token.trim()) keysToSave.WHATSAPP_ACCESS_TOKEN = waSetup.access_token.trim();
    if (waSetup.phone_number_id.trim()) keysToSave.WHATSAPP_PHONE_NUMBER_ID = waSetup.phone_number_id.trim();
    if (waSetup.default_admin_phone.trim()) {
      keysToSave.WHATSAPP_DEFAULT_ADMIN_PHONE = formatPhonePreview(waSetup.default_admin_phone);
    }
    if (waSetup.waba_id.trim()) keysToSave.WHATSAPP_BUSINESS_ACCOUNT_ID = waSetup.waba_id.trim();
    if (waSetup.otp_template_name.trim()) keysToSave.WHATSAPP_OTP_TEMPLATE_NAME = waSetup.otp_template_name.trim();
    if (waSetup.otp_template_lang.trim()) keysToSave.WHATSAPP_OTP_TEMPLATE_LANG = waSetup.otp_template_lang.trim();
    if (!Object.keys(keysToSave).length) {
      notify("Paste at least one WhatsApp field (Token, 15-Digit Phone ID, or Your Number) before clicking Save.", "error");
      return;
    }
    setBusyAction("wa_save");
    setWaResult(null);
    try {
      await callApi(
        "save_provider_keys",
        {
          keys: keysToSave,
          sync_github_secrets: syncToGitHub,
          update_github_secrets: syncToGitHub,
        },
        session
      );
      setWaSetup((p) => ({ ...p, access_token: "", phone_number_id: "", default_admin_phone: "", waba_id: "", otp_template_name: "", otp_template_lang: "" }));
      await runLiveCheck(false, "whatsapp");
      const okMsg = `Saved WhatsApp settings (${Object.keys(keysToSave).join(", ")})! Now click "Test WhatsApp" below.`;
      setWaResult({ ok: true, text: okMsg });
      notify(okMsg);
    } catch (err) {
      setWaResult({ ok: false, text: err.message });
      notify(err.message, "error");
    } finally {
      setBusyAction("");
    }
  };

  const saveWhatsappVerifyToken = async () => {
    const val = (verifyTokenDraft || details?.__whatsapp_verify_token_hint || "arshad_media_studio_wa_verify").trim();
    setBusyAction("wa_token");
    setWaResult(null);
    try {
      await callApi(
        "save_provider_keys",
        {
          keys: { WHATSAPP_WEBHOOK_VERIFY_TOKEN: val },
          sync_github_secrets: syncToGitHub,
          update_github_secrets: syncToGitHub,
        },
        session
      );
      await runLiveCheck(false, "whatsapp");
      const msg = "Saved WHATSAPP_WEBHOOK_VERIFY_TOKEN!";
      setWaResult({ ok: true, text: msg });
      notify(msg);
    } catch (e) {
      setWaResult({ ok: false, text: e.message });
      notify(e.message, "error");
    } finally {
      setBusyAction("");
    }
  };

  const sendTestWhatsapp = async (mode = "auto") => {
    setBusyAction(`wa_test_${mode}`);
    setWaResult(null);
    try {
      const normalizedPhone = testWaPhone.trim() ? formatPhonePreview(testWaPhone) : "";
      const res = await callApi("test_whatsapp_config", { phone: normalizedPhone, mode }, session);
      const isWarn = Boolean(res.warning && !res.delivery_confirmed);
      setWaResult({ ok: !isWarn, warn: isWarn, text: res.message || "WhatsApp test sent!" });
      notify(res.message || "WhatsApp test sent!", isWarn ? "error" : "success");
      await runLiveCheck(false, "whatsapp");
    } catch (e) {
      setWaResult({ ok: false, text: e.message });
      notify(e.message, "error");
      await runLiveCheck(false, "whatsapp");
    } finally {
      setBusyAction("");
    }
  };

  const subscribeWhatsappWaba = async () => {
    setBusyAction("wa_sub_waba");
    setWaResult(null);
    try {
      const res = await callApi("subscribe_whatsapp_waba", { waba_id: waSetup.waba_id.trim() }, session);
      setWaResult({ ok: true, text: res.message });
      notify(res.message);
      await runLiveCheck(false, "whatsapp");
    } catch (e) {
      setWaResult({ ok: false, text: e.message });
      notify(e.message, "error");
    } finally {
      setBusyAction("");
    }
  };

  const createWhatsappOtpTemplate = async () => {
    setBusyAction("wa_create_tpl");
    setWaResult(null);
    try {
      const res = await callApi("create_whatsapp_otp_template", { waba_id: waSetup.waba_id.trim() }, session);
      setWaResult({ ok: true, text: res.message });
      notify(res.message);
      await runLiveCheck(false, "whatsapp");
    } catch (e) {
      setWaResult({ ok: false, text: e.message });
      notify(e.message, "error");
    } finally {
      setBusyAction("");
    }
  };

  const saveNewTelegramConfig = async (e) => {
    e?.preventDefault?.();
    const keysToSave = {};
    if (tgSetup.bot_token.trim()) keysToSave.TELEGRAM_BOT_TOKEN = tgSetup.bot_token.trim();
    if (tgSetup.chat_id.trim()) keysToSave.TELEGRAM_CHAT_ID = tgSetup.chat_id.trim();
    if (tgSetup.webhook_secret.trim()) keysToSave.TELEGRAM_WEBHOOK_SECRET = tgSetup.webhook_secret.trim();
    if (tgSetup.webhook_url.trim()) keysToSave.TELEGRAM_WEBHOOK_URL = tgSetup.webhook_url.trim();

    if (!Object.keys(keysToSave).length) {
      notify("Paste a new Telegram Bot Token or Chat ID first.", "error");
      return;
    }
    setBusyAction("tg_save");
    setTgResult(null);
    try {
      await callApi(
        "save_provider_keys",
        {
          keys: keysToSave,
          sync_github_secrets: syncToGitHub,
          update_github_secrets: syncToGitHub,
        },
        session
      );
      let whMsg = "";
      try {
        const wh = await callApi("configure_telegram_webhook", { bot_token: tgSetup.bot_token.trim() }, session);
        whMsg = wh?.bot_username ? ` · Webhook active on @${wh.bot_username}` : " · Webhook active";
      } catch (whErr) {
        whMsg = ` (${whErr.message})`;
      }
      setTgSetup((p) => ({ ...p, bot_token: "", chat_id: "", webhook_secret: "" }));
      setShowTgSwitcher(false);
      await runLiveCheck(false);
      const okMsg = `Saved Telegram configuration (${Object.keys(keysToSave).join(", ")})${whMsg}!`;
      setTgResult({ ok: true, text: okMsg });
      notify(okMsg);
    } catch (err) {
      setTgResult({ ok: false, text: err.message });
      notify(err.message, "error");
    } finally {
      setBusyAction("");
    }
  };

  const handleAutoDetectTgChatId = async () => {
    setBusyAction("tg_detect");
    setTgResult(null);
    try {
      const res = await callApi("detect_telegram_chat_id", { bot_token: tgSetup.bot_token.trim() }, session);
      if (res.chat_id) {
        setTgSetup((p) => ({ ...p, chat_id: String(res.chat_id) }));
        setTestTgChat(String(res.chat_id));
      }
      setTgResult({ ok: true, text: res.message || `Detected Chat ID: ${res.chat_id}` });
      notify(res.message || `Detected Chat ID: ${res.chat_id}`);
    } catch (err) {
      setTgResult({ ok: false, text: err.message });
      notify(err.message, "error");
    } finally {
      setBusyAction("");
    }
  };

  const registerTgWebhook = async () => {
    setBusyAction("tg_webhook");
    setTgResult(null);
    try {
      const res = await callApi("configure_telegram_webhook", { bot_token: tgSetup.bot_token.trim() }, session);
      setTgResult({ ok: true, text: res.message || `Telegram webhook registered: ${res.url}` });
      notify(res.message || `Telegram webhook registered: ${res.url}`);
      await runLiveCheck(false);
    } catch (e) {
      setTgResult({ ok: false, text: e.message });
      notify(e.message, "error");
    } finally {
      setBusyAction("");
    }
  };

  const sendTestTelegram = async () => {
    setBusyAction("tg_test");
    setTgResult(null);
    try {
      const res = await callApi("test_telegram_config", { chat_id: testTgChat.trim() }, session);
      setTgResult({ ok: true, text: res.message || "Telegram test message delivered!" });
      notify(res.message || "Telegram test message delivered!");
      await runLiveCheck(false);
    } catch (e) {
      setTgResult({ ok: false, text: e.message });
      notify(e.message, "error");
    } finally {
      setBusyAction("");
    }
  };

  const saveTimezonePolicy = async () => {
    setBusyAction("tz_save");
    try {
      const payload =
        tzScope === "all"
          ? { scope: "all", timezone: tzChoice }
          : tzScope === "self"
          ? { scope: "self", timezone: tzChoice }
          : { scope: "role", role: tzScope, timezone: tzChoice };
      const res = await callApi("set_user_timezone", payload, session);
      if (tzScope === "all" || tzScope === "self") {
        const cur = readPrefs();
        localStorage.setItem("studio_prefs", JSON.stringify({ ...cur, timezone: tzChoice }));
      }
      notify(res.message || `Timezone updated to ${tzChoice}.`);
      onSettingsUpdated?.();
    } catch (e) {
      notify(e.message, "error");
    } finally {
      setBusyAction("");
    }
  };

  const saveAuditPolicy = async () => {
    setBusyAction("audit_save");
    try {
      const res = await callApi(
        "set_audit_retention",
        { retention_days: Number(auditDays || 3), auto_purge: Boolean(auditAuto) },
        session
      );
      notify(res.message || "Security audit retention updated.");
    } catch (e) {
      notify(e.message, "error");
    } finally {
      setBusyAction("");
    }
  };

  const purgeAuditNow = async (clearAll = false) => {
    if (clearAll && !confirm("Clear ALL security audit log entries right now?")) return;
    setBusyAction(clearAll ? "audit_clear" : "audit_purge");
    try {
      const res = await callApi(
        "purge_security_audit",
        { days: Number(auditDays || 3), clear_all: clearAll },
        session
      );
      notify(res.message || "Security audit cleaned.");
    } catch (e) {
      notify(e.message, "error");
    } finally {
      setBusyAction("");
    }
  };

  const handleSyncBothWays = async () => {
    setSyncingBoth(true);
    try {
      const res = await callApi("sync_all_secrets", {}, session);
      await runLiveCheck(false);
      notify(res.message || "Secrets synced!");
    } catch (e) {
      notify(e.message, "error");
    } finally {
      setSyncingBoth(false);
    }
  };

  const handleDeleteSecret = async (keyName, e) => {
    e?.stopPropagation?.();
    if (!confirm(`Delete "${keyName}" from Studio Vault, GitHub Actions, AND Supabase Edge Secrets?`)) return;
    setDeletingKey(keyName);
    try {
      const res = await callApi("delete_secret", { key_name: keyName }, session);
      if (activeEditor?.keyName === keyName) setActiveEditor(null);
      await runLiveCheck(false);
      notify(res.message || `Deleted ${keyName}.`);
    } catch (err) {
      notify(err.message, "error");
    } finally {
      setDeletingKey("");
    }
  };

  const openItemEditor = (item) => {
    const pfx = `${String(user?.username || "USER").toUpperCase().replace(/[^A-Z0-9]+/g, "_")}_`;
    if (user?.role !== "superadmin" && !String(item?.keyName || "").startsWith(pfx)) return;
    setActiveEditor({
      keyName: item.keyName,
      title: item.title,
      placeholder: item.keyName === "SUPABASE_ACCESS_TOKEN" ? "sbp_..." : "Paste secret / API key value…",
      isConfigured: Boolean(item.ok),
      isCustom: false,
    });
    setCustomName(item.keyName);
    setSecretValue("");
  };

  const openAddCustomApi = () => {
    const pfx = user?.role === "superadmin" ? "" : `${String(user?.username || "USER").toUpperCase().replace(/[^A-Z0-9]+/g, "_")}_`;
    setActiveEditor({
      keyName: pfx,
      title: "Add new Secret / API Key",
      placeholder: "Paste API key or secret value…",
      isConfigured: false,
      isCustom: true,
    });
    setCustomName(user?.role === "superadmin" ? "" : `${String(user?.username || "USER").toUpperCase().replace(/[^A-Z0-9]+/g, "_")}_`);
    setSecretValue("");
  };

  const saveSingleSecret = async (e) => {
    e.preventDefault();
    const targetEnv = (activeEditor?.isCustom ? customName : activeEditor?.keyName || "")
      .trim()
      .replace(/[^A-Za-z0-9_]/g, "_")
      .toUpperCase();
    if (!targetEnv || !secretValue.trim()) {
      notify("Enter both secret name and value.", "error");
      return;
    }
    setSavingSecret(true);
    try {
      const res = await callApi(
        "save_provider_keys",
        {
          keys: { [targetEnv]: secretValue.trim() },
          sync_github_secrets: syncToGitHub,
          update_github_secrets: syncToGitHub,
        },
        session
      );
      if (targetEnv === "SUPABASE_ACCESS_TOKEN") {
        localStorage.setItem("dismissed_edge_pat_notice", "1");
        setDismissedEdgeNotice(true);
      }
      notify(res.message || `Saved ${targetEnv}.`);
      setActiveEditor(null);
      setSecretValue("");
      setCustomName("");
      await runLiveCheck(false);
    } catch (err) {
      notify(err.message, "error");
    } finally {
      setSavingSecret(false);
    }
  };

  const saveGenericVideoGeneratorApi = async (e) => {
    e.preventDefault();
    const cleanName = videoApiForm.display_name.trim() || "Custom Video API";
    const slug = cleanName.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "") || "custom_api";
    const envKey = (videoApiForm.secret_key || `${slug}_api_key`)
      .trim()
      .replace(/[^A-Za-z0-9_]/g, "_")
      .toUpperCase();

    if (!videoApiForm.api_url.trim() || !videoApiForm.secret_value.trim()) {
      notify("Enter API URL and API key/secret value.", "error");
      return;
    }

    setSavingSecret(true);
    try {
      await callApi(
        "save_provider_keys",
        {
          keys: { [envKey]: videoApiForm.secret_value.trim() },
          sync_github_secrets: syncToGitHub,
          update_github_secrets: syncToGitHub,
        },
        session
      );

      const existingVideos = Array.isArray(settings?.custom_video_generators) ? settings.custom_video_generators : [];
      const vidId = `custom_vid:${slug}`;
      const nextVideos = [
        ...existingVideos.filter((v) => v.id !== vidId),
        {
          id: vidId,
          display_name: cleanName,
          secret_key: envKey,
          api_url: videoApiForm.api_url.trim(),
          auth_header: videoApiForm.auth_header.trim() || "Authorization",
          auth_prefix: videoApiForm.auth_prefix ?? "Bearer ",
          default_model: videoApiForm.default_model.trim() || "default",
        },
      ];

      const existingAi = Array.isArray(settings?.custom_ai_providers) ? settings.custom_ai_providers : [];
      const customAiId = `custom:${slug}`;
      const nextAi = videoApiForm.register_custom_ai
        ? [
            ...existingAi.filter((a) => a.id !== customAiId),
            {
              id: customAiId,
              display_name: cleanName,
              secret_key: envKey,
              api_url: videoApiForm.api_url.trim(),
              default_model: videoApiForm.default_model.trim() || "default",
            },
          ]
        : existingAi;

      await callApi(
        "save_settings",
        {
          settings: {
            ...(settings || {}),
            custom_video_generators: nextVideos,
            custom_ai_providers: nextAi,
          },
        },
        session
      );

      notify(`Saved "${cleanName}" (${envKey}) — now available in video generator dropdowns!`);
      setShowVideoApiModal(false);
      setVideoApiForm({
        display_name: "",
        secret_key: "",
        secret_value: "",
        api_url: "",
        auth_header: "Authorization",
        auth_prefix: "Bearer ",
        default_model: "",
        register_custom_ai: false,
      });
      await runLiveCheck(false);
      onSettingsUpdated?.();
    } catch (err) {
      notify(err.message, "error");
    } finally {
      setSavingSecret(false);
    }
  };

  const catalog = Array.isArray(details?.__catalog) ? details.__catalog : [];
  const edgeSyncConnected = Boolean(details?.__edge_sync_connected);
  const hasSupabasePat = catalog.some((x) => x.keyName === "SUPABASE_ACCESS_TOKEN" && x.ok);

  const filteredCatalog = catalog.filter((item) => {
    const matchCat =
      catFilter === "all"
        ? true
        : catFilter === "github_all"
        ? item.inGithub || item.category === "github"
        : item.category === catFilter;

    const inAnySupa = item.inStudio || item.inSupabaseEnv;
    const matchLoc =
      locFilter === "all"
        ? true
        : locFilter === "both"
        ? inAnySupa && item.inGithub
        : locFilter === "edge_only"
        ? item.inSupabaseEnv
        : locFilter === "github_only"
        ? item.inGithub && !inAnySupa
        : locFilter === "supabase_only"
        ? inAnySupa && !item.inGithub
        : !item.ok;

    const matchQuery = `${item.title} ${item.keyName} ${item.locationLabel}`.toLowerCase().includes(search.toLowerCase());
    return matchCat && matchLoc && matchQuery;
  });

  const countByCat = (c) =>
    c === "all"
      ? catalog.length
      : c === "github_all"
      ? catalog.filter((x) => x.inGithub || x.category === "github").length
      : catalog.filter((x) => x.category === c).length;

  // CSP-safe inline styles (renders identically on GitHub Pages even when Content-Security-Policy blocks inline style tags)
  const cardBoxStyle = {
    padding: "20px",
    borderRadius: "14px",
    border: "1px solid var(--line, #dbe3f0)",
    background: "var(--surface, #ffffff)",
    display: "flex",
    flexDirection: "column",
    gap: "16px",
    minWidth: 0,
    boxShadow: "0 1px 3px rgba(15, 23, 42, 0.04)",
  };
  const innerBoxStyle = {
    padding: "15px",
    borderRadius: "12px",
    border: "1px solid rgba(37, 99, 235, 0.22)",
    background: "rgba(37, 99, 235, 0.035)",
    display: "flex",
    flexDirection: "column",
    gap: "12px",
  };
  const fieldBlockStyle = {
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    minWidth: 0,
  };
  const fieldTitleStyle = {
    fontSize: "0.83rem",
    fontWeight: 600,
    color: "inherit",
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    gap: "8px",
  };
  const textInputStyle = {
    width: "100%",
    minWidth: 0,
    height: "40px",
    padding: "8px 12px",
    borderRadius: "10px",
    border: "1px solid var(--input-border, #cbd5e1)",
    background: "var(--surface, #ffffff)",
    color: "inherit",
    fontSize: "0.87rem",
    boxSizing: "border-box",
  };
  const monoReadonlyStyle = {
    ...textInputStyle,
    background: "var(--surface-subtle, #f8fafc)",
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
    fontSize: "0.8rem",
  };
  const rowWithBtnStyle = {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: "8px",
    width: "100%",
    minWidth: 0,
  };
  const badgePill = (kind) => ({
    display: "inline-flex",
    alignItems: "center",
    gap: "5px",
    padding: "4px 11px",
    borderRadius: "999px",
    fontSize: "0.76rem",
    fontWeight: 700,
    background:
      kind === "ok"
        ? "rgba(15, 159, 110, 0.14)"
        : kind === "warn"
        ? "rgba(245, 158, 11, 0.16)"
        : kind === "err"
        ? "rgba(220, 38, 38, 0.13)"
        : "rgba(148, 163, 184, 0.16)",
    color:
      kind === "ok"
        ? "#0f766e"
        : kind === "warn"
        ? "#b45309"
        : kind === "err"
        ? "#b91c1c"
        : "#475569",
  });

  const waTokenSaved = catalog.some((x) => x.keyName === "WHATSAPP_ACCESS_TOKEN" && x.ok);
  const waPhoneIdSaved = catalog.some((x) => x.keyName === "WHATSAPP_PHONE_NUMBER_ID" && x.ok);
  const tgTokenSaved = catalog.some((x) => x.keyName === "TELEGRAM_BOT_TOKEN" && x.ok);
  const tgChatIdSaved = catalog.some((x) => x.keyName === "TELEGRAM_CHAT_ID" && x.ok);
  const tgNeedsInitialSetup = !details?.__telegram_bot_ok && !tgTokenSaved;

  useEffect(() => {
    const busyNow = Boolean(checkingScope || syncingBoth);
    onBusyChange?.(busyNow);
    return () => onBusyChange?.(false);
  }, [checkingScope, syncingBoth, onBusyChange]);

  if (checking && catalog.length === 0) {
    return <PageStructureSkeleton page="Secrets" />;
  }

  return (
    <>
      <section className="panel secret-summary" style={{ width: "100%", maxWidth: "100%", minWidth: 0, boxSizing: "border-box", overflowX: "hidden" }}>
        <div className="panel-heading" style={{ flexWrap: "wrap", gap: "10px", alignItems: "center" }}>
          <div>
            <span className="section-label">VAULT · SUPABASE EDGE · GITHUB</span>
            <h2 style={{ margin: "2px 0 0" }}>API Keys &amp; Messaging</h2>
          </div>
          <div className="live-check-bar" style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" }}>
            {checkedAt && <small className="muted">Checked {formatDate(checkedAt)}</small>}
            {user?.role === "superadmin" && (
              <>
                <button type="button" className="secondary compact-btn" disabled={syncingBoth} onClick={handleSyncBothWays}>
                  {syncingBoth ? "Syncing…" : "⇄ Sync All"}
                </button>
                <button type="button" className="primary compact-btn" onClick={openAddCustomApi}>
                  + Add Secret
                </button>
              </>
            )}
            <button
              type="button"
              className="secondary compact-btn"
              style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}
              disabled={Boolean(checkingScope)}
              onClick={() => runLiveCheck(true, "all")}
            >
              <RefreshArrowIcon spinning={checking} size={14} />
              <span>{checking ? "Checking…" : "Refresh"}</span>
            </button>
          </div>
        </div>

        <div className="lm-tabs" style={{ margin: "12px 0 10px" }}>
          {[
            ["essential_api", "Core APIs"],
            ["ai_provider", "AI & Video"],
            ["supabase", "Supabase"],
            ["github_all", "GitHub"],
            ["all", "All"],
          ].map(([key, label]) => (
            <button key={key} type="button" className={catFilter === key ? "active" : ""} onClick={() => setCatFilter(key)}>
              {label} ({countByCat(key)})
            </button>
          ))}
          {user?.role === "superadmin" && (
            <>
              <button
                type="button"
                className={catFilter === "messaging" ? "active" : ""}
                onClick={() => setCatFilter("messaging")}
              >
                💬 WhatsApp &amp; Telegram
              </button>
              <button
                type="button"
                className={catFilter === "governance" ? "active" : ""}
                onClick={() => setCatFilter("governance")}
              >
                ⚙️ Policy &amp; Timezone
              </button>
            </>
          )}
        </div>

        {(catFilter === "essential_api" || catFilter === "all") &&
          user?.role === "superadmin" &&
          (ytOauthOpen ||
            details?.__youtube_live_ok === false ||
            Boolean(details?.__youtube_live_error) ||
            (Array.isArray(details?.__catalog) &&
              details.__catalog.length > 0 &&
              !details.__catalog.find((c) => c.keyName === "YOUTUBE_TOKEN_JSON")?.ok)) && (
          <div
            style={{
              marginBottom: "14px",
              padding: "12px 15px",
              borderRadius: "11px",
              border: "1px solid rgba(220, 38, 38, 0.28)",
              background: "rgba(220, 38, 38, 0.04)",
              display: "flex",
              flexDirection: "column",
              gap: "10px",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "10px" }}>
              <div style={{ fontSize: "0.84rem" }}>
                <strong>▶ Reconnect YouTube Token:</strong>{" "}
                <span className="muted">Generates a permanent OAuth refresh token in 20 seconds.</span>
              </div>
              <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                <button type="button" className="primary compact-btn" disabled={busyAction === "yt_oauth_url"} onClick={startYoutubeOauthFlow}>
                  {busyAction === "yt_oauth_url" ? "Opening…" : "1. Open Google Consent ↗"}
                </button>
                <button type="button" className="secondary compact-btn" onClick={() => setYtOauthOpen((v) => !v)}>
                  {ytOauthOpen ? "Hide Step 2" : "2. Paste Redirect URL"}
                </button>
              </div>
            </div>
            {ytOauthOpen && (
              <form onSubmit={finishYoutubeOauthExchange} style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" }}>
                <input
                  style={{ flex: "1 1 280px", height: "38px" }}
                  value={ytOauthRedirectInput}
                  onChange={(e) => setYtOauthRedirectInput(e.target.value)}
                  placeholder="Paste http://localhost/?code=4/0A... URL here…"
                />
                <button type="submit" className="primary compact-btn" disabled={busyAction === "yt_oauth_save"}>
                  {busyAction === "yt_oauth_save" ? "Saving…" : "Save Token"}
                </button>
              </form>
            )}
          </div>
        )}

        {catFilter === "ai_provider" && user?.role === "superadmin" && (
          <div
            style={{
              marginBottom: "14px",
              padding: "10px 14px",
              borderRadius: "10px",
              border: "1px solid rgba(37,99,235,0.24)",
              background: "rgba(37,99,235,0.04)",
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              flexWrap: "wrap",
              gap: "10px",
            }}
          >
            <span style={{ fontSize: "0.84rem" }}>
              <strong>Custom AI / Video API:</strong> Add any external video or LLM endpoint to your dropdowns.
            </span>
            <button type="button" className="secondary compact-btn" onClick={() => setShowVideoApiModal(true)}>
              + Add Video API
            </button>
          </div>
        )}

        {catFilter === "messaging" ? (
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 340px), 1fr))",
              gap: "16px",
              marginTop: "12px",
              alignItems: "start",
            }}
          >
            {/* ================= LEFT CARD: WHATSAPP ================= */}
            <div style={cardBoxStyle}>
              <div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", marginBottom: "8px" }}>
                  <h3 style={{ margin: 0, fontSize: "1.02rem" }}>WhatsApp OTP &amp; Alerts</h3>
                  <button
                    type="button"
                    className="secondary compact-btn"
                    style={{ display: "inline-flex", alignItems: "center", gap: "5px", padding: "5px 10px", fontSize: "0.76rem" }}
                    disabled={checkingWa}
                    onClick={() => runLiveCheck(true, "whatsapp")}
                    title="Refresh WhatsApp connection only"
                  >
                    <RefreshArrowIcon spinning={checkingWa} size={13} />
                    <span>{checkingWa ? "Checking" : "Refresh"}</span>
                  </button>
                </div>

                <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", alignItems: "center", opacity: checkingWa ? 0.72 : 1 }}>
                  <span style={badgePill(details?.__whatsapp_live_ok ? "ok" : waTokenSaved ? "warn" : "err")}>
                    {details?.__whatsapp_live_ok
                      ? `✓ Connected${details.__whatsapp_display_phone ? ` (${details.__whatsapp_display_phone})` : ""}`
                      : waTokenSaved
                      ? "Token Saved"
                      : "Not Configured"}
                  </span>
                  {details?.__whatsapp_token_type_label && (
                    <span style={badgePill(details.__whatsapp_token_permanent ? "ok" : "warn")}>
                      {details.__whatsapp_token_type_label}
                    </span>
                  )}
                  {details?.__whatsapp_default_phone_hint && (
                    <span style={badgePill("neutral")}>To: {details.__whatsapp_default_phone_hint}</span>
                  )}
                  {details?.__whatsapp_template_status && (
                    <span style={badgePill(details.__whatsapp_template_status.startsWith("APPROVED") ? "ok" : "warn")}>
                      24/7 Template: {details.__whatsapp_template_status}
                    </span>
                  )}
                  <span style={badgePill(details?.__whatsapp_window_hours_left > 0 ? "ok" : "warn")}>
                    {details?.__whatsapp_window_hours_left > 0
                      ? `✓ 24h Window (${details.__whatsapp_window_hours_left}h left)`
                      : "24h Window: Reply Hi"}
                  </span>
                  {details?.__whatsapp_waba_subscribed !== null && details?.__whatsapp_waba_subscribed !== undefined && (
                    <span style={badgePill(details.__whatsapp_waba_subscribed ? "ok" : "warn")}>
                      {details.__whatsapp_waba_subscribed ? "✓ Webhook Linked" : "Webhook Unlinked"}
                    </span>
                  )}
                </div>

                {Array.isArray(details?.__whatsapp_cred_warnings) && details.__whatsapp_cred_warnings.map((w, wi) => (
                  <p key={wi} className="notice warning" style={{ margin: "10px 0 0", fontSize: "0.8rem", lineHeight: 1.4 }}>
                    ⚠️ {w}
                  </p>
                ))}
                {details?.__whatsapp_live_error && (
                  <p className="notice error" style={{ margin: "10px 0 0", fontSize: "0.8rem" }}>
                    {details.__whatsapp_live_error}
                  </p>
                )}
                {waResult && (
                  <p className={`notice ${waResult.warn ? "warning" : waResult.ok ? "success" : "error"}`} style={{ margin: "10px 0 0", fontSize: "0.81rem", lineHeight: 1.4 }}>
                    {waResult.text}
                  </p>
                )}
              </div>

              <div style={fieldBlockStyle}>
                <div style={fieldTitleStyle}><span>Send Test OTP</span></div>
                <div style={rowWithBtnStyle}>
                  <input
                    style={{ ...textInputStyle, flex: "1 1 160px" }}
                    value={testWaPhone}
                    onChange={(e) => setTestWaPhone(e.target.value)}
                    placeholder={details?.__whatsapp_default_phone_hint || "918960185845"}
                  />
                  <button
                    type="button"
                    className="primary compact-btn"
                    style={{ height: "40px", flexShrink: 0 }}
                    disabled={busyAction.startsWith("wa_test")}
                    onClick={() => sendTestWhatsapp("auto")}
                  >
                    {busyAction === "wa_test_auto" ? "Sending…" : "Send Test OTP"}
                  </button>
                  <button
                    type="button"
                    className="secondary compact-btn"
                    style={{ height: "40px", flexShrink: 0 }}
                    disabled={busyAction.startsWith("wa_test")}
                    onClick={() => sendTestWhatsapp("hello_world")}
                    title="Sends Meta's Hello World starter message to open a 24h chat window on a new phone"
                  >
                    {busyAction === "wa_test_hello_world" ? "Pinging…" : "Starter Ping"}
                  </button>
                </div>
              </div>

              <details open={!waTokenSaved || !waPhoneIdSaved} style={{ borderTop: "1px solid var(--line, #e2e8f0)", paddingTop: "10px" }}>
                <summary style={{ cursor: "pointer", fontSize: "0.83rem", fontWeight: 600 }}>
                  ▸ Edit WhatsApp Credentials, 24/7 Template &amp; Webhook
                </summary>
                <div style={{ display: "grid", gap: "12px", marginTop: "12px" }}>
                  <form style={innerBoxStyle} onSubmit={saveWhatsappQuickConfig}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <strong style={{ fontSize: "0.83rem" }}>Meta Cloud API Credentials</strong>
                      <button
                        type="button"
                        style={{ border: "none", background: "transparent", color: "#2563eb", fontSize: "0.76rem", fontWeight: 600, cursor: "pointer" }}
                        onClick={() => setWaSetup((p) => ({ ...p, show_token: !p.show_token }))}
                      >
                        {waSetup.show_token ? "Hide" : "Show"}
                      </button>
                    </div>
                    <input
                      style={textInputStyle}
                      type={waSetup.show_token ? "text" : "password"}
                      autoComplete="new-password"
                      value={waSetup.access_token}
                      onChange={(e) => setWaSetup({ ...waSetup, access_token: e.target.value })}
                      placeholder={waTokenSaved ? "Access Token (saved — paste to replace)" : "Access Token (EAA...)"}
                    />
                    <input
                      style={textInputStyle}
                      value={waSetup.phone_number_id}
                      onChange={(e) => setWaSetup({ ...waSetup, phone_number_id: e.target.value })}
                      placeholder={details?.__whatsapp_phone_id_hint ? `Phone Number ID (${details.__whatsapp_phone_id_hint})` : "Phone Number ID (15–16 digits)"}
                    />
                    <input
                      style={textInputStyle}
                      value={waSetup.default_admin_phone}
                      onChange={(e) => setWaSetup({ ...waSetup, default_admin_phone: e.target.value })}
                      placeholder={details?.__whatsapp_default_phone_hint ? `Admin WhatsApp (${details.__whatsapp_default_phone_hint})` : "Your WhatsApp Number (e.g. 918960185845)"}
                    />
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "8px" }}>
                      <button type="submit" className="primary compact-btn" disabled={busyAction === "wa_save"}>
                        {busyAction === "wa_save" ? "Saving…" : "Save Credentials"}
                      </button>
                      <label className="check" style={{ margin: 0, fontSize: "0.77rem" }}>
                        <input type="checkbox" checked={syncToGitHub} onChange={(e) => setSyncToGitHub(e.target.checked)} />
                        <span>Sync to GitHub &amp; Edge</span>
                      </label>
                    </div>
                  </form>

                  <div style={rowWithBtnStyle}>
                    <input
                      style={{ ...textInputStyle, flex: "1 1 150px", height: "36px", fontSize: "0.8rem" }}
                      value={waSetup.waba_id}
                      onChange={(e) => setWaSetup({ ...waSetup, waba_id: e.target.value })}
                      placeholder={details?.__whatsapp_waba_id_full ? `WABA ID: ${details.__whatsapp_waba_id_full}` : "WABA / Messaging Account ID"}
                    />
                    <button type="button" className="secondary compact-btn" disabled={busyAction === "wa_sub_waba"} onClick={subscribeWhatsappWaba}>
                      {busyAction === "wa_sub_waba" ? "Linking…" : "Subscribe Webhook"}
                    </button>
                    <button type="button" className="secondary compact-btn" disabled={busyAction === "wa_create_tpl"} onClick={createWhatsappOtpTemplate}>
                      {busyAction === "wa_create_tpl" ? "Creating…" : "Create 24/7 Template"}
                    </button>
                  </div>

                  <div style={fieldBlockStyle}>
                    <div style={fieldTitleStyle}><span>Meta Callback URL</span></div>
                    <div style={rowWithBtnStyle}>
                      <input
                        readOnly
                        style={{ ...monoReadonlyStyle, flex: "1 1 160px" }}
                        value={details?.__whatsapp_webhook_url || `${SUPABASE_URL}/functions/v1/admin-api?webhook=whatsapp`}
                      />
                      <button
                        type="button"
                        className="secondary compact-btn"
                        onClick={() => {
                          navigator.clipboard?.writeText(details?.__whatsapp_webhook_url || `${SUPABASE_URL}/functions/v1/admin-api?webhook=whatsapp`);
                          notify("Copied WhatsApp Callback URL.");
                        }}
                      >
                        Copy
                      </button>
                    </div>
                  </div>
                </div>
              </details>
            </div>

            {/* ================= RIGHT CARD: TELEGRAM ================= */}
            <div style={cardBoxStyle}>
              <div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", marginBottom: "8px" }}>
                  <h3 style={{ margin: 0, fontSize: "1.02rem" }}>Telegram Bot &amp; Approvals</h3>
                  <button
                    type="button"
                    className="secondary compact-btn"
                    style={{ display: "inline-flex", alignItems: "center", gap: "5px", padding: "5px 10px", fontSize: "0.76rem" }}
                    disabled={checkingTg}
                    onClick={() => runLiveCheck(true, "telegram")}
                    title="Refresh Telegram connection only"
                  >
                    <RefreshArrowIcon spinning={checkingTg} size={13} />
                    <span>{checkingTg ? "Checking" : "Refresh"}</span>
                  </button>
                </div>

                <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", alignItems: "center", opacity: checkingTg ? 0.72 : 1 }}>
                  <span style={badgePill(details?.__telegram_bot_ok ? "ok" : tgTokenSaved ? "warn" : "err")}>
                    {details?.__telegram_bot_ok
                      ? `✓ Connected (@${details.__telegram_bot_username || "bot"})`
                      : tgTokenSaved
                      ? "Token Saved"
                      : "Bot Missing"}
                  </span>
                  <span style={badgePill(tgChatIdSaved ? "ok" : "warn")}>
                    {tgChatIdSaved ? `✓ Chat (${details?.__telegram_chat_id_hint || "Set"})` : "Chat ID Missing"}
                  </span>
                  <span style={badgePill(details?.__telegram_webhook_active ? "ok" : "warn")}>
                    {details?.__telegram_webhook_active ? "✓ Webhook Active" : "Webhook Inactive"}
                  </span>
                </div>

                {details?.__telegram_webhook_error && (
                  <p className="notice error" style={{ margin: "10px 0 0", fontSize: "0.8rem" }}>
                    {details.__telegram_webhook_error}
                  </p>
                )}
                {tgResult && (
                  <p className={`notice ${tgResult.ok ? "success" : "error"}`} style={{ margin: "10px 0 0", fontSize: "0.81rem" }}>
                    {tgResult.text}
                  </p>
                )}
              </div>

              <div style={fieldBlockStyle}>
                <div style={fieldTitleStyle}><span>Send Test Message</span></div>
                <div style={rowWithBtnStyle}>
                  <input
                    style={{ ...textInputStyle, flex: "1 1 160px" }}
                    value={testTgChat}
                    onChange={(e) => setTestTgChat(e.target.value)}
                    placeholder="Blank uses saved Admin Chat ID"
                  />
                  <button
                    type="button"
                    className="primary compact-btn"
                    style={{ height: "40px", flexShrink: 0 }}
                    disabled={busyAction === "tg_test"}
                    onClick={sendTestTelegram}
                  >
                    {busyAction === "tg_test" ? "Sending…" : "Send Test"}
                  </button>
                </div>
              </div>

              <details open={tgNeedsInitialSetup} style={{ borderTop: "1px solid var(--line, #e2e8f0)", paddingTop: "10px" }}>
                <summary style={{ cursor: "pointer", fontSize: "0.83rem", fontWeight: 600 }}>
                  ▸ Edit Telegram Bot &amp; Webhook
                </summary>
                <div style={{ display: "grid", gap: "12px", marginTop: "12px" }}>
                  <div style={rowWithBtnStyle}>
                    <input
                      readOnly
                      style={{ ...monoReadonlyStyle, flex: "1 1 160px" }}
                      value={details?.__telegram_webhook_url || `${SUPABASE_URL}/functions/v1/admin-api?webhook=telegram`}
                    />
                    <button
                      type="button"
                      className="secondary compact-btn"
                      onClick={() => {
                        navigator.clipboard?.writeText(details?.__telegram_webhook_url || `${SUPABASE_URL}/functions/v1/admin-api?webhook=telegram`);
                        notify("Copied Telegram Webhook URL.");
                      }}
                    >
                      Copy
                    </button>
                    <button type="button" className="secondary compact-btn" disabled={busyAction === "tg_webhook"} onClick={registerTgWebhook}>
                      {busyAction === "tg_webhook" ? "Updating…" : "Refresh Webhook"}
                    </button>
                  </div>

                  <form style={innerBoxStyle} onSubmit={saveNewTelegramConfig}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <strong style={{ fontSize: "0.83rem" }}>Switch / Connect Bot (@BotFather)</strong>
                      <button
                        type="button"
                        style={{ border: "none", background: "transparent", color: "#2563eb", fontSize: "0.76rem", fontWeight: 600, cursor: "pointer" }}
                        onClick={() => setTgSetup((p) => ({ ...p, show_token: !p.show_token }))}
                      >
                        {tgSetup.show_token ? "Hide" : "Show"}
                      </button>
                    </div>
                    <input
                      style={textInputStyle}
                      type={tgSetup.show_token ? "text" : "password"}
                      autoComplete="new-password"
                      value={tgSetup.bot_token}
                      onChange={(e) => setTgSetup({ ...tgSetup, bot_token: e.target.value })}
                      placeholder="Bot Token (123456:AAH...)"
                    />
                    <div style={rowWithBtnStyle}>
                      <input
                        style={{ ...textInputStyle, flex: "1 1 150px" }}
                        value={tgSetup.chat_id}
                        onChange={(e) => setTgSetup({ ...tgSetup, chat_id: e.target.value })}
                        placeholder="Admin Chat ID (send /start first)"
                      />
                      <button type="button" className="secondary compact-btn" disabled={busyAction === "tg_detect"} onClick={handleAutoDetectTgChatId}>
                        {busyAction === "tg_detect" ? "Detecting…" : "Auto-Detect"}
                      </button>
                    </div>
                    <div>
                      <button type="submit" className="primary compact-btn" disabled={busyAction === "tg_save"}>
                        {busyAction === "tg_save" ? "Saving…" : "Save Bot & Webhook"}
                      </button>
                    </div>
                  </form>
                </div>
              </details>
            </div>
          </div>
        ) : catFilter === "governance" ? (
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 360px), 1fr))",
              gap: "18px",
              marginTop: "12px",
              alignItems: "start",
            }}
          >
            <div style={cardBoxStyle}>
              <div>
                <span className="section-label">GLOBAL &amp; ROLE TIMEZONE</span>
                <h3 style={{ margin: "4px 0 6px" }}>Workspace Timezone Control</h3>
                <p className="muted" style={{ fontSize: "0.83rem", margin: 0 }}>
                  Apply timezone across all users, a specific role, or only your own account. Per-user overrides can also be edited in <strong>Users &amp; roles</strong>. Video &amp; OTP notifications automatically follow each user&apos;s selected channel (<strong>WhatsApp</strong>, <strong>Telegram</strong>, or <strong>Both</strong>).
                </p>
              </div>
              <div style={fieldBlockStyle}>
                <div style={fieldTitleStyle}><span>Apply scope</span></div>
                <select style={textInputStyle} value={tzScope} onChange={(e) => setTzScope(e.target.value)}>
                  <option value="all">All users (default workspace timezone)</option>
                  <option value="self">Only my account</option>
                  <option value="operator">All Operators</option>
                  <option value="viewer">All Viewers</option>
                </select>
              </div>
              <div style={fieldBlockStyle}>
                <div style={fieldTitleStyle}><span>Timezone</span></div>
                <select style={textInputStyle} value={tzChoice} onChange={(e) => setTzChoice(e.target.value)}>
                  {TIMEZONE_OPTIONS.map((tz) => (
                    <option value={tz.value} key={tz.value}>{tz.label}</option>
                  ))}
                </select>
              </div>
              <div>
                <button type="button" className="primary compact-btn" disabled={busyAction === "tz_save"} onClick={saveTimezonePolicy}>
                  {busyAction === "tz_save" ? "Applying…" : "Save & Apply Timezone"}
                </button>
              </div>
            </div>

            <div style={cardBoxStyle}>
              <div>
                <span className="section-label">SECURITY AUDIT AUTO-CLEANUP</span>
                <h3 style={{ margin: "4px 0 6px" }}>Auto-Delete Audit Logs</h3>
                <p className="muted" style={{ fontSize: "0.83rem", margin: 0 }}>
                  Automatically delete older security audit entries every 3rd day (or your chosen interval) so logs stay fast and lightweight.
                </p>
              </div>
              <div style={fieldBlockStyle}>
                <div style={fieldTitleStyle}><span>Retention window</span></div>
                <select style={textInputStyle} value={auditDays} onChange={(e) => setAuditDays(Number(e.target.value))}>
                  <option value={1}>Delete older than 1 day</option>
                  <option value={3}>Every 3 days (Recommended)</option>
                  <option value={7}>Every 7 days</option>
                  <option value={14}>Every 14 days</option>
                  <option value={30}>Every 30 days</option>
                </select>
              </div>
              <label className="check" style={{ margin: 0 }}>
                <input type="checkbox" checked={auditAuto} onChange={(e) => setAuditAuto(e.target.checked)} />
                <span>Enable automatic cleanup on schedule</span>
              </label>
              <div className="button-row" style={{ flexWrap: "wrap" }}>
                <button type="button" className="primary compact-btn" disabled={busyAction === "audit_save"} onClick={saveAuditPolicy}>
                  {busyAction === "audit_save" ? "Saving…" : "Save Auto-Delete Rule"}
                </button>
                <button type="button" className="secondary compact-btn" disabled={busyAction === "audit_purge"} onClick={() => purgeAuditNow(false)}>
                  {busyAction === "audit_purge" ? "Purging…" : `Purge >${auditDays}d Now`}
                </button>
                <button type="button" className="danger compact-btn" disabled={busyAction === "audit_clear"} onClick={() => purgeAuditNow(true)}>
                  {busyAction === "audit_clear" ? "Clearing…" : "Clear All Logs"}
                </button>
              </div>
            </div>
          </div>
        ) : (
          <>
            <div className="toolbar" style={{ marginBottom: "14px" }}>
              <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search secret name or env key…" />
              <select value={locFilter} onChange={(e) => setLocFilter(e.target.value)}>
                <option value="all">All locations</option>
                <option value="both">Synced (Supabase + GitHub)</option>
                <option value="edge_only">In Supabase Edge Function Secrets</option>
                <option value="supabase_only">Studio / Supabase Only</option>
                <option value="github_only">GitHub Actions Only</option>
                <option value="missing">Not Configured / Missing</option>
              </select>
            </div>

            <div className="secret-grid" style={{ gap: "10px" }}>
              {filteredCatalog.map((item) => {
                const editable = user?.role === "superadmin" || Boolean(user?.username);
                const isOptionalMissing = !item.ok && Boolean(item.optional);
                const canDelete = editable && item.ok && !item.keyName.startsWith("SUPABASE_URL") && !item.keyName.startsWith("SUPABASE_SERVICE");
                const CATEGORY_LABELS = {
                  essential_api: "Essential API",
                  ai_provider: "AI Provider",
                  supabase: "Supabase Secret",
                  github: "GitHub / Repo Secret",
                };
                return (
                  <div
                    key={item.keyName}
                    role={editable ? "button" : undefined}
                    tabIndex={editable ? 0 : undefined}
                    className={`secret-card ${item.ok ? "is-ok" : isOptionalMissing ? "" : "is-missing"}`}
                    style={{
                      cursor: editable ? "pointer" : "default",
                      padding: "11px 13px",
                      ...(isOptionalMissing
                        ? { borderColor: "rgba(148,163,184,0.35)", background: "rgba(148,163,184,0.04)" }
                        : {}),
                    }}
                    onClick={() => editable && openItemEditor(item)}
                  >
                    <span
                      className={`health-dot ${item.ok ? "ok" : isOptionalMissing ? "" : "missing"}`}
                      style={isOptionalMissing ? { background: "#94a3b8" } : undefined}
                    />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "8px" }}>
                        <strong style={{ fontSize: "0.9rem" }}>{item.title}</strong>
                        {editable && (
                          <span style={{ display: "inline-flex", gap: "8px", flexShrink: 0 }}>
                            <small style={{ fontWeight: 600, color: "var(--blue)" }}>{item.ok ? "Edit" : "Add"}</small>
                            {canDelete && (
                              <small style={{ fontWeight: 600, color: "#dc2626", cursor: "pointer" }} onClick={(e) => handleDeleteSecret(item.keyName, e)}>
                                {deletingKey === item.keyName ? "…" : "Delete"}
                              </small>
                            )}
                          </span>
                        )}
                      </div>
                      <div className="secret-env-key" style={{ fontSize: "0.75rem", opacity: 0.72 }}>
                        {item.keyName} · {CATEGORY_LABELS[item.category] || "Secret"}
                      </div>
                      <div className="chips" style={{ marginTop: "6px" }}>
                        {item.ok ? (
                          <>
                            <span style={{ background: "rgba(15,159,110,0.14)", color: "#0f766e", fontWeight: 700 }}>Active</span>
                            <span style={{ fontSize: "0.74rem" }}>{item.locationLabel}</span>
                          </>
                        ) : isOptionalMissing ? (
                          <span style={{ background: "rgba(148,163,184,0.16)", color: "#64748b", fontWeight: 600 }}>Optional</span>
                        ) : (
                          <span style={{ background: "rgba(220,38,38,0.12)", color: "#b91c1c", fontWeight: 700 }}>Required</span>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </section>

      {showVideoApiModal && (
        <div className="modal-backdrop" onClick={() => setShowVideoApiModal(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>Add Video Generator / AI API</h3>
              <button type="button" className="toast-close" onClick={() => setShowVideoApiModal(false)}>×</button>
            </div>
            <form onSubmit={saveGenericVideoGeneratorApi}>
              <div className="two-col">
                <label>
                  Display name (shown in dropdown)
                  <input
                    required
                    value={videoApiForm.display_name}
                    onChange={(e) => setVideoApiForm({ ...videoApiForm, display_name: e.target.value })}
                    placeholder="e.g. Runway Gen-3 or Custom Replicate"
                  />
                </label>
                <label>
                  Secret / Env Key Name
                  <input
                    value={videoApiForm.secret_key}
                    onChange={(e) => setVideoApiForm({ ...videoApiForm, secret_key: e.target.value })}
                    placeholder="e.g. CUSTOM_VIDEO_API_KEY"
                  />
                </label>
                <label className="span-two">
                  API Endpoint URL
                  <input
                    required
                    type="url"
                    value={videoApiForm.api_url}
                    onChange={(e) => setVideoApiForm({ ...videoApiForm, api_url: e.target.value })}
                    placeholder="https://api.example.com/v1/generations"
                  />
                </label>
                <label>
                  Auth Header
                  <input
                    value={videoApiForm.auth_header}
                    onChange={(e) => setVideoApiForm({ ...videoApiForm, auth_header: e.target.value })}
                    placeholder="Authorization"
                  />
                </label>
                <label>
                  Auth Prefix
                  <input
                    value={videoApiForm.auth_prefix}
                    onChange={(e) => setVideoApiForm({ ...videoApiForm, auth_prefix: e.target.value })}
                    placeholder="Bearer "
                  />
                </label>
                <label className="span-two">
                  Default Model ID (optional)
                  <input
                    value={videoApiForm.default_model}
                    onChange={(e) => setVideoApiForm({ ...videoApiForm, default_model: e.target.value })}
                    placeholder="e.g. gen3a_turbo"
                  />
                </label>
                <label className="span-two">
                  API Key / Secret Value
                  <input
                    required
                    type="password"
                    value={videoApiForm.secret_value}
                    onChange={(e) => setVideoApiForm({ ...videoApiForm, secret_value: e.target.value })}
                    placeholder="Paste API key…"
                  />
                </label>
              </div>
              <label className="check" style={{ marginTop: "10px" }}>
                <input
                  type="checkbox"
                  checked={videoApiForm.register_custom_ai}
                  onChange={(e) => setVideoApiForm({ ...videoApiForm, register_custom_ai: e.target.checked })}
                />
                <span>Also add as custom:&lt;name&gt; in AI Director / Writer dropdown</span>
              </label>
              <label className="check" style={{ marginTop: "6px" }}>
                <input type="checkbox" checked={syncToGitHub} onChange={(e) => setSyncToGitHub(e.target.checked)} />
                <span>Sync secret to Studio Vault + Supabase Edge Secrets + GitHub Actions</span>
              </label>
              <div className="button-row form-actions-row">
                <button className="primary" disabled={savingSecret}>
                  {savingSecret ? "Saving…" : "Save API & Add to Dropdowns"}
                </button>
                <button type="button" className="secondary" onClick={() => setShowVideoApiModal(false)}>Cancel</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {activeEditor && (
        <div className="modal-backdrop" onClick={() => setActiveEditor(null)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>
                {activeEditor.isCustom
                  ? "Add Secret / API Key"
                  : `${activeEditor.isConfigured ? "Update" : "Add"} ${activeEditor.title}`}
              </h3>
              <button type="button" className="toast-close" onClick={() => setActiveEditor(null)}>×</button>
            </div>

            <form onSubmit={saveSingleSecret}>
              {activeEditor.isCustom ? (
                <label>
                  Secret / Env Key Name
                  <input
                    autoFocus
                    required
                    value={customName}
                    onChange={(e) => setCustomName(e.target.value)}
                    placeholder="e.g. SUPABASE_ACCESS_TOKEN or FAL_KEY"
                  />
                </label>
              ) : (
                <>
                  <p className="muted">Secret key: <code>{activeEditor.keyName}</code></p>
                  {activeEditor.keyName === "YOUTUBE_TOKEN_JSON" && (
                    <div style={{ marginBottom: "12px", padding: "11px 13px", borderRadius: "10px", border: "1px solid rgba(220,38,38,0.3)", background: "rgba(220,38,38,0.05)", display: "grid", gap: "8px", fontSize: "0.83rem" }}>
                      <strong>🔑 1-Click Generate &amp; Auto-Save Permanent YouTube Token (No Terminal Needed):</strong>
                      <span className="muted">Click Step 1 to authorize in Google, then paste the redirected <code>http://localhost/?code=...</code> URL below (<em>"This site can't be reached"</em> is normal!).</span>
                      <div>
                        <button type="button" className="primary compact-btn" disabled={busyAction === "yt_oauth_url"} onClick={startYoutubeOauthFlow}>
                          {busyAction === "yt_oauth_url" ? "Opening Google…" : "1. Open Google YouTube Consent ↗"}
                        </button>
                      </div>
                      <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                        <input
                          style={{ flex: "1 1 220px" }}
                          value={ytOauthRedirectInput}
                          onChange={(e) => setYtOauthRedirectInput(e.target.value)}
                          placeholder="Paste http://localhost/?code=4/0A... here"
                        />
                        <button
                          type="button"
                          className="primary compact-btn"
                          disabled={busyAction === "yt_oauth_save"}
                          onClick={async (ev) => {
                            await finishYoutubeOauthExchange(ev);
                            setActiveEditor(null);
                          }}
                        >
                          {busyAction === "yt_oauth_save" ? "Saving…" : "2. Exchange & Auto-Save"}
                        </button>
                      </div>
                    </div>
                  )}
                </>
              )}

              <label>
                Secret / API key value
                <input
                  type="password"
                  autoFocus={!activeEditor.isCustom}
                  required
                  autoComplete="new-password"
                  value={secretValue}
                  onChange={(e) => setSecretValue(e.target.value)}
                  placeholder={activeEditor.placeholder}
                />
              </label>

              <label className="check" style={{ marginTop: "10px" }}>
                <input type="checkbox" checked={syncToGitHub} onChange={(e) => setSyncToGitHub(e.target.checked)} />
                <span>Sync to Studio Vault + Supabase Edge Secrets + GitHub Actions</span>
              </label>

              <div className="button-row form-actions-row" style={{ justifyContent: "space-between" }}>
                <div className="button-row">
                  <button className="primary" disabled={savingSecret}>{savingSecret ? "Saving…" : "Save & sync"}</button>
                  <button type="button" className="secondary" onClick={() => setActiveEditor(null)}>Cancel</button>
                </div>
                {!activeEditor.isCustom && activeEditor.isConfigured && (
                  <button type="button" className="danger" onClick={(e) => handleDeleteSecret(activeEditor.keyName, e)}>
                    Delete everywhere
                  </button>
                )}
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
}

function UsersRolesPage({ session, notify, onTimeoutUpdated, refreshTick, onBusyChange }) {
  const [roleMatrix, setRoleMatrix] = useState(() => readRolePermissionsMap());
  const [savedRoleMatrix, setSavedRoleMatrix] = useState(() => readRolePermissionsMap());
  const [activeSubTab, setActiveSubTab] = useState("users"); // "users" | "roles"
  const [expandedRole, setExpandedRole] = useState("");
  const [savingRoleKey, setSavingRoleKey] = useState("");
  const [showCreateRoleModal, setShowCreateRoleModal] = useState(false);
  const [newRoleDraft, setNewRoleDraft] = useState({
    name: "",
    features: ["Overview", "History", "Analytics"],
  });

  const empty = {
    display_name: "",
    username: "",
    password: "",
    role: "operator",
    mfa_enabled: true,
    use_custom_features: false,
    custom_features: ["Overview", "Generate", "Manual upload", "History", "Analytics", "Voice profiles"],
    otp_channel: "telegram",
    telegram_chat_id: "",
    whatsapp_phone: "",
    timezone: "Asia/Kolkata",
  };
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [search, setSearch] = useState("");
  const [roleFilter, setRoleFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [otpFilter, setOtpFilter] = useState("all");
  const [showDeleted, setShowDeleted] = useState(false);
  const [selectedIds, setSelectedIds] = useState([]);
  const [showAddModal, setShowAddModal] = useState(false);
  const [form, setForm] = useState(empty);
  const [editUser, setEditUser] = useState(null);
  const [newPass, setNewPass] = useState("");
  const [bulkScope, setBulkScope] = useState("all");
  const [bulkMinutes, setBulkMinutes] = useState(() => Math.max(5, Number(localStorage.getItem("admin_timeout_minutes") || 45)));
  const [tzBulkScope, setTzBulkScope] = useState("all");
  const [tzBulkValue, setTzBulkValue] = useState(() => readPrefs().timezone || "Asia/Kolkata");

  const getRoleDefaultFeatures = useCallback(
    (roleKey) => {
      const r = String(roleKey || "viewer").toLowerCase();
      if (r === "superadmin") return [...ALL_STUDIO_FEATURES];
      const list = roleMatrix[r] || DEFAULT_ROLE_PERMISSIONS[r] || ["Overview"];
      return Array.isArray(list) && list.length > 0 ? [...list] : ["Overview"];
    },
    [roleMatrix]
  );

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [uRes, setRes] = await Promise.allSettled([
        callApi("list_users", {}, session),
        callApi("settings", {}, session),
      ]);
      let latestRoles = null;
      if (uRes.status === "fulfilled" && uRes.value) {
        const u = uRes.value;
        setUsers(u.users || []);
        setBulkMinutes(u.default_session_timeout_minutes || Math.max(5, Number(localStorage.getItem("admin_timeout_minutes") || 45)));
        const resolvedTz = u.default_timezone || readPrefs().timezone;
        if (resolvedTz) setTzBulkValue(resolvedTz);
        if (u.role_permissions) {
          latestRoles = readRolePermissionsMap({ role_permissions: u.role_permissions });
        }
      } else if (uRes.status === "rejected") {
        notify(uRes.reason?.message || "Failed to load users.", "error");
      }
      if (setRes.status === "fulfilled" && setRes.value?.settings?.role_permissions) {
        latestRoles = readRolePermissionsMap(setRes.value.settings);
      }
      if (latestRoles) {
        setRoleMatrix(latestRoles);
        setSavedRoleMatrix(latestRoles);
      }
    } catch (error) {
      notify(error.message, "error");
    } finally {
      setLoading(false);
    }
  }, [session, notify]);

  useEffect(() => {
    load();
  }, [load, refreshTick]);

  const isRoleDirty = (rk) => {
    const a = [...(roleMatrix[rk] || [])].sort().join("|");
    const b = [...(savedRoleMatrix[rk] || [])].sort().join("|");
    return a !== b;
  };

  // Save a SINGLE role's changes without losing unsaved edits in other roles or touching unrelated state
  const saveSingleRole = async (rk) => {
    setSavingRoleKey(rk);
    try {
      const payloadMatrix = {
        ...savedRoleMatrix,
        [rk]: Array.isArray(roleMatrix[rk]) && roleMatrix[rk].length > 0 ? roleMatrix[rk] : ["Overview"],
      };
      const res = await callApi("save_role_permissions", { role_permissions: payloadMatrix }, session);
      const cleanSaved = res?.role_permissions ? { ...DEFAULT_ROLE_PERMISSIONS, ...res.role_permissions } : payloadMatrix;
      localStorage.setItem("studio_role_permissions", JSON.stringify(cleanSaved));
      setSavedRoleMatrix(cleanSaved);
      setRoleMatrix((prev) => ({ ...prev, [rk]: cleanSaved[rk] || payloadMatrix[rk] }));
      notify(`Saved features for "${rk}" role.`);
      onTimeoutUpdated?.();
    } catch (err) {
      notify(err.message, "error");
    } finally {
      setSavingRoleKey("");
    }
  };

  const resetSingleRoleDraft = (rk) => {
    setRoleMatrix((prev) => ({
      ...prev,
      [rk]: [...(savedRoleMatrix[rk] || DEFAULT_ROLE_PERMISSIONS[rk] || ["Overview"])],
    }));
  };

  const toggleMatrixFeature = (roleKey, pageName) => {
    setRoleMatrix((prev) => {
      const cur = Array.isArray(prev[roleKey]) ? prev[roleKey] : [];
      const next = cur.includes(pageName) ? cur.filter((p) => p !== pageName) : [...cur, pageName];
      return { ...prev, [roleKey]: next.length ? next : ["Overview"] };
    });
  };

  const setMatrixPreset = (roleKey, mode) => {
    setRoleMatrix((prev) => ({
      ...prev,
      [roleKey]:
        mode === "all"
          ? [...ALL_STUDIO_FEATURES]
          : mode === "readonly"
          ? ["Overview", "History", "Analytics"]
          : ["Overview"],
    }));
  };

  const handleCreateRoleSubmit = async (e) => {
    e.preventDefault();
    const slug = newRoleDraft.name.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "");
    if (!slug || slug.length < 2) {
      notify("Enter a role name (2+ letters/numbers, e.g. editor).", "error");
      return;
    }
    if (slug === "superadmin") {
      notify("Superadmin is reserved.", "error");
      return;
    }
    if (savedRoleMatrix[slug]) {
      notify(`Role "${slug}" already exists — edit it directly in the list.`, "error");
      return;
    }
    setSavingRoleKey("__create__");
    try {
      const feats = newRoleDraft.features.length > 0 ? newRoleDraft.features : ["Overview"];
      const nextMatrix = { ...savedRoleMatrix, [slug]: feats };
      const res = await callApi("save_role_permissions", { role_permissions: nextMatrix }, session);
      const cleanSaved = res?.role_permissions ? { ...DEFAULT_ROLE_PERMISSIONS, ...res.role_permissions } : nextMatrix;
      localStorage.setItem("studio_role_permissions", JSON.stringify(cleanSaved));
      setSavedRoleMatrix(cleanSaved);
      setRoleMatrix(cleanSaved);
      setShowCreateRoleModal(false);
      setNewRoleDraft({ name: "", features: ["Overview", "History", "Analytics"] });
      setExpandedRole(slug);
      setActiveSubTab("roles");
      notify(`Created role "${slug}" (${feats.length} features)!`);
      onTimeoutUpdated?.();
    } catch (err) {
      notify(err.message, "error");
    } finally {
      setSavingRoleKey("");
    }
  };

  const handleDeleteRole = async (roleKey) => {
    if (["operator", "viewer"].includes(roleKey)) return;
    if (!confirm(`Delete custom role "${roleKey}"?`)) return;
    setSavingRoleKey(roleKey);
    try {
      const nextMatrix = { ...savedRoleMatrix };
      delete nextMatrix[roleKey];
      const res = await callApi("save_role_permissions", { role_permissions: nextMatrix }, session);
      const cleanSaved = res?.role_permissions ? { ...DEFAULT_ROLE_PERMISSIONS, ...res.role_permissions } : nextMatrix;
      localStorage.setItem("studio_role_permissions", JSON.stringify(cleanSaved));
      setSavedRoleMatrix(cleanSaved);
      setRoleMatrix((prev) => {
        const copy = { ...prev };
        delete copy[roleKey];
        return copy;
      });
      if (expandedRole === roleKey) setExpandedRole("");
      notify(`Deleted custom role "${roleKey}".`);
      onTimeoutUpdated?.();
    } catch (err) {
      notify(err.message, "error");
    } finally {
      setSavingRoleKey("");
    }
  };

  const deletedCount = users.filter((u) => u.is_deleted).length;

  const visible = users.filter((u) => {
    if (!showDeleted && u.is_deleted) return false;
    const matchesQuery = `${u.display_name || ""} ${u.username || ""} ${u.last_login_ip || ""}`
      .toLowerCase()
      .includes(search.toLowerCase());
    const matchesRole = roleFilter === "all" || u.role === roleFilter;
    const stateKey = u.is_deleted ? "deleted" : u.active === false ? "suspended" : "active";
    const matchesStatus = statusFilter === "all" || statusFilter === stateKey;
    const hasPersonal = Boolean(u.telegram_chat_id || u.whatsapp_phone);
    const matchesOtp =
      otpFilter === "all" ||
      (otpFilter === "whatsapp"
        ? Boolean(u.whatsapp_phone)
        : otpFilter === "personal"
        ? hasPersonal
        : !hasPersonal);
    return matchesQuery && matchesRole && matchesStatus && matchesOtp;
  });

  const applyBulkTimeout = async () => {
    setSaving(true);
    try {
      const payload =
        bulkScope === "all"
          ? { scope: "all", minutes: Number(bulkMinutes) }
          : { scope: "role", role: bulkScope, minutes: Number(bulkMinutes) };
      const res = await callApi("set_session_timeout", payload, session);
      notify(res.message || "Session timeout updated.");
      onTimeoutUpdated?.();
      await load();
    } catch (error) {
      notify(error.message, "error");
    } finally {
      setSaving(false);
    }
  };

  const applyBulkTimezone = async () => {
    setSaving(true);
    try {
      const payload =
        tzBulkScope === "all"
          ? { scope: "all", timezone: tzBulkValue }
          : { scope: "role", role: tzBulkScope, timezone: tzBulkValue };
      const res = await callApi("set_user_timezone", payload, session);
      if (tzBulkScope === "all") {
        const cur = readPrefs();
        localStorage.setItem("studio_prefs", JSON.stringify({ ...cur, timezone: tzBulkValue }));
      }
      notify(res.message || `Timezone updated to ${tzBulkValue}.`);
      onTimeoutUpdated?.();
      await load();
    } catch (error) {
      notify(error.message, "error");
    } finally {
      setSaving(false);
    }
  };

  const create = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      const payload = {
        ...form,
        custom_features:
          form.use_custom_features && Array.isArray(form.custom_features) && form.custom_features.length > 0
            ? form.custom_features
            : null,
      };
      await callApi("create_user", payload, session);
      setForm({
        ...empty,
        custom_features: getRoleDefaultFeatures("operator"),
      });
      setShowAddModal(false);
      notify("User created.");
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
      if (editUser.role !== "superadmin") {
        await callApi(
          "update_user",
          {
            user_id: editUser.id,
            display_name: editUser.display_name,
            role: editUser.role,
            mfa_enabled: editUser.mfa_enabled !== false,
            custom_features:
              editUser.use_custom_features && Array.isArray(editUser.custom_features) && editUser.custom_features.length > 0
                ? editUser.custom_features
                : null,
            telegram_chat_id: editUser.telegram_chat_id,
            whatsapp_phone: editUser.whatsapp_phone,
            otp_channel: editUser.otp_channel,
            timezone: editUser.timezone,
            active: editUser.active !== false,
          },
          session
        );
        if (newPass.trim()) {
          await callApi("reset_user_password", { user_id: editUser.id, password: newPass }, session);
        }
      } else {
        await callApi(
          "update_user",
          {
            user_id: editUser.id,
            mfa_enabled: editUser.mfa_enabled !== false,
            whatsapp_phone: editUser.whatsapp_phone,
            otp_channel: editUser.otp_channel,
            timezone: editUser.timezone,
          },
          session
        );
      }
      await callApi(
        "set_session_timeout",
        { scope: "single", user_id: editUser.id, minutes: Number(editUser.session_timeout_minutes || 15) },
        session
      );
      notify(`Saved @${editUser.username}.`);
      onTimeoutUpdated?.();
      setEditUser(null);
      setNewPass("");
      await load();
    } catch (error) {
      notify(error.message, "error");
    } finally {
      setSaving(false);
    }
  };

  const restoreUser = async (user) => {
    setSaving(true);
    try {
      await callApi(
        "update_user",
        {
          user_id: user.id,
          display_name: user.display_name,
          role: user.role,
          telegram_chat_id: user.telegram_chat_id || "",
          active: true,
          restore: true,
        },
        session
      );
      notify(`Restored @${user.username}.`);
      setEditUser(null);
      await load();
    } catch (error) {
      notify(error.message, "error");
    } finally {
      setSaving(false);
    }
  };

  const remove = async (user) => {
    if (!confirm(`Delete user @${user.username}?`)) return;
    setSaving(true);
    try {
      const res = await callApi("delete_user", { user_id: user.id }, session);
      notify(res.message || `Deleted @${user.username}.`);
      setEditUser(null);
      await load();
    } catch (error) {
      notify(error.message, "error");
    } finally {
      setSaving(false);
    }
  };

  useEffect(() => {
    onBusyChange?.(Boolean(loading));
    return () => onBusyChange?.(false);
  }, [loading, onBusyChange]);

  const litePillStyle = {
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    padding: "3px 9px",
    borderRadius: "7px",
    border: "1px solid var(--line, #e2e8f0)",
    background: "var(--surface-subtle, #f8fafc)",
    color: "var(--ink, #1e293b)",
    fontSize: "0.78rem",
    height: "30px",
    boxSizing: "border-box",
  };
  const liteSelectStyle = {
    background: "transparent",
    color: "inherit",
    border: "none",
    fontSize: "0.78rem",
    fontWeight: 600,
    padding: "0 2px",
    outline: "none",
    cursor: "pointer",
  };
  const litePrimaryBtnStyle = {
    background: "#111827",
    border: "1px solid #111827",
    color: "#ffffff",
    padding: "5px 13px",
    borderRadius: "8px",
    fontSize: "0.8rem",
    fontWeight: 600,
    height: "32px",
    display: "inline-flex",
    alignItems: "center",
    gap: "5px",
    boxShadow: "none",
    cursor: "pointer",
  };

  const renderCompactFeatureChips = ({
    roleName,
    useCustom,
    selectedFeatures,
    onToggleUseCustom,
    onToggleFeature,
    onSelectAll,
    onSelectMin,
  }) => {
    const roleDefaults = getRoleDefaultFeatures(roleName);
    const effectiveList = useCustom ? selectedFeatures : roleDefaults;

    return (
      <div
        className="span-two"
        style={{
          padding: "10px 12px",
          borderRadius: "9px",
          border: "1px solid var(--line, #dbe3f0)",
          background: "var(--surface-subtle, #f8fafc)",
          display: "grid",
          gap: "8px",
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "6px" }}>
          <span style={{ fontSize: "0.79rem", fontWeight: 600 }}>
            Features ({effectiveList.length}/{ALL_STUDIO_FEATURES.length})
            <span className="muted" style={{ fontWeight: 400, marginLeft: "6px" }}>
              {useCustom ? "· Custom user override" : `· Inheriting "${roleName}" role`}
            </span>
          </span>
          <div style={{ display: "flex", gap: "5px", alignItems: "center" }}>
            {useCustom && (
              <button
                type="button"
                className="secondary compact-btn"
                style={{ padding: "2px 8px", fontSize: "0.72rem", height: "25px" }}
                onClick={() => onToggleUseCustom(false, roleDefaults)}
              >
                Reset to Role
              </button>
            )}
            <button
              type="button"
              className="secondary compact-btn"
              style={{ padding: "2px 8px", fontSize: "0.72rem", height: "25px" }}
              onClick={onSelectAll}
            >
              Select All
            </button>
            <button
              type="button"
              className="secondary compact-btn"
              style={{ padding: "2px 8px", fontSize: "0.72rem", height: "25px" }}
              onClick={onSelectMin}
            >
              Read-Only
            </button>
          </div>
        </div>

        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fill, minmax(140px, 1fr))",
            gap: "6px",
          }}
        >
          {ALL_STUDIO_FEATURES.map((pg) => {
            const checked = effectiveList.includes(pg);
            return (
              <label
                key={pg}
                style={{
                  display: "flex",
                  flexDirection: "row",
                  alignItems: "center",
                  gap: "7px",
                  padding: "6px 9px",
                  borderRadius: "7px",
                  border: checked ? "1px solid rgba(37, 99, 235, 0.45)" : "1px solid var(--line, #e2e8f0)",
                  background: checked ? "rgba(37, 99, 235, 0.07)" : "var(--surface, #fff)",
                  fontSize: "0.76rem",
                  fontWeight: checked ? 600 : 500,
                  cursor: "pointer",
                  margin: 0,
                }}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => onToggleFeature(pg, effectiveList)}
                  style={{ width: "14px", height: "14px", margin: 0, flexShrink: 0 }}
                />
                <span>{pg}</span>
              </label>
            );
          })}
        </div>
      </div>
    );
  };

  if (loading && users.length === 0) {
    return <PageStructureSkeleton page="Users & roles" />;
  }

  const roleKeys = Object.keys(roleMatrix);

  return (
    <section className="panel lm-users-panel gpt-minimal-panel" style={{ padding: "14px 16px" }}>
      {/* TOP BAR: ONLY `+ Create Role` ON ROLES TAB (NO TOP SAVE BUTTON!) AND `+ Add User` ON USERS TAB */}
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: "8px",
          paddingBottom: "10px",
          marginBottom: "12px",
          borderBottom: "1px solid var(--line, #e2e8f0)",
        }}
      >
        <div className="lm-tabs" style={{ marginBottom: 0 }}>
          <button
            type="button"
            className={activeSubTab === "users" ? "active" : ""}
            onClick={() => setActiveSubTab("users")}
          >
            Users ({users.filter((u) => showDeleted || !u.is_deleted).length})
          </button>
          <button
            type="button"
            className={activeSubTab === "roles" ? "active" : ""}
            onClick={() => setActiveSubTab("roles")}
          >
            Roles ({roleKeys.length + 1})
          </button>
        </div>

        {activeSubTab === "roles" ? (
          <button
            type="button"
            style={litePrimaryBtnStyle}
            onClick={() => {
              setNewRoleDraft({ name: "", features: ["Overview", "History", "Analytics"] });
              setShowCreateRoleModal(true);
            }}
          >
            + Create Role
          </button>
        ) : (
          <button
            type="button"
            style={litePrimaryBtnStyle}
            onClick={() => {
              setForm({
                ...empty,
                role: "operator",
                mfa_enabled: true,
                use_custom_features: false,
                custom_features: getRoleDefaultFeatures("operator"),
              });
              setShowAddModal(true);
            }}
          >
            + Add User
          </button>
        )}
      </div>

      {/* ROLES TAB: CLEAN ROLE CARDS WITH PER-ROLE `Save` AND `Delete Role` INSIDE EACH ROLE */}
      {activeSubTab === "roles" ? (
        <div style={{ display: "grid", gap: "10px" }}>
          {/* Superadmin Card (Protected Reference) */}
          <div
            style={{
              padding: "12px 14px",
              borderRadius: "10px",
              border: "1px solid var(--line, #e2e8f0)",
              background: "var(--surface-subtle, #f8fafc)",
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              flexWrap: "wrap",
              gap: "10px",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
              <strong style={{ fontSize: "0.88rem" }}>Superadmin</strong>
              <span className="gpt-role-chip">
                {users.filter((u) => !u.is_deleted && u.role === "superadmin").length} user
              </span>
              <span className="muted" style={{ fontSize: "0.79rem" }}>
                Full access to all {ALL_STUDIO_FEATURES.length} Studio features
              </span>
            </div>
            <span
              style={{
                fontSize: "0.74rem",
                fontWeight: 600,
                padding: "3px 9px",
                borderRadius: "6px",
                background: "rgba(15, 23, 42, 0.06)",
                color: "var(--muted, #64748b)",
              }}
            >
              System Owner · Protected
            </span>
          </div>

          {/* Each Editable Role Card with Save & Delete Inside That Role */}
          {Object.entries(roleMatrix).map(([rk, pages]) => {
            const count = users.filter((u) => !u.is_deleted && String(u.role).toLowerCase() === rk).length;
            const isBuiltIn = rk === "operator" || rk === "viewer";
            const isOpen = expandedRole === rk;
            const dirty = isRoleDirty(rk);
            const isSavingThis = savingRoleKey === rk;

            return (
              <div
                key={rk}
                style={{
                  borderRadius: "10px",
                  border: dirty
                    ? "1.5px solid #2563eb"
                    : isOpen
                    ? "1px solid var(--input-border, #cbd5e1)"
                    : "1px solid var(--line, #e2e8f0)",
                  background: "var(--surface, #ffffff)",
                  overflow: "hidden",
                }}
              >
                {/* Role Header Row */}
                <div
                  style={{
                    padding: "11px 14px",
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    flexWrap: "wrap",
                    gap: "10px",
                    background: isOpen ? "var(--surface-subtle, #f8fafc)" : "transparent",
                    borderBottom: isOpen ? "1px solid var(--line, #e2e8f0)" : "none",
                  }}
                >
                  <div
                    style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap", flex: 1, minWidth: "220px", cursor: "pointer" }}
                    onClick={() => setExpandedRole(isOpen ? "" : rk)}
                  >
                    <strong style={{ fontSize: "0.9rem", textTransform: "capitalize" }}>{rk}</strong>
                    <span className="gpt-role-chip">
                      {(pages || []).length}/{ALL_STUDIO_FEATURES.length} features
                    </span>
                    <small className="muted" style={{ fontSize: "0.77rem" }}>
                      {count} {count === 1 ? "user" : "users"}
                    </small>
                    {dirty && (
                      <span
                        style={{
                          fontSize: "0.72rem",
                          fontWeight: 700,
                          padding: "2px 8px",
                          borderRadius: "999px",
                          background: "rgba(37, 99, 235, 0.12)",
                          color: "#1d4ed8",
                        }}
                      >
                        Unsaved changes
                      </span>
                    )}
                    {!isOpen && (
                      <div style={{ display: "flex", flexWrap: "wrap", gap: "4px", marginLeft: "4px" }}>
                        {(pages || []).slice(0, 6).map((pg) => (
                          <span
                            key={pg}
                            style={{
                              fontSize: "0.72rem",
                              padding: "2px 7px",
                              borderRadius: "5px",
                              background: "var(--surface-subtle, #f1f5f9)",
                              border: "1px solid var(--line, #e2e8f0)",
                              color: "var(--ink, #334155)",
                            }}
                          >
                            {pg}
                          </span>
                        ))}
                        {(pages || []).length > 6 && (
                          <span className="muted" style={{ fontSize: "0.72rem", alignSelf: "center" }}>
                            +{(pages || []).length - 6} more
                          </span>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Per-Role Actions Right Inside the Role Header */}
                  <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                    {dirty && (
                      <button
                        type="button"
                        onClick={() => saveSingleRole(rk)}
                        disabled={isSavingThis}
                        style={{
                          height: "30px",
                          padding: "0 12px",
                          borderRadius: "7px",
                          border: "1px solid #2563eb",
                          background: "#2563eb",
                          color: "#ffffff",
                          fontSize: "0.77rem",
                          fontWeight: 600,
                          cursor: "pointer",
                        }}
                      >
                        {isSavingThis ? "Saving…" : "Save Changes"}
                      </button>
                    )}
                    <button
                      type="button"
                      className="secondary compact-btn"
                      style={{ height: "30px", padding: "0 11px", fontSize: "0.77rem" }}
                      onClick={() => setExpandedRole(isOpen ? "" : rk)}
                    >
                      {isOpen ? "Close" : "Edit Permissions"}
                    </button>
                    {!isBuiltIn && (
                      <button
                        type="button"
                        onClick={() => handleDeleteRole(rk)}
                        disabled={isSavingThis}
                        style={{
                          height: "30px",
                          padding: "0 11px",
                          borderRadius: "7px",
                          border: "1px solid rgba(220, 38, 38, 0.35)",
                          background: "rgba(220, 38, 38, 0.07)",
                          color: "#b91c1c",
                          fontSize: "0.77rem",
                          fontWeight: 600,
                          cursor: "pointer",
                        }}
                      >
                        Delete Role
                      </button>
                    )}
                  </div>
                </div>

                {/* Expanded Per-Role Feature Checkboxes + Dedicated Per-Role Save Footer */}
                {isOpen && (
                  <div style={{ padding: "12px 14px", display: "grid", gap: "12px" }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "8px" }}>
                      <span className="muted" style={{ fontSize: "0.78rem" }}>
                        Select which sidebar pages &amp; capabilities users with the <strong style={{ textTransform: "capitalize" }}>{rk}</strong> role can access:
                      </span>
                      <div style={{ display: "flex", gap: "6px" }}>
                        <button
                          type="button"
                          className="secondary compact-btn"
                          style={{ height: "26px", padding: "0 9px", fontSize: "0.73rem" }}
                          onClick={() => setMatrixPreset(rk, "all")}
                        >
                          Select All
                        </button>
                        <button
                          type="button"
                          className="secondary compact-btn"
                          style={{ height: "26px", padding: "0 9px", fontSize: "0.73rem" }}
                          onClick={() => setMatrixPreset(rk, "readonly")}
                        >
                          Read-Only Preset
                        </button>
                        <button
                          type="button"
                          className="secondary compact-btn"
                          style={{ height: "26px", padding: "0 9px", fontSize: "0.73rem" }}
                          onClick={() => setMatrixPreset(rk, "min")}
                        >
                          Overview Only
                        </button>
                      </div>
                    </div>

                    <div
                      style={{
                        display: "grid",
                        gridTemplateColumns: "repeat(auto-fill, minmax(165px, 1fr))",
                        gap: "8px",
                      }}
                    >
                      {ALL_STUDIO_FEATURES.map((pg) => {
                        const on = (pages || []).includes(pg);
                        return (
                          <label
                            key={pg}
                            style={{
                              display: "flex",
                              flexDirection: "row",
                              alignItems: "center",
                              gap: "8px",
                              padding: "8px 10px",
                              borderRadius: "8px",
                              border: on ? "1px solid rgba(37, 99, 235, 0.45)" : "1px solid var(--line, #e2e8f0)",
                              background: on ? "rgba(37, 99, 235, 0.06)" : "var(--surface-subtle, #f8fafc)",
                              fontSize: "0.8rem",
                              fontWeight: on ? 600 : 500,
                              cursor: "pointer",
                              margin: 0,
                            }}
                          >
                            <input
                              type="checkbox"
                              checked={on}
                              onChange={() => toggleMatrixFeature(rk, pg)}
                              style={{ width: "15px", height: "15px", margin: 0, flexShrink: 0 }}
                            />
                            <span>{pg}</span>
                          </label>
                        );
                      })}
                    </div>

                    {/* Inside-Role Footer Bar: Save Role | Discard | Delete Role */}
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        flexWrap: "wrap",
                        gap: "8px",
                        paddingTop: "10px",
                        borderTop: "1px solid var(--line, #e2e8f0)",
                      }}
                    >
                      <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
                        <button
                          type="button"
                          onClick={() => saveSingleRole(rk)}
                          disabled={isSavingThis || !dirty}
                          style={{
                            height: "33px",
                            padding: "0 15px",
                            borderRadius: "8px",
                            border: dirty ? "1px solid #111827" : "1px solid var(--line, #cbd5e1)",
                            background: dirty ? "#111827" : "var(--surface-subtle, #f1f5f9)",
                            color: dirty ? "#ffffff" : "var(--muted, #94a3b8)",
                            fontSize: "0.8rem",
                            fontWeight: 600,
                            cursor: dirty ? "pointer" : "not-allowed",
                          }}
                        >
                          {isSavingThis ? "Saving…" : dirty ? `Save "${rk}" Permissions` : "Saved"}
                        </button>
                        {dirty && (
                          <button
                            type="button"
                            className="secondary compact-btn"
                            style={{ height: "33px", padding: "0 12px", fontSize: "0.79rem" }}
                            onClick={() => resetSingleRoleDraft(rk)}
                          >
                            Discard Changes
                          </button>
                        )}
                      </div>

                      {!isBuiltIn && (
                        <button
                          type="button"
                          onClick={() => handleDeleteRole(rk)}
                          disabled={isSavingThis}
                          style={{
                            height: "33px",
                            padding: "0 13px",
                            borderRadius: "8px",
                            border: "1px solid rgba(220, 38, 38, 0.4)",
                            background: "rgba(220, 38, 38, 0.08)",
                            color: "#b91c1c",
                            fontSize: "0.79rem",
                            fontWeight: 600,
                            cursor: "pointer",
                          }}
                        >
                          Delete "{rk}" Role
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <>
          <div className="lm-toolbar" style={{ gap: "6px" }}>
            <div className="lm-filter-group" style={{ gap: "6px" }}>
              <div className="lm-search-box" style={{ height: "30px", padding: "0 9px", borderRadius: "7px", fontSize: "0.79rem" }}>
                <span style={{ opacity: 0.55 }}>⌕</span>
                <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Filter users or IP…" style={{ fontSize: "0.79rem" }} />
              </div>
              <div style={litePillStyle}>
                <span className="muted" style={{ fontWeight: 500 }}>Role:</span>
                <select style={liteSelectStyle} value={roleFilter} onChange={(e) => setRoleFilter(e.target.value)}>
                  <option value="all">All</option>
                  <option value="superadmin">Superadmin</option>
                  {roleKeys.map((rk) => (
                    <option value={rk} key={rk}>{rk.charAt(0).toUpperCase() + rk.slice(1)}</option>
                  ))}
                </select>
              </div>
              <div style={litePillStyle}>
                <span className="muted" style={{ fontWeight: 500 }}>Status:</span>
                <select style={liteSelectStyle} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
                  <option value="all">All</option>
                  <option value="active">Active</option>
                  <option value="suspended">Suspended</option>
                  {showDeleted && <option value="deleted">Deleted</option>}
                </select>
              </div>
              <div style={litePillStyle}>
                <span className="muted" style={{ fontWeight: 500 }}>OTP:</span>
                <select style={liteSelectStyle} value={otpFilter} onChange={(e) => setOtpFilter(e.target.value)}>
                  <option value="all">All</option>
                  <option value="central">Admin Telegram</option>
                  <option value="personal">Personal TG / WA</option>
                  <option value="whatsapp">WhatsApp</option>
                </select>
              </div>
              <label className="check" style={{ margin: 0, fontSize: "0.78rem", cursor: "pointer" }}>
                <input type="checkbox" checked={showDeleted} onChange={(e) => setShowDeleted(e.target.checked)} />
                <span>Deleted ({deletedCount})</span>
              </label>
            </div>
          </div>

          <div className="lm-toolbar" style={{ marginTop: "6px", paddingTop: "6px", borderTop: "1px solid var(--line, #e2e8f0)", gap: "6px" }}>
            <div className="lm-filter-group" style={{ gap: "6px", fontSize: "0.78rem" }}>
              <span className="lm-filter-label" style={{ fontSize: "0.78rem" }}>Timeout:</span>
              <div style={litePillStyle}>
                <select style={liteSelectStyle} value={bulkScope} onChange={(e) => setBulkScope(e.target.value)}>
                  <option value="all">All users</option>
                  {roleKeys.map((rk) => (
                    <option value={rk} key={rk}>All {rk}s</option>
                  ))}
                </select>
              </div>
              <input
                type="number"
                min="5"
                max="720"
                value={bulkMinutes}
                onChange={(e) => setBulkMinutes(e.target.value)}
                style={{ width: "62px", height: "30px", padding: "3px 7px", fontSize: "0.78rem", borderRadius: "7px" }}
              />
              <span className="muted">min</span>
              <button type="button" className="secondary compact-btn" style={{ height: "30px", fontSize: "0.77rem", padding: "0 9px" }} disabled={saving} onClick={applyBulkTimeout}>
                Apply
              </button>

              <span className="lm-filter-label" style={{ marginLeft: "8px", fontSize: "0.78rem" }}>Timezone:</span>
              <div style={litePillStyle}>
                <select style={liteSelectStyle} value={tzBulkScope} onChange={(e) => setTzBulkScope(e.target.value)}>
                  <option value="all">All users</option>
                  {roleKeys.map((rk) => (
                    <option value={rk} key={rk}>All {rk}s</option>
                  ))}
                </select>
              </div>
              <select
                value={tzBulkValue}
                onChange={(e) => setTzBulkValue(e.target.value)}
                style={{ width: "auto", height: "30px", padding: "3px 7px", fontSize: "0.78rem", borderRadius: "7px" }}
              >
                {TIMEZONE_OPTIONS.map((tz) => (
                  <option value={tz.value} key={tz.value}>{tz.label}</option>
                ))}
              </select>
              <button type="button" className="secondary compact-btn" style={{ height: "30px", fontSize: "0.77rem", padding: "0 9px" }} disabled={saving} onClick={applyBulkTimezone}>
                Apply
              </button>
            </div>
          </div>

          <div className="table-scroll" style={{ marginTop: "8px" }}>
            <table className="lm-table">
              <thead>
                <tr>
                  <th style={{ width: "38px" }}>
                    <input
                      type="checkbox"
                      checked={visible.length > 0 && selectedIds.length === visible.length}
                      onChange={(e) => setSelectedIds(e.target.checked ? visible.map((u) => u.id) : [])}
                    />
                  </th>
                  <th style={{ width: "58px" }}>Edit</th>
                  <th>Display Name</th>
                  <th>Username</th>
                  <th>Role &amp; Features</th>
                  <th>Last Login &amp; IP</th>
                  <th>Timeout &amp; TZ</th>
                  <th>MFA &amp; OTP</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((u) => {
                  const isDeleted = Boolean(u.is_deleted);
                  const isActive = !isDeleted && u.active !== false;
                  const pillStatus = isDeleted ? "deleted" : isActive ? "active" : "suspended";
                  const pillLabel = isDeleted ? "Deleted" : isActive ? "Active" : "Suspended";
                  const hasCustomList = Array.isArray(u.custom_features) && u.custom_features.length > 0;
                  const effFeatures = Array.isArray(u.effective_features) && u.effective_features.length > 0
                    ? u.effective_features
                    : getRoleDefaultFeatures(u.role);

                  return (
                    <tr key={u.id} style={{ opacity: isDeleted ? 0.62 : 1 }}>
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
                          onClick={() => {
                            setEditUser({
                              ...u,
                              active: u.active !== false,
                              mfa_enabled: u.mfa_enabled !== false,
                              use_custom_features: hasCustomList,
                              custom_features: hasCustomList ? [...u.custom_features] : [...effFeatures],
                              telegram_chat_id: u.telegram_chat_id || "",
                              whatsapp_phone: u.whatsapp_phone || "",
                              otp_channel: u.otp_channel || "telegram",
                              timezone: u.timezone || "Asia/Kolkata",
                              session_timeout_minutes: u.session_timeout_minutes || 15,
                            });
                            setNewPass("");
                          }}
                        >
                          ✎
                        </button>
                      </td>
                      <td><strong style={{ fontWeight: 600 }}>{u.display_name || "—"}</strong></td>
                      <td className="muted">@{u.username}</td>
                      <td>
                        <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                          <span
                            className="gpt-role-chip"
                            style={{
                              padding: "2px 8px",
                              borderRadius: "6px",
                              fontSize: "0.75rem",
                              fontWeight: 600,
                              textTransform: "capitalize",
                              border: "1px solid var(--line, #e2e8f0)",
                              background: "var(--surface-subtle, #f8fafc)",
                            }}
                          >
                            {u.role}
                          </span>
                          <small className="muted" title={effFeatures.join(", ")} style={{ fontSize: "0.72rem" }}>
                            {u.role === "superadmin" ? "All 12" : `${effFeatures.length} features${hasCustomList ? " (custom)" : ""}`}
                          </small>
                        </div>
                      </td>
                      <td>
                        {u.last_login_at ? (
                          <>
                            <span style={{ fontWeight: 500, fontSize: "0.8rem" }}>{formatDate(u.last_login_at)}</span>
                            <br />
                            <small className="muted" style={{ fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace" }}>{u.last_login_ip || "—"}</small>
                          </>
                        ) : (
                          <span className="muted">Never</span>
                        )}
                      </td>
                      <td>
                        <span style={{ fontWeight: 500 }}>{u.session_timeout_minutes || 15}m</span>
                        <br />
                        <small className="muted">{u.timezone || "Asia/Kolkata"}</small>
                      </td>
                      <td style={{ fontSize: "0.8rem" }}>
                        {u.mfa_enabled === false ? (
                          <span
                            style={{
                              padding: "2px 7px",
                              borderRadius: "6px",
                              fontSize: "0.73rem",
                              fontWeight: 600,
                              background: "rgba(245, 158, 11, 0.14)",
                              color: "#b45309",
                            }}
                          >
                            MFA Off (Password only)
                          </span>
                        ) : u.otp_channel === "whatsapp" ? (
                          <span>WhatsApp · {u.whatsapp_phone || "Admin WA"}</span>
                        ) : u.otp_channel === "both" ? (
                          <span>TG + WA · {u.whatsapp_phone || "Admin WA"}</span>
                        ) : u.telegram_chat_id ? (
                          <span>TG · {u.telegram_chat_id}</span>
                        ) : (
                          <span className="muted">Admin TG</span>
                        )}
                      </td>
                      <td>
                        <span
                          className="gpt-status-chip"
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: "5px",
                            padding: "2px 8px",
                            borderRadius: "999px",
                            fontSize: "0.74rem",
                            fontWeight: 500,
                            border: "1px solid var(--line, #e2e8f0)",
                          }}
                        >
                          <span
                            style={{
                              width: "6px",
                              height: "6px",
                              borderRadius: "50%",
                              background: pillStatus === "active" ? "#10a37f" : pillStatus === "deleted" ? "#ef4444" : "#9ca3af",
                            }}
                          />
                          {pillLabel}
                        </span>
                      </td>
                    </tr>
                  );
                })}
                {!loading && !visible.length && (
                  <tr>
                    <td colSpan="9" className="empty-state">No users match your filters.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      {/* CREATE CUSTOM ROLE MODAL */}
      {showCreateRoleModal && (
        <div className="modal-backdrop" onClick={() => setShowCreateRoleModal(false)}>
          <div className="modal-card" style={{ maxWidth: "520px", width: "100%", padding: "18px" }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head" style={{ marginBottom: "12px" }}>
              <h3 style={{ fontSize: "1rem", margin: 0 }}>Create Custom Role</h3>
              <button type="button" className="toast-close" onClick={() => setShowCreateRoleModal(false)}>×</button>
            </div>
            <form onSubmit={handleCreateRoleSubmit} style={{ display: "grid", gap: "14px" }}>
              <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                <span style={{ fontSize: "0.81rem", fontWeight: 600 }}>Role Name</span>
                <input
                  required
                  autoFocus
                  value={newRoleDraft.name}
                  onChange={(e) => setNewRoleDraft({ ...newRoleDraft, name: e.target.value })}
                  placeholder="e.g. editor, publisher, analyst"
                  style={{
                    height: "38px",
                    padding: "7px 12px",
                    borderRadius: "8px",
                    border: "1px solid var(--input-border, #cbd5e1)",
                    fontSize: "0.85rem",
                  }}
                />
              </div>

              <div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "8px" }}>
                  <span style={{ fontSize: "0.81rem", fontWeight: 600 }}>
                    Allowed Features ({newRoleDraft.features.length}/{ALL_STUDIO_FEATURES.length})
                  </span>
                  <div style={{ display: "flex", gap: "5px" }}>
                    <button
                      type="button"
                      className="secondary compact-btn"
                      style={{ padding: "2px 8px", fontSize: "0.72rem", height: "25px" }}
                      onClick={() => setNewRoleDraft((d) => ({ ...d, features: [...ALL_STUDIO_FEATURES] }))}
                    >
                      Select All
                    </button>
                    <button
                      type="button"
                      className="secondary compact-btn"
                      style={{ padding: "2px 8px", fontSize: "0.72rem", height: "25px" }}
                      onClick={() => setNewRoleDraft((d) => ({ ...d, features: ["Overview"] }))}
                    >
                      Clear
                    </button>
                  </div>
                </div>

                <div
                  style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fill, minmax(145px, 1fr))",
                    gap: "7px",
                    padding: "10px",
                    borderRadius: "9px",
                    border: "1px solid var(--line, #dbe3f0)",
                    background: "var(--surface-subtle, #f8fafc)",
                  }}
                >
                  {ALL_STUDIO_FEATURES.map((pg) => {
                    const checked = newRoleDraft.features.includes(pg);
                    return (
                      <label
                        key={pg}
                        style={{
                          display: "flex",
                          flexDirection: "row",
                          alignItems: "center",
                          gap: "7px",
                          padding: "6px 9px",
                          borderRadius: "7px",
                          border: checked ? "1px solid rgba(37, 99, 235, 0.45)" : "1px solid var(--line, #e2e8f0)",
                          background: checked ? "rgba(37, 99, 235, 0.07)" : "var(--surface, #fff)",
                          fontSize: "0.77rem",
                          fontWeight: checked ? 600 : 500,
                          cursor: "pointer",
                          margin: 0,
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setNewRoleDraft((d) => {
                              const next = d.features.includes(pg)
                                ? d.features.filter((x) => x !== pg)
                                : [...d.features, pg];
                              return { ...d, features: next.length ? next : ["Overview"] };
                            })
                          }
                          style={{ width: "14px", height: "14px", margin: 0, flexShrink: 0 }}
                        />
                        <span>{pg}</span>
                      </label>
                    );
                  })}
                </div>
              </div>

              <div className="button-row" style={{ marginTop: "2px" }}>
                <button className="primary compact-btn" style={{ height: "35px", padding: "0 16px" }} disabled={savingRoleKey === "__create__"}>
                  {savingRoleKey === "__create__" ? "Creating…" : "Create & Save Role"}
                </button>
                <button type="button" className="secondary compact-btn" style={{ height: "35px", padding: "0 12px" }} onClick={() => setShowCreateRoleModal(false)}>
                  Cancel
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ADD USER MODAL */}
      {showAddModal && (
        <div className="modal-backdrop" onClick={() => setShowAddModal(false)}>
          <div className="modal-card" style={{ maxWidth: "560px", width: "100%", maxHeight: "86vh", overflowY: "auto", padding: "18px" }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head" style={{ marginBottom: "10px" }}>
              <h3 style={{ fontSize: "1rem", margin: 0 }}>Add User</h3>
              <button type="button" className="toast-close" onClick={() => setShowAddModal(false)}>×</button>
            </div>
            <form onSubmit={create}>
              <div className="two-col" style={{ gap: "10px" }}>
                <label>Display name<input required value={form.display_name} onChange={(e) => setForm({ ...form, display_name: e.target.value })} /></label>
                <label>Username<input required pattern="[a-zA-Z0-9._-]{3,40}" value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} /></label>
                <label>Password (12+ chars)<input required type="password" minLength="12" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></label>
                <label>
                  Role
                  <select
                    value={form.role}
                    onChange={(e) => {
                      const nextR = e.target.value;
                      setForm((prev) => ({
                        ...prev,
                        role: nextR,
                        custom_features: prev.use_custom_features ? prev.custom_features : getRoleDefaultFeatures(nextR),
                      }));
                    }}
                  >
                    {roleKeys.map((rk) => (
                      <option value={rk} key={rk}>{rk.charAt(0).toUpperCase() + rk.slice(1)}</option>
                    ))}
                  </select>
                </label>

                {renderCompactFeatureChips({
                  roleName: form.role,
                  useCustom: form.use_custom_features,
                  selectedFeatures: form.custom_features,
                  onToggleUseCustom: (checked, roleDefs) =>
                    setForm((prev) => ({ ...prev, use_custom_features: checked, custom_features: [...roleDefs] })),
                  onToggleFeature: (pg, currentEffective) =>
                    setForm((prev) => {
                      const next = currentEffective.includes(pg)
                        ? currentEffective.filter((x) => x !== pg)
                        : [...currentEffective, pg];
                      return { ...prev, use_custom_features: true, custom_features: next.length ? next : ["Overview"] };
                    }),
                  onSelectAll: () =>
                    setForm((prev) => ({ ...prev, use_custom_features: true, custom_features: [...ALL_STUDIO_FEATURES] })),
                  onSelectMin: () =>
                    setForm((prev) => ({ ...prev, use_custom_features: true, custom_features: ["Overview", "History", "Analytics"] })),
                })}

                <label
                  className="check span-two"
                  style={{
                    margin: 0,
                    padding: "8px 10px",
                    borderRadius: "8px",
                    border: "1px solid var(--line, #dbe3f0)",
                    background: "var(--surface-subtle, #f8fafc)",
                    cursor: "pointer",
                  }}
                >
                  <input
                    type="checkbox"
                    checked={form.mfa_enabled !== false}
                    onChange={(e) => setForm({ ...form, mfa_enabled: e.target.checked })}
                  />
                  <span style={{ fontSize: "0.79rem" }}>
                    <strong>Require MFA / OTP</strong> (Untick for Username &amp; Password only — user cannot change this)
                  </span>
                </label>

                <label style={{ opacity: form.mfa_enabled === false ? 0.5 : 1 }}>
                  OTP Channel
                  <select disabled={form.mfa_enabled === false} value={form.otp_channel} onChange={(e) => setForm({ ...form, otp_channel: e.target.value })}>
                    <option value="telegram">Telegram</option>
                    <option value="whatsapp">WhatsApp</option>
                    <option value="both">Telegram + WhatsApp</option>
                  </select>
                </label>
                <label>
                  Timezone
                  <select value={form.timezone} onChange={(e) => setForm({ ...form, timezone: e.target.value })}>
                    {TIMEZONE_OPTIONS.map((tz) => (
                      <option value={tz.value} key={tz.value}>{tz.label}</option>
                    ))}
                  </select>
                </label>
                <label>
                  Telegram Chat ID (optional)
                  <input value={form.telegram_chat_id} onChange={(e) => setForm({ ...form, telegram_chat_id: e.target.value })} placeholder="Blank = Admin TG" />
                </label>
                <label>
                  WhatsApp Phone (optional)
                  <input value={form.whatsapp_phone} onChange={(e) => setForm({ ...form, whatsapp_phone: e.target.value })} placeholder="e.g. 9198XXXXXXXX" />
                </label>
              </div>
              <div className="button-row" style={{ marginTop: "12px" }}>
                <button className="primary compact-btn" style={{ height: "34px", padding: "0 14px" }} disabled={saving}>Create User</button>
                <button type="button" className="secondary compact-btn" style={{ height: "34px", padding: "0 12px" }} onClick={() => setShowAddModal(false)}>Cancel</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* EDIT USER MODAL */}
      {editUser && (
        <div className="modal-backdrop" onClick={() => setEditUser(null)}>
          <div className="modal-card" style={{ maxWidth: "560px", width: "100%", maxHeight: "86vh", overflowY: "auto", padding: "18px" }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head" style={{ marginBottom: "10px" }}>
              <h3 style={{ fontSize: "1rem", margin: 0 }}>Edit @{editUser.username}</h3>
              <button type="button" className="toast-close" onClick={() => setEditUser(null)}>×</button>
            </div>
            <form onSubmit={saveEditUser}>
              <div className="two-col" style={{ gap: "10px" }}>
                {editUser.role !== "superadmin" && (
                  <>
                    <label>Display name<input required value={editUser.display_name || ""} onChange={(e) => setEditUser({ ...editUser, display_name: e.target.value })} /></label>
                    <label>
                      Role
                      <select
                        value={editUser.role}
                        onChange={(e) => {
                          const nextR = e.target.value;
                          setEditUser((prev) => ({
                            ...prev,
                            role: nextR,
                            custom_features: prev.use_custom_features ? prev.custom_features : getRoleDefaultFeatures(nextR),
                          }));
                        }}
                      >
                        {roleKeys.map((rk) => (
                          <option value={rk} key={rk}>{rk.charAt(0).toUpperCase() + rk.slice(1)}</option>
                        ))}
                      </select>
                    </label>

                    {renderCompactFeatureChips({
                      roleName: editUser.role,
                      useCustom: editUser.use_custom_features,
                      selectedFeatures: editUser.custom_features || getRoleDefaultFeatures(editUser.role),
                      onToggleUseCustom: (checked, roleDefs) =>
                        setEditUser((prev) => ({ ...prev, use_custom_features: checked, custom_features: [...roleDefs] })),
                      onToggleFeature: (pg, currentEffective) =>
                        setEditUser((prev) => {
                          const next = currentEffective.includes(pg)
                            ? currentEffective.filter((x) => x !== pg)
                            : [...currentEffective, pg];
                          return { ...prev, use_custom_features: true, custom_features: next.length ? next : ["Overview"] };
                        }),
                      onSelectAll: () =>
                        setEditUser((prev) => ({ ...prev, use_custom_features: true, custom_features: [...ALL_STUDIO_FEATURES] })),
                      onSelectMin: () =>
                        setEditUser((prev) => ({ ...prev, use_custom_features: true, custom_features: ["Overview", "History", "Analytics"] })),
                    })}

                    <label>
                      Status
                      <select
                        value={editUser.active === false ? "suspended" : "active"}
                        onChange={(e) => setEditUser({ ...editUser, active: e.target.value === "active" })}
                      >
                        <option value="active">Active</option>
                        <option value="suspended">Suspended</option>
                      </select>
                    </label>
                    <label>
                      Reset Password (optional)
                      <input type="password" minLength="12" value={newPass} onChange={(e) => setNewPass(e.target.value)} placeholder="Blank keeps current" />
                    </label>
                  </>
                )}

                <label
                  className="check span-two"
                  style={{
                    margin: 0,
                    padding: "8px 10px",
                    borderRadius: "8px",
                    border: "1px solid var(--line, #dbe3f0)",
                    background: "var(--surface-subtle, #f8fafc)",
                    cursor: "pointer",
                  }}
                >
                  <input
                    type="checkbox"
                    checked={editUser.mfa_enabled !== false}
                    onChange={(e) => setEditUser({ ...editUser, mfa_enabled: e.target.checked })}
                  />
                  <span style={{ fontSize: "0.79rem" }}>
                    <strong>Require MFA / OTP</strong> (Untick for Username &amp; Password only — user cannot change this)
                  </span>
                </label>

                <label style={{ opacity: editUser.mfa_enabled === false ? 0.5 : 1 }}>
                  OTP Channel
                  <select disabled={editUser.mfa_enabled === false} value={editUser.otp_channel || "telegram"} onChange={(e) => setEditUser({ ...editUser, otp_channel: e.target.value })}>
                    <option value="telegram">Telegram</option>
                    <option value="whatsapp">WhatsApp</option>
                    <option value="both">Telegram + WhatsApp</option>
                  </select>
                </label>
                <label>
                  Timezone
                  <select value={editUser.timezone || "Asia/Kolkata"} onChange={(e) => setEditUser({ ...editUser, timezone: e.target.value })}>
                    {TIMEZONE_OPTIONS.map((tz) => (
                      <option value={tz.value} key={tz.value}>{tz.label}</option>
                    ))}
                  </select>
                </label>
                <label>
                  Telegram Chat ID
                  <input value={editUser.telegram_chat_id || ""} onChange={(e) => setEditUser({ ...editUser, telegram_chat_id: e.target.value })} placeholder="Blank = Admin TG" />
                </label>
                <label>
                  WhatsApp Number
                  <input value={editUser.whatsapp_phone || ""} onChange={(e) => setEditUser({ ...editUser, whatsapp_phone: e.target.value })} placeholder="e.g. 9198XXXXXXXX" />
                </label>
                <label className="span-two">
                  Session Timeout (minutes, 5–720)
                  <input
                    type="number"
                    min="5"
                    max="720"
                    required
                    value={editUser.session_timeout_minutes || 15}
                    onChange={(e) => setEditUser({ ...editUser, session_timeout_minutes: Number(e.target.value) })}
                  />
                </label>
              </div>
              <div className="button-row" style={{ marginTop: "12px", justifyContent: "space-between", flexWrap: "wrap" }}>
                <div className="button-row">
                  <button className="primary compact-btn" style={{ height: "34px", padding: "0 14px" }} disabled={saving}>Save Changes</button>
                  {editUser.is_deleted && (
                    <button type="button" className="secondary compact-btn" style={{ height: "34px" }} disabled={saving} onClick={() => restoreUser(editUser)}>
                      Restore
                    </button>
                  )}
                  <button type="button" className="secondary compact-btn" style={{ height: "34px", padding: "0 12px" }} onClick={() => setEditUser(null)}>Cancel</button>
                </div>
                {editUser.role !== "superadmin" && (
                  <button type="button" className="danger compact-btn" style={{ height: "34px", padding: "0 12px" }} disabled={saving} onClick={() => remove(editUser)}>
                    Delete
                  </button>
                )}
              </div>
            </form>
          </div>
        </div>
      )}
    </section>
  );
}

function SecurityAuditPage({ session, notify, refreshTick, onBusyChange }) {
  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [timeRange, setTimeRange] = useState("24h");
  const [customStart, setCustomStart] = useState("");
  const [customEnd, setCustomEnd] = useState("");
  const [filters, setFilters] = useState({
    category: "security",
    user: "all",
    event: "all",
    result: "all",
  });
  const [retentionDays, setRetentionDays] = useState(3);
  const [autoPurge, setAutoPurge] = useState(true);
  const [purging, setPurging] = useState(false);

  const loadAudit = useCallback(async () => {
    setLoading(true);
    try {
      const payload = {
        range: timeRange,
        start_at: timeRange === "custom" && customStart ? new Date(customStart).toISOString() : undefined,
        end_at: timeRange === "custom" && customEnd ? new Date(customEnd).toISOString() : undefined,
      };
      const e = await callApi("security_audit", payload, session);
      setEvents(e.events || []);
      if (e.retention) {
        setRetentionDays(Number(e.retention.retention_days || 3));
        setAutoPurge(e.retention.auto_purge !== false);
      }
    } catch (err) {
      notify(err.message, "error");
    } finally {
      setLoading(false);
    }
  }, [session, notify, timeRange, customStart, customEnd]);

  useEffect(() => {
    if (timeRange !== "custom" || customStart) {
      loadAudit();
    }
  }, [loadAudit, timeRange, customStart, refreshTick]);

  const categories = [...new Set(events.map((x) => x.category).filter(Boolean))];
  const eventTypes = [...new Set(events.map((x) => x.event_type).filter(Boolean))];
  const eventUsers = [...new Set(events.map((x) => x.username).filter(Boolean))];

  const nowMs = Date.now();
  const rangeMsMap = {
    "1h": 3600_000,
    "2h": 2 * 3600_000,
    "12h": 12 * 3600_000,
    "24h": 24 * 3600_000,
    "1d": 24 * 3600_000,
    "2d": 2 * 86400_000,
    "7d": 7 * 86400_000,
    week: 7 * 86400_000,
    month: 30 * 86400_000,
  };

  const visible = events.filter((x) => {
    const ts = new Date(x.created_at).getTime();
    if (Number.isFinite(ts)) {
      if (timeRange === "custom") {
        if (customStart && ts < new Date(customStart).getTime()) return false;
        if (customEnd && ts > new Date(customEnd).getTime()) return false;
      } else if (rangeMsMap[timeRange]) {
        if (ts < nowMs - rangeMsMap[timeRange]) return false;
      }
    }
    return (
      (filters.category === "all" || x.category === filters.category) &&
      (filters.user === "all" || x.username === filters.user) &&
      (filters.event === "all" || x.event_type === filters.event) &&
      (filters.result === "all" || String(x.success) === filters.result) &&
      `${x.category || ""} ${x.username || ""} ${x.event_type || ""} ${x.ip_display || ""} ${x.device_summary || ""} ${x.details || ""}`
        .toLowerCase()
        .includes(search.toLowerCase())
    );
  });

  const catLabel = {
    security: "Auth & Security",
    failover: "AI / Voice Failover",
    studio_job: "Studio Job",
    studio_usage: "AI / API Usage",
    schedule: "Schedule",
  };

  const updateRetention = async (nextDays, nextAuto) => {
    setPurging(true);
    try {
      const res = await callApi(
        "set_audit_retention",
        { retention_days: Number(nextDays), auto_purge: Boolean(nextAuto) },
        session
      );
      setRetentionDays(Number(nextDays));
      setAutoPurge(Boolean(nextAuto));
      notify(res.message || "Audit retention updated.");
      await loadAudit();
    } catch (err) {
      notify(err.message, "error");
    } finally {
      setPurging(false);
    }
  };

  const handlePurgeNow = async (clearAll = false) => {
    const msg = clearAll
      ? "Clear ALL security audit entries right now?"
      : `Delete security audit entries older than ${retentionDays} day(s)?`;
    if (!confirm(msg)) return;
    setPurging(true);
    try {
      const res = await callApi(
        "purge_security_audit",
        { days: Number(retentionDays), clear_all: clearAll },
        session
      );
      notify(res.message || "Audit logs cleaned.");
      await loadAudit();
    } catch (err) {
      notify(err.message, "error");
    } finally {
      setPurging(false);
    }
  };

  const formatStatusLabel = (ev) => {
    if (ev.status_label) return ev.status_label;
    if (ev.category === "studio_usage") return "Logged";
    if (ev.category === "studio_job") return String(ev.event_type || "").replace(/^job_/, "").replaceAll("_", " ");
    return ev.success ? "Active / OK" : "Blocked";
  };

  useEffect(() => {
    onBusyChange?.(Boolean(loading));
    return () => onBusyChange?.(false);
  }, [loading, onBusyChange]);

  const litePillStyle = {
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    padding: "4px 9px",
    borderRadius: "7px",
    border: "1px solid var(--line, #e2e8f0)",
    background: "var(--surface-subtle, #f8fafc)",
    color: "var(--ink, #1e293b)",
    fontSize: "0.79rem",
    height: "32px",
    boxSizing: "border-box",
  };
  const liteSelectStyle = {
    background: "transparent",
    color: "inherit",
    border: "none",
    fontSize: "0.79rem",
    fontWeight: 600,
    padding: "0 2px",
    outline: "none",
    cursor: "pointer",
  };

  if (loading && events.length === 0) {
    return <PageStructureSkeleton page="Security audit" />;
  }

  return (
    <section className="panel lm-users-panel gpt-minimal-panel" style={{ padding: "16px 18px" }}>
      <div className="lm-toolbar" style={{ gap: "8px" }}>
        <div className="lm-filter-group" style={{ gap: "8px" }}>
          <div className="lm-search-box" style={{ height: "32px", padding: "0 10px", borderRadius: "7px", fontSize: "0.8rem" }}>
            <span style={{ opacity: 0.55 }}>⌕</span>
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Quick search log, job, model, user…" style={{ fontSize: "0.8rem" }} />
          </div>

          <div style={litePillStyle}>
            <span className="muted" style={{ fontWeight: 500 }}>Time:</span>
            <select style={liteSelectStyle} value={timeRange} onChange={(e) => setTimeRange(e.target.value)}>
              <option value="1h">1h</option>
              <option value="2h">2h</option>
              <option value="12h">12h</option>
              <option value="24h">24h</option>
              <option value="1d">1d</option>
              <option value="2d">2d</option>
              <option value="7d">7d</option>
              <option value="week">Week</option>
              <option value="month">Month</option>
              <option value="all">All time</option>
              <option value="custom">Custom range</option>
            </select>
          </div>

          {timeRange === "custom" && (
            <>
              <input
                type="datetime-local"
                value={customStart}
                onChange={(e) => setCustomStart(e.target.value)}
                style={{ width: "auto", padding: "6px 10px", fontSize: "0.82rem" }}
              />
              <input
                type="datetime-local"
                value={customEnd}
                onChange={(e) => setCustomEnd(e.target.value)}
                style={{ width: "auto", padding: "6px 10px", fontSize: "0.82rem" }}
              />
            </>
          )}

          <div style={litePillStyle}>
            <span className="muted" style={{ fontWeight: 500 }}>Type:</span>
            <select style={liteSelectStyle} value={filters.category} onChange={(e) => setFilters({ ...filters, category: e.target.value, event: "all" })}>
              <option value="all">All logs</option>
              {categories.map((c) => (
                <option key={c} value={c}>{catLabel[c] || c}</option>
              ))}
            </select>
          </div>

          <div style={litePillStyle}>
            <span className="muted" style={{ fontWeight: 500 }}>Actor:</span>
            <select style={liteSelectStyle} value={filters.user} onChange={(e) => setFilters({ ...filters, user: e.target.value })}>
              <option value="all">All</option>
              {eventUsers.map((x) => (
                <option key={x} value={x}>{x}</option>
              ))}
            </select>
          </div>

          <div style={litePillStyle}>
            <span className="muted" style={{ fontWeight: 500 }}>Event:</span>
            <select style={liteSelectStyle} value={filters.event} onChange={(e) => setFilters({ ...filters, event: e.target.value })}>
              <option value="all">All</option>
              {eventTypes.map((x) => (
                <option key={x} value={x}>{String(x).replaceAll("_", " ")}</option>
              ))}
            </select>
          </div>

          <div style={litePillStyle}>
            <span className="muted" style={{ fontWeight: 500 }}>Status:</span>
            <select style={liteSelectStyle} value={filters.result} onChange={(e) => setFilters({ ...filters, result: e.target.value })}>
              <option value="all">All</option>
              <option value="true">Active / OK</option>
              <option value="false">Failed / Blocked</option>
            </select>
          </div>
        </div>
        <span className="muted">{loading ? "Loading…" : `${visible.length} entries`}</span>
      </div>

      <div
        className="lm-toolbar"
        style={{ marginTop: "8px", paddingTop: "8px", borderTop: "1px solid rgba(148,163,184,0.2)", justifyContent: "space-between", flexWrap: "wrap", gap: "10px" }}
      >
        <div className="lm-filter-group">
          <span className="lm-filter-label">Auto-delete audit logs:</span>
          <select
            value={retentionDays}
            disabled={purging}
            onChange={(e) => updateRetention(Number(e.target.value), autoPurge)}
            style={{ width: "auto", padding: "5px 10px", fontSize: "0.82rem" }}
          >
            <option value={1}>Every 1 day</option>
            <option value={3}>Every 3 days</option>
            <option value={7}>Every 7 days</option>
            <option value={14}>Every 14 days</option>
            <option value={30}>Every 30 days</option>
          </select>
          <label className="check" style={{ margin: 0, fontSize: "0.82rem" }}>
            <input
              type="checkbox"
              checked={autoPurge}
              disabled={purging}
              onChange={(e) => updateRetention(retentionDays, e.target.checked)}
            />
            <span>Auto-purge active</span>
          </label>
        </div>
        <div className="button-row">
          <button type="button" className="secondary compact-btn" disabled={purging} onClick={() => handlePurgeNow(false)}>
            {purging ? "Cleaning…" : `Purge >${retentionDays}d Now`}
          </button>
          <button type="button" className="danger compact-btn" disabled={purging} onClick={() => handlePurgeNow(true)}>
            Clear All Audit Logs
          </button>
        </div>
      </div>

      <div className="table-scroll">
        <table className="lm-table">
          <thead>
            <tr>
              <th>Time</th>
              <th>Type</th>
              <th>Actor</th>
              <th>Event</th>
              <th>Status</th>
              <th>Meta / Metric</th>
              <th>Details</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((event) => {
              const labelText = formatStatusLabel(event);
              const pillStatus = !event.success || /blocked|failed|suspended|deleted/i.test(labelText)
                ? "failed"
                : /logged|superseded|paused|disabled/i.test(labelText)
                ? "suspended"
                : "active";
              return (
                <tr key={event.id}>
                  <td>{formatDate(event.created_at)}</td>
                  <td><span className="chip">{catLabel[event.category] || event.category}</span></td>
                  <td><strong>{event.username || "—"}</strong></td>
                  <td>{String(event.event_type || "").replaceAll("_", " ")}</td>
                  <td><StatusPill status={pillStatus} label={labelText} /></td>
                  <td>
                    {event.ip_display || "—"}
                    {event.device_summary && event.device_summary !== "—" ? (
                      <>
                        <br />
                        <span className="muted">{event.device_summary}</span>
                      </>
                    ) : null}
                  </td>
                  <td className="muted">{event.details || "—"}</td>
                </tr>
              );
            })}
            {!loading && !visible.length && (
              <tr>
                <td colSpan="7" className="empty-state">
                  No matching audit or Studio log entries in this time window.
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
  return (
    <StudioErrorBoundary>
      <StudioAppInner />
    </StudioErrorBoundary>
  );
}

function StudioAppInner() {
  const [session, setSession] = useState(() => localStorage.getItem("admin_session") || "");
  const [prefs, setPrefs] = useState(readPrefs);
  const [page, setPage] = useState(readSavedPage);
  const [historyTabTarget, setHistoryTabTarget] = useState(() => parseRouteFromHash()?.subTab || "");
  const [menu, setMenu] = useState(false);
  const [manualRefreshing, setManualRefreshing] = useState(false);
  const [pageLoading, setPageLoading] = useState(!PREVIEW);
  const [subPageBusy, setSubPageBusy] = useState(false);
  const [switchingSkeleton, setSwitchingSkeleton] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);
  const [ready, setReady] = useState(PREVIEW);
  const [error, setError] = useState("");
  const [toast, setToast] = useState(null);
  const [passwordModal, setPasswordModal] = useState(false);
  const [prefsModal, setPrefsModal] = useState(false);
  const [completedVideoAlert, setCompletedVideoAlert] = useState(null);
  const [approvingAlert, setApprovingAlert] = useState(false);
  const prevOverviewRef = useRef({ status: "", jobId: "" });
  const [theme, setTheme] = useState(() => localStorage.getItem("studio_theme") || "light");
  const cachedTimeoutMins = Math.max(5, Number(localStorage.getItem("admin_timeout_minutes") || 45));
  const [sessionTimeoutMinutes, setSessionTimeoutMinutes] = useState(cachedTimeoutMins);
  const [remainingSec, setRemainingSec] = useState(cachedTimeoutMins * 60);
  const [store, setStore] = useState(() => (PREVIEW ? demo : emptyStore));
  const toastTimer = useRef(null);
  const visitedPagesRef = useRef(new Set(PREVIEW ? Array.from(validPages) : []));
  const deadlineRef = useRef(Date.now() + cachedTimeoutMins * 60 * 1000);

  const navigateTo = useCallback((nextPage, subTab = "") => {
    const currentUser = store.user || readCachedUser();
    const allowedNow = currentUser?.role ? getAllowedPagesForRole(currentUser, store.settings) : Array.from(validPages);
    const targetPage = allowedNow.includes(nextPage) ? nextPage : (allowedNow[0] || "Overview");
    setPage((prev) => {
      if (prev !== targetPage) {
        setSubPageBusy(false);
        if (!visitedPagesRef.current.has(targetPage)) {
          setSwitchingSkeleton(true);
        }
      }
      return targetPage;
    });
    localStorage.setItem("admin_active_page", targetPage);
    if (targetPage === "History" && subTab) {
      setHistoryTabTarget(subTab);
      localStorage.setItem("admin_history_tab", subTab);
    }
    const nextHref = buildPageHref(targetPage, targetPage === "History" ? subTab : "");
    if (window.location.hash !== nextHref) {
      window.history.pushState(null, "", nextHref);
    }
    setMenu(false);
  }, [store.user, store.settings]);

  useEffect(() => {
    // Ensure initial URL always shows the dedicated section hash path and syncs Back/Forward/New Tab
    const cur = parseRouteFromHash();
    if (!cur) {
      window.history.replaceState(null, "", buildPageHref(page));
    }
    const onHashChange = () => {
      const parsed = parseRouteFromHash();
      if (parsed?.page) {
        const cachedU = readCachedUser();
        const allowedForHash = cachedU?.role ? getAllowedPagesForRole(cachedU) : Array.from(validPages);
        if (!allowedForHash.includes(parsed.page)) {
          const safeFallback = allowedForHash[0] || "Overview";
          setPage(safeFallback);
          localStorage.setItem("admin_active_page", safeFallback);
          window.history.replaceState(null, "", buildPageHref(safeFallback));
          return;
        }
        setPage((prev) => {
          if (prev !== parsed.page) {
            setSubPageBusy(false);
            if (!visitedPagesRef.current.has(parsed.page)) {
              setSwitchingSkeleton(true);
            }
          }
          return parsed.page;
        });
        localStorage.setItem("admin_active_page", parsed.page);
        if (parsed.page === "History" && parsed.subTab) {
          setHistoryTabTarget(parsed.subTab);
          localStorage.setItem("admin_history_tab", parsed.subTab);
        }
      }
    };
    window.addEventListener("hashchange", onHashChange);
    window.addEventListener("popstate", onHashChange);
    return () => {
      window.removeEventListener("hashchange", onHashChange);
      window.removeEventListener("popstate", onHashChange);
    };
  }, []);

  const isAnyLoading = Boolean(session && (!ready || pageLoading || manualRefreshing || subPageBusy || switchingSkeleton));

  useEffect(() => {
    const expectedHash = buildPageHref(page);
    if (!window.location.hash || !window.location.hash.startsWith(expectedHash)) {
      window.history.replaceState(null, "", expectedHash);
    }
  }, [page]);

  useEffect(() => {
    if (!session) {
      document.title = "Sign In - Arshad Media Studio";
      return;
    }
    document.title = `${page} - Arshad Media Studio`;
  }, [session, page]);

  // Browser tab favicon stays static (in-app Refresh button + top progress bar handle loading state).



  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem("studio_theme", theme);
  }, [theme]);

  const notify = useCallback((text, type = "success") => {
    clearTimeout(toastTimer.current);
    setToast({ text, type });
    toastTimer.current = setTimeout(() => setToast(null), 5500);
  }, []);

  const savePrefs = (nextPrefs) => {
    const activeUser = store.user || readCachedUser();
    const allowed = getAllowedPagesForRole(activeUser || "viewer", store.settings);
    const safeLanding = allowed.includes(nextPrefs?.landingPage) ? nextPrefs.landingPage : (allowed[0] || "Overview");
    const cleanPrefs = {
      timezone: nextPrefs?.timezone || "Asia/Kolkata",
      landingPage: safeLanding,
    };
    setPrefs(cleanPrefs);
    setPage(cleanPrefs.landingPage);
    const userPrefKey = activeUser?.username ? `studio_prefs_${activeUser.username.toLowerCase()}` : "studio_prefs";
    localStorage.setItem(userPrefKey, JSON.stringify(cleanPrefs));
    localStorage.setItem("studio_prefs", JSON.stringify(cleanPrefs));
    localStorage.setItem("admin_active_page", cleanPrefs.landingPage);
    window.history.replaceState(null, "", buildPageHref(cleanPrefs.landingPage));
    if (session && !PREVIEW) {
      callApi("set_user_timezone", { scope: "self", timezone: cleanPrefs.timezone }, session).catch(() => {});
    }
    notify("Preferences & timezone saved.");
  };

  const login = (token, user, timeoutMins = 15) => {
    localStorage.setItem("admin_session", token);
    if (user) localStorage.setItem("admin_user", JSON.stringify(user));
    const allowedForUser = getAllowedPagesForRole(user || "viewer");
    const latestPrefs = readPrefs(user);
    if (!allowedForUser.includes(latestPrefs.landingPage)) {
      latestPrefs.landingPage = allowedForUser[0] || "Overview";
    }
    if (user?.timezone) {
      latestPrefs.timezone = user.timezone;
    }
    const userPrefKey = user?.username ? `studio_prefs_${user.username.toLowerCase()}` : "studio_prefs";
    localStorage.setItem(userPrefKey, JSON.stringify(latestPrefs));
    localStorage.setItem("studio_prefs", JSON.stringify(latestPrefs));
    const mins = Math.max(5, Number(timeoutMins || 15));
    localStorage.setItem("admin_timeout_minutes", String(mins));
    setSessionTimeoutMinutes(mins);
    deadlineRef.current = Date.now() + mins * 60 * 1000;
    setRemainingSec(mins * 60);
    const rawUrlTarget = parseRouteFromHash()?.page;
    const urlTarget = rawUrlTarget && allowedForUser.includes(rawUrlTarget) ? rawUrlTarget : "";
    const landing = urlTarget || latestPrefs.landingPage || "Overview";
    setPrefs(latestPrefs);
    setPage(landing);
    localStorage.setItem("admin_active_page", landing);
    window.history.replaceState(null, "", buildPageHref(landing));
    setReady(false);
    setSession(token);
    setStore((x) => ({ ...x, user }));
  };

  const logout = useCallback(async () => {
    try {
      if (session && !PREVIEW) await callApi("logout", {}, session);
    } catch {}
    const savedPrefs = readPrefs();
    clearTrackedRuns();
    localStorage.removeItem("admin_session");
    localStorage.removeItem("admin_user");
    localStorage.removeItem("admin_active_page");
    setSession("");
    setReady(false);
    setPage(savedPrefs.landingPage);
    setStore(PREVIEW ? demo : { ...emptyStore, user: null });
  }, [session]);

  const loadSecretsLive = useCallback(async (scope = "all") => {
    if (!session) return null;
    const res = await callApi("secrets_status", { scope }, session);
    setStore((x) => ({
      ...x,
      secrets: res.secrets ? res.secrets : x.secrets,
      secretLocations: res.locations ? res.locations : x.secretLocations,
      secretDetails: { ...(x.secretDetails || {}), ...(res.details || {}) },
      workflowCron: res.workflow_cron || x.workflowCron,
      secretsCheckedAt: res.checked_at || new Date().toISOString(),
    }));
    return res;
  }, [session]);

  const load = useCallback(
    async (params = {}, isManual = false, isSilentBg = false) => {
      if (!session) return;
      let uiResetTimer;
      const startedAt = Date.now();
      if (!isSilentBg && !isManual) {
        setPageLoading(true);
      }
      if (isManual) {
        setManualRefreshing(true);
        setRefreshTick((t) => t + 1);
        uiResetTimer = setTimeout(() => setManualRefreshing(false), 3000);
      }
      setError("");
      try {
        const fastActions = ["overview", "history", "voices", "settings", "me"];
        const actions = page === "Analytics" || Object.keys(params || {}).length > 0
          ? [...fastActions, "analytics"]
          : fastActions;

        const results = await Promise.allSettled(
          actions.map((action) => callApi(action, action === "analytics" ? params : {}, session))
        );

        const authErr = results.find(
          (r) => r.status === "rejected" && /session|unauthorized|expired|elsewhere|suspended|disabled/i.test(r.reason?.message || "")
        );
        if (authErr) {
          logout();
          return;
        }

        const byAction = Object.fromEntries(
          actions.map((actName, idx) => [actName, results[idx]?.status === "fulfilled" ? results[idx].value : null])
        );

        if (byAction.me?.role_permissions) {
          localStorage.setItem("studio_role_permissions", JSON.stringify(byAction.me.role_permissions));
        }
        if (byAction.me?.user) {
          const freshUser = byAction.me.user;
          localStorage.setItem("admin_user", JSON.stringify(freshUser));
          const allowedForMe = getAllowedPagesForRole(freshUser, byAction.settings?.settings || byAction.settings);
          const mePrefs = readPrefs(freshUser);
          if (!allowedForMe.includes(mePrefs.landingPage)) {
            const fixedP = { ...mePrefs, landingPage: allowedForMe[0] || "Overview" };
            const uKey = freshUser.username ? `studio_prefs_${freshUser.username.toLowerCase()}` : "studio_prefs";
            localStorage.setItem(uKey, JSON.stringify(fixedP));
            localStorage.setItem("studio_prefs", JSON.stringify(fixedP));
            setPrefs(fixedP);
          } else {
            setPrefs(mePrefs);
          }
        }
        const serverTz = byAction.me?.timezone || byAction.me?.user?.timezone;
        if (serverTz) {
          const curP = readPrefs();
          if (curP.timezone !== serverTz) {
            const updatedP = { ...curP, timezone: serverTz };
            localStorage.setItem("studio_prefs", JSON.stringify(updatedP));
            setPrefs(updatedP);
          }
        }
        if (byAction.me?.session_timeout_minutes) {
         const mins = Math.max(5, Number(byAction.me.session_timeout_minutes));
          localStorage.setItem("admin_timeout_minutes", String(mins));
            setSessionTimeoutMinutes(mins);
                      }


        setStore((x) => ({
          ...x,
          overview: byAction.overview || x.overview,
          jobs: byAction.history ? byAction.history.jobs || byAction.history : x.jobs,
          scheduleHistory: byAction.history?.schedule_history || x.scheduleHistory,
          analytics: byAction.analytics || x.analytics,
          voices: byAction.voices ? byAction.voices.voices || byAction.voices : x.voices,
          settings: byAction.settings ? { ...emptyStore.settings, ...(byAction.settings.settings || byAction.settings) } : x.settings,
          user: byAction.me?.user || x.user,
        }));
        setReady(true);
      } catch (e) {
        setError(e.message);
        setReady(true);
      } finally {
        visitedPagesRef.current.add(page);
        setPageLoading(false);
        setSwitchingSkeleton(false);
        clearTimeout(uiResetTimer);
        if (isManual) {
          const elapsed = Date.now() - startedAt;
          setTimeout(() => setManualRefreshing(false), Math.max(0, 350 - elapsed));
        } else {
          setManualRefreshing(false);
        }
      }
    },
    [session, logout, page]
  );

  const loadOverview = useCallback(async () => {
    if (!session) return;
    try {
      const value = await callApi("overview", {}, session);
      setStore((x) => ({ ...x, overview: value }));
    } catch (e) {
      if (/session|unauthorized|expired|elsewhere/i.test(e.message)) logout();
    }
  }, [session, logout]);

  const playCompletionChime = useCallback(() => {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      if (ctx.state === "suspended") ctx.resume().catch(() => {});
      const now = ctx.currentTime;
      [523.25, 659.25, 783.99].forEach((freq, idx) => {
        const t0 = now + idx * 0.11;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "triangle";
        osc.frequency.setValueAtTime(freq, t0);
        gain.gain.setValueAtTime(0.001, t0);
        gain.gain.exponentialRampToValueAtTime(0.32, t0 + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.36);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(t0);
        osc.stop(t0 + 0.38);
      });
    } catch {}
  }, []);

  const approveFromPopup = async () => {
    if (!completedVideoAlert?.id) return;
    setApprovingAlert(true);
    try {
      const res = await callApi("approve_and_upload", { job_id: completedVideoAlert.id }, session);
      notify(res.message || "Approved! Publishing started.");
      setCompletedVideoAlert(null);
      await load({}, false, true);
    } catch (e) {
      notify(e.message, "error");
    } finally {
      setApprovingAlert(false);
    }
  };

  useEffect(() => {
    if (!session || !ready) return;
    const curStatus = String(store.overview?.status || "").toLowerCase();
    const curJob = store.overview?.current_job || store.overview?.latest_job || null;
    const curJobId = String(curJob?.id || "");
    const prev = prevOverviewRef.current;

    const wasGenerating = ["queued", "running"].includes(prev.status);
    const isNowReady =
      ["awaiting_approval", "uploaded", "idle"].includes(curStatus) &&
      curJobId &&
      (curJob?.status === "awaiting_approval" || curJob?.status === "uploaded");

    if (wasGenerating && isNowReady && curJobId !== prev.jobId) {
      playCompletionChime();
      setCompletedVideoAlert({
        id: curJobId,
        title: curJob.title || "Your new video is ready",
        status: curJob.status || curStatus,
      });
    }
    prevOverviewRef.current = { status: curStatus, jobId: curJobId || prev.jobId };
  }, [session, ready, store.overview?.status, store.overview?.current_job, store.overview?.latest_job, playCompletionChime]);

  useEffect(() => {
    const onForceLogout = (ev) => {
      logout();
      if (ev?.detail) notify(String(ev.detail), "error");
    };
    window.addEventListener("studio:force-logout", onForceLogout);
    return () => window.removeEventListener("studio:force-logout", onForceLogout);
  }, [logout, notify]);

  useEffect(() => {
    if (!session || PREVIEW) return;
    const hb = setInterval(() => {
      callApi("me", {}, session).catch(() => {});
    }, 45_000);
    return () => clearInterval(hb);
  }, [session]);

  useEffect(() => {
    if (!session) return;
    load({}, false);
  }, [session, page, load]);

  useEffect(() => {
    if (!session) return;
    const isBusy =
      ["queued", "running", "approved", "uploading"].includes(store.overview?.status) ||
      (Array.isArray(store.overview?.active_runs) &&
        store.overview.active_runs.some((r) => ["queued", "running", "approved", "uploading"].includes(r?.status)));
    if (!isBusy && !["Overview", "History"].includes(page)) return;
    const intervalMs = isBusy ? 5000 : 18000;
    const timer = setInterval(() => {
      if (page === "History") {
        loadOverview();
        callApi("history", {}, session)
          .then((hRes) => {
            if (hRes?.jobs) {
              setStore((x) => ({
                ...x,
                jobs: hRes.jobs,
                scheduleHistory: hRes.schedule_history || x.scheduleHistory,
              }));
            }
          })
          .catch(() => {});
      } else {
        loadOverview();
      }
    }, intervalMs);
    return () => clearInterval(timer);
  }, [session, page, store.overview?.status, loadOverview, load]);

  useEffect(() => {
    if (!session) return;
    const timeoutMs = Math.max(5, sessionTimeoutMinutes) * 60 * 1000;
    deadlineRef.current = Date.now() + timeoutMs;
    setRemainingSec(Math.ceil(timeoutMs / 1000));
    const touch = () => {
      deadlineRef.current = Date.now() + timeoutMs;
    };
    ["mousemove", "keydown", "pointerdown", "scroll"].forEach((x) => addEventListener(x, touch, { passive: true, capture: true }));
    const tick = setInterval(() => {
      const left = Math.max(0, Math.ceil((deadlineRef.current - Date.now()) / 1000));
      setRemainingSec(left);
      if (left <= 0) {
        clearInterval(tick);
        logout();
      }
    }, 1000);
    const onVis = () => {
      if (document.visibilityState === "visible") {
        const leftNow = Math.max(0, Math.ceil((deadlineRef.current - Date.now()) / 1000));
        setRemainingSec(leftNow);
        if (leftNow <= 0) logout();
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      clearInterval(tick);
      document.removeEventListener("visibilitychange", onVis);
      ["mousemove", "keydown", "pointerdown", "scroll"].forEach((x) => removeEventListener(x, touch, true));
    };
  }, [session, sessionTimeoutMinutes, logout]);

  const activeUserObj = store.user || readCachedUser();
  const effectiveRole = activeUserObj?.role || "viewer";
  const navItems = getAllowedPagesForRole(activeUserObj || effectiveRole, store.settings);
  const safeActivePage = navItems.includes(page) ? page : (navItems[0] || "Overview");

  // CRITICAL: Keep ALL React hooks ABOVE `if (!session) return <Login ... />` so signing in (session "" -> token)
  // or auto-logging out on timeout (session token -> "") NEVER changes the hook count and NEVER blanks the screen!
  useEffect(() => {
    if (!session) return;
    const allowedNow = getAllowedPagesForRole(activeUserObj || effectiveRole, store.settings);
    if (!allowedNow.includes(page)) {
      const fallbackPage = allowedNow.includes(prefs?.landingPage) ? prefs.landingPage : (allowedNow[0] || "Overview");
      setPage(fallbackPage);
      localStorage.setItem("admin_active_page", fallbackPage);
      window.history.replaceState(null, "", buildPageHref(fallbackPage));
    }
    if (prefs?.landingPage && !allowedNow.includes(prefs.landingPage)) {
      const fixedPrefs = { ...prefs, landingPage: allowedNow[0] || "Overview" };
      setPrefs(fixedPrefs);
      const uKey = activeUserObj?.username ? `studio_prefs_${activeUserObj.username.toLowerCase()}` : "studio_prefs";
      localStorage.setItem(uKey, JSON.stringify(fixedPrefs));
      localStorage.setItem("studio_prefs", JSON.stringify(fixedPrefs));
    }
  }, [session, effectiveRole, activeUserObj, store.settings, page, prefs?.landingPage]);

  const [isMobile, setIsMobile] = useState(() => (typeof window !== "undefined" ? window.innerWidth <= 640 : false));

  useEffect(() => {
    const onResize = () => setIsMobile(window.innerWidth <= 640);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    if (!session) {
      document.documentElement.style.overflow = "";
      document.documentElement.style.height = "";
      document.body.style.overflow = "";
      document.body.style.height = "";
      return;
    }
    document.documentElement.style.height = "100dvh";
    document.documentElement.style.overflow = "hidden";
    document.body.style.height = "100dvh";
    document.body.style.overflow = "hidden";
    return () => {
      document.documentElement.style.overflow = "";
      document.documentElement.style.height = "";
      document.body.style.overflow = "";
      document.body.style.height = "";
    };
  }, [session]);

  useEffect(() => {
    const el = document.getElementById("studio-page-scroll");
    if (el) el.scrollTop = 0;
  }, [safeActivePage]);

  if (!session) {
    return (
      <>
        <ToastBanner toast={toast} onClose={() => setToast(null)} />
        <Login onLogin={login} />
      </>
    );
  }

  const descriptions = {
    Overview: "Automation, upcoming scheduled runs and publishing status.",
    Generate: "Build one complete, source-backed video with optional AI idea generation.",
    Schedule: "Configure automatic daily IST creation, AI model, topic mode and test scheduled runs.",
    "Manual upload": "Send an existing MP4 through Telegram approval.",
    History: "Synced YouTube & generated videos, separate failed jobs and schedule logs.",
    Analytics: "Understand usage, tokens and failures.",
    "Voice profiles": "Free Linux voices and saved premium profiles.",
    Customization: "Defaults for duration, multi-city coverage, AI providers and output.",
    Secrets: "Click any card to add/replace secrets or add a new API.",
    "Traces & APM": "Configure OpenTelemetry & LogicMonitor endpoints, span capture toggles, noise filters and live export logs.",
    "Users & roles": "Manage operator and viewer accounts, roles, session timeouts and OTP routing.",
    "Security audit": "Dedicated access log of logins, session takeovers and role updates.",
  };

  const content = {
    Overview: (
      <Overview
        data={store.overview}
        jobs={store.jobs}
        settings={store.settings}
        navigate={navigateTo}
        user={activeUserObj}
        session={session}
        notify={notify}
        reload={() => load({}, false)}
      />
    ),
    Analytics: <Analytics data={store.analytics} reload={(p) => load(p, false)} session={session} notify={notify} refreshing={pageLoading || manualRefreshing} onBusyChange={setSubPageBusy} />,
    Generate: (
      <Generate
        data={store.settings}
        voices={store.voices}
        session={session}
        onDone={() => {
          load({}, false);
          navigateTo("Overview");
        }}
        notify={notify}
        navigate={navigateTo}
      />
    ),
    Schedule: (
      <Schedule
        settings={store.settings}
        voices={store.voices}
        session={session}
        reload={() => load({}, false)}
        notify={notify}
        navigate={navigateTo}
      />
    ),
    "Manual upload": <ManualUpload session={session} onDone={() => load({}, false)} notify={notify} />,
    History: (
      <History
        jobs={store.jobs}
        scheduleHistory={store.scheduleHistory}
        settings={store.settings}
        user={activeUserObj}
        session={session}
        reload={() => load({}, false)}
        notify={notify}
        initialTab={historyTabTarget}
        onConsumeTab={() => setHistoryTabTarget("")}
      />
    ),
    "Voice profiles": <Voices voices={store.voices} session={session} reload={() => load({}, false)} notify={notify} />,
    Customization: (
      <Customization
        settings={store.settings}
        session={session}
        reload={() => load({}, false)}
        notify={notify}
        navigate={navigateTo}
      />
    ),
    Secrets: (
      <Secrets
        status={store.secrets}
        locations={store.secretLocations}
        details={store.secretDetails}
        checkedAt={store.secretsCheckedAt}
        session={session}
        onCheckLive={loadSecretsLive}
        notify={notify}
        user={activeUserObj}
        settings={store.settings}
        onSettingsUpdated={() => { setPrefs(readPrefs()); load({}, false); }}
        refreshTick={refreshTick}
        onBusyChange={setSubPageBusy}
      />
    ),
    "Users & roles": (
      <UsersRolesPage
        session={session}
        notify={notify}
        onTimeoutUpdated={() => { setPrefs(readPrefs()); load({}, false); }}
        refreshTick={refreshTick}
        onBusyChange={setSubPageBusy}
      />
    ),
    "Traces & APM": (
      <TracesConfigPage
        session={session}
        callApi={callApi}
        notify={notify}
        formatDate={formatDate}
        user={activeUserObj}
        settings={store.settings}
        secretDetails={store.secretDetails}
        refreshTick={refreshTick}
        onBusyChange={setSubPageBusy}
      />
    ),
    "Security audit": <SecurityAuditPage session={session} notify={notify} refreshTick={refreshTick} onBusyChange={setSubPageBusy} />,
  }[safeActivePage];

  const showMasterSkeleton = !ready || switchingSkeleton;

  return (
    <>
      {isAnyLoading && (
        <div
          className="yt-top-progress-track"
          role="progressbar"
          aria-label={`Loading ${page}`}
          style={{
            position: "fixed",
            top: 0,
            left: 0,
            right: 0,
            height: "3px",
            zIndex: 9999,
            background: "rgba(37, 99, 235, 0.16)",
            pointerEvents: "none",
            overflow: "hidden",
          }}
        >
          <div
            className="yt-top-progress-bar"
            style={{
              width: "100%",
              height: "100%",
              background: "linear-gradient(90deg, #2563eb, #38bdf8, #2563eb)",
            }}
          />
        </div>
      )}
      <ToastBanner toast={toast} onClose={() => setToast(null)} />
      <PasswordModal open={passwordModal} onClose={() => setPasswordModal(false)} session={session} notify={notify} />
      <PreferencesModal open={prefsModal} onClose={() => setPrefsModal(false)} prefs={prefs} onSave={savePrefs} allowedPages={navItems} />
      {completedVideoAlert && (
        <div
          className="modal-backdrop"
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 9500,
            background: "rgba(15, 23, 42, 0.48)",
            backdropFilter: "blur(6px)",
            WebkitBackdropFilter: "blur(6px)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: "20px",
          }}
          onClick={() => setCompletedVideoAlert(null)}
        >
          <div
            className="modal-card"
            style={{
              maxWidth: "480px",
              width: "100%",
              padding: "24px",
              borderRadius: "16px",
              boxShadow: "0 24px 60px rgba(15, 23, 42, 0.32)",
              border: "1px solid var(--line, #e2e8f0)",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-head" style={{ marginBottom: "10px" }}>
              <div>
                <span className="section-label" style={{ display: "block", marginBottom: "4px" }}>READY FOR REVIEW</span>
                <h3 style={{ margin: 0 }}>🎬 Video Generation Complete</h3>
              </div>
              <button
                type="button"
                className="toast-close"
                aria-label="Close announcement"
                onClick={() => setCompletedVideoAlert(null)}
                style={{ fontSize: "1.35rem", lineHeight: 1 }}
              >
                ×
              </button>
            </div>
            <p style={{ fontWeight: 600, fontSize: "1rem", margin: "8px 0 6px" }}>{completedVideoAlert.title}</p>
            <p className="muted" style={{ fontSize: "0.86rem", margin: "0 0 18px", lineHeight: 1.5 }}>
              Your video finished rendering. Approve and publish right here, or open History to preview it first.
            </p>
            <div className="button-row form-actions-row" style={{ flexWrap: "wrap", gap: "8px" }}>
              {completedVideoAlert.status === "awaiting_approval" && store.user?.role !== "viewer" && (
                <>
                  <button
                    type="button"
                    className="primary"
                    disabled={approvingAlert}
                    onClick={approveFromPopup}
                  >
                    {approvingAlert ? "Approving…" : "✓ Approve & Upload"}
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    disabled={approvingAlert}
                    onClick={() => {
                      const fullJob =
                        store.overview?.current_job?.id === completedVideoAlert.id
                          ? store.overview.current_job
                          : completedVideoAlert;
                      setCompletedVideoAlert(null);
                      openRegenerateModal(fullJob);
                    }}
                  >
                    🔄 Regenerate
                  </button>
                </>
              )}
              <button
                type="button"
                className={completedVideoAlert.status === "awaiting_approval" ? "secondary" : "primary"}
                onClick={() => {
                  setCompletedVideoAlert(null);
                  navigateTo("History", "adhoc");
                }}
              >
                View in History →
              </button>
              <button type="button" className="secondary" onClick={() => setCompletedVideoAlert(null)}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      <RegenerateJobModal session={session} settings={store.settings} jobs={store.jobs} notify={notify} onDone={() => load({}, false, true)} />

      <div
        className="app-shell"
        style={
          isMobile
            ? {
                display: "block",
                height: "100dvh",
                maxHeight: "100dvh",
                width: "100%",
                maxWidth: "none",
                margin: 0,
                overflow: "hidden",
              }
            : {
                display: "grid",
                gridTemplateColumns: "96px minmax(0, 1fr)",
                height: "100dvh",
                maxHeight: "100dvh",
                width: "100%",
                maxWidth: "none",
                margin: 0,
                overflow: "hidden",
              }
        }
      >
        <LogicMonitorSidebar
          menu={menu}
          isMobile={isMobile}
          page={safeActivePage}
          navItems={navItems}
          prefs={prefs}
          onNavigate={navigateTo}
        />

        <main
          className="workspace"
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "stretch",
            height: "100dvh",
            maxHeight: "100dvh",
            minHeight: 0,
            minWidth: 0,
            width: "100%",
            maxWidth: "none",
            overflow: "hidden",
            padding: 0,
            margin: 0,
            boxSizing: "border-box",
          }}
        >
          <Header
            title={safeActivePage}
            subtitle={descriptions[safeActivePage]}
            user={activeUserObj}
            theme={theme}
            prefs={prefs}
            remainingSec={remainingSec}
            isMobile={isMobile}
            onToggleTheme={setTheme}
            onRefresh={() => load({}, true)}
            onLogout={logout}
            manualRefreshing={isAnyLoading}
            onMenu={() => setMenu(!menu)}
            onOpenPasswordModal={() => setPasswordModal(true)}
            onOpenPreferencesModal={() => setPrefsModal(true)}
            onNavigate={navigateTo}
          />
          {error && (
            <p className="notice error global-error" style={{ flex: "0 0 auto", margin: isMobile ? "10px 14px 0" : "10px 28px 0" }}>
              {error}
            </p>
          )}
          <div
            id="studio-page-scroll"
            style={{
              flex: "1 1 0%",
              width: "100%",
              maxWidth: "none",
              margin: 0,
              minHeight: 0,
              minWidth: 0,
              overflowY: "auto",
              overflowX: "hidden",
              padding: isMobile ? "14px" : "20px 28px 28px",
              boxSizing: "border-box",
              overscrollBehavior: "contain",
            }}
          >
            <div
              className="page-content"
              style={{
                width: "100%",
                maxWidth: "none",
                margin: 0,
                boxSizing: "border-box",
              }}
            >
              {showMasterSkeleton ? <PageStructureSkeleton page={safeActivePage} /> : content}
            </div>
            <footer
              style={{
                marginTop: "28px",
                padding: "14px 4px 4px",
                borderTop: "1px solid var(--line, #e2e8f0)",
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                flexWrap: "wrap",
                gap: "10px",
                fontSize: "0.8rem",
                color: "var(--muted, #64748b)",
              }}
            >
              <span>© {new Date().getFullYear()} Arshad Media Studio · <strong>@arshadMediaStudio</strong></span>
              <span>YouTube Shorts &amp; Instagram Reels Automation · {safeActivePage}</span>
            </footer>
          </div>
        </main>
        {menu && <button className="scrim" aria-label="Close menu" onClick={() => setMenu(false)} />}
      </div>
    </>
  );
}
