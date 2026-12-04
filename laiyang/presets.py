# -*- coding: utf-8 -*-
"""来样 LAIYANG · 参考槽位预设图生成

posewear 的每个槽位都是「可选图 + 可上传」。这里为图位、机位、光位、纹样
生成确定性预设图，首次运行时落盘到 assets/presets/，之后直接复用。

这些图不是 AI 生成，是构图/机位/光位的可视化示意，用来：
1. 让用户不传图也能直接发样（模板兜底）；
2. 让「机位 / 光位」变成可看、可换的参考图，而不是纯文本；
3. 作为图生图的参考图送入 provider。
"""

import os

from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.abspath(__file__))
PRESET_DIR = os.path.join(ROOT, "assets", "presets")

FONT_CANDIDATES = [
    "C:/Windows/Fonts/msyh.ttc",
    "C:/Windows/Fonts/simhei.ttf",
    "C:/Windows/Fonts/simsun.ttc",
]

INK = (27, 25, 23)
INK2 = (74, 68, 61)
INK3 = (140, 131, 119)
PAPER = (245, 240, 231)
PAPER2 = (251, 247, 239)
ZHU = (179, 58, 43)
GOLD = (185, 144, 85)
LINE = (229, 222, 209)


def _font(size, bold=False):
    for fp in (FONT_CANDIDATES[1], FONT_CANDIDATES[0], FONT_CANDIDATES[2]) if bold else FONT_CANDIDATES:
        if os.path.exists(fp):
            try:
                return ImageFont.truetype(fp, size)
            except Exception:
                continue
    return ImageFont.load_default()


def _canvas(w, h, bg=PAPER2):
    im = Image.new("RGB", (w, h), bg)
    d = ImageDraw.Draw(im)
    # 只在浅色底上画纸纹；深色光位图不画，避免变成扫描线
    if sum(bg) > 600:
        for y in range(0, h, 6):
            d.line([(0, y), (w, y)], fill=(247, 242, 233), width=1)
    return im, d


def _label(d, x, y, text, size=22, color=INK, bold=False):
    d.text((x, y), text, font=_font(size, bold), fill=color)


def _chip(d, x, y, text, color=ZHU):
    f = _font(16)
    tw = d.textlength(text, font=f)
    d.rounded_rectangle([x, y, x + tw + 22, y + 30], radius=15, fill=color)
    d.text((x + 11, y + 5), text, font=f, fill=(255, 253, 249))
    return x + tw + 30


def _save(im, name):
    os.makedirs(PRESET_DIR, exist_ok=True)
    fp = os.path.join(PRESET_DIR, name + ".png")
    im.save(fp, "PNG", optimize=True)
    return fp


