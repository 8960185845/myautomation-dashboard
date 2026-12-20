import { useCallback, useEffect, useMemo, useState } from "react";

const DEFAULT_CFG = {
  enabled: true,
  edge_enabled: true,
  worker_enabled: true,
  mirror_worker_to_edge_service: true,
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

const SERIES_COLORS = {
  "Edge Spans": "#2563eb",
  "Worker Spans": "#0f9f6e",
  "Failed Exports": "#dc2626",
};

function CleanTracesChart({ rows = [], range = "24h" }) {
  const [hoverIdx, setHoverIdx] = useState(null);

  const { buckets, seriesNames, totals, maxVal } = useMemo(() => {
    const fine = ["1h", "6h", "24h"].includes(range);
    const fmt = (iso) => {
      try {
        const p = Object.fromEntries(
          new Intl.DateTimeFormat("en-CA", {
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
            hour12: false,
          })
            .formatToParts(new Date(iso))
            .map((x) => [x.type, x.value])
        );
        return fine ? `${p.hour}:${p.minute}` : `${p.month}-${p.day}`;
      } catch {
        return String(iso || "").slice(11, 16);
      }
    };

    const map = new Map();
    const tMap = { "Edge Spans": 0, "Worker Spans": 0, "Failed Exports": 0 };
    rows.forEach((r) => {
      if (!r?.at) return;
      const ts = new Date(r.at).getTime() || 0;
      const slot = fmt(r.at);
      if (!map.has(slot)) map.set(slot, { slot, ts, values: {} });
      const b = map.get(slot);
      const isW =
        r.source === "worker" ||
        r.source === "worker-test" ||
        /worker/i.test(String(r.service || "")) ||
        /^worker\./i.test(String(r.operation || ""));
      const sp = Math.max(1, Number(r.spans || 0));
      const key = isW ? "Worker Spans" : "Edge Spans";
      b.values[key] = (b.values[key] || 0) + sp;
      tMap[key] += sp;
      if (!r.ok) {
        b.values["Failed Exports"] = (b.values["Failed Exports"] || 0) + 1;
        tMap["Failed Exports"] += 1;
      }
    });

    const ordered = [...map.values()].sort((a, b) => a.ts - b.ts);
    const active = Object.keys(SERIES_COLORS).filter((s) => tMap[s] > 0);
    let mx = 1;
    ordered.forEach((b) => {
      active.forEach((s) => {
        if ((b.values[s] || 0) > mx) mx = b.values[s];
      });
    });
    return { buckets: ordered, seriesNames: active, totals: tMap, maxVal: mx };
  }, [rows, range]);

  if (!buckets.length) {
    return (
      <div className="muted" style={{ padding: "14px 8px", textAlign: "center", fontSize: "0.8rem" }}>
        No trace exports in this window yet. Save your credentials in <strong>Configuration</strong> and click <strong>Test Edge + Worker</strong>.
      </div>
    );
  }

  const W = 860;
  const H = 165;
  const padL = 38;
  const padR = 14;
  const padT = 12;
  const padB = 22;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const xFor = (i) => (buckets.length <= 1 ? padL + plotW / 2 : padL + (i * plotW) / (buckets.length - 1));
  const yFor = (v) => padT + plotH - (v / Math.max(1, maxVal)) * plotH;
  const hov = hoverIdx !== null ? buckets[hoverIdx] : null;

  return (
    <div style={{ display: "grid", gap: "6px" }}>
      <div style={{ display: "flex", gap: "14px", flexWrap: "wrap", fontSize: "0.75rem" }}>
        {seriesNames.map((s) => (
          <span key={s} style={{ display: "inline-flex", alignItems: "center", gap: "5px" }}>
            <i style={{ width: "7px", height: "7px", borderRadius: "50%", background: SERIES_COLORS[s] }} />
            <span className="muted">{s}:</span>
            <strong>{(totals[s] || 0).toLocaleString()}</strong>
          </span>
        ))}
      </div>

      <div
        style={{ position: "relative", width: "100%" }}
        onMouseMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const relX = ((e.clientX - rect.left) / rect.width) * W;
          let best = 0;
          let dist = Infinity;
          buckets.forEach((_, idx) => {
            const d = Math.abs(xFor(idx) - relX);
            if (d < dist) {
              dist = d;
              best = idx;
            }
          });
          setHoverIdx(best);
        }}
        onMouseLeave={() => setHoverIdx(null)}
      >
        <svg viewBox={`0 0 ${W} ${H}`} style={{ width: "100%", height: "auto", display: "block" }}>
          {[1, 0.5, 0].map((r) => {
            const y = padT + plotH * (1 - r);
            return (
              <g key={r}>
                <line x1={padL} y1={y} x2={W - padR} y2={y} stroke="rgba(148,163,184,0.2)" strokeDasharray={r === 0 ? undefined : "3 3"} />
                <text x={padL - 6} y={y + 3.5} textAnchor="end" fontSize="9.5" fill="#64748b">
                  {Math.round(maxVal * r)}
                </text>
              </g>
            );
          })}
          {hoverIdx !== null && (
            <line x1={xFor(hoverIdx)} y1={padT} x2={xFor(hoverIdx)} y2={padT + plotH} stroke="#94a3b8" strokeDasharray="3 3" />
          )}
          {seriesNames.map((s) => {
            const col = SERIES_COLORS[s];
            const pts = [];
            buckets.forEach((b, idx) => {
              const v = b.values[s] || 0;
              if (v > 0) pts.push({ x: xFor(idx), y: yFor(v), idx });
            });
            return (
              <g key={s}>
                {pts.length > 1 && (
                  <polyline
                    fill="none"
                    stroke={col}
                    strokeWidth="1.7"
                    points={pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ")}
                  />
                )}
                {pts.map((p) => (
                  <circle key={p.idx} cx={p.x} cy={p.y} r={p.idx === hoverIdx ? "4.2" : "2.6"} fill={col} stroke="#fff" strokeWidth="1.1" />
                ))}
              </g>
            );
          })}
          {[0, Math.floor((buckets.length - 1) / 2), buckets.length - 1]
            .filter((v, i, a) => a.indexOf(v) === i && buckets[v])
            .map((idx) => (
              <text
                key={idx}
                x={xFor(idx)}
                y={H - 5}
                textAnchor={idx === 0 ? "start" : idx === buckets.length - 1 ? "end" : "middle"}
                fontSize="9.5"
                fill="#64748b"
              >
                {buckets[idx].slot}
              </text>
            ))}
        </svg>

        {hov && (
          <div
            style={{
              position: "absolute",
              top: "4px",
              right: "8px",
              background: "rgba(15,23,42,0.92)",
              color: "#fff",
              padding: "5px 9px",
              borderRadius: "7px",
              fontSize: "0.73rem",
              pointerEvents: "none",
            }}
          >
            <strong>{hov.slot}</strong>
            {seriesNames
              .filter((s) => (hov.values[s] || 0) > 0)
              .map((s) => (
                <div key={s}>
                  {s}: <strong>{hov.values[s]}</strong>
                </div>
              ))}
          </div>
        )}
      </div>
    </div>
  );
}

