"""
Deep Auto-Instrumenting OpenTelemetry OTLP/HTTP Exporter for LogicMonitor (`/rest/api/v1/traces`) — v29.
- Emits `worker.generate_video` and `worker.upload_job` as true Service Root Spans (`kind=2`, no stale `parentSpanId`)
  with OTel `links` back to the triggering Edge `traceId`, so `arshad-studio-worker` ALWAYS appears in LogicMonitor's
  `Traces > Spans (Root Spans)` AND `Services` tree!
- Flushes the complete worker span tree atomically on root exit so all child spans stay attached in one Timeline waterfall.
- Auto-instruments:
    * `requests.Session.request`
    * `urllib.request.urlopen`
    * `httpx.Client.send` & `httpx.AsyncClient.send` (Groq/OpenAI/Anthropic/Gemini Python SDKs)
    * `edge_tts.Communicate.save` (async Neural TTS) & `gtts.gTTS.save`
    * `subprocess.run` & `subprocess.Popen` (all FFmpeg / ffprobe calls, including `check_call` & `check_output`)
    * `db.add_usage` & `db.set_progress`
    * Key internal functions inside `app.research` and `app.media`!
"""
import atexit
import base64
import functools
import hashlib
import hmac
import inspect
import json
import os
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from contextlib import contextmanager
from typing import Any, Dict, List, Optional

_RAW_URLOPEN = urllib.request.urlopen


def _now_ns() -> int:
    return int(time.time() * 1_000_000_000)


def _gen_trace_id() -> str:
    return uuid.uuid4().hex


def _gen_span_id() -> str:
    return os.urandom(8).hex()


def parse_traceparent(tp: Optional[str]) -> tuple[str, str]:
    raw = str(tp or "").strip().lower()
    parts = raw.split("-")
    if len(parts) >= 3 and len(parts[1]) == 32 and len(parts[2]) == 16:
        return parts[1], parts[2]
    return "", ""


_VAULT_CACHE: Dict[str, Any] = {"ts": 0.0, "keys": {}}
_UI_CFG_CACHE: Dict[str, Any] = {"ts": 0.0, "cfg": {}}


def _read_ui_tracing_config() -> Dict[str, Any]:
    now = time.time()
    if now - _UI_CFG_CACHE["ts"] < 45.0 and _UI_CFG_CACHE["cfg"]:
        return _UI_CFG_CACHE["cfg"]
    defaults: Dict[str, Any] = {
        "enabled": True,
        "worker_enabled": True,
        "account": "",
        "custom_endpoint": "",
        "auth_mode": "bearer",
        "service_namespace": "arshad-media-studio",
        "worker_service_name": "arshad-studio-worker",
        "environment": "production",
        "capture_http_spans": True,
        "capture_ffmpeg_spans": True,
        "capture_usage_spans": True,
    }
    try:
        from . import db as studio_db
        try:
            raw = studio_db.get_state("lm_tracing_config", "{}") or "{}"
        except TypeError:
            raw = studio_db.get_state("lm_tracing_config") or "{}"
        parsed = json.loads(raw) if isinstance(raw, str) else (raw if isinstance(raw, dict) else {})
        if isinstance(parsed, dict):
            merged = {**defaults, **parsed}
            _UI_CFG_CACHE["ts"] = now
            _UI_CFG_CACHE["cfg"] = merged
            return merged
    except Exception:
        pass
    return defaults


def _is_flag_enabled(flag_name: str, default: bool = True) -> bool:
    cfg = _read_ui_tracing_config()
    if not cfg.get("enabled", True) or not cfg.get("worker_enabled", True):
        return False
    return bool(cfg.get(flag_name, default))


def _read_vault_keys() -> Dict[str, str]:
    now = time.time()
    if now - _VAULT_CACHE["ts"] < 60.0 and _VAULT_CACHE["keys"]:
        return _VAULT_CACHE["keys"]
    try:
        from . import db as studio_db
        try:
            raw = studio_db.get_state("admin_provider_keys", "{}") or "{}"
        except TypeError:
            raw = studio_db.get_state("admin_provider_keys") or "{}"
        parsed = json.loads(raw) if isinstance(raw, str) else (raw if isinstance(raw, dict) else {})
        if isinstance(parsed, dict):
            clean = {str(k).strip().upper(): str(v).strip() for k, v in parsed.items() if v}
            _VAULT_CACHE["ts"] = now
            _VAULT_CACHE["keys"] = clean
            return clean
    except Exception as exc:
        print(f"[otel-lm] Vault read note: {exc}")
    return _VAULT_CACHE["keys"]


def _pick_key(vault: Dict[str, str], candidates: List[str]) -> str:
    for k in candidates:
        ku = k.upper()
        ev = (os.getenv(ku) or os.getenv(k) or "").strip()
        if ev:
            return ev
        vv = str(vault.get(ku) or "").strip()
        if vv:
            return vv
    return ""


