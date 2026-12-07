# 来样 LAIYANG · 纯前端源码

这个目录是可以直接交给百度搭子自动构建的源码目录，包含页面代码、全部图片素材和浏览器抠图模型。

```bash
npm install
npm run dev
```

构建：

```bash
npm run build
```

产物在 `frontend/dist/`，是纯静态文件。部署时只需要该目录，不需要 Python 后端。

## 目录

- `index.html`：页面入口。
- `src/app.js`：工作台界面、画布、图集交互。
- `src/client-core.js`：浏览器端抠图、生图 provider、IndexedDB、ZIP。
- `src/style.css`：视觉样式。
- `public/data.json`：品类、构图、机位、光位、背景、纹样数据。
- `public/assets/`：全部商品、预设、历史图片。
- `public/vendor/`：ONNX Runtime Web 与 U²-Netp 抠图模型。

API Key 只在页面设置里由使用者填写，保存在浏览器 `localStorage`，不会进入源码。
