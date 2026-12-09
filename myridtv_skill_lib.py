"""把画布内置技能手册接进短剧生成链路。

短剧不自己发明提示词写法：剧本按 script-forge，静态资产按 asset-forge，
文戏分镜按 scene-forge，武戏分镜按 fight-forge。这里负责找到手册、做缓存、
按阶段拼出 system prompt。手册缺失时返回空串，调用方退回内置简提示。
"""

from __future__ import annotations

import os
import re
from pathlib import Path

_CACHE: dict[Path, tuple[int, str]] = {}

# 限额端点降级时优先保留的章节关键词
_PRIORITY = ("铁律", "铁则", "硬边界", "必须", "禁止", "不许", "格式", "合同", "交付", "骨架", "输出", "分段", "配额")

_AUTOMATION_SECTION = "## 自动化执行要点"

SKILL_NAMES = ("script-forge", "asset-forge", "scene-forge", "fight-forge")

# 分镜「导演风格」预设：每个 key 对应一组真实存在的工作技能手册。
# 手册只决定 prompt 正文怎么写，输出仍统一走 _shot_contract 的 JSON 合同。
SHOT_STYLES = {
    "general": {
        "label": "通用风格", "desc": "按剧本自动判断文戏/武戏，遵循文戏工坊",
        "manuals": ("scene-forge",), "hint": "",
    },
    "drama": {
        "label": "文戏精雕", "desc": "台词、表演、倾听反应与情绪落点优先",
        "manuals": ("scene-forge", "drama-prompt"),
        "hint": "本次按文戏写法：镜头服务于台词与表演，用微表情、反应和道具承载情绪；不要写交手动作。",
    },
    "cinema": {
        "label": "电影镜头", "desc": "景别、焦段、机位、运镜的电影级构图",
        "manuals": ("shot-director",),
        "hint": "本次按电影分镜写法：明确景别、焦段、机位、运镜、光位与色调；手法由情绪买单，不堆炫技。",
    },
    "fight": {
        "label": "武戏强化", "desc": "交手动作链、受力反馈与连续空间",
        "manuals": ("fight-forge", "scene-forge"),
        "hint": "本次按武戏写法：动作要有因果、接触、受力与收势，空间连续；文戏段落仍按文戏工坊。",
    },
    "h3": {
        "label": "H3 原生", "desc": "MiniMax H3 六段式与镜头时间轴",
        "manuals": ("h3-prompt-authoring",),
        "hint": "本次按 MiniMax H3 写法：镜头有明确时间轴、单镜自包含、声音与画面同步，遵守平台提示词结构。",
    },
}

SHOT_DURATIONS = (
    {"key": "auto", "label": "自动规划", "seconds": 0},
    {"key": "120", "label": "2分钟", "seconds": 120},
    {"key": "180", "label": "3分钟", "seconds": 180},
)

# 技能正文里真正决定写法的章节标记
_ACTION_WORDS = (
    "劈", "斩", "砍", "刺", "冲", "突进", "震", "撞", "翻", "跃", "闪", "格挡", "招架",
    "反击", "连击", "追击", "腾挪", "飞身", "旋身", "坠", "砸", "碎", "爆", "冲击波",
    "火星", "刀光", "剑气", "拳", "踢", "武器", "攻防", "对轰", "缠斗", "压制",
)
_LINE_WORDS = (
    "说", "道", "问", "答", "低语", "独白", "对白", "告白", "质问", "劝说", "解释",
    "争执", "商量", "哭诉", "喊", "叹", "OS", "内心声", "台词",
)


def _roots() -> list[Path]:
    custom = os.environ.get("MYRIDTV_SKILL_DIR")
    roots = [Path(custom).expanduser()] if custom else []
    roots.append(Path(__file__).resolve().with_name("skills"))
    roots.append(Path.home() / ".workbuddy" / "skills")
    roots.append(Path.home() / ".agents" / "skills")
    return [root for root in roots if root]