def _normalize_lm_traces_endpoint(raw_endpoint: str, raw_account: str) -> str:
    ep = str(raw_endpoint or "").strip().rstrip("/")
    acc = str(raw_account or "").strip()
    if acc:
        acc = acc.replace("https://", "").replace("http://", "").split("/")[0].strip()
        if acc.endswith(".logicmonitor.com"):
            acc = acc[: -len(".logicmonitor.com")].strip()

    if ep:
        if not ep.startswith(("http://", "https://")):
            ep = f"https://{ep}"
        if "<" in ep and acc:
            ep = (
                ep.replace("<company>", acc)
                .replace("<account>", acc)
                .replace("<YOUR_PORTAL>", acc)
                .replace("<portal>", acc)
            )
        if ep.endswith(".logicmonitor.com"):
            ep = f"{ep}/rest/api/v1/traces"
        elif ep.endswith(".logicmonitor.com/rest"):
            ep = f"{ep}/api/v1/traces"
        elif ep.endswith(".logicmonitor.com/rest/api"):
            ep = f"{ep}/v1/traces"
        elif "/v1/traces" in ep and "/rest/api/v1/traces" not in ep and ".logicmonitor.com" in ep:
            host_part = ep.split(".logicmonitor.com")[0] + ".logicmonitor.com"
            ep = f"{host_part}/rest/api/v1/traces"
        return ep

    if acc:
        return f"https://{acc}.logicmonitor.com/rest/api/v1/traces"
    return ""


def _resolve_lm_config() -> Dict[str, Any]:
    vault = _read_vault_keys()
    ui_cfg = _read_ui_tracing_config()
    raw_ep = str(ui_cfg.get("custom_endpoint") or "").strip() or _pick_key(
        vault,
        [
            "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT",
            "OTEL_EXPORTER_OTLP_ENDPOINT",
            "LOGICMONITOR_OTLP_ENDPOINT",
            "LOGICMONITOR_ENDPOINT",
            "LM_OTLP_ENDPOINT",
            "LM_ENDPOINT",
            "LMENDPOINT",
            "ENDPOINT",
        ],
    )
    raw_acc = str(ui_cfg.get("account") or "").strip() or _pick_key(
        vault,
        [
            "LOGICMONITOR_ACCOUNT",
            "LM_ACCOUNT",
            "LMACCOUNT",
            "LM_COMPANY",
            "LOGICMONITOR_COMPANY",
        ],
    )
    bearer = _pick_key(
        vault,
        [
            "LOGICMONITOR_BEARER_TOKEN",
            "LM_BEARER_TOKEN",
            "LMBEARERTOKEN",
            "LOGICMONITOR_BEARER",
            "LM_BEARER",
            "LMBEARER",
            "LM_API_TOKEN",
            "BEARER",
        ],
    )
    if bearer.lower().startswith("bearer "):
        bearer = bearer[7:].strip()

    access_id = _pick_key(vault, ["LOGICMONITOR_ACCESS_ID", "LM_ACCESS_ID", "LMACCESSID"])
    access_key = _pick_key(vault, ["LOGICMONITOR_ACCESS_KEY", "LM_ACCESS_KEY", "LMACCESSKEY"])
    endpoint = _normalize_lm_traces_endpoint(raw_ep, raw_acc)

    service_name = (
        str(ui_cfg.get("worker_service_name") or "").strip()
        or os.getenv("OTEL_SERVICE_NAME")
        or "arshad-studio-worker"
    ).strip()
    service_ns = (
        str(ui_cfg.get("service_namespace") or "").strip()
        or os.getenv("OTEL_SERVICE_NAMESPACE")
        or "arshad-media-studio"
    ).strip()
    env_name = (
        str(ui_cfg.get("environment") or "").strip()
        or os.getenv("DEPLOYMENT_ENVIRONMENT")
        or "production"
    ).strip()

    return {
        "enabled": bool(ui_cfg.get("enabled", True) and ui_cfg.get("worker_enabled", True)),
        "auth_mode": str(ui_cfg.get("auth_mode") or "bearer"),
        "endpoint": endpoint,
        "account": raw_acc,
        "bearer": bearer,
        "access_id": access_id,
        "access_key": access_key,
        "service_name": service_name,
        "service_namespace": service_ns,
        "environment": env_name,
    }


def _build_lmv1_auth_header(access_id: str, access_key: str, method: str, resource_path: str, body_str: str) -> str:
    epoch_ms = str(int(time.time() * 1000))
    request_vars = f"{method.upper()}{epoch_ms}{body_str}{resource_path}"
    digest_hex = hmac.new(access_key.encode("utf-8"), request_vars.encode("utf-8"), hashlib.sha256).hexdigest()
    sig_b64 = base64.b64encode(digest_hex.encode("utf-8")).decode("utf-8")
    return f"LMv1 {access_id}:{sig_b64}:{epoch_ms}"


