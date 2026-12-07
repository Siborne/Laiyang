# -*- coding: utf-8 -*-
"""来样 LAIYANG · 本地服务（零第三方 Web 框架，仅需 pillow + numpy）

启动：python server.py  → http://127.0.0.1:8899/
接口：
  GET  /api/providers            列出可插拔生图后端（含是否已配置就绪）
  GET  /api/state                品类 / 场景 / 卖点 / 母题 / 图位 / 主体库
  GET  /api/img?p=相对路径        读取工程内图片
  POST /api/cutout               抠像（body: {image: base64, box: [x1,y1,x2,y2]?}）
  POST /api/order                一次出整套：按图位生成背景 → 合成 → 校验
  POST /api/regenerate           单张重生成，不重跑整套
  POST /api/export               整包导出 zip
  GET  /api/orders               历史来样单
  GET/POST /api/config           读写 provider 配置（密钥只落本地文件）
"""

import base64
import io
import json
import mimetypes
import os
import re
import time
import urllib.parse
import urllib.request
import uuid
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from PIL import Image

import figures
import pipeline
import presets
import providers as prov_mod
import trust

ROOT = os.path.dirname(os.path.abspath(__file__))
WORK = os.path.dirname(ROOT)
WEB = os.path.join(ROOT, "web")
# 测试必须能把产物写到临时目录，否则每跑一次 unittest 就往用户的图集里塞十几单。
# 正常启动不设这个变量，仍然落在 laiyang/out 与 laiyang/orders。
_DATA = os.environ.get("LAIYANG_DATA_DIR") or ROOT
OUT = os.path.join(_DATA, "out")
ORDERS = os.path.join(_DATA, "orders")
EXPORTS = os.path.join(OUT, "exports")
UPLOADS = os.path.join(OUT, "uploads")
DEMO_PRODUCT = os.path.join(WORK, "object-extraction-result", "4ba08ef29e2d4072b105de5aa23db192.png")
for _d in (OUT, ORDERS, EXPORTS, UPLOADS):
    os.makedirs(_d, exist_ok=True)

# 预设图首次启动时生成；失败不阻塞服务，前端会回退到无缩略图
try:
    presets.ensure_all()
except Exception:
    pass


def _safe(rel):
    p = os.path.normpath(os.path.join(WORK, rel.replace("\\", "/")))
    # 数据目录可能被 LAIYANG_DATA_DIR 指到别的盘（测试就是这么做的），
    # 那种情况下 rel 是绝对路径，只要落在 OUT 里同样放行。
    # 必须带分隔符比较，否则 out2/ 会被误判成 out/ 的子目录。
    for base in (WORK, OUT):
        if p == base or p.startswith(base + os.sep):
            # 聊天记录、会话快照、本机密钥不属于「图片素材」，不通过 /api/img 暴露。
            relp = os.path.relpath(p, WORK).replace("\\", "/")
            if relp == "laiyang/config.json" or relp.startswith(("reference/", ".dumate/")):
                return None
            return p
    return None


def _download(url):
    with urllib.request.urlopen(url, timeout=180) as r:
        return r.read()


def _resolve(rel):
    """把前端传来的相对工作区路径解析成绝对路径。"""
    if not rel:
        return None
    if os.path.isabs(rel) and os.path.exists(rel):
        return rel
    cand = os.path.normpath(os.path.join(WORK, rel.replace("\\", "/")))
    return cand if os.path.exists(cand) else None


def _url_for(path):
    try:
        rel = os.path.relpath(path, WORK)
    except ValueError:
        # Windows 跨盘没有相对路径，退回绝对路径，由 _safe 校验是否在 OUT 内。
        rel = os.path.abspath(path)
    return "/api/img?p=" + urllib.parse.quote(rel.replace("\\", "/"))


def _rel_for(path):
    """对外返回的路径：优先相对 WORK，跨盘时退回绝对路径。"""
    if not path:
        return ""
    try:
        return os.path.relpath(path, WORK).replace("\\", "/")
    except ValueError:
        return os.path.abspath(path).replace("\\", "/")


def _fit_canvas(raw, size):
    """把生成背景铺满目标画幅（等比裁切），保证输出比例真实。"""
    im = Image.open(io.BytesIO(raw)).convert("RGB")
    return _cover_resize(im, size)


def _cover_resize(im, size):
    tw, th = size
    if im.size == (tw, th):
        return im
    k = max(tw / im.width, th / im.height)
    nw, nh = max(tw, int(round(im.width * k))), max(th, int(round(im.height * k)))
    im = im.resize((nw, nh), Image.LANCZOS)
    left = (nw - tw) // 2
    top = (nh - th) // 2
    return im.crop((left, top, left + tw, top + th))


def _raw_bytes(im):
    buf = io.BytesIO()
    im.save(buf, "PNG")
    return buf.getvalue()


def _read_ref(rel, role, label="", slot="", ref_id=""):
    """把一个相对路径读成 provider 参考图；不存在或不是图片就跳过。"""
    fp = _resolve(rel)
    if not fp or not os.path.isfile(fp):
        return None
    try:
        with Image.open(fp) as im:
            im.verify()
        mime = mimetypes.guess_type(fp)[0] or "image/png"
        with open(fp, "rb") as f:
            return {"bytes": f.read(), "mime": mime, "role": role,
                    "label": label or os.path.basename(fp), "path": rel,
                    "slot": slot, "ref_id": ref_id}
    except Exception:
        return None


def _subject_paths(data):
    """本次要送进模型的商品主体路径列表（去重、保序）。

    新字段 `subject_paths` 支持多张：第一张是主商品，后面是同一商品的其他角度 /
    细节，都按「主体」的强约束送进模型。旧的 `subject_path` / `product_path`
    继续兼容，避免历史存档与批量模板失效。
    """
    out = []
    raw = data.get("subject_paths")
    if isinstance(raw, (list, tuple)):
        for rel in raw:
            if isinstance(rel, str) and rel and rel not in out:
                out.append(rel)
    for key in ("subject_path", "product_path"):
        rel = data.get(key)
        if isinstance(rel, str) and rel and rel not in out:
            out.append(rel)
    return out


REF_ROLE_TEXT = {
    "subject": "商品主体：器型、比例、纹样、颜色、Logo、文字必须与它完全一致，不能重绘",
    "slot": "构图参考：只决定商品在画面中的位置、占比与留白，不要照抄它的背景",
    "camera": "机位参考：只决定拍摄角度与透视，构图与背景仍按构图参考与背景要求",
    "light": "光位参考：只决定光源方向、软硬与色温，光影关系照它来",
    "background": "背景空镜：直接作为环境与台面，不要在里面再放商品",
    "motif": "纹样母题：作为商品表面的真实材质花纹，顺着器型 / 布面走，与商品是一体，不是贴图",
    "scene": "场景模板：提供环境气质，商品与光影仍按前面几条",
    "extra": "补充参考：用户自己上传的图。若它与商品主体相像，就按它校准器型与纹样；否则只作风格、道具或氛围参考",
}


def _proxy_target(url, cfg):
    """按设置决定直连还是走本机代理。

    代理只改写请求地址并加一个 x-target-url 头，鉴权与请求体不变。
    """
    if not (cfg or {}).get("proxy"):
        return url, {}
    return prov_mod.PROXY_URL, {"x-target-url": url, "Origin": "http://127.0.0.1:8899"}


