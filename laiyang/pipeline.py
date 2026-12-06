# -*- coding: utf-8 -*-
"""来样 LAIYANG · 管线层（品类目录 / 抠像 / 合成 / 校验）

核心主张：商品主体像素不进入任何生成模型。
- 抠像：优先本地 rembg（免费、离线、无限次）；不可用时支持外部传入 alpha 资产
- 合成：只做确定性几何变换（缩放）与像素回贴；纹样只叠在背景层，不碰商品
- 校验：逐像素比对主体核心区，输出 maxdiff 与完全一致率
"""

import io
import os
from collections import deque

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

ROOT = os.path.dirname(os.path.abspath(__file__))

# ---------------------------------------------------------------- 场景库
# mock 字段用于离线演示素材的文件名前缀；cat 归属品类
SCENES = {
    # —— 陶瓷 / 瓷器 ——
    "ceramic_daily": {"cat": "ceramic", "label": "日常茶席", "mock": "01-daily-table",
                      "scale": 0.82, "base_y": 884, "swf": 1.12, "shf": 0.10, "sstr": 0.80,
                      "prompt": "电商商品展示背景图。深色老木茶案台面，右后方竹帘与半开木窗，自然侧光从左上方照入，浅景深背景柔和虚化，台面中央偏下留出干净空置区域，画面中没有任何物体、没有杯碗茶具、没有文字水印。暖调，胶片质感，高清写实摄影。"},
    "ceramic_macro": {"cat": "ceramic", "label": "微距细节", "mock": "02-macro",
                      "scale": 0.80, "base_y": 762, "swf": 1.30, "shf": 0.11, "sstr": 0.62,
                      "prompt": "电商商品细节图背景。深墨绿色丝绒布面平铺，中央一团柔和侧逆光光斑，四周渐暗形成自然暗角，绒面细腻纹理与柔光光泽，中央区域空置、没有任何物体、没有杯碗、没有文字。电影感布光，高清微距摄影。"},
    "ceramic_gift": {"cat": "ceramic", "label": "国潮礼赠", "mock": "03-gift",
                     "scale": 0.74, "base_y": 812, "swf": 1.06, "shf": 0.06, "sstr": 0.72,
                     "prompt": "电商礼赠场景背景图。朱红色绸缎铺底，后方虚化打开的木质礼盒与金色丝带，暖黄柔光，俯视45度视角，画面中央偏下留出干净的木质台面，没有任何商品、没有杯碗、没有文字。中式国潮氛围，喜庆而不俗气，高清摄影。"},
    "ceramic_trade": {"cat": "ceramic", "label": "外销复古", "mock": "04-trade",
                      "scale": 0.82, "base_y": 878, "swf": 1.12, "shf": 0.09, "sstr": 0.80,
                      "prompt": "电商复古场景背景图。深棕色柚木桌面，背景虚化象牙折扇、黄铜航海仪与旧航海地图，暗金色调，单侧暖光源如烛光，画面中央偏下留出空置桌面，没有任何商品、没有杯碗、没有文字。18世纪广州十三行外销贸易氛围，古典油画光感与高清摄影结合。"},

    # —— 服饰 ——
    "apparel_street": {"cat": "apparel", "label": "城市街拍", "mock": "apparel-street",
                       "scale": 0.80, "base_y": 880, "swf": 1.10, "shf": 0.09, "sstr": 0.74,
                       "prompt": "电商服装展示背景图。城市老街的水泥灰墙与柏油路面，午后斜射自然光，背景浅景深虚化，画面中央偏下留出干净空位用于放置服装商品，画面中没有任何衣物、没有模特、没有文字。都市纪实风，胶片颗粒，高清摄影。"},
    "apparel_white": {"cat": "apparel", "label": "电商白底", "mock": "apparel-white",
                      "scale": 0.82, "base_y": 860, "swf": 1.05, "shf": 0.07, "sstr": 0.55,
                      "prompt": "电商主图背景。纯白无缝背景与浅灰地面过渡，柔和均匀的顶部棚拍光，几乎没有阴影，画面中央留出大片干净空位用于商品，画面中没有任何物体、没有衣物、没有文字水印。极简，干净，高清摄影。"},
    "apparel_flat": {"cat": "apparel", "label": "平铺陈列", "mock": "apparel-flat",
                     "scale": 0.84, "base_y": 880, "swf": 1.02, "shf": 0.08, "sstr": 0.66,
                     "prompt": "电商平铺背景图。米色亚麻布平铺台面，编织纹理清晰，柔和侧光形成自然褶皱阴影，俯拍视角，画面中央留出干净空位用于平铺展示商品，画面中没有任何衣物、没有道具、没有文字。日系温柔质感，高清摄影。"},
    "apparel_detail": {"cat": "apparel", "label": "面料细节", "mock": "apparel-detail",
                       "scale": 0.82, "base_y": 800, "swf": 1.16, "shf": 0.10, "sstr": 0.60,
                       "prompt": "电商面料细节背景图。深灰色粗纺布料局部微距，纤维纹理与编织结构清晰，单侧逆光勾出绒毛边缘光，四周压暗，中央区域空置、没有衣物、没有文字。高级时装细节感，高清微距摄影。"},

    # —— 茶叶 ——
    "tea_mountain": {"cat": "tea", "label": "茶山云雾", "mock": "tea-mountain",
                     "scale": 0.80, "base_y": 872, "swf": 1.10, "shf": 0.09, "sstr": 0.72,
                     "prompt": "电商茶叶展示背景图。清晨茶山云雾与层叠茶园远景，空气透视明显，前景一块粗粝石板台面，柔和的晨间侧光，画面中央偏下留出干净空位放置商品，画面中没有任何茶具、没有包装、没有文字。写实风光与产品摄影结合，高清。"},
    "tea_table": {"cat": "tea", "label": "茶席冲泡", "mock": "tea-table",
                  "scale": 0.82, "base_y": 878, "swf": 1.10, "shf": 0.09, "sstr": 0.78,
                  "prompt": "电商茶席背景图。竹席与老木茶桌，旁边虚化盖碗与热水壶的蒸汽，暖色侧光，画面中央偏下留出干净空位放置商品，画面中没有任何茶叶罐、没有文字。东方茶室氛围，高清摄影。"},
    "tea_cellar": {"cat": "tea", "label": "仓储陈化", "mock": "tea-cellar",
                   "scale": 0.80, "base_y": 856, "swf": 1.12, "shf": 0.10, "sstr": 0.74,
                   "prompt": "电商仓储场景背景图。老木仓房内景，背景虚化一排素陶茶罐与木架，尘埃在斜射光柱中漂浮，暖褐色调，画面中央偏下留出空置木台，画面中没有任何商品、没有文字。岁月感，胶片质感，高清摄影。"},
    "tea_gift": {"cat": "tea", "label": "礼盒陈设", "mock": "tea-gift",
                 "scale": 0.76, "base_y": 828, "swf": 1.06, "shf": 0.07, "sstr": 0.68,
                 "prompt": "电商礼赠背景图。素色棉麻桌面上放着虚化的浅木色礼盒与麻绳，暖白柔光，俯视45度，画面中央偏下留出干净空位放置商品，画面中没有任何茶叶、没有文字。克制雅致的新中式礼赠氛围，高清摄影。"},

    # —— 文创 ——
    "craft_desk": {"cat": "craft", "label": "桌面陈列", "mock": "craft-desk",
                   "scale": 0.80, "base_y": 872, "swf": 1.08, "shf": 0.09, "sstr": 0.72,
                   "prompt": "电商文创展示背景图。原木书桌桌面，背景虚化书本与绿植，自然侧窗光，画面中央偏下留出干净空位放置文创商品，画面中没有任何文具、没有文字。安静的日常桌面氛围，高清摄影。"},
    "craft_workshop": {"cat": "craft", "label": "手作工坊", "mock": "craft-workshop",
                       "scale": 0.80, "base_y": 872, "swf": 1.10, "shf": 0.09, "sstr": 0.76,
                       "prompt": "电商手作工坊背景图。木质工作台，背景虚化悬挂的手工具与麻绳卷，侧上方射灯照明，木屑与灰尘在光中可见，画面中央偏下留出空置台面，画面中没有任何成品、没有文字。匠人工作现场氛围，高清摄影。"},
    "craft_booth": {"cat": "craft", "label": "展台陈列", "mock": "craft-booth",
                    "scale": 0.78, "base_y": 862, "swf": 1.04, "shf": 0.07, "sstr": 0.60,
                    "prompt": "电商展陈背景图。纯白墙面与浅灰展台，顶部画廊射灯打出一束聚光，背景干净留白，画面中央偏下留出空位放置展品，画面中没有任何展品、没有文字。现代艺术馆陈列感，高清摄影。"},
    "craft_gift": {"cat": "craft", "label": "联名礼赠", "mock": "craft-gift",
                   "scale": 0.78, "base_y": 848, "swf": 1.06, "shf": 0.07, "sstr": 0.68,
                   "prompt": "电商联名礼赠背景图。浅米色卡纸与素色纸盒，丝带与烫金边角虚化在背景，柔和顶光，俯视45度，画面中央偏下留出干净空位，画面中没有任何商品、没有文字。年轻文创联名气质，高清摄影。"},

    # —— 农产品 ——
    "produce_orchard": {"cat": "produce", "label": "果园枝头", "mock": "produce-orchard",
                        "scale": 0.80, "base_y": 872, "swf": 1.10, "shf": 0.09, "sstr": 0.72,
                        "prompt": "电商农产品展示背景图。岭南果园的枝叶与斑驳阳光，绿色虚化背景，前景一块粗木台面，画面中央偏下留出干净空位放置农产品商品，画面中没有任何果实、没有文字。产地直发的自然感，高清摄影。"},
    "produce_basket": {"cat": "produce", "label": "采摘竹篮", "mock": "produce-basket",
                       "scale": 0.78, "base_y": 864, "swf": 1.08, "shf": 0.08, "sstr": 0.70,
                       "prompt": "电商采摘场景背景图。粗编竹篮与棉麻布铺底，虚化的藤蔓与叶片在背景，明亮自然光，俯视视角，画面中央留出干净空位放置农产品，画面中没有任何果实、没有文字。田园采摘质感，高清摄影。"},
    "produce_gift": {"cat": "produce", "label": "冷链礼盒", "mock": "produce-gift",
                     "scale": 0.76, "base_y": 842, "swf": 1.04, "shf": 0.07, "sstr": 0.66,
                     "prompt": "电商生鲜礼盒背景图。浅色瓦楞纸箱打开，内部虚化的蜂窝纸与冰袋反光，冷白柔光，画面中央偏下留出干净空位，画面中没有任何水果、没有文字。冷链直送的高级生鲜感，高清摄影。"},
    "produce_table": {"cat": "produce", "label": "果盘餐桌", "mock": "produce-table",
                      "scale": 0.80, "base_y": 872, "swf": 1.08, "shf": 0.09, "sstr": 0.72,
                      "prompt": "电商餐桌背景图。浅色木餐桌与素色餐巾，背景虚化的厨房窗光，明亮清洁，画面中央偏下留出干净空位放置商品，画面中没有任何食物、没有文字。家庭餐桌氛围，高清摄影。"},
}

