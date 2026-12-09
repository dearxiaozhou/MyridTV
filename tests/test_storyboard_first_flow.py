import sys
from pathlib import Path
# 仓库根按本文件位置推导，避免写死本机 D:\APP\MyridTV（CI clone 无此路径）。
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import myridtv_short_drama as sd

def test_filter_midshot_props():
    needs = [
        {"name":"小明","group":"角色","framing":"中景"},
        {"name":"宿舍","group":"场景","framing":"中景"},
        {"name":"插线板","group":"道具","framing":"中景"},
        {"name":"杯子","group":"道具","framing":"特写"},
        {"name":"台灯","group":"道具","framing":"全景"},
        {"name":"小明","group":"角色","variant":"睡衣","framing":"近景"},
    ]
    out = sd.filter_draft_asset_needs(needs)
    names = {(i["name"], i["group"], i.get("variant") or "") for i in out}
    assert ("插线板","道具","") not in names, out
    assert ("台灯","道具","") not in names, out
    assert ("杯子","道具","") in names, out
    assert ("小明","角色","") in names, out
    assert ("小明","角色","睡衣") in names, out
    assert ("宿舍","场景","") in names, out
    print('OK filter midshot props')

def test_requirements_reuse_and_variants():
    draft = [
        {"name":"镜1","episode":1,"asset_needs":[
            {"name":"小明","group":"角色","variant":""},
            {"name":"宿舍","group":"场景","variant":""},
            {"name":"杯子","group":"道具","variant":""},
        ]},
        {"name":"镜2","episode":1,"asset_needs":[
            {"name":"小明","group":"角色","variant":"睡衣"},
            {"name":"宿舍","group":"场景","variant":""},
        ]},
    ]
    req = sd.storyboard_asset_requirements(draft, [])
    by = {(r["group"], r["name"]): r for r in req}
    assert ("角色","小明") in by and ("场景","宿舍") in by and ("道具","杯子") in by
    assert by[("角色","小明")]["variants"] == ["睡衣"]
    assert by[("场景","宿舍")]["variants"] == []
    assert len([r for r in req if r["name"]=="小明"]) == 1
    print('OK requirements reuse/variants', len(req))

def test_annotate_used_by():
    draft = [
        {"name":"撞杯","episode":1,"asset_needs":[
            {"name":"小明","group":"角色","variant":""},
            {"name":"杯子","group":"道具","variant":""},
        ]},
        {"name":"睡前","episode":1,"asset_needs":[
            {"name":"小明","group":"角色","variant":"睡衣"},
        ]},
    ]
    assets = [
        {"id":"a1","name":"小明","group":"角色"},
        {"id":"a2","name":"杯子","group":"道具"},
        {"id":"a3","name":"小明·睡衣","group":"角色","appearance_of":"a1"},
    ]
    sd.annotate_assets_from_storyboard(assets, draft)
    assert "第1集·撞杯" in assets[0]["used_by"] and "第1集·睡前" in assets[0]["used_by"]
    assert assets[1]["used_by"] == ["第1集·撞杯"]
    assert "第1集·睡前" in assets[2]["used_by"]
    print('OK annotate used_by')

def test_soft_bind_missing():
    shots = [
        {"name":"镜A","asset_needs":[{"name":"小明","group":"角色","variant":""}]},
        {"name":"镜B","asset_needs":[{"name":"失踪道具","group":"道具","variant":""}]},
    ]
    missing = sd.bind_storyboard_assets(shots, [{"id":"a1","name":"小明","group":"角色"}], strict=False)
    assert len(missing)==1 and missing[0]["shot"]["name"]=="镜B"
    assert shots[0]["refs"]==["a1"] and "asset_needs" not in shots[0]
    assert shots[1]["refs"]==[] and "asset_needs" in shots[1]
    print('OK soft bind')