# ---------------------------------------------------------------- 图位
def slot_preset(slot, label, ratio, note, size=(720, 720)):
    w, h = size
    im, d = _canvas(w, h)
    d.rectangle([18, 18, w - 18, h - 18], outline=LINE, width=2)
    _chip(d, 34, 32, "图位 · " + label)
    _label(d, 34, 74, ratio, 34, INK, True)
    _label(d, 34, 116, note, 15, INK3)

    # 主体占位：不同图位不同构图
    cx, cy = w // 2, int(h * 0.55)
    if slot == "hero":
        bw, bh = int(w * 0.46), int(h * 0.52)
        d.rounded_rectangle([cx - bw // 2, cy - bh // 2, cx + bw // 2, cy + bh // 2],
                            radius=10, outline=INK2, width=2, fill=(240, 234, 222))
        _label(d, cx - 48, cy - 14, "商品 75–85%", 17, INK3)
    elif slot == "selling":
        bw, bh = int(w * 0.40), int(h * 0.48)
        d.rounded_rectangle([int(w * 0.10), cy - bh // 2, int(w * 0.10) + bw, cy + bh // 2],
                            radius=10, outline=INK2, width=2, fill=(240, 234, 222))
        for i in range(3):
            y = int(h * 0.36) + i * 44
            d.rounded_rectangle([int(w * 0.58), y, int(w * 0.90), y + 10], radius=5, fill=(216, 205, 188))
            d.rounded_rectangle([int(w * 0.58), y + 16, int(w * 0.84), y + 24], radius=4, fill=(228, 218, 202))
        _label(d, int(w * 0.58), int(h * 0.26), "三行卖点安全区", 15, INK3)
    elif slot == "detail":
        d.ellipse([cx - 120, cy - 120, cx + 120, cy + 120], outline=INK2, width=2, fill=(240, 234, 222))
        d.ellipse([cx - 74, cy - 74, cx + 74, cy + 74], outline=GOLD, width=2)
        for a in range(0, 360, 45):
            import math
            r1, r2 = 96, 112
            x1 = cx + r1 * math.cos(math.radians(a))
            y1 = cy + r1 * math.sin(math.radians(a))
            x2 = cx + r2 * math.cos(math.radians(a))
            y2 = cy + r2 * math.sin(math.radians(a))
            d.line([(x1, y1), (x2, y2)], fill=GOLD, width=2)
        _label(d, cx - 46, cy + 136, "微距 90mm", 16, INK3)
    elif slot in ("scene_34", "scene_169", "long"):
        d.rectangle([int(w * 0.08), int(h * 0.26), int(w * 0.92), int(h * 0.80)], outline=INK2, width=2)
        d.rectangle([int(w * 0.08), int(h * 0.62), int(w * 0.92), int(h * 0.80)], fill=(232, 222, 205))
        bw, bh = int(w * 0.22), int(h * 0.30)
        d.rounded_rectangle([cx - bw // 2, int(h * 0.52) - bh // 2, cx + bw // 2, int(h * 0.52) + bh // 2],
                            radius=8, fill=(243, 236, 224), outline=INK2, width=2)
        _label(d, int(w * 0.10), int(h * 0.83), "使用情境 · 留白", 15, INK3)
    elif slot == "size":
        bw, bh = int(w * 0.30), int(h * 0.42)
        d.rounded_rectangle([int(w * 0.14), cy - bh // 2, int(w * 0.14) + bw, cy + bh // 2],
                            radius=8, fill=(240, 234, 222), outline=INK2, width=2)
        d.rounded_rectangle([int(w * 0.60), cy + bh // 2 - 40, int(w * 0.60) + 90, cy + bh // 2],
                            radius=4, fill=(216, 205, 188))
        d.line([(int(w * 0.14), cy + bh // 2 + 26), (int(w * 0.14) + bw, cy + bh // 2 + 26)], fill=GOLD, width=2)
        _label(d, int(w * 0.14), cy + bh // 2 + 36, "标注位", 15, INK3)
    elif slot == "gift":
        d.rounded_rectangle([cx - 150, cy - 60, cx + 150, cy + 120], radius=8, fill=(240, 232, 218), outline=INK2, width=2)
        d.line([(cx, cy - 60), (cx, cy + 120)], fill=ZHU, width=8)
        d.line([(cx - 150, cy + 30), (cx + 150, cy + 30)], fill=ZHU, width=8)
        d.ellipse([cx - 70, cy - 105, cx - 6, cy - 50], outline=ZHU, width=4)
        d.ellipse([cx + 6, cy - 105, cx + 70, cy - 50], outline=ZHU, width=4)
        _label(d, cx - 44, cy + 134, "礼盒 + 绸带", 16, INK3)

    _label(d, 34, h - 54, "LAIYANG · 预设模板", 13, INK3)
    _label(d, w - 130, h - 54, "可替换为实拍", 13, GOLD)
    return _save(im, "slot-" + slot)


# ---------------------------------------------------------------- 机位
def camera_preset(key, label, size=(640, 480)):
    w, h = size
    im, d = _canvas(w, h)
    _chip(d, 26, 24, "机位 · " + label)
    cx, cy = w // 2, int(h * 0.60)
    # 地面
    d.line([(40, cy + 70), (w - 40, cy + 70)], fill=LINE, width=2)
    # 商品：简单杯形
    def cup(ox, oy, scale=1.0, top_ellipse=False):
        bw, bh = int(90 * scale), int(100 * scale)
        d.rounded_rectangle([ox - bw // 2, oy - bh, ox + bw // 2, oy], radius=12,
                            fill=(246, 241, 232), outline=INK2, width=2)
        if top_ellipse:
            d.ellipse([ox - bw // 2, oy - bh - 10, ox + bw // 2, oy - bh + 10], outline=INK2, width=2,
                      fill=(232, 224, 210))
        else:
            d.ellipse([ox - bw // 2, oy - bh - 8, ox + bw // 2, oy - bh + 8], outline=INK2, width=2,
                      fill=(232, 224, 210))

    if key == "front":
        cup(cx, cy + 60, 1.0)
        d.line([(cx - 90, cy + 60), (cx + 90, cy + 60)], fill=GOLD, width=2)
        _label(d, 26, h - 46, "平视 · 正面完整", 14, INK3)
    elif key == "angle45":
        cup(cx, cy + 58, 1.0)
        d.ellipse([cx - 58, cy - 52, cx + 58, cy - 22], outline=INK2, width=2, fill=(238, 230, 216))
        d.arc([cx - 120, cy - 40, cx + 120, cy + 120], 200, 340, fill=GOLD, width=2)
        _label(d, 26, h - 46, "45° 俯拍 · 顶部可见", 14, INK3)
    elif key == "top":
        d.ellipse([cx - 96, cy - 50, cx + 96, cy + 74], outline=INK2, width=2, fill=(246, 241, 232))
        d.ellipse([cx - 62, cy - 32, cx + 62, cy + 50], outline=GOLD, width=2)
        _label(d, 26, h - 46, "垂直俯拍 · 平铺", 14, INK3)
    elif key == "macro":
        d.ellipse([cx - 130, cy - 110, cx + 130, cy + 90], outline=INK2, width=3, fill=(246, 241, 232))
        d.arc([cx - 84, cy - 70, cx + 84, cy + 50], 20, 200, fill=GOLD, width=3)
        d.ellipse([cx - 20, cy - 20, cx + 20, cy + 20], outline=ZHU, width=2)
        _label(d, 26, h - 46, "微距 · 局部纹理", 14, INK3)
    else:
        d.rounded_rectangle([cx - 110, cy - 26, cx + 110, cy + 60], radius=6, fill=(246, 241, 232),
                            outline=INK2, width=2)
        d.line([(cx - 110, cy + 17), (cx + 110, cy + 17)], fill=GOLD, width=2)
        _label(d, 26, h - 46, "平铺 · 与台面平行", 14, INK3)
    _label(d, w - 120, h - 46, "预设示意", 13, GOLD)
    return _save(im, "camera-" + key)


# ---------------------------------------------------------------- 光位
def light_preset(key, label, size=(640, 480)):
    w, h = size
    bg = {"natural": (250, 246, 237), "rim": (36, 34, 31), "studio": (250, 249, 246),
          "warm": (38, 28, 22)}.get(key, PAPER2)
    im, d = _canvas(w, h, bg)
    dark = key in ("rim", "warm")
    fg = (240, 233, 220) if dark else INK
    _chip(d, 26, 24, "光位 · " + label)
    cx, cy = w // 2, int(h * 0.62)

    # 光源与光束
    def beam(x, y, tx, ty, color):
        d.line([(x, y), (tx, ty)], fill=color, width=3)
        for k in range(1, 6):
            t = k / 6
            d.line([(x + (tx - x) * t - 26, y + (ty - y) * t),
                    (x + (tx - x) * t + 26, y + (ty - y) * t)], fill=color, width=1)

    light_color = {"natural": (236, 210, 150), "rim": (250, 232, 190),
                   "studio": (245, 243, 238), "warm": (240, 166, 96)}.get(key, GOLD)
    if key == "natural":
        beam(90, 90, cx - 30, cy - 40, light_color)
        d.ellipse([72, 72, 108, 108], fill=light_color)
        _label(d, 26, h - 46, "左上 45° 柔光", 14, INK3)
    elif key == "rim":
        beam(w - 90, 110, cx + 40, cy - 30, light_color)
        d.ellipse([w - 108, 92, w - 72, 128], fill=light_color)
        _label(d, 26, h - 46, "侧逆光 · 勾边", 14, (200, 190, 175))
    elif key == "studio":
        d.rectangle([70, 56, w - 70, 92], fill=(255, 255, 255))
        for x in range(90, w - 80, 34):
            d.line([(x, 92), (x + 18, cy - 40)], fill=(238, 236, 230), width=2)
        _label(d, 26, h - 46, "顶部大面积柔光", 14, INK3)
    else:
        beam(110, 120, cx - 20, cy - 30, light_color)
        d.ellipse([92, 102, 128, 138], fill=light_color)
        d.rectangle([0, 0, w, h], outline=(60, 44, 34), width=6)
        _label(d, 26, h - 46, "暖调暗场 · 单侧", 14, (205, 190, 172))

    # 主体
    d.rounded_rectangle([cx - 70, cy - 90, cx + 70, cy + 60], radius=12,
                        fill=(246, 241, 232) if not dark else (58, 52, 46),
                        outline=fg, width=2)
    if key == "rim":
        d.arc([cx - 72, cy - 92, cx + 72, cy + 62], 250, 20, fill=light_color, width=4)
    if key in ("natural", "warm"):
        d.line([(cx - 70, cy - 20), (cx - 70, cy + 60)], fill=light_color, width=4)
    _label(d, w - 120, h - 46, "预设示意", 13, GOLD)
    return _save(im, "light-" + key)


# ---------------------------------------------------------------- 纹样
def motif_preset(name, size=(512, 512)):
    w, h = size
    im = Image.new("RGB", (w, h), (252, 248, 240))
    d = ImageDraw.Draw(im)
    c = (w // 2, h // 2)
    zhu = (179, 58, 43)
    gold = (185, 144, 85)
    qing = (47, 93, 90)

    if name == "荔枝":
        for ox, oy in [(-70, -40), (40, -60), (0, 40), (80, 30), (-60, 70)]:
            d.ellipse([c[0] + ox - 44, c[1] + oy - 44, c[0] + ox + 44, c[1] + oy + 44],
                      fill=(196, 46, 58), outline=(150, 30, 42), width=2)
            for k in range(12):
                import math
                a = k * 30
                x = c[0] + ox + 26 * math.cos(math.radians(a))
                y = c[1] + oy + 26 * math.sin(math.radians(a))
                d.ellipse([x - 3, y - 3, x + 3, y + 3], fill=(236, 150, 120))
        d.line([(c[0], c[1] - 110), (c[0] + 20, c[1] - 60)], fill=(110, 78, 44), width=6)
    elif name == "佛手":
        d.ellipse([c[0] - 90, c[1] - 40, c[0] + 40, c[1] + 90], fill=(214, 176, 66), outline=gold, width=2)
        for i, ang in enumerate((-28, -8, 12, 32)):
            import math
            x = c[0] + 20 + i * 8
            d.line([(x, c[1] - 20), (x + 46 * math.cos(math.radians(ang - 70)),
                                     c[1] - 20 + 90 * math.sin(math.radians(ang - 70)))], fill=(206, 166, 58), width=16)
    elif name == "荷莲":
        for k in range(8):
            import math
            a = k * 45
            x = c[0] + 70 * math.cos(math.radians(a))
            y = c[1] + 70 * math.sin(math.radians(a))
            d.ellipse([x - 46, y - 24, x + 46, y + 24], fill=(238, 190, 196), outline=(196, 120, 132), width=2)
        d.ellipse([c[0] - 30, c[1] - 30, c[0] + 30, c[1] + 30], fill=(236, 206, 120))
    elif name == "石榴":
        d.ellipse([c[0] - 88, c[1] - 80, c[0] + 88, c[1] + 96], fill=(190, 66, 58), outline=(148, 44, 38), width=3)
        d.polygon([(c[0] - 22, c[1] - 84), (c[0], c[1] - 118), (c[0] + 22, c[1] - 84)], fill=(96, 120, 66))
        for ox, oy in [(-36, 6), (18, -8), (-6, 44), (40, 40)]:
            d.ellipse([c[0] + ox - 12, c[1] + oy - 12, c[0] + ox + 12, c[1] + oy + 12], fill=(238, 150, 150))
    elif name == "蝴蝶飞鸟":
        d.ellipse([c[0] - 96, c[1] - 60, c[0] - 8, c[1] + 60], fill=(80, 122, 150), outline=qing, width=2)
        d.ellipse([c[0] + 8, c[1] - 60, c[0] + 96, c[1] + 60], fill=(80, 122, 150), outline=qing, width=2)
        d.rounded_rectangle([c[0] - 8, c[1] - 54, c[0] + 8, c[1] + 54], radius=8, fill=(40, 44, 46))
        d.arc([c[0] - 30, c[1] - 100, c[0] - 4, c[1] - 54], 200, 340, fill=gold, width=3)
        d.arc([c[0] + 4, c[1] - 100, c[0] + 30, c[1] - 54], 200, 340, fill=gold, width=3)
    elif name == "金线织法":
        for i in range(-8, 9):
            d.line([(c[0] + i * 34 - 200, 0), (c[0] + i * 34 + 200, h)], fill=gold, width=2)
            d.line([(c[0] + i * 34 + 200, 0), (c[0] + i * 34 - 200, h)], fill=(212, 180, 120), width=1)
        d.rectangle([c[0] - 96, c[1] - 96, c[0] + 96, c[1] + 96], outline=zhu, width=4)
    elif name == "满洲窗格":
        d.rectangle([c[0] - 110, c[1] - 110, c[0] + 110, c[1] + 110], outline=qing, width=4)
        for i in range(-2, 3):
            d.line([(c[0] + i * 44, c[1] - 110), (c[0] + i * 44, c[1] + 110)], fill=qing, width=2)
            d.line([(c[0] - 110, c[1] + i * 44), (c[0] + 110, c[1] + i * 44)], fill=qing, width=2)
        for ox in (-66, 0, 66):
            for oy in (-66, 0, 66):
                d.ellipse([c[0] + ox - 14, c[1] + oy - 14, c[0] + ox + 14, c[1] + oy + 14],
                          fill=(212, 160, 70) if (ox + oy) % 2 == 0 else (96, 140, 140))
    else:  # 侨批印章
        d.rectangle([c[0] - 110, c[1] - 110, c[0] + 110, c[1] + 110], outline=zhu, width=8)
        d.rectangle([c[0] - 96, c[1] - 96, c[0] + 96, c[1] + 96], outline=zhu, width=2)
        d.text((c[0] - 52, c[1] - 62), "侨批", font=_font(58, True), fill=zhu)
        d.text((c[0] - 34, c[1] + 22), "信", font=_font(34, True), fill=zhu)

    d.rectangle([10, 10, w - 10, h - 10], outline=(232, 222, 206), width=2)
    d.text((22, h - 38), "LAIYANG · 母题再创作", font=_font(15), fill=INK3)
    return _save(im, "motif-" + name.replace(" ", ""))


def ensure_all():
    """幂等生成全部预设图；已存在则跳过。返回 {kind: [files]}。"""
    from figures import SLOTS, CAMERAS, LIGHTS
    out = {"slots": [], "cameras": [], "lights": [], "motifs": []}
    os.makedirs(PRESET_DIR, exist_ok=True)
    for key, cfg in SLOTS.items():
        fp = os.path.join(PRESET_DIR, "slot-" + key + ".png")
        if not os.path.exists(fp):
            slot_preset(key, cfg["label"], cfg["ratio"], cfg["note"])
        out["slots"].append(fp)
    for key, cfg in CAMERAS.items():
        fp = os.path.join(PRESET_DIR, "camera-" + key + ".png")
        if not os.path.exists(fp):
            camera_preset(key, cfg["label"])
        out["cameras"].append(fp)
    for key, cfg in LIGHTS.items():
        fp = os.path.join(PRESET_DIR, "light-" + key + ".png")
        if not os.path.exists(fp):
            light_preset(key, cfg["label"])
        out["lights"].append(fp)
    for name in ["荔枝", "佛手", "荷莲", "石榴", "蝴蝶飞鸟", "金线织法", "满洲窗格", "侨批印章"]:
        fp = os.path.join(PRESET_DIR, "motif-" + name.replace(" ", "") + ".png")
        if not os.path.exists(fp):
            motif_preset(name)
        out["motifs"].append(fp)
    return out
