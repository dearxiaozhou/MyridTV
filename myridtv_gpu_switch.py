# -*- coding: utf-8 -*-
"""短剧自动化：Strata（本地文本模型）与 ComfyUI 的 GPU/显存双向切换。

控制面以本机 Strata 为准：
  - 探测：GET /health（loaded）、GET /slots（is_processing）
  - 释放显存：POST /unload?wait=1  （application/json body {}）
  - 重新装载：POST /load
  - 服务未在线时：按配置启动 Strata serve（默认对齐 Strata-Start-Qwen4）

Comfy 侧复用 myridtv_comfy.ensure_comfy_alive / comfy_stop，以及
comfy_flow_service 的任务列表与 /free。
"""
from __future__ import annotations

import json
import re
import socket
import subprocess
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path
from urllib.parse import urlparse

_LOCK = threading.RLock()
_HOLDER = {"role": None}  # process-wide last acquired role
_CONFIG_CACHE = {"mtime": None, "data": None}

_DEFAULTS = {
    "enabled": True,
    "base_url": "http://127.0.0.1:8081",
    "host": "127.0.0.1",
    "port": 8081,
    # 默认模板只含通用值；本机 Strata 路径由用户首次配置时写入 strata_instance.json，
    # 不在此处硬编码（避免把某台机器的用户目录带进发布包）。
    "profile": "",
    "python": r"D:\Strata\Strata-main\.venv\Scripts\python.exe",
    "strata_py": r"D:\Strata\Strata-main\strata.py",
    "cwd": r"D:\Strata\Strata-main",
    "start_script": r"D:\Strata\Strata-Start-Qwen4.bat",
    "stop_script": r"D:\Strata\Strata-Stop-Qwen4.bat",
    "ready_timeout_seconds": 180,
    "unload_wait_seconds": 300,
    "load_timeout_seconds": 180,
    "comfy_idle_timeout_seconds": 600,
    "release_timeout_seconds": 180,
    # Before loading the other side, free VRAM must reach this many MiB (nvidia-smi).
    # 32GB card with Qwen4+Comfy needs a hard floor; 10240 leaves room for one side.
    "min_free_vram_mib": 10240,
    # Optional: also require free system RAM (MiB). 0 = skip.
    "min_free_ram_mib": 8192,
    "prefer_unload": True,
    "stop_comfy_for_llm": True,
    "stop_strata_process": False,
}


def _user_data_dir():
    try:
        import myridtv_libraries as libraries
        root = getattr(libraries, "_USER_DATA_DIR", None)
        if root:
            return Path(root)
    except Exception:
        pass
    import os
    return Path(os.environ.get("APPDATA", "")) / "MyridTV"


def config_path():
    return _user_data_dir() / "data" / "strata_instance.json"


def _log(message):
    line = str(message or "")
    try:
        from myridtv_core import append_log
        import myridtv_comfy
        path = None
        try:
            path = myridtv_comfy._log_file()
        except Exception:
            path = None
        if path:
            append_log(path, line)
            return
    except Exception:
        pass
    try:
        target = _user_data_dir() / "data" / "logs" / "gpu_switch.log"
        target.parent.mkdir(parents=True, exist_ok=True)
        with target.open("a", encoding="utf-8") as fh:
            fh.write(time.strftime("[%Y-%m-%d %H:%M:%S] ") + line + "\n")
    except Exception:
        pass


def default_config():
    return dict(_DEFAULTS)


def ensure_config_file():
    """Write defaults once so operators can edit port/profile/start command."""
    path = config_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.is_file():
        return read_config()
    data = default_config()
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return data