export default function TracesConfigPage({
  session,
  callApi,
  notify,
  formatDate,
  user = null,
  settings = {},
  refreshTick,
  onBusyChange,
}) {
  const isSuperadmin = String(user?.role || "").toLowerCase() === "superadmin";
  const currentUsername = String(user?.username || "user").toLowerCase();

  const [tab, setTab] = useState("live"); // "live" | "setup" | "flow"
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState("");
  const [cfg, setCfg] = useState(() => ({
    ...DEFAULT_CFG,
    ...(isSuperadmin && settings?.lm_tracing_config ? settings.lm_tracing_config : {
      service_namespace: `${currentUsername}-media-studio`,
      edge_service_name: `${currentUsername}-edge-api`,
      worker_service_name: `${currentUsername}-worker`,
    }),
  }));
  const [resolved, setResolved] = useState({});
  const [exportLog, setExportLog] = useState([]);
  const [expandedRow, setExpandedRow] = useState("");
  const [syncSecrets, setSyncSecrets] = useState(true);
  const [showSecrets, setShowSecrets] = useState(false);
  const [creds, setCreds] = useState({ bearer_token: "", access_id: "", access_key: "" });
  const [banner, setBanner] = useState(null);

  const [timeRange, setTimeRange] = useState("24h");
  const [svcFilter, setSvcFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [search, setSearch] = useState("");

  const loadConfig = useCallback(
    async (toast = false) => {
      if (!session || !callApi) return;
      setLoading(true);
      onBusyChange?.(true);
      try {
        const res = await callApi("get_tracing_config", {}, session);
        if (res?.config) {
          setCfg((prev) => ({
            ...DEFAULT_CFG,
            ...prev,
            ...res.config,
            mirror_worker_to_edge_service:
              res.config.mirror_worker_to_edge_service !== undefined
                ? Boolean(res.config.mirror_worker_to_edge_service)
                : true,
            account: res.config.account || res?.resolved?.account || "",
          }));
        }
        setResolved(res?.resolved || {});
        setExportLog(Array.isArray(res?.export_log) ? res.export_log : []);
        if (toast) notify?.("Refreshed your Traces & APM workspace.");
      } catch (err) {
        notify?.(String(err?.message || "Failed to load Traces & APM."), "error");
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

  const setField = (k, v) => setCfg((p) => ({ ...p, [k]: v }));

  const cleanAccount = String(cfg.account || resolved.account || "")
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\.logicmonitor\.com.*$/i, "")
    .trim();

  const portalUrl = cleanAccount ? `https://${cleanAccount}.logicmonitor.com/santaba/uiv4/traces` : resolved.portal_url || "";
  const credsReady = Boolean(cleanAccount && (resolved.has_bearer || resolved.has_lmv1 || creds.bearer_token.trim()));

  const isWorkerRow = (r) =>
    r?.source === "worker" ||
    r?.source === "worker-test" ||
    /worker/i.test(String(r?.service || "")) ||
    /^worker\./i.test(String(r?.operation || ""));

  const filteredLog = useMemo(() => {
    const hrs = { "1h": 1, "6h": 6, "24h": 24, "7d": 168, "30d": 720 }[timeRange];
    const cutoff = hrs ? Date.now() - hrs * 3600_000 : 0;
    const q = search.trim().toLowerCase();
    return exportLog.filter((r) => {
      if (cutoff && r.at && new Date(r.at).getTime() < cutoff) return false;
      const w = isWorkerRow(r);
      if (svcFilter === "edge" && w) return false;
      if (svcFilter === "worker" && !w) return false;
      if (statusFilter === "ok" && !r.ok) return false;
      if (statusFilter === "err" && r.ok) return false;
      if (q && !`${r.operation || ""} ${r.service || ""} ${r.trace_id || ""}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [exportLog, timeRange, svcFilter, statusFilter, search]);

  const stats = useMemo(() => {
    let edge = 0;
    let worker = 0;
    let ok = 0;
    filteredLog.forEach((r) => {
      const sp = Number(r.spans || 0);
      if (isWorkerRow(r)) worker += sp;
      else edge += sp;
      if (r.ok) ok++;
    });
    return {
      total: edge + worker,
      edge,
      worker,
      rate: filteredLog.length ? `${Math.round((ok / filteredLog.length) * 100)}%` : "100%",
    };
  }, [filteredLog]);

  const handleTest = async () => {
    setBusyAction("test");
    setBanner(null);
    try {
      const res = await callApi("test_logicmonitor_traces", { scope: "both" }, session);
      setBanner({ ok: true, text: res?.message || "Edge + Worker test traces delivered (HTTP 200)!" });
      notify?.(res?.message || "Test traces delivered!");
      await loadConfig(false);
    } catch (err) {
      setBanner({ ok: false, text: err.message });
      notify?.(err.message, "error");
    } finally {
      setBusyAction("");
    }
  };

  const handleSave = async (e) => {
    e?.preventDefault?.();
    setBusyAction("save");
    setBanner(null);
    try {
      const res = await callApi(
        "save_tracing_config",
        {
          config: { ...cfg, account: cleanAccount },
          bearer_token: creds.bearer_token.trim(),
          access_id: creds.access_id.trim(),
          access_key: creds.access_key.trim(),
          sync_secrets: isSuperadmin ? syncSecrets : false,
        },
        session
      );
      setCreds({ bearer_token: "", access_id: "", access_key: "" });
      setBanner({ ok: true, text: res?.message || "Configuration saved!" });
      notify?.(res?.message || "Saved!");
      await loadConfig(false);
    } catch (err) {
      setBanner({ ok: false, text: err.message });
      notify?.(err.message, "error");
    } finally {
      setBusyAction("");
    }
  };

  const handleClear = async () => {
    setBusyAction("clear");
    try {
      await callApi("clear_trace_export_log", {}, session);
      setExportLog([]);
      notify?.("Cleared your trace export log.");
    } catch (err) {
      notify?.(err.message, "error");
    } finally {
      setBusyAction("");
    }
  };

  const pill = (kind) => ({
    display: "inline-flex",
    alignItems: "center",
    gap: "5px",
    padding: "2px 9px",
    borderRadius: "999px",
    fontSize: "0.73rem",
    fontWeight: 600,
    background:
      kind === "ok"
        ? "rgba(15,159,110,0.13)"
        : kind === "err"
        ? "rgba(220,38,38,0.12)"
        : "rgba(37,99,235,0.1)",
    color: kind === "ok" ? "#0f766e" : kind === "err" ? "#b91c1c" : "#1d4ed8",
  });

  const inputStyle = {
    height: "32px",
    padding: "3px 9px",
    borderRadius: "7px",
    border: "1px solid var(--line, #cbd5e1)",
    background: "var(--surface, #fff)",
    color: "inherit",
    fontSize: "0.79rem",
  };

  return (
    <section className="panel gpt-minimal-panel" style={{ padding: "14px 16px", display: "grid", gap: "12px" }}>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: "8px",
          paddingBottom: "10px",
          borderBottom: "1px solid var(--line, #e2e8f0)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
          <div className="lm-tabs" style={{ marginBottom: 0 }}>
            <button type="button" className={tab === "live" ? "active" : ""} onClick={() => setTab("live")}>
              📊 My Traces ({exportLog.length})
            </button>
            <button type="button" className={tab === "setup" ? "active" : ""} onClick={() => setTab("setup")}>
              ⚙️ My Credentials &amp; Config
            </button>
            <button type="button" className={tab === "flow" ? "active" : ""} onClick={() => setTab("flow")}>
              🔀 Pipeline Flow
            </button>
          </div>
          <span style={pill("info")}>@{currentUsername}</span>
          <span style={pill(!cfg.enabled ? "err" : credsReady ? "ok" : "info")}>
            {!cfg.enabled ? "Paused" : credsReady ? `✓ ${cleanAccount}` : "Enter LM Token in Config"}
          </span>
        </div>

        <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", alignItems: "center" }}>
          <button type="button" className="primary compact-btn" style={{ height: "32px", fontSize: "0.79rem" }} disabled={Boolean(busyAction)} onClick={handleTest}>
            {busyAction === "test" ? "Testing…" : "📡 Test Edge + Worker"}
          </button>
          {portalUrl && (
            <a href={portalUrl} target="_blank" rel="noreferrer" className="secondary button-link compact-btn" style={{ height: "32px", fontSize: "0.79rem" }}>
              LogicMonitor ↗
            </a>
          )}
          <button type="button" className="secondary compact-btn" style={{ height: "32px", fontSize: "0.79rem" }} disabled={loading || Boolean(busyAction)} onClick={() => loadConfig(true)}>
            {loading ? "…" : "↻"}
          </button>
        </div>
      </div>

      {banner && (
        <div className={`notice ${banner.ok ? "success" : "error"}`} style={{ margin: 0, fontSize: "0.8rem", wordBreak: "break-all" }}>
          {banner.text}
        </div>
      )}

      {tab === "live" && (
        <div style={{ display: "grid", gap: "12px" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "8px" }}>
            <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", alignItems: "center" }}>
              <select style={inputStyle} value={timeRange} onChange={(e) => setTimeRange(e.target.value)}>
                <option value="1h">Last 1h</option>
                <option value="6h">Last 6h</option>
                <option value="24h">Last 24h</option>
                <option value="7d">Last 7d</option>
                <option value="30d">Last 30d</option>
                <option value="all">All</option>
              </select>
              <select style={inputStyle} value={svcFilter} onChange={(e) => setSvcFilter(e.target.value)}>
                <option value="all">All Nodes</option>
                <option value="edge">Edge Only</option>
                <option value="worker">Worker Only</option>
              </select>
              <select style={inputStyle} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
                <option value="all">All Status</option>
                <option value="ok">HTTP 200</option>
                <option value="err">Errors</option>
              </select>
              <input
                style={{ ...inputStyle, width: "200px" }}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search operation or trace ID…"
              />
            </div>

            <div style={{ display: "flex", gap: "10px", alignItems: "center", fontSize: "0.78rem" }}>
              <span>Spans: <strong>{stats.total}</strong></span>
              <span className="muted">Edge: <strong>{stats.edge}</strong></span>
              <span className="muted">Worker: <strong>{stats.worker}</strong></span>
              <span className="muted">OK: <strong>{stats.rate}</strong></span>
              {exportLog.length > 0 && (
                <button type="button" className="secondary compact-btn" style={{ height: "28px", fontSize: "0.75rem" }} disabled={busyAction === "clear"} onClick={handleClear}>
                  Clear
                </button>
              )}
            </div>
          </div>

          <div
            style={{
              padding: "10px 12px",
              borderRadius: "10px",
              border: "1px solid var(--line, #e2e8f0)",
              background: "var(--surface-subtle, #f8fafc)",
            }}
          >
            <CleanTracesChart rows={filteredLog} range={timeRange} />
          </div>

          <div className="table-scroll" style={{ maxHeight: "420px", overflowY: "auto" }}>
            <table className="lm-table">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Node</th>
                  <th>Operation</th>
                  <th>Spans</th>
                  <th>Status</th>
                  <th style={{ minWidth: "300px" }}>Full Trace ID (32-hex)</th>
                </tr>
              </thead>
              <tbody>
                {filteredLog.flatMap((row, idx) => {
                  const isW = isWorkerRow(row);
                  const tid = String(row.trace_id || "").trim();
                  const key = `${tid || idx}-${row.at || idx}`;
                  const open = expandedRow === key;
                  const breakdown = Array.isArray(row.span_breakdown) ? row.span_breakdown : [];

                  const tr = (
                    <tr
                      key={key}
                      style={{ cursor: breakdown.length ? "pointer" : "default" }}
                      onClick={() => breakdown.length && setExpandedRow(open ? "" : key)}
                    >
                      <td style={{ whiteSpace: "nowrap", fontSize: "0.78rem" }}>
                        {row.at && formatDate ? formatDate(row.at) : row.at || "—"}
                      </td>
                      <td>
                        <span style={pill(isW ? "ok" : "info")}>
                          {isW ? "⚙ Worker" : "⚡ Edge"}
                        </span>
                      </td>
                      <td style={{ fontWeight: 600, fontSize: "0.8rem" }}>
                        {breakdown.length > 0 ? (open ? "▾ " : "▸ ") : ""}
                        {row.operation || "—"}
                      </td>
                      <td style={{ fontWeight: 700 }}>{row.spans ?? "—"}</td>
                      <td>
                        {row.ok ? (
                          <span style={pill("ok")}>✓ {row.status || 200}</span>
                        ) : (
                          <span style={pill("err")} title={row.error || ""}>
                            ✕ {String(row.error || "Error").slice(0, 36)}
                          </span>
                        )}
                      </td>
                      <td onClick={(e) => e.stopPropagation()}>
                        {tid ? (
                          <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                            <code
                              style={{
                                fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
                                fontSize: "0.75rem",
                                padding: "2px 7px",
                                borderRadius: "6px",
                                background: "var(--surface-subtle, #f1f5f9)",
                                border: "1px solid var(--line, #dbe3f0)",
                                wordBreak: "break-all",
                                userSelect: "all",
                              }}
                            >
                              {tid}
                            </code>
                            <button
                              type="button"
                              className="secondary compact-btn"
                              style={{ padding: "2px 8px", fontSize: "0.72rem" }}
                              onClick={() => {
                                navigator.clipboard?.writeText(tid);
                                notify?.(`Copied Trace ID: ${tid}`);
                              }}
                            >
                              Copy
                            </button>
                          </div>
                        ) : (
                          "—"
                        )}
                      </td>
                    </tr>
                  );

                  if (!open || !breakdown.length) return [tr];
                  const sub = (
                    <tr key={`${key}-sub`} style={{ background: "var(--surface-subtle, #f8fafc)" }}>
                      <td colSpan={6} style={{ padding: "8px 12px" }}>
                        <div style={{ display: "grid", gap: "4px", fontSize: "0.76rem" }}>
                          {breakdown.map((sp, i) => (
                            <div key={`${sp.span_id || i}`} style={{ display: "flex", justifyContent: "space-between" }}>
                              <span>
                                {sp.parent_id ? "↳ " : "● "}
                                <strong>{sp.name}</strong> <small className="muted">({sp.span_id})</small>
                              </span>
                              <span>{sp.duration_ms} ms</span>
                            </div>
                          ))}
                        </div>
                      </td>
                    </tr>
                  );
                  return [tr, sub];
                })}
                {!filteredLog.length && (
                  <tr>
                    <td colSpan={6} className="empty-state">
                      No traces recorded for @{currentUsername} yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === "setup" && (
        <form onSubmit={handleSave} style={{ display: "grid", gap: "12px", maxWidth: "760px" }}>
          <div
            style={{
              padding: "9px 12px",
              borderRadius: "8px",
              background: "var(--surface-subtle, #f8fafc)",
              border: "1px solid var(--line, #e2e8f0)",
              fontSize: "0.79rem",
            }}
          >
            <strong>Personal Isolated Traces Workspace (@{currentUsername}):</strong> Your LogicMonitor Account, Bearer Token, service names, and trace logs are private to your login and not shared with other users.
          </div>

          <div className="two-col">
            <label>
              LogicMonitor Account Subdomain
              <input value={cfg.account} onChange={(e) => setField("account", e.target.value)} placeholder="e.g. mycompany" />
            </label>
            <label>
              Auth Mode
              <select value={cfg.auth_mode} onChange={(e) => setField("auth_mode", e.target.value)}>
                <option value="bearer">Bearer Token</option>
                <option value="lmv1">LMv1 Access ID + Key</option>
              </select>
            </label>
            {cfg.auth_mode === "bearer" ? (
              <label className="span-two">
                <span style={{ display: "flex", justifyContent: "space-between" }}>
                  <span>Bearer Token {resolved.has_bearer ? `(${resolved.bearer_hint || "Saved"})` : ""}</span>
                  <button
                    type="button"
                    onClick={() => setShowSecrets((s) => !s)}
                    style={{ border: "none", background: "transparent", color: "#2563eb", cursor: "pointer", fontSize: "0.75rem" }}
                  >
                    {showSecrets ? "Hide" : "Show"}
                  </button>
                </span>
                <input
                  type={showSecrets ? "text" : "password"}
                  value={creds.bearer_token}
                  onChange={(e) => setCreds({ ...creds, bearer_token: e.target.value })}
                  placeholder={resolved.has_bearer ? "Saved — paste only to replace" : "Paste your LogicMonitor Bearer Token…"}
                />
              </label>
            ) : (
              <>
                <label>
                  LMv1 Access ID
                  <input value={creds.access_id} onChange={(e) => setCreds({ ...creds, access_id: e.target.value })} />
                </label>
                <label>
                  LMv1 Access Key
                  <input type={showSecrets ? "text" : "password"} value={creds.access_key} onChange={(e) => setCreds({ ...creds, access_key: e.target.value })} />
                </label>
              </>
            )}
            <label>
              Service Namespace
              <input value={cfg.service_namespace} onChange={(e) => setField("service_namespace", e.target.value)} />
            </label>
            <label>
              Environment
              <input value={cfg.environment} onChange={(e) => setField("environment", e.target.value)} />
            </label>
            <label>
              Edge Service Name
              <input value={cfg.edge_service_name} onChange={(e) => setField("edge_service_name", e.target.value)} />
            </label>
            <label>
              Worker Logical Name
              <input value={cfg.worker_service_name} onChange={(e) => setField("worker_service_name", e.target.value)} />
            </label>
            <label className="span-two">
              Background Read-Poll Filter
              <select value={String(cfg.poll_sample_seconds)} onChange={(e) => setField("poll_sample_seconds", Number(e.target.value))}>
                <option value="-1">Mute background polls (Only trace real actions)</option>
                <option value="180">Sample 1 read poll every 3 minutes (Recommended)</option>
                <option value="60">Sample 1 read poll every 60 seconds</option>
                <option value="0">Trace every background poll</option>
              </select>
            </label>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))", gap: "8px", fontSize: "0.8rem" }}>
            <label className="check" style={{ margin: 0 }}>
              <input type="checkbox" checked={Boolean(cfg.enabled)} onChange={(e) => setField("enabled", e.target.checked)} />
              <span>Tracing Enabled</span>
            </label>
            <label className="check" style={{ margin: 0 }}>
              <input type="checkbox" checked={Boolean(cfg.edge_enabled)} onChange={(e) => setField("edge_enabled", e.target.checked)} />
              <span>Trace Edge API</span>
            </label>
            <label className="check" style={{ margin: 0 }}>
              <input type="checkbox" checked={Boolean(cfg.worker_enabled)} onChange={(e) => setField("worker_enabled", e.target.checked)} />
              <span>Trace Python Worker</span>
            </label>
            <label className="check" style={{ margin: 0 }}>
              <input
                type="checkbox"
                checked={cfg.mirror_worker_to_edge_service !== false}
                onChange={(e) => setField("mirror_worker_to_edge_service", e.target.checked)}
              />
              <span>Unified LM Service Resource</span>
            </label>
            <label className="check" style={{ margin: 0 }}>
              <input type="checkbox" checked={Boolean(cfg.capture_db_spans)} onChange={(e) => setField("capture_db_spans", e.target.checked)} />
              <span>DB Query Spans</span>
            </label>
            <label className="check" style={{ margin: 0 }}>
              <input type="checkbox" checked={Boolean(cfg.capture_http_spans)} onChange={(e) => setField("capture_http_spans", e.target.checked)} />
              <span>External API Spans</span>
            </label>
            <label className="check" style={{ margin: 0 }}>
              <input type="checkbox" checked={Boolean(cfg.capture_ffmpeg_spans)} onChange={(e) => setField("capture_ffmpeg_spans", e.target.checked)} />
              <span>FFmpeg &amp; TTS Spans</span>
            </label>
            {isSuperadmin && (
              <label className="check" style={{ margin: 0 }}>
                <input type="checkbox" checked={syncSecrets} onChange={(e) => setSyncSecrets(e.target.checked)} />
                <span>Sync to Global Vault &amp; GitHub</span>
              </label>
            )}
          </div>

          <div className="button-row">
            <button type="submit" className="primary compact-btn" style={{ height: "34px", padding: "0 16px" }} disabled={Boolean(busyAction)}>
              {busyAction === "save" ? "Saving…" : "Save My Configuration"}
            </button>
          </div>
        </form>
      )}

      {tab === "flow" && (
        <div style={{ display: "grid", gap: "8px" }}>
          {[
            {
              title: "1. Per-User Isolated Trace Pipeline",
              text: `Browser W3C traceparent (32-hex Trace ID) → Supabase Edge (${cfg.edge_service_name}) → GitHub Python Worker (${cfg.worker_service_name}) → Your LogicMonitor Portal (${cleanAccount || "configured account"}).`,
            },
            {
              title: "2. Scene Visuals Failover",
              text: "Cloudflare Workers AI (#1 → #2 → #3 → #4 → #5, 360s dedicated AI budget) → Fal.ai → HuggingFace → Pollinations / OpenRouter / Gemini → Editorial Photos.",
            },
            {
              title: "3. Voice & Search Failover",
              text: "ElevenLabs (#1..#5) → Edge Indian Neural TTS → gTTS · Google News 14d RSS + Tavily (#1..#5) → Free Google News RSS + Wikipedia.",
            },
          ].map((item) => (
            <div
              key={item.title}
              style={{
                padding: "10px 12px",
                borderRadius: "9px",
                border: "1px solid var(--line, #e2e8f0)",
                background: "var(--surface-subtle, #f8fafc)",
              }}
            >
              <strong style={{ fontSize: "0.82rem", display: "block", marginBottom: "2px" }}>{item.title}</strong>
              <span className="muted" style={{ fontSize: "0.78rem", lineHeight: 1.4 }}>{item.text}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
