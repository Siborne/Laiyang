# -*- coding: utf-8 -*-
"""本机代理的安全边界测试：只转发、只认本机来源、不碰内网。

这些用例不需要任何 API Key，也不需要联网：它们只验证代理在「拒绝」这一侧
的行为。真实转发由 proxy.py 的 GET /models 手动验证过。
"""

import importlib.util
import json
import os
import threading
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
PROXY = os.path.join(ROOT, "proxy.py")


def _load_proxy():
    spec = importlib.util.spec_from_file_location("laiyang_proxy", PROXY)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class ProxyGuardTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.mod = _load_proxy()
        cls.srv = ThreadingHTTPServer(("127.0.0.1", 0), cls.mod.Handler)
        cls.port = cls.srv.server_address[1]
        cls.thread = threading.Thread(target=cls.srv.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()
        cls.srv.server_close()

    def call(self, method, headers, body=None):
        url = "http://127.0.0.1:%d/api/proxy" % self.port
        req = urllib.request.Request(url, data=body, method=method, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=10) as r:
                return r.status, r.read()
        except urllib.error.HTTPError as e:
            return e.code, e.read()

    def test_preflight_allows_local_origin(self):
        status, _ = self.call("OPTIONS", {
            "Origin": "http://127.0.0.1:8899",
            "Access-Control-Request-Method": "POST",
        })
        self.assertEqual(status, 204)

    def test_rejects_foreign_origin(self):
        status, body = self.call("POST", {
            "Origin": "https://evil.example",
            "Content-Type": "application/json",
            "x-target-url": "https://ark.cn-beijing.volces.com/api/v3/images/generations",
        }, b"{}")
        self.assertEqual(status, 403)
        self.assertIn("本机页面", json.loads(body)["error"]["message"])

    def test_rejects_private_target(self):
        status, body = self.call("POST", {
            "Origin": "http://127.0.0.1:8899",
            "Content-Type": "application/json",
            "x-target-url": "http://127.0.0.1:8899/api/state",
        }, b"{}")
        self.assertEqual(status, 403)
        self.assertIn("内网", json.loads(body)["error"]["message"])

    def test_rejects_non_image_path(self):
        status, body = self.call("POST", {
            "Origin": "http://127.0.0.1:8899",
            "Content-Type": "application/json",
            "x-target-url": "https://ark.cn-beijing.volces.com/api/v3/chat/completions",
        }, b"{}")
        self.assertEqual(status, 403)
        self.assertIn("路径", json.loads(body)["error"]["message"])

    def test_image_download_whitelist(self):
        status, body = self.call("GET", {
            "Origin": "http://127.0.0.1:8899",
            "x-proxy-kind": "image",
            "x-target-url": "https://evil.example.com/a.png",
        })
        self.assertEqual(status, 403)
        self.assertIn("域名", json.loads(body)["error"]["message"])


if __name__ == "__main__":
    unittest.main()