def read_config():
    path = config_path()
    if not path.is_file():
        return ensure_config_file()
    try:
        mtime = path.stat().st_mtime
    except OSError:
        mtime = None
    with _LOCK:
        if _CONFIG_CACHE["data"] is not None and _CONFIG_CACHE["mtime"] == mtime:
            return dict(_CONFIG_CACHE["data"])
    try:
        raw = json.loads(path.read_text(encoding="utf-8") or "{}")
    except Exception:
        raw = {}
    if not isinstance(raw, dict):
        raw = {}
    data = default_config()
    data.update({k: raw[k] for k in raw if k in data or k in ("enabled", "notes")})
    # normalize base_url / port
    base = str(data.get("base_url") or "").strip().rstrip("/")
    if not base:
        base = f"http://{data.get('host') or '127.0.0.1'}:{int(data.get('port') or 8081)}"
    if not base.lower().startswith("http"):
        base = "http://" + base
    parsed = urlparse(base)
    data["base_url"] = base.rstrip("/")
    data["host"] = parsed.hostname or str(data.get("host") or "127.0.0.1")
    data["port"] = int(parsed.port or data.get("port") or 8081)
    with _LOCK:
        _CONFIG_CACHE["data"] = dict(data)
        _CONFIG_CACHE["mtime"] = mtime
    return dict(data)



_LOOPBACK_HOSTS = {"127.0.0.1", "localhost", "::1", "0:0:0:0:0:0:0:1"}


def is_loopback_host(host):
    h = str(host or "").strip().lower().strip("[]")
    return h in _LOOPBACK_HOSTS or h.startswith("127.")


def normalize_base_url(url):
    raw = str(url or "").strip().rstrip("/")
    if not raw:
        return ""
    if not re.match(r"^https?://", raw, re.I):
        raw = "http://" + raw
    return raw.rstrip("/")


def provider_base_url(provider_id, providers):
    """Return base_url for provider_id from a providers catalog (no secrets)."""
    want = str(provider_id or "").strip()
    if not want:
        return ""
    for row in providers or []:
        if not isinstance(row, dict):
            continue
        if str(row.get("id") or "").strip() != want:
            continue
        return normalize_base_url(row.get("base_url") or row.get("upstream_base_url") or "")
    return ""


def text_selection_is_local(text_cfg, providers=None, strata_cfg=None):
    """True only when we can confirm the selected text/script LLM is local.

    Detection (no hard-coded provider id):
      1) Resolve provider base_url from catalog.
      2) Loopback host (127.0.0.1 / localhost / ::1) => local.
      3) Or host/port matches strata_instance.json => local.
    If provider/base_url cannot be resolved => False (conservative: do not load Strata).
    """
    selected = text_cfg if isinstance(text_cfg, dict) else {}
    provider_id = str(selected.get("provider") or selected.get("provider_id") or "").strip()
    if not provider_id:
        return False
    base = provider_base_url(provider_id, providers)
    # Allow explicit override on the selection itself (rare)
    if not base:
        base = normalize_base_url(selected.get("base_url") or selected.get("upstream_base_url") or "")
    if not base:
        return False
    try:
        parsed = urlparse(base)
    except Exception:
        return False
    host = (parsed.hostname or "").strip().lower()
    port = parsed.port
    if is_loopback_host(host):
        return True
    strata = strata_cfg or read_config()
    strata_host = str(strata.get("host") or "").strip().lower()
    try:
        strata_port = int(strata.get("port") or 0)
    except Exception:
        strata_port = 0
    strata_base = normalize_base_url(strata.get("base_url") or "")
    if strata_base and normalize_base_url(base).rstrip("/") == strata_base.rstrip("/"):
        return True
    if host and strata_host and host == strata_host:
        if port and strata_port and int(port) == strata_port:
            return True
        # Same host, no explicit port on either side
        if not port and not strata_port:
            return True
    return False


def current_holder():
    with _LOCK:
        return _HOLDER.get("role")


def set_holder(role):
    with _LOCK:
        _HOLDER["role"] = role


def _port_open(host, port, timeout=1.0):
    try:
        with socket.create_connection((host, int(port)), timeout=timeout):
            return True
    except OSError:
        return False


