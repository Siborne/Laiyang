# -*- coding: utf-8 -*-
"""来样 LAIYANG · 本机代理（可选，单文件，只用 Python 标准库）

用途：有些中转站 / 服务商不允许浏览器跨域访问。此时在前端设置里勾选
「通过本机代理转发」，由这个脚本替浏览器发请求，再把响应原样回传。

启动：python proxy.py            → http://127.0.0.1:8787
换端口：set LAIYANG_PROXY_PORT=8888 && python proxy.py

边界：
- 只监听 127.0.0.1，默认不对局域网开放。
- 只转发，不落盘、不记录请求体、不记录密钥。
- 只接受来自本机页面的请求（校验 Origin / Referer），防止被别的网站当跳板。
- 只允许 http/https 的公网地址，拒绝内网、本机回环和云元数据地址。
- 允许转发的路径只有图片生成相关接口，不做通用正向代理。
"""

import json
import os
import re
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HOST = "127.0.0.1"
PORT = int(os.environ.get("LAIYANG_PROXY_PORT") or 8787)

# 允许的接口路径：模型列表（连接测试）+ 图片生成 / 编辑。
API_PATH = re.compile(
    r"/(models|images/(generations|edits)|models/[^/]+(:generateContent)?)$"
)
# 结果图可能由服务商 CDN 返回，只允许下载图片，避免被当成通用下载器。
IMAGE_HOSTS = re.compile(
    r"(^|\.)(volces\.com|bytepluses\.com|googleusercontent\.com|"
    r"oaidalleapiprodscus\.blob\.core\.windows\.net|openai\.com)$"
)
FORWARD_HEADERS = ("accept", "content-type", "authorization", "x-goog-api-key")

# 拒绝转发到内网 / 本机 / 云元数据，避免 SSRF。
PRIVATE_HOST = re.compile(
    r"^(localhost|127\.|0\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1\]?$)"
)


def _json(status, payload):
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    return status, {"Content-Type": "application/json; charset=utf-8"}, body


def _same_origin(origin, referer):
    """只放行本机页面，避免任意网站把这里当成开放代理。"""
    value = origin or referer or ""
    if not value:
        return False
    try:
        host = urllib.parse.urlparse(value).hostname or ""
    except ValueError:
        return False
    return host in ("127.0.0.1", "localhost", "::1")


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        # 默认日志会带完整 URL；这里只留方法 + 状态，不写目标地址和请求体。
        pass

    def _cors(self):
        origin = self.headers.get("Origin") or ""
        self.send_header("Access-Control-Allow-Origin", origin or "*")
        self.send_header("Access-Control-Allow-Credentials", "true")
        self.send_header("Access-Control-Allow-Methods", "GET,POST,OPTIONS")
        self.send_header("Access-Control-Allow-Headers",
                         "authorization,content-type,x-goog-api-key,x-target-url,x-proxy-kind")
        self.send_header("Access-Control-Max-Age", "600")
        self.send_header("Vary", "Origin")

    def _send(self, status, headers, body):
        self.send_response(status)
        for k, v in headers.items():
            self.send_header(k, v)
        self._cors()
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def do_OPTIONS(self):
        self._send(204, {}, b"")

    def do_GET(self):
        self._proxy("GET")

    def do_POST(self):
        self._proxy("POST")

    def _proxy(self, method):
        if not _same_origin(self.headers.get("Origin"), self.headers.get("Referer")):
            return self._send(*_json(403, {"error": {"message": "只接受本机页面发起的请求"}}))

        target = self.headers.get("x-target-url") or ""
        try:
            url = urllib.parse.urlsplit(target)
        except ValueError:
            return self._send(*_json(400, {"error": {"message": "缺少或无效的 x-target-url"}}))
        if url.scheme not in ("http", "https") or not url.hostname:
            return self._send(*_json(400, {"error": {"message": "目标地址必须是 http/https"}}))
        if url.username or url.password:
            return self._send(*_json(400, {"error": {"message": "目标地址不能带账号密码"}}))
        if PRIVATE_HOST.match(url.hostname):
            return self._send(*_json(403, {"error": {"message": "不能转发到内网或本机地址"}}))

        path = url.path.rstrip("/")
        image_download = method == "GET" and self.headers.get("x-proxy-kind") == "image"
        if image_download:
            # 结果图可能落在服务商 CDN，只允许白名单域名，且只读不写。
            if not IMAGE_HOSTS.search(url.hostname):
                return self._send(*_json(403, {"error": {"message": "该图片域名不在允许范围内"}}))
            req = urllib.request.Request(target, method="GET")
        else:
            if not API_PATH.search(path):
                return self._send(*_json(403, {"error": {"message": "该路径不允许通过代理转发"}}))
            headers = {k: self.headers[k] for k in FORWARD_HEADERS if self.headers.get(k)}
            if method == "POST":
                length = int(self.headers.get("Content-Length") or 0)
                body = self.rfile.read(length) if length else None
                req = urllib.request.Request(target, data=body, headers=headers, method="POST")
            else:
                req = urllib.request.Request(target, headers=headers, method="GET")

        try:
            with urllib.request.urlopen(req, timeout=300) as resp:
                data = resp.read()
                ctype = resp.headers.get("Content-Type") or "application/octet-stream"
                return self._send(resp.status, {"Content-Type": ctype}, data)
        except urllib.error.HTTPError as e:
            # 错误响应也要原样回传：前端要能显示服务商给的具体原因。
            data = e.read()
            ctype = e.headers.get("Content-Type") if e.headers else None
            return self._send(e.code, {"Content-Type": ctype or "application/json"}, data)
        except Exception as e:
            return self._send(*_json(502, {"error": {"message": "代理无法连接目标服务：%s" % e}}))


if __name__ == "__main__":
    print("来样 LAIYANG 本机代理：http://%s:%d" % (HOST, PORT))
    print("在前端设置里勾选「通过本机代理转发」即可；Ctrl+C 停止。")
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