def test_strict_bind_raises():
    shots = [{"name":"镜X","asset_needs":[{"name":"无","group":"角色","variant":""}]}]
    try:
        sd.bind_storyboard_assets(shots, [], strict=True)
        raise AssertionError('should raise')
    except RuntimeError as e:
        assert "缺少已生成的参考素材" in str(e)
    print('OK strict bind')

def test_primary_blocker_still_works():
    msg = sd.primary_asset_blocker({}, {"assets":[], "shots":[]})
    assert "请先提取资产" in msg
    print('OK primary blocker')

def test_normalize_storyboard_draft():
    rows = [{
        "id":"d1","episode":1,"name":"开场","prompt":"宿舍中景","seconds":6,"scene":1,
        "asset_needs":[
            {"name":"小明","group":"角色","variant":"","framing":"中景"},
            {"name":"插线板","group":"道具","variant":"","framing":"中景"},
            {"name":"杯子","group":"道具","variant":"","framing":"特写"},
        ],
        "dialogue":[{"speaker":"小明","text":"别吵"}]
    }]
    out = sd.normalize_storyboard_draft(rows, episodes=2)
    assert len(out)==1
    assert out[0]["name"]=="开场" and out[0]["refs"]==[]
    names = {n["name"] for n in out[0]["asset_needs"]}
    assert "杯子" in names and "插线板" not in names
    assert out[0]["dialogue"][0]["speaker"]=="小明"
    print('OK normalize storyboard draft')

def test_pipeline_order_markers():
    src = (ROOT / 'myridtv_short_drama.py').read_text(encoding='utf-8')
    assert 'storyboard_first":True' in src.replace(' ', '')
    assert "编写分镜脚本" in src
    assert "按镜头提取资产" in src
    assert "填写视频提示词" in src
    assert "save-storyboard-draft" in src
    assert "normalize_storyboard_draft" in src
    assert "旧路径：资产全部完成才进入传统" in src
    html = (ROOT / '_internal' / 'static' / 'short-drama.html').read_text(encoding='utf-8')
    assert "let V=['script','asset','shot','film']" in html
    assert 'data-v="board"' in html
    assert 'id="v-board"' in html
    assert '文本分镜' in html
    assert 'id="v-shot"' in html
    # classic visual order in DOM: script, board(hidden), asset, shot, film
    script_i = html.find('data-v="script"')
    board_i = html.find('data-v="board"')
    asset_i = html.find('data-v="asset"')
    shot_i = html.find('data-v="shot"')
    film_i = html.find('data-v="film"')
    assert script_i < board_i < asset_i < shot_i < film_i
    assert "编写分镜脚本':'board'" in html.replace(' ', '') or "'编写分镜脚本':'board'" in html
    # 缓存破坏符会随版本递增；只校验 JS 引用带 0.23.x 形态，不写死具体补丁号。
    import re as _re
    assert _re.search(r'short-drama-board\.js\?v=0\.23\.\d+', html), 'short-drama 版本戳缺失'
    assert 'short-drama-board.js' in html
    board_js = (ROOT / '_internal' / 'static' / 'js' / 'short-drama-board.js').read_text(encoding='utf-8')
    assert 'function flowViews' in board_js and 'function renderBoard' in board_js
    assert "['script','board','asset','shot','film']" in board_js
    assert "['script','asset','shot','film']" in board_js
    home = (ROOT / '_internal' / 'static' / 'js' / 'short-drama-home.js').read_text(encoding='utf-8')
    assert _re.search(r"['\"]v['\"]\s*,\s*'0\.23\.\d+'", home) or _re.search(r"v:\s*'0\.23\.\d+'", home), 'home 版本戳缺失'
    assert "board:'文本分镜'" in home
    print('OK pipeline / UI order markers')

if __name__ == '__main__':
    test_filter_midshot_props()
    test_requirements_reuse_and_variants()
    test_annotate_used_by()
    test_soft_bind_missing()
    test_strict_bind_raises()
    test_primary_blocker_still_works()
    test_normalize_storyboard_draft()
    test_pipeline_order_markers()
    print('ALL OFFLINE TESTS PASSED')