def _request_json(base, path, method="GET", payload=None, timeout=60, query=""):
    url = base.rstrip("/") + path + (("?" + query) if query else "")
    raw = None
    headers = {"Content-Type": "application/json", "Accept": "application/json"}
    if payload is not None:
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(url, data=raw, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            body = resp.read().decode("utf-8", "replace")
            return resp.status, json.loads(body or "{}")
    except urllib.error.HTTPError as exc:
        detail = ""
        try:
            detail = exc.read().decode("utf-8", "replace")
            parsed = json.loads(detail or "{}")
        except Exception:
            parsed = {"error": detail or str(exc)}
        return int(getattr(exc, "code", 0) or 0), parsed
    except Exception as exc:
        return 0, {"error": str(exc)}


def strata_health(cfg=None):
    cfg = cfg or read_config()
    code, data = _request_json(cfg["base_url"], "/health", timeout=5)
    if code != 200 or not isinstance(data, dict):
        return {"ok": False, "loaded": False, "raw": data, "code": code}
    return {
        "ok": True,
        "loaded": bool(data.get("loaded")),
        "model": data.get("model"),
        "service": data.get("service"),
        "raw": data,
        "code": code,
    }


def strata_busy(cfg=None):
    """True when any slot is processing a request."""
    cfg = cfg or read_config()
    code, data = _request_json(cfg["base_url"], "/slots", timeout=5)
    if code != 200:
        return False
    rows = data if isinstance(data, list) else []
    return any(isinstance(row, dict) and row.get("is_processing") for row in rows)


def wait_strata_idle(cfg=None, timeout=None, should_abort=None):
    cfg = cfg or read_config()
    timeout = float(timeout if timeout is not None else cfg.get("unload_wait_seconds") or 300)
    deadline = time.time() + max(1.0, timeout)
    while time.time() < deadline:
        if should_abort and should_abort():
            raise RuntimeError("任务已暂停，取消等待 Strata 空闲")
        if not strata_busy(cfg):
            return True
        time.sleep(0.5)
    raise RuntimeError("等待 Strata 当前请求结束超时，未卸载模型以免打断生成")


def strata_unload(cfg=None, wait=True, should_abort=None):
    """Official Strata control: POST /unload?wait=1 with JSON body."""
    cfg = cfg or read_config()
    if not _port_open(cfg["host"], cfg["port"], timeout=1.0):
        return {"ok": True, "status": "offline"}
    wait_strata_idle(cfg, should_abort=should_abort)
    if should_abort and should_abort():
        raise RuntimeError("任务已暂停，取消卸载 Strata")
    wait_q = "wait=1" if wait else "wait=0"
    # Prefer wait seconds from config when wait=True
    if wait:
        secs = int(cfg.get("unload_wait_seconds") or 300)
        wait_q = f"wait={max(1, secs)}"
    code, data = _request_json(cfg["base_url"], "/unload", method="POST", payload={}, timeout=max(60, int(cfg.get("unload_wait_seconds") or 300)), query=wait_q)
    status = str((data or {}).get("status") or "")
    if code == 200 and status in ("unloaded", "not loaded"):
        # Confirm
        deadline = time.time() + 60
        while time.time() < deadline:
            health = strata_health(cfg)
            if health.get("ok") and not health.get("loaded"):
                return {"ok": True, "status": status or "unloaded"}
            time.sleep(0.5)
        return {"ok": True, "status": status or "unloaded"}
    if status == "busy" or code in (409, 429, 503):
        raise RuntimeError("Strata 正忙，无法卸载模型：" + str(data)[:200])
    # Some builds return 200 with other wording
    if code == 200:
        return {"ok": True, "status": status or "ok", "raw": data}
    raise RuntimeError(f"Strata 卸载失败 HTTP {code}: {str(data)[:240]}")


def strata_load(cfg=None, should_abort=None):
    cfg = cfg or read_config()
    ensure_strata_alive(cfg, should_abort=should_abort)
    health = strata_health(cfg)
    if health.get("ok") and health.get("loaded"):
        return {"ok": True, "status": "already_loaded"}
    if should_abort and should_abort():
        raise RuntimeError("任务已暂停，取消装载 Strata")
    timeout = int(cfg.get("load_timeout_seconds") or 180)
    code, data = _request_json(cfg["base_url"], "/load", method="POST", payload={}, timeout=timeout)
    status = str((data or {}).get("status") or "")
    if code != 200:
        raise RuntimeError(f"Strata 装载失败 HTTP {code}: {str(data)[:240]}")
    deadline = time.time() + timeout
    while time.time() < deadline:
        if should_abort and should_abort():
            raise RuntimeError("任务已暂停，取消等待 Strata 装载")
        health = strata_health(cfg)
        if health.get("ok") and health.get("loaded"):
            return {"ok": True, "status": status or "loaded"}
        time.sleep(1.0)
    raise RuntimeError("Strata 已请求装载，但在超时内未变为 loaded")


def _pid_on_port(port):
    try:
        raw = subprocess.run(
            ["netstat", "-ano", "-p", "TCP"],
            capture_output=True, timeout=10,
        ).stdout or b""
    except Exception:
        return None
    try:
        out = raw.decode("gbk", errors="replace")
    except Exception:
        out = raw.decode("utf-8", errors="replace")
    for line in out.splitlines():
        parts = line.split()
        if len(parts) >= 5 and parts[3].upper() == "LISTENING":
            local = parts[1]
            if local.rsplit(":", 1)[-1] == str(port):
                return parts[4]
    return None


def ensure_strata_alive(cfg=None, should_abort=None):
    """If Strata HTTP is down, start it via configured python serve (same as _start_qwen4_inner)."""
    cfg = cfg or read_config()
    host, port = cfg["host"], int(cfg["port"])
    if _port_open(host, port, timeout=1.0):
        return True
    py = str(cfg.get("python") or "").strip()
    script = str(cfg.get("strata_py") or "").strip()
    profile = str(cfg.get("profile") or "").strip()
    cwd = str(cfg.get("cwd") or "").strip() or None
    if not (py and script and profile and Path(py).is_file() and Path(script).is_file() and Path(profile).is_file()):
        # Fallback to start_script bat if present
        bat = str(cfg.get("start_script") or "").strip()
        if bat and Path(bat).is_file():
            _log(f"strata auto-launch via bat: {bat}")
            flags = getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0) | getattr(subprocess, "DETACHED_PROCESS", 0)
            subprocess.Popen(["cmd", "/c", bat], cwd=str(Path(bat).parent),
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                             creationflags=flags)
        else:
            raise RuntimeError(
                "Strata 未在线，且未配置可用的启动命令。"
                f"请检查 {config_path()} 中的 python/strata_py/profile，或先运行 Strata-Start-Qwen4.bat"
            )
    else:
        args = [py, script, "serve", "--profile", profile, "--port", str(port)]
        _log(f"strata auto-launch: cwd={cwd} args={args}")
        flags = getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
        # CREATE_NO_WINDOW if available
        flags |= getattr(subprocess, "CREATE_NO_WINDOW", 0)
        subprocess.Popen(args, cwd=cwd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=flags)

    deadline = time.time() + float(cfg.get("ready_timeout_seconds") or 180)
    while time.time() < deadline:
        if should_abort and should_abort():
            raise RuntimeError("任务已暂停，取消等待 Strata 启动")
        if _port_open(host, port, timeout=1.5):
            # give health a moment
            health = strata_health(cfg)
            if health.get("ok"):
                return True
        time.sleep(1.5)
    raise RuntimeError(f"已尝试启动 Strata，但 {host}:{port} 在超时内未就绪")


