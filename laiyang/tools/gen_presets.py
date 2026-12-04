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

# 每个品类用自己的一件「白模」当参照物，机位与构图不再全部拿杯子凑数。
# 这样服装品类看到的是衣服、茶叶品类看到的是茶罐，构图语义才对得上。
CATEGORY_MODELS = {
    "ceramic": ("一只白瓷直筒杯，圆柱杯身、平口、无把手、无杯盖，杯身素净无图案，"
                "哑光白釉，单只，造型左右前后完全对称"),
    "apparel": ("一件米白色亚麻长袖连衣裙，V 领，自然垂坠，无图案，单件"),
    "tea": ("一个素面锡制圆柱茶叶罐，哑光金属，无标签无文字，单只"),
    "craft": ("一把素面竹制折扇，半展开，原竹扇骨与宣纸扇面，无图案"),
    "produce": ("一小串带枝叶的新鲜荔枝，果实饱满，果皮自然鳞斑"),
}

CATEGORY_POSE = {
    "ceramic": "",
    "apparel": "服装用隐形人台立体撑起，保持自然垂坠。",
    "tea": "茶叶罐直立摆放，保持完整轮廓，罐盖与罐身同轴对齐。",
    "craft": "折扇半展开平放在台面上，扇骨与扇面完整可见。",
    "produce": "荔枝带枝叶自然摆放，果实完整不切开。",
}


def pose_for(cat, kind, key):
    """按品类 + 机位/构图给出摆放方式。

    服装是唯一需要区分的：平铺俯视与细节才平放，其余机位都立在隐形人台上，
    否则「主图」会变成一张平铺图，和「平视机位」自相矛盾。
    """
    base = CATEGORY_POSE.get(cat, "")
    if cat != "apparel":
        return base
    if kind == "camera" and key in ("top", "flat"):
        return "服装平铺在浅灰台面上，袖口与裙摆自然铺开，不出现人体与衣架。"
    if kind == "slot" and key == "detail":
        return "镜头贴近面料，只拍织物纹理、缝线与领口工艺，不出现完整衣服。"
    return base

# 参考图会被送进图生图，图里一旦有文字、箭头、标注就会跟着跑到成品上。
# 所以每张预设图都追加同一条硬约束，并在 prompt 末尾再强调一次。
NO_TEXT = ("画面中绝对不要出现任何文字、汉字、数字、字母、水印、箭头、指示线、"
           "图标、标签、边框、拼图分格；只有一张完整的照片。")

CAMERAS = {
    "front": "正面 0 度平视机位，镜头与商品中部齐平，商品居中，完整呈现正面轮廓",
    "angle45": "左前方 45 度机位，同时看到顶面、正面与左侧面，商品居中偏下",
    "right45": "右前方 45 度机位，同时看到顶面、正面与右侧面，商品居中偏下",
    "side": "正侧 90 度机位，从商品正侧面拍摄，只能看到侧视轮廓，看不到正面",
    "back": "正后方 180 度机位，从商品背后拍摄，只能看到背面轮廓",
    "back45": "左后方 135 度机位，看到背面与左侧面，正面完全不可见",
    "top": "垂直正俯机位，镜头在商品正上方 90 度向下，完整看到顶面",
    "high45": "高位俯拍机位，镜头约 60 度向下，顶面明显，台面大面积入镜",
    "low": "低角度仰拍机位，镜头低于商品底部向上拍，商品显得高大挺拔，背景为浅灰墙面",
    "eye": "与商品中部齐平的平视中景机位，商品占画面约六成，四周留出浅灰环境",
    "macro": "微距特写机位，镜头极度贴近商品表面，只拍到局部材质与工艺细节，背景完全虚化",
    "closeup": "近景机位，商品占满画面八成以上，边缘略微出画，强调体量",
    "flat": "平铺俯视机位，镜头垂直向下，商品平放在浅色台面上，横向构图",
    "tilt": "倾斜构图机位，镜头轻微侧倾约 15 度，商品沿对角线摆放，画面有动感",
    "wide": "广角环境机位，商品只占画面约三成，大量浅灰环境与台面入镜，透视略夸张",
}

