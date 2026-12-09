# -*- coding: utf-8 -*-
"""ComfyUI 界面格式工作流 → MyridTV API 格式 + 组开关元数据。

设计要点：
- 不依赖 /object_info：连线走 links，widget 值按节点自带的 `inputs[].widget.name` 对齐；
  对不齐的自定义节点记入 warnings，由调用方决定是否要求联网补元数据。
- Set/Get（KJNodes 变量）、Reroute、PrimitiveNode 全部解析成真实连线/字面值，虚拟节点不进 prompt。
- 保留文件里保存的 mode（0 运行 / 2 静音 / 4 旁路）作为 `default_modes`，
  组开关在此基础上覆盖，这样多流文件导入后默认只跑保存时那一条流。
"""
import json
import os
import re
import string
import subprocess
import collections
from pathlib import Path

OUTPUT_TYPES = {"SaveImage", "PreviewImage", "VHS_VideoCombine", "SaveVideo", "SaveAudio"}
# rgthree 的 Fast Groups Muter/Bypasser 是「组开关操作面板」：零连线、只在画布上批量
# 静音/旁路整组用，ComfyUI 原生 graphToPrompt() 不会把它导出到 API prompt，环境里也常没装
# 对应自定义节点。若当真实节点写进 prompt，提交 /prompt 会报 "Node not found"。
# 注意：Any Switch / Image Comparer / Seed / Power Lora Loader 等是已安装且有连线的真实
# 计算节点，绝不能一并过滤。
VIRTUAL_TYPES = {
    "SetNode", "GetNode", "Reroute", "PrimitiveNode", "Note", "MarkdownNote",
    "Note Plus (mtb)",
    "Fast Groups Muter (rgthree)", "Fast Groups Bypasser (rgthree)",
}
CTRL_VALUES = {"fixed", "increment", "decrement", "randomize"}
SEED_NAMES = {"seed", "noise_seed"}


def _first(value):
    if isinstance(value, list):
        return value[0] if value else None
    if isinstance(value, dict):
        return list(value.values())[0] if value else None
    return value


class _Graph:
    def __init__(self, data):
        self.data = data
        self.nodes = {n["id"]: n for n in data.get("nodes", [])}
        self.links = {}
        for link in data.get("links", []):
            # [id, origin_node, origin_slot, target_node, target_slot, type]
            self.links[link[0]] = {"from": link[1], "slot": link[2]}
        self.set_map = {}
        for node in self.nodes.values():
            if str(node.get("type")) == "SetNode":
                self.set_map[_first(node.get("widgets_values"))] = node["id"]
        self.warnings = []

    def widget_map(self, node):
        raw = node.get("widgets_values")
        if isinstance(raw, dict):
            return dict(raw)
        if not isinstance(raw, list):
            return {}
        names = []
        for inp in node.get("inputs") or []:
            w = inp.get("widget")
            if isinstance(w, dict) and w.get("name"):
                names.append(w["name"])
        out, i = {}, 0
        for name in names:
            if i >= len(raw):
                break
            out[name] = raw[i]
            i += 1
            if name in SEED_NAMES and i < len(raw) and isinstance(raw[i], str) and raw[i] in CTRL_VALUES:
                i += 1  # control_after_generate 占位
        return out

    def resolve(self, link_id, seen=None):
        """返回 [node_id, slot] 或 ('value', v) 或 None。虚拟节点在这里被解开。"""
        seen = seen or set()
        if link_id in seen:
            return None
        seen.add(link_id)
        link = self.links.get(link_id)
        if not link:
            return None
        src = self.nodes.get(link["from"])
        if not src:
            return None
        stype = str(src.get("type"))
        if stype == "Reroute":
            ups = [i["link"] for i in (src.get("inputs") or []) if i.get("link")]
            return self.resolve(ups[0], seen) if ups else None
        if stype == "PrimitiveNode":
            return ("value", _first(src.get("widgets_values")))
        if stype == "GetNode":
            name = _first(src.get("widgets_values"))
            set_id = self.set_map.get(name)
            set_node = self.nodes.get(set_id) if set_id else None
            if not set_node:
                self.warnings.append(f"Get({name}) 找不到对应 Set")
                return None
            ups = [i["link"] for i in (set_node.get("inputs") or []) if i.get("link")]
            return self.resolve(ups[0], seen) if ups else None
        # ComfyUI 的 links 里节点 id 是数字，但 API prompt 的节点 key 是字符串，
        # 连线首端必须跟着是字符串，否则编译器 _is_link() 认不出、bypass 重连全失效。
        return [str(link["from"]), link["slot"]]


