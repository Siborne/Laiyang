# -*- coding: utf-8 -*-
"""用火山方舟 Seedream 生成「机位 / 光位 / 纹样 / 图位」预设图。

用法（在 laiyang/ 目录下）：
    python tools/gen_presets.py            # 只补缺失的
    python tools/gen_presets.py --force    # 全部重出
    python tools/gen_presets.py --only camera light

密钥从 config.json 的 providers.ark 读取，不写死在脚本里。
产物落到 assets/presets/，文件名与 presets.py 的兜底图一致，
因此 preset 图存在时 presets.ensure_all() 会跳过手绘兜底。
"""

import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

import providers as prov_mod  # noqa: E402

OUT_DIR = os.path.join(ROOT, "assets", "presets")

CLAY = ("白色石膏质感的简约陶瓷杯，哑光白色粘土模型，无任何图案与文字，"
        "柔和均匀的棚拍柔光，浅灰色无缝背景，真实摄影质感，极简产品摄影")

# 参考图会被送进图生图，图里一旦有文字、箭头、标注就会跟着跑到成品上。
# 所以每张预设图都追加同一条硬约束，并在 prompt 末尾再强调一次。
NO_TEXT = ("画面中绝对不要出现任何文字、汉字、数字、字母、水印、箭头、指示线、"
           "图标、标签、边框、拼图分格；只有一张完整的照片。")

CAMERAS = {
    "front": "正面平视机位，镜头与杯口齐平，杯子居中，完整呈现正面轮廓",
    "angle45": "45 度俯拍机位，略微俯视，能看到杯口椭圆与正面，杯子居中偏下",
    "top": "垂直俯拍机位，正上方 90 度向下，杯口呈正圆，杯子平放于台面",
    "macro": "微距特写机位，镜头贴近杯身，只拍到局部釉面与口沿，浅景深虚化",
    "flat": "平铺陈列机位，镜头与台面平行，杯子侧躺在浅色台面上，横向构图",
    "back": "背面机位，从杯子后方拍摄，只能看到背面轮廓与把手反面",
    "side": "正侧机位，从杯子正侧面拍摄，把手在右侧，呈剪影式侧视轮廓",
    "low": "低角度仰拍机位，镜头低于杯底向上拍，杯子显得高大，背景为浅灰墙面",
}

LIGHTS = {
    "natural": "左上 45 度自然侧光，柔和光比，杯身左侧亮右侧暗，投影朝右下方",
    "rim": "侧逆光勾边，主光从右后方打来，杯口与把手边缘出现一圈明亮轮廓光，背景压暗",
    "studio": "顶部大面积柔光箱照明，光线均匀几乎无硬阴影，浅灰背景通透干净",
    "warm": "暖调暗场单侧光，深棕色背景，右前方一盏暖黄主光，杯身左侧沉入阴影",
    "backlit": "正逆光透射，光源在杯子正后方，杯口与杯壁透出亮边，背景为明亮光晕",
    "toplight": "正上方硬顶光，光线垂直落下，杯口内部形成明显明暗分界，台面投影短而深",
}

MOTIFS = {
    "荔枝": "岭南荔枝果实与枝叶，果实饱满、果皮鳞斑细密，工笔重彩，朱红与青绿对比",
    "佛手": "佛手柑果实，指状果瓣舒展，配佛手柑枝叶，金黄与墨绿，工笔设色",
    "荷莲": "荷花与莲蓬、荷叶，花瓣层叠，粉白渐变，叶脉清晰，工笔淡彩",
    "石榴": "裂开的石榴露出籽粒，配石榴花与枝叶，朱红与橙红，工笔重彩",
    "蝴蝶飞鸟": "西洋蝴蝶与飞鸟纹，翅纹细腻对称，蓝绿与金色，外销瓷上的中西合璧纹样",
    "金线织法": "广彩织金纹样，金线勾勒的缠枝花卉与几何开光，深红底描金，华丽细密",
    "满洲窗格": "岭南满洲窗彩色玻璃格心，冰裂纹与海棠格，青绿、琥珀、朱红玻璃，几何对称",
    "侨批印章": "侨批银信上的朱红印章与手写批注痕迹，方形印章、竖排边框、纸张纤维",
}

