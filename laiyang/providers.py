# -*- coding: utf-8 -*-
"""来样 LAIYANG · 可插拔生图 Provider 层（文生图 / 图生图 / 多参考图编辑）

设计原则（对应 posewear 的「参考槽位 + 多后端调度」）：

1. 每个 provider 都同时声明 `text2img`、`img2img`、`edit` 能力，
   前端据此决定能不能上传参考图，而不是假设所有后端都一样。
2. 只实现公开通用协议，不硬编码任何厂商私有端点：
   - openai_compat : POST {base_url}/images/generations，支持 images/edits 多参考图
   - ark            : 火山方舟 Seedream，POST {base_url}/images/generations，image 支持 data URL 数组
   - gemini         : Gemini generateContent，支持 inlineData 多图
   - comfyui        : ComfyUI /prompt，支持 {{PROMPT}}、{{IMAGE}}、{{REF_1..n}}
   - template       : 自定义 HTTP，支持 {prompt} {size} {ref_images}
   - mock           : 离线演示，读取本地预设背景/模板，保证断网可跑
3. 任何 key / 端点 / 模型名只存在于 config.json 或设置页，代码里没有内置凭证。
4. 参考图可以是商品主体、机位示意、光位示意、纹样母题、场景模板；
   provider 收到的是图片字节，不关心它在产品里叫什么槽位。
"""

import base64
import json
import mimetypes
import os
import time
import urllib.error
import urllib.parse
import urllib.request

ROOT = os.path.dirname(os.path.abspath(__file__))
# 容器 / 托管环境下可用环境变量把 config.json 指到持久卷，这样网页「设置」里填的 Key
# 重启后仍在，同时不会被打进镜像或提交进仓库。本地不设变量时行为与原来一致。
CONFIG_PATH = os.environ.get("LAIYANG_CONFIG") or os.path.join(ROOT, "config.json")
PROXY_URL = os.environ.get("LAIYANG_PROXY_URL") or "http://127.0.0.1:8787/api/proxy"

# Cloudflare / WAF 会把 urllib 默认 UA 识别成脚本请求，部分中转站直接返回
# HTTP 403 + `error code: 1010`。统一带上浏览器请求头，既不影响 Ark / Gemini，
# 也让自定义中转与 posewear 的浏览器直连保持一致。
BROWSER_UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
              "AppleWebKit/537.36 (KHTML, like Gecko) "
              "Chrome/158.0.0.0 Safari/537.36")
JSON_ACCEPT = "application/json, text/plain, */*"
IMAGE_ACCEPT = "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8"


def http_headers(extra=None, accept=JSON_ACCEPT):
    """统一请求头。WAF 先看 UA / Accept，再谈业务参数。"""
    headers = {
        "User-Agent": BROWSER_UA,
        "Accept": accept,
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
        "Cache-Control": "no-cache",
        "Pragma": "no-cache",
    }
    if extra:
        headers.update(extra)
    return headers


DEFAULT_CONFIG = {
    "default": "mock",
    "providers": {
        "mock": {"type": "mock", "label": "离线演示（本地预设）",
                 "bg_dir": "../.image_gen/laiyang-teacup"},
        "ark": {
            "type": "ark",
            "label": "火山方舟 Seedream（文生图 / 图生图）",
            "base_url": "https://ark.cn-beijing.volces.com/api/v3",
            "api_key": "",
            "model": "doubao-seedream-5-0-flash-260915",
            "response_format": "url",
            "watermark": False,
            "timeout": 300,
        },
        "gateway": {
            "type": "openai_compat",
            "label": "OpenAI 兼容网关",
            "base_url": "https://api.openai.com/v1",
            "api_key": "",
            "model": "gpt-image-1",
            "response_format": "b64_json",
            "timeout": 300,
        },
        "gemini": {
            "type": "gemini",
            "label": "Gemini 图像（多参考图）",
            "base_url": "https://generativelanguage.googleapis.com/v1beta",
            "api_key": "",
            "model": "gemini-2.5-flash-image",
            "timeout": 300,
        },
        # 自定义：中转站 / 自建网关 / 本地服务都走这里，由用户选协议。
        "custom": {
            "type": "custom",
            "label": "自定义服务",
            "protocol": "openai",
            "base_url": "",
            "api_key": "",
            "model": "",
            "response_format": "b64_json",
            "timeout": 300,
        },
    },
}


