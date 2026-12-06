# 来样 LAIYANG

一件商品进去，一套能直接上架的电商图出来。

上传商品照、勾卖点，按构图输出 6–8 张成套商图。**不需要手选模式**：有商品图或参考图就自动走图生图，一张图都没有才走文生图。

进来先是**素材库**，再进工作台。素材按「库」组织，和 posewear 的姿势库 / 场景库同构：

- **商品库**：5 个品类 × 7 个预设商品，全部是抠好透明通道的 PNG，点一张直接套用。
- **机位库**（15 种：水平环绕 6、俯仰 3、距离 4、陈列 2）、**光位库**（16 种：光位 8 + 灯色 8，含暖光、冷光、蓝光、霓虹、日落、月光、烛光）、**背景库**（16 组环境空镜）、**纹样库**（8 个岭南母题）、**构图库**（8 种构图）。
- **构图不是背景**：它决定商品放哪、占多大、文案安全区在哪；背景是可替换的环境层。
- **机位 / 光位 / 构图预设按品类各出一套图**：陶瓷、服饰、茶叶、工艺品、农产品各有自己的白模参考图，不会在服装品类里看到一只杯子；缺图时才退回通用图。
- **一级菜单是素材类型**（商品 / 机位 / 光位 / 背景 / 纹样 / 构图），品类是二级筛选，不和素材类型并列。
- **工作台节点跟着左侧选择走**：面板是唯一数据源。选了机位 / 光位 / 背景 / 纹样才有对应节点，取消选择节点立即消失；删节点等于取消该选项。构图可多选，勾几个就有几个带预览图的构图节点。纹样未选不出现，叙事、卖点这类纯文字不进画布，只在右栏与左栏显示。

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

## 出图路由

模式由后端自动判定，前端不再提供三选一：

| 条件 | 走什么 | 说明 |
|---|---|---|
| 有商品主体 / 上传的参考图 | 图生图 `i2i` | 主体、构图、机位、光位、背景、纹样、补充参考按固定顺序送进模型，由模型重绘整张场景 |
| 一张图都没有 | 文生图 `t2i` | 纯提示词出图 |
| mock 后端 | `lock` | 只生成背景再合成原像素，`max_pixel_diff=0`，用于离线演示 |
| 单张重出时勾「像素锁定」 | `lock` | 修复手段：图生图把商品画歪了，用它拿回 100% 保真版本 |
| 真实后端不支持图生图 | 报错 | 不会偷偷退回图层合成；提示换支持多参考图的后端 |

参考图顺序：`商品主体 → 构图 → 机位 → 光位 → 背景空镜 → 纹样 → 补充参考`。工作台「07 提示词」面板会按这个顺序
列出每张缩略图与职责，并提供完整提示词的编辑 / 恢复原文。

**商品主体确实会进入生成模型。** 早期版本宣传过「商品像素不进入生成模型」，那是不准确的：
真实后端走 `i2i`，主体是第 1 张参考图，模型据此重绘整张场景。只有 mock 后端和手动勾选「像素锁定」时，
才退化为「生成背景 + 回贴原像素」的图层合成，用于离线演示与修复。

**纹样是印在商品表面的花纹**，不是背景贴图：陶瓷落在器物外壁、服装落在面料、茶叶落在罐身 / 盒面、
文创随材质走。农产品没有可承印的器表，纹样只落在礼盒 / 包装 / 垫布上，发样前会弹窗让用户确认。
用户可以在提示词面板里看到并改写每张图的完整提示词，改过的版本会随发样一起提交。

### 参考图节点

工作台「＋ 节点 → 参考图（上传）」可以一次选最多 5 张任意图片，每张都会变成画布上一个**可自由拖动**的节点，
和机位 / 光位 / 构图节点一起参与排版。位置随本地缓存保存，刷新后仍在；删除节点即从本次送图里移除。

提示词会按本次**实际送出**的参考图动态生成编号与职责约束（例如「2 机位参考：只决定拍摄角度与透视」），
用户没选背景或纹样时编号不会错位；机位、光位自身的方向 / 色温描述也会拼进 prompt。

## 后台出图与本地缓存

- 点「发样」走 `POST /api/jobs` 起后台任务，前端轮询 `GET /api/jobs/{id}` 拿 `done / total / label`，在工作台右侧面板显示进度，**不跳页**；完成后可最小化、关闭或跳图集。
- 工作台选择（品类、主体、构图勾选、机位 / 光位 / 背景 / 纹样、SKU、补充要求、当前视图）写入 `localStorage`，刷新浏览器后自动恢复。
- 图集页按来样单分组展示历史成品，可「载入这一单」；刷新后仍能看到上一单成果。
- `POST /api/order` 保留为同步兼容接口，自动化脚本与测试仍可用。

## 批量出样

导航「批量」页用工作台当前这套模板（品类 / 主体 / 构图 / 机位 / 光位 / 背景 / 纹样 / 卖点 / 叙事），
一次最多跑 50 个 SKU。`POST /api/batch` 起后台任务，逐 SKU 调用同一套 `_run_order`：

