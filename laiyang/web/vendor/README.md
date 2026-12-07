# 浏览器抠图运行库

- `ort.min.js`：ONNX Runtime Web 1.19.2，MIT License。
- `ort-wasm-simd-threaded.mjs` / `ort-wasm-simd-threaded.wasm`：ONNX Runtime Web 的 WASM 单线程运行文件，MIT License。
- `u2netp.onnx`：U²-Netp 抠图模型，来自 `danielgatis/rembg` 的公开 release；模型权重与代码的上游许可见其仓库。

这些文件会由 `laiyang/tools/build_static.py` 复制到 `dist/vendor/`。浏览器固定使用
`ort.env.wasm.numThreads = 1`，因为 GitHub Pages 默认不具备 COOP/COEP 头，多线程
WASM 会加载失败。

首次上传商品图时才会懒加载上述文件；抠图失败会自动回退到白底快通道，仍然保持纯静态。