def _to_otlp_attr(key: str, val: Any) -> Dict[str, Any]:
    if isinstance(val, bool):
        return {"key": key, "value": {"boolValue": val}}
    if isinstance(val, int) and not isinstance(val, bool):
        return {"key": key, "value": {"intValue": str(val)}}
    if isinstance(val, float):
        return {"key": key, "value": {"doubleValue": val}}
    return {"key": key, "value": {"stringValue": str(val)[:500]}}


def classify_outbound_http(method: str, url: str) -> tuple[str, str]:
    """Turn external API URLs into readable APM Operation names in LogicMonitor."""
    try:
        parsed = urllib.parse.urlsplit(str(url))
        host = (parsed.hostname or "").lower()
        path = parsed.path or "/"
    except Exception:
        return f"http.{method.lower()}", "external"

    if "logicmonitor.com" in host and "/traces" in path:
        return "__skip__", "logicmonitor"
    if "api.groq.com" in host:
        return "llm.groq.chat_completions", "groq"
    if "generativelanguage.googleapis.com" in host:
        op = "video.gemini_veo" if "veo" in path.lower() else "llm.gemini.generate_content"
        return op, "gemini"
    if "openrouter.ai" in host:
        return "llm.openrouter.chat_completions", "openrouter"
    if "api.openai.com" in host:
        return "llm.openai.chat_completions", "openai"
    if "api.anthropic.com" in host:
        return "llm.anthropic.messages", "anthropic"
    if "api.tavily.com" in host:
        return "search.tavily", "tavily"
    if "news.google.com" in host:
        return "search.google_news_rss", "google_news"
    if "api.cloudflare.com" in host and "/ai/run/" in path:
        model_slug = path.split("/ai/run/", 1)[-1].split("/")[-1][:32]
        return f"image.cloudflare_ai.{model_slug or 'flux'}", "cloudflare_workers_ai"
    if "pollinations.ai" in host:
        return "image.pollinations_flux", "pollinations"
    if "fal.run" in host or "fal.ai" in host:
        return "media.fal_ai", "fal_ai"
    if "huggingface.co" in host or "hf.space" in host:
        return "media.huggingface", "huggingface"
    if "api.elevenlabs.io" in host:
        return "tts.elevenlabs.synthesize", "elevenlabs"
    if "speech.platform.bing.com" in host or "tts.speech.microsoft.com" in host:
        return "tts.microsoft_neural", "edge_tts"
    if "translate.google" in host:
        return "nlp.google_translate", "google_translate"
    if "api.pexels.com" in host or "images.pexels.com" in host or "videos.pexels.com" in host:
        return "stock.pexels", "pexels"
    if "pixabay.com" in host:
        return "stock.pixabay", "pixabay"
    if "api.unsplash.com" in host or "images.unsplash.com" in host:
        return "stock.unsplash", "unsplash"
    if "api.cloudinary.com" in host or "res.cloudinary.com" in host:
        op = "storage.cloudinary.upload" if "upload" in path else "storage.cloudinary.api"
        return op, "cloudinary"
    if "api.telegram.org" in host:
        tg_method = path.rstrip("/").split("/")[-1]
        if tg_method.startswith("bot"):
            tg_method = "call"
        return f"notify.telegram.{tg_method}", "telegram"
    if "graph.facebook.com" in host or "graph.instagram.com" in host:
        return "social.meta_graph", "meta_graph"
    if "googleapis.com" in host and "youtube" in path:
        return "publish.youtube.api", "youtube"
    if "oauth2.googleapis.com" in host:
        return "auth.google_oauth_refresh", "google_oauth"
    if "supabase.co" in host:
        tbl = path.rstrip("/").split("/")[-1][:28]
        return f"db.supabase.{method.lower()}.{tbl or 'rpc'}", "supabase"
    short_host = host.replace("www.", "").split(".")[0] or "http"
    return f"http.{short_host}.{method.lower()}", short_host


