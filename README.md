# 来样 LAIYANG

一件商品进去，一套可上架的电商图出来。

来样是一个 AI 商品商图工作台：上传一到多张商品照，选择品类、卖点、机位、光位、背景、纹样与构图，按电商图位输出成套图片。商品主体会作为参考图进入真实生图模型；`mock` 后端只是浏览器内的离线演示，不代表真实 AI 出图。

**当前主交付是纯静态前端**：构建后不需要 Python 服务，上传、抠图、合成、出图、图集缓存和 ZIP 导出都在浏览器完成。生图 API Key 由使用者自己填写，只保存在当前浏览器的 `localStorage`。`server.py` 保留为源码调试兼容层，不参与静态包运行。

**给百度搭子自动构建的源码目录是 `frontend/`**：`package.json`、`index.html`、`src/`、
`public/assets/`、`public/vendor/` 都在里面，`npm run build` 输出 `frontend/dist/`。

![来样工作台](docs/screenshots/workbench.png)

*纸本工作台：左侧填单，中间参考编排，右侧叙事与发样。*

## 当前状态

截至 2026-12-07，静态版已实测：

- 5 个品类：陶瓷、服饰、茶叶、文创、农产品；每个品类 7 个透明商品资产，共 35 个。
- 8 种构图：主图、卖点图、细节图、场景 3:4、场景 16:9、尺寸对比、礼盒图、详情长图；默认选 6 个，可逐张改画幅。
- 15 种机位、16 种光位（光位 8 + 灯色 8）、16 组背景、8 个岭南纹样、5 种叙事。
- 商品主体支持多张，全部以 `subject` 角色送进模型；用户自己的参考图直接加进主体组。
- 卖点支持品类预设 chip 和直接输入自定义卖点；不做强制诚信校验，也不拦截发样。
- 工作台是无限画布：节点可拖动、缩放、平移、吸附、折叠、编辑、删除；连线是装饰性汇流线，不需要用户手动接线。
- 图集按发样批次分组，支持整组查看、单张下载、整组 ZIP；母题库与三百年为独立内容页。
- 生图服务商在「设置」里配置，工作台右栏只读显示当前后端；纯静态版 Key 只落当前浏览器，源码版才落本机 `laiyang/config.json`。
- 浏览器端抠图：`onnxruntime-web` + U²-Netp（4.4MB 模型），首次上传商品图时懒加载；模型加载或推理失败自动回退白底快通道。
- 静态构建：`python laiyang/tools/build_static.py` 生成 `dist/` 和 `laiyang-static.zip`；当前 ZIP 25.72MB，低于搭子单文件 50MB 限制。
- 已用真实 Chromium 静态服务器实测：素材 WebP、上传抠图、6 张离线出图、IndexedDB 刷新恢复、ZIP 导出全部通过，控制台零错误。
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

## 快速开始（纯静态）

源码工程：

```bash
cd frontend
npm install
npm run dev
```

或构建：

```bash
cd frontend
npm run build
```

构建产物在 `frontend/dist/`。GitHub Pages 工作流现在直接构建 `frontend/`，不再依赖 Python。

如果只需要已构建包：

```bash
cd laiyang
python -m pip install pillow numpy
python tools/build_static.py
```

构建完成后，`dist/` 就是完整站点。不要双击 `index.html`（`data.json` 和模型需要 HTTP），
用任意静态服务器：

```bash
cd dist
python -m http.server 8000
```

打开 <http://127.0.0.1:8000/>。页面默认是「离线演示」，只会做本地拼图；点右上角设置或
「离线演示」徽标，填入自己的生图 API 后才会真实出图。

Windows PowerShell 等价命令：

```powershell
cd laiyang
python -m pip install pillow numpy
python tools/build_static.py
cd ..\dist
python -m http.server 8000
```

需要源码调试 Python 服务时，仍可：

```powershell
cd laiyang
python -m pip install -r requirements.txt
Copy-Item config.example.json config.json
python server.py
```

源码服务默认 <http://127.0.0.1:8899/>，不是静态交付物。静态包不读取 `config.json`，
也不依赖 `proxy.py`；本机代理只是浏览器直连遇到 CORS 时的可选转发工具。

## 静态部署

- 任意静态托管：把 `dist/` 目录整个上传，入口是根目录 `index.html`。
- GitHub Pages：仓库自带 `.github/workflows/pages.yml`，推送 `main` 后自动构建并发布。
  首次需要在 GitHub 仓库 Settings → Pages 里把 Source 设为 GitHub Actions。
- 百度搭子 / 秒哒：上传 `laiyang-static.zip`，解压后根目录是 `index.html`。ZIP 已控制在
  50MB 以内；如果平台限制单文件，直接上传 ZIP 即可。

## 出图链路

模式由前端 / 源码服务自动判断，用户不再手选：

