/* 来样 · 纯前端运行时
 *
 * 这个文件只在静态构建里加载。它把原来的 /api/* 接口替换成浏览器端实现：
 * 数据来自 data.json，Provider 直接 fetch，任务在页面内跑，订单与图片进 IndexedDB。
 * 源码模式（python server.py）仍然走 server.py，不加载本文件。
 */
(() => {
  'use strict';

  const DATA_URL = 'data.json';
  const CONFIG_KEY = ['laiyang', 'static', 'config', 'v1'].join('.');
  const DB_NAME = 'laiyang.static.v1';
  const DB_STORE = 'orders';
  const ASSET_BASE = (window.LAIYANG_ASSET_BASE || 'assets/').replace(/\/?$/, '/');
  const $ = (s, r = document) => r.querySelector(s);

  const ROLE_TEXT = {
    subject: '锁定商品器型、纹样、颜色与材质，是最高优先级的参考',
    slot: '只决定商品在画面里的位置、占比与留白，不是背景',
    camera: '只决定拍摄角度与透视，不改变商品本身',
    light: '只决定光源方向、软硬与色温，光影关系照它来',
    background: '只决定环境与台面；选了背景时以背景库为准',
    motif: '是商品表面的花纹，不是背景贴图；纹样要跟随器型与光照',
  };
  const ROLE_LABEL = { subject: '商品主体', slot: '构图', camera: '机位', light: '光位',
    background: '背景', motif: '纹样' };
  const NAME = { ceramic: '陶瓷', apparel: '服饰', tea: '茶器', craft: '文创', produce: '农产' };
  const DEFAULT_RATIOS = { '1:1': [1024, 1024], '3:4': [960, 1280], '16:9': [1280, 720], '750:N': [750, 1000] };
  const MODEL_RATIOS = { '1:1': [1024, 1024], '3:4': [1024, 1536], '16:9': [1536, 1024], '750:N': [1024, 1536] };

  const DEFAULT_CONFIG = {
    default: 'mock',
    providers: {
      mock: { type: 'mock', label: '离线演示（浏览器本地）' },
      ark: {
        type: 'ark', label: '豆包 Seedream', base_url: 'https://ark.cn-beijing.volces.com/api/v3',
        model: 'doubao-seedream-5-0-flash-260915', response_format: 'b64_json',
      },
      gateway: {
        type: 'openai_compat', label: 'OpenAI 兼容', base_url: 'https://api.openai.com/v1',
        model: 'gpt-image-1', response_format: 'b64_json',
      },
      gemini: {
        type: 'gemini', label: 'Gemini', base_url: 'https://generativelanguage.googleapis.com/v1beta',
        model: 'gemini-2.5-flash-image',
      },
      custom: {
        type: 'custom', protocol: 'openai', label: '自定义服务',
        base_url: '', model: '', response_format: 'b64_json',
      },
    },
  };

  let dataCache = null;
  let configCache = null;
  let dbPromise = null;
  const jobs = new Map();

  function assetUrl(rel) {
    if (!rel) return '';
    if (/^(data:|blob:|https?:)/i.test(rel)) return rel;
    let p = String(rel).replace(/\\/g, '/');
    if (p.startsWith('laiyang/assets/')) p = p.slice('laiyang/'.length);
    if (p.startsWith('assets/')) p = p.slice('assets/'.length);
    // 静态包里的预设/主体转成 WebP；历史图仍保留 jpg。
    if (!p.startsWith('history/') && /\.(png|jpe?g)$/i.test(p)) {
      p = p.replace(/\.(png|jpe?g)$/i, '.webp');
    }
    return ASSET_BASE + p;
  }

  async function loadData() {
    if (dataCache) return dataCache;
    // data.json 是构建产物，随版本更新；用默认缓存即可，避免每次打开都重拉。
    const r = await fetch(DATA_URL);
    if (!r.ok) throw new Error('data.json 加载失败：HTTP ' + r.status);
    dataCache = await r.json();
    return dataCache;
  }

  async function state() {
    const d = await loadData();
    return d.state || d;
  }

  function mergeConfig(base, extra) {
    const out = JSON.parse(JSON.stringify(base || {}));
    out.providers = out.providers || {};
    Object.entries(extra?.providers || {}).forEach(([name, cfg]) => {
      const old = out.providers[name] || {};
      const item = { ...old, ...(cfg || {}) };
      if (cfg && cfg.api_key === '') item.api_key = '';
      if (cfg && cfg.api_key) item.api_key = cfg.api_key;
      out.providers[name] = item;
    });
    if (extra?.default) out.default = extra.default;
    return out;
  }

  function getConfig() {
    if (configCache) return configCache;
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(CONFIG_KEY) || 'null'); } catch (_) {}
    configCache = mergeConfig(DEFAULT_CONFIG, saved || {});
    return configCache;
  }

  function saveConfig(cfg) {
    configCache = mergeConfig(DEFAULT_CONFIG, cfg);
    localStorage.setItem(CONFIG_KEY, JSON.stringify(configCache));
    return configCache;
  }

  function safeConfig() {
    const cfg = getConfig();
    const providers = {};
    Object.entries(cfg.providers || {}).forEach(([name, p]) => {
      const copy = { ...p };
      const hasKey = !!copy.api_key;
      delete copy.api_key;
      copy.has_key = hasKey;
      providers[name] = copy;
    });
    return { default: cfg.default, providers };
  }

  function providerList() {
    const cfg = getConfig();
    const names = ['mock', 'ark', 'gateway', 'gemini', 'custom'];
    const items = names.map(name => {
      const p = cfg.providers[name] || {};
      // 有地址 + 模型还不够，真实服务商通常还需要 Key；自定义 raw 用完整 URL。
      const ready = name === 'mock' ||
        (p.protocol === 'raw' ? !!p.url : !!(p.base_url && p.model && (p.api_key || p.type === 'custom')));
      return { name, label: p.label || name, type: p.type || name, ready };
    });
    const def = items.some(x => x.name === cfg.default) ? cfg.default : 'mock';
    return { items, default: def };
  }

  function providerByName(name) {
    const cfg = getConfig();
    return cfg.providers[name] || cfg.providers[cfg.default] || cfg.providers.mock;
  }

  async function openDb() {
    if (dbPromise) return dbPromise;
    if (!window.indexedDB) {
      throw new Error('当前浏览器不支持 IndexedDB，无法在本机保存图集');
    }
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(DB_STORE)) {
          req.result.createObjectStore(DB_STORE, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('IndexedDB 打开失败'));
    });
    return dbPromise;
  }

  async function dbPut(record) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(DB_STORE, 'readwrite');
      tx.objectStore(DB_STORE).put(record);
      tx.oncomplete = () => resolve(record);
      tx.onerror = () => reject(tx.error || new Error('写入订单失败'));
    });
  }

  async function dbAll() {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(DB_STORE, 'readonly');
      const req = tx.objectStore(DB_STORE).getAll();
      req.onsuccess = () => resolve((req.result || []).sort((a, b) => String(b.time).localeCompare(String(a.time))));
      req.onerror = () => reject(req.error || new Error('读取订单失败'));
    });
  }

  async function dbGet(id) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(DB_STORE, 'readonly');
      const req = tx.objectStore(DB_STORE).get(id);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error || new Error('读取订单失败'));
    });
  }

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.onerror = () => reject(r.error);
      r.readAsDataURL(blob);
    });
  }

  async function dataUrlToBlob(url) {
    const r = await fetch(url);
    return r.blob();
  }

  async function fetchImageDataUrl(url) {
    const r = await fetch(url, { cache: 'no-store' });
    if (!r.ok) throw new Error('图片下载失败：HTTP ' + r.status);
    return blobToDataUrl(await r.blob());
  }

  function loadImage(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('图片加载失败：' + url.slice(0, 80)));
      img.src = url;
    });
  }

  function uid() {
    return new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14) +
      '-' + Math.random().toString(16).slice(2, 8);
  }

  function safeName(s) {
    return String(s || 'LAIYANG').replace(/[\\/:*?"<>|\s]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '') || 'LAIYANG';
  }

  function ratioSize(ratio, fallback = '1:1') {
    return (DEFAULT_RATIOS[ratio] || DEFAULT_RATIOS[fallback] || [1024, 1024]).slice();
  }

  function modelSize(ratio) {
    return (MODEL_RATIOS[ratio] || MODEL_RATIOS['1:1']).slice();
  }

  function dataUrlSize(url) {
    if (!url || !url.startsWith('data:')) return null;
    return new Promise(resolve => {
      const img = new Image();
      img.onload = () => resolve([img.naturalWidth, img.naturalHeight]);
      img.onerror = () => resolve(null);
      img.src = url;
    });
  }

  // ---------------- 抠图 ----------------
  // U²-Netp 只有 4.4MB，比 rembg 常用的 u2net 小很多，浏览器里单张推理约 1 秒。
  // 模型和 wasm 都随静态包发布，不依赖后端；失败时才退回白底快通道。
  let ortPromise = null;
  let cutoutSession = null;
  let cutoutQueue = Promise.resolve();

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      if (document.querySelector('script[data-laiyang-ort]')) return resolve();
      const s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.dataset.laiyangOrt = '1';
      s.onload = resolve;
      s.onerror = () => reject(new Error('抠图运行库加载失败'));
      document.head.appendChild(s);
    });
  }

  async function ensureOrt() {
    if (ortPromise) return ortPromise;
    ortPromise = (async () => {
      if (!window.ort) await loadScript('vendor/ort.min.js');
      if (!window.ort) throw new Error('onnxruntime-web 未加载');
      ort.env.wasm.wasmPaths = new URL('vendor/', location.href).href;
      // GitHub Pages 没有 COOP/COEP，多线程 wasm 会起不来；固定单线程。
      ort.env.wasm.numThreads = 1;
      ort.env.logLevel = 'error';
      return ort;
    })();
    return ortPromise;
  }

  async function getCutoutSession() {
    if (cutoutSession) return cutoutSession;
    const rt = await ensureOrt();
    const model = new URL('vendor/u2netp.onnx', location.href).href;
    cutoutSession = await rt.InferenceSession.create(model, { executionProviders: ['wasm'] });
    return cutoutSession;
  }

  function softAlpha(value) {
    // 模型输出是 0–1 的显著性；截掉低响应，保留边缘过渡。
    const v = Math.max(0, Math.min(1, value));
    if (v < 0.06) return 0;
    if (v > 0.92) return 255;
    return Math.round(Math.pow((v - 0.06) / 0.86, 0.9) * 255);
  }

  async function modelCutout(dataUrl) {
    const rt = await ensureOrt();
    const session = await getCutoutSession();
    const img = await loadImage(dataUrl);
    const inputSize = 320;
    const scale = Math.min(inputSize / img.naturalWidth, inputSize / img.naturalHeight);
    const dw = Math.max(1, Math.round(img.naturalWidth * scale));
    const dh = Math.max(1, Math.round(img.naturalHeight * scale));
    const ox = Math.floor((inputSize - dw) / 2);
    const oy = Math.floor((inputSize - dh) / 2);

    const inputCanvas = document.createElement('canvas');
    inputCanvas.width = inputSize;
    inputCanvas.height = inputSize;
    const ictx = inputCanvas.getContext('2d', { willReadFrequently: true });
    ictx.fillStyle = '#fff';
    ictx.fillRect(0, 0, inputSize, inputSize);
    ictx.drawImage(img, ox, oy, dw, dh);
    const pixels = ictx.getImageData(0, 0, inputSize, inputSize).data;
    const plane = inputSize * inputSize;
    const input = new Float32Array(plane * 3);
    const mean = [0.485, 0.456, 0.406];
    const std = [0.229, 0.224, 0.225];
    for (let i = 0, p = 0; i < pixels.length; i += 4, p++) {
      input[p] = (pixels[i] / 255 - mean[0]) / std[0];
      input[plane + p] = (pixels[i + 1] / 255 - mean[1]) / std[1];
      input[plane * 2 + p] = (pixels[i + 2] / 255 - mean[2]) / std[2];
    }
    const feeds = {};
    feeds[session.inputNames[0]] = new rt.Tensor('float32', input, [1, 3, inputSize, inputSize]);
    const outputs = await session.run(feeds);
    const saliency = outputs[session.outputNames[0]].data;

    // 蒙版放大回原图尺寸，再和原像素相乘；商品像素本身不改色。
    const maskCanvas = document.createElement('canvas');
    maskCanvas.width = inputSize;
    maskCanvas.height = inputSize;
    const mctx = maskCanvas.getContext('2d');
    const maskImage = mctx.createImageData(inputSize, inputSize);
    for (let i = 0, p = 0; i < plane; i++, p += 4) {
      maskImage.data[p] = 255;
      maskImage.data[p + 1] = 255;
      maskImage.data[p + 2] = 255;
      maskImage.data[p + 3] = softAlpha(saliency[i]);
    }
    mctx.putImageData(maskImage, 0, 0);

    const out = document.createElement('canvas');
    out.width = img.naturalWidth;
    out.height = img.naturalHeight;
    const octx = out.getContext('2d');
    octx.drawImage(img, 0, 0);
    const alphaCanvas = document.createElement('canvas');
    alphaCanvas.width = img.naturalWidth;
    alphaCanvas.height = img.naturalHeight;
    const actx = alphaCanvas.getContext('2d');
    actx.drawImage(maskCanvas, ox, oy, dw, dh, 0, 0, img.naturalWidth, img.naturalHeight);
    octx.globalCompositeOperation = 'destination-in';
    octx.drawImage(alphaCanvas, 0, 0);
    octx.globalCompositeOperation = 'source-over';
    return out.toDataURL('image/png');
  }

  // 白底快通道：模型不可用时的兜底，只把接近纯白的像素变透明。
  async function whiteCutout(dataUrl) {
    const img = await loadImage(dataUrl);
    const c = document.createElement('canvas');
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0);
    const id = ctx.getImageData(0, 0, c.width, c.height);
    const p = id.data;
    for (let i = 0; i < p.length; i += 4) {
      const r = p[i], g = p[i + 1], b = p[i + 2];
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      if (mx > 242 && mx - mn < 14) p[i + 3] = 0;
    }
    ctx.putImageData(id, 0, 0);
    return { path: c.toDataURL('image/png'), rel: c.toDataURL('image/png'),
      size: [c.width, c.height], url: c.toDataURL('image/png'), alpha: true };
  }

  // 串行执行：U²-Net 一次只跑一张，避免多张上传同时抢 wasm 内存。
  function cutout(dataUrl) {
    const run = async () => {
      if (!dataUrl) throw new Error('没有收到图片');
      let path;
      let mode = 'u2netp';
      try {
        path = await modelCutout(dataUrl);
      } catch (e) {
        console.warn('U²-Net 抠图失败，改用白底快通道：', e);
        const fallback = await whiteCutout(dataUrl);
        mode = 'white';
        return { ...fallback, cutout: mode };
      }
      const size = await dataUrlSize(path);
      return { path, rel: path, size, url: path, alpha: true, cutout: mode };
    };
    const next = cutoutQueue.then(run, run);
    cutoutQueue = next.catch(() => {});
    return next;
  }

  async function plainUpload(dataUrl, kind) {
    if (kind === 'subject') return cutout(dataUrl);
    const size = await dataUrlSize(dataUrl);
    return { path: dataUrl, rel: dataUrl, size, url: dataUrl, alpha: false };
  }

  // ---------------- Prompt / refs ----------------
  function findIn(arr, key) {
    return (arr || []).find(x => x.key === key) || {};
  }

  function categoryOf(st, key) {
    return (st.categories || []).find(c => c.key === key) || (st.categories || [])[0] || {};
  }

  function slotOf(st, key) {
    return (st.slots || []).find(s => s.key === key) || {};
  }

  function slotPreset(st, slot, cat) {
    return (slot.presets || {})[cat] || slot.rel || '';
  }

  function itemRefs(st, data, slot) {
    const cat = data.category || 'ceramic';
    const lib = st.library || {};
    const s = slotOf(st, slot);
    const refs = [];
    const paths = (data.subject_paths?.length ? data.subject_paths : (data.subject_path ? [data.subject_path] : []))
      .filter(Boolean);
    paths.forEach((rel, i) => refs.push({
      role: 'subject', label: i ? '同款 · 其他角度' : '商品主体', rel,
    }));
    const slotRel = slotPreset(st, s, cat);
    if (slotRel) refs.push({ role: 'slot', label: s.label || '构图', rel: slotRel });
    const cam = findIn(lib.cameras, data.camera || 'front');
    const camRel = (data.camera_refs || {})[data.camera] || (cam.presets || {})[cat] || cam.rel;
    if (camRel) refs.push({ role: 'camera', label: cam.label || '机位', rel: camRel });
    const light = findIn(lib.lights, data.light || 'natural');
    const lightRel = (data.light_refs || {})[data.light] || (light.presets || {})[cat] || light.rel;
    if (lightRel) refs.push({ role: 'light', label: light.label || '光位', rel: lightRel });
    const bg = findIn(lib.backgrounds, data.bg || '');
    const bgRel = (data.bg_refs || {})[data.bg] || bg.rel;
    if (bgRel) refs.push({ role: 'background', label: bg.label || '背景', rel: bgRel });
    const motif = findIn(lib.motifs, data.motif_name || '');
    const motifRel = data.motif_path || (data.motif_refs || {})[data.motif_name] || motif.rel;
    if (motifRel) refs.push({ role: 'motif', label: data.motif_name || '纹样', rel: motifRel });
    return refs;
  }

  function hasUserImage(data) {
    return !!(data.subject_paths?.length || data.subject_path || data.motif_name || data.motif_path);
  }

  function buildPrompt(st, data, slot) {
    const cat = data.category || 'ceramic';
    const sd = slotOf(st, slot);
    const lib = st.library || {};
    const cameraKey = slot === 'detail' && (!data.camera || data.camera === 'front') ? 'macro' : (data.camera || 'front');
    const cam = findIn(lib.cameras, cameraKey);
    const light = findIn(lib.lights, data.light || 'natural');
    const bg = (st.background_meta || {})[data.bg || ''] || {};
    const nar = (st.narrative_meta || {})[data.narrative || 'standard'] || {};
    const parts = [
      `电商${sd.label || '商品图'}构图：${sd.note || '商品完整呈现'}。${sd.layout || ''}`,
      bg.suffix || '',
      cam.suffix || '',
      light.suffix || '',
      nar.suffix || '',
    ];
    const points = (data.selling_points || []).filter(Boolean);
    if (points.length) parts.push(`卖点侧重：${points.join('、')}，画面需呼应这些卖点。`);
    const motif = (data.motif_name || '').trim();
    if (motif) {
      const surface = (st.motif_surface || {})[cat] || {};
      parts.push(`商品表面纹样：把「${motif}」作为真实${surface.surface || '商品表面'}花纹，` +
        `纹样跟随商品透视与光照，与商品是一体的，不是后期贴图。`);
    }
    const extra = (data.user_prompt || '').trim();
    if (extra) parts.push('补充要求：' + extra);
    parts.push('画面中不要出现任何文字、水印、箭头、标注或拼图分格。');
    return parts.filter(Boolean).join('');
  }

  function refGuide(refs) {
    if (!refs.length) return '';
    const lines = refs.map((r, i) => (i + 1) + ' ' + (ROLE_TEXT[r.role] || ROLE_TEXT.subject));
    return '\n本次共 ' + refs.length + ' 张参考图，按顺序分别是：\n' + lines.join('；\n') +
      '\n严格遵守每张参考图的职责边界；参考图里出现的文字、箭头、标注一律不要照抄。' +
      '背景保持简洁，不要出现商品的重影、倒影分身或第二个商品。';
  }

  function promptItems(st, data) {
    const cats = data.category || 'ceramic';
    const surface = (st.motif_surface || {})[cats] || {};
    return (data.slots || st.default_slots || []).filter(k => slotOf(st, k).key).map(slot => {
      const refs = itemRefs(st, data, slot);
      let warning = '';
      if (data.motif_name && surface && !surface.default && !data.motif_confirmed) {
        warning = '「' + data.motif_name + '」没有可承印的器表，纹样只能落在' +
          (surface.surface || '包装') + '上。' + (surface.how || '') + '请先确认再发样。';
      }
      return {
        slot, label: slotOf(st, slot).label, scene: '',
        prompt: buildPrompt(st, data, slot), warning,
        refs: refs.map(r => ({
          role: r.role, label: r.label, role_text: ROLE_TEXT[r.role] || '',
          url: assetUrl(r.rel),
        })),
      };
    });
  }

  // ---------------- Provider ----------------
  function authHeaders(cfg) {
    const h = {};
    const key = cfg.api_key || '';
    if (cfg.type === 'gemini') {
      if (key) h['x-goog-api-key'] = key;
    } else if (key) {
      h.Authorization = 'Bearer ' + key;
    }
    return h;
  }

  function proxyEndpoint(cfg) {
    return cfg.proxy_url || 'http://127.0.0.1:8787/api/proxy';
  }

  async function requestJson(cfg, url, body, opts = {}) {
    const headers = { ...(opts.headers || {}), ...authHeaders(cfg) };
    let payload = body;
    if (body instanceof FormData) {
      payload = body;
    } else if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    let target = url;
    if (cfg.proxy) {
      headers['x-target-url'] = url;
      target = proxyEndpoint(cfg);
    }
    let r;
    try {
      r = await fetch(target, { method: opts.method || 'POST', headers, body: payload });
    } catch (e) {
      throw new Error('无法连接服务商：' + e.message + '。如果是跨域，请在设置里开启本机代理。');
    }
    const text = await r.text();
    let data = {};
    try { data = text ? JSON.parse(text) : {}; } catch (_) {}
    if (!r.ok) {
      const msg = data?.error?.message || data?.message || text || r.statusText;
      throw new Error('HTTP ' + r.status + ': ' + String(msg).slice(0, 300));
    }
    return data;
  }

  function responseImage(data) {
    const item = Array.isArray(data?.data) ? data.data[0] : data;
    if (item?.b64_json) return 'data:image/png;base64,' + item.b64_json;
    if (item?.url) return { url: item.url };
    const parts = (data?.candidates || []).flatMap(c => c.content?.parts || []);
    const inline = parts.map(p => p.inlineData || p.inline_data).find(p => p?.data);
    if (inline) {
      return 'data:' + (inline.mimeType || inline.mime_type || 'image/png') + ';base64,' + inline.data;
    }
    throw new Error('服务商没有返回图片：' + JSON.stringify(data).slice(0, 260));
  }

  async function fetchResultImage(image, cfg) {
    if (typeof image === 'string') return image;
    const url = image.url;
    try {
      return await fetchImageDataUrl(url);
    } catch (e) {
      if (!cfg.proxy) throw new Error('结果图片下载失败（可能是跨域）：' + e.message);
      const r = await fetch(proxyEndpoint(cfg), {
        headers: {
          'x-target-url': url,
          'x-proxy-kind': 'image',
        },
      });
      if (!r.ok) throw new Error('结果图片代理下载失败：HTTP ' + r.status);
      return blobToDataUrl(await r.blob());
    }
  }

  async function refsToDataUrls(refs) {
    const out = [];
    for (const r of refs) {
      if (!r.rel) continue;
      out.push({ ...r, data: await fetchImageDataUrl(assetUrl(r.rel)) });
    }
    return out;
  }

  async function generateProvider(cfg, prompt, ratio, refs) {
    const type = cfg.type || 'custom';
    const protocol = type === 'custom' ? (cfg.protocol || 'openai') : type;
    const base = (cfg.base_url || '').replace(/\/+$/, '');
    const model = cfg.model || '';
    const size = modelSize(ratio).join('x');
    if (type === 'mock') throw new Error('mock 不应调用 provider');
    // Gemini 用文字描述画幅，不传非标准字段。
    const geminiPrompt = prompt + '\n画幅比例：' + ratio + '。';

    if (protocol === 'gemini') {
      if (!base || !model) throw new Error('Gemini 缺少 Base URL 或模型名');
      const parts = [{ text: geminiPrompt }];
      refs.forEach(r => parts.push({
        inline_data: { mime_type: 'image/png', data: r.data.split(',')[1] || '' },
      }));
      const data = await requestJson(cfg, base + '/models/' + encodeURIComponent(model) + ':generateContent', {
        contents: [{ role: 'user', parts }],
        // Gemini 2.5 Flash Image 不认 generationConfig.imageConfig；
        // 画幅交给提示词和最后的 Canvas 裁切，避免整个请求 400。
        generationConfig: { responseModalities: ['TEXT', 'IMAGE'] },
      });
      return fetchResultImage(responseImage(data), cfg);
    }

    if (protocol === 'ark') {
      if (!base || !model) throw new Error('方舟协议缺少 Base URL 或模型名');
      const body = {
        model, prompt, size, response_format: cfg.response_format || 'b64_json',
        watermark: false,
      };
      if (refs.length) body.image = refs.map(r => r.data);
      const data = await requestJson(cfg, base + '/images/generations', body);
      return fetchResultImage(responseImage(data), cfg);
    }

    if (protocol === 'raw') {
      const url = cfg.url || '';
      if (!url) throw new Error('raw 协议需要完整请求 URL');
      const bodyText = (cfg.body || '{"prompt":"{prompt}","size":"{size}"}')
        .replaceAll('{prompt}', JSON.stringify(prompt).slice(1, -1))
        .replaceAll('{size}', size)
        .replaceAll('{ref_images}', JSON.stringify(refs.map(r => r.data)))
        .replaceAll('{negative}', '');
      let body;
      try { body = JSON.parse(bodyText); } catch (_) { throw new Error('raw 请求体模板不是合法 JSON'); }
      const data = await requestJson(cfg, url, body);
      let value = data;
      for (const seg of String(cfg.result_path || 'data.0.b64_json').split('.')) {
        value = Array.isArray(value) ? value[Number(seg)] : value?.[seg];
        if (value == null) throw new Error('result_path 取不到值：' + cfg.result_path);
      }
      if (typeof value === 'string' && value.startsWith('http')) return fetchResultImage({ url: value }, cfg);
      if (typeof value === 'string' && value.startsWith('data:')) return value;
      return 'data:image/png;base64,' + value;
    }

    // OpenAI / OpenAI 兼容：有参考图走 edits multipart，否则走 generations。
    if (!base || !model) throw new Error('OpenAI 兼容服务缺少 Base URL 或模型名');
    if (refs.length) {
      const form = new FormData();
      form.set('model', cfg.image_edit_model || model);
      form.set('prompt', prompt);
      form.set('n', '1');
      form.set('size', size);
      if (cfg.quality) form.set('quality', cfg.quality);
      if (cfg.response_format) form.set('response_format', cfg.response_format);
      refs.forEach((r, i) => {
        const blob = base64ToBlob(r.data, 'image/png');
        form.append(cfg.image_field || 'image[]', blob, 'ref-' + (i + 1) + '.png');
      });
      const data = await requestJson(cfg, base + '/images/edits', form);
      return fetchResultImage(responseImage(data), cfg);
    }
    const body = { model, prompt, n: 1, size };
    if (cfg.quality) body.quality = cfg.quality;
    if (cfg.response_format) body.response_format = cfg.response_format;
    const data = await requestJson(cfg, base + '/images/generations', body);
    return fetchResultImage(responseImage(data), cfg);
  }

  function base64ToBlob(dataUrl, mime) {
    const b64 = String(dataUrl).split(',')[1] || '';
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: mime || 'image/png' });
  }

  async function normalizeImage(dataUrl, size) {
    const img = await loadImage(dataUrl);
    const [w, h] = size;
    const scale = Math.max(w / img.naturalWidth, h / img.naturalHeight);
    const dw = img.naturalWidth * scale, dh = img.naturalHeight * scale;
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#FBF8F1'; ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
    return c.toDataURL('image/jpeg', 0.94);
  }

  async function generateMock(st, data, slot) {
    const cat = data.category || 'ceramic';
    const sd = slotOf(st, slot);
    const ratio = data.slot_ratios?.[slot] || sd.ratio || '1:1';
    const size = ratioSize(ratio, sd.ratio);
    const [w, h] = size;
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#F5F0E7'; ctx.fillRect(0, 0, w, h);
    const lib = st.library || {};
    const bg = findIn(lib.backgrounds, data.bg || '');
    const bgRel = (data.bg_refs || {})[data.bg] || bg.rel;
    if (bgRel) {
      try {
        const im = await loadImage(assetUrl(bgRel));
        const s = Math.max(w / im.naturalWidth, h / im.naturalHeight);
        ctx.drawImage(im, (w - im.naturalWidth * s) / 2, (h - im.naturalHeight * s) / 2,
          im.naturalWidth * s, im.naturalHeight * s);
      } catch (_) {}
    }
    const paths = data.subject_paths?.length ? data.subject_paths : (data.subject_path ? [data.subject_path] : []);
    if (paths.length) {
      try {
        const im = await loadImage(assetUrl(paths[0]));
        const s = Math.min(w * 0.76 / im.naturalWidth, h * 0.76 / im.naturalHeight);
        ctx.drawImage(im, (w - im.naturalWidth * s) / 2, h - im.naturalHeight * s - h * 0.08,
          im.naturalWidth * s, im.naturalHeight * s);
      } catch (_) {}
    }
    const motif = findIn(st.library?.motifs, data.motif_name || '');
    if (motif.rel) {
      try {
        const im = await loadImage(assetUrl(motif.rel));
        ctx.globalAlpha = 0.18;
        ctx.drawImage(im, w * 0.28, h * 0.35, w * 0.44, h * 0.44);
        ctx.globalAlpha = 1;
      } catch (_) {}
    }
    return c.toDataURL('image/jpeg', 0.92);
  }

  async function generateOne(st, data, slot) {
    const cfg = providerByName(data.provider || getConfig().default);
    const refs = itemRefs(st, data, slot);
    const ratio = data.slot_ratios?.[slot] || slotOf(st, slot).ratio || '1:1';
    const outSize = ratioSize(ratio, slotOf(st, slot).ratio);
    let dataUrl;
    let note;
    let mode = 'mock';
    // mock 也要按「有没有图」显示真实路由；它只是离线合成，不是生成模型。
    if (cfg.type === 'mock') {
      dataUrl = await generateMock(st, data, slot);
      note = 'mock:浏览器本地合成';
      mode = 'mock';
    } else {
      const prompt = data.prompt_draft?.[slot] || buildPrompt(st, data, slot);
      const refData = await refsToDataUrls(refs);
      mode = refData.length ? 'i2i' : 't2i';
      const guided = refData.length ? prompt + refGuide(refData) : prompt;
      dataUrl = await generateProvider(cfg, guided, ratio, refData);
      dataUrl = await normalizeImage(dataUrl, outSize);
      note = (cfg.type === 'custom' ? 'custom:' + (cfg.protocol || 'openai') : cfg.type) +
        ':' + (refData.length ? 'i2i' : 't2i');
    }
    return {
      slot,
      label: slotOf(st, slot).label || slot,
      ratio,
      size: outSize,
      url: dataUrl,
      name: safeName(data.sku || NAME[data.category] || 'LAIYANG') + '_' +
        safeName(slotOf(st, slot).label) + '_' + safeName(data.narrative || 'standard') +
        '_' + String((data.slots || []).indexOf(slot) + 1).padStart(2, '0') + '.jpg',
      provider: note,
      scene: '',
      verify: {
        verdict: '需复核',
        mode,
        note: cfg.type === 'mock'
          ? '浏览器本地合成，未调用真实模型；要得到真实 AI 商品图，请在设置里填入生图服务'
          : '真实模型生成，需人工复核主体与纹样',
        max_pixel_diff: null,
        exact_match_ratio: null,
        iou: null,
        refs: refs.map(r => ({ role: r.role, label: r.label, path: '' })),
      },
    };
  }

  // ---------------- 订单 / IndexedDB ----------------
  async function runOrder(data, progress) {
    const st = await state();
    const slots = (data.slots || st.default_slots || []).filter(k => slotOf(st, k).key);
    const id = uid();
    const cat = categoryOf(st, data.category);
    const sku = safeName(data.sku || NAME[data.category] || 'LAIYANG');
    const narrative = data.narrative || 'standard';
    const items = [];
    const errors = [];
    const total = slots.length;
    progress?.(0, total, '准备生成');
    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i];
      try {
        progress?.(i, total, slotOf(st, slot).label || slot);
        items.push(await generateOne(st, { ...data, sku }, slot));
      } catch (e) {
        errors.push({ slot, label: slotOf(st, slot).label, error: e.message || String(e) });
      }
      progress?.(i + 1, total, slotOf(st, slot).label || slot);
    }
    const record = {
      id,
      time: new Date().toLocaleString('zh-CN'),
      sku,
      provider: data.provider || getConfig().default,
      narrative,
      narrative_label: (st.narratives || []).find(n => n.key === narrative)?.label || narrative,
      category: data.category || 'ceramic',
      camera: data.camera || 'front',
      light: data.light || 'natural',
      ratio: data.ratio || '1:1',
      slot_ratios: data.slot_ratios || {},
      bg: data.bg || '',
      subject_paths: data.subject_paths?.length ? data.subject_paths : (data.subject_path ? [data.subject_path] : []),
      motif_name: data.motif_name || '',
      motif_path: data.motif_path || '',
      // 和源码版存档字段保持一致：载入历史单 / 单张重出时还要用这些参考。
      slot_refs: data.slot_refs || {},
      camera_refs: data.camera_refs || {},
      light_refs: data.light_refs || {},
      bg_refs: data.bg_refs || {},
      motif_refs: data.motif_refs || {},
      selling_points: data.selling_points || [],
      user_prompt: data.user_prompt || '',
      prompt_draft: data.prompt_draft || {},
      slots,
      items,
      errors,
    };
    await dbPut(record);
    return { ok: !!items.length, id, items, errors, record };
  }

  function startJob(data) {
    const id = uid();
    const total = Math.max(1, (data.slots || []).length);
    const job = { id, state: 'running', done: 0, total, label: '准备生成', error: '', result: null };
    jobs.set(id, job);
    (async () => {
      try {
        const result = await runOrder(data, (done, all, label) => {
          job.done = done; job.total = all; job.label = label || '';
        });
        job.state = result.items.length ? 'done' : 'error';
        job.error = result.items.length ? '' : (result.errors[0]?.error || '没有产出图');
        job.result = result;
      } catch (e) {
        job.state = 'error';
        job.error = e.message || String(e);
      }
    })();
    return { id, state: 'running' };
  }

  async function regenerate(body) {
    const record = await dbGet(body.id);
    if (!record) throw new Error('订单不存在');
    const st = await state();
    const slot = body.slot;
    const item = await generateOne(st, { ...record, provider: body.provider || record.provider }, slot);
    record.items = (record.items || []).map(x => x.slot === slot ? item : x);
    await dbPut(record);
    return { ok: true, item };
  }

  // 浏览器端 ZIP（store-only）：图片已是压缩格式，不再二次压。
  function crc32(bytes) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) {
      c ^= bytes[i];
      for (let j = 0; j < 8; j++) c = (c >>> 1) ^ (0xEDB88320 & -(c & 1));
    }
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  function u16(v) { return [v & 255, (v >>> 8) & 255]; }
  function u32(v) { return [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255]; }

  function zipBytes(files) {
    const enc = new TextEncoder();
    const locals = [], centrals = [];
    let offset = 0;
    files.forEach(f => {
      const name = enc.encode(f.name);
      const data = f.data;
      const crc = crc32(data);
      const local = new Uint8Array(30 + name.length + data.length);
      const lh = new DataView(local.buffer);
      lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true);
      lh.setUint16(6, 0x800, true); lh.setUint16(8, 0, true);
      lh.setUint16(10, 0, true); lh.setUint16(12, 0, true);
      lh.setUint32(14, crc, true); lh.setUint32(18, data.length, true);
      lh.setUint32(22, data.length, true); lh.setUint16(26, name.length, true);
      lh.setUint16(28, 0, true);
      local.set(name, 30); local.set(data, 30 + name.length);
      locals.push(local);
      const central = new Uint8Array(46 + name.length);
      const ch = new DataView(central.buffer);
      ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true);
      ch.setUint16(6, 20, true); ch.setUint16(8, 0x800, true);
      ch.setUint16(10, 0, true); ch.setUint16(12, 0, true);
      ch.setUint16(14, 0, true); ch.setUint32(16, crc, true);
      ch.setUint32(20, data.length, true); ch.setUint32(24, data.length, true);
      ch.setUint16(28, name.length, true); ch.setUint16(30, 0, true);
      ch.setUint16(32, 0, true); ch.setUint16(34, 0, true);
      ch.setUint16(36, 0, true); ch.setUint32(38, 0, true); ch.setUint32(42, offset, true);
      central.set(name, 46);
      centrals.push(central);
      offset += local.length;
    });
    const cdSize = centrals.reduce((n, x) => n + x.length, 0);
    const end = new Uint8Array(22);
    const eh = new DataView(end.buffer);
    eh.setUint32(0, 0x06054b50, true); eh.setUint16(4, 0, true);
    eh.setUint16(6, 0, true); eh.setUint16(8, files.length, true);
    eh.setUint16(10, files.length, true); eh.setUint32(12, cdSize, true);
    eh.setUint32(16, offset, true); eh.setUint16(20, 0, true);
    return new Blob([...locals, ...centrals, end], { type: 'application/zip' });
  }

  async function exportZip(id) {
    const record = await dbGet(id);
    if (!record) throw new Error('订单不存在');
    const files = [];
    for (const item of record.items || []) {
      if (!item.url) continue;
      const blob = await dataUrlToBlob(item.url);
      files.push({ name: item.name || (safeName(item.label) + '.jpg'), data: new Uint8Array(await blob.arrayBuffer()) });
    }
    const manifest = { ...record, items: (record.items || []).map(it => ({ ...it, url: '' })) };
    files.push({ name: 'manifest.json', data: new TextEncoder().encode(JSON.stringify(manifest, null, 2)) });
    const blob = zipBytes(files);
    return {
      url: URL.createObjectURL(blob),
      name: (record.sku || 'LAIYANG') + '_' + record.id + '.zip',
      size: blob.size,
    };
  }

  async function deleteOrder(id) {
    if (!id) throw new Error('缺少订单 id');
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(DB_STORE, 'readwrite');
      tx.objectStore(DB_STORE).delete(id);
      tx.oncomplete = () => resolve({ ok: true, id });
      tx.onerror = () => reject(tx.error || new Error('删除订单失败'));
    });
  }

  // ---------------- API 路由 ----------------
  async function testProvider(item) {
    const saved = getConfig().providers[item.type === 'custom' ? 'custom' : (item.name || '')] || {};
    const cfg = { ...saved, ...item };
    if (!cfg.api_key) {
      const hit = Object.values(getConfig().providers).find(p =>
        p.base_url && p.base_url.replace(/\/+$/, '') === String(cfg.base_url || '').replace(/\/+$/, '') &&
        p.model === cfg.model);
      cfg.api_key = hit?.api_key || '';
    }
    if (cfg.type === 'custom' && cfg.protocol === 'raw') return { ok: true, message: '保存后直接发样即可' };
    if (!cfg.base_url || !cfg.model) throw new Error('地址、密钥、模型名都要填');
    const base = cfg.base_url.replace(/\/+$/, '');
    // Gemini 的模型列表是 GET /models?key=...，和 OpenAI 的 Bearer /models 不一样；
    // 这里只做「能否连通」探测，不把 key 拼进 URL（避免日志泄露）。
    if (cfg.type === 'gemini') {
      if (!cfg.api_key) throw new Error('还要填 API Key');
      let target = base + '/models';
      let headers = { 'x-goog-api-key': cfg.api_key };
      if (cfg.proxy) {
        headers['x-target-url'] = target;
        target = proxyEndpoint(cfg);
      }
      let r;
      try { r = await fetch(target, { headers }); } catch (e) {
        throw new Error('无法连接：' + e.message + '（可能是 CORS，请开启代理）');
      }
      if (!r.ok) {
        const text = await r.text();
        throw new Error('HTTP ' + r.status + ': ' + text.slice(0, 260));
      }
      const data = await r.json().catch(() => ({}));
      const ids = (data?.models || []).map(x => String(x.name || '').replace(/^models\//, '')).filter(Boolean);
      return { ok: true, message: '连接成功' + (ids.includes(cfg.model) ? '，模型可用' : ''), models: ids.slice(0, 60) };
    }
    let headers = {};
    if (cfg.api_key) headers.Authorization = 'Bearer ' + cfg.api_key;
    let url = base + '/models';
    let target = url;
    if (cfg.proxy) {
      headers['x-target-url'] = url;
      target = proxyEndpoint(cfg);
    }
    let r;
    try { r = await fetch(target, { headers }); } catch (e) {
      throw new Error('无法连接：' + e.message + '（可能是 CORS，请开启代理）');
    }
    const text = await r.text();
    let data = {};
    try { data = text ? JSON.parse(text) : {}; } catch (_) {}
    if (!r.ok) {
      const msg = data?.error?.message || data?.message || text || r.statusText;
      throw new Error('HTTP ' + r.status + ': ' + String(msg).slice(0, 300));
    }
    const ids = (data?.data || []).map(x => x.id).filter(Boolean);
    return { ok: true, message: '连接成功' + (ids.includes(cfg.model) ? '，模型可用' : ''), models: ids.slice(0, 60) };
  }

  async function api(path, body = undefined, method = 'GET') {
    if (path === '/api/state') return state();
    if (path === '/api/providers') return providerList();
    if (path === '/api/config' && method === 'GET') return safeConfig();
    if (path === '/api/config' && method === 'POST') {
      saveConfig(body || {});
      return safeConfig();
    }
    if (path === '/api/orders') return { items: await dbAll() };
    if (path === '/api/prompt') {
      const st = await state();
      return {
        items: promptItems(st, body || {}),
        motif_surface: (st.motif_surface || {})[body?.category] || {},
        motif_name: body?.motif_name || '',
      };
    }
    if (path === '/api/cutout') return cutout(body?.image || '');
    if (path === '/api/upload' || path === '/api/motif') return plainUpload(body?.image || '', path === '/api/motif' ? 'motif' : body?.kind);
    if (path === '/api/test') return testProvider(body?.provider || {});
    if (path === '/api/jobs' && method === 'POST') return startJob(body || {});
    if (path.startsWith('/api/jobs/')) {
      const job = jobs.get(path.slice('/api/jobs/'.length));
      if (!job) throw new Error('任务不存在或已过期');
      return job;
    }
    if (path === '/api/order') return runOrder(body || {});
    if (path === '/api/regenerate') return regenerate(body || {});
    if (path === '/api/export') return exportZip(body?.id);
    if (path === '/api/order/delete') return deleteOrder(body?.id);
    if (path === '/api/batch') throw new Error('纯前端版暂不提供批量接口');
    throw new Error('纯前端版未实现接口：' + path);
  }

  window.LAIYANG_CLIENT = {
    api, assetUrl, state, config: getConfig, version: 1,
    // 静态版没有后端，默认 mock 只是本地合成；设置页据此提示用户填真实服务。
    isStatic: true,
  };
})();