class LogicMonitorTracer:
    def __init__(self):
        self._lock = threading.Lock()
        self._spans: List[Dict[str, Any]] = []
        self._local = threading.local()
        self._root_trace_id: str = ""
        self._root_span_id: str = ""
        self._in_export = threading.local()

    def _stack(self) -> List[Dict[str, str]]:
        if not hasattr(self._local, "stack"):
            self._local.stack = []
        return self._local.stack

    def current_context(self) -> tuple[str, str]:
        st = self._stack()
        if st:
            return st[-1]["trace_id"], st[-1]["span_id"]
        if self._root_trace_id:
            return self._root_trace_id, self._root_span_id
        return "", ""

    @contextmanager
    def start_span(
        self,
        name: str,
        attributes: Optional[Dict[str, Any]] = None,
        kind: int = 1,
        traceparent: Optional[str] = None,
        is_root: bool = False,
    ):
        if getattr(self._in_export, "active", False):
            class _Noop:
                def set_attribute(self, k: str, v: Any): pass
                def add_event(self, n: str, a: Any = None): pass
                def record_exception(self, e: BaseException): pass
            yield _Noop()
            return

        ext_tid, ext_sid = parse_traceparent(traceparent)
        cur_tid, cur_sid = self.current_context()
        span_id = _gen_span_id()
        start_ns = _now_ns()

        span_attrs: Dict[str, Any] = dict(attributes or {})

        if is_root:
            # Emit a true Service Root Span (no parentSpanId) using the exact OTLP JSON schema accepted by LogicMonitor!
            trace_id = _gen_trace_id()
            parent_span_id = ""
            self._root_trace_id = trace_id
            self._root_span_id = span_id
            if ext_tid:
                span_attrs["studio.trigger_edge_trace_id"] = ext_tid
            if ext_sid:
                span_attrs["studio.trigger_edge_span_id"] = ext_sid
            if os.getenv("GITHUB_RUN_ID"):
                span_attrs["github.run_id"] = str(os.getenv("GITHUB_RUN_ID"))
            if os.getenv("GITHUB_RUN_NUMBER"):
                span_attrs["github.run_number"] = str(os.getenv("GITHUB_RUN_NUMBER"))
        else:
            trace_id = cur_tid or ext_tid or _gen_trace_id()
            parent_span_id = cur_sid or ext_sid or ""
            if not self._root_trace_id:
                self._root_trace_id = trace_id

        status: Dict[str, Any] = {"code": 1}

        class SpanHandle:
            def set_attribute(self, k: str, v: Any):
                if v is not None:
                    span_attrs[k] = v

            def add_event(self, ev_name: str, ev_attrs: Optional[Dict[str, Any]] = None):
                if ev_attrs:
                    for ek, ev in ev_attrs.items():
                        if ev is not None:
                            span_attrs[f"event.{ev_name}.{ek}"] = ev

            def record_exception(self, exc: BaseException):
                nonlocal status
                err_txt = str(exc)[:300]
                status = {"code": 2, "message": err_txt}
                span_attrs["exception.type"] = type(exc).__name__
                span_attrs["exception.message"] = err_txt

        handle = SpanHandle()
        self._stack().append({"trace_id": trace_id, "span_id": span_id})
        try:
            yield handle
        except BaseException as exc:
            handle.record_exception(exc)
            raise
        finally:
            self._stack().pop()
            end_ns = max(_now_ns(), start_ns + 1_000_000)
            if is_root:
                with self._lock:
                    span_attrs["studio.worker_child_spans"] = len(self._spans)
            span_obj: Dict[str, Any] = {
                "traceId": trace_id,
                "spanId": span_id,
                "name": name,
                "kind": kind,
                "startTimeUnixNano": str(start_ns),
                "endTimeUnixNano": str(end_ns),
                "attributes": [_to_otlp_attr(k, v) for k, v in span_attrs.items() if v is not None],
                "status": status,
            }
            if parent_span_id:
                span_obj["parentSpanId"] = parent_span_id

            with self._lock:
                if is_root:
                    self._spans.insert(0, span_obj)
                else:
                    self._spans.append(span_obj)
                should_flush = is_root or (not self._stack() and not self._root_span_id) or len(self._spans) >= 80

            if should_flush:
                self.flush()
                if is_root:
                    self._root_trace_id = ""
                    self._root_span_id = ""

    def _record_export_diag(self, info: Dict[str, Any]):
        try:
            from . import db as studio_db
            now_iso = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
            info_with_ts = {**info, "source": "worker", "at": now_iso}
            studio_db.set_state("lm_worker_last_export", json.dumps(info_with_ts))
            try:
                raw_log = studio_db.get_state("lm_trace_export_log", "[]") or "[]"
            except TypeError:
                raw_log = studio_db.get_state("lm_trace_export_log") or "[]"
            parsed_log = json.loads(raw_log) if isinstance(raw_log, str) else []
            if not isinstance(parsed_log, list):
                parsed_log = []
            next_log = [info_with_ts, *parsed_log][:30]
            studio_db.set_state("lm_trace_export_log", json.dumps(next_log))
        except Exception:
            pass

    def flush(self, timeout_sec: float = 10.0) -> bool:
        if getattr(self._in_export, "active", False):
            return True
        with self._lock:
            if not self._spans:
                return True
            batch = self._spans[:]
            self._spans.clear()

        self._in_export.active = True
        cfg: Dict[str, str] = {}
        try:
            cfg = _resolve_lm_config()
            if not cfg.get("enabled", True):
                print("[otel-lm] Worker tracing paused via Studio -> Traces & APM UI.")
                return True
            root_op = str(batch[0].get("name") or "worker.span")
            tid_sample = str(batch[0].get("traceId") or "")
            if not cfg.get("endpoint") or (not cfg.get("bearer") and not (cfg.get("access_id") and cfg.get("access_key"))):
                msg = "Missing LOGICMONITOR_ACCOUNT / OTEL_EXPORTER_OTLP_TRACES_ENDPOINT or LOGICMONITOR_BEARER_TOKEN in GitHub Secrets & Studio Vault."
                print(f"[otel-lm] WARNING: Worker trace NOT exported — {msg}")
                self._record_export_diag({
                    "ok": False,
                    "service": cfg.get("service_name") or "arshad-studio-worker",
                    "operation": root_op,
                    "spans": len(batch),
                    "trace_id": tid_sample,
                    "error": msg,
                })
                return False

            svc_name = cfg["service_name"]
            if svc_name == "arshad-studio-upload-worker":
                svc_name = "arshad-studio-worker"

            resource_attrs = [
                _to_otlp_attr("service.name", svc_name),
                _to_otlp_attr("service.namespace", cfg["service_namespace"]),
                _to_otlp_attr("host.name", f"{cfg['service_namespace']}-github-runner"),
                _to_otlp_attr("cloud.provider", "github-actions"),
                _to_otlp_attr("deployment.environment", cfg["environment"]),
                _to_otlp_attr("telemetry.sdk.name", "arshad-studio-otel-lm"),
                _to_otlp_attr("telemetry.sdk.language", "python"),
            ]
            if os.getenv("GITHUB_RUN_ID"):
                resource_attrs.append(_to_otlp_attr("github.run_id", str(os.getenv("GITHUB_RUN_ID"))))

            # Export in chunks of 45 spans so large 90+ span renders never exceed OTLP HTTP body limits
            chunk_size = 45
            total_sent = 0
            last_status = 0
            for idx in range(0, len(batch), chunk_size):
                sub_batch = batch[idx : idx + chunk_size]
                payload = {
                    "resourceSpans": [
                        {
                            "resource": {"attributes": resource_attrs},
                            "scopeSpans": [
                                {
                                    "scope": {"name": "arshad.media.studio.worker", "version": "3.0.0"},
                                    "spans": sub_batch,
                                }
                            ],
                        }
                    ]
                }
                body_str = json.dumps(payload, separators=(",", ":"))
                headers = {
                    "Content-Type": "application/json",
                    "User-Agent": "ArshadMediaStudio-OTel/3.0",
                }
                if cfg.get("auth_mode") == "lmv1" and cfg.get("access_id") and cfg.get("access_key"):
                    res_path = "/api/v1/traces"
                    if "/rest/" in cfg["endpoint"]:
                        res_path = "/" + cfg["endpoint"].split("/rest/", 1)[1]
                    headers["Authorization"] = _build_lmv1_auth_header(
                        cfg["access_id"], cfg["access_key"], "POST", res_path, body_str
                    )
                elif cfg["bearer"]:
                    headers["Authorization"] = f"Bearer {cfg['bearer']}"
                else:
                    res_path = "/api/v1/traces"
                    if "/rest/" in cfg["endpoint"]:
                        res_path = "/" + cfg["endpoint"].split("/rest/", 1)[1]
                    headers["Authorization"] = _build_lmv1_auth_header(
                        cfg["access_id"], cfg["access_key"], "POST", res_path, body_str
                    )

                attempt_err = ""
                sent_ok = False
                for attempt in range(3):
                    try:
                        req = urllib.request.Request(
                            cfg["endpoint"],
                            data=body_str.encode("utf-8"),
                            headers=headers,
                            method="POST",
                        )
                        with _RAW_URLOPEN(req, timeout=timeout_sec) as resp:
                            last_status = int(resp.status)
                            if 200 <= last_status < 300:
                                sent_ok = True
                                total_sent += len(sub_batch)
                                break
                            attempt_err = f"HTTP {last_status}"
                    except urllib.error.HTTPError as he:
                        last_status = int(he.code)
                        err_body = ""
                        try:
                            err_body = he.read().decode("utf-8", errors="ignore")[:220]
                        except Exception:
                            pass
                        attempt_err = f"HTTP {he.code}: {err_body}"
                        if he.code in {429, 500, 502, 503, 504} and attempt < 2:
                            time.sleep(1.1 * (attempt + 1))
                            continue
                        break
                    except Exception as net_exc:
                        attempt_err = str(net_exc)[:220]
                        if attempt < 2:
                            time.sleep(1.0 * (attempt + 1))
                            continue
                        break

                if not sent_ok:
                    print(f"[otel-lm] ERROR exporting worker spans to {cfg['endpoint']}: {attempt_err}")
                    self._record_export_diag({
                        "ok": False,
                        "status": last_status,
                        "service": svc_name,
                        "operation": root_op,
                        "spans": len(batch),
                        "trace_id": tid_sample,
                        "endpoint": cfg["endpoint"],
                        "error": attempt_err,
                    })
                    return False

            print(
                f"[otel-lm] Exported {total_sent} worker span(s) to LogicMonitor "
                f"(HTTP {last_status} -> {cfg['endpoint']}, service={svc_name}, op={root_op}, traceId={tid_sample})."
            )
            self._record_export_diag({
                "ok": True,
                "status": last_status,
                "service": svc_name,
                "operation": root_op,
                "spans": total_sent,
                "trace_id": tid_sample,
                "endpoint": cfg["endpoint"],
            })
            return True
        except Exception as exc:
            err_s = str(exc)[:240]
            print(f"[otel-lm] Worker trace export warning: {err_s}")
            self._record_export_diag({
                "ok": False,
                "service": cfg.get("service_name") or "arshad-studio-worker",
                "spans": len(batch),
                "error": err_s,
            })
            return False
        finally:
            self._in_export.active = False


