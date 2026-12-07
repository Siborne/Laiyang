# -*- coding: utf-8 -*-
"""把来样构建成可静态托管的纯前端包。

输出：
  dist/                   可直接放到 GitHub Pages / 任意静态托管
  laiyang-static.zip      上传用单文件（目标 < 50MB）

运行：
  cd laiyang
  python tools/build_static.py

注意：这个脚本只做构建，不是运行时后端。dist 里没有 server.py 依赖。
"""

import json
import os
import re
import shutil
import sys
import urllib.parse
import zipfile
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
WORK = ROOT.parent
WEB = ROOT / "web"
ASSETS = ROOT / "assets"
DIST = WORK / "dist"
ZIP_PATH = WORK / "laiyang-static.zip"

sys.path.insert(0, str(ROOT))
import figures  # noqa: E402
import pipeline  # noqa: E402
import server  # noqa: E402


def map_rel(value):
    """源码 rel -> 静态包 rel；预设/主体改为 WebP，历史图保留 jpg。"""
    if not isinstance(value, str):
        return value
    if value.startswith("/api/img?p="):
        raw = urllib.parse.parse_qs(urllib.parse.urlsplit(value).query).get("p", [""])[0]
        return map_rel(raw)
    if value.startswith("laiyang/assets/"):
        rel = value[len("laiyang/"):]
        if rel.startswith("assets/presets/") or rel.startswith("assets/subjects/"):
            rel = os.path.splitext(rel)[0] + ".webp"
        return rel
    return value


def map_tree(value):
    if isinstance(value, dict):
        return {k: map_tree(v) for k, v in value.items()}
    if isinstance(value, list):
        return [map_tree(v) for v in value]
    return map_rel(value)


def build_state():
    state = pipeline.catalog()
    state["demo_product"] = map_rel(
        os.path.relpath(server.DEMO_PRODUCT, str(WORK)).replace("\\", "/")
    ) if os.path.exists(server.DEMO_PRODUCT) else None
    state["slots"] = [
        {
            "key": k,
            "label": v["label"],
            "ratio": v["ratio"],
            "note": v["note"],
            "layout": v.get("layout", ""),
            "preset": state.get("slot_presets", {}).get(k),
            "presets": state.get("slot_presets_by_cat", {}).get(k, {}),
        }
        for k, v in figures.SLOTS.items()
    ]
    state["default_slots"] = figures.DEFAULT_SLOTS
    state["ratios"] = list(figures.RATIOS.keys()) + ["750:N"]
    state["library"] = server._library()
    state["background_meta"] = {
        k: {"label": v["label"], "group": v["group"], "suffix": v["suffix"]}
        for k, v in pipeline.BACKGROUNDS.items()
    }
    state["narrative_meta"] = figures.NARRATIVES
    state["ratio_sizes"] = {k: list(v) for k, v in figures.RATIOS.items()}
    state["ratio_sizes"]["750:N"] = [750, 1000]
    state["default_provider"] = "mock"
    return {"version": 1, "state": map_tree(state)}


def write_web():
    if DIST.exists():
        shutil.rmtree(DIST)
    DIST.mkdir(parents=True)
    for name in ("app.js", "client-core.js", "style.css"):
        shutil.copy2(WEB / name, DIST / name)

    html = (WEB / "index.html").read_text(encoding="utf-8")
    html = html.replace('href="/web/style.css"', 'href="style.css"')
    html = html.replace(
        '<script src="/web/app.js"></script>',
        '<script>window.LAIYANG_ASSET_BASE = "assets/";</script>\n'
        '<script src="client-core.js"></script>\n'
        '<script src="app.js"></script>',
    )
    # 三百年页里的历史图原来是 /api/img?p=laiyang%2Fassets%2Fhistory%2F...
    html = re.sub(
        r"/api/img\?p=laiyang%2Fassets%2Fhistory%2F([^\"]+)",
        r"assets/history/\1",
        html,
    )
    (DIST / "index.html").write_text(html, encoding="utf-8")
    (DIST / "README.txt").write_text(
        "来样纯前端包\n\n"
        "把整个目录放到静态服务器 / GitHub Pages 即可。\n"
        "本地预览可用任意静态服务器：\n"
        "  python -m http.server 8000\n"
        "然后打开 http://127.0.0.1:8000/\n\n"
        "生图 API Key 保存在浏览器 localStorage，不会上传到服务器。\n",
        encoding="utf-8",
    )


def copy_assets():
    out = DIST / "assets"
    out.mkdir()
    for sub in ("presets", "subjects"):
        src = ASSETS / sub
        dst = out / sub
        dst.mkdir()
        for p in src.iterdir():
            if p.suffix.lower() not in (".png", ".jpg", ".jpeg", ".webp"):
                continue
            if p.suffix.lower() == ".webp":
                shutil.copy2(p, dst / p.name)
                continue
            im = Image.open(p)
            target = dst / (p.stem + ".webp")
            im.save(target, "WEBP", quality=85, method=6)
    hist = ASSETS / "history"
    if hist.exists():
        shutil.copytree(hist, out / "history")
    # 抠图运行库与模型：与 assets 平级，client-core.js 按 assets/../vendor 取。
    vendor = DIST / "vendor"
    shutil.copytree(WEB / "vendor", vendor)


def make_zip():
    if ZIP_PATH.exists():
        ZIP_PATH.unlink()
    # 用 zip 根目录为 dist，上传后解压就是 index.html 在根。
    with zipfile.ZipFile(ZIP_PATH, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as z:
        for p in sorted(DIST.rglob("*")):
            if p.is_file():
                z.write(p, p.relative_to(DIST).as_posix())


def main():
    data = build_state()
    write_web()
    copy_assets()
    (DIST / "data.json").write_text(
        json.dumps(data, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    make_zip()
    size = ZIP_PATH.stat().st_size / 1024 / 1024
    print("dist:", DIST)
    print("zip :", ZIP_PATH)
    print("size: %.2f MB" % size)
    if size > 50:
        raise SystemExit("ZIP 超过 50MB，请继续压缩素材")


if __name__ == "__main__":
    main()
