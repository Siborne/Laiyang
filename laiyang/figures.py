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
    "front": {"label": "正视", "suffix": "平视正视机位，商品正面完整呈现。",
              "scale": 1.0, "base_y": 0},
    "angle45": {"label": "45° 俯拍", "suffix": "45 度俯拍机位，能看到商品顶部与正面。",
                "scale": 0.96, "base_y": 8},
    "top": {"label": "俯拍平铺", "suffix": "垂直俯拍机位，商品平铺于台面。",
            "scale": 0.92, "base_y": 16},
    "macro": {"label": "微距", "suffix": "微距机位，靠近商品局部，浅景深。",
              "scale": 1.12, "base_y": -6},
    "flat": {"label": "平铺陈列", "suffix": "平铺陈列机位，商品与台面平行。",
             "scale": 0.94, "base_y": 12},
    "back": {"label": "背面", "suffix": "背面机位，从商品后方拍摄，呈现背面轮廓与把手反面。",
             "scale": 1.0, "base_y": 4},
    "side": {"label": "正侧", "suffix": "正侧机位，从商品正侧面拍摄，呈剪影式侧视轮廓。",
             "scale": 1.02, "base_y": 2},
    "low": {"label": "低角仰拍", "suffix": "低角度仰拍机位，镜头低于商品，商品显得挺拔高大。",
            "scale": 1.06, "base_y": 10},
}

LIGHTS = {
    "natural": {"label": "自然侧光", "suffix": "自然侧光从左上照入，柔和过渡，保留真实材质高光。"},
    "rim": {"label": "侧逆光勾边", "suffix": "侧逆光勾出主体边缘，背景压暗，轮廓清晰。"},
    "studio": {"label": "棚拍柔光", "suffix": "均匀棚拍柔光，低对比，干净通透。"},
    "warm": {"label": "暖调暗场", "suffix": "暖调暗场，单侧烛光感光源，背景深色。"},
    "backlit": {"label": "正逆光透射", "suffix": "正逆光从主体背后透射，边缘发亮，背景形成明亮光晕。"},
    "toplight": {"label": "顶部硬光", "suffix": "正上方硬质顶光垂直落下，投影短而深，明暗分界明确。"},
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


def size_for(slot, ratio=None):
    if slot == "long":
        return (750, 1000)
    r = ratio or SLOTS[slot]["ratio"]
    return RATIOS.get(r, RATIOS["1:1"])


def slot_prompt(slot, light="natural", extra="", narrative="standard", camera="front",
                scene_suffix=True):
    """图位对应的构图要求，拼到场景 prompt 后面。

    scene_suffix=False 用于「用户已选背景」的情况：叙事只给气质词，不再重复
    描述环境（否则会跟背景库打架，比如选了纯白影棚却出现旧地图与黄铜）。
    """
    base = {
        "hero": "电商主图构图，商品居中偏下，占画面 75–85%，四周留白均匀，无文字无水印。",
        "selling": "电商卖点图构图，商品略偏左，右侧留出三行文字安全区，背景干净，无文字。",
        "detail": "电商细节图构图，微距贴近商品局部：只拍釉面、纹样、口沿或工艺接缝，"
                  "占满画面，浅景深虚化背景，不要拍完整商品，无文字。",
        "scene_34": "电商竖版场景图构图，商品置于真实使用情境中，3:4 竖幅，下部留白，无文字。",
        "scene_169": "电商横幅场景图构图，商品偏右，左侧留出标题区，16:9 横幅，无文字。",
        "size": "电商尺寸对比图构图，商品正视完整呈现，旁边留出参照物与标注位置，浅灰背景，无文字。",
        "gift": "电商礼盒图构图，商品与礼盒、绸带同框，暖光，礼赠氛围，无文字。",
        "long": "电商详情长图首屏构图，商品与场景上下延展，750 宽，无文字。",
    }.get(slot, "")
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