# ---------------------------------------------------------------- 品类目录
CATEGORIES = [
    {"key": "ceramic", "label": "陶瓷瓷器", "subject": "青花山水纹瓶",
     "scenes": ["ceramic_daily", "ceramic_macro", "ceramic_gift", "ceramic_trade"],
     "points": ["手工描金", "釉面通透", "山水意境", "大容量", "名家手作", "礼盒装"]},
    {"key": "apparel", "label": "服饰成衣", "subject": "亚麻连衣裙",
     "scenes": ["apparel_white", "apparel_street", "apparel_flat", "apparel_detail"],
     "points": ["面料垂坠", "版型显瘦", "复古印花", "多色可选", "做工细节", "四季可穿"]},
    {"key": "tea", "label": "茶叶茶器", "subject": "单丛茶铁罐",
     "scenes": ["tea_table", "tea_mountain", "tea_cellar", "tea_gift"],
     "points": ["高山原料", "汤色明亮", "回甘持久", "耐泡度", "年份陈化", "礼盒装"]},
    {"key": "craft", "label": "文创设计", "subject": "广彩纹样杯垫",
     "scenes": ["craft_desk", "craft_workshop", "craft_booth", "craft_gift"],
     "points": ["原创设计", "材质工艺", "纹样寓意", "联名限定", "可定制", "礼盒装"]},
    {"key": "produce", "label": "农产品", "subject": "增城荔枝",
     "scenes": ["produce_orchard", "produce_basket", "produce_gift", "produce_table"],
     "points": ["产地直发", "当日采摘", "冷链锁鲜", "果径规格", "地理标志", "礼盒装"]},
]

