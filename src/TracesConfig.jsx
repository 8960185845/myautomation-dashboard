import { useCallback, useEffect, useState } from "react";

const DEFAULT_CFG = {
  enabled: true,
  edge_enabled: true,
  worker_enabled: true,
  account: "lmarshadkamal",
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

export default function TracesConfigPage({
  session,
  callApi,
  notify,
  formatDate,
  settings = {},
  secretDetails = {},
  refreshTick,
  onBusyChange,
}) {
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState("");
  const [edgeModularReady, setEdgeModularReady] = useState(true);
  const [cfg, setCfg] = useState(() => ({
    ...DEFAULT_CFG,
    ...(settings?.lm_tracing_config || {}),
  }));
  const [resolved, setResolved] = useState({});
  const [lastWorker, setLastWorker] = useState(null);
  const [exportLog, setExportLog] = useState([]);
  const [syncSecrets, setSyncSecrets] = useState(true);
  const [showSecrets, setShowSecrets] = useState(false);
  const [creds, setCreds] = useState({
    bearer_token: "",
    access_id: "",
    access_key: "",
  });
  const [statusBanner, setStatusBanner] = useState(null);

  // Derive fallback status from `secretDetails.__catalog` if Edge hasn't been redeployed with `otel_lm.ts` yet
  const buildFallbackResolved = useCallback((catalogList = [], currentAcc = "") => {
    const findKey = (names) =>
      (Array.isArray(catalogList) ? catalogList : []).find((x) => names.includes(x.keyName) && x.ok);
    const bearerEntry = findKey(["LOGICMONITOR_BEARER_TOKEN", "LM_BEARER_TOKEN", "BEARER"]);
    const lmv1Entry = findKey(["LOGICMONITOR_ACCESS_KEY", "LM_ACCESS_KEY"]);
    const accEntry = findKey(["LOGICMONITOR_ACCOUNT", "LM_ACCOUNT", "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT"]);
    const accClean = String(currentAcc || "lmarshadkamal")
      .trim()
      .replace(/^https?:\/\//i, "")
      .replace(/\.logicmonitor\.com.*$/i, "")
      .trim();
    return {
      account: accClean,
      endpoint: accClean ? `https://${accClean}.logicmonitor.com/rest/api/v1/traces` : "",
      portal_url: accClean ? `https://${accClean}.logicmonitor.com/santaba/uiv4/traces` : "",
      has_bearer: Boolean(bearerEntry),
      bearer_hint: bearerEntry ? (bearerEntry.locationLabel || "Saved") : "",
      has_lmv1: Boolean(lmv1Entry),
      in_vault: Boolean(bearerEntry?.inStudio && bearerEntry?.inGithub),
      in_edge_env: Boolean(bearerEntry?.inSupabaseEnv || accEntry?.inSupabaseEnv),
    };
  }, []);

  const loadConfig = useCallback(
    async (showToast = false) => {
      if (!session || !callApi) return;
      setLoading(true);
      onBusyChange?.(true);
      try {
        const res = await callApi("get_tracing_config", {}, session);
        setEdgeModularReady(true);
        if (res?.config) {
          setCfg((prev) => ({
            ...DEFAULT_CFG,
            ...prev,
            ...res.config,
            account: res.config.account || res?.resolved?.account || prev.account || "lmarshadkamal",
          }));
        }
        setResolved(res?.resolved || {});
        setLastWorker(res?.last_worker_export || null);
        setExportLog(Array.isArray(res?.export_log) ? res.export_log : []);
        if (showToast) notify?.("Refreshed Traces & APM status.");
      } catch (err) {
        const msg = String(err?.message || "");
        if (/unknown action/i.test(msg)) {
          // Graceful backward-compatible fallback when Edge Function hasn't been redeployed with `otel_lm.ts` yet!
          setEdgeModularReady(false);
          try {
            const [secRes, setRes] = await Promise.allSettled([
              callApi("secrets_status", { scope: "all" }, session),
              callApi("settings", {}, session),
            ]);
            const savedUi =
              setRes.status === "fulfilled" && setRes.value?.settings?.lm_tracing_config
                ? setRes.value.settings.lm_tracing_config
                : settings?.lm_tracing_config || {};
            const mergedCfg = { ...DEFAULT_CFG, ...savedUi };
            setCfg(mergedCfg);
            const cat =
              secRes.status === "fulfilled"
                ? secRes.value?.details?.__catalog
                : secretDetails?.__catalog;
            setResolved(buildFallbackResolved(cat, mergedCfg.account));
            if (showToast) notify?.("Refreshed Traces & APM status.");
          } catch {}
        } else {
          notify?.(msg || "Failed to load Traces & APM settings.", "error");
        }
      } finally {
        setLoading(false);
        onBusyChange?.(false);
      }
    },
    [session, callApi, notify, onBusyChange, settings, secretDetails, buildFallbackResolved]
  );

  useEffect(() => {
    loadConfig(false);
  }, [loadConfig, refreshTick]);

  const setField = (key, val) => setCfg((prev) => ({ ...prev, [key]: val }));

  const cleanAccount = String(cfg.account || resolved.account || "")
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\.logicmonitor\.com.*$/i, "")
    .trim();

  const computedEndpoint = String(cfg.custom_endpoint || "").trim()
    ? String(cfg.custom_endpoint).trim()
    : cleanAccount
    ? `https://${cleanAccount}.logicmonitor.com/rest/api/v1/traces`
    : resolved.endpoint || "";

  const handleSave = async (e) => {
    e?.preventDefault?.();
    setBusyAction("save");
    setStatusBanner(null);
    try {
      if (edgeModularReady) {
        const res = await callApi(
          "save_tracing_config",
          {
            config: { ...cfg, account: cleanAccount },
            bearer_token: creds.bearer_token.trim(),
            access_id: creds.access_id.trim(),
            access_key: creds.access_key.trim(),
            sync_secrets: syncSecrets,
          },
          session
        );
        setCreds({ bearer_token: "", access_id: "", access_key: "" });
        setStatusBanner({ ok: true, text: res?.message || "Saved Traces & APM configuration!" });
        notify?.(res?.message || "Saved Traces & APM configuration!");
        await loadConfig(false);
      } else {
        // Fallback save via existing `save_settings` + `save_provider_keys` so it NEVER fails with Unknown action!
        await callApi(
          "save_settings",
          { settings: { ...settings, lm_tracing_config: { ...cfg, account: cleanAccount } } },
          session
        );
        const cleanNs = String(cfg.service_namespace || "arshad-media-studio").trim();
        const cleanEdgeSvc = String(cfg.edge_service_name || "arshad-studio-edge-api").trim();
        const cleanWorkerSvc = String(cfg.worker_service_name || "arshad-studio-worker").trim();
        const cleanEnv = String(cfg.environment || "production").trim();
        const keysToSave = {
          OTEL_SERVICE_NAMESPACE: cleanNs,
          OTEL_SERVICE_NAME: cleanEdgeSvc,
          OTEL_WORKER_SERVICE_NAME: cleanWorkerSvc,
          DEPLOYMENT_ENVIRONMENT: cleanEnv,
        };
        if (cleanAccount) keysToSave.LOGICMONITOR_ACCOUNT = cleanAccount;
        if (computedEndpoint) keysToSave.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT = computedEndpoint;
        if (creds.bearer_token.trim()) keysToSave.LOGICMONITOR_BEARER_TOKEN = creds.bearer_token.trim();
        if (creds.access_id.trim()) keysToSave.LOGICMONITOR_ACCESS_ID = creds.access_id.trim();
        if (creds.access_key.trim()) keysToSave.LOGICMONITOR_ACCESS_KEY = creds.access_key.trim();
        if (Object.keys(keysToSave).length > 0) {
          await callApi(
            "save_provider_keys",
            {
              keys: keysToSave,
              sync_github_secrets: syncSecrets,
              update_github_secrets: syncSecrets,
            },
            session
          );
        }
        setCreds({ bearer_token: "", access_id: "", access_key: "" });
        const okText = "Saved LogicMonitor configuration & synced secrets!";
        setStatusBanner({ ok: true, text: okText });
        notify?.(okText);
        await loadConfig(false);
      }
    } catch (err) {
      setStatusBanner({ ok: false, text: err.message });
      notify?.(err.message, "error");
    } finally {
      setBusyAction("");
    }
  };

  const handleTestTraces = async () => {
    setBusyAction("test");
    setStatusBanner(null);
    try {
      const res = await callApi("test_logicmonitor_traces", { scope: "both" }, session);
      const msg = res?.message || "Test trace accepted by LogicMonitor (HTTP 200)!";
      setStatusBanner({ ok: true, text: msg });
      notify?.(msg);
      if (edgeModularReady) await loadConfig(false);
    } catch (err) {
      setStatusBanner({ ok: false, text: err.message });
      notify?.(err.message, "error");
    } finally {
      setBusyAction("");
    }
  };

  const handleSyncSecretsNow = async () => {
    setBusyAction("sync");
    setStatusBanner(null);
    try {
      const actionName = edgeModularReady ? "sync_lm_secrets_now" : "sync_all_secrets";
      const res = await callApi(actionName, {}, session);
      const msg = res?.message || "Synced LogicMonitor secrets to Vault & GitHub!";
      setStatusBanner({ ok: true, text: msg });
      notify?.(msg);
      await loadConfig(false);
    } catch (err) {
      setStatusBanner({ ok: false, text: err.message });
      notify?.(err.message, "error");
    } finally {
      setBusyAction("");
    }
  };

  const handleClearLog = async () => {
    if (!edgeModularReady) return;
    setBusyAction("clear_log");
    try {
      await callApi("clear_trace_export_log", {}, session);
      setExportLog([]);
      setLastWorker(null);
      notify?.("Cleared trace export log.");
    } catch (err) {
      notify?.(err.message, "error");
    } finally {
      setBusyAction("");
    }
  };

  // Exact CSP-safe styles matching `Secrets -> WhatsApp & Telegram` (zero `<label>` or `<code>` global CSS collisions!)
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
    padding: "14px",
    borderRadius: "12px",
    border: "1px solid rgba(37, 99, 235, 0.2)",
    background: "rgba(37, 99, 235, 0.035)",
    display: "flex",
    flexDirection: "column",
    gap: "10px",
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
  const twoColGrid = {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 210px), 1fr))",
    gap: "12px",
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
  const switchRowStyle = (active) => ({
    display: "flex",
    alignItems: "flex-start",
    gap: "10px",
    padding: "11px 13px",
    borderRadius: "11px",
    border: active ? "1.5px solid rgba(37, 99, 235, 0.42)" : "1px solid var(--line, #dbe3f0)",
    background: active ? "rgba(37, 99, 235, 0.045)" : "var(--surface-subtle, #f8fafc)",
    cursor: "pointer",
  });

  const credsReady = Boolean(computedEndpoint && (resolved.has_bearer || resolved.has_lmv1 || creds.bearer_token.trim()));
  const portalUrl = cleanAccount ? `https://${cleanAccount}.logicmonitor.com/santaba/uiv4/traces` : resolved.portal_url || "";

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "16px", width: "100%", minWidth: 0 }}>
      {/* TOP STATUS & ACTION BAR */}
      <section style={cardBoxStyle}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap", gap: "12px" }}>
          <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
            <div>
              <span className="section-label">OPENTELEMETRY · LOGICMONITOR APM</span>
              <h2 style={{ margin: "2px 0 0", fontSize: "1.18rem" }}>Distributed Traces &amp; Worker Pipeline</h2>
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", alignItems: "center" }}>
              <span style={badgePill(!cfg.enabled ? "err" : credsReady ? "ok" : "warn")}>
                {!cfg.enabled
                  ? "⏸ Tracing Paused"
                  : credsReady
                  ? `✓ Connected (${cleanAccount || "LogicMonitor"})`
                  : "Paste Bearer Token Below"}
              </span>
              <span style={badgePill(cfg.enabled && cfg.edge_enabled ? "ok" : "neutral")}>
                Edge API: {cfg.edge_enabled ? "ON" : "OFF"}
              </span>
              <span style={badgePill(cfg.enabled && cfg.worker_enabled ? "ok" : "neutral")}>
                Python Worker: {cfg.worker_enabled ? "ON" : "OFF"}
              </span>
              <span style={badgePill(resolved.in_vault ? "ok" : "warn")}>
                {resolved.in_vault ? "✓ Synced to GitHub Worker" : "Click Sync LM Keys to GitHub"}
              </span>
            </div>
          </div>

          <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "center" }}>
            <button
              type="button"
              className="primary compact-btn"
              disabled={Boolean(busyAction)}
              onClick={handleTestTraces}
            >
              {busyAction === "test" ? "Sending…" : "📡 Test Edge + Worker Traces"}
            </button>
            <button
              type="button"
              className="secondary compact-btn"
              disabled={Boolean(busyAction)}
              onClick={handleSyncSecretsNow}
            >
              {busyAction === "sync" ? "Syncing…" : "⇄ Sync LM Keys to GitHub"}
            </button>
            {portalUrl && (
              <a href={portalUrl} target="_blank" rel="noreferrer" className="secondary button-link compact-btn">
                Open LogicMonitor ↗
              </a>
            )}
            <button
              type="button"
              className="secondary compact-btn"
              disabled={loading || Boolean(busyAction)}
              onClick={() => loadConfig(true)}
            >
              {loading ? "Checking…" : "↻ Refresh"}
            </button>
          </div>
        </div>

        {statusBanner && !statusBanner.ok && (
          <div
            className="notice error"
            style={{
              margin: 0,
              fontSize: "0.83rem",
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              gap: "10px",
            }}
          >
            <span>{statusBanner.text}</span>
            <button
              type="button"
              onClick={() => setStatusBanner(null)}
              aria-label="Dismiss error"
              style={{
                border: "none",
                background: "transparent",
                color: "inherit",
                fontWeight: 700,
                fontSize: "1rem",
                cursor: "pointer",
                padding: "0 4px",
                lineHeight: 1,
              }}
            >
              ×
            </button>
          </div>
        )}

        {lastWorker && !lastWorker.ok && (
          <div className="notice error" style={{ margin: 0, fontSize: "0.82rem", display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "8px" }}>
            <span>
              <strong>Last GitHub Python Worker Trace Error:</strong> {lastWorker.error || "Export failed"}
            </span>
            {lastWorker.at && (
              <small style={{ opacity: 0.85 }}>{formatDate ? formatDate(lastWorker.at) : lastWorker.at}</small>
            )}
          </div>
        )}
      </section>

      {/* TWO CLEAN SIDE-BY-SIDE CARDS (MATCHING WHATSAPP & TELEGRAM LAYOUT) */}
      <form
        onSubmit={handleSave}
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 360px), 1fr))",
          gap: "16px",
          alignItems: "start",
        }}
      >
        {/* LEFT CARD: SWITCHES & NOISE FILTER */}
        <div style={cardBoxStyle}>
          <div>
            <span className="section-label">1. PIPELINE &amp; SPAN SWITCHES</span>
            <h3 style={{ margin: "2px 0 4px", fontSize: "1.04rem" }}>What to Trace</h3>
            <small className="muted">
              Pause or resume tracing anytime without redeploying. Video generation &amp; uploads never stop if tracing is off.
            </small>
          </div>

          <div
            role="switch"
            aria-checked={Boolean(cfg.enabled)}
            onClick={() => setField("enabled", !cfg.enabled)}
            style={switchRowStyle(cfg.enabled)}
          >
            <input
              type="checkbox"
              checked={Boolean(cfg.enabled)}
              onChange={(e) => setField("enabled", e.target.checked)}
              onClick={(e) => e.stopPropagation()}
              style={{ width: "17px", height: "17px", margin: "2px 0 0", flexShrink: 0 }}
            />
            <div>
              <strong style={{ display: "block", fontSize: "0.88rem" }}>Master OpenTelemetry Tracing</strong>
              <small className="muted">Global ON/OFF switch for both Supabase Edge API and GitHub Python Worker.</small>
            </div>
          </div>

          <div style={{ ...twoColGrid, opacity: cfg.enabled ? 1 : 0.5 }}>
            <div
              onClick={() => cfg.enabled && setField("edge_enabled", !cfg.edge_enabled)}
              style={switchRowStyle(cfg.enabled && cfg.edge_enabled)}
            >
              <input
                type="checkbox"
                disabled={!cfg.enabled}
                checked={Boolean(cfg.edge_enabled)}
                onChange={(e) => setField("edge_enabled", e.target.checked)}
                onClick={(e) => e.stopPropagation()}
                style={{ width: "16px", height: "16px", margin: "2px 0 0", flexShrink: 0 }}
              />
              <div>
                <strong style={{ display: "block", fontSize: "0.85rem" }}>Supabase Edge API</strong>
                <small className="muted">Logins, AI Idea, Generate dispatch, Webhooks.</small>
              </div>
            </div>

            <div
              onClick={() => cfg.enabled && setField("worker_enabled", !cfg.worker_enabled)}
              style={switchRowStyle(cfg.enabled && cfg.worker_enabled)}
            >
              <input
                type="checkbox"
                disabled={!cfg.enabled}
                checked={Boolean(cfg.worker_enabled)}
                onChange={(e) => setField("worker_enabled", e.target.checked)}
                onClick={(e) => e.stopPropagation()}
                style={{ width: "16px", height: "16px", margin: "2px 0 0", flexShrink: 0 }}
              />
              <div>
                <strong style={{ display: "block", fontSize: "0.85rem" }}>Python Video Worker</strong>
                <small className="muted">Research, LLM, Flux images, TTS, FFmpeg, Upload.</small>
              </div>
            </div>
          </div>

          <div style={{ ...innerBoxStyle, opacity: cfg.enabled ? 1 : 0.5 }}>
            <strong style={{ fontSize: "0.83rem" }}>Granular Child Spans</strong>
            <div style={twoColGrid}>
              <label className="check" style={{ margin: 0, fontSize: "0.82rem" }}>
                <input
                  type="checkbox"
                  disabled={!cfg.enabled}
                  checked={Boolean(cfg.capture_db_spans)}
                  onChange={(e) => setField("capture_db_spans", e.target.checked)}
                />
                <span>Postgres DB Queries</span>
              </label>
              <label className="check" style={{ margin: 0, fontSize: "0.82rem" }}>
                <input
                  type="checkbox"
                  disabled={!cfg.enabled}
                  checked={Boolean(cfg.capture_http_spans)}
                  onChange={(e) => setField("capture_http_spans", e.target.checked)}
                />
                <span>External AI &amp; Social APIs</span>
              </label>
              <label className="check" style={{ margin: 0, fontSize: "0.82rem" }}>
                <input
                  type="checkbox"
                  disabled={!cfg.enabled}
                  checked={Boolean(cfg.capture_ffmpeg_spans)}
                  onChange={(e) => setField("capture_ffmpeg_spans", e.target.checked)}
                />
                <span>FFmpeg &amp; Neural TTS Steps</span>
              </label>
              <label className="check" style={{ margin: 0, fontSize: "0.82rem" }}>
                <input
                  type="checkbox"
                  disabled={!cfg.enabled}
                  checked={Boolean(cfg.capture_usage_spans)}
                  onChange={(e) => setField("capture_usage_spans", e.target.checked)}
                />
                <span>AI Token &amp; Image Checkpoints</span>
              </label>
            </div>
          </div>

          <div style={{ ...fieldBlockStyle, opacity: cfg.enabled ? 1 : 0.5 }}>
            <div style={fieldTitleStyle}>
              <span>Background Read-Poll Noise Filter (overview, me, history, voices)</span>
            </div>
            <select
              style={textInputStyle}
              disabled={!cfg.enabled}
              value={String(cfg.poll_sample_seconds)}
              onChange={(e) => setField("poll_sample_seconds", Number(e.target.value))}
            >
              <option value="-1">Mute background polls (Only trace real user/AI/video actions &amp; errors)</option>
              <option value="180">Sample 1 read poll every 3 minutes (Recommended — prevents LM 429 limits)</option>
              <option value="60">Sample 1 read poll every 60 seconds</option>
              <option value="0">Trace every background poll (High volume)</option>
            </select>
            <small className="muted" style={{ fontSize: "0.76rem" }}>
              Real actions (Generate, AI Idea, Regenerate, Approve/Upload, Delete, Webhooks, and any error) are always traced 100% of the time.
            </small>
          </div>
        </div>

        {/* RIGHT CARD: PORTAL, SERVICES & CREDENTIALS */}
        <div style={cardBoxStyle}>
          <div>
            <span className="section-label">2. LOGICMONITOR PORTAL &amp; CREDENTIALS</span>
            <h3 style={{ margin: "2px 0 4px", fontSize: "1.04rem" }}>Endpoint, Services &amp; Auth</h3>
            <small className="muted">
              Active target: {computedEndpoint || "Enter your LogicMonitor account subdomain below"}
            </small>
          </div>

          <div style={twoColGrid}>
            <div style={fieldBlockStyle}>
              <div style={fieldTitleStyle}><span>LogicMonitor Account</span></div>
              <input
                style={textInputStyle}
                value={cfg.account}
                onChange={(e) => setField("account", e.target.value)}
                placeholder="lmarshadkamal"
              />
            </div>

            <div style={fieldBlockStyle}>
              <div style={fieldTitleStyle}><span>Authentication Method</span></div>
              <select
                style={textInputStyle}
                value={cfg.auth_mode}
                onChange={(e) => setField("auth_mode", e.target.value)}
              >
                <option value="bearer">Bearer Token (Recommended)</option>
                <option value="lmv1">LMv1 Access ID + Key</option>
              </select>
            </div>
          </div>

          <div style={fieldBlockStyle}>
            <div style={fieldTitleStyle}>
              <span>OTLP Traces Endpoint Override</span>
              <small className="muted" style={{ fontWeight: 400 }}>Optional</small>
            </div>
            <input
              style={textInputStyle}
              value={cfg.custom_endpoint}
              onChange={(e) => setField("custom_endpoint", e.target.value)}
              placeholder={computedEndpoint || "https://lmarshadkamal.logicmonitor.com/rest/api/v1/traces"}
            />
          </div>

          {cfg.auth_mode === "bearer" ? (
            <div style={fieldBlockStyle}>
              <div style={fieldTitleStyle}>
                <span>
                  LogicMonitor Bearer Token{" "}
                  {resolved.has_bearer ? (
                    <span style={{ color: "#0f766e", fontWeight: 700, fontSize: "0.76rem" }}>
                      ({resolved.bearer_hint || "Saved"})
                    </span>
                  ) : null}
                </span>
                <button
                  type="button"
                  style={{ border: "none", background: "transparent", color: "#2563eb", fontSize: "0.76rem", fontWeight: 600, cursor: "pointer", padding: 0 }}
                  onClick={() => setShowSecrets((s) => !s)}
                >
                  {showSecrets ? "Hide" : "Show"}
                </button>
              </div>
              <input
                style={textInputStyle}
                type={showSecrets ? "text" : "password"}
                autoComplete="new-password"
                value={creds.bearer_token}
                onChange={(e) => setCreds({ ...creds, bearer_token: e.target.value })}
                placeholder={
                  resolved.has_bearer
                    ? "Bearer Token saved — paste only if replacing"
                    : "Paste LogicMonitor Bearer Token…"
                }
              />
            </div>
          ) : (
            <div style={twoColGrid}>
              <div style={fieldBlockStyle}>
                <div style={fieldTitleStyle}><span>LMv1 Access ID</span></div>
                <input
                  style={textInputStyle}
                  value={creds.access_id}
                  onChange={(e) => setCreds({ ...creds, access_id: e.target.value })}
                  placeholder="Paste Access ID…"
                />
              </div>
              <div style={fieldBlockStyle}>
                <div style={fieldTitleStyle}><span>LMv1 Access Key</span></div>
                <input
                  style={textInputStyle}
                  type={showSecrets ? "text" : "password"}
                  autoComplete="new-password"
                  value={creds.access_key}
                  onChange={(e) => setCreds({ ...creds, access_key: e.target.value })}
                  placeholder="Paste Access Key…"
                />
              </div>
            </div>
          )}

          <div style={twoColGrid}>
            <div style={fieldBlockStyle}>
              <div style={fieldTitleStyle}><span>Service Namespace</span></div>
              <input
                style={textInputStyle}
                value={cfg.service_namespace}
                onChange={(e) => setField("service_namespace", e.target.value)}
                placeholder="arshad-media-studio"
              />
            </div>
            <div style={fieldBlockStyle}>
              <div style={fieldTitleStyle}><span>Environment Tag</span></div>
              <input
                style={textInputStyle}
                value={cfg.environment}
                onChange={(e) => setField("environment", e.target.value)}
                placeholder="production"
              />
            </div>
            <div style={fieldBlockStyle}>
              <div style={fieldTitleStyle}><span>Edge Service Name</span></div>
              <input
                style={textInputStyle}
                value={cfg.edge_service_name}
                onChange={(e) => setField("edge_service_name", e.target.value)}
                placeholder="arshad-studio-edge-api"
              />
            </div>
            <div style={fieldBlockStyle}>
              <div style={fieldTitleStyle}><span>Worker Service Name</span></div>
              <input
                style={textInputStyle}
                value={cfg.worker_service_name}
                onChange={(e) => setField("worker_service_name", e.target.value)}
                placeholder="arshad-studio-worker"
              />
            </div>
          </div>

          <label className="check" style={{ margin: 0, fontSize: "0.81rem" }}>
            <input
              type="checkbox"
              checked={syncSecrets}
              onChange={(e) => setSyncSecrets(e.target.checked)}
            />
            <span>Sync credentials to Studio Vault, Supabase Edge &amp; GitHub Actions Secrets</span>
          </label>

          <button type="submit" className="primary wide" disabled={Boolean(busyAction)}>
            {busyAction === "save" ? "Saving & Syncing…" : "Save Traces & APM Configuration"}
          </button>
        </div>
      </form>

      {/* LIVE EXPORT RECEIPTS TABLE */}
      <section style={cardBoxStyle}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "10px" }}>
          <div>
            <span className="section-label">3. LIVE OTLP EXPORT RECEIPTS (EDGE + GITHUB WORKER)</span>
            <h3 style={{ margin: "2px 0 0", fontSize: "1.02rem" }}>Recent Exported Trace Batches ({exportLog.length})</h3>
          </div>
          {exportLog.length > 0 && (
            <button
              type="button"
              className="secondary compact-btn"
              disabled={busyAction === "clear_log"}
              onClick={handleClearLog}
            >
              Clear Log
            </button>
          )}
        </div>

        {exportLog.length > 0 ? (
          <div className="table-scroll" style={{ maxHeight: "320px", overflowY: "auto" }}>
            <table className="lm-table">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Service</th>
                  <th>Operation</th>
                  <th>Spans</th>
                  <th>LM Status</th>
                  <th>Trace ID</th>
                </tr>
              </thead>
              <tbody>
                {exportLog.map((row, idx) => {
                  const isWorker = String(row.service || "").includes("worker") || row.source === "worker";
                  return (
                    <tr key={`${row.trace_id || idx}-${row.at || idx}`}>
                      <td style={{ whiteSpace: "nowrap", fontSize: "0.8rem" }}>
                        {row.at && formatDate ? formatDate(row.at) : row.at || "—"}
                      </td>
                      <td>
                        <span style={badgePill(isWorker ? "ok" : "neutral")}>
                          {row.service || (isWorker ? "arshad-studio-worker" : "arshad-studio-edge-api")}
                        </span>
                      </td>
                      <td style={{ fontWeight: 600, fontSize: "0.83rem" }}>{row.operation || "—"}</td>
                      <td style={{ fontWeight: 700 }}>{row.spans ?? "—"}</td>
                      <td>
                        {row.ok ? (
                          <span style={badgePill("ok")}>✓ HTTP {row.status || 200}</span>
                        ) : (
                          <span style={badgePill("err")} title={row.error || ""}>
                            ✕ {String(row.error || `HTTP ${row.status || "Error"}`).slice(0, 56)}
                          </span>
                        )}
                      </td>
                      <td>
                        {row.trace_id ? (
                          <button
                            type="button"
                            className="secondary compact-btn"
                            style={{ padding: "3px 9px", fontSize: "0.75rem" }}
                            onClick={() => {
                              navigator.clipboard?.writeText(String(row.trace_id));
                              notify?.(`Copied Trace ID ${row.trace_id}`);
                            }}
                          >
                            Copy {String(row.trace_id).slice(0, 10)}…
                          </button>
                        ) : (
                          "—"
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="muted" style={{ margin: 0, fontSize: "0.84rem" }}>
            Click <strong>📡 Test Edge + Worker Traces</strong> above (or run an AI Idea / Short video) to watch live Edge and Python Worker trace exports appear here.
          </p>
        )}
      </section>

      {/* CLEAN ARCHITECTURE SUMMARY (NO DOUBLE ARROW!) */}
      <details style={{ ...cardBoxStyle, padding: "14px 18px" }}>
        <summary style={{ cursor: "pointer", fontWeight: 600, fontSize: "0.86rem" }}>
          Modular Code Architecture — 3 Isolated Trace Files
        </summary>
        <div style={{ marginTop: "10px", display: "grid", gap: "6px", fontSize: "0.82rem", lineHeight: 1.5 }}>
          <div><strong>1. Supabase Edge:</strong> myautomation/supabase/functions/admin-api/otel_lm.ts</div>
          <div><strong>2. Python Worker:</strong> myautomation/app/otel_lm.py</div>
          <div><strong>3. Dashboard UI:</strong> myautomation-dashboard/src/TracesConfig.jsx</div>
        </div>
      </details>
    </div>
  );
}