def _ref_guide(refs):
    """按这次真实送出的参考图生成编号说明。

    以前这里写死「1 商品主体，2 图位构图，3 机位…」。用户没选背景或纹样时，
    编号就和实际图片错位，模型会把构图图当成背景。现在按 refs 的真实顺序生成。
    """
    if not refs:
        return ""
    lines = []
    for i, r in enumerate(refs, 1):
        role = r.get("role") or "extra"
        lines.append("%d %s" % (i, REF_ROLE_TEXT.get(role, REF_ROLE_TEXT["extra"])))
    return ("\n本次共 %d 张参考图，按顺序分别是：\n%s\n"
            "严格遵守每张参考图的职责边界；参考图里出现的文字、箭头、标注一律不要照抄。"
            "背景保持简洁，不要出现商品的重影、倒影分身或第二个商品。"
            % (len(refs), "；\n".join(lines)))


_EMPTY_SCENE_MARKERS = (
    "画面中没有任何", "没有任何商品", "没有任何衣物", "没有任何茶具",
    "没有任何茶叶", "没有任何果实", "没有任何食物", "没有任何成品",
    "没有任何展品", "没有道具", "没有模特", "没有杯碗", "没有包装",
    # 分句里不带「没有任何」的写法，例如「四周压暗、没有衣物、没有文字」。
    "没有衣物", "没有文字", "没有水印",
)
# 按长度倒序匹配：否则「…放置农产品」会先吃掉「…放置农产品商品」的前半段，
# 在环境描述里留下一个孤零零的「商品」。
_PLACEMENT_PHRASES = tuple(sorted((
    "，台面中央偏下留出干净空置区域",
    "，中央区域空置",
    "，画面中央留出干净空位用于平铺展示商品",
    "，画面中央留出大片干净空位用于商品",
    "，画面中央偏下留出干净空位放置商品",
    "，画面中央偏下留出干净空位放置文创商品",
    "，画面中央偏下留出干净空位放置农产品商品",
    "，画面中央偏下留出干净空位放置农产品",
    "，画面中央偏下留出干净空位",
    "，画面中央偏下留出干净空位用于放置服装商品",
    "，画面中央偏下留出空置台面",
    "，画面中央偏下留出空位放置展品",
    "，画面中央留出干净空位放置农产品",
    "，画面中央留出干净空位放置",
), key=len, reverse=True))


def _scene_environment(text):
    """把「空背景」底稿裁成纯环境描述。

    场景表同时服务两种用途：像素锁定要一张没有商品的空镜，图生图要的是
    环境 + 商品。底稿里的「没有任何物体 / 没有衣物 / 中央空置」只对前者成立，
    直接拼进图生图提示词会和「把商品画在这里」互相打架，所以在这一层剥掉。
    """
    base = text
    for marker in _EMPTY_SCENE_MARKERS:
        if marker in base:
            # 空镜否定句通常在同一句末尾，截到该分句起点即可。
            head, _, _ = base.partition(marker)
            cut = max(head.rfind("，"), head.rfind("。"), head.rfind("；"))
            base = head[:cut] if cut > 0 else head
    for phrase in _PLACEMENT_PHRASES:
        base = base.replace(phrase, "")
    # 「前景一块粗木台面，画面中央偏下留出…」删掉落位分句后会剩下
    # 「前景一块粗木台面商品」这种粘连，先补一个停顿再清孤立名词。
    base = re.sub(r"(台面|桌面|布面)(?=(商品|农产品|文创商品|展品))", r"\1，", base)
    # 注意：结束位置也要算，否则句末的「…台面，商品。」会漏掉。
    base = re.sub(r"[，、；]?(商品|农产品|文创商品)(?=[，。；]|$)", "", base)
    base = re.sub(r"，\s*。", "。", base)
    base = re.sub(r"[，、；]{2,}", "，", base)
    return base.rstrip("。，；、") + "。"


def build_prompt(data, slot, category, light):
    """拼一张图的提示词。预览接口和真实发样共用这一份，避免「看到的」和「发出的」不一致。

    返回 (prompt, scene, warning)。warning 非空表示需要用户先确认（例如农产品套纹样）。
    """
    scene = figures.slot_scene_key(category, slot) or "%s_daily" % category
    cfg = pipeline.SCENES.get(scene)
    if not cfg:
        raise RuntimeError("未知场景：%s" % scene)
    sp = [s for s in (data.get("selling_points") or []) if s]
    narrative = data.get("narrative") or "standard"
    camera = data.get("camera") or "front"
    # 每张构图可以有自己的画幅；没传时退回该构图声明的默认值。
    slot_ratio = (data.get("slot_ratios") or {}).get(slot) or figures.SLOTS.get(
        slot, {}).get("ratio")
    if slot == "detail" and camera == "front":
        # 细节图默认就该是微距；用户显式选了别的机位才覆盖。
        camera = "macro"
    bg_key = data.get("bg") or ""
    bg_cfg = pipeline.BACKGROUNDS.get(bg_key) or {}
    if bg_cfg:
        # 用户选了背景：环境描述以背景库为准，场景只提供品类语义。
        base = "电商商品摄影背景。%s" % bg_cfg["suffix"]
        # 背景已经决定了机位与光位，这里只保留品类气质，不再叠加场景环境描述。
        prompt = base + figures.slot_prompt(slot, light, narrative=narrative,
                                            camera=camera, scene_suffix=False,
                                            ratio=slot_ratio)
    else:
        # 场景表里的底稿是按「空背景」写的（给像素锁定用）。图生图要画商品，
        # 直接拼会把「画面中没有任何物体 / 没有衣物 / 中央区域空置」带进去，
        # 和后面的构图要求打架。这里只保留环境描述，落位交给构图要求。
        prompt = _scene_environment(cfg["prompt"]) + figures.slot_prompt(
            slot, light, narrative=narrative, camera=camera, ratio=slot_ratio)
    if sp:
        prompt += "卖点侧重：%s，画面需呼应这些卖点。" % "、".join(sp)
    motif_name = (data.get("motif_name") or "").strip()
    warning = ""
    if motif_name:
        # 纹样是商品表面的花纹，不是背景贴图。
        motif_txt, warning = figures.motif_prompt(
            category, motif_name, bool(data.get("motif_confirmed")))
        prompt += motif_txt
    user_prompt = (data.get("user_prompt") or "").strip()
    if user_prompt:
        prompt += "补充要求：" + user_prompt[:600]
    return prompt, scene, warning