def stop_strata_process(cfg=None):
    """Last-resort release: prefer configured stop_script (Strata-Stop bat), else taskkill on port.
    Only used when config asks (stop_strata_process / stop_strata_if_vram_stuck)."""
    cfg = cfg or read_config()
    used_script = False
    bat = str(cfg.get("stop_script") or "").strip()
    if bat and Path(bat).is_file():
        used_script = True
        _log(f"strata stop: via stop_script {bat}")
        try:
            flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
            subprocess.run(["cmd", "/c", bat], cwd=str(Path(bat).parent),
                           capture_output=True, timeout=120, creationflags=flags)
        except Exception as exc:
            _log(f"strata stop_script failed: {exc}")
        deadline = time.time() + 45
        while time.time() < deadline and _port_open(cfg["host"], cfg["port"], timeout=0.6):
            time.sleep(1.0)
        if not _port_open(cfg["host"], cfg["port"], timeout=0.6):
            return {"stopped": True, "via": "stop_script"}
    pid = _pid_on_port(cfg["port"])
    if not pid:
        return {"stopped": bool(used_script), "via": "stop_script" if used_script else None}
    try:
        subprocess.run(["taskkill", "/PID", str(pid), "/T", "/F"], capture_output=True, timeout=20)
    except Exception:
        return {"stopped": False}
    _log(f"strata stop: killed pid={pid} on port {cfg['port']}")
    return {"stopped": True, "pid": pid, "via": "taskkill"}