def _groups_with_members(data):
    """按组包围盒把节点归到组里（ComfyUI 的组没有显式成员列表）。"""
    nodes = data.get("nodes") or []
    out = []
    for index, group in enumerate(data.get("groups") or []):
        box = group.get("bounding") or []
        if len(box) < 4:
            continue
        x, y, w, h = box
        members = [n["id"] for n in nodes
                   if x - 10 <= n["pos"][0] <= x + w + 10 and y - 10 <= n["pos"][1] <= y + h + 10]
        if not members:
            continue
        out.append({
            "id": f"g{index}",
            "name": (group.get("title") or f"组{index + 1}").strip(),
            "nodes": members,
        })
    return out


def _boolean_widget_defaults(object_info, class_type):
    """节点声明里 BOOLEAN widget 的默认值 {widget 名: bool}。

    ComfyUI 前端加载旧工作流时会按节点最新定义重新对齐 widgets_values，
    缺失的 widget 用默认值补齐。导入时做同样兜底：旧文件少存一个布尔值会让
    后续值前移（如 SeedVR2LoadDiTModel 的 cache_model 拿到 'sdpa'，被后端
    当 truthy 报 "requires offload_device"）。
    """
    info = (object_info or {}).get(class_type) or {}
    block = info.get("input") or {}
    out = {}
    for group in ("required", "optional"):
        for name, spec in (block.get(group) or {}).items():
            if not isinstance(spec, list) or not spec or spec[0] != "BOOLEAN":
                continue
            opts = spec[1] if len(spec) > 1 and isinstance(spec[1], dict) else {}
            default = opts.get("default")
            out[str(name)] = default if isinstance(default, bool) else False
    return out


def convert(data, object_info=None):
    """UI 格式 dict → {workflow, groups, default_modes, warnings, stats}

    object_info 可选：传入时用它纠正旧文件里非法的 BOOLEAN widget 值；
    不传则保持纯静态转换（离线导入照旧可用）。
    """
    graph = _Graph(data)
    workflow, warnings = {}, list(graph.warnings)
    virtual_dropped = 0
    for nid, node in graph.nodes.items():
        stype = str(node.get("type"))
        if stype in VIRTUAL_TYPES:
            virtual_dropped += 1
            continue
        inputs = {}
        widgets = graph.widget_map(node)
        if object_info:
            for key, default in _boolean_widget_defaults(object_info, stype).items():
                # 只纠正确定的标量非法值；连线(list)和复杂值(dict)不动，避免误伤
                if key in widgets and not isinstance(widgets[key], bool) \
                        and not isinstance(widgets[key], (list, dict)):
                    warnings.append(
                        f"节点{nid}({stype}) {key} 值非法({str(widgets[key])[:20]})，按默认值 {default} 纠正")
                    widgets[key] = default
        for inp in node.get("inputs") or []:
            name = inp.get("name")
            if not name:
                continue
            if inp.get("link"):
                resolved = graph.resolve(inp["link"])
                if isinstance(resolved, list):
                    inputs[name] = resolved
                elif isinstance(resolved, tuple) and resolved[0] == "value":
                    inputs[name] = resolved[1]
                elif inp.get("shape") is None:
                    warnings.append(f"节点{nid} 输入 {name} 未能解析")
            elif name in widgets:
                inputs[name] = widgets[name]
            elif inp.get("widget"):
                warnings.append(f"节点{nid}({stype}) 输入 {name} 需要 object_info 才能对齐")
        for key, value in widgets.items():
            inputs.setdefault(key, value)
        workflow[str(nid)] = {"class_type": stype, "inputs": inputs}

    groups = _groups_with_members(data)
    default_modes = {str(nid): int(n.get("mode", 0) or 0) for nid, n in graph.nodes.items()
                     if str(n.get("type")) not in VIRTUAL_TYPES}
    for group in groups:
        modes = [default_modes.get(str(m), 0) for m in group["nodes"]]
        off = sum(1 for m in modes if m in (2, 4))
        group["default"] = "off" if modes and off * 2 > len(modes) else "on"
    outputs = [nid for nid, n in graph.nodes.items() if str(n.get("type")) in OUTPUT_TYPES]
    return {
        "workflow": workflow,
        "groups": groups,
        "default_modes": default_modes,
        "ui_graph": _ui_graph(data),
        "warnings": warnings[:20],
        "stats": {
            "nodes": len(workflow),
            "groups": len(groups),
            "outputs": len(outputs),
            "virtual_dropped": virtual_dropped,
        },
    }


