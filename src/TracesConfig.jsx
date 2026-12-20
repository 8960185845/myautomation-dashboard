import { useCallback, useEffect, useMemo, useState } from "react";

const DEFAULT_CFG = {
  enabled: true,
  edge_enabled: true,
  worker_enabled: true,
  mirror_worker_to_edge_service: true,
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

const SERIES_COLORS = {
  "Edge Spans": "#2563eb",
  "Worker Spans": "#0f9f6e",
  "Edge Batches": "#7c3aed",
  "Worker Batches": "#d97706",
  "Failed Exports": "#dc2626",
  "Key Auto-Fallbacks": "#db2777",
};

function TracesAnalyticsGraph({ rows = [], failovers = [], range = "24h" }) {
  const [hoverIdx, setHoverIdx] = useState(null);
  const [normalize, setNormalize] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [hidden, setHidden] = useState(() => new Set());

  const { buckets, seriesNames, seriesTotals, seriesPeaks, globalMax } = useMemo(() => {
    const fine = ["1h", "2h", "6h", "12h", "24h"].includes(range);
    const fmtSlot = (iso) => {
      try {
        const d = new Date(iso);
        const p = Object.fromEntries(
          new Intl.DateTimeFormat("en-CA", {
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
            hour12: false,
          })
            .formatToParts(d)
            .map((x) => [x.type, x.value])
        );
        return fine ? `${p.month}-${p.day} ${p.hour}:${p.minute}` : `${p.month}-${p.day}`;
      } catch {
        return String(iso || "").slice(0, 16);
      }
    };

    const map = new Map();
    const sTotals = new Map();
    const addVal = (slot, sName, val, tsMs) => {
      if (!val || val <= 0) return;
      if (!map.has(slot)) map.set(slot, { slot, tsMs, values: {} });
      const b = map.get(slot);
      b.values[sName] = (b.values[sName] || 0) + val;
      sTotals.set(sName, (sTotals.get(sName) || 0) + val);
    };

    rows.forEach((r) => {
      if (!r?.at) return;
      const ts = new Date(r.at).getTime() || 0;
      const slot = fmtSlot(r.at);
      const isW =
        r.source === "worker" ||
        r.source === "worker-test" ||
        /worker/i.test(String(r.service || "")) ||
        /^worker\./i.test(String(r.operation || ""));
      const sp = Math.max(1, Number(r.spans || 0));
      if (isW) {
        addVal(slot, "Worker Spans", sp, ts);
        addVal(slot, "Worker Batches", 1, ts);
      } else {
        addVal(slot, "Edge Spans", sp, ts);
        addVal(slot, "Edge Batches", 1, ts);
      }
      if (!r.ok) addVal(slot, "Failed Exports", 1, ts);
    });

    failovers.forEach((fo) => {
      if (!fo?.created_at) return;
      const ts = new Date(fo.created_at).getTime() || 0;
      addVal(fmtSlot(fo.created_at), "Key Auto-Fallbacks", Number(fo.amount || 1), ts);
    });

    const ordered = [...map.values()].sort((a, b) => a.tsMs - b.tsMs);
    const activeSeries = Object.keys(SERIES_COLORS).filter((s) => (sTotals.get(s) || 0) > 0);
    const peaks = new Map();
    let gMax = 1;
    activeSeries.forEach((s) => {
      let pk = 1;
      ordered.forEach((b) => {
        const v = b.values[s] || 0;
        if (v > pk) pk = v;
        if (!hidden.has(s) && v > gMax) gMax = v;
      });
      peaks.set(s, pk);
    });

    return {
      buckets: ordered,
      seriesNames: activeSeries,
      seriesTotals: sTotals,
      seriesPeaks: peaks,
      globalMax: gMax,
    };
  }, [rows, failovers, range, hidden]);

  const visibleSeries = seriesNames.filter((s) => !hidden.has(s));
  const toggleSeries = (s) => {
    setHidden((prev) => {
      const next = new Set(prev);
      if (next.has(s)) next.delete(s);
      else if (seriesNames.length - next.size > 1) next.add(s);
      return next;
    });
  };

  const renderSvg = (isModal = false) => {
    const W = isModal ? 1120 : 860;
    const H = isModal ? 420 : 240;
    const padL = 52;
    const padR = 20;
    const padT = 20;
    const padB = 32;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const xFor = (i) => (buckets.length <= 1 ? padL + plotW / 2 : padL + (i * plotW) / (buckets.length - 1));
    const yFor = (v, denom) => padT + plotH - (v / Math.max(1, denom)) * plotH;
    const hovBucket = hoverIdx !== null && buckets[hoverIdx] ? buckets[hoverIdx] : null;
    const hovX = hoverIdx !== null ? xFor(hoverIdx) : null;

    return (
      <div
        style={{ position: "relative", width: "100%", userSelect: "none" }}
        onMouseMove={(e) => {
          if (!buckets.length) return;
          const rect = e.currentTarget.getBoundingClientRect();
          const relX = ((e.clientX - rect.left) / rect.width) * W;
          let best = 0;
          let bestDist = Infinity;
          buckets.forEach((_, idx) => {
            const d = Math.abs(xFor(idx) - relX);
            if (d < bestDist) {
              bestDist = d;
              best = idx;
            }
          });
          setHoverIdx(best);
        }}
        onMouseLeave={() => setHoverIdx(null)}
      >
        <svg viewBox={`0 0 ${W} ${H}`} style={{ width: "100%", height: "auto", display: "block" }}>
          {[1, 0.75, 0.5, 0.25, 0].map((r) => {
            const y = padT + plotH * (1 - r);
            const lbl = normalize ? `${Math.round(r * 100)}%` : String(Math.round(globalMax * r));
            return (
              <g key={r}>
                <line x1={padL} y1={y} x2={W - padR} y2={y} stroke="rgba(148,163,184,0.22)" strokeDasharray={r === 0 ? undefined : "3 3"} />
                <text x={padL - 8} y={y + 4} textAnchor="end" fontSize="10.5" fill="#64748b">{lbl}</text>
              </g>
            );
          })}
          {hovX !== null && <line x1={hovX} y1={padT} x2={hovX} y2={padT + plotH} stroke="#64748b" strokeDasharray="3 3" />}
          {visibleSeries.map((s) => {
            const col = SERIES_COLORS[s] || "#2563eb";
            const denom = normalize ? seriesPeaks.get(s) || 1 : globalMax;
            const pts = [];
            buckets.forEach((b, idx) => {
              const v = b.values[s] || 0;
              if (v > 0) pts.push({ x: xFor(idx), y: yFor(v, denom), v, idx });
            });
            return (
              <g key={s}>
                {pts.length > 1 && (
                  <polyline
                    fill="none"
                    stroke={col}
                    strokeWidth={isModal ? "2.1" : "1.7"}
                    points={pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ")}
                  />
                )}
                {pts.map((p) => (
                  <circle
                    key={p.idx}
                    cx={p.x}
                    cy={p.y}
                    r={p.idx === hoverIdx ? "4.8" : "3"}
                    fill={col}
                    stroke="#ffffff"
                    strokeWidth="1.2"
                  />
                ))}
              </g>
            );
          })}
          {[0, Math.floor((buckets.length - 1) * 0.25), Math.floor((buckets.length - 1) * 0.5), Math.floor((buckets.length - 1) * 0.75), buckets.length - 1]
            .filter((v, i, a) => a.indexOf(v) === i && buckets[v])
            .map((idx) => (
              <text
                key={idx}
                x={xFor(idx)}
                y={H - 8}
                textAnchor={idx === 0 ? "start" : idx === buckets.length - 1 ? "end" : "middle"}
                fontSize="10.5"
                fill="#64748b"
              >
                {buckets[idx].slot}
              </text>
            ))}
        </svg>

        {hovBucket && (
          <div
            style={{
              position: "absolute",
              top: "8px",
              left: hovX / W > 0.6 ? "auto" : `${Math.max(4, (hovX / W) * 100 + 2)}%`,
              right: hovX / W > 0.6 ? `${Math.max(4, (1 - hovX / W) * 100 + 2)}%` : "auto",
              background: "rgba(15, 23, 42, 0.95)",
              color: "#f8fafc",
              padding: "9px 12px",
              borderRadius: "10px",
              fontSize: "0.77rem",
              minWidth: "185px",
              pointerEvents: "none",
              zIndex: 20,
              boxShadow: "0 10px 28px rgba(15, 23, 42, 0.3)",
            }}
          >
            <div style={{ fontWeight: 700, color: "#93c5fd", marginBottom: "5px" }}>{hovBucket.slot}</div>
            {visibleSeries
              .filter((s) => (hovBucket.values[s] || 0) > 0)
              .map((s) => (
                <div key={s} style={{ display: "flex", justifyContent: "space-between", gap: "12px", marginTop: "2px" }}>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
                    <i style={{ width: "7px", height: "7px", borderRadius: "50%", background: SERIES_COLORS[s] }} />
                    {s}
                  </span>
                  <strong>{hovBucket.values[s]}</strong>
                </div>
              ))}
          </div>
        )}
      </div>
    );
  };

  const grandTotal = [...seriesTotals.values()].reduce((a, b) => a + b, 0);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "8px" }}>
        <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
          {seriesNames.map((s) => {
            const isOff = hidden.has(s);
            return (
              <button
                key={s}
                type="button"
                onClick={() => toggleSeries(s)}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "6px",
                  padding: "3px 9px",
                  borderRadius: "7px",
                  border: "1px solid var(--line, #dbe3f0)",
                  background: isOff ? "transparent" : "var(--surface-subtle, #f8fafc)",
                  opacity: isOff ? 0.45 : 1,
                  fontSize: "0.75rem",
                  fontWeight: 600,
                  cursor: "pointer",
                  color: "inherit",
                }}
              >
                <span style={{ width: "8px", height: "8px", borderRadius: "50%", background: SERIES_COLORS[s] }} />
                <span>{s}</span>
                <strong>{(seriesTotals.get(s) || 0).toLocaleString()}</strong>
              </button>
            );
          })}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
          <strong style={{ fontSize: "1.05rem" }}>{grandTotal.toLocaleString()}</strong>
          <button
            type="button"
            onClick={() => setNormalize((n) => !n)}
            style={{
              padding: "4px 9px",
              borderRadius: "7px",
              border: "1px solid var(--line, #cbd5e1)",
              background: normalize ? "rgba(37, 99, 235, 0.1)" : "transparent",
              color: normalize ? "#2563eb" : "inherit",
              fontSize: "0.74rem",
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            {normalize ? "Scale: Normalized %" : "Scale: Raw"}
          </button>
          {buckets.length > 0 && (
            <button
              type="button"
              onClick={() => setExpanded(true)}
              style={{
                padding: "4px 9px",
                borderRadius: "7px",
                border: "1px solid var(--line, #cbd5e1)",
                background: "var(--surface-subtle, #f8fafc)",
                color: "inherit",
                fontSize: "0.74rem",
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              ⤢ Expand
            </button>
          )}
        </div>
      </div>

      {buckets.length > 0 ? (
        renderSvg(false)
      ) : (
        <div style={{ padding: "22px 12px", textAlign: "center", color: "var(--muted, #64748b)", fontSize: "0.84rem" }}>
          No trace activity in this filter window. Click <strong>📡 Test Edge + Worker Traces</strong> above to emit live spans.
        </div>
      )}

      {expanded && (
        <div
          className="modal-backdrop"
          style={{ position: "fixed", inset: 0, zIndex: 9500, background: "rgba(15,23,42,0.65)", display: "flex", alignItems: "center", justifyContent: "center", padding: "18px" }}
          onClick={() => setExpanded(false)}
        >
          <div
            className="panel"
            style={{ width: "min(96vw, 1320px)", maxHeight: "92vh", overflowY: "auto", padding: "22px 24px", borderRadius: "16px", background: "var(--surface, #fff)" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "14px" }}>
              <div>
                <span className="section-label">FULL-WINDOW APM TELEMETRY</span>
                <h3 style={{ margin: "2px 0 0" }}>Spans, Batches &amp; Key-Pool Failovers Over Time</h3>
              </div>
              <button type="button" className="secondary compact-btn" onClick={() => setExpanded(false)}>✕ Close</button>
            </div>
            {renderSvg(true)}
          </div>
        </div>
      )}
    </div>
  );
}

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
  const [keyTelemetry, setKeyTelemetry] = useState({ cfPool: [], multiPools: [], failovers: [] });
  const [expandedRowKey, setExpandedRowKey] = useState("");
  const [syncSecrets, setSyncSecrets] = useState(true);
  const [showSecrets, setShowSecrets] = useState(false);
  const [creds, setCreds] = useState({ bearer_token: "", access_id: "", access_key: "" });
  const [statusBanner, setStatusBanner] = useState(null);

  const [timeRange, setTimeRange] = useState("24h");
  const [customStart, setCustomStart] = useState("");
  const [customEnd, setCustomEnd] = useState("");
  const [svcFilter, setSvcFilter] = useState("all");
  const [opCategory, setOpCategory] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");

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
        const [traceRes, anaRes] = await Promise.allSettled([
          callApi("get_tracing_config", {}, session),
          callApi("analytics", { range: timeRange === "all" ? "month" : timeRange }, session),
        ]);

        if (traceRes.status === "fulfilled" && traceRes.value) {
          setEdgeModularReady(true);
          const res = traceRes.value;
          if (res.config) {
            setCfg((prev) => ({
              ...DEFAULT_CFG,
              ...prev,
              ...res.config,
              mirror_worker_to_edge_service:
                res.config.mirror_worker_to_edge_service !== undefined
                  ? Boolean(res.config.mirror_worker_to_edge_service)
                  : true,
              account: res.config.account || res?.resolved?.account || prev.account || "lmarshadkamal",
            }));
          }
          setResolved(res.resolved || {});
          setLastWorker(res.last_worker_export || null);
          setExportLog(Array.isArray(res.export_log) ? res.export_log : []);
        } else if (traceRes.status === "rejected" && /unknown action/i.test(String(traceRes.reason?.message || ""))) {
          setEdgeModularReady(false);
          const mergedCfg = { ...DEFAULT_CFG, ...(settings?.lm_tracing_config || {}) };
          setCfg(mergedCfg);
          setResolved(buildFallbackResolved(secretDetails?.__catalog, mergedCfg.account));
        }

        if (anaRes.status === "fulfilled" && anaRes.value) {
          setKeyTelemetry({
            cfPool: Array.isArray(anaRes.value.cloudflare_pool) ? anaRes.value.cloudflare_pool : [],
            multiPools: Array.isArray(anaRes.value.multi_key_pools) ? anaRes.value.multi_key_pools : [],
            failovers: Array.isArray(anaRes.value.failovers) ? anaRes.value.failovers : [],
          });
        }
        if (showToast) notify?.("Refreshed Traces, Graph & Key-Pool Flow.");
      } catch (err) {
        notify?.(String(err?.message || "Failed to load Traces & APM settings."), "error");
      } finally {
        setLoading(false);
        onBusyChange?.(false);
      }
    },
    [session, callApi, notify, onBusyChange, timeRange, settings, secretDetails, buildFallbackResolved]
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

  const isWorkerRow = (row) =>
    row?.source === "worker" ||
    row?.source === "worker-test" ||
    /worker/i.test(String(row?.service || "")) ||
    /^worker\./i.test(String(row?.operation || ""));

  const matchesWindow = useCallback(
    (iso) => {
      if (timeRange === "all" || !iso) return true;
      const ts = new Date(iso).getTime();
      if (!Number.isFinite(ts)) return true;
      if (timeRange === "custom") {
        const sMs = customStart ? new Date(customStart).getTime() : null;
        const eMs = customEnd ? new Date(customEnd).getTime() : null;
        if (sMs && ts < sMs) return false;
        if (eMs && ts > eMs) return false;
        return true;
      }
      const hrs = { "1h": 1, "2h": 2, "6h": 6, "12h": 12, "24h": 24, "7d": 168, "30d": 720 }[timeRange];
      return hrs ? ts >= Date.now() - hrs * 3600_000 : true;
    },
    [timeRange, customStart, customEnd]
  );

  const filteredLog = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return exportLog.filter((row) => {
      if (!matchesWindow(row.at)) return false;
      const w = isWorkerRow(row);
      if (svcFilter === "edge" && w) return false;
      if (svcFilter === "worker" && !w) return false;
      if (statusFilter === "ok" && !row.ok) return false;
      if (statusFilter === "err" && row.ok) return false;
      const op = String(row.operation || "").toLowerCase();
      if (opCategory === "video" && !/generate|render|schedule|regenerate/.test(op)) return false;
      if (opCategory === "idea" && !/idea/.test(op)) return false;
      if (opCategory === "upload" && !/upload|approve|publish/.test(op)) return false;
      if (opCategory === "health" && !/test_logicmonitor|healthcheck/.test(op)) return false;
      if (q && !`${row.operation || ""} ${row.service || ""} ${row.lm_service || ""} ${row.trace_id || ""} ${row.error || ""}`.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [exportLog, matchesWindow, svcFilter, statusFilter, opCategory, searchQuery]);

  const filteredFailovers = useMemo(
    () => keyTelemetry.failovers.filter((fo) => matchesWindow(fo.created_at)),
    [keyTelemetry.failovers, matchesWindow]
  );

  const kpis = useMemo(() => {
    let totalSpans = 0;
    let edgeSpans = 0;
    let workerSpans = 0;
    let okCount = 0;
    let errCount = 0;
    filteredLog.forEach((r) => {
      const sp = Number(r.spans || 0);
      totalSpans += sp;
      if (isWorkerRow(r)) workerSpans += sp;
      else edgeSpans += sp;
      if (r.ok) okCount++;
      else errCount++;
    });
    return {
      batches: filteredLog.length,
      totalSpans,
      edgeSpans,
      workerSpans,
      okCount,
      errCount,
      deliveryPct: filteredLog.length ? `${Math.round((okCount / filteredLog.length) * 100)}%` : "100%",
    };
  }, [filteredLog]);

  const handleSave = async (e) => {
    e?.preventDefault?.();
    setBusyAction("save");
    setStatusBanner(null);
    try {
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
      await loadConfig(false);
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
      const res = await callApi(edgeModularReady ? "sync_lm_secrets_now" : "sync_all_secrets", {}, session);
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

  const cardBoxStyle = {
    padding: "18px 20px",
    borderRadius: "14px",
    border: "1px solid var(--line, #dbe3f0)",
    background: "var(--surface, #ffffff)",
    display: "flex",
    flexDirection: "column",
    gap: "14px",
    minWidth: 0,
    boxShadow: "0 1px 3px rgba(15, 23, 42, 0.04)",
  };
  const textInputStyle = {
    width: "100%",
    minWidth: 0,
    height: "38px",
    padding: "7px 11px",
    borderRadius: "10px",
    border: "1px solid var(--input-border, #cbd5e1)",
    background: "var(--surface, #ffffff)",
    color: "inherit",
    fontSize: "0.85rem",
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
    padding: "3px 10px",
    borderRadius: "999px",
    fontSize: "0.75rem",
    fontWeight: 700,
    background:
      kind === "ok"
        ? "rgba(15, 159, 110, 0.14)"
        : kind === "warn"
        ? "rgba(245, 158, 11, 0.16)"
        : kind === "err"
        ? "rgba(220, 38, 38, 0.13)"
        : "rgba(37, 99, 235, 0.11)",
    color:
      kind === "ok"
        ? "#0f766e"
        : kind === "warn"
        ? "#b45309"
        : kind === "err"
        ? "#b91c1c"
        : "#1d4ed8",
  });

  const credsReady = Boolean(computedEndpoint && (resolved.has_bearer || resolved.has_lmv1 || creds.bearer_token.trim()));
  const portalUrl = cleanAccount ? `https://${cleanAccount}.logicmonitor.com/santaba/uiv4/traces` : resolved.portal_url || "";
  const effectiveLmWorker = cfg.mirror_worker_to_edge_service !== false ? cfg.edge_service_name : cfg.worker_service_name;

  const cfSummary = keyTelemetry.cfPool.length
    ? keyTelemetry.cfPool.map((c) => `CF#${c.slot}(${c.images_generated || 0} img${c.fallbacks ? `, ${c.fallbacks} fb` : ""})`).join(" → ")
    : "CF #1 → CF #2 → CF #3 (360s dedicated AI budget)";

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "16px", width: "100%", minWidth: 0 }}>
      <section style={cardBoxStyle}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap", gap: "12px" }}>
          <div style={{ display: "flex", flexDirection: "column", gap: "7px" }}>
            <div>
              <span className="section-label">OPENTELEMETRY · LOGICMONITOR APM</span>
              <h2 style={{ margin: "2px 0 0", fontSize: "1.16rem" }}>Distributed Traces, Live Telemetry Graph &amp; KY/KB Flow</h2>
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", alignItems: "center" }}>
              <span style={badgePill(!cfg.enabled ? "err" : credsReady ? "ok" : "warn")}>
                {!cfg.enabled ? "⏸ Paused" : credsReady ? `✓ Connected (${cleanAccount || "LM"})` : "Paste Bearer Token"}
              </span>
              <span style={badgePill(cfg.edge_enabled ? "info" : "warn")}>Edge: {cfg.edge_enabled ? "ON" : "OFF"}</span>
              <span style={badgePill(cfg.worker_enabled ? "ok" : "warn")}>
                Worker: {cfg.worker_enabled ? `ON (LM Index: ${effectiveLmWorker})` : "OFF"}
              </span>
            </div>
          </div>

          <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "center" }}>
            <button type="button" className="primary compact-btn" disabled={Boolean(busyAction)} onClick={handleTestTraces}>
              {busyAction === "test" ? "Sending…" : "📡 Test Edge + Worker Traces"}
            </button>
            <button type="button" className="secondary compact-btn" disabled={Boolean(busyAction)} onClick={handleSyncSecretsNow}>
              {busyAction === "sync" ? "Syncing…" : "⇄ Sync LM Keys to GitHub"}
            </button>
            {portalUrl && (
              <a href={portalUrl} target="_blank" rel="noreferrer" className="secondary button-link compact-btn">
                Open LogicMonitor ↗
              </a>
            )}
            <button type="button" className="secondary compact-btn" disabled={loading || Boolean(busyAction)} onClick={() => loadConfig(true)}>
              {loading ? "Checking…" : "↻ Refresh"}
            </button>
          </div>
        </div>

        {statusBanner && (
          <div className={`notice ${statusBanner.ok ? "success" : "error"}`} style={{ margin: 0, fontSize: "0.82rem", wordBreak: "break-all" }}>
            {statusBanner.text}
          </div>
        )}
        {lastWorker && !lastWorker.ok && (
          <div className="notice error" style={{ margin: 0, fontSize: "0.82rem", wordBreak: "break-word" }}>
            <strong>Last Worker Export Alert:</strong> {lastWorker.error || "Export failed"}
          </div>
        )}
      </section>

      <section style={cardBoxStyle}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", flexWrap: "wrap", gap: "10px" }}>
          <div>
            <span className="section-label">TRACE &amp; FAILOVER TELEMETRY</span>
            <h3 style={{ margin: "2px 0 0", fontSize: "1.02rem" }}>Spans, Export Batches &amp; Key Failovers Over Time</h3>
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "center" }}>
            <select style={{ ...textInputStyle, width: "auto", height: "34px", fontSize: "0.8rem" }} value={timeRange} onChange={(e) => setTimeRange(e.target.value)}>
              <option value="1h">Last 1 hour</option>
              <option value="2h">Last 2 hours</option>
              <option value="6h">Last 6 hours</option>
              <option value="12h">Last 12 hours</option>
              <option value="24h">Last 24 hours</option>
              <option value="7d">Last 7 days</option>
              <option value="30d">Last 30 days</option>
              <option value="custom">Custom date &amp; time</option>
              <option value="all">All buffered</option>
            </select>
            {timeRange === "custom" && (
              <>
                <input type="datetime-local" style={{ ...textInputStyle, width: "auto", height: "34px", fontSize: "0.78rem" }} value={customStart} onChange={(e) => setCustomStart(e.target.value)} />
                <input type="datetime-local" style={{ ...textInputStyle, width: "auto", height: "34px", fontSize: "0.78rem" }} value={customEnd} onChange={(e) => setCustomEnd(e.target.value)} />
              </>
            )}
            <select style={{ ...textInputStyle, width: "auto", height: "34px", fontSize: "0.8rem" }} value={svcFilter} onChange={(e) => setSvcFilter(e.target.value)}>
              <option value="all">All Nodes (Edge + Worker)</option>
              <option value="edge">Supabase Edge Only</option>
              <option value="worker">GitHub Worker Only</option>
            </select>
            <select style={{ ...textInputStyle, width: "auto", height: "34px", fontSize: "0.8rem" }} value={opCategory} onChange={(e) => setOpCategory(e.target.value)}>
              <option value="all">All Operations</option>
              <option value="video">Video Gen &amp; Schedule</option>
              <option value="idea">AI Idea Director</option>
              <option value="upload">Approve &amp; Upload</option>
              <option value="health">LM Healthchecks</option>
            </select>
            <select style={{ ...textInputStyle, width: "auto", height: "34px", fontSize: "0.8rem" }} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
              <option value="all">All Statuses</option>
              <option value="ok">✓ HTTP 200 OK</option>
              <option value="err">✕ Errors</option>
            </select>
            <input
              style={{ ...textInputStyle, width: "215px", height: "34px", fontSize: "0.8rem" }}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter operation or full trace ID…"
            />
          </div>
        </div>

        <div className="metrics-grid compact-metrics" style={{ margin: 0 }}>
          <article className="metric">
            <span>Total Spans Exported</span>
            <strong>{kpis.totalSpans.toLocaleString()}</strong>
            <small>{kpis.batches} trace batches</small>
          </article>
          <article className="metric">
            <span>Edge API Spans</span>
            <strong>{kpis.edgeSpans.toLocaleString()}</strong>
            <small>{cfg.edge_service_name}</small>
          </article>
          <article className="metric">
            <span>Worker Pipeline Spans</span>
            <strong>{kpis.workerSpans.toLocaleString()}</strong>
            <small>LM Index: {effectiveLmWorker}</small>
          </article>
          <article className="metric">
            <span>LM Delivery &amp; Key Failovers</span>
            <strong>{kpis.deliveryPct}</strong>
            <small>{filteredFailovers.length} key auto-fallback(s)</small>
          </article>
        </div>

        <TracesAnalyticsGraph rows={filteredLog} failovers={filteredFailovers} range={timeRange} />
      </section>

      <section style={cardBoxStyle}>
        <div>
          <span className="section-label">PIPELINE &amp; KEY-POOL FAILOVER ARCHITECTURE (KY / KB FLOW)</span>
          <h3 style={{ margin: "2px 0 2px", fontSize: "1.02rem" }}>How Distributed Spans &amp; Multi-Key Failovers Route Step-by-Step</h3>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 195px), 1fr))", gap: "10px" }}>
          {[
            {
              step: "1. Browser UI",
              title: "W3C traceparent",
              badge: "00-<32hex>-<16hex>-01",
              desc: "Every Studio action generates a full 32-hex Trace ID and sends it to Supabase Edge.",
            },
            {
              step: "2. Supabase Edge",
              title: cfg.edge_service_name,
              badge: `${kpis.edgeSpans} spans`,
              desc: "Captures Auth, Postgres DB, AI Idea & GitHub workflow_dispatch spans -> ships via otel_lm-ts.",
            },
            {
              step: "3. GitHub Worker",
              title: cfg.worker_service_name,
              badge: `${kpis.workerSpans} spans`,
              desc: `main.py + otel_lm.py traces research, Cloudflare Flux, TTS, FFmpeg & upload -> indexed under ${effectiveLmWorker}.`,
            },
            {
              step: "4. LogicMonitor APM",
              title: cfg.service_namespace,
              badge: `${kpis.deliveryPct} HTTP 200`,
              desc: "OTLP JSON batches land in /rest/api/v1/traces with preserved parent spans and full traceparent linkage.",
            },
          ].map((item) => (
            <div
              key={item.step}
              style={{
                padding: "12px",
                borderRadius: "11px",
                border: "1px solid var(--line, #dbe3f0)",
                background: "var(--surface-subtle, #f8fafc)",
                display: "flex",
                flexDirection: "column",
                gap: "5px",
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                <small style={{ fontWeight: 700, color: "#2563eb", fontSize: "0.73rem" }}>{item.step}</small>
                <span style={badgePill("ok")}>{item.badge}</span>
              </div>
              <strong style={{ fontSize: "0.87rem", wordBreak: "break-word" }}>{item.title}</strong>
              <small className="muted" style={{ fontSize: "0.76rem", lineHeight: 1.4 }}>{item.desc}</small>
            </div>
          ))}
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 260px), 1fr))", gap: "10px", paddingTop: "4px" }}>
          {[
            {
              lane: "🖼️ Scene Visuals Flow (Ad-hoc & Scheduled)",
              chain: `${cfSummary} → Fal.ai (#1..#5) → HF Router / ZeroGPU (#1..#5) → Pollinations / OpenRouter / Gemini → Tavily / Google Web / Wikipedia Real Photos`,
            },
            {
              lane: "🎙️ Voice / TTS Key-Pool Flow",
              chain: "ElevenLabs Pool (#1 → #2 → #3 → #4 → #5 pre-flight char check) → Free Edge Indian Neural TTS → Google Indian TTS (gTTS)",
            },
            {
              lane: "🔎 News & Fact Search Flow",
              chain: "Google News 14d RSS + Tavily Pool (#1 → #2 → #3 → #4 → #5) → Free Google News RSS + Wikipedia Reference Fallback",
            },
            {
              lane: "🧠 AI Script & Vision Verification Flow",
              chain: "Active Provider Pool (#1..#5: Groq / Gemini / OpenRouter / OpenAI / Claude / Custom) → Cross-Provider Auto-Failover",
            },
          ].map((kb) => (
            <div
              key={kb.lane}
              style={{
                padding: "10px 12px",
                borderRadius: "10px",
                border: "1px dashed rgba(37, 99, 235, 0.35)",
                background: "rgba(37, 99, 235, 0.035)",
                fontSize: "0.78rem",
                lineHeight: 1.45,
              }}
            >
              <strong style={{ display: "block", marginBottom: "3px", fontSize: "0.8rem" }}>{kb.lane}</strong>
              <span className="muted">{kb.chain}</span>
            </div>
          ))}
        </div>
      </section>

      <form
        onSubmit={handleSave}
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 360px), 1fr))",
          gap: "16px",
          alignItems: "start",
        }}
      >
        <div style={cardBoxStyle}>
          <div>
            <span className="section-label">1. PIPELINE &amp; SPAN SWITCHES</span>
            <h3 style={{ margin: "2px 0 0", fontSize: "1.02rem" }}>What to Trace</h3>
          </div>
          <label className="check" style={{ margin: 0 }}>
            <input type="checkbox" checked={Boolean(cfg.enabled)} onChange={(e) => setField("enabled", e.target.checked)} />
            <span><strong>Master OpenTelemetry Tracing</strong> (Edge + Worker)</span>
          </label>
          <div style={twoColGrid}>
            <label className="check" style={{ margin: 0 }}>
              <input type="checkbox" disabled={!cfg.enabled} checked={Boolean(cfg.edge_enabled)} onChange={(e) => setField("edge_enabled", e.target.checked)} />
              <span>Supabase Edge API</span>
            </label>
            <label className="check" style={{ margin: 0 }}>
              <input type="checkbox" disabled={!cfg.enabled} checked={Boolean(cfg.worker_enabled)} onChange={(e) => setField("worker_enabled", e.target.checked)} />
              <span>Python Video Worker</span>
            </label>
          </div>
          <label
            className="check"
            style={{
              margin: 0,
              padding: "10px 12px",
              borderRadius: "10px",
              border: "1.5px solid rgba(15, 159, 110, 0.42)",
              background: "rgba(15, 159, 110, 0.06)",
            }}
          >
            <input
              type="checkbox"
              checked={cfg.mirror_worker_to_edge_service !== false}
              onChange={(e) => setField("mirror_worker_to_edge_service", e.target.checked)}
            />
            <span style={{ fontSize: "0.81rem" }}>
              <strong>Index Worker Spans under Active Edge Service in LogicMonitor</strong> (Routes <code>worker.*</code> spans under your indexed Edge service so LogicMonitor displays them without hitting service-registration caps)
            </span>
          </label>
          <div style={twoColGrid}>
            <label className="check" style={{ margin: 0, fontSize: "0.81rem" }}>
              <input type="checkbox" disabled={!cfg.enabled} checked={Boolean(cfg.capture_db_spans)} onChange={(e) => setField("capture_db_spans", e.target.checked)} />
              <span>Postgres DB Queries</span>
            </label>
            <label className="check" style={{ margin: 0, fontSize: "0.81rem" }}>
              <input type="checkbox" disabled={!cfg.enabled} checked={Boolean(cfg.capture_http_spans)} onChange={(e) => setField("capture_http_spans", e.target.checked)} />
              <span>External AI &amp; Social APIs</span>
            </label>
            <label className="check" style={{ margin: 0, fontSize: "0.81rem" }}>
              <input type="checkbox" disabled={!cfg.enabled} checked={Boolean(cfg.capture_ffmpeg_spans)} onChange={(e) => setField("capture_ffmpeg_spans", e.target.checked)} />
              <span>FFmpeg &amp; Neural TTS</span>
            </label>
            <label className="check" style={{ margin: 0, fontSize: "0.81rem" }}>
              <input type="checkbox" disabled={!cfg.enabled} checked={Boolean(cfg.capture_usage_spans)} onChange={(e) => setField("capture_usage_spans", e.target.checked)} />
              <span>Usage &amp; Fallback Spans</span>
            </label>
          </div>
          <div>
            <div style={{ fontSize: "0.81rem", fontWeight: 600, marginBottom: "5px" }}>Background Read-Poll Noise Filter</div>
            <select style={textInputStyle} disabled={!cfg.enabled} value={String(cfg.poll_sample_seconds)} onChange={(e) => setField("poll_sample_seconds", Number(e.target.value))}>
              <option value="-1">Mute background polls (Only trace real actions &amp; errors)</option>
              <option value="180">Sample 1 read poll every 3 minutes (Recommended)</option>
              <option value="60">Sample 1 read poll every 60 seconds</option>
              <option value="0">Trace every background poll</option>
            </select>
          </div>
        </div>

        <div style={cardBoxStyle}>
          <div>
            <span className="section-label">2. LOGICMONITOR PORTAL &amp; CREDENTIALS</span>
            <h3 style={{ margin: "2px 0 0", fontSize: "1.02rem" }}>Endpoint, Services &amp; Auth</h3>
          </div>
          <div style={twoColGrid}>
            <div>
              <div style={{ fontSize: "0.81rem", fontWeight: 600, marginBottom: "4px" }}>LogicMonitor Account</div>
              <input style={textInputStyle} value={cfg.account} onChange={(e) => setField("account", e.target.value)} placeholder="lmarshadkamal" />
            </div>
            <div>
              <div style={{ fontSize: "0.81rem", fontWeight: 600, marginBottom: "4px" }}>Auth Mode</div>
              <select style={textInputStyle} value={cfg.auth_mode} onChange={(e) => setField("auth_mode", e.target.value)}>
                <option value="bearer">Bearer Token</option>
                <option value="lmv1">LMv1 Access ID + Key</option>
              </select>
            </div>
          </div>
          <div>
            <div style={{ fontSize: "0.81rem", fontWeight: 600, marginBottom: "4px" }}>OTLP Endpoint Override (Optional)</div>
            <input style={textInputStyle} value={cfg.custom_endpoint} onChange={(e) => setField("custom_endpoint", e.target.value)} placeholder={computedEndpoint} />
          </div>
          {cfg.auth_mode === "bearer" ? (
            <div>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.81rem", fontWeight: 600, marginBottom: "4px" }}>
                <span>Bearer Token {resolved.has_bearer ? `(${resolved.bearer_hint || "Saved"})` : ""}</span>
                <button type="button" onClick={() => setShowSecrets((s) => !s)} style={{ border: "none", background: "transparent", color: "#2563eb", cursor: "pointer", fontSize: "0.75rem", fontWeight: 600 }}>
                  {showSecrets ? "Hide" : "Show"}
                </button>
              </div>
              <input
                style={textInputStyle}
                type={showSecrets ? "text" : "password"}
                value={creds.bearer_token}
                onChange={(e) => setCreds({ ...creds, bearer_token: e.target.value })}
                placeholder={resolved.has_bearer ? "Saved — paste only if replacing" : "Paste LogicMonitor Bearer Token…"}
              />
            </div>
          ) : (
            <div style={twoColGrid}>
              <input style={textInputStyle} value={creds.access_id} onChange={(e) => setCreds({ ...creds, access_id: e.target.value })} placeholder="LMv1 Access ID" />
              <input style={textInputStyle} type={showSecrets ? "text" : "password"} value={creds.access_key} onChange={(e) => setCreds({ ...creds, access_key: e.target.value })} placeholder="LMv1 Access Key" />
            </div>
          )}
          <div style={twoColGrid}>
            <div>
              <div style={{ fontSize: "0.81rem", fontWeight: 600, marginBottom: "4px" }}>Service Namespace</div>
              <input style={textInputStyle} value={cfg.service_namespace} onChange={(e) => setField("service_namespace", e.target.value)} />
            </div>
            <div>
              <div style={{ fontSize: "0.81rem", fontWeight: 600, marginBottom: "4px" }}>Environment</div>
              <input style={textInputStyle} value={cfg.environment} onChange={(e) => setField("environment", e.target.value)} />
            </div>
            <div>
              <div style={{ fontSize: "0.81rem", fontWeight: 600, marginBottom: "4px" }}>Edge Service Name</div>
              <input style={textInputStyle} value={cfg.edge_service_name} onChange={(e) => setField("edge_service_name", e.target.value)} />
            </div>
            <div>
              <div style={{ fontSize: "0.81rem", fontWeight: 600, marginBottom: "4px" }}>Worker Logical Name</div>
              <input style={textInputStyle} value={cfg.worker_service_name} onChange={(e) => setField("worker_service_name", e.target.value)} />
            </div>
          </div>
          <label className="check" style={{ margin: 0, fontSize: "0.8rem" }}>
            <input type="checkbox" checked={syncSecrets} onChange={(e) => setSyncSecrets(e.target.checked)} />
            <span>Sync credentials to Studio Vault, Supabase Edge &amp; GitHub Actions Secrets</span>
          </label>
          <button type="submit" className="primary wide" disabled={Boolean(busyAction)}>
            {busyAction === "save" ? "Saving & Syncing…" : "Save Traces & APM Configuration"}
          </button>
        </div>
      </form>

      <section style={cardBoxStyle}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "10px" }}>
          <div>
            <span className="section-label">3. LIVE OTLP EXPORT RECEIPTS (FULL 32-HEX TRACE ID · CLICK ROW FOR SPAN BREAKDOWN)</span>
            <h3 style={{ margin: "2px 0 0", fontSize: "1.02rem" }}>
              Recent Exported Trace Batches ({filteredLog.length} of {exportLog.length})
            </h3>
          </div>
          {exportLog.length > 0 && (
            <button type="button" className="secondary compact-btn" disabled={busyAction === "clear_log"} onClick={handleClearLog}>
              Clear Log
            </button>
          )}
        </div>

        {filteredLog.length > 0 ? (
          <div className="table-scroll" style={{ maxHeight: "460px", overflowY: "auto" }}>
            <table className="lm-table">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Node / Service</th>
                  <th>Operation</th>
                  <th>Spans</th>
                  <th>LM Status</th>
                  <th style={{ minWidth: "320px" }}>Full Trace ID (32-hex)</th>
                </tr>
              </thead>
              <tbody>
                {filteredLog.flatMap((row, idx) => {
                  const isW = isWorkerRow(row);
                  const fullTid = String(row.trace_id || "").trim();
                  const rowKey = `${fullTid || idx}-${row.at || idx}`;
                  const isOpen = expandedRowKey === rowKey;
                  const breakdown = Array.isArray(row.span_breakdown) ? row.span_breakdown : [];

                  const mainRow = (
                    <tr
                      key={rowKey}
                      style={{ cursor: breakdown.length ? "pointer" : "default" }}
                      onClick={() => breakdown.length && setExpandedRowKey(isOpen ? "" : rowKey)}
                    >
                      <td style={{ whiteSpace: "nowrap", fontSize: "0.79rem" }}>
                        {row.at && formatDate ? formatDate(row.at) : row.at || "—"}
                      </td>
                      <td>
                        <span style={badgePill(isW ? "ok" : "info")}>
                          {isW ? "⚙ " : "⚡ "}
                          {row.service || (isW ? cfg.worker_service_name : cfg.edge_service_name)}
                        </span>
                        {row.lm_service && row.lm_service !== row.service && (
                          <small className="muted" style={{ display: "block", fontSize: "0.7rem", marginTop: "2px" }}>
                            LM Index: {row.lm_service}
                          </small>
                        )}
                      </td>
                      <td style={{ fontWeight: 600, fontSize: "0.82rem" }}>
                        {breakdown.length > 0 ? (isOpen ? "▾ " : "▸ ") : ""}
                        {row.operation || "—"}
                      </td>
                      <td style={{ fontWeight: 700 }}>{row.spans ?? "—"}</td>
                      <td>
                        {row.ok ? (
                          <span style={badgePill("ok")}>✓ HTTP {row.status || 200}</span>
                        ) : (
                          <span style={badgePill("err")} title={row.error || ""}>
                            ✕ {String(row.error || `HTTP ${row.status || "Error"}`).slice(0, 48)}
                          </span>
                        )}
                      </td>
                      <td onClick={(e) => e.stopPropagation()}>
                        {fullTid ? (
                          <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                            <code
                              style={{
                                fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
                                fontSize: "0.76rem",
                                padding: "4px 8px",
                                borderRadius: "6px",
                                background: "var(--surface-subtle, #f1f5f9)",
                                border: "1px solid var(--line, #dbe3f0)",
                                wordBreak: "break-all",
                                whiteSpace: "normal",
                                userSelect: "all",
                              }}
                            >
                              {fullTid}
                            </code>
                            <button
                              type="button"
                              className="secondary compact-btn"
                              style={{ padding: "3px 8px", fontSize: "0.73rem", flexShrink: 0 }}
                              onClick={() => {
                                navigator.clipboard?.writeText(fullTid);
                                notify?.(`Copied full Trace ID: ${fullTid}`);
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

                  if (!isOpen || !breakdown.length) return [mainRow];

                  const detailRow = (
                    <tr key={`${rowKey}-detail`} style={{ background: "var(--surface-subtle, #f8fafc)" }}>
                      <td colSpan={6} style={{ padding: "10px 14px" }}>
                        <div style={{ fontSize: "0.78rem", display: "grid", gap: "5px" }}>
                          <strong>Exported Span Waterfall ({breakdown.length} shown · Full Trace ID: {fullTid})</strong>
                          {breakdown.map((sp, sIdx) => (
                            <div
                              key={`${sp.span_id || sIdx}`}
                              style={{
                                display: "flex",
                                justifyContent: "space-between",
                                gap: "10px",
                                padding: "4px 8px",
                                borderRadius: "6px",
                                background: "var(--surface, #fff)",
                                border: "1px solid var(--line, #e2e8f0)",
                              }}
                            >
                              <span>
                                {sp.parent_id ? "↳ " : "● "}
                                <strong>{sp.name}</strong>{" "}
                                <small className="muted">(span: {sp.span_id})</small>
                              </span>
                              <span style={{ fontWeight: 600 }}>{sp.duration_ms} ms</span>
                            </div>
                          ))}
                        </div>
                      </td>
                    </tr>
                  );
                  return [mainRow, detailRow];
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="muted" style={{ margin: 0, fontSize: "0.84rem" }}>
            No trace batches match your current filters.
          </p>
        )}
      </section>
    </div>
  );
}