def comfy_queue_busy():
    """True only when Comfy's own queue/executing looks busy (not MyridTV stale rows)."""
    try:
        from myridtv_comfy import comfy_instance_base, comfy_request_json
        base = comfy_instance_base()
        data = comfy_request_json(base, "/queue", method="GET", timeout=5) or {}
        # Typical Comfy: {"queue_running":[...], "queue_pending":[...]}
        n_run = len(data.get("queue_running") or [])
        n_pend = len(data.get("queue_pending") or [])
        if n_run or n_pend:
            return True
        # Fallback: prompt endpoint
        try:
            prompt = comfy_request_json(base, "/prompt", method="GET", timeout=5) or {}
            if prompt.get("exec_info") and int((prompt.get("exec_info") or {}).get("queue_remaining") or 0) > 0:
                return True
        except Exception:
            pass
        return False
    except Exception:
        return None  # unknown


def comfy_active_jobs():
    """Jobs that should block stopping Comfy.

    Prefer Comfy's live /queue. MyridTV MANAGER rows alone often stay 'running'
    after the graph finished — that previously blocked llm switch for 10 minutes.
    """
    live = comfy_queue_busy()
    if live is False:
        return []
    if live is True:
        return [{"status": "running", "source": "comfy_queue"}]
    # live is None (Comfy unreachable): fall back to local job list, but ignore
    # rows older than a few minutes with no update — still better than infinite wait.
    try:
        import comfy_flow_service
        jobs = comfy_flow_service.MANAGER.list_jobs(limit=50)
    except Exception:
        return []
    active = []
    now = time.time()
    for job in jobs or []:
        status = str((job or {}).get("status") or "").lower()
        if status not in ("queued", "running", "starting"):
            continue
        # Stale guard: if updated_at/finished-like fields are very old, skip
        ts = job.get("updated_at") or job.get("started_at") or job.get("created_at") or 0
        try:
            ts = float(ts)
            if ts > 1e12:  # ms
                ts /= 1000.0
        except Exception:
            ts = 0
        if ts and (now - ts) > 120:
            continue
        active.append(job)
    return active


def wait_comfy_idle(timeout=None, should_abort=None):
    """Wait until Comfy looks idle. Returns True if idle, False on timeout.

    Does NOT raise on timeout anymore — callers (esp. llm acquire) must decide
    whether to stop Comfy. Still raises if should_abort() says pause.
    """
    cfg = read_config()
    timeout = float(timeout if timeout is not None else cfg.get("comfy_idle_timeout_seconds") or 600)
    deadline = time.time() + max(1.0, timeout)
    while time.time() < deadline:
        if should_abort and should_abort():
            raise RuntimeError("任务已暂停，取消等待 ComfyUI 空闲")
        if not comfy_active_jobs():
            return True
        time.sleep(1.0)
    _log("gpu_switch: wait_comfy_idle timed out — caller may stop Comfy if stage work is done")
    return False


def free_comfy_memory():
    try:
        import comfy_flow_service
        if hasattr(comfy_flow_service, "_free_comfy_memory"):
            return bool(comfy_flow_service._free_comfy_memory(unload_models=True, free_memory=True))
    except Exception:
        pass
    try:
        from myridtv_comfy import comfy_instance_base, comfy_request_json
        comfy_request_json(comfy_instance_base(), "/free", method="POST",
                           payload={"unload_models": True, "free_memory": True}, timeout=60)
        return True
    except Exception:
        return False


def ensure_comfy(should_abort=None):
    from myridtv_comfy import comfy_instance_base, ensure_comfy_alive
    if should_abort and should_abort():
        raise RuntimeError("任务已暂停，取消拉起 ComfyUI")
    # Pass should_abort into the 90s launch wait so pause/stop can abort mid-start.
    ensure_comfy_alive(comfy_instance_base(), should_abort=should_abort)
    return True


