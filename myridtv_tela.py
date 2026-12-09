# -*- coding: utf-8 -*-
"""MyridTV 本地 Tela 视频域：画布视频节点直连 tela serve :8765（不依赖 ComfyUI）。

字段映射见 tela_canvas_video_body；参考图走纯英文临时目录中转（Tela 的 refs
只认文件路径且路径含中文会报错），单图走 input_reference data URI、多图走 refs
文件路径，任务完成后 shutil.rmtree 清理。

通道纪律：本模块由画布节点经 /api/canvas-video 触发，任务注册进 task_state，
控制台可见、结果自动本地化回填画布节点，禁止旁路直接调 :8765。
"""
import base64
import json
import mimetypes
import os
import re
import shutil
import subprocess
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path

from myridtv_core import ApiError, append_log, parse_positive_int

import myridtv_http
import myridtv_provider
import myridtv_task_state
import myridtv_canvas_store
import myridtv_media_localize

DEFAULT_TELA_BASE_URL = "http://127.0.0.1:8765"
# 默认 CRF。Tela 服务端默认 16，但 720p/24fps 下只有约 5.6 Mbps，
# 整片会出现色块、涂抹、睫毛锯齿（老王实际观感"人脸糊"）。
# 实测 8 时码率约 26 Mbps，皮肤纹理与毛发边缘明显干净，代价是文件大 4.7 倍。
TELA_DEFAULT_CRF = 8
# 勾选"去油"时下发的负面词。设计原则（老王 2026-12-08 明确要求）：
# 只描述"过度修饰"本身，绝不出现 cgi / 3d render / plastic / anime 等风格或材质词，
# 否则会把 3D 渲染、动画等本来要的风格一起打死。仅抑制磨皮、蜡质高光、美颜滤镜这类
# "后期过度处理"的痕迹。
TELA_DEOIL_NEGATIVE_PROMPT = (
    "over-smoothed, airbrushed, beauty filter, waxy highlights, "
    "over-sharpened, washed-out skin"
)
# Tela 只在 cfg > 1.0 时才应用 prompt_neg，勾选去油时若用户 cfg<=1 自动抬到这个值。
TELA_DEOIL_MIN_CFG = 1.2
TELA_VIDEO_MODEL_MIN_FRAMES = 5
TELA_VIDEO_MODEL_MAX_FRAMES = 1024
# 尺寸必须同时满足：① 宽高都是 32 的正整数倍（Tela 硬约束，否则 failed）；
# ② 比例精确对应画布档位。2026-12-08 老王纠正：旧的 1024x736 其实是 1.39:1
# 不是 16:9；改成 1024x576（1.778）与 576x1024（0.562），实测均可跑。
_TELA_SIZE_TABLE = {
    "9:16": "576x1024",
    "16:9": "1024x576",
    "1:1": "1024x1024",
    "4:3": "1024x768",
    "3:4": "768x1024",
}
# 各画布比例的实际宽高比（用于按像素预算反算尺寸）
_TELA_RATIO_WH = {
    "16:9": (16, 9),
    "9:16": (9, 16),
    "1:1": (1, 1),
    "4:3": (4, 3),
    "3:4": (3, 4),
}
# 画布分辨率档位 → 目标像素量（百万像素）。实测 Tela 视频上限约 8.2MP，
# 再大显存吃不住、耗时也失控。空档位（自动）走 _TELA_SIZE_TABLE 的基准尺寸。
_TELA_RESOLUTION_MP = {
    "480p": 0.4,
    "720p": 0.9,
    "1080p": 2.0,
    "1440p": 3.7,
    "4k": 8.0,
    "8k": 8.0,
}
_RATIO_ALIAS = {
    "wide": "16:9", "landscape": "16:9", "horizontal": "16:9",
    "portrait": "9:16", "vertical": "9:16",
    "square": "1:1",
}

_log_file = lambda: None
_r_task_console_is_cancelled = lambda task_id: False