def _ref_set(data, slot):
    """组装本次出图的参考图：主体 → 图位构图 → 机位 → 光位 → 背景 → 纹样 → 场景/补充。

    顺序固定，前端和提示词都用同一套编号，避免「传了但没用上」。
    图位是构图，背景是环境空镜，两者分开：这是「姿势 vs 场景」的对应关系。
    画布不参与排序：选了哪些参考就送哪些，顺序始终由这里决定。
    """
    refs = []
    slot_refs = data.get("slot_refs") or {}
    camera_refs = data.get("camera_refs") or {}
    light_refs = data.get("light_refs") or {}
    bg_refs = data.get("bg_refs") or {}
    motif_refs = data.get("motif_refs") or {}
    camera = data.get("camera") or "front"
    light = data.get("light") or "natural"
    bg = data.get("bg") or ""
    category = data.get("category") or "ceramic"

    # 商品主体支持多张：第 1 张是主商品，其余是同一商品的其他角度 / 细节，
    # 都按「主体」的强约束送进模型，保证器型、纹样、颜色一致。
    for rel in _subject_paths(data):
        r = _read_ref(rel, "subject", "商品主体")
        if r:
            refs.append(r)
    rest = []
    r = _read_ref(slot_refs.get(slot) or _cat_preset_rel("slot", category, slot),
                  "slot", "构图参考", slot=slot)
    if r:
        rest.append(r)
    r = _read_ref(camera_refs.get(camera) or _cat_preset_rel("camera", category, camera),
                  "camera", "机位参考")
    if r:
        rest.append(r)
    r = _read_ref(light_refs.get(light) or _cat_preset_rel("light", category, light),
                  "light", "光位参考")
    if r:
        rest.append(r)
    r = _read_ref(bg_refs.get(bg) or (_preset_rel("bg-" + bg) if bg else ""), "background", "背景空镜")
    if r:
        rest.append(r)
    # 纹样是商品表面的花纹：把纹样图作为参考送进模型，让它画在器表 / 布面上。
    motif_path = data.get("motif_path") or motif_refs.get(data.get("motif_name") or "")
    if not motif_path and data.get("motif_name"):
        motif_path = _preset_rel("motif-" + data["motif_name"].replace(" ", ""))
    if motif_path:
        r = _read_ref(motif_path, "motif", "纹样母题")
        if r:
            rest.append(r)
    r = _read_ref(data.get("scene_ref"), "scene", "场景模板")
    if r:
        rest.append(r)
    for i, rel in enumerate((data.get("extra_refs") or [])[:3]):
        # extra_refs 只传路径；ref_id 用来和前端节点 id（n-ref-xxx）对上。
        r = _read_ref(rel, "extra", "补充参考", ref_id=str(i))
        if r:
            rest.append(r)

    refs.extend(rest)
    return refs


def _bg_bytes(data):
    """用户选了背景时，锁定模式直接用它当底图，不再让模型另生成一张。"""
    bg = data.get("bg") or ""
    if not bg:
        return None
    rel = (data.get("bg_refs") or {}).get(bg) or _preset_rel("bg-" + bg)
    fp = _resolve(rel)
    if fp and os.path.isfile(fp):
        with open(fp, "rb") as f:
            return f.read()
    return None


def _preset_rel(name):
    fp = os.path.join(ROOT, "assets", "presets", name + ".png")
    return os.path.relpath(fp, WORK).replace("\\", "/") if os.path.exists(fp) else ""


def _cat_preset_rel(kind, category, key):
    """按品类取预设图：优先 camera-{品类}-{key}，没有再退回通用 camera-{key}。

    机位 / 构图都对每个品类单独出一套图，避免服装品类看到一只杯子。
    """
    for name in ("%s-%s-%s" % (kind, category, key), "%s-%s" % (kind, key)):
        rel = _preset_rel(name)
        if rel:
            return rel
    return ""


_SIZE_CACHE = {}


def _img_size(rel):
    """预设图的原始宽高，前端按它决定卡片比例（16:9 / 3:4 / 1:1 …）。

    只读文件头，不整张解码；结果按路径缓存，几百张预设也不会拖慢 /api/state。
    """
    if not rel:
        return None
    if rel in _SIZE_CACHE:
        return _SIZE_CACHE[rel]
    size = None
    try:
        from PIL import Image
        with Image.open(_resolve(rel)) as im:
            size = [im.size[0], im.size[1]]
    except Exception:
        size = None
    _SIZE_CACHE[rel] = size
    return size


def _library():
    """素材库：与「发样单」解耦的可复用预设。

    posewear 的结构是「姿势库 / 服装库 / 场景库」，这里对应成
    「机位库 / 光位库 / 背景库 / 纹样库 / 构图库」。前端点进任意一格，
    弹出一个卡片选择器，不再靠下拉框看文字。
    """
    groups = {}
    cats = [c["key"] for c in pipeline.CATEGORIES]
    cams = []
    for key, cfg in figures.CAMERAS.items():
        rel = _preset_rel("camera-" + key)
        presets = {cat: _cat_preset_rel("camera", cat, key) for cat in cats}
        cams.append({"key": key, "label": cfg["label"], "rel": rel,
                     "presets": presets,
                     "size": _img_size(rel),
                     "sizes": {cat: _img_size(r) for cat, r in presets.items()},
                     "url": _url_for(_resolve(rel)) if rel else "",
                     "suffix": cfg["suffix"]})
    lights = []
    for key, cfg in figures.LIGHTS.items():
        rel = _preset_rel("light-" + key)
        presets = {cat: _cat_preset_rel("light", cat, key) for cat in cats}
        lights.append({"key": key, "label": cfg["label"], "rel": rel,
                       "presets": presets,
                       "size": _img_size(rel),
                       "sizes": {cat: _img_size(r) for cat, r in presets.items()},
                       "url": _url_for(_resolve(rel)) if rel else "",
                       "suffix": cfg["suffix"]})
    bgs = []
    for key, cfg in pipeline.BACKGROUNDS.items():
        rel = _preset_rel("bg-" + key)
        bgs.append({"key": key, "label": cfg["label"], "group": cfg["group"], "rel": rel,
                    "size": _img_size(rel),
                    "url": _url_for(_resolve(rel)) if rel else ""})
    for g in sorted({b["group"] for b in bgs}):
        groups[g] = [b["key"] for b in bgs if b["group"] == g]
    slots = []
    for key, cfg in figures.SLOTS.items():
        rel = _preset_rel("slot-" + key)
        presets = {cat: _cat_preset_rel("slot", cat, key) for cat in cats}
        slots.append({"key": key, "label": cfg["label"], "ratio": cfg["ratio"],
                      "note": cfg["note"], "layout": cfg.get("layout", ""),
                      "rel": rel,
                      "presets": presets,
                      "size": _img_size(rel),
                      "sizes": {cat: _img_size(r) for cat, r in presets.items()},
                      "url": _url_for(_resolve(rel)) if rel else ""})
    motifs = []
    for name in pipeline.MOTIFS:
        rel = _preset_rel("motif-" + name.replace(" ", ""))
        motifs.append({"key": name, "label": name, "rel": rel,
                       "size": _img_size(rel),
                       "url": _url_for(_resolve(rel)) if rel else ""})
    return {"cameras": cams, "lights": lights, "backgrounds": bgs,
            "background_groups": groups, "slots": slots, "motifs": motifs}


def _gen_size(size):
    """生图尺寸：不足最小面积时按比例放大，出图后再回缩到交付尺寸。"""
    w, h = size
    if w * h >= figures.MIN_GEN_AREA:
        return (w, h)
    k = (figures.MIN_GEN_AREA / float(w * h)) ** 0.5
    return (int(round(w * k / 8.0)) * 8, int(round(h * k / 8.0)) * 8)


