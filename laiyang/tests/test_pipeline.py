# -*- coding: utf-8 -*-
"""来样 LAIYANG · 管线与接口最小测试（标准库 unittest，无额外依赖）

运行：
    python -m unittest discover -s laiyang/tests -v
"""

import io
import base64
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.error
import urllib.parse
import urllib.request

from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, ROOT)

import figures  # noqa: E402
import pipeline  # noqa: E402
import server  # noqa: E402
import trust  # noqa: E402


def solid_png(size=(200, 200), color=(180, 40, 40), alpha=255):
    """带透明边的实心主体：外圈透明，内部不透明。"""
    im = Image.new("RGBA", size, color + (0,))
    margin = max(1, min(size) // 10)
    inner = Image.new("RGBA", (max(1, size[0] - margin * 2), max(1, size[1] - margin * 2)),
                      color + (alpha,))
    im.paste(inner, (margin, margin))
    buf = io.BytesIO()
    im.save(buf, "PNG")
    return buf.getvalue()


def opaque_png(size=(200, 200), color=(180, 40, 40)):
    im = Image.new("RGB", size, color)
    buf = io.BytesIO()
    im.save(buf, "PNG")
    return buf.getvalue()


def bg_png(size=(1024, 1024), color=(30, 30, 30)):
    im = Image.new("RGB", size, color)
    buf = io.BytesIO()
    im.save(buf, "PNG")
    return buf.getvalue()


class ComposeTests(unittest.TestCase):
    def test_subject_never_exceeds_canvas(self):
        """超高主体必须回缩到画布内，不能出现负坐标。"""
        subj = solid_png((100, 2000))
        out, place = pipeline.compose(bg_png(), subj, scene="ceramic_daily",
                                      scale=2.0, base_y=1024)
        self.assertGreaterEqual(place["x"], 0)
        self.assertGreaterEqual(place["y"], 0)
        self.assertLessEqual(place["x"] + place["w"], 1024)
        self.assertLessEqual(place["y"] + place["h"], 1024)
        self.assertEqual(Image.open(io.BytesIO(out)).size, (1024, 1024))

    def test_opaque_subject_rejected(self):
        """没有透明通道的主体必须拒绝，避免把原图白底贴进场景。"""
        with self.assertRaises(RuntimeError):
            pipeline.compose(bg_png(), opaque_png(), scene="ceramic_daily")

    def test_verify_reports_zero_diff_for_untouched_subject(self):
        subj = solid_png((300, 300), (200, 60, 40))
        out, place = pipeline.compose(bg_png(), subj, scene="ceramic_daily",
                                      scale=0.4, base_y=800)
        v = pipeline.verify(out, subj, place)
        self.assertEqual(v["max_pixel_diff"], 0)
        self.assertEqual(v["exact_match_ratio"], 1.0)
        self.assertEqual(v["verdict"], "可上架")

    def test_all_slots_render_with_each_subject(self):
        """5 个品类主体 × 8 图位全部可合成，且比例正确。"""
        subjects = pipeline.subject_library()
        self.assertGreaterEqual(len(subjects), 5)
        for subj in subjects:
            if not subj["alpha"]:
                continue
            with open(subj["path"], "rb") as f:
                data = f.read()
            for slot in figures.SLOTS:
                size = figures.size_for(slot)
                out, place = pipeline.compose(bg_png(size), data,
                                              scene=figures.slot_scene_key(subj["cat"], slot))
                v = pipeline.verify(out, data, place)
                self.assertEqual(v["max_pixel_diff"], 0, "%s/%s" % (subj["key"], slot))
                self.assertEqual(Image.open(io.BytesIO(out)).size, size)


class TrustTests(unittest.TestCase):
    def test_material_overclaim_blocked(self):
        r = trust.audit("ceramic", ["骨瓷"], ["hero"])
        self.assertFalse(r["ok"])
        self.assertIn("material", [i["type"] for i in r["issues"]])

    def test_size_claim_without_size_slot_warns(self):
        r = trust.audit("ceramic", ["口径 9.5cm"], ["hero"])
        self.assertTrue(r["ok"])
        self.assertIn("size", [i["type"] for i in r["issues"]])

    def test_absolute_claim_blocked(self):
        r = trust.audit("apparel", ["全网最低价"], ["hero"])
        self.assertFalse(r["ok"])
        self.assertIn("absolute", [i["type"] for i in r["issues"]])

    def test_unknown_selling_point_blocked(self):
        r = trust.audit("tea", ["包治百病"], ["hero"],
                        allowed_points=["高山原料", "汤色明亮"])
        self.assertFalse(r["ok"])
        self.assertIn("added", [i["type"] for i in r["issues"]])

    def test_normal_points_pass(self):
        r = trust.audit("ceramic", ["手工描金", "釉面通透"], ["hero", "detail"],
                        allowed_points=["手工描金", "釉面通透"])
        self.assertTrue(r["ok"])
        self.assertEqual(r["issues"], [])

    def test_conflict_detected(self):
        r = trust.audit("ceramic", ["手工描金", "9.9"], ["hero"])
        self.assertTrue(r["conflicts"])

    def test_motif_replica_claim_blocked(self):
        r = trust.audit("craft", ["礼盒装"], ["gift"], motif_name="荔枝",
                        user_prompt="要文物同款")
        self.assertFalse(r["ok"])
        self.assertIn("motif", [i["type"] for i in r["issues"]])


class ApiTests(unittest.TestCase):
    PORT = "8931"

    @classmethod
    def setUpClass(cls):
        # 测试产物写临时目录，不污染用户的 out/ 与 orders/（图集会读 orders/）。
        # 目录放在工程同盘的上级：Windows 下跨盘 relpath 会失败，换盘就测不到真实路径逻辑。
        cls.data_dir = tempfile.mkdtemp(prefix="laiyang-test-", dir=os.path.dirname(ROOT))
        env = dict(os.environ, LAIYANG_PORT=cls.PORT, PYTHONIOENCODING="utf-8",
                   LAIYANG_DATA_DIR=cls.data_dir)
        cls.proc = subprocess.Popen([sys.executable, "server.py"], cwd=ROOT, env=env,
                                    stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        for _ in range(60):
            try:
                cls.get("/api/state")
                return
            except Exception:
                time.sleep(0.25)
        raise RuntimeError("服务未启动")

    @classmethod
    def tearDownClass(cls):
        cls.proc.terminate()
        try:
            cls.proc.wait(5)
        except Exception:
            cls.proc.kill()
        shutil.rmtree(cls.data_dir, ignore_errors=True)

    @classmethod
    def get(cls, path):
        with urllib.request.urlopen("http://127.0.0.1:%s%s" % (cls.PORT, path), timeout=30) as r:
            return json.loads(r.read().decode("utf-8"))

    @classmethod
    def post(cls, path, body):
        req = urllib.request.Request(
            "http://127.0.0.1:%s%s" % (cls.PORT, path),
            data=json.dumps(body).encode("utf-8"),
            headers={"Content-Type": "application/json"}, method="POST")
        with urllib.request.urlopen(req, timeout=300) as r:
            return json.loads(r.read().decode("utf-8"))

    def test_state_has_slots_and_libraries(self):
        st = self.get("/api/state")
        self.assertEqual(len(st["categories"]), 5)
        self.assertEqual(len(st["slots"]), 8)
        self.assertTrue(all(c["subjects"] for c in st["categories"]))
        self.assertTrue(any(s["alpha"] for c in st["categories"] for s in c["subjects"]))

    def test_order_blocks_unverified_claim(self):
        with self.assertRaises(urllib.error.HTTPError) as cm:
            self.post("/api/order", {
                "category": "ceramic", "slots": ["hero"], "selling_points": ["骨瓷"],
                "subject_path": "laiyang/assets/subjects/subj-ceramic.png", "provider": "mock"})
        self.assertEqual(cm.exception.code, 422)
        body = json.loads(cm.exception.read().decode("utf-8"))
        self.assertIn("material", [i["type"] for i in body["audit"]["issues"]])

    def test_order_regenerate_export(self):
        st = self.get("/api/state")
        cat = st["categories"][0]
        subj = next(s for s in cat["subjects"] if s["alpha"])
        r = self.post("/api/order", {
            "category": cat["key"], "subject_path": subj["rel"],
            "slots": ["hero", "detail"], "selling_points": cat["points"][:2],
            "provider": "mock", "sku": "TEST-API", "narrative": "standard"})
        self.assertTrue(r["ok"])
        self.assertEqual(len(r["items"]), 2)
        for it in r["items"]:
            self.assertEqual(it["verify"]["max_pixel_diff"], 0)
            self.assertEqual(it["verify"]["verdict"], "可上架")
            self.assertTrue(it["name"].startswith("TEST-API_"))
        regen = self.post("/api/regenerate", {"id": r["id"], "slot": "hero", "provider": "mock"})
        self.assertTrue(regen["ok"])
        exp = self.post("/api/export", {"id": r["id"]})
        self.assertTrue(exp["ok"])
        self.assertTrue(exp["name"].endswith(".zip"))
        orders = self.get("/api/orders")
        self.assertTrue(any(o["id"] == r["id"] for o in orders["items"]))

    def test_auto_route_and_reference_images(self):
        """模式不再手选：有主体图走图生图，没有图走文生图。"""
        st = self.get("/api/state")
        self.assertNotIn("modes", st)
        self.assertIn("render_policy", st)
        self.assertTrue(st["slots"][0]["preset"])
        self.assertTrue(st["cameras"][0]["preset"])
        self.assertTrue(st["lights"][0]["preset"])
        self.assertTrue(st["motif_presets"][0]["rel"])

        cat = st["categories"][0]
        subj = next(s for s in cat["subjects"] if s["alpha"])
        base = {
            "category": cat["key"], "subject_path": subj["rel"],
            "slots": ["hero"], "selling_points": cat["points"][:1],
            "provider": "mock", "camera": "front", "light": "natural",
            "narrative": "standard", "bg": "studio-white",
        }
        # 有主体：自动走图生图语义（mock 后端仍合成，但参考图必须齐全）
        r = self.post("/api/order", base)
        self.assertTrue(r["ok"])
        item = r["items"][0]
        self.assertGreaterEqual(len(item["verify"]["refs"]), 5)
        roles = {x["role"] for x in item["verify"]["refs"]}
        self.assertTrue({"subject", "slot", "camera", "light", "background"} <= roles)

    def test_no_silent_layer_fallback_on_real_backend(self):
        """真实后端不支持图生图时必须报错，不能偷偷退回图层合成。"""
        class TextOnly(object):
            type = "text_only"
            capabilities = ("text2img",)

        class WithRefs(object):
            type = "with_refs"
            capabilities = ("text2img", "img2img")

        self.assertEqual(server.decide_mode(TextOnly(), False), "t2i")
        self.assertEqual(server.decide_mode(WithRefs(), False), "t2i")
        self.assertEqual(server.decide_mode(WithRefs(), True), "i2i")
        with self.assertRaises(RuntimeError) as cm:
            server.decide_mode(TextOnly(), True)
        self.assertIn("图生图", str(cm.exception))

    def test_refs_follow_fixed_role_order(self):
        """参考图顺序由后端固定，画布不参与排序。

        旧版靠用户手动连线决定顺序，现改为「选中什么就送什么」；
        这里锁定顺序契约：主体在最前，构图先于机位 / 光位，背景最后。
        """
        st = self.get("/api/state")
        cat = st["categories"][0]
        subj = next(s for s in cat["subjects"] if s["alpha"])
        base = {
            "category": cat["key"], "subject_path": subj["rel"],
            "slots": ["hero"], "selling_points": cat["points"][:1],
            "provider": "mock", "camera": "front", "light": "natural",
            "narrative": "standard", "bg": "studio-white",
        }
        r = self.post("/api/order", base)
        self.assertTrue(r["ok"])
        refs = r["items"][0]["verify"]["refs"]
        roles = [x["role"] for x in refs]
        self.assertEqual(roles[0], "subject")
        # 选了机位 / 光位 / 背景，就都应该进参考图，不需要额外接线。
        self.assertIn("slot", roles)
        self.assertIn("camera", roles)
        self.assertIn("light", roles)
        self.assertIn("background", roles)
        # 顺序：主体 → 构图 → 机位 → 光位 → 背景。
        self.assertLess(roles.index("slot"), roles.index("light"))
        self.assertLess(roles.index("slot"), roles.index("camera"))
        self.assertLess(roles.index("camera"), roles.index("light"))
        self.assertLess(roles.index("light"), roles.index("background"))

    def test_multiple_subjects_all_sent_to_model(self):
        """主体可以有多张：全部按 subject 角色送进模型，并一起写入存档。"""
        st = self.get("/api/state")
        cat = st["categories"][0]
        subs = [s["rel"] for s in cat["subjects"] if s["alpha"]][:2]
        self.assertGreaterEqual(len(subs), 2, "该品类至少要有两个透明主体才能测多主体")
        body = {"category": cat["key"], "slots": ["hero"], "provider": "mock",
                "camera": "front", "light": "natural", "narrative": "standard",
                "bg": "studio-white", "subject_paths": subs}
        r = self.post("/api/order", body)
        self.assertTrue(r["ok"])
        roles = [x["role"] for x in r["items"][0]["verify"]["refs"]]
        self.assertEqual(roles.count("subject"), 2, "两张主体都应送进模型")
        self.assertEqual(r["record"]["subject_paths"], subs)

    def test_empty_collection_name_falls_back(self):
        """图集名可留空：空值时用品类短名做文件前缀，不能变成空文件名。"""
        st = self.get("/api/state")
        cat = st["categories"][0]
        subj = next(s for s in cat["subjects"] if s["alpha"])
        r = self.post("/api/order", {"category": cat["key"], "slots": ["hero"],
                                     "provider": "mock", "camera": "front",
                                     "light": "natural", "narrative": "standard",
                                     "bg": "studio-white", "subject_path": subj["rel"],
                                     "sku": ""})
        self.assertTrue(r["ok"])
        self.assertTrue(r["record"]["sku"], "留空时必须有默认前缀")
        self.assertTrue(r["items"][0]["name"].startswith(r["record"]["sku"]))

    def test_per_slot_ratio_overrides_global(self):
        """构图区每行都能单独选画幅：同一批里主图 16:9、细节图 3:4 要各出各的尺寸。

        以前只有一个全局 ratio，用户改一行会把整批都改掉；这条保护逐构图画幅
        真的进到出图尺寸和存档记录里。
        """
        st = self.get("/api/state")
        cat = st["categories"][0]
        subj = next(s for s in cat["subjects"] if s["alpha"])
        r = self.post("/api/order", {
            "category": cat["key"], "slots": ["hero", "detail"], "provider": "mock",
            "camera": "front", "light": "natural", "narrative": "standard",
            "bg": "studio-white", "subject_path": subj["rel"],
            "selling_points": cat["points"][:1],
            "slot_ratios": {"hero": "16:9", "detail": "3:4"},
        })
        self.assertTrue(r["ok"])
        by_slot = {it["slot"]: it for it in r["items"]}
        self.assertEqual(by_slot["hero"]["size"], [1280, 720])
        self.assertEqual(by_slot["detail"]["size"], [960, 1280])
        self.assertEqual(r["record"]["slot_ratios"], {"hero": "16:9", "detail": "3:4"})

    def test_library_has_ai_presets(self):
        """机位/光位/背景/纹样都应有成组预设图，而不是只有文字。"""
        lib = self.get("/api/state")["library"]
        self.assertGreaterEqual(len(lib["cameras"]), 15)
        self.assertGreaterEqual(len(lib["lights"]), 16)
        self.assertGreaterEqual(len(lib["backgrounds"]), 12)
        self.assertGreaterEqual(len(lib["motifs"]), 8)
        self.assertGreaterEqual(len(lib["slots"]), 8)
        # 机位 / 光位 / 构图必须按品类各有一套图，不能五个品类共用杯子图。
        cats = [c["key"] for c in self.get("/api/state")["categories"]]
        for kind in ("cameras", "lights", "slots"):
            for it in lib[kind]:
                for cat in cats:
                    self.assertTrue((it.get("presets") or {}).get(cat),
                                    "%s/%s 缺品类图 %s" % (kind, it["key"], cat))
        for group in ("cameras", "lights", "backgrounds", "motifs", "slots"):
            self.assertTrue(all(x["rel"] for x in lib[group]), group)
        self.assertTrue(lib["background_groups"])

    def test_presets_expose_pixel_size(self):
        """每个预设都要带原始宽高，画布才能按素材比例生成卡片。

        构图 3:4 / 16:9 的图确实是 960×1280 / 1280×720；如果这里退回 null，
        前端会把它们都当 1:1，横图被裁成方图。
        """
        st = self.get("/api/state")
        lib = st["library"]
        for group in ("cameras", "lights", "backgrounds", "motifs", "slots"):
            for it in lib[group]:
                self.assertIsInstance(it.get("size"), list, "%s/%s 缺 size" % (group, it["key"]))
                self.assertGreater(it["size"][0], 0)
                self.assertGreater(it["size"][1], 0)
        slots = {s["key"]: s for s in st["slots"]}
        self.assertEqual(slots["scene_34"]["size"], [960, 1280])
        self.assertEqual(slots["scene_169"]["size"], [1280, 720])
        self.assertEqual(slots["hero"]["size"], [1024, 1024])

    def test_job_returns_progress_and_fails_loudly(self):
        """后台任务要能轮询；一张图都没出时必须报 error，不能报「完成 0 张」。"""
        cat = self.get("/api/state")["categories"][0]
        subj = next(s for s in cat["subjects"] if s["alpha"])
        job = self.post("/api/jobs", {
            "category": cat["key"], "subject_path": subj["rel"],
            "slots": ["hero", "detail"], "selling_points": cat["points"][:2],
            "provider": "mock", "sku": "TEST-JOB"})
        self.assertEqual(job["state"], "running")
        seen = set()
        for _ in range(120):
            st = self.get("/api/jobs/" + job["id"])
            seen.add((st["state"], st["done"]))
            if st["state"] in ("done", "error"):
                break
            time.sleep(0.5)
        self.assertEqual(st["state"], "done")
        self.assertEqual(st["done"], st["total"])
        self.assertEqual(len(st["result"]["items"]), 2)
        self.assertTrue(any(d > 0 for _, d in seen))

        bad = self.post("/api/jobs", {
            "category": cat["key"], "subject_path": subj["rel"],
            "slots": ["hero"], "selling_points": cat["points"][:1],
            "provider": "no-such-provider"})
        for _ in range(60):
            st = self.get("/api/jobs/" + bad["id"])
            if st["state"] in ("done", "error"):
                break
            time.sleep(0.5)
        self.assertEqual(st["state"], "error")
        self.assertTrue(st["error"])

    def test_each_category_has_six_subjects(self):
        """每个品类至少 6 个可选预设商品，不能只有一张演示图。"""
        st = self.get("/api/state")
        for cat in st["categories"]:
            self.assertGreaterEqual(len(cat["subjects"]), 6, cat["key"])
            self.assertTrue(all(s["alpha"] for s in cat["subjects"]), cat["key"])

    def test_batch_runs_multiple_skus(self):
        """批量模式：一套模板跑多个 SKU，每个 SKU 独立成一单。"""
        cat = self.get("/api/state")["categories"][0]
        subj = next(s for s in cat["subjects"] if s["alpha"])
        job = self.post("/api/batch", {
            "skus": ["BATCH-A", "BATCH-B", "BATCH-C"],
            "category": cat["key"], "subject_path": subj["rel"],
            "slots": ["hero", "detail"], "selling_points": cat["points"][:2],
            "provider": "mock", "bg": "studio-white"})
        self.assertEqual(job["state"], "running")
        self.assertEqual(job["total"], 6)
        for _ in range(180):
            st = self.get("/api/jobs/" + job["id"])
            if st["state"] in ("done", "error"):
                break
            time.sleep(0.5)
        self.assertEqual(st["state"], "done")
        self.assertEqual(st["done"], 6)
        orders = st["result"]["orders"]
        self.assertEqual([o["sku"] for o in orders], ["BATCH-A", "BATCH-B", "BATCH-C"])
        for o in orders:
            self.assertEqual(len(o["items"]), 2)
            self.assertTrue(o["id"])
            self.assertEqual(len({it["name"] for it in o["items"]}), 2)
        self.assertFalse(st["result"]["failed"])

    def test_batch_rejects_empty_skus(self):
        with self.assertRaises(urllib.error.HTTPError) as cm:
            self.post("/api/batch", {"skus": [], "slots": ["hero"]})
        self.assertEqual(cm.exception.code, 400)
        body = json.loads(cm.exception.read().decode("utf-8"))
        self.assertIn("SKU", body["error"])

    def test_batch_per_sku_overrides(self):
        """逐 SKU 覆盖品类 / 主体；换品类时卖点自动换成新品类自己的。"""
        st = self.get("/api/state")
        cats = {c["key"]: c for c in st["categories"]}
        cer, app = cats["ceramic"], cats["apparel"]
        job = self.post("/api/batch", {
            "items": [
                {"sku": "MIX-CER", "overrides": {
                    "category": "ceramic", "subject_path": cer["subjects"][0]["rel"]}},
                {"sku": "MIX-APP", "overrides": {
                    "category": "apparel", "subject_path": app["subjects"][0]["rel"]}},
            ],
            # 基础模板是陶瓷的卖点；服饰那一单不能因此被诚信校验拦掉。
            "category": "ceramic", "subject_path": cer["subjects"][0]["rel"],
            "slots": ["hero"], "selling_points": cer["points"][:1],
            "provider": "mock", "bg": "studio-white"})
        self.assertEqual(job["total"], 2)
        for _ in range(120):
            st2 = self.get("/api/jobs/" + job["id"])
            if st2["state"] in ("done", "error"):
                break
            time.sleep(0.5)
        self.assertEqual(st2["state"], "done")
        orders = {o["sku"]: o for o in st2["result"]["orders"]}
        self.assertEqual(set(orders), {"MIX-CER", "MIX-APP"})
        self.assertEqual(orders["MIX-CER"]["category"], "ceramic")
        self.assertEqual(orders["MIX-APP"]["category"], "apparel")
        self.assertEqual(orders["MIX-APP"]["subject_path"], app["subjects"][0]["rel"])
        self.assertFalse(st2["result"]["failed"])

    def test_config_hides_api_key(self):
        """配置接口不能回传密钥明文，只能告诉前端「填没填」。"""
        cfg = self.get("/api/config")
        for name, item in cfg["providers"].items():
            self.assertNotIn("api_key", item, name)
            self.assertIn("has_key", item, name)

    def test_img_endpoint_does_not_expose_private_files(self):
        """静态图片接口只能取素材 / 产物，不能把聊天记录和本机密钥读出去。"""
        for p in ("reference/opencode.db", ".dumate/x", "laiyang/config.json"):
            with self.assertRaises(urllib.error.HTTPError) as cm:
                self.get("/api/img?p=" + urllib.parse.quote(p))
            self.assertEqual(cm.exception.code, 404, p)

    def test_motif_goes_onto_the_product_not_the_background(self):
        """纹样是商品表面的花纹。提示词必须写「商品表面 / 器物外壁」，不能是背景贴图。"""
        r = self.post("/api/prompt", {
            "category": "ceramic", "slots": ["hero"], "motif_name": "荔枝",
            "selling_points": [], "light": "natural", "camera": "front"})
        item = r["items"][0]
        self.assertIn("荔枝", item["prompt"])
        self.assertIn("商品表面", item["prompt"])
        self.assertIn("器物外壁", item["prompt"])
        self.assertNotIn("背景纹样", item["prompt"])
        self.assertNotIn("不要覆盖商品", item["prompt"])
        # 商品自带花纹时，用新纹样替换装饰，但器型与底色不能变。
        self.assertIn("器型、底色与材质不变", item["prompt"])
        self.assertIn("替换原有装饰", item["prompt"])
        self.assertEqual(item["warning"], "")
        self.assertTrue(r["motif_surface"]["default"])

    def test_produce_motif_requires_confirmation(self):
        """农产品没有可承印的器表：不确认要给出警告，确认后才落到包装上。"""
        base = {"category": "produce", "slots": ["hero"], "motif_name": "荔枝"}
        r = self.post("/api/prompt", base)
        self.assertTrue(r["items"][0]["warning"])
        self.assertIn("包装", r["motif_surface"]["surface"])
        r2 = self.post("/api/prompt", dict(base, motif_confirmed=True))
        self.assertFalse(r2["items"][0]["warning"])
        self.assertIn("礼盒", r2["items"][0]["prompt"])

    def test_prompt_preview_matches_what_is_sent(self):
        """预览接口和真实发样必须拼出同一份提示词，不能各写一套。"""
        import server
        data = {"category": "apparel", "selling_points": ["面料垂坠"],
                "light": "warm", "camera": "front", "narrative": "standard",
                "motif_name": "荷莲", "user_prompt": "加一点晨雾"}
        preview, _, warn = server.build_prompt(data, "hero", "apparel", "warm")
        self.assertFalse(warn)
        self.assertIn("荷莲", preview)
        self.assertIn("面料表面", preview)
        self.assertIn("加一点晨雾", preview)

    def test_empty_background_wording_stripped_for_img2img(self):
        """图生图提示词里不能出现「空镜专用」的措辞，否则和画商品打架。

        场景表同时给像素锁定（要空背景）和图生图（要商品）用，
        「画面中没有任何物体 / 没有衣物 / 中央空置」只对前者成立。
        """
        import server
        bad = ("没有任何", "没有衣物", "没有文字水印", "空置区域",
               "干净空位", "用于放置", "台面商品")
        for cat in ("ceramic", "apparel", "tea", "craft", "produce"):
            for slot in figures.SLOTS:
                data = {"category": cat, "selling_points": [], "light": "natural",
                        "camera": "front", "narrative": "standard"}
                prompt, _, _ = server.build_prompt(data, slot, cat, "natural")
                for word in bad:
                    self.assertNotIn(word, prompt, "%s/%s 残留空镜措辞「%s」" % (cat, slot, word))

    def test_user_reference_images_go_into_the_model(self):
        """用户自己上传的参考图必须真的进入参考图列表，并写进来样单存档。

        这条是「商品主体进模型」这一业务事实的回归保护：
        早期文案写成「主体像素不进入生成模型」，那是错的，别让它再回来。
        """
        st = self.get("/api/state")
        cat = st["categories"][0]
        subj = next(s for s in cat["subjects"] if s["alpha"])
        extra = "laiyang/assets/presets/bg-tea-room.png"
        r = self.post("/api/order", {
            "provider": "mock", "category": cat["key"], "subject_path": subj["rel"],
            "slots": ["hero"], "selling_points": cat["points"][:1],
            "extra_refs": [extra], "sku": "REF-TEST"})
        self.assertTrue(r["ok"])
        item = r["items"][0]
        roles = [x["role"] for x in item["verify"]["refs"]]
        self.assertIn("subject", roles)
        self.assertIn("extra", roles)
        self.assertEqual(r["record"]["extra_refs"], [extra])


class CustomProviderTests(unittest.TestCase):
    """自定义生图服务：三种协议都要能正确发请求、取回图片。

    用本地假服务器模拟中转站，不依赖任何真实 API 或密钥。
    """

    PORT = 8977
    PNG_B64 = base64.b64encode(solid_png((8, 8))).decode()

    @classmethod
    def setUpClass(cls):
        import threading
        from http.server import BaseHTTPRequestHandler, HTTPServer

        cls.seen = {}

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_POST(self):
                n = int(self.headers.get("Content-Length") or 0)
                raw = self.rfile.read(n)
                cls.seen["path"] = self.path
                cls.seen["ctype"] = self.headers.get("Content-Type") or ""
                cls.seen["auth"] = self.headers.get("Authorization") or ""
                if "json" in cls.seen["ctype"]:
                    cls.seen["body"] = json.loads(raw.decode("utf-8"))
                out = json.dumps({"data": [{"b64_json": cls.PNG_B64}]}).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(out)))
                self.end_headers()
                self.wfile.write(out)

        cls.srv = HTTPServer(("127.0.0.1", cls.PORT), H)
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()

    def provider(self, **cfg):
        import providers
        base = {"type": "custom", "api_key": "test-key"}
        base.update(cfg)
        return providers.CustomProvider("t", base)

    def test_openai_text2img(self):
        p = self.provider(protocol="openai", model="m1",
                          base_url="http://127.0.0.1:%d/v1" % self.PORT)
        r = p.generate("hello", "1024x1024", mode="text2img")
        self.assertTrue(r.get("bytes"))
        self.assertEqual(self.seen["path"], "/v1/images/generations")
        self.assertEqual(self.seen["auth"], "Bearer test-key")
        self.assertEqual(self.seen["body"]["prompt"], "hello")
        self.assertEqual(self.seen["body"]["model"], "m1")

    def test_openai_img2img_uses_multipart_edits(self):
        p = self.provider(protocol="openai", model="m1",
                          base_url="http://127.0.0.1:%d/v1" % self.PORT)
        refs = [{"bytes": b"xx", "mime": "image/png"}]
        r = p.generate("edit", "1024x1024", ref_images=refs, mode="img2img")
        self.assertTrue(r.get("bytes"))
        self.assertEqual(self.seen["path"], "/v1/images/edits")
        self.assertIn("multipart/form-data", self.seen["ctype"])

    def test_ark_protocol_puts_images_in_array(self):
        p = self.provider(protocol="ark", model="m2",
                          base_url="http://127.0.0.1:%d/v3" % self.PORT)
        refs = [{"bytes": b"xx", "mime": "image/png"}]
        p.generate("hi", "1024x1024", ref_images=refs)
        self.assertEqual(self.seen["path"], "/v3/images/generations")
        self.assertIn("image", self.seen["body"])
        self.assertTrue(self.seen["body"]["image"][0].startswith("data:image/png;base64,"))

    def test_raw_protocol_uses_own_url_and_body(self):
        p = self.provider(protocol="raw",
                          url="http://127.0.0.1:%d/any" % self.PORT,
                          body='{"p":"{prompt}","s":"{size}"}')
        p.generate("raw!", "768x768")
        self.assertEqual(self.seen["path"], "/any")
        self.assertEqual(self.seen["body"], {"p": "raw!", "s": "768x768"})

    def test_ready_rules(self):
        self.assertFalse(self.provider(protocol="raw", url="").ready())
        self.assertTrue(self.provider(protocol="raw", url="http://x").ready())
        self.assertFalse(self.provider(protocol="openai", base_url="", model="").ready())
        self.assertTrue(self.provider(protocol="openai", base_url="http://x", model="m").ready())
        # 本机 / 内网网关常常不校验密钥：custom 的 openai 协议允许空 key。
        self.assertTrue(self.provider(protocol="openai", base_url="http://x", model="m",
                                      api_key="").ready())

    def test_raw_escapes_prompt_quotes(self):
        # 提示词里有引号 / 换行时，模板拼出来必须仍是合法 JSON，不能被截断。
        p = self.provider(protocol="raw",
                          url="http://127.0.0.1:%d/any" % self.PORT,
                          body='{"p":"{prompt}","n":"{negative}"}')
        p.generate('白瓷杯 "描金"\n第二行', "1024x1024", negative='不要 "文字"')
        self.assertEqual(self.seen["body"]["p"], '白瓷杯 "描金"\n第二行')
        self.assertEqual(self.seen["body"]["n"], '不要 "文字"')

    def test_raw_passes_ref_images_as_json_array(self):
        # 模板里不带引号写 {ref_images} 时，要替换成真正的 JSON 数组而不是字符串。
        p = self.provider(protocol="raw",
                          url="http://127.0.0.1:%d/any" % self.PORT,
                          body='{"p":"{prompt}","image":{ref_images}}')
        ref = {"bytes": b"\x89PNG\r\n", "mime": "image/png"}
        p.generate("with ref", "1024x1024", ref_images=[ref])
        self.assertIsInstance(self.seen["body"]["image"], list)
        self.assertTrue(self.seen["body"]["image"][0].startswith("data:image/png;base64,"))

    def test_raw_rejects_broken_template(self):
        p = self.provider(protocol="raw",
                          url="http://127.0.0.1:%d/any" % self.PORT,
                          body='{"p":"{prompt}"')
        with self.assertRaises(Exception) as cm:
            p.generate("x", "1024x1024")
        self.assertIn("JSON", str(cm.exception))


if __name__ == "__main__":
    unittest.main()