# 纹样母题（作用于背景层，不碰商品像素）
MOTIFS = ["荔枝", "佛手", "荷莲", "石榴", "蝴蝶飞鸟", "金线织法", "满洲窗格", "侨批印章"]

# 背景库：可复用的环境空镜，与「图位构图」分开。
# key 对应 assets/presets/bg-<key>.png，group 用于前端筛选，suffix 写进提示词。
# 用户一旦选了背景，就以它为准，不再沿用场景自带的环境描述——否则会出现
# 「选了纯白影棚、出图还是老木桌」这种自相矛盾。
BACKGROUNDS = {
    "studio-white": {"label": "纯白影棚", "group": "棚拍",
                     "suffix": "纯白无缝影棚背景与浅灰地面过渡，柔和均匀顶光，干净空置。"},
    "studio-grey": {"label": "高级灰影棚", "group": "棚拍",
                    "suffix": "高级灰无缝背景，细微明暗渐变，柔和侧光，极简。"},
    "studio-shadow": {"label": "斜切窗影", "group": "棚拍",
                      "suffix": "浅米色墙面与台面，一道斜切窗影落在墙上，安静克制。"},
    "wood-table": {"label": "老木茶桌", "group": "桌面",
                   "suffix": "深色老木桌面，背景虚化的木窗与竹帘，自然侧光。"},
    "linen": {"label": "亚麻布面", "group": "桌面",
              "suffix": "米色亚麻布平铺台面，编织纹理清晰，柔和侧光形成自然褶皱。"},
    "stone": {"label": "青石板", "group": "自然",
              "suffix": "粗粝青石板台面，背景虚化的绿植与晨雾，自然光。"},
    "window-light": {"label": "窗边台面", "group": "室内",
                     "suffix": "窗边浅色木质台面，白色纱帘与虚化绿植，午后斜射光斑。"},
    "dark-velvet": {"label": "墨绿丝绒", "group": "棚拍",
                    "suffix": "深墨绿丝绒布面，中央柔和光斑，四周渐暗，细腻绒面质感。"},
    "red-silk": {"label": "朱红绸缎", "group": "礼赠",
                 "suffix": "朱红色绸缎铺底，背景虚化的木质礼盒与金色丝带，暖黄柔光。"},
    "gift-box": {"label": "素色礼盒", "group": "礼赠",
                 "suffix": "浅米色卡纸与打开的素色礼盒，麻绳与烫金边角虚化，柔和顶光。"},
    "workshop": {"label": "手作工坊", "group": "工坊",
                 "suffix": "木质工作台，背景虚化悬挂的手工具与麻绳卷，侧上方射灯，木屑可见。"},
    "orchard": {"label": "果园枝头", "group": "自然",
                "suffix": "岭南果园枝叶与斑驳阳光，绿色虚化背景，前景粗木台面。"},
    "tea-room": {"label": "茶席冲泡", "group": "室内",
                 "suffix": "竹席与老木茶桌，旁边虚化盖碗与热水蒸汽，暖色侧光。"},
    "gallery": {"label": "画廊展台", "group": "室内",
                "suffix": "纯白墙面与浅灰展台，顶部画廊射灯打出一束聚光，极简留白。"},
    "street": {"label": "城市街墙", "group": "自然",
               "suffix": "城市老街水泥灰墙与柏油路面，午后斜射光，浅景深。"},
    "trade-desk": {"label": "外销账房", "group": "复古",
                   "suffix": "深棕色柚木桌面，背景虚化的象牙折扇、黄铜航海仪与旧地图，暗金色调。"},
}

# 场景 → 默认背景，保证「不选背景」时也能出片
SCENE_BG = {
    "ceramic_daily": "wood-table",
    "ceramic_macro": "dark-velvet",
    "ceramic_gift": "red-silk",
    "ceramic_trade": "trade-desk",
    "apparel_street": "street",
    "apparel_white": "studio-white",
    "apparel_flat": "linen",
    "apparel_detail": "studio-grey",
    "tea_mountain": "orchard",
    "tea_table": "tea-room",
    "tea_cellar": "workshop",
    "tea_gift": "gift-box",
    "craft_desk": "window-light",
    "craft_workshop": "workshop",
    "craft_booth": "gallery",
    "craft_gift": "gift-box",
    "produce_orchard": "orchard",
    "produce_basket": "linen",
    "produce_gift": "gift-box",
    "produce_table": "window-light",
}

# ---------------------------------------------------------------- 素材库
ASSETS = os.path.join(ROOT, "assets")
SUBJECT_DIR = os.path.join(ASSETS, "subjects")
BG_DIR = os.path.normpath(os.path.join(ROOT, "..", ".image_gen", "laiyang-teacup"))