def configure(log_file_getter, task_console_is_cancelled):
    global _log_file, _r_task_console_is_cancelled
    _log_file = log_file_getter
    _r_task_console_is_cancelled = task_console_is_cancelled


def tela_provider_config(provider_id="tela"):
    selected = str(provider_id or "tela").strip()
    for provider in myridtv_provider.read_api_providers():
        if not isinstance(provider, dict):
            continue
        pid = str(provider.get("id") or "").strip()
        proto = str(provider.get("protocol") or "").strip().lower()
        if pid == selected or (selected == "tela" and proto == "tela"):
            return provider
    if selected == "tela":
        return {"id": "tela", "protocol": "tela", "base_url": DEFAULT_TELA_BASE_URL}
    return {}


def is_tela_canvas_video_payload(payload):
    provider_id = str((payload or {}).get("provider_id") or "").strip()
    if provider_id == "tela":
        return True
    try:
        provider = tela_provider_config(provider_id)
    except Exception:
        return False
    if str(provider.get("protocol") or "").strip().lower() == "tela":
        return True
    base_url = str(provider.get("base_url") or "").strip().lower()
    return "8765" in base_url and "tela" in base_url


def tela_base_url(provider):
    raw = str((provider or {}).get("base_url") or DEFAULT_TELA_BASE_URL).strip()
    return raw.rstrip("/") or DEFAULT_TELA_BASE_URL


def tela_normalize_ratio(value):
    text = str(value or "").strip().lower()
    return _RATIO_ALIAS.get(text, text)


def tela_normalize_size(aspect_ratio="", resolution=""):
    """画布比例 + 分辨率档 → Tela size。

    2026-12-08 老王指出"分辨率没放开"：旧实现把 resolution 整个忽略了，
    选 1080P/4K 都只出 1024x576。现在按像素预算反算真正尺寸。

    Tela 硬约束：宽、高都必须是 32 的正整数倍，否则直接 inputs 报错。
    自动档（resolution 为空）仍用 _TELA_SIZE_TABLE 的基准尺寸，保持出片快。
    """
    ratio = tela_normalize_ratio(aspect_ratio)
    if ratio not in _TELA_SIZE_TABLE:
        ratio = "9:16"
    res = str(resolution or "").strip().lower()
    target_mp = _TELA_RESOLUTION_MP.get(res)
    if not target_mp:
        return _TELA_SIZE_TABLE[ratio]
    rw, rh = _TELA_RATIO_WH.get(ratio, (9, 16))
    area = target_mp * 1_000_000
    width = int(round((area * rw / rh) ** 0.5 / 32)) * 32
    height = int(round((area * rh / rw) ** 0.5 / 32)) * 32
    width = max(64, width)
    height = max(64, height)
    return "%dx%d" % (width, height)


def tela_fetch_models(provider_id="tela"):
    """拉取 Tela /v1/models 中 capabilities.video=true 的模型，供前端下拉。"""
    provider = tela_provider_config(provider_id)
    base = tela_base_url(provider)
    data = myridtv_http.request_json(f"{base}/v1/models", "GET", timeout=30)
    models = []
    for item in (data or {}).get("data") or []:
        cap = item.get("capabilities") or {}
        if cap.get("video") is True:
            models.append({
                "id": str(item.get("id") or ""),
                "name": str(item.get("id") or ""),
                "source": str(item.get("source") or ""),
                "format": str(item.get("format") or ""),
            })
    return {"ok": True, "models": models, "base_url": base}


def tela_ref_extension(file_name="", content_type=""):
    ext = Path(str(file_name or "")).suffix.lower()
    if ext in (".png", ".jpg", ".jpeg", ".webp", ".bmp", ".gif"):
        return ext
    guess = (mimetypes.guess_extension(str(content_type or "")) or "").lower()
    if guess in (".png", ".jpg", ".jpeg", ".webp", ".bmp", ".gif"):
        return ".png" if guess == ".jpe" else guess
    return ".png"


