# 来样 LAIYANG

一件商品进去，一套可上架的电商图出来。

来样是一个本地运行的 AI 商品商图工作台：上传一到多张商品照，选择品类、卖点、机位、光位、背景、纹样与构图，按电商图位输出成套图片。商品主体会作为参考图进入真实生图模型；`mock` 后端和「像素锁定」才会退回「生成背景 + 回贴原像素」的图层合成。

![来样工作台](docs/screenshots/workbench.png)

*纸本工作台：左侧填单，中间参考编排，右侧叙事与发样。*

## 当前状态

截至 2026-12-07：

- 5 个品类：陶瓷、服饰、茶叶、文创、农产品；每个品类 7 个透明商品资产，共 35 个。
- 8 种构图：主图、卖点图、细节图、场景 3:4、场景 16:9、尺寸对比、礼盒图、详情长图；默认选 6 个，可逐张改画幅。
- 15 种机位、16 种光位（光位 8 + 灯色 8）、16 组背景、8 个岭南纹样、5 种叙事。
- 商品主体支持多张，全部以 `subject` 角色送进模型；用户自己的参考图直接加进主体组。
- 卖点支持品类预设 chip 和直接输入自定义卖点；不做强制诚信校验，也不拦截发样。
- 工作台是无限画布：节点可拖动、缩放、平移、吸附、折叠、编辑、删除；连线是装饰性汇流线，不需要用户手动接线。
- 图集按发样批次分组，支持整组查看、单张下载、整组 ZIP；母题库与三百年为独立内容页。
- 生图服务商在「设置」里配置，工作台右栏只读显示当前后端；Key 只落本机 `laiyang/config.json`。
- 视觉系统为「纸本档案」：暖纸底、账册式侧栏、宋体标题、朱砂主按钮。

## 界面预览

| 素材库 | 构图 / 画幅 |
|---|---|
| ![素材库](docs/screenshots/library.png) | ![构图与逐张画幅](docs/screenshots/composition-slots.png) |
| 六类素材先选后进工作台 | 已选构图逐行改画幅 / 删除 |

| 图集 | 母题库 |
|---|---|
| ![图集](docs/screenshots/gallery.png) | ![母题库](docs/screenshots/motifs.png) |
| 批次分组、展开查看、单张下载 | 岭南纹样出处与寓意 |

| 三百年 | 生图 API 设置 |
|---|---|
| ![三百年来样史](docs/screenshots/history.png) | ![生图 API 设置](docs/screenshots/settings.png) |
| 从十三行来样加工到今天的商品照 | 服务商、地址、Key、模型都在本机配置 |

## 快速开始

```bash
cd laiyang
python -m pip install -r requirements.txt
cp config.example.json config.json
python server.py
```

打开 <http://127.0.0.1:8899/>。默认 `mock` 后端可离线跑通全流程。

Windows PowerShell：

```powershell
cd laiyang
python -m pip install -r requirements.txt
Copy-Item config.example.json config.json
$env:LAIYANG_PORT=8899
python server.py
```

复杂背景抠像可选启用 `rembg`：

```powershell
python -m pip install rembg onnxruntime
$env:LAIYANG_REMBG=1
python server.py
```

首次启用会下载约 1GB 模型；默认关闭。

## 出图链路

模式由后端自动判断，前端不再让用户手选：

| 条件 | 模式 | 说明 |
|---|---|---|
| 有商品主体或用户参考图 | `i2i` | 主体、构图、机位、光位、背景、纹样按固定职责顺序送进模型，由模型生成整张场景 |
| 一张图都没有 | `t2i` | 纯提示词出图 |
| `mock` 后端 | `lock` | 生成背景后回贴原像素，用于离线演示 |
| 单张重出勾「像素锁定」 | `lock` | 修复图生图把商品画歪的情况 |
| 真实后端不支持图生图 | 报错 | 不偷偷退回图层合成 |

参考图职责顺序固定为：`商品主体 → 构图 → 机位 → 光位 → 背景空镜 → 纹样`。工作台「07 提示词」会列出实际使用的缩略图、职责和完整提示词，可编辑、可恢复原文；补充要求会拼到每张提示词末尾。

**业务事实**：真实后端下商品主体会进入生成模型，不做像素回贴。早期“商品像素零生成”是错误表述，已从代码文档和界面文案中移除。只有 `mock` 与手动「像素锁定」走 `pipeline.compose()`。

纹样是商品表面的花纹：陶瓷落外壁、服饰落面料、茶叶落罐身 / 盒面、文创随材质、农产品只落礼盒 / 包装 / 垫布。农产品套纹样前需要用户确认。

## 工作台