# 品类预设商品：每个品类 6 个，全部来自 assets/subjects/ 的透明 PNG。
SUBJECT_LABELS = {
    # 陶瓷
    "subj-ceramic": ("ceramic", "青花山水纹瓶"),
    "subj-ceramic-cup": ("ceramic", "青花山水杯"),
    "subj-ceramic-vase": ("ceramic", "青花缠枝莲梅瓶"),
    "subj-ceramic-plate": ("ceramic", "广彩花鸟盘"),
    "subj-ceramic-teapot": ("ceramic", "青花提梁壶"),
    "subj-ceramic-bowl": ("ceramic", "描金斗笠碗"),
    "subj-ceramic-cup-saucer": ("ceramic", "描金盖碗"),
    # 服饰
    "subj-apparel": ("apparel", "亚麻连衣裙"),
    "subj-apparel-dress": ("apparel", "米白亚麻长裙"),
    "subj-apparel-shirt": ("apparel", "棉麻立领衬衫"),
    "subj-apparel-jacket": ("apparel", "植物染短外套"),
    "subj-apparel-skirt": ("apparel", "羊毛 A 字长裙"),
    "subj-apparel-scarf": ("apparel", "真丝长巾"),
    "subj-apparel-bag": ("apparel", "帆布托特包"),
    # 茶叶
    "subj-tea": ("tea", "单丛茶铁罐"),
    "subj-tea-canister": ("tea", "锡制茶叶罐"),
    "subj-tea-cake": ("tea", "普洱圆茶饼"),
    "subj-tea-gaiwan": ("tea", "白瓷盖碗"),
    "subj-tea-caddy": ("tea", "竹制茶叶盒"),
    "subj-tea-cup-set": ("tea", "白瓷品茗杯"),
    "subj-tea-scoop": ("tea", "竹制茶则"),
    # 文创
    "subj-craft": ("craft", "广彩纹样杯垫"),
    "subj-craft-coaster": ("craft", "广彩花鸟杯垫"),
    "subj-craft-bookmark": ("craft", "黄铜窗格书签"),
    "subj-craft-fan": ("craft", "素面折扇"),
    "subj-craft-frame": ("craft", "原木相框"),
    "subj-craft-pouch": ("craft", "棉麻束口袋"),
    "subj-craft-lamp": ("craft", "陶瓷台灯"),
    # 农产品
    "subj-produce": ("produce", "增城荔枝"),
    "subj-produce-lychee": ("produce", "增城荔枝（带枝）"),
    "subj-produce-longan": ("produce", "储良龙眼"),
    "subj-produce-orange": ("produce", "四会砂糖橘"),
    "subj-produce-tea-leaf": ("produce", "凤凰单丛干茶"),
    "subj-produce-mushroom": ("produce", "干香菇"),
    "subj-produce-honey": ("produce", "荔枝蜜"),
}


def _alpha_bbox(im):
    a = im.getchannel("A")
    return a.point(lambda v: 255 if v > 12 else 0).getbbox()


def has_alpha(im):
    return im.mode in ("RGBA", "LA") and im.getchannel("A").getextrema()[0] < 250


def _white_cutout(im, threshold=232, feather=1.2):
    """白底快通道：只把与画布边缘连通的近白区域变透明，白瓷本体不会被整块抠掉。"""
    rgb = np.asarray(im.convert("RGB"), dtype=np.int16)
    near_white = rgb.min(axis=2) >= threshold
    h, w = near_white.shape
    visited = np.zeros((h, w), dtype=bool)
    q = deque()
    for x in range(w):
        for y in (0, h - 1):
            if near_white[y, x] and not visited[y, x]:
                visited[y, x] = True
                q.append((y, x))
    for y in range(h):
        for x in (0, w - 1):
            if near_white[y, x] and not visited[y, x]:
                visited[y, x] = True
                q.append((y, x))
    while q:
        y, x = q.popleft()
        for ny, nx in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
            if 0 <= ny < h and 0 <= nx < w and near_white[ny, nx] and not visited[ny, nx]:
                visited[ny, nx] = True
                q.append((ny, nx))
    if visited.mean() < 0.02:
        raise RuntimeError("图片四边不是近白背景，白底快通道不适用")
    alpha = np.where(visited, 0, 255).astype(np.uint8)
    out = im.convert("RGBA")
    out.putalpha(Image.fromarray(alpha, "L"))
    if feather:
        out.putalpha(out.getchannel("A").filter(ImageFilter.GaussianBlur(feather)))
    return out


def _strip_floor_shadow(im, threshold=243):
    """去掉白底商品照自带的浅灰落地投影：只处理主体底缘、近白且与背景连通的区域。"""
    rgb = np.asarray(im.convert("RGB"), dtype=np.int16)
    a = np.asarray(im.getchannel("A"), dtype=np.uint8)
    h, w = a.shape
    ys, xs = np.where(a > 12)
    if not len(ys):
        return im
    bottom = int(ys.max())
    band = max(12, int((bottom - int(ys.min())) * 0.06))
    y0 = max(0, bottom - band)
    sub = rgb[y0:bottom + 1]
    near = sub.min(axis=2) >= threshold
    # 只保留「贴底、且偏灰白」的像素，红果、深色鞋底不受影响
    low_sat = (sub.max(axis=2) - sub.min(axis=2)) <= 20
    kill = near & low_sat
    if not kill.any():
        return im
    new_a = a.copy()
    new_a[y0:bottom + 1][kill] = 0
    out = im.copy()
    out.putalpha(Image.fromarray(new_a, "L").filter(ImageFilter.GaussianBlur(0.8)))
    return out


def _pink_ghost_cut(im):
    """荔枝类白底图的底部粉灰投影：亮度高、饱和度低、偏粉，且集中在主体最下方。"""
    rgb = np.asarray(im.convert("RGB"), dtype=np.int16)
    a = np.asarray(im.getchannel("A"), dtype=np.uint8)
    ys, _ = np.where(a > 12)
    if not len(ys):
        return im
    top, bottom = int(ys.min()), int(ys.max())
    obj_h = max(1, bottom - top)
    band_top = bottom - int(obj_h * 0.16)
    sat = rgb.max(axis=2) - rgb.min(axis=2)
    bright = rgb.min(axis=2)
    r, g, b = rgb[:, :, 0], rgb[:, :, 1], rgb[:, :, 2]
    pinkish = (r >= g) & (b >= g) & (r - g <= 28)
    rows = np.arange(a.shape[0])[:, None]
    ghost = (rows >= band_top) & pinkish & (sat <= 60) & (bright >= 170) & (a > 0)
    # 越靠底越宽松：投影渐变到底部会接近纯白
    depth = (rows - band_top).clip(0, None)
    ghost |= (rows >= band_top) & (depth >= int(obj_h * 0.06)) & (sat <= 34) & (bright >= 185) & (a > 0)
    # 荔枝底部那块「宽而扁」的投影：行宽明显大于主体正常底缘时，整行按浅色清掉
    for yy in range(bottom, band_top - 1, -1):
        idx = np.where(a[yy] > 12)[0]
        if not len(idx):
            continue
        span = idx.max() - idx.min() + 1
        if span > obj_h * 0.55:
            row = rgb[yy]
            row_sat = row.max(axis=1) - row.min(axis=1)
            row_bright = row.min(axis=1)
            ghost[yy] |= (row_sat <= 40) & (row_bright >= 178)
    if ghost.sum() < 100:
        return im
    new_a = a.copy()
    new_a[ghost] = 0
    out = im.copy()
    out.putalpha(Image.fromarray(new_a, "L").filter(ImageFilter.GaussianBlur(0.7)))
    return out