tracer = LogicMonitorTracer()
_HOOKS_INSTALLED = False


def _classify_ffmpeg_cmd(cmd_list: List[str]) -> tuple[str, str]:
    exe = os.path.basename(cmd_list[0]).lower() if cmd_list else ""
    if exe not in {"ffmpeg", "ffprobe", "edge-tts", "espeak-ng"}:
        return "", exe
    target = os.path.basename(cmd_list[-1])[:80] if cmd_list else ""
    if exe == "ffmpeg":
        tail = " ".join(cmd_list[-8:]).lower()
        full = " ".join(cmd_list).lower()
        if "subtitles=" in full or ".ass" in full or ".srt" in full:
            return "ffmpeg.burn_subtitles_and_encode", target
        if "zoompan" in full or "xfade" in full:
            return "ffmpeg.render_scene_motion", target
        if ".mp4" in tail:
            return "ffmpeg.encode_mp4", target
        if any(ext in tail for ext in (".mp3", ".wav", ".m4a", ".aac", ".ogg")):
            return "ffmpeg.process_audio", target
        if any(ext in tail for ext in (".jpg", ".jpeg", ".png", ".webp")):
            return "ffmpeg.extract_thumbnail", target
        return "ffmpeg.transform", target
    if exe == "ffprobe":
        return "ffprobe.inspect_media", target
    if exe == "edge-tts":
        return "tts.edge_neural_cli", target
    return f"proc.{exe}", target