- 进度按「SKU 数 × 构图数」汇总，前端显示 `已出 / 总数` 与当前 SKU。
- 单个 SKU 失败不拖垮整批，结果分成功单与失败项；全部失败才报错。
- 每个 SKU 独立存档，可单独「载入这一单」或「导出 ZIP」。
- SKU 列表与结果存 `localStorage`（`laiyang.batch.v1`），刷新后仍在。

每行还能单独覆盖**品类与主体**（不选则沿用右侧当前模板），点「每类各一」可以一键按 5 个品类各填一行。
只换品类、没换卖点时，后端会自动换成该品类自己的可验证卖点，避免被诚信校验整行拦下。

## 预设图鉴

导航「图鉴」把全部预设平铺成一屏可扫的卡片墙：机位 15×5、光位 16×5、构图 8×5，加 16 张背景、8 个母题、35 个商品，
可按品类筛选。点任意一张直接套用到工作台并跳转，不用先猜哪个弹窗里藏着图。

## 素材库预设图

预设图不是手绘示意图，而是用火山方舟 Seedream 生成的真实产品摄影参考图。重新生成：

```bash
cd laiyang
python tools/gen_presets.py            # 只补缺失
python tools/gen_presets.py --force    # 全部重出
python tools/gen_presets.py --only bg camera
```

脚本从 `config.json` 的 `providers.ark` 读密钥，不写死在代码里。生成结果落到 `assets/presets/`，文件名与 `presets.py` 的兜底图一致，所以没有网络时仍能用兜底图启动。

## 接真实生图 API

点页面右上角齿轮，直接在弹窗里填：**服务商 → Base URL → API Key → 模型名**，可「测试连接」再保存。
配置写入本机 `laiyang/config.json`（不提交），接口不回传密钥明文，只告诉前端填没填。

也可以手动编辑 `laiyang/config.json`。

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

**火山方舟 Seedream**（`ark`，默认已配好结构）

```json
{
  "type": "ark",
  "base_url": "https://ark.cn-beijing.volces.com/api/v3",
  "api_key": "...",
  "model": "doubao-seedream-5-0-flash-260915",
  "response_format": "url"
}
```

- 文生图与图生图共用 `POST {base_url}/images/generations`，带 `image` 字段即为图生图，支持 data URL 数组做多参考图。
- 出图面积必须 ≥ 921600 像素，`750×1000` 会被拒；服务端会先放大到合规面积，再回缩到交付尺寸。

**Gemini**（`gemini`）：`generateContent`，参考图以 `inlineData` 传入，最多 6 张。

**自定义服务**（`custom`）：设置页选「自定义服务」，再选一种协议。适合中转站、自建网关、本机服务，
地址 / 密钥 / 模型都由使用者自己填，仓库里不带任何 key。

| 协议 | 请求 | 适用 |
|------|------|------|
| `openai` | 文生图 `POST {base_url}/images/generations`；图生图 `POST {base_url}/images/edits`（multipart，`image[]`） | new-api / one-api 等 OpenAI 兼容中转 |
| `ark` | `POST {base_url}/images/generations`，`image` 放 data URL 数组 | 方舟协议的自建网关 |
| `raw` | 自己填完整 `url` + `body` 模板，`result_path` 指定取图路径 | 字段名完全不同的服务 |

`raw` 的模板占位符：`{prompt}`、`{negative}` 按 JSON 字符串内容替换（自动转义引号与换行），
`{size}` 原样替换，`{ref_images}` 替换成 data URL 数组。模板拼完不是合法 JSON 会直接报错，不会把坏请求发出去。

> 旧的 `comfyui` / `template` 适配器仍在 `REGISTRY` 里可用，但设置页不再暴露；
> 需要 ComfyUI 的用户用 `custom` + `raw` 填 `/prompt` 即可。

## 目录

```
laiyang/
  server.py        本地服务与接口
  pipeline.py      场景库、抠像、合成、校验
  figures.py       图位、画幅、机位、光位、叙事
  presets.py       图位/机位/光位/纹样预设图生成
  providers.py     多后端：mock / ark / openai_compat / gemini / custom
  trust.py         诚信校验与卖点冲突
  tools/           gen_presets.py：用 Seedream 批量生成素材库预设图
  web/             前端（index.html + app.js + style.css）
  assets/          subjects 主体、presets 预设、motifs 纹样
  tests/           unittest
```

## 测试

```bash
cd laiyang
python -m unittest discover -s tests -v
```

测试会把出图与来样单写到 `LAIYANG_DATA_DIR` 指定的临时目录（默认不设，仍落 `laiyang/out` 与
`laiyang/orders`），跑测试不会污染你自己的图集。

## 说明

- `mock` 是离线演示，不调用真实模型；它只做本地背景合成，并在结果里标注 `mock`。
- 抠像默认走白底快通道，适合白底商品照。复杂背景需 `LAIYANG_REMBG=1`，首次会下载约 1GB 模型。
- `config.json`、`out/`、`orders/` 已在 `.gitignore` 中，不会提交。