def load_config():
    if not os.path.exists(CONFIG_PATH):
        with open(CONFIG_PATH, "w", encoding="utf-8") as f:
            json.dump(DEFAULT_CONFIG, f, ensure_ascii=False, indent=2)
        return DEFAULT_CONFIG
    with open(CONFIG_PATH, encoding="utf-8") as f:
        return json.load(f)


def save_config(cfg):
    with open(CONFIG_PATH, "w", encoding="utf-8") as f:
        json.dump(cfg, f, ensure_ascii=False, indent=2)


class ProviderError(Exception):
    pass


def _download(url, timeout=180):
    req = urllib.request.Request(url, headers=http_headers(accept=IMAGE_ACCEPT))
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def _as_bytes(item):
    """统一处理 provider 返回：bytes / data URL / base64 / http URL。"""
    if not item:
        raise ProviderError("provider 没有返回图片")
    if isinstance(item, (bytes, bytearray)):
        return bytes(item)
    s = str(item)
    if s.startswith("http"):
        return _download(s)
    if s.startswith("data:"):
        s = s.split(",", 1)[1]
    return base64.b64decode(s)


class Provider(object):
    type = "base"
    capabilities = ("text2img",)

    def __init__(self, name, cfg):
        self.name = name
        self.cfg = cfg or {}

    def generate(self, prompt, size="1024x1024", ref_images=None, scene=None,
                 mode="auto", negative=""):
        """ref_images: [{"bytes": b"...", "role": "subject|pose|light|motif|scene|template"}]"""
        raise NotImplementedError

    def describe(self):
        return {"name": self.name, "type": self.type,
                "label": self.cfg.get("label") or self.name,
                "model": self.cfg.get("model") or "",
                "capabilities": list(self.capabilities),
                "ready": self.ready()}

    def ready(self):
        return True

    def _endpoint(self, url):
        """按设置决定直连还是走本机代理。

        代理只是把同一个 URL 交给 127.0.0.1:8787 转发，请求体和鉴权头不变。
        这样「浏览器能直连」和「必须代理」的服务商可以共用同一套 provider 代码。
        """
        if not self.cfg.get("proxy"):
            return url, {}
        # 代理只接受本机来源；服务端脚本不会自动带 Origin，这里显式声明。
        return PROXY_URL, {"x-target-url": url, "Origin": "http://127.0.0.1:8899"}


class MockProvider(Provider):
    """离线演示：优先用本地「图位预设模板」，没有模板时按场景挑背景。

    它也支持 img2img/edit 的调用签名，但只做「模板 + 参考图调色」的确定性近似，
    返回 note 里明确写 mock，避免把演示说成真实模型生成。
    """

    type = "mock"
    capabilities = ("text2img", "img2img", "edit")

    def generate(self, prompt, size="1024x1024", ref_images=None, scene=None,
                 mode="auto", negative=""):
        from PIL import Image
        import io
        import pipeline

        # 1) 图位预设模板：assets/templates/<slot>.png
        slot = (self.cfg.get("slot") or "")
        if slot:
            tpl = os.path.join(ROOT, "assets", "templates", slot + ".png")
            if os.path.exists(tpl):
                return {"bytes": open(tpl, "rb").read(), "format": "png",
                        "note": "mock:模板/%s" % slot}

        # 2) 场景背景
        bg_dir = os.path.normpath(os.path.join(ROOT, self.cfg.get("bg_dir", "../.image_gen/laiyang-teacup")))
        files = sorted(f for f in os.listdir(bg_dir) if f.lower().endswith(".png")) if os.path.isdir(bg_dir) else []
        if not files:
            raise ProviderError("mock 背景目录不存在：%s" % bg_dir)
        pre = (pipeline.SCENES.get(scene) or {}).get("mock")
        hits = [f for f in files if pre and f.startswith(pre)]
        pick = hits[-1] if hits else files[-1]
        data = open(os.path.join(bg_dir, pick), "rb").read()

        # 3) 有参考图时做轻量色彩/质感迁移，让「参考图确实被用上」可被观察
        refs = [r for r in (ref_images or []) if r.get("bytes")]
        if refs:
            try:
                base = Image.open(io.BytesIO(data)).convert("RGB")
                ref = Image.open(io.BytesIO(refs[0]["bytes"])).convert("RGB").resize((64, 64))
                small = base.resize((64, 64)).convert("RGB")
                tint = Image.blend(small, ref, 0.18).resize(base.size)
                base = Image.blend(base, tint, 0.55)
                buf = io.BytesIO()
                base.save(buf, "PNG")
                data = buf.getvalue()
            except Exception:
                pass
        return {"bytes": data, "format": "png", "note": "mock:%s" % pick}


