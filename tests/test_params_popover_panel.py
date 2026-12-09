"""Offline check: workflow param/node menus float on document.body, not inside .rmenu."""
import json
import subprocess
from pathlib import Path

from playwright.sync_api import sync_playwright

# 仓库根按本文件位置推导，避免写死本机 D:\APP\MyridTV（CI clone 无此路径）。
ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "_internal" / "static" / "js" / "short-drama-assets.js"
HTML = ROOT / "_internal" / "static" / "short-drama.html"
CFG = ROOT / "_internal" / "workflows" / "custom" / "H3-通用-8步.config.json"
WF = ROOT / "_internal" / "workflows" / "custom" / "H3-通用-8步.json"
OUT = ROOT / "_probe" / "params_body_float_test.html"


def main():
    r = subprocess.run(["node", "--check", str(ASSETS)], capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
    assets = ASSETS.read_text(encoding="utf-8")
    assert "document.body.appendChild(panel)" in assets
    assert "classList.add('is-inline')" not in assets
    assert "asset-dropdown-float" in assets
    html_text = HTML.read_text(encoding="utf-8")
    # 缓存破坏符随版本递增；只校验存在 0.23.x 形态，不写死补丁号。
    import re as _re
    assert _re.search(r"short-drama-[a-z]+\.js\?v=0\.23\.\d+", html_text), "版本戳缺失"

    cfg = json.loads(CFG.read_text(encoding="utf-8"))
    wf = json.loads(WF.read_text(encoding="utf-8"))
    slim = {k: {"class_type": v.get("class_type"), "_meta": v.get("_meta"), "inputs": {}} for k, v in wf.items()}
    payload = {
        "ok": True,
        "name": "H3-通用-8步.json",
        "workflow": slim,
        "config": {
            "title": cfg.get("title"),
            "fields": cfg["fields"],
            "groups": cfg.get("groups"),
            "default_modes": cfg.get("default_modes"),
            "mini_cards": {},
        },
        "builtin": False,
    }
    start = assets.index("function shotFormatSlider")
    end = assets.index("\n\nfunction readWorkflowMenuFields")
    # include readWorkflowMenuFields in chunk
    end2 = assets.index("\n\nasync function deleteAppearance", end)
    chunk = assets[assets.index("const workflowMenusRequest") : end2]

    page_html = f"""<!doctype html><html><head><meta charset=utf-8>
<style>
.asset-dropdown{{position:fixed;inset:auto;margin:0;width:min(320px,calc(100vw - 16px));box-sizing:border-box;overflow:auto;padding:12px 14px;border:1px solid #444;border-radius:8px;background:#222;color:#eee;box-shadow:0 12px 28px rgba(0,0,0,.45)}}
.asset-dropdown label{{display:grid;grid-template-columns:76px minmax(0,1fr) auto;align-items:center;gap:8px;margin:0 0 11px;font-size:12px;color:#aaa}}
.asset-dropdown label[hidden]{{display:none}}
.asset-dropdown-float{{z-index:1200;display:none}}
.asset-dropdown-float.is-open{{display:block}}
body{{margin:0;background:#111;color:#eee;font:14px sans-serif;height:100vh}}
.footer{{position:fixed;left:0;right:0;bottom:8px;display:flex;justify-content:flex-end;padding:0 24px;z-index:5}}
.rmenu.acfg{{display:block;position:absolute;right:0;top:calc(100% + 9px);width:min(380px,88vw);padding:12px;max-height:min(70vh,520px);overflow:auto;background:#1c1c1e;border:1px solid #333;border-radius:14px}}
.ratio{{position:relative}}
.btn{{padding:6px 10px;border:1px solid #555;background:#222;color:#eee;border-radius:6px;cursor:pointer}}
.auto-workflow{{display:flex;flex-wrap:wrap;gap:6px}}
</style></head><body>
<div class="footer"><div class="ratio open" id="vidCfgPick">
  <button type="button" class="rtrig">生视频模型</button>
  <div class="rmenu acfg" id="vidCfgMenu"><div id="vidFields">
    <div class="auto-workflow" id="autoWorkflow-video"></div>
  </div></div>
</div></div>
<pre id="out"></pre>
<script>
const node=tag=>document.createElement(tag);
const notice=msg=>{{document.getElementById('out').textContent+='NOTICE:'+msg+'\\n'}};
const $=s=>document.querySelector(s);
let state=null;
const API={json.dumps(payload, ensure_ascii=False)};
const request=async(url)=>API;
{chunk}
(async()=>{{
  const target=document.getElementById('autoWorkflow-video');
  const model={{provider:'comfy',model:'H3-通用-8步.json',label:'H3-通用-8步'}};
  // auto-picked model path previously passed saved/modes as undefined and crashed the field loop
  await showWorkflowMenus(target,model,undefined,undefined,()=>{{}});
  const btns=[...target.querySelectorAll('.asset-dropdown-trigger')].map(b=>b.textContent);
  const paramBtn=[...target.querySelectorAll('.asset-dropdown-trigger')].find(b=>/参数/.test(b.textContent));
  paramBtn.click();
  await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
  const open=document.querySelector('.asset-dropdown-float.is-open');
  const r=open?open.getBoundingClientRect():null;
  const labels=open?[...open.querySelectorAll('label')].map(l=>(l.childNodes[0]&&l.childNodes[0].textContent)||''):[];
  const parentIsBody=open?open.parentElement===document.body:false;
  const inRmenu=open?!!open.closest('.rmenu'):false;
  const fields=readWorkflowMenuFields(target);
  // simulate parent menu closing (display none) — float on body must survive
  document.getElementById('vidCfgPick').classList.remove('open');
  document.getElementById('vidCfgMenu').style.display='none';
  await new Promise(r=>requestAnimationFrame(r));
  const still=document.querySelector('.asset-dropdown-float.is-open');
  const stillRect=still?still.getBoundingClientRect():null;
  document.getElementById('out').textContent+=JSON.stringify({{
    btns, labels, parentIsBody, inRmenu, popoverAttr: open && open.hasAttribute('popover'),
    h:r&&r.height, top:r&&r.top, bottom:r&&r.bottom, vh:innerHeight,
    inView:r?(r.top>=0 && r.bottom<=innerHeight+1):false,
    fieldKeys:Object.keys(fields).sort(),
    survivedParentHide:!!still && stillRect && stillRect.height>50
  }},null,2);
}})();
</script></body></html>"""
    OUT.write_text(page_html, encoding="utf-8")

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        page = browser.new_page(viewport={"width": 1200, "height": 700})
        page.goto(OUT.resolve().as_uri())
        page.wait_for_timeout(1000)
        text = page.inner_text("#out")
        page.screenshot(path=str(ROOT / "_probe" / "params_body_float_test.png"), full_page=True)
        browser.close()

    print(text)
    assert "NOTICE:" not in text, text
    data = json.loads(text[text.index("{") :])
    assert "参数调整 5" in data["btns"], data
    assert data["parentIsBody"] and not data["inRmenu"], data
    assert not data["popoverAttr"], data
    assert set(["二采步数", "采样步数", "时长", "分辨率", "视频比例"]).issubset(set(data["labels"])), data
    assert data["inView"] and data["h"] > 80, data
    assert data["survivedParentHide"], data
    assert len(data["fieldKeys"]) >= 5, data
    print("SELFTEST_OK")


if __name__ == "__main__":
    main()