| 条件 | 模式 | 说明 |
|---|---|---|
| 有商品主体或用户参考图 | `i2i` | 主体、构图、机位、光位、背景、纹样按固定职责顺序送进模型，由模型生成整张场景 |
| 一张图都没有 | `t2i` | 纯提示词出图 |
| `mock` 后端 | `local` | 浏览器 Canvas 合成背景 + 商品图，仅用于离线演示 |
| 单张重出勾「像素锁定」 | `lock` | 源码版修复图生图把商品画歪的情况 |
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
- 静态版不提供批量接口；源码版 `POST /api/batch` 仅保留给自动化与测试，前端没有批量页。

## 生图 API 设置

点右上角齿轮进入「生图 API 设置」，选择服务商，填 Base URL、API Key、模型名，可先「测试连接」再保存。工作台右栏没有服务商下拉框，只读显示当前后端。

当前设置页暴露：

- `ark`：火山方舟 / Seedream，文生图与多参考图生图共用 `/images/generations`。
- `openai_compat`：OpenAI 兼容 generations + edits。
- `gemini`：`generateContent` + `inlineData`。
- `custom`：中转站 / 自建网关 / 本机服务，可选 `openai`、`ark`、`raw` 三种协议。

旧的 `comfyui` / `template` 适配器仍在 `REGISTRY` 中兼容历史配置，但设置页不再暴露。`openai_compat`、`gemini`、`custom` 尚未对真实第三方端点做端到端验证；`custom` 三种协议只有本地假服务器验证请求格式。

纯静态版密钥只写入当前浏览器 `localStorage`，
不会上传到服务器；源码版才写本机 `laiyang/config.json`。配置接口只返回 `has_key`，
不回传明文。`config.json`、`out/`、`orders/` 已在 `.gitignore` 中。

部分中转站前面有 Cloudflare：Python 默认 UA 会被判定成脚本请求，返回 `HTTP 403 / error code: 1010`。源码版 provider 层统一发送浏览器 UA 与 Accept 头；静态版由浏览器直接发起请求，若仍被 CORS / WAF 拦截，可在设置里开启「通过本机代理转发」，运行仓库根目录的 `proxy.py`。

## 目录

```text
laiyang/
  server.py        源码调试服务与接口（静态包不加载）
  pipeline.py      场景库、抠像、合成、像素保真校验
  figures.py       构图、画幅、机位、光位、叙事
  presets.py       预设图生成辅助
  providers.py     mock / ark / openai_compat / gemini / custom
  web/             index.html + app.js + style.css
  web/client-core.js 纯前端运行时：抠图 / 生成 / IndexedDB / ZIP
  web/vendor/      onnxruntime-web + U²-Netp 模型
  assets/          subjects 主体、presets 预设、motifs 纹样
  tests/           unittest
  tools/           gen_presets.py / build_static.py
  out/             出图（不提交）
  orders/          来样单存档（不提交）

proxy.py            根目录可选本机转发代理（静态包不依赖）
dist/               静态构建产物（不提交，build_static.py 生成）
laiyang-static.zip  静态上传包（不提交，build_static.py 生成）
```

## 测试

```bash
cd laiyang
node --check web/app.js
node --check web/client-core.js
python -m py_compile server.py providers.py pipeline.py tools/build_static.py
python -m unittest discover -s tests -v
```

当前 40 个用例，完整跑一轮约 4–5 分钟。测试会使用临时数据目录，不污染正式图集。

静态包验收至少再跑：

```bash
cd laiyang
python tools/build_static.py
cd ../dist
python -m http.server 8000
```

在浏览器检查：素材库有图、工作台节点正常、上传商品图能抠出透明通道、离线发样能出 6 张、
刷新后图集历史还在、整组 ZIP 能下载，控制台无报错。

## 已知限制

- 真实 API 只验证过火山方舟 Seedream；静态版其他 provider 需要使用者用自己的端点验证。
- 图生图结果只做「主色相似 + 需人工核对」的粗筛，不承诺像素级保真。
- 浏览器抠图首次加载约 16MB（ORT 11MB + 模型 4.4MB）；模型失败时才退回白底快通道。
- 浏览器直连服务商受 CORS 限制；需要时只能由用户自己运行 `proxy.py` 或自己的转发脚本。
- 静态包没有服务端，正在生成的任务刷新后会丢失；已完成图集在 IndexedDB 中保留。
- 尚未托管到百度搭子 / 秒哒，没有公网作品链接；演示视频、封面、300 字描述和正式提交材料仍未完成。
- 已有 GitHub Pages 构建工作流；仍未配置 lint。

## 文档索引

| 文件 | 用途 |
|---|---|
| [`AGENTS.md`](AGENTS.md) | 协作规则、当前真实状态、验证命令 |
| [`来样_Laiyang_产品PRD.md`](来样_Laiyang_产品PRD.md) | 产品定位、机制、功能规格与演示脚本 |
| [`华商AI大赛作品策划.md`](华商AI大赛作品策划.md) | 赛制判断、当前进度、提交待办 |
| [`laiyang/技术方案与8天排期.md`](laiyang/技术方案与8天排期.md) | 技术架构、接口、当前排期 |
| [`docs/前端接口清单.md`](docs/前端接口清单.md) | Vue / React 重构时的接口对照表 |
