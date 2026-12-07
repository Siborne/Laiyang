# -*- coding: utf-8 -*-
"""来样 LAIYANG · 图位与输出规格

一个「来样单」不是几张同尺寸的图，而是按电商平台图位排好的一整套。
这里集中定义图位、画幅、光位，以及每张图的生成提示词后缀。
"""

import re


# 图位定义：key、中文名、比例、最小短边、用途
# 图位是「构图」而不是「背景」：它规定商品占比、位置、文字安全区。
# 背景是另一组可替换的空镜素材（见 pipeline.BACKGROUNDS）。
SLOTS = {
    "hero": {"label": "主图", "ratio": "1:1", "min_edge": 1000,
             "note": "浅底，商品占 75–85%，居中偏下，无文字无水印",
             "layout": "居中偏下 · 占比 78%"},
    "selling": {"label": "卖点图", "ratio": "1:1", "min_edge": 1000,
                "note": "商品偏左，右侧留三行卖点安全区",
                "layout": "左三分 · 右侧文案区 40%"},
    "detail": {"label": "细节图", "ratio": "1:1", "min_edge": 1200,
               "note": "微距，工艺可辨，浅景深",
               "layout": "局部特写 · 满幅"},
    "scene_34": {"label": "场景图 3:4", "ratio": "3:4", "min_edge": 1200,
                 "note": "使用情境，可作详情页首图",
                 "layout": "竖幅 · 下方三分之一落位"},
    "scene_169": {"label": "场景图 16:9", "ratio": "16:9", "min_edge": 1280,
                  "note": "横幅位 / 店铺头图",
                  "layout": "横幅 · 右三分 · 左侧标题区"},
    "size": {"label": "尺寸对比", "ratio": "1:1", "min_edge": 1000,
             "note": "参照物或标注，商品在左",
             "layout": "左三分 · 右侧标注位"},
    "gift": {"label": "礼盒图", "ratio": "1:1", "min_edge": 1000,
             "note": "礼赠叙事，商品与礼盒同框",
             "layout": "居中 · 礼盒右后虚化"},
    "long": {"label": "详情长图", "ratio": "750:N", "min_edge": 750,
             "note": "多图拼接模板，商品在上部",
             "layout": "竖向 · 上部落位 · 下方延展"},
}

DEFAULT_SLOTS = ["hero", "selling", "detail", "scene_34", "scene_169", "gift"]

RATIOS = {
    "1:1": (1024, 1024),
    "3:4": (960, 1280),
    "16:9": (1280, 720),
}

# 生成模型的最小出图面积（火山方舟实测：<921600 像素会直接 400）。
# 750×1000 的长图不满足，所以生图时先按此下限放大，最后再回缩到交付尺寸。
MIN_GEN_AREA = 921600

# 四种叙事滤镜 + 一个中性商拍基线。叙事只改背景/光线/道具语气，不改商品像素。
NARRATIVES = {
    "standard": {
        "label": "标准商拍",
        "audience": "通用货架",
        "suffix": "整体保持中性、干净、可复现的电商商拍语气，避免过度风格化。",
    },
    "export": {
        "label": "外销复古",
        "audience": "收藏 / 文化礼赠",
        "suffix": "十八世纪广州十三行外销贸易气质：深木、黄铜、旧地图、暗金色单侧光，古典而克制。",
    },
    "gifting": {
        "label": "国潮礼赠",
        "audience": "节日送礼",
        "suffix": "朱红、宣纸、礼盒、绸带与吉祥纹样，暖光，喜庆但不俗艳，突出礼赠仪式感。",
    },
    "daily": {
        "label": "日常餐桌",
        "audience": "自用 / 复购",
        "suffix": "真实生活桌面、自然窗光、轻微使用痕迹，克制的生活感，不摆拍过度。",
    },
    "craft": {
        "label": "工艺溯源",
        "audience": "非遗 / 手作人群",
        "suffix": "工坊现场、手工具、釉料与木屑，侧上方工作灯，强调工艺过程与材质细节。",
    },
}