def _ui_graph(data):
    """把 ComfyUI 画布上的真实布局留下来：节点坐标/尺寸/标题 + 组框。

    没有这份数据，设置页右侧只能按依赖自动分列，多流工作流会被排成一条竖线。
    """
    nodes = []
    for n in data.get("nodes") or []:
        if str(n.get("type")) in VIRTUAL_TYPES:
            continue
        pos = n.get("pos") or [0, 0]
        size = n.get("size") or [210, 60]
        if isinstance(pos, dict):      # 新版可能给 {0:x,1:y}
            pos = [pos.get("0", pos.get(0, 0)), pos.get("1", pos.get(1, 0))]
        if isinstance(size, dict):
            size = [size.get("0", size.get(0, 210)), size.get("1", size.get(1, 60))]
        try:
            x, y = float(pos[0]), float(pos[1])
            w, h = float(size[0]), float(size[1])
        except (TypeError, ValueError, IndexError):
            x, y, w, h = 0, 0, 210, 60
        nodes.append({
            "id": str(n.get("id")),
            "type": str(n.get("type")),
            "title": str(n.get("title") or ""),
            "pos": [round(x, 1), round(y, 1)],
            "size": [round(max(w, 60), 1), round(max(h, 24), 1)],
            "mode": int(n.get("mode", 0) or 0),
        })
    groups = []
    for group in data.get("groups") or []:
        box = group.get("bounding") or []
        if len(box) < 4:
            continue
        groups.append({
            "name": str(group.get("title") or "").strip(),
            "bounding": [round(float(v), 1) for v in box[:4]],
        })
    return {"nodes": nodes, "groups": groups}


def _candidate_dirs(instance_path):
    base = Path(instance_path)
    return [
        base / "user" / "default" / "workflows",
        base / "ComfyUI" / "user" / "default" / "workflows",
    ]


def local_workflow_dirs(instances):
    """从 comfy_instances 配置里的每个路径推导出工作流目录（去重、只保留存在的）。"""
    seen, dirs = set(), []
    for inst in instances or []:
        path = inst.get("path") if isinstance(inst, dict) else inst
        if not path:
            continue
        for d in _candidate_dirs(path):
            key = str(d).casefold()
            if key in seen or not d.is_dir():
                continue
            seen.add(key)
            dirs.append(d)
    return dirs


def list_local_workflows(instances):
    items = []
    for d in local_workflow_dirs(instances):
        for f in sorted(d.glob("*.json")):
            try:
                stat = f.stat()
                raw = json.loads(f.read_text(encoding="utf-8"))
                if not isinstance(raw.get("nodes"), list):
                    continue  # 只认界面格式，API 格式的跳过
                names = [g.get("title") for g in (raw.get("groups") or []) if g.get("title")]
                items.append({
                    "name": f.stem,
                    "path": str(f),
                    "dir": str(d),
                    "mtime": int(stat.st_mtime),
                    "size": stat.st_size,
                    "nodes": len(raw.get("nodes") or []),
                    "groups": names[:24],
                })
            except Exception:
                continue
    return items