def _clear_white_fringe(im, bright=243, sat=18):
    """清掉主体边缘的浅色半透明残边（生成图底部投影常见）。"""
    rgb = np.asarray(im.convert("RGB"), dtype=np.int16)
    a = np.asarray(im.getchannel("A"), dtype=np.uint8)
    near_white = (rgb.min(axis=2) >= bright) & ((rgb.max(axis=2) - rgb.min(axis=2)) <= sat)
    fringe = near_white & (a > 0) & (a < 250)
    if fringe.sum() < 40:
        return im
    new_a = a.copy()
    new_a[fringe] = 0
    out = im.copy()
    out.putalpha(Image.fromarray(new_a, "L").filter(ImageFilter.GaussianBlur(0.6)))
    return out


def _drop_bottom_ghost(im, alpha_cut=250):
    """底部残影：主体下方若出现「宽而扁」的浅色连片，按行收缩掉。"""
    a = np.array(im.getchannel("A"), dtype=np.uint8)
    h, w = a.shape
    ys, xs = np.where(a > 12)
    if not len(ys):
        return im
    bottom, top = int(ys.max()), int(ys.min())
    obj_h = max(1, bottom - top)
    limit = max(2, int(obj_h * 0.02))
    new_a = a.copy()
    for _ in range(limit):
        row = new_a[bottom]
        idx = np.where(row > 12)[0]
        if not len(idx):
            bottom -= 1
            continue
        width = idx.max() - idx.min() + 1
        if width < obj_h * 0.30:
            break
        new_a[bottom] = 0
        bottom -= 1
    out = im.copy()
    out.putalpha(Image.fromarray(new_a, "L"))
    return out


def _trim_narrow_tail(im, max_ratio=0.16, max_height_ratio=0.05):
    """裁掉主体底部迅速收窄的浅色投影尾。

    白底商品照常在底部留一条比主体窄得多的灰粉投影。它和主体相连，
    单纯按颜色删会误伤白瓷底足，所以这里按「行宽 / 主体最大行宽」判断：
    只从最底部向上裁连续窄尾，且最多裁主体高度的 5%。
    """
    a = np.array(im.getchannel("A"), dtype=np.uint8)
    ys, xs = np.where(a > 12)
    if not len(ys):
        return im
    top, bottom = int(ys.min()), int(ys.max())
    widths = []
    for y in range(top, bottom + 1):
        idx = np.where(a[y] > 12)[0]
        widths.append(0 if not len(idx) else int(idx.max() - idx.min() + 1))
    max_w = max(widths or [0])
    if max_w <= 0:
        return im
    limit = max(1, int((bottom - top + 1) * max_height_ratio))
    cut = 0
    y = bottom
    while y >= top and cut < limit:
        idx = np.where(a[y] > 12)[0]
        if not len(idx):
            y -= 1
            cut += 1
            continue
        width = int(idx.max() - idx.min() + 1)
        if width > max_w * max_ratio:
            break
        a[y] = 0
        y -= 1
        cut += 1
    if cut == 0:
        return im
    out = im.copy()
    out.putalpha(Image.fromarray(a, "L").filter(ImageFilter.GaussianBlur(0.5)))
    return out


def _cut_pink_floor(im):
    """白底照片的粉色落地投影：低饱和、偏粉、位于主体下缘。

    只在底部 18% 内判断，并要求 r≥g、b≥g、饱和度低、亮度高。
    这样红果本体（高饱和）和深色底足（低亮度）都不会被误删。
    """
    rgb = np.asarray(im.convert("RGB"), dtype=np.int16)
    a = np.asarray(im.getchannel("A"), dtype=np.uint8)
    ys, _ = np.where(a > 12)
    if not len(ys):
        return im
    top, bottom = int(ys.min()), int(ys.max())
    band = max(8, int((bottom - top) * 0.18))
    r, g, b = rgb[:, :, 0], rgb[:, :, 1], rgb[:, :, 2]
    sat = rgb.max(axis=2) - rgb.min(axis=2)
    bright = rgb.min(axis=2)
    pink = (r >= g + 4) & (b >= g) & (sat <= 55) & (bright >= 140)
    kill = (a > 0) & pink
    kill[:max(0, bottom - band)] = False
    if kill.sum() < 40:
        return im
    new_a = a.copy()
    new_a[kill] = 0
    out = im.copy()
    out.putalpha(Image.fromarray(new_a, "L").filter(ImageFilter.GaussianBlur(0.7)))
    return out


def _cut_connected_floor_shadow(im):
    """红果类白底图：清掉与透明背景连通、贴着底部的低饱和投影。

    只在「红色高饱和主体占比 > 8%」时启用，避免误伤白瓷、茶叶罐和文创。
    投影可能夹在果子之间，所以从底部透明区出发，沿低饱和像素洪泛，
    只删与画布底部连通的浅灰区域，不碰果子本体。
    """
    rgb = np.asarray(im.convert("RGB"), dtype=np.int16)
    a = np.asarray(im.getchannel("A"), dtype=np.uint8)
    h, w = a.shape
    sat = rgb.max(axis=2) - rgb.min(axis=2)
    bright = rgb.min(axis=2)
    r, g, b = rgb[:, :, 0], rgb[:, :, 1], rgb[:, :, 2]
    red = (r >= g + 35) & (r >= b + 20) & (sat >= 90) & (a > 200)
    if red.sum() < (a > 12).sum() * 0.08:
        return im
    ys, _ = np.where(a > 12)
    if not len(ys):
        return im
    top, bottom = int(ys.min()), int(ys.max())
    band_top = max(0, bottom - int((bottom - top) * 0.25))
    cand = (a > 0) & (sat <= 60) & (bright >= 120)
    cand[:band_top] = False
    # 种子：底部透明区或画布底边附近的候选像素
    seed = np.zeros((h, w), dtype=bool)
    seed[band_top:, :] = (a[band_top:, :] <= 12)
    # 从底部行开始，沿 4 邻域只走透明或候选像素
    mask = np.zeros((h, w), dtype=bool)
    stack = list(zip(*np.where(seed)))
    while stack:
        y, x = stack.pop()
        if mask[y, x]:
            continue
        if not (a[y, x] <= 12 or cand[y, x]):
            continue
        mask[y, x] = True
        for ny, nx in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
            if 0 <= ny < h and 0 <= nx < w and not mask[ny, nx]:
                if a[ny, nx] <= 12 or cand[ny, nx]:
                    stack.append((ny, nx))
    kill = mask & (a > 0) & (np.arange(h)[:, None] >= band_top)
    if kill.sum() < 100:
        return im
    new_a = a.copy()
    new_a[kill] = 0
    out = im.copy()
    out.putalpha(Image.fromarray(new_a, "L").filter(ImageFilter.GaussianBlur(0.7)))
    return out