# 图位 = 构图模板，不是背景。用同一只白模杯放在不同位置，让人一眼看出
# 「商品占多大、放在哪、哪边留文案位」，和背景库区分开。
SLOTS = {
    "hero": "主图构图：杯子居中偏下，占画面高度约 78%，四周留白均匀，浅灰无缝背景",
    "selling": "卖点图构图：杯子位于画面左侧三分之一，右侧留出约 40% 的干净文字安全区",
    "detail": "细节图构图：镜头贴近杯身，杯口与釉面细节占满画面，局部特写，浅景深",
    "scene_34": "竖版场景构图：杯子放在木质桌面下方三分之一处，上方留出环境空间，3:4 竖幅",
    "scene_169": "横幅场景构图：杯子位于画面右侧三分之一，左侧留出标题区，16:9 横幅",
    "size": "尺寸对比构图：杯子正视位于画面左侧，右侧留出参照物与标注的位置",
    "gift": "礼盒构图：杯子与礼盒、绸带同框，杯子居中，礼盒在右后方虚化",
    "long": "详情长图构图：杯子位于画面上部，下方留出大段台面用于延展内容，竖向构图",
}

# 背景库 = 可复用的环境空镜，按场景气质分类，不带商品。
BACKGROUNDS = {
    "studio-white": ("棚拍", "纯白无缝影棚背景，浅灰地面过渡，柔和均匀顶光，画面干净空置"),
    "studio-grey": ("棚拍", "高级灰无缝影棚背景，细微渐变，柔和侧光，极简空置"),
    "studio-shadow": ("棚拍", "浅米色墙面与台面，一道斜切的窗影落在墙上，空置无物"),
    "wood-table": ("桌面", "深色老木桌面，背景虚化的木窗与竹帘，自然侧光，空置台面"),
    "linen": ("桌面", "米色亚麻布平铺台面，编织纹理清晰，柔和侧光形成自然褶皱，俯拍"),
    "stone": ("自然", "粗粝青石板台面，背景虚化的绿植与晨雾，自然光，空置"),
    "window-light": ("室内", "窗边木质台面，白色纱帘与虚化的绿植，午后斜射光斑，空置"),
    "dark-velvet": ("棚拍", "深墨绿丝绒布面，中央柔和光斑，四周渐暗，细腻绒面质感"),
    "red-silk": ("礼赠", "朱红色绸缎铺底，背景虚化的木质礼盒与金色丝带，暖黄柔光"),
    "gift-box": ("礼赠", "浅米色卡纸与打开的素色礼盒，麻绳与烫金边角虚化，柔和顶光"),
    "workshop": ("工坊", "木质工作台，背景虚化悬挂的手工具与麻绳卷，侧上方射灯，木屑可见"),
    "orchard": ("自然", "岭南果园枝叶与斑驳阳光，绿色虚化背景，前景粗木台面"),
    "tea-room": ("室内", "竹席与老木茶桌，旁边虚化盖碗与热水蒸汽，暖色侧光"),
    "gallery": ("室内", "纯白墙面与浅灰展台，顶部画廊射灯打出一束聚光，极简留白"),
    "street": ("自然", "城市老街水泥灰墙与柏油路面，午后斜射光，浅景深"),
    "trade-desk": ("复古", "深棕色柚木桌面，背景虚化的象牙折扇、黄铜航海仪与旧地图，暗金色调"),
}


def _cfg():
    cfg = prov_mod.load_config()
    item = (cfg.get("providers") or {}).get("ark") or {}
    if not item.get("api_key"):
        raise SystemExit("config.json 的 providers.ark.api_key 为空，先填密钥再跑。")
    return item