def tela_stage_refs(images):
    """把画布参考图落成纯英文临时路径。

    返回 (single_data_uri, ref_paths, ref_dir)。单图走 data URI 不落地；
    多图（>=2）写到 tempfile 英文目录 ref_1.png/ref_2.png...，任务完成后
    由调用方 shutil.rmtree(ref_dir)。Tela 只认文件路径且不收中文路径。
    """
    sources = []
    for item in images or []:
        source = item if isinstance(item, dict) else {"url": item}
        url = str(source.get("url") or source.get("path") or source.get("src") or "").strip()
        if not url:
            continue
        sources.append((url, source))
    if not sources:
        return "", [], None
    if len(sources) == 1:
        raw, file_name, content_type = myridtv_media_localize.local_media_source_bytes(sources[0][0])
        mime = str(content_type or "image/png").strip()
        uri = "data:" + mime + ";base64," + base64.b64encode(raw).decode("ascii")
        return uri, [], None
    ref_dir = tempfile.mkdtemp(prefix="tela_refs_")
    ref_paths = []
    try:
        for index, (url, _) in enumerate(sources, 1):
            raw, file_name, content_type = myridtv_media_localize.local_media_source_bytes(url)
            ext = tela_ref_extension(file_name, content_type)
            target = os.path.join(ref_dir, "ref_%d%s" % (index, ext))
            with open(target, "wb") as fp:
                fp.write(raw)
            ref_paths.append(target)
    except Exception:
        shutil.rmtree(ref_dir, ignore_errors=True)
        raise
    return "", ref_paths, ref_dir


def tela_canvas_video_body(payload):
    prompt = str((payload or {}).get("prompt") or "").strip()
    if not prompt:
        raise ApiError(400, "缺少视频提示词")
    model = str((payload or {}).get("model") or "").strip()
    if not model:
        raise ApiError(400, "缺少 Tela 视频模型")

    duration = parse_positive_int((payload or {}).get("duration"))
    frames = 73 if duration is None else int(duration * 24.0)
    frames = max(TELA_VIDEO_MODEL_MIN_FRAMES, min(TELA_VIDEO_MODEL_MAX_FRAMES, frames))

    aspect = (payload or {}).get("aspect_ratio") or (payload or {}).get("ratio")
    size = tela_normalize_size(aspect, (payload or {}).get("resolution"))
    audio = "generate" if bool((payload or {}).get("generate_audio")) else "none"

    body = {
        "prompt": prompt,
        "model": model,
        "size": size,
        "frames": frames,
        "seed": int((payload or {}).get("seed") or 0),
        "audio": audio,
    }
    steps = parse_positive_int((payload or {}).get("steps"))
    if steps is not None and steps > 0:
        body["steps"] = steps
    cfg = (payload or {}).get("cfg")
    if cfg:
        try:
            value = float(cfg)
            if value > 0.0:
                body["cfg"] = value
        except (TypeError, ValueError):
            pass
    quant = str((payload or {}).get("quant") or "").strip()
    if quant:
        body["quant"] = quant
    # 负面提示词：Tela 只在 cfg > 1.0 时才启用 --prompt-neg（见 cli.md）。
    # "去油"勾选时下发内置的"过度修饰"类负面词，并保证 cfg 达到最小生效值；
    # 未勾选则完全不下发，不干扰任何风格。自定义 prompt_neg 仍优先。
    neg = str((payload or {}).get("prompt_neg") or "").strip()
    deoil = bool((payload or {}).get("deoil"))
    cfg_value = float(body.get("cfg") or 0.0)
    if deoil:
        if cfg_value < TELA_DEOIL_MIN_CFG:
            cfg_value = TELA_DEOIL_MIN_CFG
            body["cfg"] = cfg_value
        body["prompt_neg"] = neg or TELA_DEOIL_NEGATIVE_PROMPT
    elif neg:
        if cfg_value < TELA_DEOIL_MIN_CFG:
            cfg_value = TELA_DEOIL_MIN_CFG
            body["cfg"] = cfg_value
        body["prompt_neg"] = neg
    # 编码色彩参数：面板不暴露，由后端固定最佳值。
    # 2026-12-08 实测纠正：曾固定 yuv444p 追求全色度，结果 Tela 会产出
    # "High 4:4:4 Predictive" profile，Windows 播放器/浏览器/手机大多不支持，
    # 回退解码导致画面发灰——这才是"视频发灰"的根因，和模型精度无关。
    # 改回 yuv420p：profile=High，全平台兼容。
    #
    # 2026-12-08 11:16 老王要求恢复 yuv444p：默认档改回 yuv444p（全色度）。
    # 注意上面 yuv420p 的兼容性风险仍在——部分播放器可能回退解码导致发灰，
    # 这是老王知情后坚持的选择，不要再擅自改回 yuv420p。
    # 前端若在节点里显式设了 videoPixFmt（yuv420p/yuv444p），仍以显式值为准。
    #
    # CRF 默认从 16 降到 8：老王反馈整片"人脸糊、油画感"。实测同帧放大对比，
    # 720p/24fps 下 crf16 只有 5.6 Mbps，皮肤出现成片色块、睫毛边缘锯齿；
    # crf8 码率 26 Mbps，皮肤纹理和毛发边缘干净。代价是文件大约 4.7 倍。
    pix_fmt = str((payload or {}).get("pix_fmt") or "").strip().lower()
    body["pix_fmt"] = pix_fmt if pix_fmt in ("yuv420p", "yuv444p") else "yuv444p"
    crf = (payload or {}).get("crf")
    crf_value = TELA_DEFAULT_CRF
    if crf is not None and str(crf).strip() != "":
        try:
            candidate = int(round(float(crf)))
            if 0 <= candidate <= 51:
                crf_value = candidate
        except (TypeError, ValueError):
            pass
    body["crf"] = crf_value
    return body