# 机位：既写进提示词，也轻微改变合成比例与落点，保证不是“只改文案”。
CAMERAS = {
    # 视角按「水平环绕 × 俯仰」拆开，避免多张图看起来是同一个角度。
    "front": {"label": "正视 0°", "group": "水平环绕",
              "suffix": "平视正视机位，镜头与商品中部齐平，正面完整呈现。",
              "scale": 1.0, "base_y": 0},
    "angle45": {"label": "左前 45°", "group": "水平环绕",
                "suffix": "左前方 45 度机位，同时看到正面与左侧面，呈三点透视。",
                "scale": 0.96, "base_y": 8},
    "right45": {"label": "右前 45°", "group": "水平环绕",
                "suffix": "右前方 45 度机位，同时看到正面与右侧面，把手位于画面左侧。",
                "scale": 0.96, "base_y": 8},
    "side": {"label": "正侧 90°", "group": "水平环绕",
             "suffix": "正侧 90 度机位，从商品正侧面拍摄，只剩侧视轮廓，看不到正面纹样。",
             "scale": 1.02, "base_y": 2},
    "back": {"label": "正后 180°", "group": "水平环绕",
             "suffix": "正后方 180 度机位，从商品背后拍摄，呈现背面轮廓。",
             "scale": 1.0, "base_y": 4},
    "back45": {"label": "左后 135°", "group": "水平环绕",
               "suffix": "左后方 135 度机位，看到背面与左侧面，正面完全不可见。",
               "scale": 0.98, "base_y": 6},
    "top": {"label": "正俯 90°", "group": "俯仰",
            "suffix": "垂直正俯机位，镜头在商品正上方 90 度向下，看到完整顶面。",
            "scale": 0.92, "base_y": 16},
    "high45": {"label": "高位 60°", "group": "俯仰",
               "suffix": "高位俯拍机位，镜头约 60 度向下，商品顶面占比较大，台面可见。",
               "scale": 0.94, "base_y": 12},
    "low": {"label": "低角仰拍", "group": "俯仰",
            "suffix": "低角度仰拍机位，镜头低于商品底部向上拍，商品显得高大挺拔。",
            "scale": 1.06, "base_y": 10},
    "eye": {"label": "齐眼中景", "group": "距离",
            "suffix": "与商品中部齐平的平视中景机位，商品占画面约六成，四周留出环境。",
            "scale": 0.86, "base_y": 4},
    "macro": {"label": "微距特写", "group": "距离",
              "suffix": "微距特写机位，镜头贴近商品局部，只拍到纹样与材质，浅景深虚化。",
              "scale": 1.12, "base_y": -6},
    "closeup": {"label": "近景半身", "group": "距离",
                "suffix": "近景机位，商品占满画面八成以上，边缘略微出画，强调体量。",
                "scale": 1.16, "base_y": 6},
    "flat": {"label": "平铺俯视", "group": "陈列",
             "suffix": "平铺陈列机位，镜头垂直向下，商品与台面平行摆放，横向构图。",
             "scale": 0.94, "base_y": 12},
    "tilt": {"label": "倾斜构图", "group": "陈列",
             "suffix": "倾斜机位，镜头轻微侧倾 15 度，画面呈对角线构图，有动感。",
             "scale": 0.98, "base_y": 8},
    "wide": {"label": "广角环境", "group": "距离",
             "suffix": "广角机位，商品只占画面约三成，大量环境入镜，透视略夸张。",
             "scale": 0.72, "base_y": 10},
}