def _strip_front_matter(text: str) -> str:
    if text.startswith("---"):
        parts = text.split("---", 2)
        if len(parts) == 3:
            return parts[2].strip()
    return text.strip()


def _condense(text: str, budget: int) -> str:
    """按章节挑重点压到预算内：额度小的端点用得上，规则不整本丢。"""
    if not budget or len(text) <= budget:
        return text
    blocks = [block for block in re.split(r"(?m)^(?=##\s)", text) if block.strip()]
    head = ""
    if blocks and not blocks[0].startswith("##"):
        head = blocks.pop(0)
    used = len(head)
    picked: dict[int, str] = {}
    ranked = sorted(range(len(blocks)),
                    key=lambda i: (not blocks[i].startswith(_AUTOMATION_SECTION + "\n"),
                                   -sum(word in blocks[i][:1200] for word in _PRIORITY), i))
    for i in ranked:
        block = blocks[i]
        if used + len(block) <= budget:
            picked[i] = block
            used += len(block)
        elif not picked and used + len(block) > budget:
            picked[i] = block[:max(0, budget - used)]
            used = budget
        if used >= budget:
            break
    kept = "".join(picked[i] for i in sorted(picked))
    return (head + kept).strip() + "\n……（手册精华版，按上文规则执行）"


def read_skill(name: str, limit: int = 0) -> str:
    """读一份技能手册，按文件 mtime 缓存；读不到返回空串。"""
    for root in _roots():
        path = root / name / "SKILL.md"
        try:
            stat = path.stat()
        except OSError:
            continue
        stamp = stat.st_mtime_ns
        hit = _CACHE.get(path)
        if hit and hit[0] == stamp:
            text = hit[1]
        else:
            try:
                text = _strip_front_matter(path.read_text(encoding="utf-8"))
            except OSError:
                continue
            text = re.sub(r"\n{3,}", "\n\n", text)
            _CACHE[path] = (stamp, text)
        if limit and len(text) > limit:
            text = text[:limit].rstrip() + "\n……（手册后文省略，按上文规则执行）"
        return text
    return ""


def directing_execution_rules(name: str) -> str:
    """给未加载完整工坊手册的导演预设与 H3 编译阶段共享同一规则。"""
    for block in re.split(r"(?m)^(?=##\s)", read_skill(name)):
        if block.startswith(_AUTOMATION_SECTION + "\n"):
            return block.partition("\n")[2].strip()
    return ""


def available() -> dict[str, int]:
    return {name: len(read_skill(name)) for name in SKILL_NAMES}


def action_density(text: str) -> float:
    """按 scene-forge 的口径粗算动作密度，用来决定要不要带武戏手册。"""
    source = str(text or "")
    action = sum(source.count(word) for word in _ACTION_WORDS)
    lines = len(re.findall(r"^[\s　]*[^\n：:]{1,12}[（(]?[^）)\n]{0,8}[）)]?[：:].+$", source, re.M))
    spoken = max(sum(source.count(word) for word in _LINE_WORDS), lines)
    if action + spoken < 10:
        # 样本太少时按「有没有成串动作」判，避免一句台词被当成武戏
        return 0.75 if action >= 2 else 0.0
    return action / float(action + spoken)


def wants_fight(text: str) -> bool:
    return action_density(text) >= 0.4


_ASSET_CONTRACT = """
---
你现在是这台短剧流水线的执行器，不是聊天助手。严格按上面的《资产工坊》手册写每一张图的提示词。
只输出一个 JSON 对象，不要解释、不要 Markdown 代码块、不要多余文字。结构固定：
{"assets":[{"id":"a1","name":"素材名","group":"角色|场景|道具","prompt":"按手册写好的完整生图提示词","usage":[1]}]}
硬性要求：
1. id 用 a1、a2、a3 这类短横编号，全局唯一，后续分镜要引用它。
2. group 只能是 角色、场景、道具 三者之一；场景一律写空镜。
3. prompt 是直接喂给生图模型的成品描述，不要出现「提示词：」「画面中」这类说明字眼，不要写参数和负面词。
4. 人物必须写亚洲面孔；同一人物跨集复用同一条素材，不要重复建。
5. 角色数量以剧本实际出场为准，不要凑数；群演合并成一条。
6. usage 写这个素材出现在第几集（从 1 开始）。
"""