def stop_comfy():
    from myridtv_comfy import comfy_stop
    return comfy_stop()



def nvidia_vram_mib():
    """Return (used_mib, total_mib, free_mib) from nvidia-smi, or None if unavailable."""
    try:
        raw = subprocess.run(
            ["nvidia-smi", "--query-gpu=memory.used,memory.total", "--format=csv,noheader,nounits"],
            capture_output=True, timeout=8,
        )
        out = (raw.stdout or b"").decode("utf-8", "replace").strip().splitlines()
        if not out:
            return None
        # Use GPU 0 (Strata profile gpu:0)
        parts = [p.strip() for p in out[0].split(",")]
        used = int(float(parts[0]))
        total = int(float(parts[1]))
        return used, total, max(0, total - used)
    except Exception:
        return None


def system_ram_free_mib():
    try:
        import ctypes
        class MEMORYSTATUSEX(ctypes.Structure):
            _fields_ = [
                ("dwLength", ctypes.c_ulong),
                ("dwMemoryLoad", ctypes.c_ulong),
                ("ullTotalPhys", ctypes.c_ulonglong),
                ("ullAvailPhys", ctypes.c_ulonglong),
                ("ullTotalPageFile", ctypes.c_ulonglong),
                ("ullAvailPageFile", ctypes.c_ulonglong),
                ("ullTotalVirtual", ctypes.c_ulonglong),
                ("ullAvailVirtual", ctypes.c_ulonglong),
                ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
            ]
        stat = MEMORYSTATUSEX()
        stat.dwLength = ctypes.sizeof(MEMORYSTATUSEX)
        if not ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(stat)):
            return None
        return int(stat.ullAvailPhys // (1024 * 1024))
    except Exception:
        return None


def comfy_port_open(timeout=0.8):
    try:
        from myridtv_comfy import comfy_instance_base, _parse_host_port, _comfy_port_open
        host, port = _parse_host_port(comfy_instance_base())
        return bool(_comfy_port_open(host, port, timeout=timeout))
    except Exception:
        # Fallback default
        return _port_open("127.0.0.1", 8188, timeout=timeout)


def wait_for(predicate, timeout, label, should_abort=None, interval=1.0):
    deadline = time.time() + max(1.0, float(timeout))
    last = None
    while time.time() < deadline:
        if should_abort and should_abort():
            raise RuntimeError(f"任务已暂停，取消等待：{label}")
        ok, detail = predicate()
        last = detail
        if ok:
            return detail
        time.sleep(interval)
    raise RuntimeError(f"等待超时（{label}）：{last}")


def wait_resources_free(cfg=None, should_abort=None, require_comfy_down=False, require_strata_unloaded=False):
    """Block until release metrics say the outgoing side has actually freed space."""
    cfg = cfg or read_config()
    timeout = float(cfg.get("release_timeout_seconds") or 180)
    min_vram = int(cfg.get("min_free_vram_mib") or 0)
    min_ram = int(cfg.get("min_free_ram_mib") or 0)

    def check():
        parts = []
        if require_comfy_down:
            up = comfy_port_open()
            parts.append(f"comfy_port={'up' if up else 'down'}")
            if up:
                return False, "; ".join(parts)
        if require_strata_unloaded:
            if _port_open(cfg["host"], cfg["port"], timeout=0.6):
                health = strata_health(cfg)
                loaded = bool(health.get("loaded"))
                parts.append(f"strata_loaded={loaded}")
                if health.get("ok") and loaded:
                    return False, "; ".join(parts)
            else:
                parts.append("strata_offline")
        vram = nvidia_vram_mib()
        if vram is not None:
            used, total, free = vram
            parts.append(f"vram_free={free}MiB/{total}MiB")
            if min_vram > 0 and free < min_vram:
                return False, "; ".join(parts)
        else:
            parts.append("vram=n/a")
        if min_ram > 0:
            ram = system_ram_free_mib()
            if ram is not None:
                parts.append(f"ram_free={ram}MiB")
                if ram < min_ram:
                    return False, "; ".join(parts)
            else:
                parts.append("ram=n/a")
        return True, "; ".join(parts)

    return wait_for(check, timeout, "显存/内存释放确认", should_abort=should_abort, interval=1.5)



def acquire_gpu(role, status_cb=None, should_abort=None, previous_role=None):
    """Acquire GPU for 'llm' (Strata) or 'comfy'.

    Never force-kills while the other side still has in-flight work: waits first.
    After releasing, waits until real free VRAM/RAM (and port/loaded flags) confirm
    the outgoing side is gone — otherwise refuses to start the incoming side.
    """
    role = str(role or "").strip().lower()
    if role not in ("llm", "comfy"):
        raise ValueError("role must be 'llm' or 'comfy'")
    cfg = read_config()
    if not cfg.get("enabled", True):
        set_holder(role)
        return {"ok": True, "skipped": True, "role": role}

    def say(msg):
        _log(f"gpu_switch[{role}]: {msg}")
        if status_cb:
            try:
                status_cb(msg)
            except Exception:
                pass

    prev = previous_role if previous_role is not None else current_holder()
    try:
        with _LOCK:
            if role == "llm":
                # Keep this path simple:
                # 1) Strata already loaded → use it (do not wait on Comfy / free-VRAM).
                # 2) Comfy not up → just load Strata.
                # 3) Comfy up and we still need to load Strata → stop Comfy quickly,
                #    wait only for port down (never require 10GB free: Strata will occupy it).
                strata_up = _port_open(cfg["host"], cfg["port"], timeout=1.0)
                already = False
                if strata_up:
                    try:
                        health = strata_health(cfg)
                        already = bool(health.get("ok") and health.get("loaded"))
                    except Exception:
                        already = False
                if already:
                    say("本地模型已在线（显存由 Strata 占用），直接使用")
                    set_holder("llm")
                    return {"ok": True, "role": "llm", "skipped": True, "already_loaded": True}

                comfy_up = False
                try:
                    comfy_up = bool(comfy_port_open())
                except Exception:
                    comfy_up = False
                if comfy_up and cfg.get("stop_comfy_for_llm", True):
                    say("正在退出 ComfyUI，以便装载本地模型…")
                    # Short best-effort idle wait; never fail the whole automation here.
                    try:
                        idle_ok = wait_comfy_idle(timeout=30, should_abort=should_abort)
                    except Exception as idle_exc:
                        # pause abort still propagates
                        if "已暂停" in str(idle_exc):
                            raise
                        _log(f"gpu_switch[llm]: wait_comfy_idle soft-skip: {idle_exc}")
                        idle_ok = False
                    if not idle_ok:
                        say("Comfy 队列已空或等待超时，继续释放以便切回本地模型…")
                        _log("gpu_switch[llm]: proceeding to stop Comfy after idle wait")
                    try:
                        free_comfy_memory()
                    except Exception as free_exc:
                        _log(f"gpu_switch[llm]: free_comfy soft-skip: {free_exc}")
                    stopped = stop_comfy()
                    _log(f"gpu_switch[llm]: comfy_stop result={stopped}")
                    deadline = time.time() + 25
                    while comfy_port_open() and time.time() < deadline:
                        if should_abort and should_abort():
                            raise RuntimeError("任务已暂停，取消退出 ComfyUI")
                        stop_comfy()
                        time.sleep(1.0)
                    # Only require Comfy port down — NOT min_free_vram (Strata holds VRAM).
                    wait_cfg = dict(cfg)
                    wait_cfg["min_free_vram_mib"] = 0
                    wait_cfg["min_free_ram_mib"] = 0
                    wait_cfg["release_timeout_seconds"] = min(45, float(cfg.get("release_timeout_seconds") or 180))
                    say("确认 ComfyUI 已退出…")
                    detail = wait_resources_free(
                        wait_cfg,
                        should_abort=should_abort,
                        require_comfy_down=True,
                        require_strata_unloaded=False,
                    )
                    say("ComfyUI 已退出：" + str(detail))
                elif comfy_up:
                    _log("gpu_switch[llm]: Comfy up but stop_comfy_for_llm=false — continue")
                else:
                    _log("gpu_switch[llm]: ComfyUI not running — skip teardown")

                say("正在装载本地模型（Strata）…")
                strata_load(cfg, should_abort=should_abort)
                set_holder("llm")
                say("本地模型（Strata）已就绪")
                return {"ok": True, "role": "llm"}

            # role == comfy
            # /health "loaded" is not reliable: the server can report loaded=False
            # while weights still occupy tens of GB. If the Strata port is open,
            # always POST /unload (idempotent when already unloaded), then confirm.
            # Skip teardown only when Strata is offline. If Comfy is already up,
            # do not require a large free-VRAM floor (Comfy itself may hold VRAM).
            say("正在检查并释放本地模型（Strata）显存…")
            strata_up = _port_open(cfg["host"], cfg["port"], timeout=1.0)
            comfy_already = False
            try:
                comfy_already = bool(comfy_port_open())
            except Exception:
                comfy_already = False
            if not strata_up:
                if comfy_already:
                    say("本地模型未在线，ComfyUI 已在线，跳过释放等待")
                    ensure_comfy(should_abort=should_abort)
                    set_holder("comfy")
                    say("ComfyUI 已就绪")
                    return {"ok": True, "role": "comfy", "skipped": True}
                say("本地模型未在线，正在拉起 ComfyUI…")
                ensure_comfy(should_abort=should_abort)
                set_holder("comfy")
                say("ComfyUI 已就绪")
                return {"ok": True, "role": "comfy", "skipped": True}
            say("正在卸载本地模型（Strata）…")
            if cfg.get("prefer_unload", True):
                try:
                    strata_unload(cfg, wait=True, should_abort=should_abort)
                except Exception as unload_exc:
                    _log(f"gpu_switch[comfy]: strata_unload soft-fail: {unload_exc}")
            if cfg.get("stop_strata_process"):
                stop_strata_process(cfg)
            say("确认本地模型显存已释放…")
            wait_cfg = dict(cfg)
            if comfy_already:
                # Comfy may already occupy VRAM; only require Strata unloaded flag.
                wait_cfg["min_free_vram_mib"] = 0
                wait_cfg["min_free_ram_mib"] = 0
            try:
                detail = wait_resources_free(
                    wait_cfg,
                    should_abort=should_abort,
                    require_comfy_down=False,
                    require_strata_unloaded=True,
                )
            except Exception as wait_exc:
                # Unload reported ok but CUDA still held — escalate via official stop script.
                escalate = bool(cfg.get("stop_strata_if_vram_stuck", True)) or bool(cfg.get("stop_strata_process"))
                if not escalate:
                    raise
                say("卸载后显存仍不足，按配置停止 Strata 进程以释放…")
                _log(f"gpu_switch[comfy]: vram stuck after unload ({wait_exc}); stopping Strata")
                stop_strata_process(cfg)
                detail = wait_resources_free(
                    wait_cfg,
                    should_abort=should_abort,
                    require_comfy_down=False,
                    require_strata_unloaded=True,
                )
            say("释放确认：" + str(detail))
            say("正在拉起 ComfyUI…")
            ensure_comfy(should_abort=should_abort)
            set_holder("comfy")
            say("ComfyUI 已就绪")
            return {"ok": True, "role": "comfy"}
    except Exception as exc:
        _log(f"gpu_switch failed role={role}: {exc}")
        # Do NOT auto-load the other side on failure — that was causing dual occupancy.
        # Only record holder cleared so resume can re-acquire cleanly.
        set_holder(None)
        raise


def probe_only():
    """Non-mutating status snapshot for tests/diagnostics."""
    cfg = read_config()
    return {
        "config_path": str(config_path()),
        "config": {k: cfg.get(k) for k in ("enabled", "base_url", "port", "profile", "prefer_unload", "stop_comfy_for_llm")},
        "strata_port_open": _port_open(cfg["host"], cfg["port"], timeout=0.8),
        "strata_health": strata_health(cfg) if _port_open(cfg["host"], cfg["port"], timeout=0.8) else None,
        "strata_busy": strata_busy(cfg) if _port_open(cfg["host"], cfg["port"], timeout=0.8) else False,
        "comfy_active_jobs": len(comfy_active_jobs()),
        "holder": current_holder(),
    }