def _strip_shadow_blob(im):
    """去掉主体底部那块「与边缘连通的浅灰投影」：从图像底部向上洪泛，只吃低饱和浅色。"""
    rgb = np.asarray(im.convert("RGB"), dtype=np.int16)
    a = np.asarray(im.getchannel("A"), dtype=np.uint8)
    h, w = a.shape
    sat = rgb.max(axis=2) - rgb.min(axis=2)
    bright = rgb.min(axis=2)
    ghost = (a > 0) & (sat <= 26) & (bright >= 222)
    if not ghost.any():
        return im
    # 从底边与左右下角出发，只吃与画布边缘连通的 ghost 区，主体内部白瓷不受影响
    seed = np.zeros((h, w), dtype=bool)
    seed[h - 1, :] = ghost[h - 1, :]
    seed[:, 0] |= ghost[:, 0]
    seed[:, -1] |= ghost[:, -1]
    if not seed.any():
        return im
    mask = np.zeros((h, w), dtype=bool)
    stack = list(zip(*np.where(seed)))
    while stack:
        y, x = stack.pop()
        if mask[y, x] or not ghost[y, x]:
            continue
        mask[y, x] = True
        for ny, nx in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
            if 0 <= ny < h and 0 <= nx < w and not mask[ny, nx] and ghost[ny, nx]:
                stack.append((ny, nx))
    if mask.sum() < 50:
        return im
    new_a = a.copy()
    new_a[mask] = 0
    out = im.copy()
    out.putalpha(Image.fromarray(new_a, "L").filter(ImageFilter.GaussianBlur(0.8)))
    return out


def cutout(image_bytes, box=None, threshold=232, use_rembg=True):
    """抠像。优先 rembg，其次白底快通道。

    返回 (png_bytes, method_note)。box 为 [x1,y1,x2,y2]，用于框选主体。
    """
    im = Image.open(io.BytesIO(image_bytes))
    if has_alpha(im):
        out = im.convert("RGBA")
        note = "已有透明通道"
    else:
        rgb = im.convert("RGB")
        out = None
        if use_rembg:
            try:
                from rembg import remove  # 本地、免费、离线
                out = remove(rgb)
                note = "rembg"
            except Exception:
                out = None
        if out is None:
            out = _white_cutout(rgb, threshold=threshold)
            note = "白底快通道"
    if box:
        m = Image.new("L", out.size, 0)
        ImageDraw.Draw(m).rectangle(box, fill=255)
        out.putalpha(Image.composite(out.getchannel("A"), Image.new("L", out.size, 0), m))
    out = _strip_floor_shadow(out)
    out = _pink_ghost_cut(out)
    out = _strip_shadow_blob(out)
    out = _clear_white_fringe(out)
    out = _drop_bottom_ghost(out)
    out = _trim_narrow_tail(out)
    out = _cut_pink_floor(out)
    out = _cut_connected_floor_shadow(out)
    bb = _alpha_bbox(out)
    if not bb:
        raise RuntimeError("抠像后没有不透明像素，请换一张主体清晰的图")
    buf = io.BytesIO()
    out.save(buf, "PNG")
    return buf.getvalue(), note


def _apply_motif_to_subject(cup, motif_bytes, opacity=0.55):
    """把纹样印到商品表面（离线降级用）。

    只在 mock / 像素锁定这类「不把商品送进模型」的路径里用：
    纹样按商品外接框铺满、用商品 alpha 裁切，再以 multiply 混合，
    这样原有的高光、暗部与釉面质感还在，看起来像印在器物上，
    而不是贴在图片角落的贴纸。
    """
    m = Image.open(io.BytesIO(motif_bytes)).convert("RGB")
    w, h = cup.size
    if w < 8 or h < 8:
        return cup
    # 等比铺满外接框，短边对齐，避免纹样被拉扁。
    k = max(w / max(1, m.width), h / max(1, m.height))
    mw, mh = max(1, int(m.width * k)), max(1, int(m.height * k))
    m = m.resize((mw, mh), Image.LANCZOS)
    left = (mw - w) // 2
    top = (mh - h) // 2
    m = m.crop((left, top, left + w, top + h))

    base = cup.convert("RGB")
    blended = Image.blend(base, Image.composite(m, base, cup.getchannel("A")), opacity)
    out = cup.copy()
    out.paste(blended, (0, 0), cup.getchannel("A"))
    return out