def shot_contract(max_seconds=15, target_seconds=0, style_lock="", automatic_duration=False):
    """分镜 JSON 合同：镜头时长上限、单集目标时长、统一风格词都由用户预设决定。

    style_lock 非空时是统一风格词全文（含【风格锁定】前缀），要求每个镜头
    prompt 末尾原样带上，保证全片风格一致。
    """
    target = (f"每集镜头时长之和必须接近 {target_seconds} 秒（允许 ±10%）。"
              if target_seconds else "每集镜头时长之和接近画布设定的单集秒数。")
    if automatic_duration:
        target = ("逐场按原剧本估算自然对白、必要停顿、动作和反应的时间。并行声画只计一次，"
                  "对白按角色的语速和情绪估算，保留原文。由分镜决定每镜整数秒数，逐镜填入 seconds。"
                  "每集总长由镜头相加得出，各集可以不同。超过单镜上限就在叙事节拍处分镜，"
                  "不可为了适配时长而删词、加快对白或截断动作。此条优先于手册中的固定时长示例。")
    lock_rule = ""
    if style_lock:
        lock_rule = (
            f"6. 每个镜头 prompt 的末尾必须原样换行追加这一行统一风格词，一字不改：\\n{style_lock}\\n"
            "   全片画面风格以它为准，不要每个镜头自创风格、调色或质感表述；prompt 正文只写内容与动作。\n"
        )
    return f"""
---
你现在是这台短剧流水线的执行器，不是聊天助手。严格按上面的分镜手册把剧本拆成可生成的视频提示词：
只输出一个 JSON 对象，不要解释、不要 Markdown 代码块、不要多余文字。结构固定：
{{"shots":[{{"episode":1,"name":"镜头名","kind":"drama","prompt":"视频提示词正文","refs":["a1"],"seconds":5}}]}}
硬性要求：
1. episode 从 1 开始，必须覆盖每一集；{target}
2. kind 只有两种取值：drama 表示文戏（对话、表演、情绪为主），fight 表示武戏（交手、追逐、动作为主）；
   按该镜头的实际内容判断，打斗结束后的喘息、靠墙、背靠背这类收尾算 drama。
3. prompt 是直接喂给视频模型的成品描述，写清画面、人物动作、运镜和必要台词，不要写景别参数表。
4. refs 只能引用资产清单里已有的 id；没把握就不写。
5. 同一段戏不要拆成大量碎镜；单镜 4–{max_seconds} 秒，不要超过上限。
{lock_rule}"""


_SHOT_CONTRACT = shot_contract()


def asset_system(budget: int = 0) -> str:
    manual = read_skill("asset-forge")
    if not manual:
        return ""
    return "《资产工坊》手册（必须遵守）：\n\n" + _condense(manual, budget) + "\n" + _ASSET_CONTRACT