def wrap_module_functions(mod: Any, prefix: str, keywords: tuple[str, ...]):
    """Automatically wrap matching helper functions inside `research.py` and `media.py` in spans!"""
    if mod is None:
        return
    for attr_name in dir(mod):
        if attr_name.startswith("__"):
            continue
        low = attr_name.lower()
        if not any(kw in low for kw in keywords):
            continue
        fn = getattr(mod, attr_name, None)
        if not callable(fn) or inspect.isclass(fn) or getattr(fn, "__otel_wrapped__", False):
            continue
        if getattr(fn, "__module__", "") != getattr(mod, "__name__", ""):
            continue

        span_label = f"{prefix}.{attr_name.lstrip('_')}"

        if inspect.iscoroutinefunction(fn):
            @functools.wraps(fn)
            async def _async_wrapper(*args, __fn=fn, __lbl=span_label, **kwargs):
                tid, _ = tracer.current_context()
                if not tid:
                    return await __fn(*args, **kwargs)
                with tracer.start_span(__lbl, kind=1):
                    return await __fn(*args, **kwargs)

            _async_wrapper.__otel_wrapped__ = True  # type: ignore
            try:
                setattr(mod, attr_name, _async_wrapper)
            except Exception:
                pass
        else:
            @functools.wraps(fn)
            def _sync_wrapper(*args, __fn=fn, __lbl=span_label, **kwargs):
                tid, _ = tracer.current_context()
                if not tid:
                    return __fn(*args, **kwargs)
                with tracer.start_span(__lbl, kind=1):
                    return __fn(*args, **kwargs)

            _sync_wrapper.__otel_wrapped__ = True  # type: ignore
            try:
                setattr(mod, attr_name, _sync_wrapper)
            except Exception:
                pass