def tela_error_message(data):
    error = (data or {}).get("error") if isinstance(data, dict) else None
    if isinstance(error, dict):
        message = str(error.get("message") or "").strip()
        if message:
            return message
    return ""


def tela_response_status(data):
    return str((data or {}).get("status") or "").strip().lower()


def _tela_canvas_title_for_output(canvas_id):
    cid = str(canvas_id or "").strip()
    if not cid:
        return ""
    try:
        return str(myridtv_canvas_store.read_canvas_record(cid).get("title") or "")
    except Exception:
        return ""


def _tela_tag_color_range(path):
    """给 Tela 产出的 mp4 补 BT.709 色彩标记。

    2026-12-08 实测：Tela 的 mp4 里 color_space / color_primaries / color_trc
    全是 unknown，播放器只能按默认（常是 bt601）解释 bt709 的内容，观感偏灰偏淡。
    用 ffmpeg -c copy 无损重封装补标记（不重编码、不损画质）。
    找不到 ffmpeg 或失败就原样保留，绝不影响出片。
    """
    exe = shutil.which("ffmpeg")
    if not exe:
        return False
    tagged = path + ".tagged.mp4"
    cmd = [
        exe, "-y", "-v", "error", "-i", path, "-c", "copy",
        "-color_primaries", "bt709", "-color_trc", "bt709",
        "-colorspace", "bt709", "-color_range", "tv",
        tagged,
    ]
    try:
        subprocess.run(cmd, check=True, timeout=180, capture_output=True)
        if os.path.exists(tagged):
            if os.path.getsize(tagged) > 0:
                shutil.move(tagged, path)
                return True
            os.remove(tagged)
    except Exception:
        if os.path.exists(tagged):
            try:
                os.remove(tagged)
            except OSError:
                pass
    return False