def compose(bg_bytes, subject_png_bytes, scene=None, scale=None, cx=None, base_y=None,
            motif_bytes=None):
    """把商品原像素合成到生成背景上。只缩放，不重绘。

    真实后端由生成模型把纹样画在商品上；这里只在 mock / 像素锁定这类
    不送商品的路径里，把纹样近似印到商品表面作为离线降级。
    早期版本把纹样贴到背景角落，那是错的，已经去掉。
    """
    cfg = SCENES.get(scene) or SCENES["ceramic_daily"]
    bg = Image.open(io.BytesIO(bg_bytes)).convert("RGB")
    cup = Image.open(io.BytesIO(subject_png_bytes))
    if not has_alpha(cup):
        raise RuntimeError(
            "主体资产没有透明通道：直接把不透明图贴进场景会带出原图底色。"
            "请先抠像，或改用带 alpha 的 PNG。"
        )
    cup = cup.convert("RGBA")
    bb = _alpha_bbox(cup)
    if not bb:
        raise RuntimeError("主体资产没有不透明像素")
    cup = cup.crop(bb)
    if motif_bytes:
        cup = _apply_motif_to_subject(cup, motif_bytes)

    scale = float(scale if scale is not None else cfg["scale"])
    cx = int(cx if cx is not None else bg.width / 2)
    base_y = int(base_y if base_y is not None else cfg["base_y"] * bg.height / 1024.0)

    layer = bg.copy()

    w = int(round(cup.width * scale))
    h = int(round(cup.height * scale))
    # 主体必须完整落在画布内；超高时按画布高度回缩，避免 y 变负
    max_w = int(bg.width * 0.92)
    max_h = int(bg.height * 0.90)
    if w > max_w or h > max_h:
        k = min(max_w / max(1, w), max_h / max(1, h))
        w, h = max(1, int(w * k)), max(1, int(h * k))
    w = min(w, bg.width)
    h = min(h, bg.height)
    x = int(round(cx - w / 2))
    x = max(0, min(x, bg.width - w))
    y = int(round(base_y - h))
    y = max(0, min(y, bg.height - h))
    base_y = min(bg.height, max(h, base_y))
    obj = cup.resize((w, h), Image.LANCZOS)

    sh = Image.new("L", bg.size, 0)
    sw = w * cfg["swf"]
    shh = max(10, h * cfg["shf"])
    ImageDraw.Draw(sh).ellipse([cx - sw / 2, base_y - shh / 2, cx + sw / 2, base_y + shh / 2], fill=230)
    sh = sh.filter(ImageFilter.GaussianBlur(max(7, int(w * 0.032))))
    layer = Image.composite(Image.new("RGB", bg.size, (0, 0, 0)), layer, sh.point(lambda v: int(v * cfg["sstr"])))

    # 环境光遮蔽环：主体边缘外侧压一圈暗，避免浅色商品融进浅色背景
    obj_full = cup.resize((w, h), Image.LANCZOS)
    a = obj_full.getchannel("A")
    ring = Image.new("L", bg.size, 0)
    ring.paste(a, (x, y))
    ring = ring.filter(ImageFilter.MaxFilter(9)).filter(ImageFilter.GaussianBlur(6))
    occ = np.asarray(ring, dtype=np.float32) / 255.0
    occ = np.clip(occ * 0.55, 0, 1)
    layer_np = np.asarray(layer, dtype=np.float32)
    layer = Image.fromarray((layer_np * (1.0 - occ[..., None] * 0.28)).clip(0, 255).astype(np.uint8), "RGB")

    base_buf = io.BytesIO()
    layer.save(base_buf, "PNG")
    layer.paste(obj, (x, y), obj)

    buf = io.BytesIO()
    layer.save(buf, "PNG")
    return buf.getvalue(), {"x": x, "y": y, "w": w, "h": h, "base_y": base_y,
                            "scene": scene or "ceramic_daily",
                            "base_png": base_buf.getvalue()}


def verify(out_bytes, subject_png_bytes, placement, bg_bytes=None):
    """校验分三层：回贴一致性、主体外白边、真实轮廓 IoU。"""
    out = np.array(Image.open(io.BytesIO(out_bytes)).convert("RGB"))
    cup = Image.open(io.BytesIO(subject_png_bytes)).convert("RGBA")
    cup = cup.crop(_alpha_bbox(cup))
    w, h = placement["w"], placement["h"]
    obj = cup.resize((w, h), Image.LANCZOS)
    arr_o = np.array(obj.convert("RGB"))
    arr_a = np.array(obj.getchannel("A"))
    x, y = placement["x"], placement["y"]
    reg = out[y:y + h, x:x + w]
    if reg.shape[:2] != arr_o.shape[:2]:
        raise RuntimeError("主体落点越界：输出区域 %s 与主体 %s 不一致" % (reg.shape[:2], arr_o.shape[:2]))
    core = arr_a == 255
    if not core.any():
        raise RuntimeError("主体没有完全不透明的核心像素，无法校验")
    diff = np.abs(reg.astype(int) - arr_o.astype(int)).max(axis=2)
    max_diff = int(diff[core].max())
    exact = round(float((diff[core] == 0).mean()), 6)

    iou = None
    border_mismatch = None
    iou_reliable = False
    # 用「贴主体之前、已含接触阴影的底图」做差，隔离出主体本身，避免阴影拉低 IoU
    ref = placement.get("base_png") or bg_bytes
    if ref:
        base = np.array(Image.open(io.BytesIO(ref)).convert("RGB")).astype(int)
        if base.shape == out.shape:
            # 输出与底图都是 PNG，合成后只有主体覆盖区会变。阈值取 1 而不是 8，
            # 否则深色商品贴在深色背景上时，微小但真实的像素变化会被漏检。
            changed = np.abs(out.astype(int) - base).max(axis=2) > 1
            detected = changed[y:y + h, x:x + w]
            alpha = arr_a > 12
            inter = np.logical_and(detected, alpha).sum()
            union = np.logical_or(detected, alpha).sum()
            iou = round(float(inter / union), 4) if union else 0.0
            base_reg = base[y:y + h, x:x + w]
            core_px = arr_a == 255
            if core_px.any():
                contrast = float(np.abs(arr_o[core_px].astype(int) - base_reg[core_px]).mean())
                iou_reliable = contrast >= 12.0
            # 完全透明的像素必须与原底图一致；半透明边缘允许参与合成
            outside = arr_a == 0
            if outside.any():
                border_mismatch = float((np.abs(reg.astype(int) - base_reg).max(axis=2)[outside] > 8).mean())

    if not iou_reliable:
        iou = None
    ok = (max_diff == 0
          and (border_mismatch is None or border_mismatch < 0.005)
          and (iou is None or iou >= 0.98))
    return {
        "max_pixel_diff": max_diff,
        "exact_match_ratio": exact,
        "subject_core_px": int(core.sum()),
        "border_mismatch_ratio": None if border_mismatch is None else round(border_mismatch, 4),
        "iou": iou,
        "iou_reliable": iou_reliable,
        "verdict": "可上架" if ok else "需复核",
    }