LIGHTS = {
    # 前半是「光位」（方向 / 软硬），后半是「灯色」（色温 / 彩色光效）。
    "natural": {"label": "自然侧光", "group": "光位",
                "suffix": "自然侧光从左上 45 度照入，柔和过渡，保留真实材质高光。"},
    "studio": {"label": "棚拍柔光", "group": "光位",
               "suffix": "顶部大面积柔光箱均匀照明，几乎无硬阴影，低对比，干净通透。"},
    "rim": {"label": "侧逆光勾边", "group": "光位",
            "suffix": "侧逆光从右后方打来，勾出主体边缘亮线，背景压暗，轮廓清晰。"},
    "backlit": {"label": "正逆光透射", "group": "光位",
                "suffix": "正逆光从主体正后方透射，边缘发亮，背景形成明亮光晕。"},
    "toplight": {"label": "顶部硬光", "group": "光位",
                 "suffix": "正上方硬质顶光垂直落下，投影短而深，明暗分界明确。"},
    "sideleft": {"label": "左侧硬光", "group": "光位",
                 "suffix": "左侧低位硬光横扫，右侧落入深阴影，明暗对比强烈。"},
    "underlight": {"label": "底部脚光", "group": "光位",
                   "suffix": "底部向上脚光，阴影向上投射，戏剧化，略带神秘感。"},
    "window": {"label": "窗光", "group": "光位",
               "suffix": "单侧窗光，光斑带窗棂形状落在台面，柔和但有方向感。"},
    "warm": {"label": "暖光 3200K", "group": "灯色",
             "suffix": "3200K 暖黄灯光，色温偏暖，背景深色，温馨克制。"},
    "cool": {"label": "冷光 6500K", "group": "灯色",
             "suffix": "6500K 冷白灯光，色调偏青蓝，干净利落，科技感。"},
    "blue": {"label": "蓝光氛围", "group": "灯色",
             "suffix": "深蓝单色氛围光，背景深蓝，主体边缘带蓝色轮廓光，冷峻。"},
    "cyan": {"label": "青蓝双色", "group": "灯色",
             "suffix": "左青右蓝双色轮廓光，背景近黑，赛博质感，主体中部保持中性白。"},
    "neon": {"label": "霓虹撞色", "group": "灯色",
             "suffix": "洋红与青绿霓虹双色光从两侧打来，背景深色带彩色光晕，潮流感。"},
    "sunset": {"label": "日落金光", "group": "灯色",
               "suffix": "日落时分的低角度金色阳光，暖橙色调，长投影，空气中有暖雾。"},
    "moon": {"label": "月光冷调", "group": "灯色",
             "suffix": "夜晚月光冷调照明，低照度，青灰色，投影柔和绵长。"},
    "candle": {"label": "烛光暖点", "group": "灯色",
               "suffix": "单支蜡烛作为唯一光源，暖橙色小范围照明，四周迅速衰减到黑。"},
}

# 每品类四个场景的语义：main 主场景、detail 细节、alt 横幅/陈列、gift 礼赠
CATEGORY_SCENES = {
    "ceramic": {"main": "ceramic_daily", "detail": "ceramic_macro",
                "alt": "ceramic_trade", "gift": "ceramic_gift"},
    "apparel": {"main": "apparel_white", "detail": "apparel_detail",
                "alt": "apparel_street", "gift": "apparel_flat"},
    "tea": {"main": "tea_table", "detail": "tea_mountain",
            "alt": "tea_cellar", "gift": "tea_gift"},
    "craft": {"main": "craft_desk", "detail": "craft_workshop",
              "alt": "craft_booth", "gift": "craft_gift"},
    "produce": {"main": "produce_orchard", "detail": "produce_basket",
                "alt": "produce_table", "gift": "produce_gift"},
}

# 图位 → 场景语义
SLOT_SCENE = {
    "hero": "main",
    "selling": "main",
    "detail": "detail",
    "scene_34": "main",
    "scene_169": "alt",
    "size": "main",
    "gift": "gift",
    "long": "main",
}


def slot_scene_key(category, slot):
    """把图位映射到具体品类场景 key；没有对应场景时回退到该品类第一个场景。"""
    scenes = CATEGORY_SCENES.get(category) or CATEGORY_SCENES["ceramic"]
    return scenes.get(SLOT_SCENE.get(slot, "main"), scenes["main"])


# 纹样落位：纹样是「商品表面的花纹」，不是背景贴图。
# 每个品类说明纹样该落在商品的哪一面、怎么顺着器型走。
# 农产品没有可承印的器表，纹样只作为礼盒 / 包装 / 垫布出现，且必须让用户确认。
MOTIF_SURFACE = {
    "ceramic": {
        "surface": "器物外壁",
        "how": "纹样顺着器型弧度包裹，口沿与足底留一圈白边；釉面高光与开片仍可见。",
        "avoid": "不要贴到背景、桌面或阴影里，不要做成贴纸感。",
        "default": True,
    },
    "apparel": {
        "surface": "面料表面",
        "how": "纹样随布料褶皱起伏，印花边缘有纤维感；接缝与走线处自然断开。",
        "avoid": "不要浮在衣服前面，不要像贴纸一样平铺，不要盖住拉链与纽扣。",
        "default": True,
    },
    "tea": {
        "surface": "罐身 / 盒面",
        "how": "纹样落在罐身或盒面的平面与弧面上，标签与封口保持清晰。",
        "avoid": "不要盖住生产信息与封签，不要贴到茶叶本身。",
        "default": True,
    },
    "craft": {
        "surface": "器物表面",
        "how": "纹样随材质走：木纹上略透底，布面上有织纹，金属上偏蚀刻。",
        "avoid": "不要盖住功能结构，不要做成印刷贴纸。",
        "default": True,
    },
    "produce": {
        "surface": "礼盒 / 包装 / 垫布",
        "how": "农产品本体不吃纹样；纹样只出现在礼盒、包装纸、垫布或背景织物上。",
        "avoid": "不要画在果皮、叶片或果肉上，不要改变农产品本身的颜色与形态。",
        "default": False,
    },
}