def _tela_download_and_localize(base, job_id, canvas_title, canvas_id, node_title):
    req = urllib.request.Request(f"{base}/v1/videos/{urllib.parse.quote(job_id)}/content")
    req.add_header("User-Agent", "Mozilla/5.0")
    raw = b""
    ssl_ctx = myridtv_http._rh_forced_tls_context(base)
    with myridtv_http._rh_urlopen(f"{base}/v1/videos/{urllib.parse.quote(job_id)}/content", req, 600, ssl_ctx) as resp:
        raw = resp.read()
    if not raw:
        raise RuntimeError("Tela 视频内容为空")
    tmp_dir = tempfile.mkdtemp(prefix="tela_out_")
    try:
        target = os.path.join(tmp_dir, "video.mp4")
        with open(target, "wb") as fp:
            fp.write(raw)
        # 补 BT.709 色彩标记，修播放器把 bt709 当 bt601 解导致的发灰
        _tela_tag_color_range(target)
        return myridtv_media_localize.localize_generated_media_items(
            [{"url": "file:///" + target.replace("\\", "/"), "kind": "video"}],
            "video", canvas_title, canvas_id, node_title or "",
        )
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def query_tela_video_task(provider_id, provider_task_id, localize=False, canvas_title="", canvas_id="", node_title=""):
    job_id = str(provider_task_id or "").strip()
    if not job_id:
        raise RuntimeError("缺少 Tela 任务 ID")
    provider = tela_provider_config(provider_id or "tela")
    base = tela_base_url(provider)
    data = myridtv_http.request_json(
        f"{base}/v1/videos/{urllib.parse.quote(job_id)}", "GET", timeout=90
    )
    status = tela_response_status(data)
    if status == "completed":
        if not localize:
            return {
                "status": "succeeded",
                "result": {"ok": True, "task_id": job_id, "backend": "tela", "raw": {"result": data}},
                "provider_task_id": job_id, "raw_status": status,
            }
        videos = _tela_download_and_localize(base, job_id, canvas_title, canvas_id, node_title)
        result = {
            "ok": True, "videos": videos, "task_id": job_id, "backend": "tela",
            "raw": {"result": data},
        }
        try:
            myridtv_http.request_json(
                f"{base}/v1/videos/{urllib.parse.quote(job_id)}", "DELETE", timeout=20
            )
        except Exception:
            pass
        return {
            "status": "succeeded", "result": result, "provider_task_id": job_id,
            "raw_status": status,
        }
    if status in ("failed", "error", "cancelled", "canceled"):
        return {
            "status": "failed", "error": tela_error_message(data) or "Tela 视频任务失败",
            "provider_task_id": job_id, "raw": data, "raw_status": status,
        }
    return {
        "status": "running", "provider_task_id": job_id, "raw": data,
        "raw_status": status or "queued",
    }


def poll_tela_video_task(local_task_id):
    ref_dir = ""
    try:
        for _ in range(720):
            time.sleep(2500 / 1000)
            if _r_task_console_is_cancelled(local_task_id):
                return
            state = myridtv_task_state.get_task_state(local_task_id)
            if not state or state.get("status") != "running":
                return
            if not ref_dir:
                ref_dir = str(state.get("_tela_ref_dir") or "")
            provider_task_id = state.get("provider_task_id") or ""
            if not provider_task_id:
                continue
            try:
                queried = query_tela_video_task(
                    state.get("provider_id") or "tela", provider_task_id,
                    localize=True,
                    canvas_title=str(state.get("canvas_title") or ""),
                    canvas_id=str(state.get("canvas_id") or ""),
                    node_title=str(state.get("node_title") or ""),
                )
                if queried.get("status") == "succeeded":
                    myridtv_task_state.update_task_state(
                        local_task_id, status="succeeded", result=queried.get("result") or {},
                        completed_at=time.time(), raw_status=queried.get("raw_status") or "",
                        localized_at=time.time(),
                    )
                    append_log(_log_file(), f"tela video task succeeded local_task_id={local_task_id} job={provider_task_id}")
                    return
                if queried.get("status") == "failed":
                    myridtv_task_state.update_task_state(
                        local_task_id, status="failed", error=queried.get("error") or "Tela 视频任务失败",
                        completed_at=time.time(), raw=queried.get("raw"), raw_status=queried.get("raw_status") or "",
                    )
                    append_log(_log_file(), f"tela video task failed local_task_id={local_task_id} error={queried.get('error')}")
                    return
                myridtv_task_state.update_task_state(
                    local_task_id, status="running", checked_at=time.time(),
                    raw_status=queried.get("raw_status") or "queued",
                )
            except Exception as exc:
                myridtv_task_state.update_task_state(
                    local_task_id, status="running", checked_at=time.time(), last_error=str(exc),
                )
                append_log(_log_file(), f"tela video task poll failed local_task_id={local_task_id}: {exc}")
        myridtv_task_state.update_task_state(
            local_task_id, status="failed", error="Tela 视频任务超时", completed_at=time.time(),
        )
    finally:
        if ref_dir:
            shutil.rmtree(ref_dir, ignore_errors=True)