- **01 商品主体**：多图列表，第一张是主商品，其余是同一商品的其他角度 / 细节；支持上传多选和从素材库多选。
- **02 卖点**：品类预设 chip + 自定义输入，回车或点「添加」加入；再点一次取消。
- **03 素材槽**：机位 / 光位 / 背景 / 纹样，点一格弹出卡片选择器；节点悬停的铅笔按钮也复用同一选择器。
- **04 构图 / 画幅**：只有已选构图会出现在纵向列表里；每行 = 缩略图 + 名称 + 版式 + 画幅下拉 + 删除。删除行或删除画布节点都会同步取消勾选。
- **05 图集名**：只用于文件命名和导出，可留空。
- **06 补充要求**：最多 300 字，实时刷新提示词预览。
- **07 提示词**：逐张显示实际 prompt；手工改过的版本以 `promptDraft[slot]` 覆盖自动拼接。

画布支持滚轮缩放 40%–160%、空白处拖动 / 中键 / 空格 + 拖动平移、双击回到全景；节点位置、缩放与平移写入 `localStorage`。只有点「整理」才会重排节点。

## 素材库与图集

- 首屏是素材库：一级菜单为商品 / 机位 / 光位 / 背景 / 纹样 / 构图，品类是二级筛选。
- 机位、光位、构图预设按品类各有一套，缺图才退回通用图。
- 图集是唯一出图入口：一次发样 = 一个正方形批次卡，卡内缩略图错位堆叠；点开可整组查看 / 下载 ZIP。
- 展开模式平铺全部成品，点图放大后才出现单张下载。
- 批量接口 `POST /api/batch` 保留给自动化与测试，前端不再提供批量页。

## 生图 API 设置

点右上角齿轮进入「生图 API 设置」，选择服务商，填 Base URL、API Key、模型名，可先「测试连接」再保存。工作台右栏没有服务商下拉框，只读显示当前后端。

当前设置页暴露：

- `ark`：火山方舟 / Seedream，文生图与多参考图生图共用 `/images/generations`。
- `openai_compat`：OpenAI 兼容 generations + edits。
- `gemini`：`generateContent` + `inlineData`。
- `custom`：中转站 / 自建网关 / 本机服务，可选 `openai`、`ark`、`raw` 三种协议。

旧的 `comfyui` / `template` 适配器仍在 `REGISTRY` 中兼容历史配置，但设置页不再暴露。`openai_compat`、`gemini`、`custom` 尚未对真实第三方端点做端到端验证；`custom` 三种协议只有本地假服务器验证请求格式。

密钥只写入本机 `laiyang/config.json`，接口只返回是否已配置，不回传明文。`config.json`、`out/`、`orders/` 已在 `.gitignore` 中。

部分中转站前面有 Cloudflare：Python 默认 UA 会被判定成脚本请求，返回 `HTTP 403 / error code: 1010`。provider 层现在统一发送浏览器 UA 与 Accept 头；如果仍然被按 IP / 地区封禁，可在设置里开启「通过本机代理转发」。

## 目录

```text
laiyang/
  server.py        本地服务与接口
  pipeline.py      场景库、抠像、合成、像素保真校验
  figures.py       构图、画幅、机位、光位、叙事
  presets.py       预设图生成辅助
  providers.py     mock / ark / openai_compat / gemini / custom
  web/             index.html + app.js + style.css
  assets/          subjects 主体、presets 预设、motifs 纹样
  tests/           unittest
  tools/           gen_presets.py 等工具
  out/             出图（不提交）
  orders/          来样单存档（不提交）

proxy.py            根目录可选本机转发代理
```

## 测试

```bash
cd laiyang
python -m unittest discover -s tests -v
```

当前 40 个用例，完整跑一轮约 4–5 分钟。测试会使用临时数据目录，不污染正式图集。

## 已知限制

- 真实 API 只验证过火山方舟 Seedream；其他 provider 需要使用者用自己的端点验证。
- 图生图结果只做「主色相似 + 需人工核对」的粗筛，不承诺像素级保真。
- 抠像默认白底快通道；复杂背景需 `LAIYANG_REMBG=1`。
- 尚未托管到百度搭子 / 秒哒，没有公网作品链接；演示视频、封面、300 字描述和正式提交材料仍未完成。
- 无 CI、无 lint。

## 文档索引

| 文件 | 用途 |
|---|---|
| [`AGENTS.md`](AGENTS.md) | 协作规则、当前真实状态、验证命令 |
| [`来样_Laiyang_产品PRD.md`](来样_Laiyang_产品PRD.md) | 产品定位、机制、功能规格与演示脚本 |
| [`华商AI大赛作品策划.md`](华商AI大赛作品策划.md) | 赛制判断、当前进度、提交待办 |
| [`laiyang/技术方案与8天排期.md`](laiyang/技术方案与8天排期.md) | 技术架构、接口、当前排期 |