def motif_prompt(category, motif_name, confirmed=False):
    """纹样落到商品表面的提示词。

    返回 (prompt, warning)。warning 非空时，前端要先让用户确认再发样——
    农产品这类没有器表的品类，纹样只能落在包装上，不能默认套用。
    """
    name = (motif_name or "").strip()
    if not name:
        return "", ""
    cfg = MOTIF_SURFACE.get(category) or MOTIF_SURFACE["ceramic"]
    if not cfg["default"] and not confirmed:
        return "", ("「%s」没有可承印的器表，纹样只能落在%s上。确认后再发样。"
                    % (name, cfg["surface"]))
    return ("商品表面纹样：把「%s」母题作为真实材质花纹施加在%s上，%s%s"
            "商品本身的器型、底色与材质不变；若原有花纹，用本纹样替换原有装饰。"
            "纹样要跟随商品透视与光照，与商品是一体的，不是后期贴图。"
            % (name, cfg["surface"], cfg["how"], cfg["avoid"])), ""


def size_for(slot, ratio=None):
    if slot == "long":
        return (750, 1000)
    r = ratio or SLOTS[slot]["ratio"]
    return RATIOS.get(r, RATIOS["1:1"])


def slot_prompt(slot, light="natural", extra="", narrative="standard", camera="front",
                scene_suffix=True, ratio=None):
    """图位对应的构图要求，拼到场景 prompt 后面。

    scene_suffix=False 用于「用户已选背景」的情况：叙事只给气质词，不再重复
    描述环境（否则会跟背景库打架，比如选了纯白影棚却出现旧地图与黄铜）。
    """
    base = {
        "hero": "电商主图构图，商品居中偏下，占画面 75–85%，四周留白均匀，无文字无水印。",
        "selling": "电商卖点图构图，商品略偏左，右侧留出三行文字安全区，背景干净，无文字。",
    "detail": "电商细节图构图，微距贴近商品局部：只拍釉面、纹样、口沿或工艺接缝，"
              "占满画面，浅景深虚化背景，不要拍完整商品，无文字。",
        "scene_34": "电商竖版场景图构图，商品置于真实使用情境中，{ratio} 竖幅，下部留白，无文字。",
        "scene_169": "电商横幅场景图构图，商品偏右，左侧留出标题区，{ratio} 横幅，无文字。",
        "size": "电商尺寸对比图构图，商品正视完整呈现，旁边留出参照物与标注位置，浅灰背景，无文字。",
        "gift": "电商礼盒图构图，商品与礼盒、绸带同框，暖光，礼赠氛围，无文字。",
        "long": "电商详情长图首屏构图，商品与场景上下延展，750 宽，无文字。",
    }.get(slot, "")
    # 画幅改成逐构图可选后，提示词必须跟着实际画幅走，不能写死 3:4 / 16:9。
    base = base.replace("{ratio}", ratio or SLOTS.get(slot, {}).get("ratio", "1:1"))
    light_txt = LIGHTS.get(light, LIGHTS["natural"])["suffix"]
    nar = NARRATIVES.get(narrative, NARRATIVES["standard"])
    narrative_txt = nar["suffix"] if scene_suffix else "整体气质：%s，%s。" % (
        nar["label"], nar["audience"])
    camera_txt = CAMERAS.get(camera, CAMERAS["front"])["suffix"]
    parts = [base, camera_txt, light_txt, narrative_txt]
    if extra:
        parts.append(extra[:600])
    return "".join(p for p in parts if p)


def safe_name(text, fallback="LAIYANG"):
    """文件名只保留中文、字母、数字、连字符，避免导出时踩到非法字符。"""
    text = (text or "").strip()
    text = re.sub(r"[\\/:*?\"<>|\s]+", "-", text)
    text = re.sub(r"-+", "-", text).strip("-")
    return text or fallback