def verify_generated(out_bytes, subject_png_bytes):
    """图生图/文生图的校验：不能再用「像素回贴」口径。

    这里做两件可解释的事：
    - 主色相似度：与主体主色相比，输出是否明显跑色（粗筛，不假装是精确保真）
    - 主体区变化率：图生图无法保证像素级一致，只能标记为「需复核」
    """
    out = np.array(Image.open(io.BytesIO(out_bytes)).convert("RGB"))
    subj = Image.open(io.BytesIO(subject_png_bytes)).convert("RGBA")
    bb = _alpha_bbox(subj)
    subj = subj.crop(bb)
    mask = np.array(subj.getchannel("A")) > 32
    sp = np.array(subj.convert("RGB"))[mask]
    op = out.reshape(-1, 3)
    if not len(sp):
        return {"max_pixel_diff": None, "exact_match_ratio": None,
                "subject_core_px": 0, "border_mismatch_ratio": None,
                "iou": None, "iou_reliable": False, "color_similarity": None,
                "verdict": "需复核", "note": "主体没有不透明像素"}
    s_mean = sp.mean(axis=0)
    # 用「主体主色在输出中是否仍有足够接近的像素」衡量，而不是拿整图平均色比
    # （整图平均色会被背景吃掉，浅底深底都会误判）。
    d = np.linalg.norm(op.astype(np.float32) - s_mean.astype(np.float32), axis=1)
    near = float((d < 60).mean())
    sim = round(min(1.0, near * 4.0), 3)
    return {
        "max_pixel_diff": None,
        "exact_match_ratio": None,
        "subject_core_px": int(mask.sum()),
        "border_mismatch_ratio": None,
        "iou": None,
        "iou_reliable": False,
        "color_similarity": sim,
        "verdict": "需复核",
        "note": "图生图结果不承诺像素级一致，需人工核对主体结构、纹样与色标。",
    }


def subject_library():
    """工程内主体资产：assets/subjects/*.png。"""
    out = []
    if not os.path.isdir(SUBJECT_DIR):
        return out
    # 按 SUBJECT_LABELS 的声明顺序排，别用文件名字典序：
    # 否则 apparel 下 -bag 会排在 -dress 前面，切到服饰默认主体成了托特包，
    # 而机位 / 构图的服饰白模是连衣裙，看起来对不上。
    rank = {k: i for i, k in enumerate(SUBJECT_LABELS)}
    files = sorted((f for f in os.listdir(SUBJECT_DIR) if f.lower().endswith(".png")),
                   key=lambda f: (rank.get(os.path.splitext(f)[0], 10 ** 6), f))
    for fn in files:
        path = os.path.join(SUBJECT_DIR, fn)
        try:
            with Image.open(path) as im:
                ok = has_alpha(im)
                size = im.size
        except Exception:
            continue
        stem = os.path.splitext(fn)[0]
        cat, label = SUBJECT_LABELS.get(stem, (stem.split("-")[1] if stem.count("-") >= 1 else "ceramic", stem))
        out.append({"key": stem, "cat": cat, "label": label, "path": path,
                    "rel": os.path.relpath(path, os.path.dirname(ROOT)).replace("\\", "/"),
                    "alpha": ok, "size": size})
    return out


def bg_library():
    """离线背景库：按 SCENES 的 mock 前缀归组。"""
    out = {}
    if not os.path.isdir(BG_DIR):
        return out
    files = sorted(f for f in os.listdir(BG_DIR) if f.lower().endswith(".png"))
    for key, cfg in SCENES.items():
        pre = cfg.get("mock")
        hits = [f for f in files if pre and f.startswith(pre)]
        out[key] = [{"file": f, "rel": os.path.relpath(os.path.join(BG_DIR, f),
                                                       os.path.dirname(ROOT)).replace("\\", "/")}
                    for f in hits]
    return out


def catalog():
    """给前端的品类 → 场景 → 卖点目录。"""
    subjects = subject_library()
    bgs = bg_library()
    preset_dir = os.path.join(ASSETS, "presets")

    def preset_rel(name):
        fp = os.path.join(preset_dir, name)
        if not os.path.exists(fp):
            return None
        return os.path.relpath(fp, os.path.dirname(ROOT)).replace("\\", "/")

    def cat_preset(kind, cat, key):
        """按品类取预设图，缺图时退回通用图。"""
        for name in ("%s-%s-%s.png" % (kind, cat, key), "%s-%s.png" % (kind, key)):
            rel = preset_rel(name)
            if rel:
                return rel
        return None

    cats = [c["key"] for c in CATEGORIES]
    out = []
    for c in CATEGORIES:
        out.append({
            "key": c["key"],
            "label": c["label"],
            "subject": c["subject"],
            "points": c["points"],
            "subjects": [s for s in subjects if s["cat"] == c["key"]],
            "scenes": [{"key": k, "label": SCENES[k]["label"], "bgs": bgs.get(k, [])}
                       for k in c["scenes"]],
        })
    import figures
    return {
        "categories": out,
        "motifs": MOTIFS,
        # 每个品类的纹样落位说明 + 是否默认可用（农产品需用户确认）
        "motif_surface": figures.MOTIF_SURFACE,
        "motif_presets": [{"key": m, "label": m, "rel": preset_rel("motif-%s.png" % m.replace(" ", ""))}
                          for m in MOTIFS],
        "cameras": [{"key": k, "label": v["label"], "preset": preset_rel("camera-%s.png" % k),
                     "presets": {cat: cat_preset("camera", cat, k) for cat in cats}}
                    for k, v in figures.CAMERAS.items()],
        "narratives": [{"key": k, "label": v["label"], "audience": v["audience"]}
                       for k, v in figures.NARRATIVES.items()],
        "lights": [{"key": k, "label": v["label"], "preset": preset_rel("light-%s.png" % k)}
                   for k, v in figures.LIGHTS.items()],
        "slot_presets": {k: preset_rel("slot-%s.png" % k) for k in figures.SLOTS},
        "slot_presets_by_cat": {k: {cat: cat_preset("slot", cat, k) for cat in cats}
                                for k in figures.SLOTS},
        # 模式不再由用户选择：有图走图生图，没图走文生图。
        # 像素锁定退化为「重出时的修复手段」，由前端在单张重出时显式触发。
        "render_policy": {
            "auto": "有商品主体或参考图时走图生图，否则文生图",
            "repair": "单张重出可选像素锁定：只生成背景，再把原商品像素合成回去",
        },
    }