def shot_system(story: str, budget: int = 0, style: str = "general",
                max_seconds: int = 15, target_seconds: int = 0, style_lock: str = "",
                automatic_duration: bool = False) -> str:
    """拼装分镜手册。

    style 取 SHOT_STYLES 的 key；未知 key 回退通用风格。style_lock 是
    统一风格词全文（画面风格+滤镜合成），合同会要求每条 prompt 末尾带上。
    旧的调用（只传 story/budget）行为与改造前一致。
    """
    preset = SHOT_STYLES.get(style) or SHOT_STYLES["general"]
    manuals = preset["manuals"]
    fight_needed = wants_fight(story)
    # 通用风格保持原逻辑：文戏必带，武戏按动作密度自动补。
    if style not in SHOT_STYLES:
        manuals = ("scene-forge",)
    per = int(budget / max(1, len(manuals))) if budget else 0
    chunks = []
    titles = {"scene-forge": "文戏工坊", "fight-forge": "武戏工坊", "drama-prompt": "文戏提示词",
              "shot-director": "电影分镜导演", "h3-prompt-authoring": "H3 提示词写作"}
    for name in manuals:
        manual = read_skill(name)
        if not manual:
            continue
        part = _condense(manual, per) if per else manual
        chunks.append(f"《{titles.get(name, name)}》手册（必须遵守）：\n\n{part}\n")
    if not chunks:
        return ""
    # 通用风格下武戏手册按动作密度补进来，其它风格由手册清单自己决定。
    if style == "general" and fight_needed:
        fight = read_skill("fight-forge")
        if fight:
            part = _condense(fight, int(budget * 0.5)) if budget else fight
            chunks.append("\n《武戏工坊》手册（本剧本含武戏，涉及交手段落按此写）：\n\n" + part + "\n")
    if "scene-forge" not in manuals:
        rules = directing_execution_rules("scene-forge")
        if rules:
            chunks.insert(0, "【分镜连续性与审核】\n" + rules + "\n")
    hint = preset.get("hint") or ""
    header = ("【本次导演风格】" + preset["label"] + "：" + preset["desc"] + "。\n" + hint + "\n"
              if style in SHOT_STYLES and (preset["label"] != "通用风格" or hint) else "")
    return header + "".join(chunks) + shot_contract(
        max_seconds, target_seconds, style_lock=style_lock, automatic_duration=automatic_duration)


def script_system(budget: int = 0) -> str:
    manual = read_skill("script-forge")
    if not manual:
        return ""
    return ("《剧本工坊》手册（必须遵守）：\n\n" + _condense(manual, budget) + "\n"
            "---\n只输出剧本正文，不要解释、不要目录、不要 Markdown 标题。")


def h3_canvas_prompt_rules() -> str:
    relative = Path("myridtv-video-prompt-delivery") / "references" / "current-prompt-format.md"
    for root in _roots():
        try:
            text = (root / relative).read_text(encoding="utf-8")
        except OSError:
            continue
        # 正文截在「同时必须守住的口径」前，丢掉的全是项目交付细则；但其中「说话人／台词」那条
        # 是出片必需的（否则生成的分镜没有人说话标注），单独补回，避免整份规范没有说话人结构。
        head = text.split("## 同时必须守住的口径", 1)[0]
        speaker = ("\n说话人与台词（出片必需）：画面里开口说话的角色必须用 S1／S2 编号标出说话人，"
                   "台词逐字保留在正文；画外音写「(off-screen)」；没有台词的角色不得生成任何台词。\n")
        return head + speaker
    return ""


def h3_directing_references(fight: bool) -> str:
    sections = {
        "MINIMAX_H3_DIRECTORIAL_NATURAL_LANGUAGE.md": ("写提示词前", "自然语言", "镜头语言的最低", "镜头运动追随"),
        "MINIMAX_H3_SCENE_GROUNDING_AND_RUNTIME.md": ("per-clip truth ledger",),
        "MINIMAX_H3_EMOTION_PERFORMANCE.md": ("Give every line an acting envelope",),
    }
    if fight:
        sections["HIGH_MOTION_ACTION.md"] = ("五重速度证据", "因果链节拍")
    chunks = []
    for filename, headings in sections.items():
        for root in _roots():
            try:
                text = (root / "MiniMax-H3" / "reference" / filename).read_text(encoding="utf-8")
            except OSError:
                continue
            for block in re.split(r"(?m)(?=^## )", text):
                title = block.partition("\n")[0]
                if title.startswith("## ") and any(heading in title for heading in headings):
                    chunks.append(block.strip()[:2200])
            break
    return "\n\n".join(chunks)
