# 来样 LAIYANG

一件商品进去，一套能直接上架的电商图位出来。

上传商品照、勾卖点，按图位输出 6–8 张成套商图。支持**像素锁定**、**图生图**、**文生图**三种模式；图位、机位、光位、母题纹样都是「预设图 + 可上传」的参考槽位，参考图会真正送进生图后端。

## 快速开始

```bash
cd laiyang
python -m pip install -r requirements.txt
cp config.example.json config.json
python server.py
```

打开 <http://127.0.0.1:8899/>。默认 `mock` 后端可离线跑通全流程。

换端口：

```powershell
$env:LAIYANG_PORT=8901; python server.py
```

## 三种出图模式

| 模式 | 做什么 | 适合 |
|---|---|---|
| 像素锁定 `lock` | 只生成背景与光影，商品原像素贴回；`max_pixel_diff=0` | 参赛演示、要求 100% 保真 |
| 图生图 `i2i` | 主体、图位模板、机位、光位、纹样作为参考图送进模型 | 真实商图、需要融合质感 |
| 文生图 `t2i` | 纯文本生成 | 概念图、对照组 |

图生图按固定顺序送参考图：`商品主体 → 图位模板 → 机位 → 光位 → 纹样`。前端会显示每张图实际用了哪几张参考图。

## 接真实生图 API

编辑 `laiyang/config.json`（不要提交），或点页面右上角「设置」。

**OpenAI 兼容**（`openai_compat`）

```json
{
  "type": "openai_compat",
  "base_url": "https://api.openai.com/v1",
  "api_key": "sk-...",
  "model": "gpt-image-1",
  "image_edit_model": "gpt-image-1"
}
```

- 文生图：`POST {base_url}/images/generations`
- 图生图：`POST {base_url}/images/edits`（multipart，多张参考图）

**Gemini**（`gemini`）：`generateContent`，参考图以 `inlineData` 传入，最多 6 张。

**ComfyUI**（`comfyui`）：导出 API 格式 workflow，用占位符 `{{PROMPT}}`、`{{NEGATIVE}}`、`{{IMAGE}}`、`{{REF_1}}…`。

**自定义 HTTP**（`template`）：body 模板支持 `{prompt}`、`{size}`、`{negative}`、`{ref_images}`（data URL 数组）。

## 目录

```
laiyang/
  server.py        本地服务与接口
  pipeline.py      场景库、抠像、合成、校验
  figures.py       图位、画幅、机位、光位、叙事
  presets.py       图位/机位/光位/纹样预设图生成
  providers.py     多后端：mock / openai_compat / gemini / comfyui / template
  trust.py         诚信校验与卖点冲突
  web/             前端（index.html + app.js + style.css）
  assets/          subjects 主体、presets 预设、motifs 纹样
  tests/           unittest
```

## 测试

```bash
cd laiyang
python -m unittest discover -s tests -v
```

## 说明

- `mock` 是离线演示，不调用真实模型；图生图模式下它只模拟构图，并在结果里标注 `mock`。
- 抠像默认走白底快通道，适合白底商品照。复杂背景需 `LAIYANG_REMBG=1`，首次会下载约 1GB 模型。
- `config.json`、`out/`、`orders/` 已在 `.gitignore` 中，不会提交。