def _has_ref_image(data, slot):
    """判断这次发样到底有没有「用户提供的图」。

    有图 → 图生图；没有图 → 文生图。不再让用户手动选模式。
    预设图不算用户输入：它们是构图/光位示意，属于提示的一部分。
    """
    if _subject_paths(data):
        return True
    # 只选了母题名（没上传图）也算有参考：服务端会取对应的预设纹样图。
    if data.get("motif_path") or data.get("motif_name") or data.get("scene_ref"):
        return True
    if (data.get("slot_refs") or {}).get(slot):
        return True
    for key in ("camera_refs", "light_refs"):
        if (data.get(key) or {}).get(data.get("camera") if key == "camera_refs" else data.get("light")):
            return True
    return bool(data.get("extra_refs"))


def decide_mode(provider, has_user_image, force_lock=False):
    """决定这一张走文生图、图生图还是像素锁定。

    单独抽出来是为了能直接测：真实后端不支持图生图时必须报错，
    不能偷偷退回图层合成——用户要的是全 AI 生图链路。
    """
    caps = getattr(provider, "capabilities", ("text2img",))
    if force_lock or getattr(provider, "type", "") == "mock":
        return "lock"
    if not has_user_image:
        return "t2i"
    if "img2img" in caps:
        return "i2i"
    raise RuntimeError(
        "当前生图后端（%s）不支持图生图 / 多参考图，本次有商品或参考图无法送进模型。"
        "请换用支持图生图的后端（如 Seedream / OpenAI 兼容 / Gemini），"
        "或在设置里改用自定义协议。" % getattr(provider, "type", "unknown"))


def _save_order(record):
    fp = os.path.join(ORDERS, record["id"] + ".json")
    with open(fp, "w", encoding="utf-8") as f:
        json.dump(record, f, ensure_ascii=False, indent=2)
    return fp


def _load_orders(limit=20):
    items = []
    for fn in sorted(os.listdir(ORDERS), reverse=True):
        if not fn.endswith(".json"):
            continue
        try:
            with open(os.path.join(ORDERS, fn), encoding="utf-8") as f:
                items.append(json.load(f))
        except Exception:
            continue
        if len(items) >= limit:
            break
    return items


# ---------------------------------------------------------------- 后台任务
# 一次发样要跑十几秒到几分钟。前台请求会一直挂着、页面只能干等，
# 所以改成后台线程跑，前端轮询 /api/jobs/{id} 拿真实进度。
import threading  # noqa: E402

JOBS = {}
JOBS_LOCK = threading.Lock()
JOB_TTL = 6 * 3600


def _job_new(total=0):
    job_id = uuid.uuid4().hex[:12]
    with JOBS_LOCK:
        JOBS[job_id] = {
            "id": job_id, "state": "running", "done": 0, "total": total,
            "label": "排队中", "started": time.time(), "error": "",
            "result": None,
        }
        # 顺手清掉过期的旧任务，避免常驻进程越攒越多。
        for k in [k for k, v in JOBS.items() if time.time() - v["started"] > JOB_TTL]:
            JOBS.pop(k, None)
    return job_id


def _job_update(job_id, **kw):
    with JOBS_LOCK:
        job = JOBS.get(job_id)
        if job:
            job.update(kw)


def _job_get(job_id):
    with JOBS_LOCK:
        job = JOBS.get(job_id)
        return dict(job) if job else None


def _start_job(handler, data):
    slots = data.get("slots") or figures.DEFAULT_SLOTS
    job_id = _job_new(len(slots))

    def run():
        def progress(done, total, label):
            _job_update(job_id, done=done, total=total, label=label)
        try:
            result = handler._run_order(data, progress=progress)
            # 全部失败时不能报「完成 0 张」：那会让用户以为已经出图了。
            if not result.get("items") and result.get("errors"):
                first = result["errors"][0]
                _job_update(job_id, state="error", done=len(slots),
                            error="%s：%s" % (first.get("label") or first.get("slot"), first.get("error")),
                            label="失败", result=result)
            else:
                _job_update(job_id, state="done", done=len(slots), label="完成",
                            result=result)
        except Exception as e:
            _job_update(job_id, state="error", error=str(e),
                        result={"audit": getattr(e, "audit", None)})

    threading.Thread(target=run, daemon=True).start()
    return {"id": job_id, "state": "running"}


def _start_batch(handler, data):
    """批量模式：一套基础模板，一次跑多个 SKU，每个 SKU 可覆盖自己的模板。

    每个 SKU 仍然是一次完整的 _run_order，各自存档、各自出目录，
    这样单张重出、导出 ZIP、图集历史都能沿用现有逻辑。
    进度按「第几个 SKU / 每个 SKU 第几张」两层汇总成一个总数。

    items 支持两种写法：
      ["SKU-001", ...]                         纯 SKU 字符串，全部用基础模板
      [{"sku": "SKU-001", "overrides": {...}}] 逐 SKU 覆盖主体 / 品类 / 槽位等
    覆盖只允许白名单字段，避免前端误传把 provider 之类的全局配置改掉。
    """
    raw = data.get("items")
    if not raw:
        raw = data.get("skus") or []
    entries = []
    for it in raw:
        if isinstance(it, dict):
            sku = str(it.get("sku") or "").strip()
            over = it.get("overrides") or {}
            entries.append((sku, over if isinstance(over, dict) else {}))
        else:
            entries.append((str(it).strip(), {}))
    entries = [(s[:40], o) for s, o in entries if s][:50]
    if not entries:
        raise ValueError("批量模式至少需要一个 SKU")

    slots = data.get("slots") or figures.DEFAULT_SLOTS
    # 每个 SKU 的构图数可能被覆盖，先按最坏情况估总量，运行时再校正。
    total = sum(len(o.get("slots") or slots) for _, o in entries)
    job_id = _job_new(total)

    OVERRIDE_KEYS = (
        "category", "subject_path", "slots", "selling_points", "light", "camera",
        "bg", "ratio", "slot_ratios", "narrative", "motif_name", "motif_path", "user_prompt",
        "slot_refs", "camera_refs", "light_refs", "bg_refs", "motif_refs",
    )

    def run():
        orders, failed = [], []
        base = dict(data)
        base.pop("skus", None)
        base.pop("items", None)
        done = 0

        def cat_points(key):
            for c in pipeline.CATEGORIES:
                if c["key"] == key:
                    return c.get("points") or []
            return []

        for sku, over in entries:
            payload = dict(base, sku=sku)
            for k in OVERRIDE_KEYS:
                if k in over and over[k] not in (None, ""):
                    payload[k] = over[k]
            # 只换了品类、没换卖点时，基础模板的卖点属于别的品类，
            # 会被诚信校验判成「新增承诺」直接拦掉。这里换成新品类自己的卖点。
            if over.get("category") and "selling_points" not in over:
                pts = cat_points(over["category"])
                if pts:
                    payload["selling_points"] = pts[:2]
            per = len(payload.get("slots") or slots)
            label_of = sku

            def cb(n, _t, label, base_done=done, who=label_of):
                # 把「当前 SKU 的第 n 张」换算成全局进度。
                _job_update(job_id, done=base_done + n, total=total,
                            label="%s · %s" % (who, label))

            try:
                result = handler._run_order(payload, progress=cb)
                if result.get("items"):
                    orders.append({"sku": sku, "id": result.get("id"),
                                   "items": result.get("items") or [],
                                   "errors": result.get("errors") or [],
                                   "category": payload.get("category"),
                                   "subject_path": payload.get("subject_path")})
                else:
                    first = (result.get("errors") or [{}])[0]
                    failed.append({"sku": sku, "error": first.get("error") or "没有产出图"})
            except Exception as e:
                failed.append({"sku": sku, "error": str(e)})
            done += per
            _job_update(job_id, done=done, total=total)

        if not orders:
            first = failed[0] if failed else {"sku": "", "error": "批量任务没有产出任何图"}
            _job_update(job_id, state="error", label="失败",
                        error="%s：%s" % (first.get("sku") or "批量", first.get("error")),
                        result={"orders": [], "failed": failed})
        else:
            _job_update(job_id, state="done", done=total, total=total, label="完成",
                        result={"orders": orders, "failed": failed})

    threading.Thread(target=run, daemon=True).start()
    return {"id": job_id, "state": "running", "total": total}


