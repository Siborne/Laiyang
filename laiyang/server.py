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
OUT = os.path.join(ROOT, "out")
ORDERS = os.path.join(ROOT, "orders")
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
    return p if p.startswith(WORK) else None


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
    return "/api/img?p=" + urllib.parse.quote(os.path.relpath(path, WORK).replace("\\", "/"))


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


def _read_ref(rel, role, label=""):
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
                    "label": label or os.path.basename(fp), "path": rel}
    except Exception:
        return None


def _ref_set(data, slot):
    """组装本次出图的参考图：主体 → 图位模板 → 机位 → 光位 → 纹样 → 场景/用户上传。

    顺序固定，前端和提示词都用同一套编号，避免「传了但没用上」。
    """
    refs = []
    slot_refs = data.get("slot_refs") or {}
    camera_refs = data.get("camera_refs") or {}
    light_refs = data.get("light_refs") or {}
    camera = data.get("camera") or "front"
    light = data.get("light") or "natural"

    def preset(kind, key):
        fp = os.path.join(ROOT, "assets", "presets", "%s-%s.png" % (kind, key))
        return os.path.relpath(fp, WORK).replace("\\", "/") if os.path.exists(fp) else ""

    if data.get("subject_path"):
        r = _read_ref(data["subject_path"], "subject", "商品主体")
        if r:
            refs.append(r)
    r = _read_ref(slot_refs.get(slot) or preset("slot", slot), "slot", "图位模板")
    if r:
        refs.append(r)
    r = _read_ref(camera_refs.get(camera) or preset("camera", camera), "camera", "机位参考")
    if r:
        refs.append(r)
    r = _read_ref(light_refs.get(light) or preset("light", light), "light", "光位参考")
    if r:
        refs.append(r)
    if data.get("motif_path"):
        r = _read_ref(data["motif_path"], "motif", "纹样母题")
        if r:
            refs.append(r)
    r = _read_ref(data.get("scene_ref"), "scene", "场景模板")
    if r:
        refs.append(r)
    for rel in (data.get("extra_refs") or [])[:3]:
        r = _read_ref(rel, "extra", "补充参考")
        if r:
            refs.append(r)
    return refs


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
                                 "note": v["note"],
                                 "preset": payload.get("slot_presets", {}).get(k)}
                                for k, v in figures.SLOTS.items()]
            payload["default_slots"] = figures.DEFAULT_SLOTS
            payload["ratios"] = list(figures.RATIOS.keys())
            return self._send(200, payload)
        if u.path == "/api/orders":
            return self._send(200, {"items": _load_orders()})
        if u.path == "/api/img":
            q = urllib.parse.parse_qs(u.query)
            p = _safe((q.get("p") or [""])[0])
            if not p or not os.path.exists(p):
                return self._send(404, {"error": "not found"})
            ctype = mimetypes.guess_type(p)[0] or "image/png"
            with open(p, "rb") as f:
                return self._send(200, f.read(), ctype)
        if u.path == "/api/config":
            return self._send(200, prov_mod.load_config())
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
            return self._send(200, {"ok": True, "config": cfg})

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
            except Exception:
                return self._send(400, {"error": "纹样不是有效图片"})
            return self._send(200, {"ok": True, "path": fp,
                                    "url": "/api/img?p=" + urllib.parse.quote(os.path.relpath(fp, WORK).replace("\\", "/"))})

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
            return self._send(200, {"ok": True, "method": method,
                                    "path": fp, "url": _url_for(fp)})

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
            return self._send(200, {"ok": True, "path": fp, "rel": os.path.relpath(fp, WORK).replace("\\", "/"),
                                    "url": _url_for(fp)})

        if u.path == "/api/audit":
            category = data.get("category") or "ceramic"
            slots = data.get("slots") or figures.DEFAULT_SLOTS
            allowed = next((c["points"] for c in pipeline.CATEGORIES if c["key"] == category), [])
            return self._send(200, trust.audit(category, data.get("selling_points") or [], slots,
                                               data.get("motif_name") or "",
                                               data.get("user_prompt") or "",
                                               allowed_points=allowed))

        if u.path == "/api/order":
            return self._handle_order(data)

        if u.path == "/api/regenerate":
            return self._handle_regenerate(data)

        if u.path == "/api/export":
            return self._handle_export(data)

        return self._send(404, {"error": "no route"})

    # ---------- 出图 ----------
    def _render_one(self, provider, slot, subj, data, category, light, size):
        """生成一张图位。

        mode=lock  : 生成背景 → 合成原像素 → 校验（保真优先，当前默认）
        mode=t2i   : 纯文生图，不出图位模板/参考图，用于对照
        mode=i2i   : 图生图，把主体/图位/机位/光位/纹样作为参考图送入 provider
        mode=auto  : provider 支持图生图且存在参考图时走 i2i，否则 lock

        无论哪种模式，都记录实际使用的参考图，前端能看到「传了哪几张」。
        """
        scene = figures.slot_scene_key(category, slot) or "%s_daily" % category
        cfg = pipeline.SCENES.get(scene)
        if not cfg:
            raise RuntimeError("未知场景：%s" % scene)
        sp = [s for s in (data.get("selling_points") or []) if s]
        narrative = data.get("narrative") or "standard"
        camera = data.get("camera") or "front"
        prompt = cfg["prompt"] + figures.slot_prompt(slot, light, narrative=narrative, camera=camera)
        if sp:
            prompt += "卖点侧重：%s，画面需呼应这些卖点。" % "、".join(sp)
        motif_name = (data.get("motif_name") or "").strip()
        if motif_name:
            prompt += "背景纹样采用「%s」母题，作为环境纹理出现，不要覆盖商品。" % motif_name
        user_prompt = (data.get("user_prompt") or "").strip()
        if user_prompt:
            prompt += "补充要求：" + user_prompt[:600]

        w, h = size
        refs = _ref_set(data, slot)
        requested = (data.get("mode") or "lock").lower()
        caps = getattr(provider, "capabilities", ("text2img",))
        if requested == "t2i":
            mode, refs_used = "t2i", []
        elif requested == "i2i":
            mode, refs_used = "i2i", refs
        elif requested == "lock":
            mode, refs_used = "lock", refs
        else:
            mode = "i2i" if ("img2img" in caps and refs) else "lock"
            refs_used = refs if mode == "i2i" else refs

        if mode == "lock":
            gen_prompt = prompt + "\n只生成背景与光影，画面中不要出现商品本体。"
            # 锁定模式只生成背景，不能把主体/光位图送进编辑接口：
            # 编辑接口会重绘整张图，反而破坏「像素零生成」的承诺。
            res = provider.generate(gen_prompt, "%dx%d" % (w, h), scene=scene,
                                    ref_images=[], mode="text2img")
        else:
            if mode == "i2i" and "img2img" not in caps:
                raise RuntimeError("当前后端不支持图生图，请换用支持 img2img 的 provider，或切回像素锁定模式")
            gen_prompt = prompt + (
                "\n参考图顺序：1 商品主体（必须保持结构、纹样、颜色、Logo 不变），"
                "2 图位构图，3 机位，4 光位，5 纹样母题。"
                "只重绘背景、光影与道具；商品本体必须与参考图 1 一致。"
                if mode == "i2i" else "")
            res = provider.generate(gen_prompt, "%dx%d" % (w, h), scene=scene,
                                    ref_images=refs_used, mode="img2img" if mode == "i2i" else "text2img")
        bg = res.get("bytes") or _download(res.get("url"))
        bg = _raw_bytes(_fit_canvas(bg, (w, h)))
        ref_meta = [{"role": r["role"], "label": r["label"], "path": r.get("path", "")} for r in refs_used]

        # mock 不能真的图生图：为避免演示出现「空背景」，仍把主体合成回去，
        # 但保留 mode=i2i 并标注 mock，绝不冒充真实模型输出。
        is_mock = getattr(provider, "type", "") == "mock"
        if mode in ("i2i", "t2i") and not is_mock:
            img = Image.open(io.BytesIO(bg)).convert("RGB")
            buf = io.BytesIO()
            img.save(buf, "PNG")
            out_png = buf.getvalue()
            place = {"mode": mode, "x": 0, "y": 0, "w": w, "h": h,
                     "scene": scene, "base_png": None, "refs": ref_meta}
            v = pipeline.verify_generated(out_png, subj)
        else:
            motif_bytes = None
            motif_path = _resolve(data.get("motif_path"))
            if motif_path:
                with open(motif_path, "rb") as mf:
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
            if is_mock and mode in ("i2i", "t2i"):
                v["note"] = "mock 仅模拟图生图构图，未调用真实模型。"
                v["mode"] = mode
        v["mode"] = mode
        v["refs"] = ref_meta
        return out_png, place, v, res.get("note", provider.name), scene

    def _handle_order(self, data):
        product = _resolve(data.get("subject_path") or data.get("product_path")) or (
            DEMO_PRODUCT if os.path.exists(DEMO_PRODUCT) else None)
        if not product or not os.path.exists(product):
            return self._send(400, {"error": "主体资产不存在，请先上传商品照或选择主体库素材"})
        with open(product, "rb") as f:
            subj = f.read()
        try:
            provider = prov_mod.get_provider(data.get("provider"))
        except Exception as e:
            return self._send(400, {"error": str(e)})

        category = data.get("category") or "ceramic"
        light = data.get("light") or "natural"
        narrative = data.get("narrative") or "standard"
        narrative_label = (figures.NARRATIVES.get(narrative) or {}).get("label", narrative)
        camera = data.get("camera") or "front"
        mode = (data.get("mode") or "lock").lower()
        ratio = data.get("ratio")
        slots = data.get("slots") or figures.DEFAULT_SLOTS
        allowed = next((c["points"] for c in pipeline.CATEGORIES if c["key"] == category), [])
        audit = trust.audit(category, data.get("selling_points") or [], slots,
                            data.get("motif_name") or "", data.get("user_prompt") or "",
                            allowed_points=allowed)
        if not audit["ok"]:
            return self._send(422, {
                "error": "诚信校验未通过，请先处理拦截项再发样。",
                "audit": audit,
            })
        order_id = time.strftime("%Y%m%d-%H%M%S-") + uuid.uuid4().hex[:6]
        order_dir = os.path.join(OUT, order_id)
        os.makedirs(order_dir, exist_ok=True)
        sku = figures.safe_name(data.get("sku") or "LAIYANG")
        narrative_slug = figures.safe_name(narrative)

        items, errs = [], []
        for idx, slot in enumerate(slots, 1):
            if slot not in figures.SLOTS:
                errs.append({"slot": slot, "error": "未知图位"})
                continue
            try:
                size = figures.size_for(slot, ratio if slot in ("hero", "selling", "detail", "size", "gift") else None)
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
                    "ratio": figures.SLOTS[slot]["ratio"], "size": img.size,
                    "file": fp, "name": fn, "url": _url_for(fp),
                    "scene": scene, "provider": note, "verify": v,
                })
            except Exception as e:
                errs.append({"slot": slot, "label": figures.SLOTS[slot]["label"], "error": str(e)})

        record = {
            "id": order_id, "time": time.strftime("%Y-%m-%d %H:%M:%S"),
            "sku": sku, "narrative": narrative_slug, "category": category,
            "narrative_label": narrative_label,
            "camera": camera,
            "mode": mode,
            "light": light, "ratio": ratio or "1:1",
            "subject_path": os.path.relpath(product, WORK).replace("\\", "/"),
            "motif_name": data.get("motif_name") or "",
            "motif_path": data.get("motif_path") or "",
            "slot_refs": data.get("slot_refs") or {},
            "camera_refs": data.get("camera_refs") or {},
            "light_refs": data.get("light_refs") or {},
            "scene_ref": data.get("scene_ref") or "",
            "extra_refs": data.get("extra_refs") or [],
            "selling_points": data.get("selling_points") or [],
            "user_prompt": data.get("user_prompt") or "",
            "slots": slots, "items": items, "errors": errs,
            "audit": audit,
        }
        _save_order(record)
        return self._send(200, {"ok": bool(items), "id": order_id,
                                "items": items, "errors": errs, "audit": audit,
                                "mode": mode, "record": record})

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
        if not product:
            return self._send(400, {"error": "原主体资产已不存在"})
        with open(product, "rb") as f:
            subj = f.read()
        try:
            provider = prov_mod.get_provider(data.get("provider"))
        except Exception as e:
            return self._send(400, {"error": str(e)})
        try:
            size = figures.size_for(slot, record.get("ratio"))
            out_png, place, v, note, scene = self._render_one(
                provider, slot, subj, record, record.get("category") or "ceramic",
                record.get("light") or "natural", size)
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
                "ratio": figures.SLOTS[slot]["ratio"], "size": img.size,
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