def _call(cfg, prompt, size="1024x1024", retries=3):
    body = {
        "model": cfg.get("model") or "doubao-seedream-5-0-flash-260915",
        "prompt": prompt,
        "response_format": "url",
        "size": size,
        "watermark": False,
    }
    req = urllib.request.Request(
        (cfg.get("base_url") or "https://ark.cn-beijing.volces.com/api/v3").rstrip("/")
        + "/images/generations",
        data=json.dumps(body).encode("utf-8"),
        headers={"Content-Type": "application/json",
                 "Authorization": "Bearer " + cfg["api_key"]},
        method="POST")
    last = None
    for attempt in range(retries):
        try:
            with urllib.request.urlopen(req, timeout=300) as r:
                payload = json.loads(r.read().decode("utf-8"))
            url = payload["data"][0]["url"]
            with urllib.request.urlopen(url, timeout=180) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            last = "HTTP %s %s" % (e.code, e.read()[:200].decode("utf-8", "ignore"))
        except Exception as e:
            last = str(e)
        time.sleep(2 + attempt * 3)
    raise RuntimeError(last)


def _save(name, raw):
    from PIL import Image
    import io
    im = Image.open(io.BytesIO(raw)).convert("RGB")
    os.makedirs(OUT_DIR, exist_ok=True)
    fp = os.path.join(OUT_DIR, name + ".png")
    im.save(fp, "PNG", optimize=True)
    return fp, im.size


def build_jobs(force):
    jobs = []
    for key, desc in CAMERAS.items():
        jobs.append(("camera-" + key,
                     "产品摄影机位示例照片：%s。%s。%s" % (desc, CLAY, NO_TEXT), "1024x1024"))
    for key, desc in LIGHTS.items():
        jobs.append(("light-" + key,
                     "产品摄影光位示例照片：%s。%s。%s" % (desc, CLAY, NO_TEXT), "1024x1024"))
    for key, desc in MOTIFS.items():
        jobs.append(("motif-" + key,
                     "中国传统装饰纹样平铺图案：%s。宣纸底色，构图饱满，"
                     "可无缝平铺的织物/瓷器纹样，高清细节，%s" % (desc, NO_TEXT),
                     "1024x1024"))
    for key, desc in SLOTS.items():
        size = "1024x1024" if key not in ("scene_34", "scene_169") else (
            "960x1280" if key == "scene_34" else "1280x720")
        jobs.append(("slot-" + key,
                     "电商构图模板示意图：%s。%s。真实摄影质感，构图清晰，高清。%s"
                     % (desc, CLAY, NO_TEXT), size))
    for key, (group, desc) in BACKGROUNDS.items():
        size = "1024x1024"
        if key == "scene_34":
            size = "960x1280"
        jobs.append(("bg-" + key,
                     "电商商品摄影背景空镜：%s。画面中没有任何商品、没有人物、没有文字，"
                     "真实摄影质感，高清。" % desc, size))
    if force:
        return jobs
    return [j for j in jobs if not os.path.exists(os.path.join(OUT_DIR, j[0] + ".png"))]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--only", nargs="*", default=None,
                    choices=["camera", "light", "motif", "slot", "bg"])
    ap.add_argument("--workers", type=int, default=5)
    args = ap.parse_args()

    cfg = _cfg()
    jobs = build_jobs(args.force)
    if args.only:
        jobs = [j for j in jobs if j[0].split("-")[0] in args.only]
    if not jobs:
        print("没有需要生成的预设图。")
        return
    print("待生成 %d 张，并发 %d" % (len(jobs), args.workers))

    def run(job):
        name, prompt, size = job
        t0 = time.time()
        try:
            raw = _call(cfg, prompt, size)
            fp, dim = _save(name, raw)
            print("  ok   %-18s %sx%s  %.1fs" % (name, dim[0], dim[1], time.time() - t0))
            return True
        except Exception as e:
            print("  FAIL %-18s %s" % (name, e))
            return False

    ok = 0
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        for r in pool.map(run, jobs):
            ok += 1 if r else 0
    print("完成 %d/%d" % (ok, len(jobs)))
    if ok != len(jobs):
        sys.exit(1)


if __name__ == "__main__":
    main()