class OpenAICompatProvider(Provider):
    """OpenAI 兼容图像接口。

    文生图：POST {base_url}/images/generations
    图生图 / 多参考图编辑：POST {base_url}/images/edits（multipart）

    `image_edit_model` 可单独指定编辑模型；未填时沿用 model。
    """

    type = "openai_compat"
    capabilities = ("text2img", "img2img", "edit")

    def ready(self):
        return bool(self.cfg.get("api_key") and self.cfg.get("base_url") and self.cfg.get("model"))

    def _auth(self):
        return {"Authorization": "Bearer " + (self.cfg.get("api_key") or "")}

    def generate(self, prompt, size="1024x1024", ref_images=None, scene=None,
                 mode="auto", negative=""):
        base = (self.cfg.get("base_url") or "").rstrip("/")
        key = self.cfg.get("api_key") or ""
        model = self.cfg.get("model") or ""
        if not base or not key or not model:
            raise ProviderError("openai_compat 需要 base_url / api_key / model")
        refs = [r for r in (ref_images or []) if r.get("bytes")]
        use_edit = mode in ("img2img", "edit") or (mode == "auto" and refs)
        timeout = int(self.cfg.get("timeout", 300))
        if use_edit:
            return self._edit(base, key, prompt, size, refs, timeout)
        body = {"model": model, "prompt": prompt, "n": 1, "size": size}
        if negative:
            body["negative_prompt"] = negative
        if self.cfg.get("quality"):
            body["quality"] = self.cfg["quality"]
        if self.cfg.get("response_format"):
            body["response_format"] = self.cfg["response_format"]
        url, extra = self._endpoint(base + "/images/generations")
        req = urllib.request.Request(url,
                                     data=json.dumps(body).encode("utf-8"),
                                     headers=http_headers({"Content-Type": "application/json",
                                                           **self._auth(), **extra}),
                                     method="POST")
        payload = self._call(req, timeout)
        item = (payload.get("data") or [{}])[0]
        if item.get("b64_json"):
            return {"bytes": base64.b64decode(item["b64_json"]), "format": "png", "note": "openai_compat:t2i"}
        if item.get("url"):
            return {"url": item["url"], "format": "png", "note": "openai_compat:t2i"}
        raise ProviderError("响应里没有 b64_json 也没有 url：%s" % str(payload)[:300])

    def _edit(self, base, key, prompt, size, refs, timeout):
        if not refs:
            raise ProviderError("图生图需要至少一张参考图")
        model = self.cfg.get("image_edit_model") or self.cfg.get("model")
        boundary = "----laiyang" + str(int(time.time() * 1000))
        parts = []

        def field(name, value):
            parts.append(("--%s\r\nContent-Disposition: form-data; name=\"%s\"\r\n\r\n%s\r\n"
                          % (boundary, name, value)).encode("utf-8"))

        field("model", model)
        field("prompt", prompt)
        field("n", "1")
        field("size", size)
        if self.cfg.get("quality"):
            field("quality", self.cfg["quality"])
        if self.cfg.get("response_format"):
            field("response_format", self.cfg["response_format"])
        for i, r in enumerate(refs):
            raw = r["bytes"]
            ext = mimetypes.guess_extension(r.get("mime") or "image/png") or ".png"
            parts.append(("--%s\r\nContent-Disposition: form-data; name=\"image[]\"; filename=\"ref%d%s\"\r\n"
                          "Content-Type: %s\r\n\r\n" % (boundary, i, ext, r.get("mime") or "image/png")).encode("utf-8"))
            parts.append(raw)
            parts.append(b"\r\n")
        parts.append(("--%s--\r\n" % boundary).encode("utf-8"))
        url, extra = self._endpoint(base + "/images/edits")
        req = urllib.request.Request(url, data=b"".join(parts),
                                     headers=http_headers({
                                         "Content-Type": "multipart/form-data; boundary=" + boundary,
                                         **self._auth(), **extra}), method="POST")
        payload = self._call(req, timeout)
        item = (payload.get("data") or [{}])[0]
        if item.get("b64_json"):
            return {"bytes": base64.b64decode(item["b64_json"]), "format": "png", "note": "openai_compat:i2i"}
        if item.get("url"):
            return {"url": item["url"], "format": "png", "note": "openai_compat:i2i"}
        raise ProviderError("图生图响应里没有图片：%s" % str(payload)[:300])

    def _call(self, req, timeout):
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return json.loads(r.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            raise ProviderError("HTTP %s: %s" % (e.code, e.read()[:500].decode("utf-8", "ignore")))
        except Exception as e:
            raise ProviderError("请求失败：%s" % e)


class ArkProvider(Provider):
    """火山方舟 Seedream 图像接口。

    文生图与图生图共用一个端点：带 `image` 字段就是图生图，不带就是文生图。
    `image` 可以是单张 data URL，也可以是 data URL 数组（多参考图）。

    尺寸规则（实测）：必须写成 `WxH`，且总像素 ≥ 921600；`1K`/`2K` 也接受。
    调用方传进来的尺寸由 server 侧先放大到合规面积，再回缩到交付尺寸。
    """

    type = "ark"
    capabilities = ("text2img", "img2img", "edit")
    MIN_AREA = 921600

    def ready(self):
        return bool(self.cfg.get("api_key") and self.cfg.get("model"))

    def generate(self, prompt, size="1024x1024", ref_images=None, scene=None,
                 mode="auto", negative=""):
        base = (self.cfg.get("base_url") or "https://ark.cn-beijing.volces.com/api/v3").rstrip("/")
        key = self.cfg.get("api_key") or ""
        model = self.cfg.get("model") or ""
        if not key or not model:
            raise ProviderError("ark 需要 api_key / model")
        refs = [r for r in (ref_images or []) if r.get("bytes")]
        body = {
            "model": model,
            "prompt": prompt,
            "response_format": self.cfg.get("response_format") or "url",
            "size": self._size(size),
            "watermark": bool(self.cfg.get("watermark", False)),
        }
        if negative:
            body["negative_prompt"] = negative
        if refs:
            body["image"] = ["data:%s;base64,%s" % (
                r.get("mime") or "image/png",
                base64.b64encode(r["bytes"]).decode("ascii")) for r in refs[:10]]
        url, extra = self._endpoint(base + "/images/generations")
        req = urllib.request.Request(url,
                                     data=json.dumps(body).encode("utf-8"),
                                     headers=http_headers({"Content-Type": "application/json",
                                                           "Authorization": "Bearer " + key,
                                                           **extra}),
                                     method="POST")
        payload = self._call(req, int(self.cfg.get("timeout", 300)))
        item = (payload.get("data") or [{}])[0]
        tag = "ark:" + ("i2i" if refs else "t2i")
        if item.get("b64_json"):
            return {"bytes": base64.b64decode(item["b64_json"]), "format": "png", "note": tag}
        if item.get("url"):
            return {"url": item["url"], "format": "jpeg", "note": tag}
        if item.get("error"):
            raise ProviderError("ark 返回错误：%s" % str(item["error"])[:300])
        raise ProviderError("ark 响应里没有图片：%s" % str(payload)[:300])

    def _size(self, size):
        """把 `WxH` 放大到合规面积；`1K`/`2K` 原样透传。"""
        try:
            w, h = [int(x) for x in str(size).lower().split("x")]
        except Exception:
            return size
        if w * h >= self.MIN_AREA:
            return "%dx%d" % (w, h)
        k = (self.MIN_AREA / float(w * h)) ** 0.5
        return "%dx%d" % (int(round(w * k / 8.0)) * 8, int(round(h * k / 8.0)) * 8)

    def _call(self, req, timeout):
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return json.loads(r.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            raise ProviderError("HTTP %s: %s" % (e.code, e.read()[:500].decode("utf-8", "ignore")))
        except Exception as e:
            raise ProviderError("请求失败：%s" % e)


class GeminiProvider(Provider):
    """Gemini 图像生成 / 多参考图编辑：POST {base_url}/models/{model}:generateContent

    参考图以 inlineData 传入，最多取前 6 张，对应「主体 + 机位 + 光位 + 纹样 + 模板」。
    """

    type = "gemini"
    capabilities = ("text2img", "img2img", "edit")

    def ready(self):
        return bool(self.cfg.get("api_key") and self.cfg.get("model"))

    def generate(self, prompt, size="1024x1024", ref_images=None, scene=None,
                 mode="auto", negative=""):
        base = (self.cfg.get("base_url") or "https://generativelanguage.googleapis.com/v1beta").rstrip("/")
        key = self.cfg.get("api_key") or ""
        model = self.cfg.get("model") or ""
        if not key or not model:
            raise ProviderError("gemini 需要 api_key / model")
        parts = [{"text": prompt + ("\n避免：" + negative if negative else "")}]
        for r in (ref_images or [])[:6]:
            if r.get("bytes"):
                parts.append({"inlineData": {
                    "mimeType": r.get("mime") or "image/png",
                    "data": base64.b64encode(r["bytes"]).decode("ascii")}})
        body = {"contents": [{"role": "user", "parts": parts}]}
        target = "%s/models/%s:generateContent?key=%s" % (base, model, urllib.parse.quote(key))
        url, extra = self._endpoint(target)
        req = urllib.request.Request(url, data=json.dumps(body).encode("utf-8"),
                                     headers=http_headers({"Content-Type": "application/json",
                                                           **extra}), method="POST")
        try:
            with urllib.request.urlopen(req, timeout=int(self.cfg.get("timeout", 300))) as r:
                payload = json.loads(r.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            raise ProviderError("HTTP %s: %s" % (e.code, e.read()[:500].decode("utf-8", "ignore")))
        except Exception as e:
            raise ProviderError("请求失败：%s" % e)
        cands = payload.get("candidates") or []
        for c in cands:
            for p in (c.get("content") or {}).get("parts", []):
                inline = p.get("inlineData") or p.get("inline_data")
                if inline and inline.get("data"):
                    return {"bytes": base64.b64decode(inline["data"]), "format": "png",
                            "note": "gemini:" + ("i2i" if ref_images else "t2i")}
        raise ProviderError("Gemini 响应里没有图片：%s" % str(payload)[:300])


class ComfyUIProvider(Provider):
    """ComfyUI：workflow JSON 里用占位符注入 prompt 与参考图。

    支持：
      {{PROMPT}}      → 提示词
      {{NEGATIVE}}    → 负向提示词
      {{IMAGE}}       → 第一张参考图（data URL）
      {{REF_1}}...{{REF_n}} → 第 n 张参考图（data URL）

    占位符放在 LoadImage 的 inputs.image 里即可跑通常见 img2img / ControlNet 工作流。
    """

    type = "comfyui"
    capabilities = ("text2img", "img2img", "edit")

    def ready(self):
        return bool(self.cfg.get("workflow_path") and os.path.exists(self.cfg.get("workflow_path") or ""))

    def generate(self, prompt, size="1024x1024", ref_images=None, scene=None,
                 mode="auto", negative=""):
        base = (self.cfg.get("base_url") or "http://127.0.0.1:8188").rstrip("/")
        wf_path = self.cfg.get("workflow_path") or ""
        if not wf_path or not os.path.exists(wf_path):
            raise ProviderError("comfyui 需要 workflow_path（ComfyUI 导出的 API 格式 JSON）")
        wf = open(wf_path, encoding="utf-8").read()
        refs = [r for r in (ref_images or []) if r.get("bytes")]
        wf = wf.replace("{{PROMPT}}", json.dumps(prompt, ensure_ascii=False)[1:-1])
        wf = wf.replace("{{NEGATIVE}}", json.dumps(negative or "", ensure_ascii=False)[1:-1])
        for i, r in enumerate(refs, 1):
            b64 = base64.b64encode(r["bytes"]).decode("ascii")
            wf = wf.replace("{{REF_%d}}" % i, "data:image/png;base64," + b64)
        if refs:
            b64 = base64.b64encode(refs[0]["bytes"]).decode("ascii")
            wf = wf.replace("{{IMAGE}}", "data:image/png;base64," + b64)
        data = ("{\"prompt\": " + wf + "}").encode("utf-8")
        req = urllib.request.Request(base + "/prompt", data=data,
                                     headers={"Content-Type": "application/json"}, method="POST")
        with urllib.request.urlopen(req, timeout=60) as r:
            pid = json.loads(r.read().decode("utf-8"))["prompt_id"]
        deadline = time.time() + int(self.cfg.get("timeout", 600))
        while time.time() < deadline:
            time.sleep(3)
            with urllib.request.urlopen(base + "/history/" + pid, timeout=30) as r:
                hist = json.loads(r.read().decode("utf-8"))
            for node in (hist.get(pid) or {}).get("outputs", {}).values():
                for img in node.get("images", []):
                    q = urllib.parse.urlencode({"filename": img["filename"],
                                                "subfolder": img.get("subfolder", ""),
                                                "type": img.get("type", "output")})
                    with urllib.request.urlopen(base + "/view?" + q, timeout=60) as r:
                        return {"bytes": r.read(), "format": "png",
                                "note": "comfyui:" + ("i2i" if refs else "t2i")}
        raise ProviderError("ComfyUI 超时未返回图片")


class TemplateProvider(Provider):
    """自定义任意 HTTP 服务。

    body 模板支持：{prompt} {size} {negative} {ref_images}
    {ref_images} 会被替换成 data URL 数组的 JSON。
    """

    type = "template"
    capabilities = ("text2img", "img2img", "edit")

    def ready(self):
        return bool(self.cfg.get("url"))

    def generate(self, prompt, size="1024x1024", ref_images=None, scene=None,
                 mode="auto", negative=""):
        url = self.cfg.get("url") or ""
        if not url:
            raise ProviderError("template 需要 url")
        refs = ["data:%s;base64,%s" % (r.get("mime") or "image/png",
                                       base64.b64encode(r["bytes"]).decode("ascii"))
                for r in (ref_images or []) if r.get("bytes")]
        body = (self.cfg.get("body") or '{"prompt":"{prompt}","size":"{size}"}')
        body = (body.replace("{prompt}", json.dumps(prompt, ensure_ascii=False)[1:-1])
                    .replace("{size}", size)
                    .replace("{negative}", json.dumps(negative or "", ensure_ascii=False)[1:-1])
                    .replace("{ref_images}", json.dumps(refs, ensure_ascii=False)))
        headers = http_headers({"Content-Type": "application/json",
                                **(self.cfg.get("headers") or {})})
        if self.cfg.get("api_key") and "Authorization" not in headers:
            headers["Authorization"] = "Bearer " + self.cfg["api_key"]
        target, extra = self._endpoint(url)
        headers.update(extra)
        req = urllib.request.Request(target, data=body.encode("utf-8"), headers=headers, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=int(self.cfg.get("timeout", 300))) as r:
                payload = json.loads(r.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            raise ProviderError("HTTP %s: %s" % (e.code, e.read()[:500].decode("utf-8", "ignore")))
        val = payload
        for seg in (self.cfg.get("result_path") or "data.0.b64_json").split("."):
            val = val[int(seg)] if isinstance(val, list) else val.get(seg)
            if val is None:
                raise ProviderError("result_path 取不到值")
        return {"bytes": _as_bytes(val), "format": "png",
                "note": "template:" + ("i2i" if refs else "t2i")}


class CustomProvider(Provider):
    """自定义生图服务。

    很多中转站（new-api / one-api / 各类聚合网关）都提供「OpenAI 兼容」的生图接口，
    但地址、路径、字段名各不相同；也有站点用火山方舟协议。所以这里不做硬编码，
    由用户在设置页选协议，再填地址 / 密钥 / 模型名。

    protocol:
      openai  —— POST {base_url}/images/generations，图生图走 /images/edits（multipart）
      ark     —— POST {base_url}/images/generations，image 字段放 data URL 数组
      raw     —— 用户自己给完整 URL + 请求体模板，用 {prompt} {size} {ref_images} 占位
    """

    type = "custom"
    capabilities = ("text2img", "img2img", "edit")

    def _protocol(self):
        return (self.cfg.get("protocol") or "openai").lower()

    def ready(self):
        if self._protocol() == "raw":
            return bool(self.cfg.get("url"))
        return bool(self.cfg.get("base_url") and self.cfg.get("model"))

    def generate(self, prompt, size="1024x1024", ref_images=None, scene=None,
                 mode="auto", negative=""):
        proto = self._protocol()
        refs = [r for r in (ref_images or []) if r.get("bytes")]
        if proto == "raw":
            return self._raw(prompt, size, refs, negative)
        if proto == "ark":
            return self._ark(prompt, size, refs, negative)
        return self._openai(prompt, size, refs, negative, mode)

    # ---------- OpenAI 兼容（含多数中转站） ----------
    def _openai(self, prompt, size, refs, negative, mode):
        base = (self.cfg.get("base_url") or "").rstrip("/")
        key = self.cfg.get("api_key") or ""
        model = self.cfg.get("model") or ""
        if not base or not model:
            raise ProviderError("自定义服务需要 Base URL 与模型名")
        timeout = int(self.cfg.get("timeout", 300))
        use_edit = mode in ("img2img", "edit") or (mode == "auto" and refs)
        if use_edit and refs:
            return self._openai_edit(base, key, prompt, size, refs, timeout)
        body = {"model": model, "prompt": prompt, "n": 1, "size": size}
        if negative:
            body["negative_prompt"] = negative
        if self.cfg.get("response_format"):
            body["response_format"] = self.cfg["response_format"]
        payload = self._post_json(base + "/images/generations", body, key, timeout)
        return self._pick(payload, "custom:openai")

    def _openai_edit(self, base, key, prompt, size, refs, timeout):
        model = self.cfg.get("image_edit_model") or self.cfg.get("model")
        boundary = "----laiyang" + str(int(time.time() * 1000))
        parts = []

        def field(name, value):
            parts.append(("--%s\r\nContent-Disposition: form-data; name=\"%s\"\r\n\r\n%s\r\n"
                          % (boundary, name, value)).encode("utf-8"))

        field("model", model)
        field("prompt", prompt)
        field("n", "1")
        field("size", size)
        if self.cfg.get("response_format"):
            field("response_format", self.cfg["response_format"])
        for i, r in enumerate(refs):
            ext = mimetypes.guess_extension(r.get("mime") or "image/png") or ".png"
            parts.append(("--%s\r\nContent-Disposition: form-data; name=\"image[]\"; "
                          "filename=\"ref%d%s\"\r\nContent-Type: %s\r\n\r\n"
                          % (boundary, i, ext, r.get("mime") or "image/png")).encode("utf-8"))
            parts.append(r["bytes"])
            parts.append(b"\r\n")
        parts.append(("--%s--\r\n" % boundary).encode("utf-8"))
        headers = {"Content-Type": "multipart/form-data; boundary=" + boundary}
        if key:
            headers["Authorization"] = "Bearer " + key
        target, extra = self._endpoint(base + "/images/edits")
        headers.update(extra)
        req = urllib.request.Request(target, data=b"".join(parts),
                                     headers=http_headers(headers), method="POST")
        return self._pick(self._call(req, timeout), "custom:openai-edit")

    # ---------- 火山方舟协议 ----------
    def _ark(self, prompt, size, refs, negative):
        base = (self.cfg.get("base_url") or "https://ark.cn-beijing.volces.com/api/v3").rstrip("/")
        key = self.cfg.get("api_key") or ""
        model = self.cfg.get("model") or ""
        if not model:
            raise ProviderError("自定义（方舟协议）需要模型名")
        body = {"model": model, "prompt": prompt, "size": size,
                "response_format": self.cfg.get("response_format") or "url",
                "watermark": bool(self.cfg.get("watermark"))}
        if refs:
            body["image"] = ["data:%s;base64,%s" % (r.get("mime") or "image/png",
                                                    base64.b64encode(r["bytes"]).decode("ascii"))
                             for r in refs]
        payload = self._post_json(base + "/images/generations", body, key,
                                  int(self.cfg.get("timeout", 300)))
        return self._pick(payload, "custom:ark")

    # ---------- 完全自定义 HTTP ----------
    def _raw(self, prompt, size, refs, negative):
        url = self.cfg.get("url") or ""
        if not url:
            raise ProviderError("自定义协议需要完整请求 URL")
        refs_url = ["data:%s;base64,%s" % (r.get("mime") or "image/png",
                                           base64.b64encode(r["bytes"]).decode("ascii")) for r in refs]
        body = (self.cfg.get("body") or '{"prompt":"{prompt}","size":"{size}"}')
        # 占位符按「JSON 值」替换：模板里通常写成 "prompt":"{prompt}"，
        # 这时需要的是转义后的字符串内容；写成 {ref_images}（不带引号）时
        # 需要的是完整 JSON 数组。两种写法都支持，避免用户为了引号踩坑。
        def esc_str(s):
            return json.dumps(s, ensure_ascii=False)[1:-1]

        body = body.replace("{prompt}", esc_str(prompt))
        body = body.replace("{negative}", esc_str(negative or ""))
        body = body.replace("{size}", size)
        body = body.replace("{ref_images}", json.dumps(refs_url, ensure_ascii=False))
        try:
            json.loads(body)
        except ValueError:
            # 把「模板拼出来不是合法 JSON」提前说清楚，比在上游返回 400 后再猜好。
            raise ProviderError("请求体模板不是合法 JSON，请检查引号与占位符位置")
        headers = {"Content-Type": "application/json"}
        headers.update(self.cfg.get("headers") or {})
        if self.cfg.get("api_key") and "Authorization" not in headers:
            headers["Authorization"] = "Bearer " + self.cfg["api_key"]
        target, extra = self._endpoint(url)
        headers.update(extra)
        req = urllib.request.Request(target, data=body.encode("utf-8"), headers=headers, method="POST")
        payload = self._call(req, int(self.cfg.get("timeout", 300)))
        val = payload
        for seg in (self.cfg.get("result_path") or "data.0.b64_json").split("."):
            val = val[int(seg)] if isinstance(val, list) else val.get(seg)
            if val is None:
                raise ProviderError("result_path 取不到值：" + (self.cfg.get("result_path") or ""))
        return {"bytes": _as_bytes(val), "format": "png",
                "note": "custom:raw" + ("-i2i" if refs else "-t2i")}

    # ---------- 公共 ----------
    def _post_json(self, url, body, key, timeout):
        headers = {"Content-Type": "application/json"}
        if key:
            headers["Authorization"] = "Bearer " + key
        target, extra = self._endpoint(url)
        headers.update(extra)
        req = urllib.request.Request(target, data=json.dumps(body).encode("utf-8"),
                                     headers=http_headers(headers), method="POST")
        return self._call(req, timeout)

    def _call(self, req, timeout):
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return json.loads(r.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            raise ProviderError("HTTP %s: %s" % (e.code, e.read()[:500].decode("utf-8", "ignore")))
        except Exception as e:
            raise ProviderError("请求失败：%s" % e)

    def _pick(self, payload, note):
        item = (payload.get("data") or [{}])[0] if isinstance(payload.get("data"), list) else payload
        if isinstance(item, dict):
            if item.get("b64_json"):
                return {"bytes": base64.b64decode(item["b64_json"]), "format": "png", "note": note}
            if item.get("url"):
                return {"url": item["url"], "format": "png", "note": note}
        raise ProviderError("响应里没有图片：%s" % str(payload)[:300])


REGISTRY = {
    "mock": MockProvider,
    "ark": ArkProvider,
    "openai_compat": OpenAICompatProvider,
    "gemini": GeminiProvider,
    "comfyui": ComfyUIProvider,
    "template": TemplateProvider,
    "custom": CustomProvider,
}


def list_providers():
    cfg = load_config()
    out = []
    for name, item in (cfg.get("providers") or {}).items():
        cls = REGISTRY.get(item.get("type"))
        if not cls:
            continue
        p = cls(name, item)
        d = p.describe()
        out.append(d)
    return {"default": cfg.get("default"), "items": out}


def get_provider(name=None):
    cfg = load_config()
    name = name or cfg.get("default")
    item = (cfg.get("providers") or {}).get(name)
    if not item:
        raise ProviderError("未找到 provider：%s" % name)
    cls = REGISTRY.get(item.get("type"))
    if not cls:
        raise ProviderError("不支持的 provider 类型：%s" % item.get("type"))
    return cls(name, item)
