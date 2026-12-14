import { useCallback, useEffect, useState } from "react";

const DEFAULT_CFG = {
  enabled: true,
  edge_enabled: true,
  worker_enabled: true,
  account: "",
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
  refreshTick,
  onBusyChange,
}) {
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState("");
  const [cfg, setCfg] = useState(DEFAULT_CFG);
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
  const [lastTestResult, setLastTestResult] = useState(null);

  const loadConfig = useCallback(
    async (showToast = false) => {
      if (!session || !callApi) return;
      setLoading(true);
      onBusyChange?.(true);
      try {
        const res = await callApi("get_tracing_config", {}, session);
        if (res?.config) {
          setCfg({ ...DEFAULT_CFG, ...res.config });
        }
        setResolved(res?.resolved || {});
        setLastWorker(res?.last_worker_export || null);
        setExportLog(Array.isArray(res?.export_log) ? res.export_log : []);
        if (showToast) notify?.("Refreshed Traces & APM status.");
      } catch (err) {
        notify?.(err.message || "Failed to load Traces & APM settings.", "error");
      } finally {
        setLoading(false);
        onBusyChange?.(false);
      }
    },
    [session, callApi, notify, onBusyChange]
  );

  useEffect(() => {
    loadConfig(false);
  }, [loadConfig, refreshTick]);

  const setField = (key, val) => setCfg((prev) => ({ ...prev, [key]: val }));

  const computedEndpoint = (() => {
    const custom = String(cfg.custom_endpoint || "").trim();
    if (custom) return custom;
    const acc = String(cfg.account || resolved.account || "")
      .trim()
      .replace(/^https?:\/\//i, "")
      .replace(/\.logicmonitor\.com.*$/i, "")
      .trim();
    return acc ? `https://${acc}.logicmonitor.com/rest/api/v1/traces` : resolved.endpoint || "";
  })();

  const handleSave = async (e) => {
    e?.preventDefault?.();
    setBusyAction("save");
    try {
      const res = await callApi(
        "save_tracing_config",
        {
          config: cfg,
          bearer_token: creds.bearer_token.trim(),
          access_id: creds.access_id.trim(),
          access_key: creds.access_key.trim(),
          sync_secrets: syncSecrets,
        },
        session
      );
      setCreds({ bearer_token: "", access_id: "", access_key: "" });
      notify?.(res?.message || "Saved Traces & APM settings!");
      await loadConfig(false);
    } catch (err) {
      notify?.(err.message, "error");
    } finally {
      setBusyAction("");
    }
  };

  const handleTestTraces = async (scope = "both") => {
    setBusyAction(`test_${scope}`);
    setLastTestResult(null);
    try {
      const res = await callApi("test_logicmonitor_traces", { scope }, session);
      setLastTestResult({ ok: true, text: res?.message || "Test trace accepted by LogicMonitor!" });
      notify?.(res?.message || "Test trace accepted by LogicMonitor!");
      await loadConfig(false);
    } catch (err) {
      setLastTestResult({ ok: false, text: err.message });
      notify?.(err.message, "error");
    } finally {
      setBusyAction("");
    }
  };

  const handleSyncSecretsNow = async () => {
    setBusyAction("sync");
    try {
      const res = await callApi("sync_lm_secrets_now", {}, session);
      notify?.(res?.message || "Synced LogicMonitor secrets to Vault & GitHub!");
      await loadConfig(false);
    } catch (err) {
      notify?.(err.message, "error");
    } finally {
      setBusyAction("");
    }
  };

  const handleClearLog = async () => {
    setBusyAction("clear_log");
    try {
      await callApi("clear_trace_export_log", {}, session);
      setExportLog([]);
      setLastWorker(null);
      notify?.("Cleared local trace export log.");
    } catch (err) {
      notify?.(err.message, "error");
    } finally {
      setBusyAction("");
    }
  };

  const pillStyle = (kind = "neutral") => {
    const map = {
      ok: { bg: "rgba(15, 159, 110, 0.14)", color: "#0f766e", border: "rgba(15, 159, 110, 0.32)" },
      warn: { bg: "rgba(245, 158, 11, 0.15)", color: "#b45309", border: "rgba(245, 158, 11, 0.34)" },
      err: { bg: "rgba(220, 38, 38, 0.13)", color: "#b91c1c", border: "rgba(220, 38, 38, 0.32)" },
      neutral: { bg: "rgba(148, 163, 184, 0.16)", color: "inherit", border: "rgba(148, 163, 184, 0.3)" },
    };
    const c = map[kind] || map.neutral;
    return {
      display: "inline-flex",
      alignItems: "center",
      gap: "6px",
      padding: "4px 11px",
      borderRadius: "999px",
      fontSize: "0.77rem",
      fontWeight: 600,
      background: c.bg,
      color: c.color,
      border: `1px solid ${c.border}`,
    };
  };

  const toggleCardStyle = (active) => ({
    display: "flex",
    alignItems: "flex-start",
    gap: "10px",
    padding: "12px 14px",
    borderRadius: "12px",
    border: active ? "1.5px solid rgba(37, 99, 235, 0.45)" : "1px solid var(--line, #dbe3f0)",
    background: active ? "rgba(37, 99, 235, 0.05)" : "var(--surface-subtle, rgba(148,163,184,0.05))",
    cursor: "pointer",
    margin: 0,
  });

  const credsReady = Boolean(resolved.endpoint && (resolved.has_bearer || resolved.has_lmv1));

  return (
    <div style={{ display: "grid", gap: "16px" }}>
      {/* TOP LIVE HEALTH & QUICK ACTIONS BANNER */}
      <section className="panel" style={{ padding: "18px 20px" }}>
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "flex-start",
            flexWrap: "wrap",
            gap: "12px",
          }}
        >
          <div>
            <span className="section-label">OPENTELEMETRY · LOGICMONITOR APM CONTROL CENTER</span>
            <h2 style={{ margin: "4px 0 8px" }}>Distributed Traces &amp; Span Pipeline</h2>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "center" }}>
              <span style={pillStyle(cfg.enabled && credsReady ? "ok" : cfg.enabled ? "warn" : "err")}>
                {!cfg.enabled
                  ? "⏸ Tracing Paused"
                  : credsReady
                  ? `✓ Active (${resolved.account || cfg.account || "LogicMonitor"})`
                  : "⚠️ Credentials Needed"}
              </span>
              <span style={pillStyle(cfg.enabled && cfg.edge_enabled ? "ok" : "neutral")}>
                Edge Service: {cfg.edge_service_name || "arshad-studio-edge-api"} ({cfg.edge_enabled ? "ON" : "OFF"})
              </span>
              <span style={pillStyle(cfg.enabled && cfg.worker_enabled ? "ok" : "neutral")}>
                Worker Service: {cfg.worker_service_name || "arshad-studio-worker"} ({cfg.worker_enabled ? "ON" : "OFF"})
              </span>
              <span style={pillStyle(resolved.in_vault ? "ok" : "warn")}>
                {resolved.in_vault ? "✓ Synced to Vault & Worker" : "Edge-Only (Click Sync to Worker)"}
              </span>
            </div>
          </div>

          <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "center" }}>
            <button
              type="button"
              className="primary compact-btn"
              disabled={Boolean(busyAction)}
              onClick={() => handleTestTraces("both")}
              title="Sends a live verification trace for BOTH Edge API and Python Worker to LogicMonitor"
            >
              {busyAction === "test_both" ? "Sending Traces…" : "📡 Test Edge + Worker Traces"}
            </button>
            <button
              type="button"
              className="secondary compact-btn"
              disabled={Boolean(busyAction)}
              onClick={handleSyncSecretsNow}
              title="Copies LogicMonitor Account, Endpoint & Token to Studio Vault and GitHub Actions Secrets"
            >
              {busyAction === "sync" ? "Syncing…" : "⇄ Sync LM Keys to GitHub"}
            </button>
            {resolved.portal_url && (
              <a
                href={resolved.portal_url}
                target="_blank"
                rel="noreferrer"
                className="secondary button-link compact-btn"
              >
                Open LogicMonitor ↗
              </a>
            )}
            <button
              type="button"
              className="secondary compact-btn"
              disabled={loading || Boolean(busyAction)}
              onClick={() => loadConfig(true)}
            >
              {loading ? "Refreshing…" : "↻ Refresh"}
            </button>
          </div>
        </div>

        {lastTestResult && (
          <p
            className={`notice ${lastTestResult.ok ? "success" : "error"}`}
            style={{ margin: "12px 0 0", fontSize: "0.84rem" }}
          >
            {lastTestResult.text}
          </p>
        )}

        {lastWorker && (
          <div
            style={{
              marginTop: "12px",
              padding: "10px 14px",
              borderRadius: "10px",
              border: lastWorker.ok ? "1px solid rgba(15,159,110,0.3)" : "1px solid rgba(220,38,38,0.35)",
              background: lastWorker.ok ? "rgba(15,159,110,0.06)" : "rgba(220,38,38,0.06)",
              fontSize: "0.82rem",
              display: "flex",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: "8px",
            }}
          >
            <span>
              <strong>Last GitHub Python Worker Run:</strong>{" "}
              {lastWorker.ok ? (
                <>
                  ✅ Exported <strong>{lastWorker.spans}</strong> spans for <code>{lastWorker.operation}</code> (HTTP{" "}
                  {lastWorker.status || 200}) · Trace ID: <code>{lastWorker.trace_id}</code>
                </>
              ) : (
                <>⚠️ {lastWorker.error || "Export failed"}</>
              )}
            </span>
            {lastWorker.at && <span className="muted">{formatDate ? formatDate(lastWorker.at) : lastWorker.at}</span>}
          </div>
        )}
      </section>

      {/* MAIN CONFIGURATION FORM */}
      <form className="generate-layout" onSubmit={handleSave} style={{ alignItems: "start" }}>
        {/* LEFT COLUMN: TOGGLES & GRANULAR SPAN CONTROLS */}
        <article className="panel form-panel" style={{ display: "grid", gap: "14px" }}>
          <div>
            <span className="section-label">1. PIPELINE &amp; SPAN CAPTURE SWITCHES</span>
            <h3 style={{ margin: "4px 0 4px" }}>What to Trace</h3>
            <p className="muted" style={{ margin: 0, fontSize: "0.83rem" }}>
              Turn tracing on or off anytime without redeploying code. Core video generation &amp; publishing never stop if tracing is paused.
            </p>
          </div>

          <div style={{ display: "grid", gap: "10px" }}>
            <label style={toggleCardStyle(cfg.enabled)}>
              <input
                type="checkbox"
                checked={Boolean(cfg.enabled)}
                onChange={(e) => setField("enabled", e.target.checked)}
                style={{ marginTop: "3px" }}
              />
              <div>
                <strong style={{ display: "block", fontSize: "0.9rem" }}>Master OpenTelemetry Tracing</strong>
                <small className="muted">Global kill-switch for both Supabase Edge API and GitHub Python Worker.</small>
              </div>
            </label>

            <div className="two-col" style={{ gap: "10px", opacity: cfg.enabled ? 1 : 0.5 }}>
              <label style={toggleCardStyle(cfg.enabled && cfg.edge_enabled)}>
                <input
                  type="checkbox"
                  disabled={!cfg.enabled}
                  checked={Boolean(cfg.edge_enabled)}
                  onChange={(e) => setField("edge_enabled", e.target.checked)}
                  style={{ marginTop: "3px" }}
                />
                <div>
                  <strong style={{ display: "block", fontSize: "0.86rem" }}>Supabase Edge API</strong>
                  <small className="muted">Logins, AI Idea, Generate dispatch, Webhooks, YouTube/IG sync.</small>
                </div>
              </label>

              <label style={toggleCardStyle(cfg.enabled && cfg.worker_enabled)}>
                <input
                  type="checkbox"
                  disabled={!cfg.enabled}
                  checked={Boolean(cfg.worker_enabled)}
                  onChange={(e) => setField("worker_enabled", e.target.checked)}
                  style={{ marginTop: "3px" }}
                />
                <div>
                  <strong style={{ display: "block", fontSize: "0.86rem" }}>Python Video Worker</strong>
                  <small className="muted">GitHub Actions research, LLM script, Flux images, TTS, FFmpeg, Upload.</small>
                </div>
              </label>
            </div>
          </div>

          <div style={{ borderTop: "1px solid var(--line, #e2e8f0)", paddingTop: "12px", opacity: cfg.enabled ? 1 : 0.5 }}>
            <strong style={{ display: "block", fontSize: "0.85rem", marginBottom: "8px" }}>
              Granular Child Span Instrumentation
            </strong>
            <div className="two-col" style={{ gap: "8px" }}>
              <label className="check" style={{ margin: 0, fontSize: "0.83rem" }}>
                <input
                  type="checkbox"
                  disabled={!cfg.enabled}
                  checked={Boolean(cfg.capture_db_spans)}
                  onChange={(e) => setField("capture_db_spans", e.target.checked)}
                />
                <span>🗄️ Postgres DB Queries (<code>db.postgres.*</code>)</span>
              </label>
              <label className="check" style={{ margin: 0, fontSize: "0.83rem" }}>
                <input
                  type="checkbox"
                  disabled={!cfg.enabled}
                  checked={Boolean(cfg.capture_http_spans)}
                  onChange={(e) => setField("capture_http_spans", e.target.checked)}
                />
                <span>🌐 External AI, Search &amp; Social APIs</span>
              </label>
              <label className="check" style={{ margin: 0, fontSize: "0.83rem" }}>
                <input
                  type="checkbox"
                  disabled={!cfg.enabled}
                  checked={Boolean(cfg.capture_ffmpeg_spans)}
                  onChange={(e) => setField("capture_ffmpeg_spans", e.target.checked)}
                />
                <span>🎬 FFmpeg &amp; Neural TTS Subprocesses</span>
              </label>
              <label className="check" style={{ margin: 0, fontSize: "0.83rem" }}>
                <input
                  type="checkbox"
                  disabled={!cfg.enabled}
                  checked={Boolean(cfg.capture_usage_spans)}
                  onChange={(e) => setField("capture_usage_spans", e.target.checked)}
                />
                <span>📊 AI Token &amp; Image Usage Checkpoints</span>
              </label>
            </div>
          </div>

          <div style={{ borderTop: "1px solid var(--line, #e2e8f0)", paddingTop: "12px", opacity: cfg.enabled ? 1 : 0.5 }}>
            <label style={{ margin: 0 }}>
              Background Read-Poll Noise Filter (<code>overview</code>, <code>me</code>, <code>history</code>, <code>voices</code>, <code>settings</code>)
              <select
                disabled={!cfg.enabled}
                value={String(cfg.poll_sample_seconds)}
                onChange={(e) => setField("poll_sample_seconds", Number(e.target.value))}
              >
                <option value="-1">Mute all background read polls (Only trace real actions, AI, videos &amp; errors)</option>
                <option value="180">Sample 1 read poll every 3 minutes (Recommended — prevents LM 429 rate limits)</option>
                <option value="60">Sample 1 read poll every 60 seconds</option>
                <option value="0">Trace every single background poll (High volume)</option>
              </select>
              <small className="muted">
                Real write/AI actions (<code>generate</code>, <code>generate_idea</code>, <code>regenerate_job</code>, <code>approve_and_upload</code>, <code>delete_job</code>, webhooks, and any HTTP 4xx/5xx error) are <strong>always traced 100% of the time</strong>.
              </small>
            </label>
          </div>
        </article>

        {/* RIGHT COLUMN: PORTAL, SERVICE NAMES & CREDENTIALS */}
        <aside className="panel form-panel" style={{ display: "grid", gap: "12px" }}>
          <div>
            <span className="section-label">2. LOGICMONITOR PORTAL &amp; CREDENTIALS</span>
            <h3 style={{ margin: "4px 0 4px" }}>Endpoint, Services &amp; Auth</h3>
          </div>

          <div className="two-col">
            <label>
              LogicMonitor Account Subdomain
              <input
                value={cfg.account}
                onChange={(e) => setField("account", e.target.value)}
                placeholder="e.g. lmarshadkamal"
              />
            </label>
            <label>
              Authentication Method
              <select value={cfg.auth_mode} onChange={(e) => setField("auth_mode", e.target.value)}>
                <option value="bearer">Bearer Token (Recommended)</option>
                <option value="lmv1">LMv1 Access ID + Access Key</option>
              </select>
            </label>
          </div>

          <label>
            OTLP HTTP Traces Endpoint <span className="optional">(leave blank to auto-build from Account)</span>
            <input
              value={cfg.custom_endpoint}
              onChange={(e) => setField("custom_endpoint", e.target.value)}
              placeholder={computedEndpoint || "https://lmarshadkamal.logicmonitor.com/rest/api/v1/traces"}
            />
            <small className="muted">
              Active target: <code>{computedEndpoint || "Not set"}</code>
            </small>
          </label>

          {cfg.auth_mode === "bearer" ? (
            <label>
              <span style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span>
                  LogicMonitor Bearer Token{" "}
                  {resolved.has_bearer && (
                    <small style={{ color: "#0f766e", fontWeight: 700 }}>
                      (Saved: {resolved.bearer_hint})
                    </small>
                  )}
                </span>
                <button
                  type="button"
                  style={{ border: "none", background: "transparent", color: "#2563eb", fontSize: "0.76rem", fontWeight: 600, cursor: "pointer" }}
                  onClick={() => setShowSecrets((s) => !s)}
                >
                  {showSecrets ? "Hide" : "Show"}
                </button>
              </span>
              <input
                type={showSecrets ? "text" : "password"}
                autoComplete="new-password"
                value={creds.bearer_token}
                onChange={(e) => setCreds({ ...creds, bearer_token: e.target.value })}
                placeholder={
                  resolved.has_bearer
                    ? "Token saved — paste new Bearer token only if replacing"
                    : "Paste LogicMonitor Bearer Token…"
                }
              />
            </label>
          ) : (
            <div className="two-col">
              <label>
                LMv1 Access ID {resolved.access_id_hint ? `(${resolved.access_id_hint})` : ""}
                <input
                  value={creds.access_id}
                  onChange={(e) => setCreds({ ...creds, access_id: e.target.value })}
                  placeholder="Paste Access ID…"
                />
              </label>
              <label>
                LMv1 Access Key
                <input
                  type={showSecrets ? "text" : "password"}
                  autoComplete="new-password"
                  value={creds.access_key}
                  onChange={(e) => setCreds({ ...creds, access_key: e.target.value })}
                  placeholder="Paste Access Key…"
                />
              </label>
            </div>
          )}

          <div className="two-col" style={{ borderTop: "1px solid var(--line, #e2e8f0)", paddingTop: "10px" }}>
            <label>
              Namespace (<code>service.namespace</code>)
              <input
                value={cfg.service_namespace}
                onChange={(e) => setField("service_namespace", e.target.value)}
                placeholder="arshad-media-studio"
              />
            </label>
            <label>
              Environment Tag
              <input
                value={cfg.environment}
                onChange={(e) => setField("environment", e.target.value)}
                placeholder="production"
              />
            </label>
            <label>
              Edge Service Name
              <input
                value={cfg.edge_service_name}
                onChange={(e) => setField("edge_service_name", e.target.value)}
                placeholder="arshad-studio-edge-api"
              />
            </label>
            <label>
              Python Worker Service Name
              <input
                value={cfg.worker_service_name}
                onChange={(e) => setField("worker_service_name", e.target.value)}
                placeholder="arshad-studio-worker"
              />
            </label>
          </div>

          <label className="check" style={{ margin: "2px 0" }}>
            <input
              type="checkbox"
              checked={syncSecrets}
              onChange={(e) => setSyncSecrets(e.target.checked)}
            />
            <span>Automatically sync credentials to Studio Vault, Supabase Edge &amp; GitHub Actions Secrets</span>
          </label>

          <div className="button-row" style={{ marginTop: "4px" }}>
            <button type="submit" className="primary wide" disabled={Boolean(busyAction)}>
              {busyAction === "save" ? "Saving & Syncing…" : "Save Traces & APM Configuration"}
            </button>
          </div>
        </aside>
      </form>

      {/* LIVE RECENT TRACE EXPORT LOG (EDGE + PYTHON WORKER) */}
      <section className="panel" style={{ padding: "18px 20px" }}>
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            flexWrap: "wrap",
            gap: "10px",
            marginBottom: "12px",
          }}
        >
          <div>
            <span className="section-label">3. LIVE OTLP EXPORT RECEIPTS (EDGE + GITHUB WORKER)</span>
            <h3 style={{ margin: "3px 0 0" }}>Recent Exported Trace Batches ({exportLog.length})</h3>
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
          <div className="table-scroll" style={{ maxHeight: "340px", overflowY: "auto" }}>
            <table className="lm-table">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Service</th>
                  <th>Root Operation</th>
                  <th>Spans</th>
                  <th>LM Response</th>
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
                        <span
                          style={pillStyle(isWorker ? "ok" : "neutral")}
                        >
                          {row.service || (isWorker ? "arshad-studio-worker" : "arshad-studio-edge-api")}
                        </span>
                      </td>
                      <td style={{ fontWeight: 600, fontSize: "0.83rem" }}>{row.operation || "—"}</td>
                      <td style={{ fontWeight: 700 }}>{row.spans ?? "—"}</td>
                      <td>
                        {row.ok ? (
                          <span style={pillStyle("ok")}>✓ HTTP {row.status || 200}</span>
                        ) : (
                          <span style={pillStyle("err")} title={row.error || ""}>
                            ✕ {String(row.error || `HTTP ${row.status || "Error"}`).slice(0, 56)}
                          </span>
                        )}
                      </td>
                      <td style={{ fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: "0.78rem" }}>
                        {row.trace_id ? (
                          <button
                            type="button"
                            className="secondary compact-btn"
                            style={{ padding: "2px 8px", fontSize: "0.75rem" }}
                            onClick={() => {
                              navigator.clipboard?.writeText(String(row.trace_id));
                              notify?.(`Copied Trace ID ${row.trace_id}`);
                            }}
                            title="Click to copy full Trace ID"
                          >
                            📋 {String(row.trace_id).slice(0, 14)}…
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
          <p className="muted" style={{ margin: 0, fontSize: "0.85rem" }}>
            No trace batches logged yet. Click <strong>📡 Test Edge + Worker Traces</strong> above or generate an AI Idea / Short video to watch live Edge and Python Worker trace receipts appear here!
          </p>
        )}
      </section>

      {/* MODULAR CODE ARCHITECTURE REFERENCE DRAWER */}
      <details className="panel" style={{ padding: "14px 18px" }}>
        <summary style={{ cursor: "pointer", fontWeight: 600, fontSize: "0.88rem" }}>
          ▸ Modular Code Architecture — Where Tracing Lives (Zero Core-Code Coupling)
        </summary>
        <div style={{ marginTop: "12px", display: "grid", gap: "8px", fontSize: "0.83rem", lineHeight: 1.55 }}>
          <div>
            <strong>1. Edge API Tracing Module:</strong>{" "}
            <code>myautomation/supabase/functions/admin-api/otel_lm.ts</code> — Isolated TypeScript module handling{" "}
            <code>withEdgeTracing()</code>, Postgres/HTTP fetch spans, OTLP export, 429 retry, and these UI settings.{" "}
            <code>index.ts</code> stays clean and delegates in 1 line.
          </div>
          <div>
            <strong>2. Python Worker Tracing Module:</strong>{" "}
            <code>myautomation/app/otel_lm.py</code> — Isolated Python module reading this exact UI config from Postgres{" "}
            <code>state.lm_tracing_config</code> at runtime and auto-instrumenting Tavily, Groq/Gemini, Cloudflare Flux, ElevenLabs/Edge-TTS, FFmpeg, Cloudinary, and YouTube/Instagram uploads.
          </div>
          <div>
            <strong>3. Dashboard UI Module:</strong>{" "}
            <code>myautomation-dashboard/src/TracesConfig.jsx</code> — Isolated React component mounted at{" "}
            <code>#/traces</code> (<strong>Traces &amp; APM</strong> menu) so <code>App.jsx</code> remains clean and modular.
          </div>
        </div>
      </details>
    </div>
  );
}