def install_auto_instrumentation():
    """Automatically trace requests, urllib, httpx (sync+async), edge_tts, gTTS, ffmpeg (run+Popen), db, and research/media stages!"""
    global _HOOKS_INSTALLED
    if _HOOKS_INSTALLED:
        return
    _HOOKS_INSTALLED = True

    # 1. Hook `requests.Session.request`
    try:
        import requests

        _orig_req = requests.Session.request

        def _traced_session_request(self, method, url, *args, **kwargs):
            tid, _ = tracer.current_context()
            if not tid or not _is_flag_enabled("capture_http_spans", True):
                return _orig_req(self, method, url, *args, **kwargs)
            op_name, peer = classify_outbound_http(str(method or "GET"), str(url or ""))
            if op_name == "__skip__":
                return _orig_req(self, method, url, *args, **kwargs)
            clean_url = str(url or "").split("?")[0][:180]
            with tracer.start_span(
                op_name,
                attributes={
                    "http.method": str(method or "GET").upper(),
                    "http.url": clean_url,
                    "peer.service": peer,
                },
                kind=3,
            ) as sp:
                jb = kwargs.get("json")
                if isinstance(jb, dict):
                    mdl = jb.get("model") or jb.get("model_id")
                    if mdl:
                        sp.set_attribute("ai.model", str(mdl)[:80])
                resp = _orig_req(self, method, url, *args, **kwargs)
                sp.set_attribute("http.status_code", int(getattr(resp, "status_code", 0)))
                return resp

        requests.Session.request = _traced_session_request
    except Exception:
        pass

    # 2. Hook `urllib.request.urlopen`
    def _traced_urlopen(url_or_req, *args, **kwargs):
        if getattr(tracer._in_export, "active", False):
            return _RAW_URLOPEN(url_or_req, *args, **kwargs)
        tid, _ = tracer.current_context()
        if not tid or not _is_flag_enabled("capture_http_spans", True):
            return _RAW_URLOPEN(url_or_req, *args, **kwargs)
        if isinstance(url_or_req, urllib.request.Request):
            raw_u = url_or_req.full_url
            meth = url_or_req.get_method()
        else:
            raw_u = str(url_or_req)
            meth = "POST" if (args and args[0] is not None) or kwargs.get("data") is not None else "GET"
        op_name, peer = classify_outbound_http(meth, raw_u)
        if op_name == "__skip__":
            return _RAW_URLOPEN(url_or_req, *args, **kwargs)
        with tracer.start_span(
            op_name,
            attributes={"http.method": meth, "http.url": raw_u.split("?")[0][:180], "peer.service": peer},
            kind=3,
        ) as sp:
            resp = _RAW_URLOPEN(url_or_req, *args, **kwargs)
            code = getattr(resp, "status", None) or getattr(resp, "code", 200)
            sp.set_attribute("http.status_code", int(code or 200))
            return resp

    urllib.request.urlopen = _traced_urlopen

    # 3. Hook `httpx.Client.send` AND `httpx.AsyncClient.send` (used by Groq / OpenAI / Anthropic / Gemini SDKs!)
    try:
        import httpx

        _orig_httpx_send = httpx.Client.send

        def _traced_httpx_send(self, request, *args, **kwargs):
            tid, _ = tracer.current_context()
            if not tid:
                return _orig_httpx_send(self, request, *args, **kwargs)
            op_name, peer = classify_outbound_http(request.method, str(request.url))
            if op_name == "__skip__":
                return _orig_httpx_send(self, request, *args, **kwargs)
            with tracer.start_span(
                op_name,
                attributes={
                    "http.method": request.method,
                    "http.url": str(request.url).split("?")[0][:180],
                    "peer.service": peer,
                },
                kind=3,
            ) as sp:
                resp = _orig_httpx_send(self, request, *args, **kwargs)
                sp.set_attribute("http.status_code", int(resp.status_code))
                return resp

        httpx.Client.send = _traced_httpx_send

        if hasattr(httpx, "AsyncClient"):
            _orig_async_send = httpx.AsyncClient.send

            async def _traced_async_send(self, request, *args, **kwargs):
                tid, _ = tracer.current_context()
                if not tid:
                    return await _orig_async_send(self, request, *args, **kwargs)
                op_name, peer = classify_outbound_http(request.method, str(request.url))
                if op_name == "__skip__":
                    return await _orig_async_send(self, request, *args, **kwargs)
                with tracer.start_span(
                    op_name,
                    attributes={
                        "http.method": request.method,
                        "http.url": str(request.url).split("?")[0][:180],
                        "peer.service": peer,
                    },
                    kind=3,
                ) as sp:
                    resp = await _orig_async_send(self, request, *args, **kwargs)
                    sp.set_attribute("http.status_code", int(resp.status_code))
                    return resp

            httpx.AsyncClient.send = _traced_async_send
    except Exception:
        pass

    # 4. Hook `edge_tts.Communicate.save` (Microsoft Neural TTS uses aiohttp WebSockets!)
    try:
        import edge_tts

        if hasattr(edge_tts, "Communicate") and hasattr(edge_tts.Communicate, "save"):
            _orig_etts_save = edge_tts.Communicate.save

            async def _traced_etts_save(self, audio_fname, *args, **kwargs):
                tid, _ = tracer.current_context()
                if not tid:
                    return await _orig_etts_save(self, audio_fname, *args, **kwargs)
                v_cfg = getattr(self, "tts_config", None)
                v_name = getattr(v_cfg, "voice", "") if v_cfg else ""
                with tracer.start_span(
                    "tts.edge_neural.synthesize",
                    attributes={
                        "tts.provider": "edge-tts",
                        "tts.voice": str(v_name)[:80],
                        "tts.output_file": os.path.basename(str(audio_fname))[:80],
                    },
                    kind=3,
                ):
                    return await _orig_etts_save(self, audio_fname, *args, **kwargs)

            edge_tts.Communicate.save = _traced_etts_save
    except Exception:
        pass

    # 5. Hook `gtts.gTTS.save`
    try:
        import gtts

        if hasattr(gtts, "gTTS") and hasattr(gtts.gTTS, "save"):
            _orig_gtts_save = gtts.gTTS.save

            def _traced_gtts_save(self, savefile):
                tid, _ = tracer.current_context()
                if not tid:
                    return _orig_gtts_save(self, savefile)
                with tracer.start_span(
                    "tts.google_gtts.synthesize",
                    attributes={"tts.provider": "gTTS", "tts.lang": str(getattr(self, "lang", ""))},
                    kind=3,
                ):
                    return _orig_gtts_save(self, savefile)

            gtts.gTTS.save = _traced_gtts_save
    except Exception:
        pass

    # 6. Hook `subprocess.Popen` (covers `subprocess.run`, `check_call`, `check_output`, AND direct `Popen` for FFmpeg!)
    try:
        import subprocess

        _OrigPopen = subprocess.Popen

        class _TracedPopen(_OrigPopen):
            def __init__(self, cmd, *args, **kwargs):
                self._otel_cm = None
                self._otel_sp = None
                tid, _ = tracer.current_context()
                if tid and _is_flag_enabled("capture_ffmpeg_spans", True):
                    cmd_list = [str(x) for x in cmd] if isinstance(cmd, (list, tuple)) else str(cmd).split()
                    op_lbl, target = _classify_ffmpeg_cmd(cmd_list)
                    if op_lbl:
                        self._otel_cm = tracer.start_span(
                            op_lbl,
                            attributes={
                                "process.executable": os.path.basename(cmd_list[0]).lower() if cmd_list else "",
                                "process.args_count": len(cmd_list),
                                "process.target": target,
                            },
                            kind=1,
                        )
                        self._otel_sp = self._otel_cm.__enter__()
                try:
                    super().__init__(cmd, *args, **kwargs)
                except BaseException as exc:
                    if self._otel_cm:
                        self._otel_cm.__exit__(type(exc), exc, exc.__traceback__)
                        self._otel_cm = None
                    raise

            def wait(self, *args, **kwargs):
                try:
                    rc = super().wait(*args, **kwargs)
                    if self._otel_sp is not None:
                        self._otel_sp.set_attribute("process.exit_code", int(rc or 0))
                    return rc
                finally:
                    if self._otel_cm is not None:
                        self._otel_cm.__exit__(None, None, None)
                        self._otel_cm = None

        subprocess.Popen = _TracedPopen  # type: ignore
    except Exception:
        pass

    # 7. Hook `db.add_usage` and `db.set_progress`
    try:
        from . import db as studio_db

        if hasattr(studio_db, "add_usage"):
            _orig_add_usage = studio_db.add_usage

            def _traced_add_usage(provider, metric, amount, job_id=None, details=""):
                tid, _ = tracer.current_context()
                if tid and _is_flag_enabled("capture_usage_spans", True):
                    with tracer.start_span(
                        f"usage.{provider}.{metric}",
                        attributes={
                            "studio.provider": str(provider),
                            "studio.metric": str(metric),
                            "studio.amount": float(amount) if isinstance(amount, (int, float)) else str(amount),
                            "studio.details": str(details or "")[:240],
                            **({"studio.job_id": str(job_id)} if job_id else {}),
                        },
                        kind=1,
                    ):
                        return _orig_add_usage(provider, metric, amount, job_id=job_id, details=details)
                return _orig_add_usage(provider, metric, amount, job_id=job_id, details=details)

            studio_db.add_usage = _traced_add_usage

        if hasattr(studio_db, "set_progress"):
            _orig_set_prog = studio_db.set_progress

            def _traced_set_progress(pct, stage_text="", status=None):
                tid, _ = tracer.current_context()
                if tid:
                    with tracer.start_span(
                        "pipeline.checkpoint",
                        attributes={
                            "studio.progress_pct": int(pct or 0),
                            "studio.stage": str(stage_text or "")[:160],
                            **({"studio.status": str(status)} if status else {}),
                        },
                        kind=1,
                    ):
                        return _orig_set_prog(pct, stage_text, status) if status is not None else _orig_set_prog(pct, stage_text)
                return _orig_set_prog(pct, stage_text, status) if status is not None else _orig_set_prog(pct, stage_text)

            studio_db.set_progress = _traced_set_progress
    except Exception:
        pass


atexit.register(tracer.flush)


def init_worker_tracing(research_mod: Any = None, media_mod: Any = None):
    """One-line fail-safe initializer called from `main.py` so `main.py` stays completely clean."""
    try:
        install_auto_instrumentation()
        if research_mod is not None:
            wrap_module_functions(
                research_mod,
                "research",
                ("tavily", "rss", "headline", "search", "llm", "groq", "gemini", "openrouter", "openai", "anthropic", "script", "translate", "verify"),
            )
        if media_mod is not None:
            wrap_module_functions(
                media_mod,
                "media",
                ("tts", "voice", "narrat", "audio", "image", "flux", "cloudflare", "pollinations", "fal", "veo", "stock", "clip", "scene", "card", "subtitle", "caption", "thumb", "compose", "ffmpeg"),
            )
    except Exception as exc:
        print(f"[otel-lm] Non-fatal init warning (core worker unaffected): {exc}")