LIGHTS = {
    "natural": "左上 45 度自然侧光，柔和光比，商品左侧亮右侧暗，投影朝右下方",
    "studio": "顶部大面积柔光箱照明，光线均匀几乎无硬阴影，浅灰背景通透干净",
    "rim": "侧逆光勾边，主光从右后方打来，商品边缘出现一圈明亮轮廓光，背景压暗",
    "backlit": "正逆光透射，光源在商品正后方，边缘透出亮边，背景为明亮光晕",
    "toplight": "正上方硬顶光，光线垂直落下，顶面形成明显明暗分界，台面投影短而深",
    "sideleft": "左侧低位硬光横扫，商品右侧沉入浓重阴影，明暗对比强烈",
    "underlight": "底部向上脚光，底部发亮，阴影向上投射，戏剧化",
    "window": "单侧窗光，带窗棂形状的光斑落在台面上，柔和但有明确方向",
    "warm": "3200K 暖黄灯光，整体色温偏暖，深棕色背景，温馨克制",
    "cool": "6500K 冷白灯光，整体色调偏青蓝，干净利落，科技感",
    "blue": "深蓝单色氛围光，背景深蓝，商品边缘带蓝色轮廓光，冷峻",
    "cyan": "左青右蓝双色轮廓光，背景近黑，商品中部保持中性色，赛博质感",
    "neon": "洋红与青绿霓虹双色光从左右两侧打来，背景深色带彩色光晕，潮流感",
    "sunset": "日落低角度金色阳光，暖橙色调，长投影，空气中有暖雾",
    "moon": "夜晚月光冷调照明，低照度青灰色，投影柔和绵长",
    "candle": "单支蜡烛作为唯一光源，暖橙色小范围照明，四周迅速衰减到黑",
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

# 构图 = 构图模板，不是背景。每个品类用自己的一件白模放在不同位置，
# 让人一眼看出「商品占多大、放在哪、哪边留文案位」，和背景库区分开。
SLOTS = {
    "hero": "主图构图：商品居中偏下，占画面高度约 78%，四周留白均匀，浅灰无缝背景",
    "selling": "卖点图构图：商品位于画面左侧三分之一，右侧留出约 40% 的干净文字安全区",
    "detail": "细节图构图：镜头贴近商品表面，材质与工艺细节占满画面，局部特写，浅景深",
    "scene_34": "竖版场景构图：商品放在木质桌面下方三分之一处，上方留出环境空间，3:4 竖幅",
    "scene_169": "横幅场景构图：商品位于画面右侧三分之一，左侧留出标题区，16:9 横幅",
    "size": "尺寸对比构图：商品正视位于画面左侧，右侧留出参照物与标注的位置",
    "gift": "礼盒构图：商品与礼盒、绸带同框，商品居中，礼盒在右后方虚化",
    "long": "详情长图构图：商品位于画面上部，下方留出大段台面用于延展内容，竖向构图",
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

# 品类预设商品：每个品类 6 个白底商品照，用来替代「只有一张演示图」。
# 生成时要求纯白背景 + 居中完整，方便走白底快通道抠像。
SUBJECTS = {
    "ceramic": [
        ("ceramic-cup", "白瓷山水纹茶杯，直筒杯型，青花山水纹，单只"),
        ("ceramic-vase", "白瓷梅瓶，小口丰肩，釉下青花缠枝莲纹"),
        ("ceramic-plate", "白瓷圆盘，浅口，盘心手绘广彩花鸟，金边"),
        ("ceramic-teapot", "白瓷提梁茶壶，圆腹短流，壶身青花山水"),
        ("ceramic-bowl", "白瓷斗笠碗，敞口斜壁，内壁描金莲花"),
        ("ceramic-cup-saucer", "白瓷盖碗与茶托三件套，盖钮描金"),
    ],
    "apparel": [
        ("apparel-dress", "米白色亚麻连衣裙，长袖，V 领，自然垂坠，平铺展示"),
        ("apparel-shirt", "白色棉麻立领衬衫，长袖，宽松版型，平铺展示"),
        ("apparel-jacket", "靛蓝植物染短款外套，对襟盘扣，平铺展示"),
        ("apparel-skirt", "深灰羊毛半身长裙，A 字版型，平铺展示"),
        ("apparel-scarf", "朱红真丝长条丝巾，对角折叠后自然垂落，四边手工卷边，织物柔软有褶皱"),
        ("apparel-bag", "米色帆布托特包，双提手，正面素净"),
    ],
    "tea": [
        ("tea-canister", "素面锡制茶叶罐，圆柱形，哑光金属，单只"),
        ("tea-cake", "普洱圆茶饼，白色棉纸包裹，正面贴方形红色标签，饼形圆整"),
        ("tea-gaiwan", "白瓷盖碗，敞口，碗身素净"),
        ("tea-caddy", "竹制茶叶收纳盒，抽拉盖，原竹色"),
        ("tea-cup-set", "两只白瓷品茗杯，薄胎，杯口微撇"),
        ("tea-scoop", "竹制茶则与茶匙一套，原竹纹理"),
    ],
    "craft": [
        ("craft-coaster", "方形陶瓷杯垫，广彩花鸟纹样，圆角"),
        ("craft-bookmark", "黄铜书签，镂空满洲窗格纹，细长条"),
        ("craft-fan", "折扇，素面宣纸扇面，竹制扇骨"),
        ("craft-frame", "小型木质相框，原木色，竖版"),
        ("craft-pouch", "棉麻束口小袋，抽绳，素色"),
        ("craft-lamp", "陶瓷台灯，圆柱形灯罩，米白哑光釉，木质底座"),
    ],
    "produce": [
        ("produce-lychee", "增城荔枝，带枝叶，一小串，果实饱满"),
        ("produce-longan", "储良龙眼，带枝叶，一小串"),
        ("produce-orange", "四会砂糖橘，带叶，三只"),
        ("produce-tea-leaf", "凤凰单丛干茶，条索紧结，一小堆"),
        ("produce-mushroom", "干香菇，菌盖厚实，一小堆"),
        ("produce-honey", "荔枝蜜玻璃罐，金色蜜体，金属盖"),
    ],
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
    # 机位与构图按品类各出一套，文件名 camera-{cat}-{key} / slot-{cat}-{key}。
    for cat, model in CATEGORY_MODELS.items():
        for key, desc in CAMERAS.items():
            pose = pose_for(cat, "camera", key)
            jobs.append(("camera-%s-%s" % (cat, key),
                         "产品摄影机位示例照片：%s。被摄商品是%s。%s"
                         "浅灰无缝背景，真实摄影质感，极简产品摄影。%s"
                         % (desc, model, pose, NO_TEXT),
                         "1024x1024"))
    # 光位也按品类出图：否则卖服饰时，光位参考里却是一只杯子。
    for cat, model in CATEGORY_MODELS.items():
        for key, desc in LIGHTS.items():
            pose = pose_for(cat, "light", key)
            jobs.append(("light-%s-%s" % (cat, key),
                         "产品摄影光位示例照片：%s。被摄商品是%s。%s"
                         "真实摄影质感，极简产品摄影。%s" % (desc, model, pose, NO_TEXT),
                         "1024x1024"))
    for key, desc in MOTIFS.items():
        jobs.append(("motif-" + key,
                     "中国传统装饰纹样平铺图案：%s。宣纸底色，构图饱满，"
                     "可无缝平铺的织物/瓷器纹样，高清细节，%s" % (desc, NO_TEXT),
                     "1024x1024"))
    for cat, model in CATEGORY_MODELS.items():
        for key, desc in SLOTS.items():
            pose = pose_for(cat, "slot", key)
            size = "1024x1024" if key not in ("scene_34", "scene_169") else (
                "960x1280" if key == "scene_34" else "1280x720")
            jobs.append(("slot-%s-%s" % (cat, key),
                         "电商构图模板示意图：%s。被摄商品是%s。%s"
                         "真实摄影质感，构图清晰，高清。%s"
                         % (desc, model, pose, NO_TEXT), size))
    for key, (group, desc) in BACKGROUNDS.items():
        size = "1024x1024"
        if key == "scene_34":
            size = "960x1280"
        jobs.append(("bg-" + key,
                     "电商商品摄影背景空镜：%s。画面中没有任何商品、没有人物、没有文字，"
                     "真实摄影质感，高清。" % desc, size))
    for cat, items in SUBJECTS.items():
        for key, desc in items:
            jobs.append(("subj-" + key,
                         "电商商品白底图：%s。纯白无缝背景，商品居中完整呈现，占画面约八成，"
                         "柔和均匀棚拍光，真实摄影质感，高清，无文字无水印，无道具，无手。" % desc,
                         "1024x1024"))
    if force:
        return jobs
    return [j for j in jobs if not os.path.exists(os.path.join(OUT_DIR, j[0] + ".png"))]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--only", nargs="*", default=None,
                    choices=["camera", "light", "motif", "slot", "bg", "subj"])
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