def read_local(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


# ---------- 自动抓取 ComfyUI 安装位置（两种方式：扫盘 / 反查运行中进程） ----------

# 常见布局：便携版是 <盘>\ComfyUI_windows_portable\ComfyUI，官方包是 <盘>\ComfyUI
_COMMON_SUBDIRS = (
    "ComfyUI",
    "ComfyUI/ComfyUI",
    "ComfyUI_windows_portable/ComfyUI",
    "ComfyUI_windows_portable",
    "ComfyUI_portable/ComfyUI",
    "AI/ComfyUI",
    "AI/ComfyUI/ComfyUI",
    "StableDiffusion/ComfyUI",
    "sd/ComfyUI",
    "tools/ComfyUI",
)


def is_comfy_root(path):
    """判断一个目录是不是 ComfyUI 安装根（含 user/ 或 custom_nodes/ 或 main.py）。"""
    try:
        p = Path(path)
        if not p.is_dir():
            return False
        return (p / "user").is_dir() or (p / "custom_nodes").is_dir() or (p / "main.py").is_file()
    except (OSError, ValueError):
        return False


def workflow_dir_of(path):
    """给出安装根对应的 workflows 目录（不存在返回 None）。"""
    for d in _candidate_dirs(path):
        try:
            if d.is_dir():
                return d
        except OSError:
            continue
    return None


def _drives():
    if os.name != "nt":
        return []
    out = []
    for letter in string.ascii_uppercase:
        root = Path(f"{letter}:\\")
        try:
            if root.exists():
                out.append(root)
        except OSError:
            continue
    return out


def _scan_roots():
    """方式一：扫描各盘符的常见位置（只看盘根一层，不递归，避免拖慢）。"""
    found = []
    for drive in _drives():
        for sub in _COMMON_SUBDIRS:
            cand = drive / Path(sub.replace("/", os.sep))
            if is_comfy_root(cand):
                found.append(cand)
        # 盘根下名字带 comfy 的目录（用户自定义命名），再看它里面一层
        try:
            children = list(drive.iterdir())
        except (OSError, PermissionError):
            children = []
        for child in children:
            try:
                if not child.is_dir() or "comfy" not in child.name.lower():
                    continue
            except OSError:
                continue
            if is_comfy_root(child):
                found.append(child)
            elif is_comfy_root(child / "ComfyUI"):
                found.append(child / "ComfyUI")
    home = Path.home()
    for cand in (home / "ComfyUI", home / "Documents" / "ComfyUI", home / "Desktop" / "ComfyUI"):
        if is_comfy_root(cand):
            found.append(cand)
    local = os.environ.get("LOCALAPPDATA")
    if local:
        cand = Path(local) / "ComfyUI"
        if is_comfy_root(cand):
            found.append(cand)
    return found


def running_roots(powershell_lines):
    """从「进程命令行」文本里解析出正在运行的 ComfyUI 目录（与取数方式解耦，便于测试）。"""
    roots = []
    for line in (powershell_lines or []):
        if "main.py" not in line:
            continue
        for m in re.finditer(r'"?([A-Za-z]:[\\/][^"|]*?[\\/])main\.py"?', line):
            cand = Path(m.group(1))
            if is_comfy_root(cand):
                roots.append(cand)
    return roots


def _running_roots():
    """方式二：反查正在运行的 ComfyUI 进程（python …\\ComfyUI\\main.py）的目录。"""
    if os.name != "nt":
        return []
    ps = os.environ.get("SystemRoot", r"C:\Windows") + r"\System32\WindowsPowerShell\v1.0\powershell.exe"
    script = (
        "Get-CimInstance Win32_Process -Filter \"Name like 'python%'\" | "
        "ForEach-Object { $_.CommandLine }"
    )
    try:
        proc = subprocess.run(
            [ps, "-NoProfile", "-NonInteractive", "-Command", script],
            capture_output=True, text=True, timeout=12,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except Exception:
        return []
    return running_roots((proc.stdout or "").splitlines())


def detect_candidates(saved=None):
    """自动抓取候选安装目录：已保存的 > 运行中的 > 扫盘发现的。

    返回 [{path, source, workflow_dir, workflows, titles}]，source ∈ saved/running/scan。
    """
    rows, seen = [], set()

    def add(path, source):
        # 便携版常见布局：填的是外壳目录，真正的根在下一层 ComfyUI
        if not is_comfy_root(path) and is_comfy_root(Path(path) / "ComfyUI"):
            path = Path(path) / "ComfyUI"
        if not is_comfy_root(path):
            return
        wf_dir = workflow_dir_of(path)
        if not wf_dir:
            return  # 没有 user/default/workflows 的目录没意义，不列给用户
        try:
            key = str(wf_dir.resolve()).casefold()
        except (OSError, ValueError):
            key = str(wf_dir).casefold()
        if key in seen:
            return
        seen.add(key)
        titles = []
        try:
            titles = [f.stem for f in sorted(wf_dir.glob("*.json"))][:80]
        except OSError:
            titles = []
        rows.append({
            "path": str(path),
            "source": source,
            "workflow_dir": str(wf_dir),
            "workflows": len(titles),
            "titles": titles,
        })

    for item in saved or []:
        path = item.get("path") if isinstance(item, dict) else item
        if path:
            add(path, "saved")
    for path in _running_roots():
        add(path, "running")
    for path in _scan_roots():
        add(path, "scan")
    return rows