def submit_tela_canvas_video_task(payload):
    provider_id = (payload or {}).get("provider_id") or "tela"
    local_task_id = "tela_" + uuid.uuid4().hex
    now = time.time()
    myridtv_task_state.set_task_state(local_task_id, {
        "status": "running",
        "persistent": True,
        "backend": "tela",
        "provider_id": provider_id,
        "provider_task_id": "",
        "created_at": now,
        "checked_at": now,
        "can_stop": False,
        "source": "画布节点执行",
        "canvas_id": str((payload or {}).get("canvas_id") or ""),
        "canvas_title": str((payload or {}).get("canvas_title") or _tela_canvas_title_for_output((payload or {}).get("canvas_id"))),
        "node_title": str((payload or {}).get("node_title") or "视频生成"),
        "model": "",
        "resolution": str((payload or {}).get("resolution") or ""),
        "count": (payload or {}).get("count") or 1,
        "mode": "t2v",
        "node_id": str((payload or {}).get("node_id") or "").strip(),
        "_tela_ref_dir": "",
    }, persistent=True)

    ref_dir = ""
    try:
        provider = tela_provider_config(provider_id)
        base = tela_base_url(provider)
        body = tela_canvas_video_body(payload)
        single_uri, ref_paths, ref_dir = tela_stage_refs((payload or {}).get("images") or [])
        if single_uri:
            body["input_reference"] = single_uri
        elif ref_paths:
            body["refs"] = ref_paths
        mode = "i2v" if (single_uri or ref_paths) else "t2v"
        append_log(_log_file(), "tela video submit model=" + str(body.get("model") or "")
                   + " size=" + str(body.get("size") or "") + " frames=" + str(body.get("frames") or "")
                   + " refs=" + str(len(ref_paths)) + " mode=" + mode)
        submit = myridtv_http.request_json(f"{base}/v1/videos", "POST", body, timeout=180)
        job_id = str((submit or {}).get("id") or "").strip()
        if not job_id:
            raise RuntimeError(f"Tela 视频任务提交失败，未返回任务 ID：{submit}")
    except Exception as exc:
        if ref_dir:
            shutil.rmtree(ref_dir, ignore_errors=True)
        detail = f"Tela 视频任务提交失败：{exc}"
        myridtv_task_state.update_task_state(
            local_task_id, status="failed", error=detail, completed_at=time.time(), checked_at=time.time(),
        )
        append_log(_log_file(), f"tela video submit failed local_task_id={local_task_id} error={detail}")
        raise

    myridtv_task_state.update_task_state(local_task_id, **{
        "provider_task_id": job_id,
        "submit": submit,
        "model": str(body.get("model") or ""),
        "mode": mode,
        "_tela_ref_dir": ref_dir,
    })
    append_log(_log_file(), f"tela video task submitted local_task_id={local_task_id} job={job_id}")
    threading.Thread(target=poll_tela_video_task, args=(local_task_id,), daemon=True).start()
    return {
        "ok": True, "task_id": local_task_id, "provider_task_id": job_id,
        "status": "running", "backend": "tela",
    }