class Handler(BaseHTTPRequestHandler):
    server_version = "Laiyang/0.1"

    def log_message(self, fmt, *args):
        pass

    def _send(self, code, body, ctype="application/json; charset=utf-8"):
        if isinstance(body, (dict, list)):
            body = json.dumps(body, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _body(self):
        n = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(n) if n else b"{}"
        try:
            return json.loads(raw.decode("utf-8") or "{}")
        except Exception:
            return {}

    # ---------- GET ----------
    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        if u.path.startswith("/web/"):
            rel = urllib.parse.unquote(u.path[len("/web/"):])
            fp = os.path.normpath(os.path.join(WEB, rel))
            if not fp.startswith(WEB + os.sep) or not os.path.isfile(fp):
                return self._send(404, {"error": "not found"})
            ctype = mimetypes.guess_type(fp)[0] or "application/octet-stream"
            with open(fp, "rb") as f:
                return self._send(200, f.read(), ctype + ("; charset=utf-8" if ctype.startswith("text/") or ctype.endswith("javascript") else ""))
        if u.path in ("/", "/index.html"):
            path = os.path.join(WEB, "index.html")
            if not os.path.exists(path):
                return self._send(404, {"error": "缺少 web/index.html"})
            with open(path, "rb") as f:
                return self._send(200, f.read(), "text/html; charset=utf-8")
        if u.path == "/api/providers":
            return self._send(200, prov_mod.list_providers())
        if u.path == "/api/state":
            payload = pipeline.catalog()
            payload["demo_product"] = os.path.relpath(DEMO_PRODUCT, WORK).replace("\\", "/") \
                if os.path.exists(DEMO_PRODUCT) else None
            payload["slots"] = [{"key": k, "label": v["label"], "ratio": v["ratio"],
                                 "note": v["note"], "layout": v.get("layout", ""),
                                 "preset": payload.get("slot_presets", {}).get(k),
                                 "size": _img_size(payload.get("slot_presets", {}).get(k)),
                                 "presets": payload.get("slot_presets_by_cat", {}).get(k, {})}
                                for k, v in figures.SLOTS.items()]
            payload["default_slots"] = figures.DEFAULT_SLOTS
            payload["ratios"] = list(figures.RATIOS.keys())
            payload["library"] = _library()
            return self._send(200, payload)
        if u.path == "/api/orders":
            return self._send(200, {"items": _load_orders()})
        if u.path.startswith("/api/jobs/"):
            job = _job_get(u.path.rsplit("/", 1)[-1])
            if not job:
                return self._send(404, {"error": "任务不存在或已过期"})
            return self._send(200, job)
        if u.path == "/api/img":
            q = urllib.parse.parse_qs(u.query)
            p = _safe((q.get("p") or [""])[0])
            if not p or not os.path.exists(p):
                return self._send(404, {"error": "not found"})
            ctype = mimetypes.guess_type(p)[0] or "image/png"
            with open(p, "rb") as f:
                return self._send(200, f.read(), ctype)
        if u.path == "/api/config":
            cfg = prov_mod.load_config()
            safe = {"default": cfg.get("default"), "providers": {}}
            for name, item in (cfg.get("providers") or {}).items():
                clean = {k: v for k, v in item.items() if k != "api_key"}
                clean["has_key"] = bool(item.get("api_key"))
                safe["providers"][name] = clean
            return self._send(200, safe)
        return self._send(404, {"error": "no route"})

    # ---------- POST ----------
    def do_POST(self):
        u = urllib.parse.urlparse(self.path)
        data = self._body()

        if u.path == "/api/config":
            cfg = prov_mod.load_config()
            incoming = data.get("providers") or {}
            for name, item in incoming.items():
                cfg.setdefault("providers", {}).setdefault(name, {}).update(item)
            if data.get("default"):
                cfg["default"] = data["default"]
            prov_mod.save_config(cfg)
            # 密钥不回传明文，前端只需要知道「填没填」。
            safe = {"default": cfg.get("default"), "providers": {}}
            for name, item in (cfg.get("providers") or {}).items():
                clean = {k: v for k, v in item.items() if k != "api_key"}
                clean["has_key"] = bool(item.get("api_key"))
                safe["providers"][name] = clean
            return self._send(200, {"ok": True, "config": safe})

        if u.path == "/api/motif":
            b64 = data.get("image") or ""
            if not b64:
                return self._send(400, {"error": "缺少 image（base64）"})
            if "," in b64[:100]:
                b64 = b64.split(",", 1)[1]
            raw = base64.b64decode(b64)
            fp = os.path.join(OUT, "motif.png")
            with open(fp, "wb") as f:
                f.write(raw)
            try:
                with Image.open(fp) as im:
                    im.verify()
                    size = [im.size[0], im.size[1]]
            except Exception:
                return self._send(400, {"error": "纹样不是有效图片"})
            return self._send(200, {"ok": True, "path": fp,
                                    "size": size, "url": _url_for(fp)})

        if u.path == "/api/cutout":
            b64 = data.get("image") or ""
            if not b64:
                return self._send(400, {"error": "缺少 image（base64）"})
            if "," in b64[:100]:
                b64 = b64.split(",", 1)[1]
            try:
                # rembg 首次使用会下载约 1GB 模型；默认走白底快通道，显式设置
                # LAIYANG_REMBG=1 才启用，避免用户上传时被长时间卡住。
                use_rembg = os.environ.get("LAIYANG_REMBG") == "1"
                png, method = pipeline.cutout(base64.b64decode(b64), data.get("box"),
                                              threshold=int(data.get("threshold") or 232),
                                              use_rembg=use_rembg)
            except Exception as e:
                return self._send(500, {"error": str(e)})
            name = "subject-%s.png" % uuid.uuid4().hex[:8]
            fp = os.path.join(OUT, name)
            with open(fp, "wb") as f:
                f.write(png)
            try:
                with Image.open(fp) as im:
                    size = [im.size[0], im.size[1]]
            except Exception:
                size = None
            return self._send(200, {"ok": True, "method": method,
                                    "path": fp, "size": size, "url": _url_for(fp)})

        if u.path == "/api/upload":
            b64 = data.get("image") or ""
            if not b64:
                return self._send(400, {"error": "缺少 image（base64）"})
            if "," in b64[:100]:
                b64 = b64.split(",", 1)[1]
            try:
                raw = base64.b64decode(b64)
                with Image.open(io.BytesIO(raw)) as im:
                    im.verify()
            except Exception:
                return self._send(400, {"error": "不是有效图片"})
            kind = figures.safe_name(data.get("kind") or "ref")
            name = "%s-%s.png" % (kind, uuid.uuid4().hex[:8])
            fp = os.path.join(UPLOADS, name)
            with open(fp, "wb") as f:
                f.write(raw)
            # 上传图也要带真实宽高：画布卡片按它的比例决定形状。
            try:
                with Image.open(fp) as im:
                    size = [im.size[0], im.size[1]]
            except Exception:
                size = None
            return self._send(200, {"ok": True, "path": fp, "rel": _rel_for(fp),
                                    "size": size, "url": _url_for(fp)})

        if u.path == "/api/audit":
            category = data.get("category") or "ceramic"
            slots = data.get("slots") or figures.DEFAULT_SLOTS
            allowed = next((c["points"] for c in pipeline.CATEGORIES if c["key"] == category), [])
            return self._send(200, trust.audit(category, data.get("selling_points") or [], slots,
                                               data.get("motif_name") or "",
                                               data.get("user_prompt") or "",
                                               allowed_points=allowed))

        if u.path == "/api/test":
            return self._handle_test(data)

        if u.path == "/api/prompt":
            # 让用户看到「这次到底发了什么」：每张图的完整提示词 + 纹样落位说明。
            category = data.get("category") or "ceramic"
            light = data.get("light") or "natural"
            slots = data.get("slots") or figures.DEFAULT_SLOTS
            # 预览里也要能看到参考图，否则用户只能读文字猜「到底喂了什么图」。
            data = dict(data)
            data.setdefault("category", category)
            out = []
            for slot in slots:
                if slot not in figures.SLOTS:
                    continue
                try:
                    prompt, scene, warning = build_prompt(data, slot, category, light)
                except Exception as e:
                    out.append({"slot": slot, "label": figures.SLOTS[slot]["label"],
                                "error": str(e)})
                    continue
                refs = [{"role": r["role"], "label": r["label"],
                         "role_text": REF_ROLE_TEXT.get(r["role"], ""),
                         "url": _url_for(_resolve(r["path"]))}
                        for r in _ref_set(data, slot) if r.get("path")]
                out.append({"slot": slot, "label": figures.SLOTS[slot]["label"],
                            "scene": scene, "prompt": prompt, "warning": warning,
                            "refs": refs})
            surface = figures.MOTIF_SURFACE.get(category) or figures.MOTIF_SURFACE["ceramic"]
            return self._send(200, {"items": out, "motif_surface": surface,
                                    "motif_name": data.get("motif_name") or ""})

        if u.path == "/api/order":
            try:
                return self._send(200, self._run_order(data))
            except ValueError as e:
                body = {"error": str(e)}
                if getattr(e, "audit", None):
                    body["audit"] = e.audit
                return self._send(422 if getattr(e, "audit", None) else 400, body)
            except Exception as e:
                return self._send(500, {"error": str(e)})

        if u.path == "/api/jobs":
            return self._send(200, _start_job(self, data))

        if u.path == "/api/batch":
            try:
                return self._send(200, _start_batch(self, data))
            except ValueError as e:
                return self._send(400, {"error": str(e)})

        if u.path == "/api/regenerate":
            return self._handle_regenerate(data)

        if u.path == "/api/export":
            return self._handle_export(data)

        return self._send(404, {"error": "no route"})

    # ---------- 出图 ----------
    def _handle_test(self, data):
        """测试连接：发一个最小请求，确认地址、密钥、模型名三者能对上。

        不发真实出图请求，只列出模型（ark / openai_compat）或做一次鉴权探测，
        避免客户点一下「测试」就烧掉一次出图额度。
        """
        item = data.get("provider") or {}
        ptype = item.get("type") or "ark"
        base = (item.get("base_url") or "").rstrip("/")
        key = item.get("api_key") or ""
        model = item.get("model") or ""
        if not key:
            # 前端不回传已保存的密钥；这里按「地址 + 模型」找回同一条配置的密钥。
            cfg = prov_mod.load_config()
            for name, saved in (cfg.get("providers") or {}).items():
                if saved.get("base_url", "").rstrip("/") == base and saved.get("model") == model:
                    key = saved.get("api_key") or ""
                    break
        # 自定义 raw 协议没有 base_url / model，只认完整 URL。
        is_raw = ptype == "custom" and (item.get("protocol") or "openai") == "raw"
        if is_raw:
            if not (item.get("url") or "").strip():
                return self._send(400, {"ok": False, "error": "完全自定义协议需要填完整请求 URL"})
            return self._send(200, {"ok": True,
                                    "message": "该协议不走预检，保存后直接发样即可"})
        if not base or not key or not model:
            # 自定义服务的本机 / 内网网关常常不校验密钥，允许空 key 预检。
            if not (base and model) or (ptype != "custom" and not key):
                return self._send(400, {"ok": False, "error": "地址、密钥、模型名都要填"})
        try:
            if ptype == "ark" or (ptype == "custom" and item.get("protocol") == "ark"):
                url = base + "/models"
                hdrs = {"Authorization": "Bearer " + key} if key else {}
                url, extra = _proxy_target(url, item)
                hdrs.update(extra)
                req = urllib.request.Request(url, headers=hdrs)
                with urllib.request.urlopen(req, timeout=20) as r:
                    payload = json.loads(r.read().decode("utf-8"))
                ids = [m.get("id") or m.get("name") for m in (payload.get("data") or [])]
                hit = model in ids
                msg = "连接成功" + ("，模型可用" if hit else
                                   "，但模型列表里没找到该名字（火山方舟可能不列出，可直接保存后试发样）")
                return self._send(200, {"ok": True, "message": msg, "models": ids[:40]})
            if ptype in ("openai_compat", "gemini", "custom"):
                url = base + "/models" if ptype == "openai_compat" else base + "/models"
                hdrs = {"Authorization": "Bearer " + key} if key else {}
                url, extra = _proxy_target(url, item)
                hdrs.update(extra)
                req = urllib.request.Request(url, headers=hdrs)
                with urllib.request.urlopen(req, timeout=20) as r:
                    payload = json.loads(r.read().decode("utf-8"))
                ids = [m.get("id") or m.get("name") for m in (payload.get("data") or [])]
                return self._send(200, {"ok": True, "message": "连接成功", "models": ids[:40]})
            return self._send(200, {"ok": True, "message": "该类型不支持预检，保存后直接发样即可"})
        except urllib.error.HTTPError as e:
            body = e.read()[:300].decode("utf-8", "ignore")
            if e.code in (401, 403):
                return self._send(200, {"ok": False, "error": "密钥无效或无权限（HTTP %s）" % e.code})
            return self._send(200, {"ok": False, "error": "HTTP %s：%s" % (e.code, body)})
        except Exception as e:
            return self._send(200, {"ok": False, "error": "连不上：%s" % e})

    def _render_one(self, provider, slot, subj, data, category, light, size, force_lock=False):
        """生成一张图位。模式不再由用户手选，按「有没有图」自动判断。

        自动规则：
          - 有商品主体图或用户上传的参考图 → 图生图（i2i），把主体/图位/机位/光位/纹样
            一起送进模型，让它按参考图生成整张场景；
          - 一张图都没有 → 文生图（t2i），纯提示词出图。

        force_lock=True 时走「像素锁定」：只生成背景，再把原商品像素合成回去。
        这不是给用户选的模式，而是重出时的修复手段——图生图把商品画歪了，
        用它可以拿回 100% 保真的版本。mock 后端没有真实生成能力，一律走这条路。
        """
        prompt, scene, motif_warn = build_prompt(data, slot, category, light)
        if motif_warn:
            raise RuntimeError(motif_warn)
        # 用户在「提示词」面板里改过的这一段，以改过的为准。
        draft = (data.get("prompt_draft") or {}).get(slot)
        if draft and str(draft).strip():
            prompt = str(draft)[:4000]
        cfg = pipeline.SCENES[scene]
        camera = data.get("camera") or "front"

        w, h = size
        refs = _ref_set(data, slot)
        is_mock = getattr(provider, "type", "") == "mock"
        has_user_image = _has_ref_image(data, slot)
        mode = decide_mode(provider, has_user_image, force_lock)
        refs_used = [] if mode == "t2i" else refs

        gw, gh = _gen_size((w, h))
        if mode == "lock":
            if not subj:
                raise RuntimeError("像素锁定需要商品主体资产，这次来样单没有主体")
            picked_bg = _bg_bytes(data)
            if picked_bg:
                # 用户已经选了背景空镜：直接拿它当底图，不用再让模型生成。
                res = {"bytes": picked_bg, "format": "png", "note": "preset-bg"}
            else:
                gen_prompt = prompt + "\n只生成背景与光影，画面中不要出现商品本体。"
                # 锁定模式只生成背景，不能把主体/光位图送进编辑接口：
                # 编辑接口会重绘整张图，反而破坏「像素零生成」的承诺。
                res = provider.generate(gen_prompt, "%dx%d" % (gw, gh), scene=scene,
                                        ref_images=[], mode="text2img")
        else:
            gen_prompt = prompt + _ref_guide(refs_used) if mode == "i2i" else prompt
            # 用户改过提示词时不再追加固定收尾，否则他删不掉这句。
            if not (data.get("prompt_draft") or {}).get(slot):
                gen_prompt += "\n画面中不要出现任何文字、水印、箭头、标注或拼图分格。"
            res = provider.generate(gen_prompt, "%dx%d" % (gw, gh), scene=scene,
                                    ref_images=refs_used, mode="img2img" if mode == "i2i" else "text2img")
        bg = res.get("bytes") or _download(res.get("url"))
        bg = _raw_bytes(_fit_canvas(bg, (w, h)))
        ref_meta = [{"role": r["role"], "label": r["label"], "path": r.get("path", "")} for r in refs_used]

        if mode in ("i2i", "t2i"):
            img = Image.open(io.BytesIO(bg)).convert("RGB")
            buf = io.BytesIO()
            img.save(buf, "PNG")
            out_png = buf.getvalue()
            place = {"mode": mode, "x": 0, "y": 0, "w": w, "h": h,
                     "scene": scene, "base_png": None, "refs": ref_meta}
            v = pipeline.verify_generated(out_png, subj) if subj else {
                "max_pixel_diff": None, "exact_match_ratio": None, "subject_core_px": 0,
                "border_mismatch_ratio": None, "iou": None, "iou_reliable": False,
                "color_similarity": None, "verdict": "需复核",
                "note": "文生图结果没有商品原像素可比对，需人工核对。"}
        else:
            # 离线降级：商品不送模型时，纹样只能近似印到商品表面。
            motif_bytes = None
            if data.get("motif_name") or data.get("motif_path"):
                mpath = _resolve(data.get("motif_path")) or _resolve(
                    _preset_rel("motif-" + (data.get("motif_name") or "").replace(" ", "")))
                if mpath:
                    with open(mpath, "rb") as mf:
                        motif_bytes = mf.read()
            scale = data.get("scale")
            if scale is None:
                scale = cfg["scale"] * (0.86 if slot in ("scene_169", "scene_34") else 1.0)
            cam = figures.CAMERAS.get(camera) or figures.CAMERAS["front"]
            scale = scale * cam["scale"]
            base_y = data.get("base_y")
            if base_y is None:
                base_y = cfg["base_y"] + cam["base_y"]
            out_png, place = pipeline.compose(bg, subj, scene=scene, scale=scale,
                                              cx=data.get("cx"), base_y=base_y,
                                              motif_bytes=motif_bytes)
            place["mode"] = "lock"
            place["refs"] = ref_meta
            v = pipeline.verify(out_png, subj, place)
            if is_mock:
                v["note"] = "mock 只做本地背景合成，未调用真实生成模型。"
        v["mode"] = mode
        v["refs"] = ref_meta
        return out_png, place, v, res.get("note", provider.name), scene

    def _run_order(self, data, progress=None):
        """执行一次发样。progress(done, total, label) 用于前端轮询进度。"""
        subjects = _subject_paths(data)
        product = _resolve(subjects[0] if subjects else "") or (
            DEMO_PRODUCT if os.path.exists(DEMO_PRODUCT) else None)
        if (not product or not os.path.exists(product)) and not data.get("allow_no_subject"):
            raise ValueError("主体资产不存在，请先上传商品照或选择主体库素材")
        subj = b""
        if product and os.path.exists(product):
            with open(product, "rb") as f:
                subj = f.read()
        provider = prov_mod.get_provider(data.get("provider"))

        category = data.get("category") or "ceramic"
        light = data.get("light") or "natural"
        narrative = data.get("narrative") or "standard"
        narrative_label = (figures.NARRATIVES.get(narrative) or {}).get("label", narrative)
        camera = data.get("camera") or "front"
        ratio = data.get("ratio")
        slot_ratios = data.get("slot_ratios") or {}
        slots = data.get("slots") or figures.DEFAULT_SLOTS
        bg = data.get("bg") or ""
        allowed = next((c["points"] for c in pipeline.CATEGORIES if c["key"] == category), [])
        audit = trust.audit(category, data.get("selling_points") or [], slots,
                            data.get("motif_name") or "", data.get("user_prompt") or "",
                            allowed_points=allowed)
        if not audit["ok"]:
            err = ValueError("诚信校验未通过，请先处理拦截项再发样。")
            err.audit = audit
            raise err
        order_id = time.strftime("%Y%m%d-%H%M%S-") + uuid.uuid4().hex[:6]
        order_dir = os.path.join(OUT, order_id)
        os.makedirs(order_dir, exist_ok=True)
        # 图集名可留空：空值时用品类的短名做默认前缀（「陶瓷瓷器」这种长标签
        # 直接塞进文件名太啰嗦），导出的文件名仍然可读。
        short = {"ceramic": "陶瓷", "apparel": "服饰", "tea": "茶器",
                 "craft": "文创", "produce": "农产"}.get(category, "")
        sku = figures.safe_name(data.get("sku") or short or "LAIYANG")
        narrative_slug = figures.safe_name(narrative)

        items, errs = [], []
        total = len(slots)
        if progress:
            progress(0, total, "准备生成")
        for idx, slot in enumerate(slots, 1):
            if slot not in figures.SLOTS:
                errs.append({"slot": slot, "error": "未知构图"})
                continue
            if progress:
                progress(idx - 1, total, figures.SLOTS[slot]["label"])
            try:
                # 逐构图取画幅：前端每一行都带自己的选择，没带时才退回全局 ratio。
                picked = slot_ratios.get(slot) or (
                    ratio if slot in ("hero", "selling", "detail", "size", "gift") else None)
                size = figures.size_for(slot, picked)
                out_png, place, v, note, scene = self._render_one(
                    provider, slot, subj, data, category, light, size)
                fn = "%s_%s_%s_%02d.jpg" % (sku, figures.safe_name(figures.SLOTS[slot]["label"]),
                                            narrative_slug, idx)
                fp = os.path.join(order_dir, fn)
                img = Image.open(io.BytesIO(out_png)).convert("RGB")
                if img.size != tuple(size):
                    img = _cover_resize(img, tuple(size))
                img.save(fp, "JPEG", quality=94)
                items.append({
                    "slot": slot, "label": figures.SLOTS[slot]["label"],
                    "ratio": picked or figures.SLOTS[slot]["ratio"], "size": img.size,
                    "file": fp, "name": fn, "url": _url_for(fp),
                    "scene": scene, "provider": note, "verify": v,
                })
            except Exception as e:
                errs.append({"slot": slot, "label": figures.SLOTS[slot]["label"], "error": str(e)})
            if progress:
                progress(idx, total, figures.SLOTS[slot]["label"])

        record = {
            "id": order_id, "time": time.strftime("%Y-%m-%d %H:%M:%S"),
            "sku": sku, "narrative": narrative_slug, "category": category,
            "narrative_label": narrative_label,
            "camera": camera,
            "light": light, "ratio": ratio or "1:1",
            "slot_ratios": {slot: slot_ratios[slot] for slot in slots if slot in slot_ratios},
            "bg": bg,
            "subject_path": _rel_for(product),
            # 多主体一并存档，刷新 / 载入历史单时能还原完整的主体组。
            "subject_paths": [_rel_for(_resolve(p)) or p for p in subjects] if subjects
                             else ([_rel_for(product)] if product else []),
            "motif_name": data.get("motif_name") or "",
            "motif_path": data.get("motif_path") or "",
            "slot_refs": data.get("slot_refs") or {},
            "camera_refs": data.get("camera_refs") or {},
            "light_refs": data.get("light_refs") or {},
            "bg_refs": data.get("bg_refs") or {},
            "motif_refs": data.get("motif_refs") or {},
            "scene_ref": data.get("scene_ref") or "",
            "extra_refs": data.get("extra_refs") or [],
            "selling_points": data.get("selling_points") or [],
            "user_prompt": data.get("user_prompt") or "",
            "slots": slots, "items": items, "errors": errs,
            "audit": audit,
        }
        _save_order(record)
        return {"ok": bool(items), "id": order_id,
                "items": items, "errors": errs, "audit": audit,
                "record": record}

    def _handle_regenerate(self, data):
        order_id = data.get("id")
        slot = data.get("slot")
        if not order_id or not slot:
            return self._send(400, {"error": "缺少 id 或 slot"})
        fp = os.path.join(ORDERS, order_id + ".json")
        if not os.path.exists(fp):
            return self._send(404, {"error": "来样单不存在"})
        with open(fp, encoding="utf-8") as f:
            record = json.load(f)
        product = _resolve(record.get("subject_path"))
        lock = bool(data.get("lock"))
        if not product and not data.get("allow_no_subject"):
            return self._send(400, {"error": "原主体资产已不存在"})
        if lock and not product:
            return self._send(400, {"error": "像素锁定需要原主体资产，该来样单没有保存主体"})
        subj = b""
        if product:
            with open(product, "rb") as f:
                subj = f.read()
        try:
            provider = prov_mod.get_provider(data.get("provider"))
        except Exception as e:
            return self._send(400, {"error": str(e)})
        try:
            picked = (record.get("slot_ratios") or {}).get(slot) or record.get("ratio")
            size = figures.size_for(slot, picked)
            out_png, place, v, note, scene = self._render_one(
                provider, slot, subj, record, record.get("category") or "ceramic",
                record.get("light") or "natural", size, force_lock=lock)
        except Exception as e:
            return self._send(500, {"error": str(e)})
        old = next((it for it in record.get("items", []) if it.get("slot") == slot), None)
        idx = (record.get("slots") or []).index(slot) + 1 if slot in (record.get("slots") or []) else 1
        fn = old["name"] if old else "%s_%s_%s_%02d.jpg" % (
            record.get("sku", "LAIYANG"), figures.safe_name(figures.SLOTS[slot]["label"]),
            record.get("narrative") or "standard", idx)
        out_dir = os.path.join(OUT, order_id)
        os.makedirs(out_dir, exist_ok=True)
        path = os.path.join(out_dir, fn)
        img = Image.open(io.BytesIO(out_png)).convert("RGB")
        if img.size != tuple(size):
            img = _cover_resize(img, tuple(size))
        img.save(path, "JPEG", quality=94)
        item = {"slot": slot, "label": figures.SLOTS[slot]["label"],
                "ratio": picked or figures.SLOTS[slot]["ratio"], "size": img.size,
                "file": path, "name": fn, "url": _url_for(path),
                "scene": scene, "provider": note, "verify": v}
        record["items"] = [item if it.get("slot") == slot else it for it in record.get("items", [])]
        _save_order(record)
        return self._send(200, {"ok": True, "item": item})

    def _handle_export(self, data):
        order_id = data.get("id")
        if not order_id:
            return self._send(400, {"error": "缺少来样单 id"})
        fp = os.path.join(ORDERS, order_id + ".json")
        if not os.path.exists(fp):
            return self._send(404, {"error": "来样单不存在"})
        with open(fp, encoding="utf-8") as f:
            record = json.load(f)
        items = [it for it in record.get("items", []) if os.path.exists(it.get("file", ""))]
        if not items:
            return self._send(400, {"error": "这套来样单没有可导出的图"})
        zip_name = "%s_%s_%s.zip" % (record.get("sku", "LAIYANG"),
                                     record.get("narrative") or "standard", order_id)
        zip_path = os.path.join(EXPORTS, zip_name)
        with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as z:
            for it in items:
                z.write(it["file"], arcname=it["name"])
            z.writestr("manifest.json", json.dumps(
                {"id": order_id, "sku": record.get("sku"), "narrative": record.get("narrative"),
                 "items": [{"name": it["name"], "slot": it["slot"], "ratio": it["ratio"],
                            "size": it["size"], "verify": it["verify"]} for it in items]},
                ensure_ascii=False, indent=2))
        return self._send(200, {"ok": True, "file": zip_path, "name": zip_name,
                                "size": os.path.getsize(zip_path), "url": _url_for(zip_path)})


if __name__ == "__main__":
    port = int(os.environ.get("LAIYANG_PORT", 8899))
    print("来样 LAIYANG 服务已启动： http://127.0.0.1:%d/" % port)
    print("provider:", prov_mod.list_providers())
    ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
