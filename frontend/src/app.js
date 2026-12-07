/* 来样 LAIYANG · 递样台前端
 * 单文件原生 JS，无构建。所有控件都接真实接口；没有后端能力时明确显示「未配置」。
 */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const api = async (path, body, method = 'GET') => {
  // 纯前端构建会注入 window.LAIYANG_CLIENT；源码模式仍走本地 Python 服务。
  if (window.LAIYANG_CLIENT?.api) return window.LAIYANG_CLIENT.api(path, body, method);
  const opt = { method, headers: {} };
  if (body !== undefined) {
    opt.headers['Content-Type'] = 'application/json';
    opt.body = JSON.stringify(body);
  }
  const r = await fetch(path, opt);
  let data = {};
  try { data = await r.json(); } catch (_) {}
  if (!r.ok) {
    const e = new Error(data.error || ('HTTP ' + r.status));
    e.data = data;
    throw e;
  }
  return data;
};

const S = {
  state: null,
  cat: 'ceramic',
  // 商品主体支持多张：第 1 张是主商品，其余是同一商品的其他角度 / 细节。
  // 老字段 subject 保留为「当前主主体」的别名，避免一次性改爆所有引用。
  subjects: [],
  view: 'library',
  slots: new Set(),
  sp: new Set(),
  motif: '',
  motifPath: '',
  promptDraft: {},
  motifConfirmed: false,
  userPrompt: '',
  light: 'natural',
  camera: 'front',
  bg: 'studio-white',
  ratio: '1:1',
  // 每张构图可以单独改画幅；没改过的沿用该构图声明的默认比例。
  slotRatio: {},
  slotRefs: {},
  cameraRefs: {},
  lightRefs: {},
  bgRefs: {},
  motifRefs: {},
  narrative: 'standard',
  provider: '',
  // 图集名：只用来命名这一组图与导出文件，可留空。
  sku: '',
  order: null,
  orders: [],
  zoom: 1,
  // 画布视口：translate 后再 scale，空白处可无限平移，不再依赖滚动条。
  pan: { x: 0, y: 0 },
  rails: { left: 330, right: 300 },
  busy: false,
  nodes: [],
  // 节点坐标单独存一份：刷新后位置不丢，新增节点也不会踩到旧位置。
  nodePos: {},
  // 是否已经做过首次分层落位：只影响第一次进工作台，之后一律尊重用户摆放。
  tidied: false,
  folded: new Set(),
  pickKind: '',
  jobId: '',
  jobTimer: null,
  jobMin: false,
};

const CAT_ICON = { ceramic: '瓷', apparel: '衣', tea: '茶', craft: '文', produce: '果' };
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const curCat = () => ((S.state || {}).categories || []).find(c => c.key === S.cat);
// S.subject 是「主主体」的路径，始终等于 subjects[0].rel；写成 getter 方便旧代码继续用。
Object.defineProperty(S, 'subject', {
  get() { return (this.subjects && this.subjects[0] && this.subjects[0].rel) || null; },
  set(v) {
    if (!v) { this.subjects = []; return; }
    const rest = (this.subjects || []).slice(1).filter(x => x && x.rel !== v);
    this.subjects = [{ rel: v }].concat(rest);
  },
});
const curSubject = () => (curCat()?.subjects || []).find(s => s.rel === S.subject) || null;
// 主体组：优先用本地已选的多主体，路径补上预设里的标签 / 尺寸。
function subjectList() {
  return (S.subjects || []).filter(x => x && x.rel).map(x => {
    const preset = (curCat()?.subjects || []).find(s => s.rel === x.rel);
    return {
      rel: x.rel,
      label: x.label || preset?.label || '商品主体',
      size: x.size || preset?.size || null,
      alpha: x.alpha != null ? x.alpha : (preset?.alpha || false),
    };
  });
}
const ratioOf = it => it.size[0] + '×' + it.size[1];
const imgUrl = rel => {
  if (!rel) return '';
  if (/^(data:|blob:|https?:)/.test(rel)) return rel;
  if (window.LAIYANG_CLIENT?.assetUrl) return window.LAIYANG_CLIENT.assetUrl(rel);
  return '/api/img?p=' + encodeURIComponent(rel);
};

function toast(msg, kind = '') {
  const el = $('#toast');
  el.textContent = msg;
  el.className = 'toast on ' + kind;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.className = 'toast', 2600);
}

function setBusy(on, text) {
  S.busy = on;
  const b = $('#btnOrder');
  b.disabled = on;
  b.classList.toggle('loading', on);
  if (text) $('#status').textContent = text;
}

/* ---------------- 初始化 ---------------- */
async function boot() {
  try {
    S.state = await api('/api/state');
  } catch (e) {
    $('#status').textContent = '无法连接本地服务：' + e.message;
    return;
  }
  if (window.LAIYANG_CLIENT?.isStatic) {
    const note = $('#staticNote');
    if (note) note.hidden = false;
  }
  S.slots = new Set(S.state.default_slots || []);
  S.provider = S.state.default_provider || 'mock';
  loadRailWidths();
  applyRailWidths();
  renderCats();
  // 刷新后先恢复上次的品类与选择；没有缓存才用默认品类。
  const restored = loadCache();
  if (!restored) pickCategory('ceramic', true);
  await loadProviders();
  await loadOrders();
  bind();
  renderAll();
  restoreLastOrder();
  // 纯前端版默认是离线演示；第一次进站就把「要真实出图需填 Key」说清楚。
  if (window.LAIYANG_CLIENT?.isStatic && S.provider === 'mock' &&
      !localStorage.getItem('laiyang.static.hint.v1')) {
    localStorage.setItem('laiyang.static.hint.v1', '1');
    setTimeout(() => toast('当前是离线演示：点右上角设置填入生图 API 才会真实出图', 'warn'), 800);
  }
  // 有缓存就回到上次的视图，避免加载慢时把用户刚点开的工作台又切回素材库。
  setView(S.view || 'library');
}

async function loadProviders() {
  try {
    const pv = await api('/api/providers');
    S.provider = pv.default;
    const cur = (pv.items || []).find(p => p.name === pv.default);
    // 服务商只读展示；切换统一走「设置」，避免工作台里两个入口打架。
    $('#provName').textContent = cur
      ? cur.label + (cur.ready ? '' : '（未配置）') : '未配置';
    $('#provPill').textContent = cur ? cur.label : '未配置';
    const pill = $('#provPillBox');
    if (pill) {
      pill.title = cur && cur.name === 'mock'
        ? '当前是离线演示：点这里填入生图 API 才会真实出图' : '当前生图服务 · 点此修改';
      pill.classList.toggle('mock', !!cur && cur.name === 'mock');
      pill.style.cursor = 'pointer';
    }
    $('#apiDot').className = 'dot' + (cur && cur.ready ? '' : ' warn');
    $('#provState').textContent = cur ? (cur.ready ? '已就绪' : '需要配置') : '未配置';
  } catch (_) {
    $('#provPill').textContent = '服务未就绪';
  }
}

async function loadOrders() {
  try {
    const r = await api('/api/orders');
    S.orders = r.items || [];
    // 图集是历史单的唯一入口；这里刷新组卡片即可。
    renderSets();
  } catch (_) {}
}

/* ---------------- 品类 / 主体 ---------------- */
function renderCats() {
  $('#catBox').innerHTML = ((S.state || {}).categories || []).map(c =>
    `<button class="cat" data-key="${c.key}" aria-pressed="${c.key === S.cat}">
      <span class="cat-ic">${CAT_ICON[c.key] || '样'}</span>${esc(c.label)}
    </button>`).join('');
  $$('#catBox .cat').forEach(b => b.onclick = () => pickCategory(b.dataset.key));
  S.activeSlot = S.activeSlot || null;
}

function pickCategory(key, silent) {
  // 首次启动时 S.cat 已经是默认品类，但主体还没选；不能因为品类相同就提前返回，
  // 否则首屏会停在「未选择主体」。
  const sameCat = key === S.cat && !!curSubject();
  if (sameCat) return;
  S.cat = key;
  const c = curCat();
  if (!c) return;
  const subj = (c.subjects || [])[0];
  // 换品类 = 换一套商品，主体组整体重置为该品类默认主体。
  S.subjects = subj ? [{ rel: subj.rel }] : [];
  const hadPoints = S.sp.size > 0;
  S.sp.clear();
  // 卖点属于品类，换品类必须清空；但要讲清楚「刚才选的点没了」，否则像是 bug。
  if (!silent) toast('已切到' + c.label + '，主体已换' + (hadPoints ? '；卖点按品类清空，可按 Ctrl+Z 撤销' : ''));
  renderCats();
  renderSubject();
  renderPoints();
  renderSlots();
  renderMotifs();
  paintSummary();
}

function renderSubject() {
  const list = subjectList();
  // 列表：每张主体一行，第 1 张标「主图」，其余是同一商品的其他角度 / 细节。
  $('#subjectList').innerHTML = list.map((s, i) => `
    <div class="subj-row" data-rel="${esc(s.rel)}">
      <span class="subj-thumb"><img src="${imgUrl(s.rel)}" alt="${esc(s.label)}"></span>
      <span class="subj-tx">
        <b>${esc(s.label)}${i === 0 ? '<em class="subj-main">主图</em>' : ''}</b>
        <small>${s.alpha ? '透明通道 · 原始像素' : '无透明通道'}${s.size ? ' · ' + s.size[0] + '×' + s.size[1] : ''}</small>
      </span>
      <button class="subj-x" data-del="${esc(s.rel)}" title="移除这张主体">×</button>
    </div>`).join('') || '<div class="subj-empty">还没有主体，点「选择」从素材库挑，或「上传照片」加自己的图</div>';
  $$('#subjectList .subj-x').forEach(b => b.onclick = e => {
    e.stopPropagation();
    removeSubject(b.dataset.del);
  });
  $('#subjCount').textContent = list.length;
  $('#cutHint').textContent = list.length
    ? `主体组共 ${list.length} 张，会一起作为参考图送进模型；第 1 张是主商品。`
    : '请先上传或选择商品照；白底图会走快通道抠像。';
}

// 删除某一张主体。删光后画布上的主体节点随之消失，发样前会提示先补一张。
function removeSubject(rel) {
  S.subjects = (S.subjects || []).filter(x => x.rel !== rel);
  renderSubject();
  paintSummary();
  renderNodes();
  toast('已移除该主体');
}

// 往主体组里追加一张（上传 / 素材库多选共用）。
function addSubject(item) {
  if (!item || !item.rel) return;
  if ((S.subjects || []).some(x => x.rel === item.rel)) {
    toast('这张已经在主体组里了', 'warn');
    return;
  }
  S.subjects = [...(S.subjects || []), {
    rel: item.rel,
    label: item.label || '商品主体',
    size: item.size || null,
    alpha: item.alpha != null ? item.alpha : true,
  }];
  renderSubject();
  paintSummary();
  renderNodes();
}

/* ---------------- 卖点 ---------------- */
function renderPoints() {
  const c = curCat();
  const preset = c?.points || [];
  // 自定义卖点直接存在 S.sp 里；渲染时接在品类预设后面，
  // 这样输入后立刻变成可点的 chip，不需要另建一套数据。
  const extra = [...S.sp].filter(p => !preset.includes(p));
  const pts = [...preset, ...extra];
  $('#spChips').innerHTML = pts.map(p =>
    `<button class="chip sm" data-p="${esc(p)}" aria-pressed="${S.sp.has(p)}">${esc(p)}</button>`).join('');
  $$('#spChips .chip').forEach(b => b.onclick = () => {
    S.sp.has(b.dataset.p) ? S.sp.delete(b.dataset.p) : S.sp.add(b.dataset.p);
    renderPoints();
    paintSummary();
  });
  $('#spCount').textContent = S.sp.size;
}

function addSellingPoint(raw) {
  const value = String(raw || '').trim().replace(/\s+/g, ' ');
  if (!value) return false;
  S.sp.add(value.slice(0, 24));
  renderPoints();
  paintSummary();
  return true;
}

/* ---------------- 构图 ---------------- */
const slotDef = key => ((S.state || {}).slots || []).find(s => s.key === key) || {};
// 实际生效的画幅：逐构图覆盖优先，否则用构图自带比例。
const slotRatioOf = key => S.slotRatio[key] || slotDef(key).ratio || S.ratio || '1:1';

function renderSlots() {
  const all = (S.state || {}).slots || [];
  const chosen = all.filter(s => S.slots.has(s.key));
  const ratios = (S.state?.ratios || ['1:1', '3:4', '16:9']).slice();
  $('#slotBox').innerHTML = chosen.length ? chosen.map((s, i) => {
    const rel = slotPreset(s) || s.rel || '';
    const ratio = slotRatioOf(s.key);
    // 详情长图是固定 750 宽，不参与常规画幅切换。
    const opts = ratios.includes(s.ratio) ? ratios : [...ratios, s.ratio];
    const fixed = s.key === 'long';
    return `<div class="slot-row" data-s="${esc(s.key)}">
      <span class="slot-row-thumb">${rel
        ? `<img src="${imgUrl(rel)}" alt="${esc(s.label)}">` : '<i>无图</i>'}</span>
      <span class="slot-row-tx">
        <b>${esc(s.label)}</b>
        <small>${String(i + 1).padStart(2, '0')} · ${esc(s.layout || '构图参考')}</small>
      </span>
      <label class="slot-row-ratio">
        <select data-ratio="${esc(s.key)}" ${fixed ? 'disabled' : ''}
          aria-label="${esc(s.label)}的画幅">
          ${opts.map(r => `<option value="${esc(r)}" ${r === ratio ? 'selected' : ''}>${esc(r)}</option>`).join('')}
        </select>
      </label>
      <button class="slot-row-x" data-del="${esc(s.key)}" title="移除这个构图">×</button>
    </div>`;
  }).join('') : `<div class="slot-empty">还没有选构图。点右上角「从库中选」，勾几张就出几张。</div>`;

  $$('#slotBox [data-ratio]').forEach(sel => sel.onchange = e => {
    S.slotRatio[e.target.dataset.ratio] = e.target.value;
    paintSummary();
    renderNodes();
  });
  $$('#slotBox .slot-row-x').forEach(b => b.onclick = () => {
    const k = b.dataset.del;
    S.slots.delete(k);
    delete S.slotRatio[k];
    if (S.activeSlot === k) S.activeSlot = null;
    renderSlots();
    paintSummary();
    renderNodes();
  });
  $('#slotCount').textContent = S.slots.size;
  renderNodes();
}

/* ---------------- 叙事 / 机位 / 光位 ---------------- */
function renderNarratives() {
  const list = (S.state || {}).narratives || [];
  $('#narrBox').innerHTML = list.map(n =>
    `<button class="nar" data-k="${n.key}" aria-pressed="${S.narrative === n.key}">
      <b>${esc(n.label)}</b><small>${esc(n.audience)}</small></button>`).join('');
  $$('#narrBox .nar').forEach(b => b.onclick = () => {
    S.narrative = b.dataset.k;
    renderNarratives();
    paintSummary();
    renderNodes();
  });
}

function renderSelects() {
  renderLibSlots();
}

/* ---------------- 素材库 ---------------- */
const lib = () => S.state?.library || { cameras: [], lights: [], backgrounds: [], slots: [], motifs: [] };
const findIn = (arr, key) => (arr || []).find(x => x.key === key) || {};

function libSlots() {
  const L = lib();
  return [
    { kind: 'camera', label: '机位', key: S.camera, item: findIn(L.cameras, S.camera),
      custom: S.cameraRefs[S.camera], note: '决定拍摄角度' },
    { kind: 'light', label: '光位', key: S.light, item: findIn(L.lights, S.light),
      custom: S.lightRefs[S.light], note: '决定光源方向' },
    { kind: 'bg', label: '背景', key: S.bg, item: findIn(L.backgrounds, S.bg),
      custom: S.bgRefs[S.bg], note: '决定环境与台面' },
    { kind: 'motif', label: '纹样', key: S.motif, item: findIn(L.motifs, S.motif),
      custom: S.motifPath, note: '印在商品表面' },
  ];
}

// 机位 / 光位 / 构图按品类各有一套图；缺图时退回通用图。
const catOf = () => S.cat || 'ceramic';
const camRel = it => (it?.presets || {})[catOf()] || it?.rel || '';
const lightRel = it => (it?.presets || {})[catOf()] || it?.rel || '';
const slotPreset = s => (s?.presets || {})[catOf()] || s?.preset || '';

function renderLibSlots() {
  $('#libSlots').innerHTML = libSlots().map(s => {
    const rel = s.custom || (s.kind === 'camera' ? camRel(s.item)
      : s.kind === 'light' ? lightRel(s.item) : s.item.rel);
    const name = s.key ? (s.item.label || s.key) : '未选择';
    return `<button class="lib-slot" data-kind="${s.kind}" aria-pressed="${!!s.key}">
      <span class="ls-img">${rel ? `<img src="${imgUrl(rel)}" alt="${esc(name)}">` : '<i>＋</i>'}</span>
      <span class="ls-tx"><b>${esc(s.label)}</b><small>${esc(name)}</small></span>
      <span class="ls-arrow">›</span>
    </button>`;
  }).join('');
  $$('#libSlots .lib-slot').forEach(b => b.onclick = () => openPicker(b.dataset.kind));
}

const PICK_META = {
  subject: { title: '选择商品', sub: '预设商品都已抠好透明通道，点一张直接套用' },
  camera: { title: '选择机位', sub: '姿势库的对应物：决定从哪个角度拍商品' },
  light: { title: '选择光位', sub: '决定主光方向、软硬与背景明暗' },
  bg: { title: '选择背景', sub: '环境空镜，可替换，不影响商品像素' },
  motif: { title: '选择纹样', sub: '印在商品表面的花纹，不是背景贴图' },
  slot: { title: '选择构图', sub: '可多选：点一张加一个构图节点，再点一次取消' },
};

function openPicker(kind) {
  S.pickKind = kind;
  const meta = PICK_META[kind] || { title: '选择', sub: '' };
  $('#pickTitle').textContent = meta.title;
  $('#pickSub').textContent = meta.sub;
  const L = lib();
  const tabs = kind === 'bg'
    ? ['全部', ...Object.keys(L.background_groups || {})]
    : kind === 'subject'
    ? ['全部', ...(S.state?.categories || []).map(c => c.label)]
    : [];
  S.pickTab = '全部';
  $('#pickTabs').innerHTML = tabs.map(t =>
    `<button data-tab="${esc(t)}" aria-pressed="${t === '全部'}">${esc(t)}</button>`).join('');
  $$('#pickTabs button').forEach(b => b.onclick = () => {
    S.pickTab = b.dataset.tab;
    $$('#pickTabs button').forEach(x => x.setAttribute('aria-pressed', x === b));
    paintPicker();
  });
  $('#pickUpload').style.display = (kind === 'slot' || kind === 'subject') ? 'none' : '';
  $('#pickClear').style.display = (kind === 'subject' || kind === 'slot') ? 'none' : '';
  paintPicker();
  $('#picker').classList.add('on');
}

function paintPicker() {
  const kind = S.pickKind;
  const L = lib();
  let items = [];
  if (kind === 'subject') {
    const cats = S.state?.categories || [];
    const want = S.pickTab === '全部' ? null
      : (cats.find(c => c.label === S.pickTab) || {}).key;
    cats.forEach(c => {
      if (want && c.key !== want) return;
      (c.subjects || []).forEach(s => items.push({
        key: s.rel, label: s.label, url: imgUrl(s.rel), meta: c.label,
      }));
    });
  }
  else if (kind === 'camera') items = L.cameras;
  else if (kind === 'light') items = L.lights;
  else if (kind === 'motif') items = L.motifs;
  else if (kind === 'slot') items = L.slots;
  else if (kind === 'bg') {
    items = (L.backgrounds || []).filter(b => S.pickTab === '全部' || b.group === S.pickTab);
  }
  const cur = kind === 'subject' ? S.subject
    : kind === 'camera' ? S.camera : kind === 'light' ? S.light
    : kind === 'bg' ? S.bg : kind === 'motif' ? S.motif : null;
  $('#pickGrid').innerHTML = items.map(it => {
    // 主体是多选：已在主体组里的都打勾，点一下加入 / 移除。
    const on = kind === 'subject' ? (S.subjects || []).some(x => x.rel === it.key)
      : kind === 'slot' ? S.slots.has(it.key) : it.key === cur;
    const rel = kind === 'camera' ? camRel(it)
      : kind === 'light' ? lightRel(it)
      : kind === 'slot' ? slotPreset(it) : '';
    const url = rel ? imgUrl(rel) : it.url || '';
    return `<button class="pick-card ${on ? 'on' : ''}" data-k="${esc(it.key)}">
      <span class="pc-img">${url ? `<img src="${url}" alt="${esc(it.label)}" loading="lazy">` : '<i>无图</i>'}</span>
      <span class="pc-tx"><b>${esc(it.label)}</b>
        <small>${esc(it.layout || it.group || (kind === 'camera' ? '机位预设' : kind === 'light' ? '光位预设' : ''))}</small></span>
      ${on ? '<span class="pc-on">✓</span>' : ''}
    </button>`;
  }).join('') || '<div class="pv-empty">这一类还没有预设图</div>';
  $$('#pickGrid .pick-card').forEach(b => b.onclick = () => {
    const k = b.dataset.k;
    if (kind === 'subject') {
      const cat = ((S.state || {}).categories || []).find(c => (c.subjects || []).some(s => s.rel === k));
      // 点一下加入主体组，再点一下移除；切换品类时才整体换掉主体组。
      if (cat && cat.key !== S.cat) { S.cat = cat.key; S.subjects = []; }
      const preset = (curCat()?.subjects || []).find(s => s.rel === k) || {};
      if ((S.subjects || []).some(x => x.rel === k)) {
        removeSubject(k);
      } else {
        // 换品类时已清空主体组，但旧坐标还挂在 n-subject-0 上；
        // 清掉这些位置，否则新主体会继承上一张卡片的位置。
        if (!S.subjects.length) {
          Object.keys(S.nodePos).filter(id => id.startsWith('n-subject-')).forEach(id => delete S.nodePos[id]);
        }
        addSubject({ rel: k, label: preset.label, size: preset.size, alpha: preset.alpha });
      }
      renderCats(); renderSubject();
    }
    else if (kind === 'camera') { S.camera = k; delete S.cameraRefs[k]; }
    else if (kind === 'light') { S.light = k; delete S.lightRefs[k]; }
    else if (kind === 'bg') { S.bg = k; delete S.bgRefs[k]; }
    else if (kind === 'motif') { S.motif = k; S.motifPath = ''; S.motifConfirmed = false; }
    else if (kind === 'slot') {
      if (S.slots.has(k)) {
        S.slots.delete(k);
        if (S.activeSlot === k) S.activeSlot = null;
      } else {
        S.slots.add(k);
        S.activeSlot = k;
      }
    }
    // 构图是多选，点选后留在弹窗里继续勾；其余单选完即关。
    // 主体也是多选（可连续加多张），同样留在弹窗里。
    if (kind !== 'slot' && kind !== 'subject') closePicker();
    else paintPicker();
    renderSlots(); renderLibSlots(); renderSubject(); paintSummary(); renderNodes();
  });
}

function closePicker() { $('#picker').classList.remove('on'); }

/* ---------------- 素材库首屏 ---------------- */
// 一进来先看素材，再进工作台。六类：商品 / 机位 / 光位 / 背景 / 纹样 / 构图。
const LIB_TABS = [
  { id: 'subject', label: '商品' },
  { id: 'camera', label: '机位' },
  { id: 'light', label: '光位' },
  { id: 'bg', label: '背景' },
  { id: 'motif', label: '纹样' },
  { id: 'slot', label: '构图' },
];

let libTab = 'subject';
let libCat = 'all';

function libItems(tab) {
  const L = lib();
  const cat = libCat === 'all' ? S.cat : libCat;
  if (tab === 'camera') {
    return (L.cameras || []).map(c => Object.assign({}, c, {
      url: imgUrl((c.presets || {})[cat] || c.rel),
      meta: (S.state?.categories || []).find(x => x.key === cat)?.label || '',
    }));
  }
  if (tab === 'light') {
    return (L.lights || []).map(l => Object.assign({}, l, {
      url: imgUrl((l.presets || {})[cat] || l.rel),
      meta: (S.state?.categories || []).find(x => x.key === cat)?.label || '',
    }));
  }
  if (tab === 'bg') return L.backgrounds || [];
  if (tab === 'motif') return L.motifs || [];
  if (tab === 'slot') {
    return (L.slots || []).map(s => Object.assign({}, s, {
      url: imgUrl((s.presets || {})[cat] || s.rel),
      meta: (S.state?.categories || []).find(x => x.key === cat)?.label || '',
    }));
  }
  const cats = S.state?.categories || [];
  const out = [];
  cats.forEach(c => {
    if (libCat !== 'all' && c.key !== libCat) return;
    (c.subjects || []).forEach(s => out.push({
      key: s.rel, label: s.label, url: imgUrl(s.rel),
      meta: c.label, cat: c.key,
    }));
  });
  return out;
}

function renderLibrary() {
  // 一级菜单：商品 / 机位 / 光位 / 背景 / 纹样 / 构图
  $('#libTabs').innerHTML = LIB_TABS.map(t =>
    `<button data-t="${t.id}" aria-pressed="${libTab === t.id}">${esc(t.label)}</button>`).join('');
  $$('#libTabs button').forEach(b => b.onclick = () => {
    libTab = b.dataset.t;
    // 机位 / 构图按品类出图，默认跟当前商品品类走，不再给「全部」。
    libCat = ['subject'].includes(b.dataset.t) ? 'all' : S.cat;
    renderLibrary();
  });

  // 二级菜单是品类：商品本身按品类分，机位与构图也各有一套按品类的图。
  const showCats = ['subject', 'camera', 'light', 'slot'].includes(libTab);
  const catBox = $('#libCats');
  catBox.style.display = showCats ? '' : 'none';
  if (showCats) {
    // 「全部」在机位 / 构图下没有意义（一套图只属于一个品类），只在商品下保留。
    const withAll = libTab === 'subject';
    if (!withAll && libCat === 'all') libCat = S.cat;
    catBox.innerHTML = [{ key: 'all', label: '全部' }, ...(S.state?.categories || [])]
      .filter(c => withAll || c.key !== 'all')
      .map(c => `<button class="lib-cat ${libCat === c.key ? 'on' : ''}" data-c="${esc(c.key)}">${esc(c.label)}</button>`)
      .join('');
    $$('#libCats .lib-cat').forEach(b => b.onclick = () => {
      libCat = b.dataset.c;
      renderLibrary();
    });
  }

  const items = libItems(libTab);
  $('#libCount').textContent = items.length + ' 项';
  $('#libGrid').innerHTML = items.map(it => `
    <button class="lib-card" data-k="${esc(it.key)}">
      <span class="lc-img">${it.url ? `<img src="${it.url}" alt="${esc(it.label)}" loading="lazy">` : ''}</span>
      <span class="lc-tx"><b>${esc(it.label)}</b><small>${esc(it.meta || it.group || it.layout || '')}</small></span>
    </button>`).join('') || '<div class="pv-empty">这一类还没有素材</div>';
  $$('#libGrid .lib-card').forEach(b => b.onclick = () => useLibraryItem(libTab, b.dataset.k));
}

// 从素材库点一张卡片 → 套用到工作台对应槽位 → 跳转过去。
function useLibraryItem(tab, key) {
  if (tab === 'subject') {
    const cat = ((S.state || {}).categories || []).find(c => (c.subjects || []).some(s => s.rel === key));
    if (cat) { S.cat = cat.key; S.subject = key; renderCats(); renderSubject(); }
  } else if (tab === 'camera') { S.camera = key; }
  else if (tab === 'light') { S.light = key; }
  else if (tab === 'bg') { S.bg = key; }
  else if (tab === 'motif') { S.motif = key; S.motifPath = ''; S.motifConfirmed = false; }
  else if (tab === 'slot') { S.slots.add(key); S.activeSlot = key; renderSlots(); }
  renderLibSlots();
  paintSummary();
  renderNodes();
  setView('work');
  toast('已套用「' + (LIB_TABS.find(t => t.id === tab)?.label || '') + '」并进入工作台');
}

/* ---------------- 纹样 ---------------- */
function renderMotifs() {
  renderLibSlots();
  renderNodes();
}

/* ---------------- 节点画布 ---------------- */
// 每个节点是一个「参考来源」。连线表示「这些参考一起送进生成」。
// 节点可折叠、可拖动、可删除；删掉的参考不会再进 prompt。
const NODE_DEF = {
  subject: { title: '商品主体', accent: false },
  slot: { title: '构图', accent: false },
  camera: { title: '机位', accent: false },
  light: { title: '光位', accent: false },
  bg: { title: '背景', accent: false },
  motif: { title: '纹样', accent: false },
  ref: { title: '参考图', accent: false },
  output: { title: '成套输出', accent: true },
};

// 画布是无限工作区，节点用像素坐标，数量变多也不会互相压住。
// 卡片宽度固定，图片区按素材原始比例长高：1:1 方卡、3:4 竖卡、16:9 横卡，
// 这样构图节点不会把 16:9 的图裁成方图，背景也不会被拉成竖条。
// 间距 22：1440 宽屏下画布约 696px，正好排 2 列卡片 + 1 列输出（3×200 + 2×22 + 32 = 676）。
const NODE_W = 200, NODE_GAP_X = 22, PAD_X = 16, PAD_Y = 58;
const CARD_PAD = 7;        // 卡片内边距（白卡到图片）
const CARD_INFO_H = 46;    // 底部信息条：标题 + 一行副标题
const CARD_IMG_MAX = 330;  // 竖图上限，超过就裁一点，避免一张 9:16 顶掉整屏
const CARD_IMG_MIN = 92;   // 横图下限，16:9 也留出可辨认的高度
const ROW_GAP_Y = 26;      // 行与行之间的空隙
const WIRE_CORRIDOR = 96;  // 参考列与输出列之间的走线走廊

// 素材原始比例：优先后端读到的真实宽高，退回构图声明的 ratio（如 3:4 / 16:9）。
function ratioFromText(txt) {
  const m = String(txt || '').match(/^\s*(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)\s*$/);
  if (!m) return 0;
  const w = parseFloat(m[1]), h = parseFloat(m[2]);
  return w > 0 && h > 0 ? w / h : 0;
}
function ratioFromSize(size, fallback) {
  if (Array.isArray(size) && size[0] > 0 && size[1] > 0) return size[0] / size[1];
  return fallback || 1;
}

// 这张卡片的图片是什么比例。预设图多是 1:1；构图 3:4 / 16:9 与用户上传图按真实宽高。
function nodeAspect(n) {
  const cat = catOf();
  if (n.kind === 'subject') {
    const it = subjectList().find(s => s.rel === n.subjectRel) || subjectList()[0];
    return ratioFromSize(it?.size, 1);
  }
  if (n.kind === 'slot') {
    const s = ((S.state || {}).slots || []).find(x => x.key === n.slot) || {};
    const it = findIn(lib().slots, n.slot);
    // 卡片形状跟随这一行实际选的画幅，而不是预设图的原始比例；
    // 否则把主图改成 16:9 后，节点仍是一张方图，看不出画幅变化。
    return ratioFromText(slotRatioOf(n.slot)) || ratioFromSize(
      (it.sizes || {})[cat] || it.size || s.size, 1);
  }
  if (n.kind === 'camera' || n.kind === 'light' || n.kind === 'bg') {
    const arr = { camera: lib().cameras, light: lib().lights, bg: lib().backgrounds }[n.kind];
    const key = { camera: S.camera, light: S.light, bg: S.bg }[n.kind];
    const it = findIn(arr, key);
    return ratioFromSize((it.sizes || {})[cat] || it.size, 1);
  }
  if (n.kind === 'motif') return ratioFromSize(findIn(lib().motifs, S.motif).size, 1);
  return 1;
}

// 卡片实际尺寸：宽度固定，高度 = 内边距 + 图片区（按比例）+ 底部信息条。
// 折叠 = 只藏掉底部信息条，图片区保持完整比例，不裁成一条横带。
function nodeSize(n) {
  const imgW = NODE_W - CARD_PAD * 2;
  if (n.kind === 'output') {
    return { w: NODE_W, h: CARD_PAD * 2 + imgW + (S.folded.has(n.id) ? 0 : CARD_INFO_H) };
  }
  // 极端长图 / 宽图收一下，避免一张 9:16 顶掉整屏或 21:9 只剩一条缝。
  const a = Math.max(0.45, Math.min(3.4, nodeAspect(n) || 1));
  const imgH = Math.max(CARD_IMG_MIN, Math.min(CARD_IMG_MAX, imgW / a));
  return { w: NODE_W, h: CARD_PAD * 2 + imgH + (S.folded.has(n.id) ? 0 : CARD_INFO_H) };
}

// 列数跟着画布实际宽度走：宽屏三列，窄屏两列，不产生横向滚动。
function gridCols() {
  const w = $('#board')?.clientWidth || 0;
  // 视图隐藏时宽度为 0，先不算；等切到工作台再用真实宽度排。
  if (w < NODE_W) return 0;
  return Math.max(1, Math.floor((w - PAD_X * 2 + NODE_GAP_X) / (NODE_W + NODE_GAP_X)));
}

// 左侧参考只占前面的列，最后一列留给「成套输出」，所以可用的网格列要减一。
function gridMaxCols() {
  return Math.max(1, gridCols() - 1);
}

// 输出节点固定落在最右一列、垂直居中于已摆放的参考。
function outputSlot(list) {
  const g = gridMaxCols();
  const h = nodeSize({ id: 'n-out', kind: 'output' }).h;
  let top = Infinity, bottom = -Infinity;
  (list || []).forEach(n => {
    if (n.kind === 'output' || !Number.isFinite(n.y)) return;
    top = Math.min(top, n.y);
    bottom = Math.max(bottom, n.y + nodeSize(n).h);
  });
  const y = Number.isFinite(top) ? Math.max(PAD_Y, (top + bottom - h) / 2) : PAD_Y;
  // 输出列与参考列之间留一条走廊（WIRE_CORRIDOR）：连线要从这里弯过去，
  // 紧贴着摆会让曲线退化成一条直线。
  return { x: PAD_X + g * (NODE_W + NODE_GAP_X) + WIRE_CORRIDOR, y };
}

// 「整理」= 左侧按 01、02、03 的顺序铺成规整网格，右侧单独放一个输出。
// 卡片高度随图片比例变化，所以按「逐列累加高度」摆，不能再用固定行距，
// 否则 16:9 的卡片下面会空出一大块、9:16 的卡片会互相压住。
function layoutNodes(list = S.nodes) {
  const cols = gridCols();
  // 画布还没显示（宽度 0）时不排布，等切到工作台再按真实列数落位。
  if (!cols) return;
  const colW = NODE_W + NODE_GAP_X;
  const order = ['subject', 'slot', 'camera', 'light', 'bg', 'motif', 'ref'];
  const rank = k => {
    const i = order.indexOf(k);
    return i < 0 ? order.length : i;
  };
  const refs = list.filter(n => n.kind !== 'output')
    .slice().sort((a, b) => rank(a.kind) - rank(b.kind));
  const outs = list.filter(n => n.kind === 'output');

  // 左侧网格：列数按画布宽度算，但要给输出列留出一列的位置。
  // 依次填满每一行，行高取这一行最高的卡片。
  const gridMax = gridMaxCols();
  let y = PAD_Y;
  for (let i = 0; i < refs.length; i += gridMax) {
    const row = refs.slice(i, i + gridMax);
    const rowH = Math.max(...row.map(n => nodeSize(n).h));
    row.forEach((n, c) => {
      n.x = PAD_X + c * colW;
      n.y = y;
    });
    y += rowH + ROW_GAP_Y;
  }

  // 右侧输出：独占一列，垂直居中于左侧网格。
  const slot = outputSlot(refs);
  outs.forEach((n, i) => {
    n.x = slot.x;
    n.y = slot.y + i * (nodeSize(n).h + ROW_GAP_Y);
  });
}

// 整理 / 拖拽后把坐标写回 nodePos：renderNodes 会从 nodePos 恢复位置，
// 不同步就会出现「点了整理但节点弹回原处」。
function commitNodePos() {
  S.nodes.forEach(n => {
    if (Number.isFinite(n.x) && Number.isFinite(n.y)) {
      S.nodePos[n.id] = { x: Math.round(n.x), y: Math.round(n.y) };
    }
  });
}

// 只在坐标本身失效时兜底（缺坐标 / 非数字）。
// 不再把「两个节点靠得近」或「拖到下方」当成错误：用户可能故意叠放或下移，
// 每次渲染都重排会把刚拖好的位置抹掉。画布尺寸会跟着最靠下的节点长高。
function fixOverlap() {
  placeUnpositioned();
  const bad = S.nodes.some(a => !Number.isFinite(a.x) || !Number.isFinite(a.y));
  if (bad) layoutNodes();
}

// 只给「还没有坐标」的新节点找空位，已摆好的节点一律不动。
// 新卡片直接追加到现有内容最下方，避免高低不一时压住别人的信息条。
function placeUnpositioned() {
  const cols = gridMaxCols();
  if (!gridCols()) return;
  const placed = S.nodes.filter(n => Number.isFinite(n.x) && Number.isFinite(n.y) && n.kind !== 'output');
  let y = PAD_Y;
  placed.forEach(n => { y = Math.max(y, n.y + nodeSize(n).h + ROW_GAP_Y); });
  let cell = 0;
  S.nodes.forEach(n => {
    if (Number.isFinite(n.x) && Number.isFinite(n.y)) return;
    if (n.kind === 'output') {
      const slot = outputSlot(S.nodes.filter(o => o.kind !== 'output' && Number.isFinite(o.y)));
      n.x = slot.x; n.y = slot.y;
      return;
    }
    n.x = PAD_X + (cell % cols) * (NODE_W + NODE_GAP_X);
    n.y = y;
    cell += 1;
    if (cell % cols === 0) y += nodeSize(n).h + ROW_GAP_Y;
  });
}

function slotKeys() {
  return (S.state?.slots || []).filter(s => S.slots.has(s.key)).map(s => s.key);
}

// 节点 = 当前真实生效的参考。面板是唯一数据源：
// 选了才有节点，取消选择节点消失，删节点等于取消选择。
// 送图顺序由后端按固定职责顺序决定（主体 → 构图 → 机位 → 光位 → 背景 → 纹样），
// 画布上只画装饰性连线，不需要用户手动接线。
function syncNodes() {
  const keep = new Map(S.nodes.map(n => [n.id, n]));
  const next = [];
  const put = (id, kind, extra) => {
    const old = keep.get(id);
    next.push(old ? Object.assign(old, extra || {}) : Object.assign({ id, kind }, extra || {}));
  };

  // 商品主体可以有多张：每张一个节点，第 1 张是主商品。
  subjectList().forEach((s, i) => put('n-subject-' + i, 'subject',
    { subjectRel: s.rel, subjectIdx: i }));
  slotKeys().forEach(k => put('n-slot-' + k, 'slot', { slot: k }));
  if (S.camera) put('n-camera', 'camera');
  if (S.light) put('n-light', 'light');
  if (S.bg) put('n-bg', 'bg');
  if (S.motif) put('n-motif', 'motif');
  put('n-out', 'output');

  // 节点坐标单独存：节点会被重建，但位置不能跟着丢。
  next.forEach(n => {
    const p = (S.nodePos || {})[n.id];
    if (Number.isFinite(p?.x) && Number.isFinite(p?.y)) { n.x = p.x; n.y = p.y; }
  });
  // 新节点落到第一个空网格位；已有节点保留用户拖过的位置。
  const cols = gridMaxCols();
  // 画布还没显示（宽度 0，比如首屏在素材库）时不落位：
  // 否则会按 1 列竖着堆，切到工作台后再也不会自动摆正。
  if (!gridCols()) { S.nodes = next; return; }
  // 输出节点不参与网格排队，固定在最右一列居中。
  const refs = next.filter(n => n.kind !== 'output');
  const slot = outputSlot(refs);
  // 新节点（没有坐标的）按顺序落到现有内容下方，避免压住已摆好的卡片。
  let y = PAD_Y;
  next.forEach(n => {
    if (n.kind !== 'output' && Number.isFinite(n.y)) y = Math.max(y, n.y + nodeSize(n).h + ROW_GAP_Y);
  });
  let cell = 0;
  next.forEach(n => {
    if (n.kind === 'output') {
      if (n.x == null) { n.x = slot.x; n.y = slot.y; }
      return;
    }
    if (n.x != null) return;
    n.x = PAD_X + (cell % cols) * (NODE_W + NODE_GAP_X);
    n.y = y;
    cell += 1;
    // 同一行铺满后再换行；换行时把 y 推到这一行最高卡片之下。
    if (cell % cols === 0) y += nodeSize(n).h + ROW_GAP_Y;
  });
  S.nodes = next;
}

// 卡片图片区：只负责图，文字信息统一交给下面的 nodeMeta()。
// 这样布局和 posewear 一致：图在上、标题/副标题在下，角标叠在图上。
function nodeBody(n) {
  if (n.kind === 'subject') {
    const s = subjectList().find(x => x.rel === n.subjectRel);
    return s ? `<img src="${imgUrl(s.rel)}" alt="${esc(s.label)}">` : '<i>已移除</i>';
  }
  if (n.kind === 'slot') {
    const s = ((S.state || {}).slots || []).find(x => x.key === n.slot) || {};
    const rel = slotPreset(s) || findIn(lib().slots, n.slot).rel;
    return rel ? `<img src="${imgUrl(rel)}" alt="${esc(s.label || '')}">` : '<i>无构图预览</i>';
  }
  if (n.kind === 'camera' || n.kind === 'light' || n.kind === 'bg') {
    const L = lib();
    const map = { camera: L.cameras, light: L.lights, bg: L.backgrounds };
    const keyMap = { camera: S.camera, light: S.light, bg: S.bg };
    const custom = { camera: S.cameraRefs, light: S.lightRefs, bg: S.bgRefs };
    if (!keyMap[n.kind]) return '<i>已移除</i>';
    const it = findIn(map[n.kind], keyMap[n.kind]);
    const rel = custom[n.kind][keyMap[n.kind]]
      || (n.kind === 'camera' ? camRel(it) : n.kind === 'light' ? lightRel(it) : it.rel);
    return rel ? `<img src="${imgUrl(rel)}" alt="${esc(it.label || '')}">` : '<i>未选择</i>';
  }
  if (n.kind === 'motif') {
    const it = findIn(lib().motifs, S.motif);
    const rel = S.motifPath || it.rel;
    return rel ? `<img src="${imgUrl(rel)}" alt="${esc(S.motif)}">` : '<i>未选择</i>';
  }
  // 输出卡片：不铺图，用数量做视觉主体。
  return `<div class="n-out-num">${S.slots.size}</div>`;
}

// 卡片副标题：说明这张卡片「是什么、会怎么用」，替代原来压在图上的一行小字。
function nodeMeta(n) {
  if (n.kind === 'subject') {
    const s = subjectList().find(x => x.rel === n.subjectRel);
    if (!s) return '请选择商品';
    return (n.subjectIdx === 0 ? '主商品 · 全图锚定' : '同款 · 其他角度')
      + (s.size ? ' · ' + s.size[0] + '×' + s.size[1] : '');
  }
  if (n.kind === 'slot') {
    const s = ((S.state || {}).slots || []).find(x => x.key === n.slot) || {};
    return [slotRatioOf(n.slot), s.layout].filter(Boolean).join(' · ') || '构图参考';
  }
  if (n.kind === 'camera') {
    const it = findIn(lib().cameras, S.camera);
    return it?.group ? '机位 · ' + it.group : '机位参考';
  }
  if (n.kind === 'light') {
    const it = findIn(lib().lights, S.light);
    return it?.group ? '光位 · ' + it.group : '光位参考';
  }
  if (n.kind === 'bg') {
    const it = findIn(lib().backgrounds, S.bg);
    return it?.group ? '背景 · ' + it.group : '背景空镜';
  }
  if (n.kind === 'motif') return '纹样 · 印在器表';
  return '成套输出 · 点「发样」生成';
}

function renderNodes() {
  syncNodes();
  const colsNow = gridCols();
  if (!colsNow) return;
  // 列数变了也不自动重排：用户拖好的位置必须保留。
  // 只有点「整理」才会调用 layoutNodes()。
  S.cols = colsNow;
  fixOverlap();
  const box = $('#nodes');
  // 无限画布：按最右 / 最下节点撑出内容尺寸，视野由 pan/zoom 控制。
  const cols = Math.max(1, colsNow);
  // 画布高度直接取最靠下卡片的底边（卡片高低不一，不能按行数 × 固定行距算）。
  const contentBottom = Math.max(0, ...S.nodes.map(n => (n.y || 0) + nodeSize(n).h));
  // 宽度同样按最靠右的节点撑开，栏宽收窄时节点不会被挤到画布外。
  const gridW = PAD_X * 2 + cols * NODE_W + (cols - 1) * NODE_GAP_X;
  const needW = Math.max(0, ...S.nodes.map(n => (n.x || 0) + NODE_W + PAD_X));
  // 允许把节点拖到负坐标：无限画布左侧也要留出空白。
  const minX = Math.min(0, ...S.nodes.map(n => n.x || 0));
  const minY = Math.min(0, ...S.nodes.map(n => n.y || 0));
  const shiftX = minX < 0 ? -minX + PAD_X : 0;
  const shiftY = minY < 0 ? -minY + PAD_Y : 0;
  if (shiftX || shiftY) {
    S.nodes.forEach(n => { n.x += shiftX; n.y += shiftY; S.nodePos[n.id] = { x: n.x, y: n.y }; });
    if (shiftX) S.pan.x -= shiftX * (S.zoom || 1);
    if (shiftY) S.pan.y -= shiftY * (S.zoom || 1);
  }
  const cw = Math.max(gridW, needW + shiftX);
  const ch = contentBottom + PAD_Y + 40;
  box.style.width = cw + 'px';
  box.style.height = ch + 'px';
  box.innerHTML = S.nodes.map((n, i) => {
    const def = NODE_DEF[n.kind] || { title: n.kind };
    const slotIdx = n.kind === 'slot'
      ? ((S.state || {}).slots || []).findIndex(s => s.key === n.slot) : -1;
    const title = slotIdx >= 0 ? ((S.state || {}).slots || [])[slotIdx].label : def.title;
    // 构图节点用面板里的构图序号（01…），其它参考节点不编号，避免两套序号打架。
    const no = slotIdx >= 0 ? String(slotIdx + 1).padStart(2, '0') : '';
    const folded = S.folded.has(n.id);
    // 主体节点也能删：等同从左侧主体组移除这一张。
    const removable = n.kind !== 'output';
    // 编辑按钮直接复用左侧素材槽的悬浮选择器，不另做一套改图逻辑。
    const editable = n.kind !== 'output';
    const x = n.x;
    const y = n.y;
    const meta = nodeMeta(n);
    // 图片区高度由素材比例决定，卡片整体高度跟着变；信息条固定在卡片底部。
    // 折叠时只去掉信息条，图片仍是完整比例，不会被裁成一条横带。
    const size = nodeSize(n);
    // 未折叠时卡片高度里还含 46px 信息条，图片区要把这部分扣掉；
    // 折叠时卡片高度已经只剩图片，不能再减。
    const imgH = Math.round(size.h - CARD_PAD * 2 - (folded ? 0 : CARD_INFO_H));
    return `<div class="node ${n.kind === 'output' ? 'out' : ''} ${folded ? 'folded' : ''}"
        data-id="${n.id}" data-kind="${n.kind}"
        style="left:${Math.round(x)}px;top:${Math.round(y)}px;height:${Math.round(size.h)}px">
      <div class="n-shot" style="height:${imgH}px">
        ${nodeBody(n)}
        ${no ? `<span class="n-badge ${n.kind === 'output' ? 'zhu' : ''}">${no}</span>` : ''}
        <div class="n-acts">
          ${editable ? `<button class="n-edit" data-edit="${n.id}" title="更换素材">✎</button>` : ''}
          <button class="n-fold" data-fold="${n.id}" title="${folded ? '展开' : '折叠'}">${folded ? '＋' : '－'}</button>
          ${removable ? `<button class="n-del" data-del="${n.id}" title="删除节点">×</button>` : ''}
        </div>
      </div>
      ${folded ? '' : `<div class="n-info">
        <div class="n-title" title="${esc(title)}">${esc(title)}</div>
        <div class="n-sub">${esc(meta)}</div>
      </div>`}
    </div>`;
  }).join('');
  $$('#nodes .n-fold').forEach(b => b.onclick = e => {
    e.stopPropagation();
    const id = b.dataset.fold;
    S.folded.has(id) ? S.folded.delete(id) : S.folded.add(id);
    renderNodes(); drawWires();
  });
  $$('#nodes .n-edit').forEach(b => b.onclick = e => {
    e.stopPropagation();
    const n = S.nodes.find(x => x.id === b.dataset.edit);
    if (n) openPicker(n.kind);
  });
  $$('#nodes .n-del').forEach(b => b.onclick = e => {
    e.stopPropagation();
    removeNode(b.dataset.del);
  });
  $$('#nodes .node').forEach(el => {
    el.oncontextmenu = e => { e.preventDefault(); removeNode(el.dataset.id); };
  });
  initDrag();
  applyZoom();
  requestAnimationFrame(drawWires);
}

function removeNode(id) {
  const n = S.nodes.find(x => x.id === id);
  if (!n) return;
  if (n.kind === 'output') return toast('输出节点不能删除', 'warn');
  // 主体节点可以直接删：等同从左侧主体组里移除这一张。
  if (n.kind === 'subject') {
    removeSubject(n.subjectRel);
    return;
  }
  // 删节点等于取消这个参考：左侧选项同步取消，节点由 syncNodes 统一移除。
  if (n.kind === 'camera') S.camera = '';
  else if (n.kind === 'light') S.light = '';
  else if (n.kind === 'bg') S.bg = '';
  else if (n.kind === 'motif') { S.motif = ''; S.motifPath = ''; }
  else if (n.kind === 'slot') {
    S.slots.delete(n.slot);
    if (S.activeSlot === n.slot) S.activeSlot = null;
  }
  // 节点消失后，画布上的自动连线由 drawWires 按现存节点重算，无需额外清理。
  renderLibSlots();
  renderSlots();
  paintSummary();
  renderNodes();
  toast('已移除「' + (NODE_DEF[n.kind]?.title || n.kind) + '」，左侧选择已同步取消');
}

const ADD_MENU = [
  { kind: 'subject', label: '商品主体（上传）' },
  { kind: 'camera', label: '机位' },
  { kind: 'light', label: '光位' },
  { kind: 'bg', label: '背景' },
  { kind: 'motif', label: '纹样' },
  { kind: 'slot', label: '构图' },
];

function toggleAddMenu() {
  const m = $('#addMenu');
  if (!m) return;
  const open = !m.classList.contains('on');
  m.innerHTML = ADD_MENU.map(x => `<button data-k="${x.kind}">${x.label}</button>`).join('');
  $$('#addMenu button').forEach(b => b.onclick = () => {
    m.classList.remove('on');
    // 「商品主体（上传）」直接开文件选择框，其余开素材选择器。
    if (b.dataset.k === 'subject') { $('#fileInput').value = ''; $('#fileInput').click(); return; }
    openPicker(b.dataset.k);
  });
  m.classList.toggle('on', open);
}

/* ---------------- 汇总 ---------------- */
function paintSummary() {
  const c = curCat();
  $('#willGen').textContent = S.slots.size;
  const subs = subjectList();
  $('#sumSubject').textContent = subs.length
    ? subs[0].label + (subs.length > 1 ? ' +' + (subs.length - 1) : '')
    : '未选择';
  $('#sumPoints').textContent = S.sp.size ? [...S.sp].join('、') : '未选';
  $('#sumSlots').textContent = S.slots.size ? S.slots.size + ' 张' : '未选';
  $('#sumCamera').textContent = findIn(lib().cameras, S.camera).label || '—';
  $('#sumLight').textContent = findIn(lib().lights, S.light).label || '—';
  $('#sumBg').textContent = findIn(lib().backgrounds, S.bg).label || '未选';
  const mSurface = (S.state?.motif_surface || {})[S.cat];
  $('#sumMotif').textContent = S.motif
    ? S.motif + (mSurface ? ' · 印在' + mSurface.surface : '')
    : '不叠';
  const ratioSet = [...new Set([...S.slots].map(slotRatioOf))];
  $('#sumRatio').textContent = ratioSet.length ? ratioSet.join(' / ') : '—';
  // 纹样会让模型把商品当参考图重绘，所以它本身也算「有图」。
  const hasImg = !!S.subject || !!S.motif || !!S.motifPath || !!S.bgRefs[S.bg]
    || !!S.cameraRefs[S.camera] || !!S.lightRefs[S.light];
  $('#routeHint').textContent = hasImg ? '有图 · 走图生图' : '无图 · 走文生图';
  saveCache();
  drawWires();
  promptSoon();
}

/* ---------------- 提示词预览 ---------------- */
// 用户要能看到「到底发了什么」，并且能改、能恢复。
// 原文永远以后端拼的为准（promptDraft 只存用户改过的版本）。
let promptData = null;

function promptPayload() {
  return {
    category: S.cat, slots: [...S.slots], selling_points: [...S.sp],
    light: S.light, camera: S.camera, ratio: S.ratio, narrative: S.narrative,
    slot_ratios: Object.fromEntries([...S.slots].map(k => [k, slotRatioOf(k)])),
    bg: S.bg, motif_name: S.motif, motif_path: S.motifPath,
    user_prompt: S.userPrompt,
    // 农产品确认后，预览要和真正发出去的一致；否则预览会一直显示「需要确认」。
    motif_confirmed: !!S.motifConfirmed,
    subject_path: S.subject,
    subject_paths: (S.subjects || []).map(x => x.rel),
    slot_refs: S.slotRefs, camera_refs: S.cameraRefs, light_refs: S.lightRefs,
    bg_refs: S.bgRefs, motif_refs: S.motifRefs,
  };
}

async function loadPrompts() {
  try {
    promptData = await api('/api/prompt', promptPayload(), 'POST');
  } catch (e) {
    toast('提示词读取失败：' + e.message, 'err');
    return;
  }
  renderPrompts();
}

// 选择变化后自动刷新预览，但只在面板展开时拉，避免每点一下就发一次请求。
let promptTimer = null;
function promptSoon() {
  if (!$('#promptBox')?.classList.contains('on')) return;
  clearTimeout(promptTimer);
  promptTimer = setTimeout(loadPrompts, 400);
}

function renderPrompts() {
  const box = $('#promptBox');
  if (!box) return;
  const items = promptData?.items || [];
  if (!items.length) {
    box.innerHTML = '<div class="pv-empty">先勾选构图，再看提示词。</div>';
    return;
  }
  // 补充要求会拼到每张提示词末尾；长提示词的可视区只显示前几段，
  // 这里单独亮出来，用户不用滚到底才知道它有没有生效。
  const extra = (S.userPrompt || '').trim();
  const extraHtml = extra
    ? `<div class="pv-extra"><b>补充要求已拼入每张图：</b>${esc(extra.slice(0, 160))}${extra.length > 160 ? '…' : ''}</div>`
    : '';
  box.innerHTML = extraHtml + items.map(it => {
    if (it.error) {
      return `<div class="pv-item"><div class="pv-warn">${esc(it.label)}：${esc(it.error)}</div></div>`;
    }
    const edited = S.promptDraft?.[it.slot];
    // 第一项默认展开：用户点「查看」后应该直接看到图 + 提示词，而不是再点一次。
    // 缩略图不加 loading="lazy"——收起状态下懒加载不会触发，展开时会白框。
    return `<details class="pv-item"${it.slot === items[0].slot ? ' open' : ''}>
      <summary><b>${esc(it.label)}</b><span class="pv-tag">${edited ? '已改' : '原文'}</span></summary>
      ${it.warning ? `<div class="pv-warn">${esc(it.warning)}</div>` : ''}
      ${(it.refs || []).length ? `<div class="pv-refs">${it.refs.map((r, i) =>
        `<figure class="pv-ref" title="${esc(r.role_text || '')}">
           <img src="${esc(r.url)}" alt="${esc(r.label)}">
           <figcaption><i>${i + 1}</i>${esc(r.label)}</figcaption>
         </figure>`).join('')}</div>
        <p class="pv-refhint">这 ${it.refs.length} 张图按编号顺序送进模型，职责见每张的悬停说明。</p>` : ''}
      <textarea data-slot="${esc(it.slot)}" spellcheck="false">${esc(edited || it.prompt)}</textarea>
      <div class="pv-act">
        <button class="mini" data-reset="${esc(it.slot)}">恢复原文</button>
      </div>
    </details>`;
  }).join('');
  $$('#promptBox textarea').forEach(t => {
    t.oninput = () => {
      const slot = t.dataset.slot;
      const origin = items.find(x => x.slot === slot);
      S.promptDraft = S.promptDraft || {};
      if (t.value === (origin?.prompt || '')) delete S.promptDraft[slot];
      else S.promptDraft[slot] = t.value;
      const tag = t.closest('.pv-item')?.querySelector('.pv-tag');
      if (tag) tag.textContent = S.promptDraft[slot] ? '已改' : '原文';
      saveCache();
    };
  });
  $$('#promptBox [data-reset]').forEach(b => b.onclick = e => {
    e.preventDefault();
    const slot = b.dataset.reset;
    if (S.promptDraft) delete S.promptDraft[slot];
    saveCache();
    renderPrompts();
    toast('已恢复这一段原文');
  });
}

/* ---------------- 本地缓存 ---------------- */
// 刷新页面后工作台的选择与最近一单都还在；只存配置，不存密钥。
const CACHE_KEY = 'laiyang.work.v1';
const ORDER_KEY = ['laiyang','last','order','v1'].join('.');
// 撤销只回滚「工作台选择」，不回滚视图和任务进度，否则按一次 Ctrl+Z 会莫名跳页。
const UNDO_MAX = 40;
const undoStack = [];
let lastSnap = '';
let undoing = false;

function workSnapshot() {
  return {
    cat: S.cat, subject: S.subject, subjects: S.subjects || [],
    slots: [...S.slots], sp: [...S.sp],
    motif: S.motif, motifPath: S.motifPath, light: S.light, camera: S.camera,
    bg: S.bg, ratio: S.ratio, slotRatio: S.slotRatio, narrative: S.narrative, sku: S.sku,
    userPrompt: S.userPrompt, slotRefs: S.slotRefs, cameraRefs: S.cameraRefs,
    lightRefs: S.lightRefs, bgRefs: S.bgRefs, motifRefs: S.motifRefs,
    promptDraft: S.promptDraft || {}, motifConfirmed: !!S.motifConfirmed,
  };
}

function saveCache() {
  try {
    const data = workSnapshot();
    const str = JSON.stringify(data);
    // 只有内容真的变了才进撤销栈：renderAll 会重复调用 saveCache，
    // 若不去重，按一次撤销只能退回同一个状态。
    if (!undoing && lastSnap && str !== lastSnap) {
      undoStack.push(lastSnap);
      if (undoStack.length > UNDO_MAX) undoStack.shift();
    }
    lastSnap = str;
    data.view = S.view || 'library';
    data.nodePos = S.nodePos || {};
    data.tidied = !!S.tidied;
    data.zoom = S.zoom || 1;
    data.pan = S.pan || { x: 0, y: 0 };
    localStorage.setItem(CACHE_KEY, JSON.stringify(data));
    const u = $('#btnUndo');
    if (u) u.disabled = !undoStack.length;
  } catch (_) {}
}

// 把一份快照写回工作台。撤销和刷新恢复共用，避免两套逻辑走偏。
function applySnapshot(c, opt = {}) {
  if (!c) return false;
  const cats = ((S.state || {}).categories || []).map(x => x.key);
  if (c.cat && cats.includes(c.cat)) S.cat = c.cat;
  // 主体组：新快照存 subjects，旧快照只有单个 subject，两种都要能恢复。
  if (Array.isArray(c.subjects)) {
    S.subjects = c.subjects.filter(x => x && typeof x.rel === 'string' && x.rel)
      .map(x => ({ rel: x.rel, label: x.label || '', size: x.size || null, alpha: !!x.alpha }));
  } else if (typeof c.subject === 'string') {
    S.subjects = c.subject ? [{ rel: c.subject }] : [];
  }
  // 缓存里的主体可能已被删掉 / 是旧路径；回退到该品类第一个预设主体，
  // 否则刷新后工作台是一张「未选择商品」的空壳。
  if (!S.subjects.length) {
    const first = (curCat()?.subjects || [])[0];
    S.subjects = first ? [{ rel: first.rel }] : [];
  }
  // 刷新恢复时忽略空构图（避免停在「0 张可发」的死状态）；
  // 撤销时必须尊重空构图，否则用户清空后撤不回去。
  if (Array.isArray(c.slots) && (!opt.keepSlotsIfEmpty || c.slots.length)) {
    S.slots = new Set(c.slots);
  }
  if (Array.isArray(c.sp)) S.sp = new Set(c.sp);
  ['motif', 'motifPath', 'light', 'camera', 'bg', 'ratio', 'narrative', 'sku', 'userPrompt']
    .forEach(k => { if (typeof c[k] === 'string') S[k] = c[k]; });
  ['slotRefs', 'cameraRefs', 'lightRefs', 'bgRefs', 'motifRefs']
    .forEach(k => { if (c[k] && typeof c[k] === 'object') S[k] = c[k]; });
  if (c.slotRatio && typeof c.slotRatio === 'object') {
    S.slotRatio = {};
    Object.entries(c.slotRatio).forEach(([k, v]) => {
      if (typeof v === 'string' && v) S.slotRatio[k] = v;
    });
  }
  if (c.promptDraft && typeof c.promptDraft === 'object') S.promptDraft = c.promptDraft;
  if (typeof c.motifConfirmed === 'boolean') S.motifConfirmed = c.motifConfirmed;
  // 画布位置、连线、视野都跟着工作台一起恢复；只恢复合法值。
  if (c.nodePos && typeof c.nodePos === 'object') {
    S.nodePos = {};
    Object.entries(c.nodePos).forEach(([id, p]) => {
      if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) S.nodePos[id] = { x: p.x, y: p.y };
    });
  }
  if (typeof c.tidied === 'boolean') S.tidied = c.tidied;
  if (Number.isFinite(c.zoom)) S.zoom = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, c.zoom));
  if (c.pan && Number.isFinite(c.pan.x) && Number.isFinite(c.pan.y)) {
    S.pan = { x: c.pan.x, y: c.pan.y };
  }
  return true;
}

function loadCache() {
  try {
    const c = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
    if (!c) return false;
    applySnapshot(c, { keepSlotsIfEmpty: true });
    if (typeof c.view === 'string') S.view = c.view;
    return true;
  } catch (_) { return false; }
}

function undoWork() {
  if (!undoStack.length) return toast('没有可撤销的操作', 'warn');
  const prev = JSON.parse(undoStack.pop());
  undoing = true;
  try {
    applySnapshot(prev);
    renderAll();
  } finally {
    undoing = false;
  }
  toast('已撤销上一步');
}

function saveLastOrder(r) {
  // 图片本体可能很大，纯前端模式只记 id；完整记录在 IndexedDB 里。
  try { localStorage.setItem(ORDER_KEY, JSON.stringify({ id: r?.id || '' })); } catch (_) {}
}

function loadLastOrder() {
  try {
    const saved = JSON.parse(localStorage.getItem(ORDER_KEY) || 'null');
    if (!saved) return null;
    if (saved.id && Array.isArray(S.orders)) {
      return S.orders.find(o => o.id === saved.id) || null;
    }
    return saved;
  } catch (_) { return null; }
}

/* ---------------- 出图 ---------------- */
function setJobUI(job) {
  const box = $('#job');
  const pct = job.total ? Math.round((job.done / job.total) * 100) : 0;
  $('#jobBar').style.width = pct + '%';
  $('#jobPct').textContent = pct + '%';
  $('#jobCount').textContent = job.done + ' / ' + job.total;
  $('#jobStep').textContent = job.state === 'error' ? (job.error || '失败') : (job.label || '生成中');
  $('#jobTitle').textContent = job.state === 'done' ? '出图完成'
    : job.state === 'error' ? '出图失败' : '正在出图';
  showJobError(job.state === 'error' ? (job.error || '未知错误') : '');
  $('#jobPill').classList.toggle('done', job.state === 'done');
  // 注意：这里会整体重写 pill 的内容，里面的 #jobPillPct 节点随之重建，
  // 所以不要再单独去取 #jobPillPct 赋值（第二次轮询会拿到 null）。
  $('#jobPill').innerHTML = job.state === 'done'
    ? '已完成 <b>' + pct + '%</b>' : '出图中 <b>' + pct + '%</b>';
  box.classList.add('on');
  box.classList.toggle('done', job.state === 'done');
  box.classList.toggle('min', !!S.jobMin);
  $('#jobPill').classList.toggle('on', !!S.jobMin || job.state === 'done' && S.jobMin);
}

function resetJob() {
  S.jobMin = false;
  const box = $('#job');
  box.classList.remove('on', 'done', 'min');
  $('#jobPill').classList.remove('on');
  $('#jobThumbs').innerHTML = '';
  showJobError('');
}

// 失败原因常常很长（上游 JSON），一行截断没法排查；这里整段给出来并可复制。
function showJobError(msg) {
  const box = $('#jobErr');
  if (!box) return;
  box.classList.toggle('on', !!msg);
  $('#jobErrText').textContent = msg || '';
}

async function pollJob(id) {
  const t0 = Date.now();
  while (S.jobId === id) {
    let job;
    try {
      job = await api('/api/jobs/' + id);
    } catch (e) {
      $('#status').className = 'status err';
      $('#status').textContent = '进度查询失败：' + e.message;
      break;
    }
    setJobUI(job);
    $('#status').textContent = job.state === 'running'
      ? '出图中：' + (job.label || '') + ' · ' + job.done + '/' + job.total
      : job.state === 'done' ? '完成 · ' + ((job.result?.items || []).length) + ' 张'
        : '失败：' + (job.error || '');

    if (job.state === 'done') {
      const r = job.result || {};
      S.order = r;
      renderGallery(r);
      saveLastOrder(r);
      const secs = ((Date.now() - t0) / 1000).toFixed(0);
      $('#status').textContent = '完成 · ' + (r.items || []).length + ' 张 · ' + secs + ' 秒';
      if (r.errors?.length) {
        $('#status').className = 'status err';
        $('#status').textContent += ' · ' + r.errors.length + ' 张失败';
      }
      $('#jobThumbs').innerHTML = (r.items || []).slice(0, 6)
        .map(it => `<img src="${it.url}" alt="${esc(it.label)}">`).join('')
        || '<span>这套没有产出图</span>';
      loadOrders();
      setBusy(false);
      S.jobId = '';
      return;
    }
    if (job.state === 'error') {
      $('#status').className = 'status err';
      $('#status').textContent = '发样失败：' + (job.error || '');
      boxDone(false);
      setBusy(false);
      S.jobId = '';
      return;
    }
    await new Promise(r => setTimeout(r, 1200));
  }
}

function boxDone(ok) {
  const box = $('#job');
  box.classList.add('on');
  box.classList.toggle('done', !!ok);
  $('#jobTitle').textContent = ok ? '出图完成' : '出图失败';
}

async function placeOrder() {
  if (S.busy) return;
  if (!S.subject) return toast('请先选择或上传商品主体', 'err');
  if (!S.slots.size) return toast('请至少选择一个构图', 'err');
  if (S.sp.size < 3) toast('建议选 3–5 个卖点，当前 ' + S.sp.size + ' 个', 'warn');
  // 农产品没有可承印的器表：纹样只能落在包装上，先让用户确认。
  const surface = (S.state?.motif_surface || {})[S.cat];
  if (S.motif && surface && !surface.default && !S.motifConfirmed) {
    const ok = confirm(`「${S.motif}」没有可承印的器表，纹样只能落在${surface.surface}上。\n\n` +
      `${surface.how}\n\n确认按这个方式发样吗？`);
    if (!ok) return toast('已取消：先换个纹样或改文案', 'warn');
    S.motifConfirmed = true;
    // 确认后立刻刷新预览：否则预览仍显示「需确认」，和真正发出去的不一致。
    saveCache();
    promptSoon();
  }
  setBusy(true, '已提交，正在生成');
  resetJob();
  S.jobMin = false;
  $('#job').classList.add('on');
  $('#jobBar').style.width = '0%';
  $('#jobPct').textContent = '0%';
  $('#jobCount').textContent = '0 / ' + S.slots.size;
  $('#jobStep').textContent = '准备中';
  try {
    const { id } = await api('/api/jobs', {
      category: S.cat,
      subject_path: S.subject,
      subject_paths: (S.subjects || []).map(x => x.rel),
      slots: [...S.slots],
      selling_points: [...S.sp],
      light: S.light,
      camera: S.camera,
      ratio: S.ratio,
      slot_ratios: Object.fromEntries([...S.slots].map(k => [k, slotRatioOf(k)])),
      narrative: S.narrative,
      sku: S.sku,
      motif_name: S.motif,
      motif_path: S.motifPath || '',
      motif_confirmed: !!S.motifConfirmed,
      prompt_draft: S.promptDraft || {},
      user_prompt: S.userPrompt,
      provider: S.provider,
      bg: S.bg,
      slot_refs: S.slotRefs,
      camera_refs: S.cameraRefs,
      light_refs: S.lightRefs,
      bg_refs: S.bgRefs,
      motif_refs: S.motifRefs,
    }, 'POST');
    S.jobId = id;
    await pollJob(id);
  } catch (e) {
    $('#status').className = 'status err';
    $('#status').textContent = '提交失败：' + e.message;
    showJobError(e.message);
    boxDone(false);
    setBusy(false);
  }
}

function renderGallery(r) {
  const items = r.items || [];
  if (!items.length) {
    $('#gallery').innerHTML = '<div class="empty"><div><span class="big">空 白</span>这套来样单没有产出图</div></div>';
    return;
  }
  const html = items.map((it, i) => {
    const v = it.verify || {};
    const ok = v.verdict === '可上架';
    return `<article class="shot" data-slot="${esc(it.slot)}">
      <div class="shot-img"><img src="${it.url}" alt="${esc(it.label)}" loading="lazy">
        <span class="stamp ${ok ? 'ok' : 'warn'}">${ok ? '可上架' : '需复核'}</span></div>
      <div class="cap">
        <span class="no">${String(i + 1).padStart(2, '0')}</span>
        <div class="cap-tx"><b>${esc(it.label)}</b><small>${esc(it.name)}</small></div>
        <button class="mini" data-regen="${esc(it.slot)}">重出</button>
      </div>
      <div class="verify">
        ${v.mode === 'lock'
          ? `<span class="${v.max_pixel_diff === 0 ? 'ok' : 'warn'}">像素差 ${v.max_pixel_diff}</span>
             <span class="${v.exact_match_ratio === 1 ? 'ok' : 'warn'}">一致 ${(v.exact_match_ratio * 100).toFixed(1)}%</span>
             <span class="${v.iou == null || v.iou >= 0.98 ? 'ok' : 'warn'}">IoU ${v.iou == null ? '不适用' : v.iou.toFixed(3)}</span>`
          : `<span class="warn">${v.mode === 'i2i' ? '图生图' : '文生图'} · 需人工核对</span>
             <span>主色相似 ${v.color_similarity == null ? '—' : (v.color_similarity * 100).toFixed(0) + '%'}</span>
             <span>参考图 ${(v.refs || []).length} 张</span>`}
        <span>${ratioOf(it)}</span>
      </div>
      ${(v.refs || []).length ? `<div class="refs-used">${v.refs.map(r => `<span>${esc(r.label)}</span>`).join('')}</div>` : ''}
    </article>`;
  }).join('');
  $('#gallery').innerHTML = html;
  $('#galleryMeta').textContent = `${items.length} 张 · ${r.sku || ''} · ${r.narrative_label || ''}`;
  renderSets(r);
  $$('[data-regen]').forEach(b => b.onclick = () => regenerate(b.dataset.regen, b));
}

/* ---------------- 图集：每次发样一组 ---------------- */
// 两种看法：
//   图集 —— 一次发样 = 一个正方形卡片，卡片里堆叠几张缩略图，点开看整组；
//   展开 —— 所有成品平铺，点任意一张先放大，放大层里再下载。
// 图集模式下点组卡片 → 组悬浮窗；组悬浮窗里点图 → 单张放大层。
let lbOrderId = '';
let galleryMode = 'sets';
let zoomItems = [];
let zoomIndex = 0;

function gallerySets() {
  const list = (S.orders || []).slice();
  // 当前这单可能还没进 /api/orders 列表，先补进来，避免刚出完图看不到。
  if (S.order?.id && !list.some(o => o.id === S.order.id)) list.unshift(S.order);
  return list.filter(o => (o.items || []).length);
}

function renderSets(current) {
  const box = $('#gallerySets');
  if (!box) return;
  const sets = gallerySets();
  if (!sets.length) {
    // 空状态要告诉用户下一步做什么，不要留一块白。
    box.innerHTML = `<div class="hist-empty">
      <b>还没有出过图</b>
      <span>回工作台选好主体与构图，点「发样」；每发一次样，这里就多一组方块。</span>
      <button class="tbtn" data-gowork>去工作台</button>
    </div>`;
    box.querySelector('[data-gowork]').onclick = () => setView('work');
    return;
  }
  box.classList.toggle('mode-sets', galleryMode === 'sets');
  box.classList.toggle('mode-all', galleryMode === 'all');

  if (galleryMode === 'all') {
    // 展开：全部成品平铺，点一张先放大，不直接下载。
    const flat = [];
    sets.forEach(o => (o.items || []).forEach(it => flat.push({ ...it, _order: o })));
    box.innerHTML = `<div class="all-grid">
      ${flat.map((it, i) => `<figure class="all-cell" data-flat="${i}">
        <img src="${it.url}" alt="${esc(it.label)}" loading="lazy">
        <figcaption><b>${esc(it.label)}</b><small>${esc(it._order.sku || '')}</small></figcaption>
      </figure>`).join('')}
    </div>`;
    $$('#gallerySets .all-cell').forEach(el => {
      el.onclick = () => openZoom(flat, Number(el.dataset.flat));
    });
    return;
  }

  // 图集：正方形卡片 + 堆叠缩略图。
  box.innerHTML = `<div class="stack-grid">
    ${sets.map((o, si) => {
      const items = o.items || [];
      // 卡片里最多露 3 张做堆叠，其余只报数量，避免小方块塞满。
      const show = items.slice(0, 3);
      return `<button class="stack-card" data-set="${esc(o.id)}" title="查看这一组">
        <span class="sc-stack">
          ${show.map((it, i) => `<img class="sc-img sc-i${i}" src="${it.url}"
              alt="${esc(it.label)}" loading="lazy">`).join('')}
          ${items.length > 1 ? `<span class="sc-count">${items.length}</span>` : ''}
        </span>
        <span class="sc-meta">
          <b>${esc(o.sku || '未命名')}</b>
          <small>${esc((o.time || '').slice(0, 10))} · ${items.length} 张</small>
        </span>
      </button>`;
    }).join('')}
  </div>`;
  $$('#gallerySets .stack-card').forEach(el => {
    el.onclick = () => openSet(el.dataset.set);
  });
}

function openSet(id) {
  const o = gallerySets().find(x => x.id === id);
  if (!o) return;
  lbOrderId = id;
  const items = o.items || [];
  $('#lbTitle').textContent = o.sku || '未命名';
  $('#lbMeta').textContent = `${items.length} 张 · ${o.time || ''} · ${o.narrative_label || o.narrative || ''}`;
  $('#lbGrid').innerHTML = items.map((it, i) => {
    const v = it.verify || {};
    const ok = v.verdict === '可上架';
    return `<figure class="lb-cell">
      <button class="lb-img" data-zoom="${i}" title="点击放大">
        <img src="${it.url}" alt="${esc(it.label)}">
        <span class="stamp ${ok ? 'ok' : 'warn'}">${ok ? '可上架' : '需复核'}</span>
      </button>
      <figcaption>
        <b>${esc(it.label)}</b>
        <small>${esc(it.name || '')}</small>
      </figcaption>
    </figure>`;
  }).join('');
  // 组内点图 → 单张放大（放大层里才有下载按钮）。
  $$('#lbGrid [data-zoom]').forEach(b => {
    b.onclick = () => openZoom(items, Number(b.dataset.zoom));
  });
  const lb = $('#setLightbox');
  lb.classList.add('on');
  lb.setAttribute('aria-hidden', 'false');
  document.body.classList.add('lb-open');
}

/* ---------------- 单张放大 ---------------- */
function openZoom(items, index) {
  if (!items.length) return;
  zoomItems = items;
  zoomIndex = Math.max(0, Math.min(index, items.length - 1));
  paintZoom();
  const zv = $('#imgZoom');
  zv.classList.add('on');
  zv.setAttribute('aria-hidden', 'false');
  document.body.classList.add('lb-open');
}

function paintZoom() {
  const it = zoomItems[zoomIndex];
  if (!it) return;
  $('#zvImg').src = it.url;
  $('#zvImg').alt = it.label || '';
  $('#zvTitle').textContent = it.label || '—';
  const bits = [it.name || '', `${zoomIndex + 1} / ${zoomItems.length}`];
  const v = it.verify || {};
  if (v.verdict) bits.unshift(v.verdict);
  $('#zvMeta').textContent = bits.filter(Boolean).join(' · ');
  const dl = $('#zvDl');
  dl.href = it.url;
  dl.download = it.name || ('image-' + (zoomIndex + 1) + '.jpg');
  $('#zvPrev').disabled = zoomIndex <= 0;
  $('#zvNext').disabled = zoomIndex >= zoomItems.length - 1;
}

function closeZoom() {
  const zv = $('#imgZoom');
  zv.classList.remove('on');
  zv.setAttribute('aria-hidden', 'true');
  if (!$('#setLightbox')?.classList.contains('on')) document.body.classList.remove('lb-open');
}

function stepZoom(delta) {
  const next = zoomIndex + delta;
  if (next < 0 || next >= zoomItems.length) return;
  zoomIndex = next;
  paintZoom();
}

function closeSet() {
  const lb = $('#setLightbox');
  lb.classList.remove('on');
  lb.setAttribute('aria-hidden', 'true');
  lbOrderId = '';
  document.body.classList.remove('lb-open');
}

async function downloadSetZip() {
  if (!lbOrderId) return;
  try {
    const r = await api('/api/export', { id: lbOrderId }, 'POST');
    const a = document.createElement('a');
    a.href = r.url;
    a.download = r.name;
    a.click();
    toast('已打包 ' + r.name);
  } catch (e) {
    toast('打包失败：' + e.message, 'err');
  }
}

async function deleteSet() {
  if (!lbOrderId) return;
  const id = lbOrderId;
  if (!confirm('删除这一组图？只删当前浏览器里的记录，不影响已下载的文件。')) return;
  try {
    await api('/api/order/delete', { id }, 'POST');
    S.orders = (S.orders || []).filter(o => o.id !== id);
    if (S.order?.id === id) S.order = null;
    closeSet();
    renderSets();
    toast('已删除这一组');
  } catch (e) {
    toast('删除失败：' + e.message, 'err');
  }
}

async function regenerate(slot, btn) {
  if (!S.order?.id) return;
  btn.disabled = true;
  btn.textContent = '…';
  try {
    const r = await api('/api/regenerate', { id: S.order.id, slot, provider: S.provider }, 'POST');
    S.order.items = S.order.items.map(it => it.slot === slot ? r.item : it);
    if (S.order.id) {
      const i = S.orders.findIndex(o => o.id === S.order.id);
      if (i >= 0) S.orders[i] = S.order;
    }
    renderGallery(S.order);
    toast('已重出「' + r.item.label + '」');
  } catch (e) {
    toast('重出失败：' + e.message, 'err');
    btn.disabled = false;
    btn.textContent = '重出';
  }
}

async function exportZip() {
  if (!S.order?.id) return toast('先发一次样', 'warn');
  try {
    const r = await api('/api/export', { id: S.order.id }, 'POST');
    const a = document.createElement('a');
    a.href = r.url;
    a.download = r.name;
    a.click();
    toast('已导出 ' + r.name);
  } catch (e) {
    toast('导出失败：' + e.message, 'err');
  }
}

/* ---------------- 历史单：从图集里载入继续改 ---------------- */
function openOrder(id) {
  const o = S.orders.find(x => x.id === id);
  if (!o) return;
  S.order = o;
  S.cat = o.category || S.cat;
  // 新存档带 subject_paths（多主体），旧存档只有 subject_path。
  const saved = Array.isArray(o.subject_paths) && o.subject_paths.length
    ? o.subject_paths : (o.subject_path ? [o.subject_path] : []);
  S.subjects = saved.map(rel => ({ rel }));
  S.slots = new Set(o.slots || []);
  S.slotRatio = (o.slot_ratios && typeof o.slot_ratios === 'object') ? { ...o.slot_ratios } : {};
  S.sp = new Set(o.selling_points || []);
  S.motif = o.motif_name || '';
  S.motifPath = o.motif_path || '';
  S.slotRefs = o.slot_refs || {};
  S.cameraRefs = o.camera_refs || {};
  S.lightRefs = o.light_refs || {};
  S.bgRefs = o.bg_refs || {};
  S.motifRefs = o.motif_refs || {};
  S.bg = o.bg || S.bg;
  S.userPrompt = o.user_prompt || '';
  S.promptDraft = o.prompt_draft || {};
  S.light = o.light || 'natural';
  S.camera = o.camera || 'front';
  S.ratio = o.ratio || '1:1';
  S.narrative = o.narrative || 'standard';
  S.sku = o.sku || S.sku;
  $('#sku').value = S.sku;
  $('#userPrompt').value = S.userPrompt;
  $('#promptCount').textContent = S.userPrompt.length;
  renderCats(); renderSubject(); renderPoints(); renderSlots(); renderNarratives(); renderSelects(); renderMotifs();
  paintSummary();
  renderGallery(o);
  saveLastOrder(o);
  setView('gallery');
  toast('已载入来样单 ' + o.id);
}

/* ---------------- 设置 ---------------- */
// 客户在这里自己填服务商、地址、密钥、模型名。
// 源码模式写本机 config.json；纯前端版由 client-core.js 写浏览器 localStorage。
const PRESETS = [
  { id: 'ark', type: 'ark', label: '豆包 Seedream', desc: '火山方舟 · 文生图 + 图生图',
    base: 'https://ark.cn-beijing.volces.com/api/v3',
    model: 'doubao-seedream-5-0-flash-260915',
    models: ['doubao-seedream-5-0-flash-260915', 'doubao-seedream-4-5-251128', 'doubao-seedream-4-0-250828'] },
  { id: 'gateway', type: 'openai_compat', label: 'OpenAI 兼容', desc: 'GPT Image / 多数中转',
    base: 'https://api.openai.com/v1', model: 'gpt-image-1',
    models: ['gpt-image-1', 'gpt-image-1-mini', 'dall-e-3', 'flux-kontext-pro', 'qwen-image-edit'] },
  { id: 'gemini', type: 'gemini', label: 'Gemini', desc: 'Nano Banana · 多参考图',
    base: 'https://generativelanguage.googleapis.com/v1beta',
    model: 'gemini-2.5-flash-image',
    models: ['gemini-2.5-flash-image', 'gemini-3-pro-image-preview'] },
  { id: 'custom', type: 'custom', label: '自定义服务', desc: '中转站 / 自建网关 / 本地，自选协议',
    base: '', model: '', models: [] },
];

let setCfg = null;
let setPid = 'ark';

function paintProviders() {
  $('#provPick').innerHTML = PRESETS.map(p => `
    <label class="${p.id === setPid ? 'on' : ''}">
      <input type="radio" name="prov" value="${p.id}" ${p.id === setPid ? 'checked' : ''}>
      <span><b>${esc(p.label)}</b><small>${esc(p.desc)}</small></span>
    </label>`).join('');
  $$('#provPick input').forEach(r => r.onchange = () => {
    setPid = r.value;
    applyPreset();
    paintProviders();
  });
}

function applyPreset() {
  const p = PRESETS.find(x => x.id === setPid);
  const cur = (setCfg?.providers || {})[setPid] || {};
  $('#cfgBase').value = cur.base_url || p.base;
  $('#cfgModel').value = cur.model || p.model;
  $('#cfgKey').value = '';
  $('#cfgKey').placeholder = cur.has_key ? '已保存（留空则不修改）' : '粘贴你的密钥';
  $('#cfgModels').innerHTML = (p.models || []).map(m => `<option value="${esc(m)}">`).join('');
  // 代理是每个服务商各自的设置：有的接口本身允许跨域，有的必须转发。
  $('#cfgProxy').checked = !!cur.proxy;
  // 自定义服务：多一层协议选择，raw 协议还要填完整 URL 与请求体模板。
  const isCustom = p.type === 'custom';
  $('#fldProto').style.display = isCustom ? '' : 'none';
  $('#cfgProto').value = cur.protocol || 'openai';
  $('#cfgUrl').value = cur.url || '';
  $('#cfgBody').value = cur.body || '';
  $('#cfgResultPath').value = cur.result_path || 'data.0.b64_json';
  syncCustomFields();
  setMsg('');
}

// 按协议切换可见字段：raw 用 url + body，其它用 base_url + model。
function syncCustomFields() {
  const isCustom = PRESETS.find(x => x.id === setPid)?.type === 'custom';
  if (!isCustom) {
    $('#fldUrl').style.display = 'none';
    $('#fldRaw').style.display = 'none';
    return;
  }
  const proto = $('#cfgProto').value;
  const raw = proto === 'raw';
  $('#fldUrl').style.display = raw ? '' : 'none';
  $('#fldRaw').style.display = raw ? '' : 'none';
  // raw 协议不需要 base_url，避免用户以为两个都要填。
  $('#cfgBase').closest('.fld').style.display = raw ? 'none' : '';
  $('#cfgModel').closest('.fld').style.display = raw ? 'none' : '';
}

function setMsg(text, kind = '') {
  const el = $('#cfgMsg');
  el.textContent = text || '';
  el.className = 'set-msg ' + kind;
}

function paintStaticHint() {
  const note = $('#proxyNote');
  if (!note || !window.LAIYANG_CLIENT?.isStatic) return;
  note.innerHTML = '纯前端版直接由浏览器请求服务商；跨域时开启本机代理。' +
    '抠图、合成、图集缓存都在浏览器内完成，没有后端。' +
    '默认的「离线演示」只做本地拼图，要真实出图请在下方填入你自己的 API。';
}

async function openSettings() {
  try {
    setCfg = await api('/api/config');
  } catch (e) {
    setCfg = { default: 'mock', providers: {} };
  }
  setPid = PRESETS.find(p => p.id === setCfg.default)?.id
    || PRESETS.find(p => setCfg.providers?.[p.id])?.id || 'ark';
  paintProviders();
  applyPreset();
  paintStaticHint();
  $('#modal').classList.add('on');
}

function collectProvider() {
  const p = PRESETS.find(x => x.id === setPid);
  const old = (setCfg?.providers || {})[setPid] || {};
  // 设置接口返回的是脱敏配置：has_key 只是「已保存」标记，绝不能写回，
  // 否则下次加载会以为有密钥而跳过 api_key。
  const item = Object.assign({}, old, {
    type: p.type,
    label: p.label,
    base_url: $('#cfgBase').value.trim(),
    model: $('#cfgModel').value.trim(),
  });
  delete item.has_key;
  if (p.type === 'custom') {
    item.protocol = $('#cfgProto').value;
    if (item.protocol === 'raw') {
      item.url = $('#cfgUrl').value.trim();
      item.body = $('#cfgBody').value.trim();
      item.result_path = $('#cfgResultPath').value.trim() || 'data.0.b64_json';
    } else {
      item.url = '';
      item.body = '';
      delete item.result_path;
      item.response_format = item.protocol === 'ark' ? 'url' : 'b64_json';
    }
  }
  const key = $('#cfgKey').value.trim();
  if (key) item.api_key = key;
  item.proxy = $('#cfgProxy').checked;
  if (p.type === 'ark') {
    item.response_format = 'url';
    item.watermark = false;
  }
  if (p.type === 'openai_compat') {
    item.response_format = 'b64_json';
    item.image_edit_model = item.model;
  }
  return item;
}

async function saveSettings() {
  const item = collectProvider();
  // 自定义 raw 协议只认 url；其它类型必须填 base_url + model。
  const isRaw = item.type === 'custom' && item.protocol === 'raw';
  if (isRaw) {
    if (!item.url) return setMsg('完全自定义协议需要填完整请求 URL', 'err');
    if (!item.body) return setMsg('完全自定义协议需要填请求体模板', 'err');
  } else if (!item.base_url || !item.model) {
    return setMsg('地址和模型名都要填', 'err');
  }
  // 本地 / 自建网关常常不校验密钥；自定义服务允许留空，其它服务商仍然要求填。
  const keyOptional = item.type === 'custom';
  if (!keyOptional && !item.api_key && !(setCfg?.providers?.[setPid] || {}).has_key) {
    return setMsg('还要填 API Key', 'err');
  }
  try {
    await api('/api/config', { default: setPid, providers: { [setPid]: item } }, 'POST');
    setMsg(window.LAIYANG_CLIENT
      ? '已保存到当前浏览器（localStorage）'
      : '已保存到本机 config.json', 'ok');
    toast('配置已保存');
    await loadProviders();
    setTimeout(() => $('#modal').classList.remove('on'), 600);
  } catch (e) {
    setMsg('保存失败：' + e.message, 'err');
  }
}

// 检测本机代理是否在跑：只发 OPTIONS 预检，不碰任何密钥和服务商。
async function checkProxy() {
  const base = 'http://127.0.0.1:8787/api/proxy';
  setMsg('检测代理…');
  try {
    const r = await fetch(base, {
      method: 'OPTIONS',
      headers: { 'Access-Control-Request-Method': 'POST' },
    });
    if (r.status === 204) setMsg('代理可用：127.0.0.1:8787', 'ok');
    else setMsg('代理返回 ' + r.status + '，请检查端口是否被占用', 'err');
  } catch (e) {
    setMsg('代理未启动：先运行 python proxy.py', 'err');
  }
}

async function testConnection() {
  const item = collectProvider();
  const isRaw = item.type === 'custom' && item.protocol === 'raw';
  if (isRaw) {
    if (!item.url) return setMsg('完全自定义协议需要填完整请求 URL', 'err');
  } else if (!item.base_url || !item.model) {
    return setMsg('地址和模型名都要填', 'err');
  }
  if (item.type !== 'custom' && !item.api_key && !(setCfg?.providers?.[setPid] || {}).has_key) {
    return setMsg('还要填 API Key', 'err');
  }
  setMsg('测试中…');
  try {
    const r = await api('/api/test', { provider: item }, 'POST');
    if (r.ok) {
      setMsg(r.message || '连接成功', 'ok');
      if (r.models?.length) {
        $('#cfgModels').innerHTML = r.models.map(m => `<option value="${esc(m)}">`).join('');
      }
    } else {
      setMsg(r.error || '连接失败', 'err');
    }
  } catch (e) {
    setMsg('测试失败：' + e.message, 'err');
  }
}

async function clearKey() {
  if (!confirm(window.LAIYANG_CLIENT
    ? '清除当前浏览器保存的密钥？'
    : '清除这台机器上保存的密钥？')) return;
  try {
    await api('/api/config', { providers: { [setPid]: { api_key: '' } } }, 'POST');
    if (setCfg?.providers?.[setPid]) setCfg.providers[setPid].has_key = false;
    $('#cfgKey').value = '';
    $('#cfgKey').placeholder = '粘贴你的密钥';
    setMsg('密钥已清除', 'ok');
    await loadProviders();
  } catch (e) {
    setMsg('清除失败：' + e.message, 'err');
  }
}

/* ---------------- 视图 ---------------- */
function setView(v) {
  S.view = v;
  saveCache();
  $$('.nav a').forEach(a => a.classList.toggle('on', a.dataset.view === v));
  $$('.view').forEach(el => el.classList.toggle('on', el.id === 'view-' + v));
  // 工作台隐藏时画布宽度为 0，不能排版；切进来后再按真实宽度渲染。
  if (v === 'work') requestAnimationFrame(() => {
    // 首次进工作台（还没摆过）直接按「左网格 + 右输出」分层落位；
    // 摆过就保留用户自己的摆放。
    if (!S.tidied) { layoutNodes(); commitNodePos(); S.tidied = true; saveCache(); }
    renderNodes();
    drawWires();
  });
  if (v === 'library') renderLibrary();
  if (v === 'gallery') renderSets();
  if (v === 'motifs') renderMotifScroll();
  if (v === 'history') renderChronicle();
}

/* ---------------- 编排连线（真·贝塞尔曲线） ---------------- */
// 用户不需要手动接线：选中什么就送什么。连线只是「这些参考会进模型」的可视化。
// 每张卡片各走一条三次贝塞尔：从卡片右缘中部水平甩出，弯向输出卡片左缘中部。
// 生成多条候选曲线（平直 / 上拱 / 下拱 / 绕行），逐条采样检测是否压到别的卡片，
// 取第一条不穿卡的，所以曲线会自己绕开挡路的卡片。
const WIRE_BOW = 30;      // 起终点同高时的最小拱高，保证看起来是弧线而不是直线
const WIRE_CLEAR = 18;    // 曲线与卡片之间至少留的空隙
const WIRE_SAMPLES = 40;  // 采样密度：越高越不容易漏判穿卡
const WIRE_LANE = 14;     // 通道离本行卡片底边的距离

function _boxOf(n) {
  const size = nodeSize(n);
  return { x: n.x, y: n.y, w: size.w, h: size.h };
}

// 三次贝塞尔取点。
function _bez(p0, c1, c2, p3, t) {
  const u = 1 - t;
  const a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
  return [a * p0[0] + b * c1[0] + c * c2[0] + d * p3[0],
          a * p0[1] + b * c1[1] + c * c2[1] + d * p3[1]];
}

// 曲线是否压到卡片：两端各让 2 个采样点，避开起点 / 终点自己的卡片。
function _bezHits(p0, c1, c2, p3, boxes) {
  for (let i = 2; i <= WIRE_SAMPLES - 2; i++) {
    const [x, y] = _bez(p0, c1, c2, p3, i / WIRE_SAMPLES);
    for (const b of boxes) {
      if (x > b.x + 2 && x < b.x + b.w - 2 && y > b.y + 2 && y < b.y + b.h - 2) return true;
    }
  }
  return false;
}

// 曲线压到卡片的程度：采样点落进卡片里就计一次。
// 不要求「绝对不碰」——线本来就在卡片下方，穿过去会被卡片挡住；
// 这里只是挑一条遮挡最少的走向，能绕开就绕开。
function _bezScore(p0, c1, c2, p3, boxes) {
  let hits = 0;
  for (let i = 2; i <= WIRE_SAMPLES - 2; i++) {
    const [x, y] = _bez(p0, c1, c2, p3, i / WIRE_SAMPLES);
    for (const b of boxes) {
      if (x > b.x + 2 && x < b.x + b.w - 2 && y > b.y + 2 && y < b.y + b.h - 2) hits++;
    }
  }
  return hits;
}

// 一张卡片 → 输出：一条独立的三次贝塞尔，不经主干。
// 起点是卡片右缘中部，终点是输出左缘上按卡片纵向位置分配的一个点
// （多张卡片错开接入，线不会挤在同一点）。
// 控制臂保持水平切线，所以出卡是「飞」出去的弧，入输出是水平切入。
function _wireFor(from, to, entryY, others) {
  const x0 = from.x + from.w, y0 = from.y + from.h / 2;
  const x3 = to.x, y3 = entryY;
  const p0 = [x0, y0], p3 = [x3, y3];
  const gapX = Math.max(1, x3 - x0);
  const dx = Math.min(gapX * 0.42, Math.max(26, gapX * 0.36));

  // 候选拱高：0 是自然 S 形，正负值让弧线从卡片上方 / 下方绕过去。
  const bows = [0, 40, -40, 80, -80, 130, -130, 200, -200, 280, -280];
  let best = null, bestScore = Infinity;
  for (const bow of bows) {
    // 拱高按「离起终点较远的一端」施加，避免和相邻卡片打架。
    const c1 = [x0 + dx, y0 - bow * 0.55];
    const c2 = [x3 - dx, y3 - bow * 0.55];
    const score = _bezScore(p0, c1, c2, p3, others) + _overshoot(p0, c1, c2, p3) * 0.6 + Math.abs(bow) / 2600;
    if (score < bestScore) { bestScore = score; best = [p0, c1, c2, p3]; }
    if (bestScore === 0) break;
  }
  return best;
}

// 曲线跑出「起终点纵向范围」的程度：超出去就会先绕一大圈再折回来，
// 看起来像多余的钩子，所以按超出量扣分。
function _overshoot(p0, c1, c2, p3) {
  const lo = Math.min(p0[1], p3[1]), hi = Math.max(p0[1], p3[1]);
  let over = 0;
  for (let i = 1; i < WIRE_SAMPLES; i++) {
    const y = _bez(p0, c1, c2, p3, i / WIRE_SAMPLES)[1];
    if (y < lo) over += lo - y;
    else if (y > hi) over += y - hi;
  }
  return over / WIRE_SAMPLES;
}

function _pathOf([p0, c1, c2, p3]) {
  const n = v => Math.round(v * 10) / 10;
  return `M${n(p0[0])},${n(p0[1])} C${n(c1[0])},${n(c1[1])} ${n(c2[0])},${n(c2[1])} ${n(p3[0])},${n(p3[1])}`;
}

function drawWires() {
  const svg = $('#wire');
  if (!svg || getComputedStyle(svg).display === 'none') return;
  // 窄屏是文档流网格，没有画布坐标系，连线没有意义，直接清空。
  if (innerWidth <= 1100) { svg.innerHTML = ''; return; }
  const nodes = $('#nodes');
  const w = parseFloat(nodes.style.width) || nodes.offsetWidth || 0;
  const h = parseFloat(nodes.style.height) || nodes.offsetHeight || 0;
  svg.style.width = w + 'px';
  svg.style.height = h + 'px';
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  // 连线层和节点层共用同一套 pan / zoom，缩放后线才跟得住。
  svg.style.transform = `translate(${S.pan?.x || 0}px,${S.pan?.y || 0}px) scale(${S.zoom || 1})`;
  const out = S.nodes.find(n => n.kind === 'output');
  if (!out || !Number.isFinite(out.x)) { svg.innerHTML = ''; return; }
  const outBox = _boxOf(out);
  const boxes = S.nodes.filter(n => n.kind !== 'output' && Number.isFinite(n.x)).map(_boxOf);
  if (!boxes.length) { svg.innerHTML = ''; return; }

  // 每张卡片各走一条线，直接汇入输出左缘，不经过主干。
  // 判断顺序：
  //   1) 卡片中心与输出中心水平对齐，且这条水平线上没有别的卡片挡路 → 直线；
  //   2) 否则（纵向错位或有障碍）→ 贝塞尔曲线，自动往上 / 往下绕。
  // 曲线模式下接入点在输出左缘均匀错开，多条线不会挤在同一点。
  const parts = [];
  const outMidY = outBox.y + outBox.h / 2;
  const sorted = boxes.slice().sort((a, b) => (a.y + a.h / 2) - (b.y + b.h / 2));
  const span = outBox.h * 0.72;
  sorted.forEach((b, i) => {
    const x0 = b.x + b.w, y0 = b.y + b.h / 2;
    const x3 = outBox.x;
    const others = boxes.filter(o => o !== b).concat([outBox]);
    // 对齐检查：中心差 8px 内算对齐。
    const aligned = Math.abs(y0 - outMidY) <= 8;
    // 障碍检查：把这条水平线当退化贝塞尔采样，落进任何卡片就算被挡。
    const clear = aligned
      && _bezScore([x0, y0], [x0 + 1, y0], [x3 - 1, y0], [x3, y0], others) === 0;
    parts.push(`<circle class="port" cx="${Math.round(x0)}" cy="${Math.round(y0)}" r="2.4"/>`);
    if (clear) {
      parts.push(`<path d="M${Math.round(x0)},${Math.round(y0)} L${Math.round(x3)},${Math.round(outMidY)}"/>`);
      return;
    }
    // 曲线：按顺序在输出左缘分配接入点。
    const t = sorted.length === 1 ? 0.5 : i / (sorted.length - 1);
    const entryY = outMidY + (t - 0.5) * span;
    parts.push(`<path d="${_pathOf(_wireFor(b, outBox, entryY, others))}"/>`);
  });
  svg.innerHTML = parts.join('');
}

function bind() {
  const on = (sel, fn) => {
    const el = $(sel);
    if (el) el.onclick = fn;
  };
  $('#btnOrder').onclick = placeOrder;
  on('#btnUndo', undoWork);
  on('#btnExport', exportZip);
  on('#btnExport2', exportZip);
  on('#btnSet', openSettings);
  on('#btnSet2', openSettings);
  on('#provPillBox', openSettings);
  on('#btnSaveCfg', saveSettings);
  on('#cfgTest', testConnection);
  on('#cfgProxyPing', checkProxy);
  on('#cfgClear', clearKey);
  on('#cfgEye', () => {
    const i = $('#cfgKey');
    const show = i.type === 'password';
    i.type = show ? 'text' : 'password';
    $('#cfgEye').textContent = show ? '隐藏' : '显示';
  });
  // select 要监听 change，不是 click。
  const protoSel = $('#cfgProto');
  if (protoSel) protoSel.onchange = () => syncCustomFields();
  on('#btnCloseModal', () => $('#modal').classList.remove('on'));
  $('#modal').onclick = e => { if (e.target.id === 'modal') $('#modal').classList.remove('on'); };
  // 图集名可留空：空值时后端用默认前缀命名，不要强行塞一个假 SKU。
  $('#sku').oninput = e => { S.sku = e.target.value.trim(); };
  $('#userPrompt').oninput = e => {
    S.userPrompt = e.target.value;
    $('#promptCount').textContent = e.target.value.length;
    saveCache();
    // 预览面板开着时，输入补充要求也要实时重拼提示词。
    promptSoon();
  };
  // 出图面板：可最小化成右下角小胶囊，不挡住画布。
  on('#jobMin', () => {
    S.jobMin = !S.jobMin;
    $('#job').classList.toggle('min', S.jobMin);
    $('#jobPill').classList.toggle('on', S.jobMin);
  });
  on('#jobPill', () => {
    S.jobMin = false;
    $('#job').classList.remove('min');
    $('#jobPill').classList.remove('on');
  });
  on('#jobClose', () => {
    $('#job').classList.remove('on', 'done', 'min');
    $('#jobPill').classList.remove('on');
  });
  on('#jobOpenGallery', () => {
    // 整页图集在顶部导航；这里直接跳过去，和组方块保持一致。
    setView('gallery');
    $('#job').classList.remove('on', 'done', 'min');
    $('#jobPill').classList.remove('on');
    toast('已跳到图集');
  });
  on('#jobErrCopy', async () => {
    const text = $('#jobErrText').textContent || '';
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      toast('失败原因已复制');
    } catch (_) {
      // 无 HTTPS / 无权限时退化成手动选中，至少能 Ctrl+C。
      const r = document.createRange();
      r.selectNodeContents($('#jobErrText'));
      const sel = getSelection();
      sel.removeAllRanges();
      sel.addRange(r);
      toast('已选中文字，按 Ctrl+C 复制', 'warn');
    }
  });
  bindShortcuts();
  on('#btnUploadAct', () => $('#fileInput').click());
  $('#fileInput').onchange = upload;
  on('#spClear', () => { S.sp.clear(); renderPoints(); paintSummary(); });
  const spInput = $('#spInput');
  const submitPoint = () => {
    if (addSellingPoint(spInput.value)) spInput.value = '';
    spInput.focus();
  };
  on('#spAdd', submitPoint);
  spInput?.addEventListener('keydown', e => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    submitPoint();
  });
  on('#btnPromptView', async () => {
    const box = $('#promptBox');
    const open = !box.classList.contains('on');
    box.classList.toggle('on', open);
    $('#btnPromptView').textContent = open ? '收起' : '查看';
    if (open) await loadPrompts();
  });
  on('#btnFocus', () => {
    document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.();
  });
  on('#btnAddNode', toggleAddMenu);
  on('#btnFoldAll', () => {
    const all = S.nodes.every(n => S.folded.has(n.id));
    S.nodes.forEach(n => all ? S.folded.delete(n.id) : S.folded.add(n.id));
    renderNodes();
  });
  on('#btnTidy', () => {
    // 整理只重排位置，不复活已删除的节点。
    layoutNodes();
    S.tidied = true;
    // 必须写回 nodePos，否则 renderNodes 会从缓存把旧坐标恢复回来。
    commitNodePos();
    renderNodes();
    // 整理只负责摆整齐，不顺手改缩放：用户当前的 100% 视野要保留。
    centerView();
    saveCache();
    toast('已按「素材 → 输出」分层重排 ' + S.nodes.length + ' 个节点');
  });
  on('#btnZoomIn', () => setZoom((S.zoom || 1) + ZOOM_STEP));
  on('#btnZoomOut', () => setZoom((S.zoom || 1) - ZOOM_STEP));
  on('#btnZoomReset', () => setZoom(1));
  on('#btnGoWork', () => setView('work'));
  on('#lbClose', closeSet);
  on('#lbZip', downloadSetZip);
  on('#lbDelete', deleteSet);
  on('#zvClose', closeZoom);
  on('#zvPrev', () => stepZoom(-1));
  on('#zvNext', () => stepZoom(1));
  // 图集 / 展开 切换：只换看法，不改数据。
  $$('#galleryMode button').forEach(b => b.onclick = () => {
    galleryMode = b.dataset.mode === 'all' ? 'all' : 'sets';
    $$('#galleryMode button').forEach(x => x.classList.toggle('on', x === b));
    renderSets();
  });
  // 点遮罩关闭；点面板内部不关。
  $('#setLightbox').onclick = e => { if (e.target.id === 'setLightbox') closeSet(); };
  $('#imgZoom').onclick = e => { if (e.target.id === 'imgZoom') closeZoom(); };
  document.addEventListener('keydown', e => {
    const zoomOn = $('#imgZoom')?.classList.contains('on');
    if (e.key === 'Escape') {
      // 先关放大层，再关组悬浮窗，符合「一层一层退」的直觉。
      if (zoomOn) return closeZoom();
      if ($('#setLightbox')?.classList.contains('on')) closeSet();
    }
    if (!zoomOn) return;
    if (e.key === 'ArrowLeft') stepZoom(-1);
    if (e.key === 'ArrowRight') stepZoom(1);
  });
  on('#pickClose', closePicker);
  on('#pickClear', () => {
    const kind = S.pickKind;
    if (kind === 'camera') S.camera = '';
    else if (kind === 'light') S.light = '';
    else if (kind === 'bg') S.bg = '';
    else if (kind === 'motif') { S.motif = ''; S.motifPath = ''; S.motifConfirmed = false; }
    closePicker();
    renderLibSlots(); renderSlots(); paintSummary(); renderNodes();
    toast('已清除该项，对应节点同步移除');
  });
  $('#picker').onclick = e => { if (e.target.id === 'picker') closePicker(); };
  on('#pickUpload', () => {
    const kind = S.pickKind;
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.onchange = async () => {
      const f = input.files[0];
      if (!f) return;
      const r = await uploadRef(f, kind);
      if (!r) return;
      if (kind === 'camera') S.cameraRefs[S.camera] = r.rel;
      else if (kind === 'light') S.lightRefs[S.light] = r.rel;
      else if (kind === 'bg') S.bgRefs[S.bg] = r.rel;
      else if (kind === 'motif') {
        S.motifPath = r.rel;
        S.motif = '自定义纹样';
        S.motifConfirmed = false;
        renderMotifs();
      }
      closePicker();
      renderLibSlots(); renderNodes(); paintSummary();
      toast('已替换参考图');
    };
    input.click();
  });
  $$('.nav a').forEach(a => a.onclick = e => {
    e.preventDefault();
    setView(a.dataset.view);
  });
  $$('.brand').forEach(a => a.onclick = e => {
    e.preventDefault();
    setView('work');
  });
  $$('.tabs button').forEach(b => b.onclick = () => {
    $$('.tabs button').forEach(x => x.classList.toggle('on', x === b));
    const g = b.dataset.tab === 'gallery';
    if (g) {
      // 工作台里的「图集」页签直接跳整页图集，避免两套图集入口。
      b.classList.remove('on');
      $('.tabs button[data-tab="board"]')?.classList.add('on');
      setView('gallery');
      return;
    }
    $('#board').style.display = '';
    $('#galleryWrap').classList.remove('on');
  });
  on('#btnPickSubject', () => openPicker('subject'));
  on('#btnPickSlot', () => openPicker('slot'));
  initBoardZoom();
  initSplitters();
  window.addEventListener('resize', () => { renderNodes(); applyZoom(); drawWires(); });
}

async function upload(e) {
  const files = [...(e.target.files || [])];
  if (!files.length) return;
  let ok = 0;
  for (const f of files) {
    const b64 = await new Promise(res => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(f); });
    try {
      const r = await api('/api/cutout', { image: b64 }, 'POST');
      addSubject({ rel: r.path, label: f.name.replace(/\.[^.]+$/, '').slice(0, 18), size: r.size, alpha: true });
      ok += 1;
    } catch (err) {
      toast('「' + (f.name || '图片') + '」抠像失败：' + err.message, 'err');
    }
  }
  e.target.value = '';
  if (ok) toast('已加入 ' + ok + ' 张主体');
}

async function uploadMotif(e) {
  const f = e.target.files[0];
  if (!f) return;
  const b64 = await new Promise(res => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(f); });
  try {
    const r = await api('/api/motif', { image: b64 }, 'POST');
    S.motifPath = r.path;
    S.motif = '自定义纹样';
    S.motifConfirmed = false;
    renderMotifs();
    paintSummary();
    toast('纹样已上传，会印到商品表面');
  } catch (err) {
    toast('纹样上传失败：' + err.message, 'err');
  }
}

async function uploadRef(file, kind) {
  const b64 = await new Promise(res => {
    const r = new FileReader();
    r.onload = () => res(r.result);
    r.readAsDataURL(file);
  });
  try {
    return await api('/api/upload', { image: b64, kind }, 'POST');
  } catch (e) {
    toast('上传失败：' + e.message, 'err');
    return null;
  }
}

function initDrag() {
  $$('.node').forEach(el => {
    el.addEventListener('pointerdown', e => startNodeDrag(e, el));
  });
}

// 键盘快捷键：只在非输入态生效，避免把用户正在打的字吞掉。
function bindShortcuts() {
  window.addEventListener('keydown', e => {
    const t = e.target;
    const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA'
      || t.tagName === 'SELECT' || t.isContentEditable);
    const mod = e.ctrlKey || e.metaKey;
    if (!mod) {
      if (e.key === 'Escape') {
        $('#modal').classList.remove('on');
        closePicker();
        $('#addMenu')?.classList.remove('on');
      }
      return;
    }
    if (e.key.toLowerCase() === 'z' && !typing) {
      e.preventDefault();
      undoWork();
    } else if (e.key.toLowerCase() === 's') {
      // 浏览器默认 Ctrl+S 是「保存网页」，这里改成明确反馈：选择已自动保存。
      e.preventDefault();
      saveCache();
      toast('当前选择已保存在本机浏览器');
    }
  });
}

/* ---------------- 拖动吸附 / 对齐参考线 ---------------- */
// 只做「拖动时的视觉吸附」，不改别人的坐标、不自动整理。
// 真正重排只在用户点「整理」时发生。
const SNAP = 6;          // 边缘/中线 6px 内吸附
const GRID_SNAP = 8;     // 与 8px 网格的吸附阈值

function clearGuides() {
  const v = $('#guideV'), h = $('#guideH');
  if (v) v.classList.remove('on');
  if (h) h.classList.remove('on');
}

// 计算吸附：返回吸附后的坐标，以及要对齐的参考线位置（画布坐标）。
function snapNode(id, x, y, w, h) {
  const others = S.nodes.filter(n => n.id !== id).map(n => {
    const el = document.querySelector(`.node[data-id="${n.id}"]`);
    return el ? { x: n.x, y: n.y, w: el.offsetWidth || NODE_W, h: el.offsetHeight || 120 } : null;
  }).filter(Boolean);

  const xCands = [{ at: 0, type: 'edge' }, { at: PAD_X, type: 'edge' }];
  const yCands = [{ at: PAD_Y, type: 'edge' }];
  others.forEach(o => {
    xCands.push({ at: o.x, type: 'edge' }, { at: o.x + o.w, type: 'edge' },
                { at: o.x + o.w / 2, type: 'center' });
    yCands.push({ at: o.y, type: 'edge' }, { at: o.y + o.h, type: 'edge' },
                { at: o.y + o.h / 2, type: 'center' });
  });

  // 自身三条参考边：左/中/右、上/中/下。
  const xs = [x, x + w / 2, x + w];
  const ys = [y, y + h / 2, y + h];
  let bestX = null, bestY = null;
  xs.forEach(v => xCands.forEach(c => {
    const d = Math.abs(v - c.at);
    if (d <= SNAP && (!bestX || d < bestX.d)) bestX = { d, delta: c.at - v, at: c.at };
  }));
  ys.forEach(v => yCands.forEach(c => {
    const d = Math.abs(v - c.at);
    if (d <= SNAP && (!bestY || d < bestY.d)) bestY = { d, delta: c.at - v, at: c.at };
  }));

  let nx = x, ny = y;
  if (bestX) nx = x + bestX.delta;
  else {
    // 没有邻居可对齐时退到 8px 网格，避免像素级毛边。
    const gx = Math.round(x / GRID_SNAP) * GRID_SNAP;
    if (Math.abs(gx - x) <= GRID_SNAP / 2) nx = gx;
  }
  if (bestY) ny = y + bestY.delta;
  else {
    const gy = Math.round(y / GRID_SNAP) * GRID_SNAP;
    if (Math.abs(gy - y) <= GRID_SNAP / 2) ny = gy;
  }

  const v = $('#guideV'), hEl = $('#guideH');
  if (v) {
    if (bestX) { v.style.left = Math.round(bestX.at) + 'px'; v.classList.add('on'); }
    else v.classList.remove('on');
  }
  if (hEl) {
    if (bestY) { hEl.style.top = Math.round(bestY.at) + 'px'; hEl.classList.add('on'); }
    else hEl.classList.remove('on');
  }
  return { x: nx, y: ny };
}

/* ---------------- 画布缩放 / 平移 ---------------- */
// 画布默认 100%，Ctrl+滚轮缩放 40%–160%；空白处按住拖动可平移（抓取手型）。
const ZOOM_MIN = 0.4, ZOOM_MAX = 1.6, ZOOM_STEP = 0.1;

function setZoom(z, anchor) {
  const board = $('#board');
  const layer = $('#zoomLayer');
  if (!board || !layer) return;
  const next = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, z));
  const prev = S.zoom || 1;
  if (Math.abs(next - prev) < 0.001) return;
  // 以鼠标位置为锚点缩放，视野不会突然跳到左上角。
  const r = board.getBoundingClientRect();
  const rx = anchor ? anchor.x : r.width / 2;
  const ry = anchor ? anchor.y : r.height / 2;
  // 屏幕点换算到画布坐标：canvas = (screen - pan) / zoom。
  const cx = (rx - (S.pan?.x || 0)) / prev;
  const cy = (ry - (S.pan?.y || 0)) / prev;
  S.zoom = next;
  // 缩放后把同一个画布点重新对齐到鼠标位置。
  S.pan = { x: rx - cx * next, y: ry - cy * next };
  applyZoom();
  drawWires();
  saveCache();
}

function applyZoom() {
  const layer = $('#zoomLayer');
  const svg = $('#wire');
  const nodes = $('#nodes');
  if (!layer || !nodes) return;
  // 窄屏是上下堆叠的静态网格，缩放层会把页面撑出横向滚动，直接关掉。
  if (innerWidth <= 1100) {
    layer.style.transform = '';
    if (svg) svg.style.transform = '';
    return;
  }
  const z = S.zoom || 1;
  // 用 style 上写死的画布尺寸，别读 offsetWidth：节点是绝对定位，
  // 缩放后父级量出来的宽度会缩水，越缩越小。
  const w = parseFloat(nodes.style.width) || nodes.offsetWidth || 0;
  const h = parseFloat(nodes.style.height) || nodes.offsetHeight || 0;
  layer.style.width = w + 'px';
  layer.style.height = h + 'px';
  const px = S.pan?.x || 0, py = S.pan?.y || 0;
  layer.style.transform = `translate(${px}px,${py}px) scale(${z})`;
  if (svg) svg.style.transform = `translate(${px}px,${py}px) scale(${z})`;
  const btn = $('#btnZoomReset');
  if (btn) btn.textContent = Math.round(z * 100) + '%';
}

// 只把视野平移到内容左上角，不改缩放。整理后用它回到「看得见内容」的状态，
// 同时保留用户当前的 100% / 手动缩放。
function centerView() {
  const board = $('#board');
  if (!board || innerWidth <= 1100) return;
  const list = S.nodes.filter(n => Number.isFinite(n.x) && Number.isFinite(n.y));
  if (!list.length) return;
  const minX = Math.min(...list.map(n => n.x));
  const minY = Math.min(...list.map(n => n.y));
  const z = S.zoom || 1;
  const pad = 24;
  S.pan = { x: pad - minX * z, y: pad - minY * z };
  applyZoom();
  drawWires();
  saveCache();
}

// 把全部节点放回可视区：双击空白 / 首次进工作台时用，避免节点在视野外找不到。
function fitView() {
  const board = $('#board');
  const nodes = $('#nodes');
  if (!board || !nodes || innerWidth <= 1100) return;
  const list = S.nodes.filter(n => Number.isFinite(n.x) && Number.isFinite(n.y));
  if (!list.length) return;
  const minX = Math.min(...list.map(n => n.x));
  const minY = Math.min(...list.map(n => n.y));
  const maxX = Math.max(...list.map(n => n.x + NODE_W));
  const maxY = Math.max(...list.map(n => n.y + nodeSize(n).h));
  const pad = 40;
  const bw = board.clientWidth, bh = board.clientHeight;
  const z = Math.max(ZOOM_MIN, Math.min(1, (bw - pad * 2) / Math.max(1, maxX - minX),
    (bh - pad * 2) / Math.max(1, maxY - minY)));
  S.zoom = z;
  // 内容居中；节点少于半屏时贴左上，避免大片空白。
  S.pan = {
    x: Math.min(pad, (bw - (maxX - minX) * z) / 2) - minX * z,
    y: Math.min(pad, (bh - (maxY - minY) * z) / 2) - minY * z,
  };
  applyZoom();
  drawWires();
  saveCache();
}

function initBoardZoom() {
  const board = $('#board');
  if (!board) return;
  // 滚轮直接缩放（不用按 Ctrl）：触控板和鼠标都能用。
  board.addEventListener('wheel', e => {
    // 任务卡 / 下拉菜单内部滚动时不抢事件。
    if (e.target.closest('.job')) return;
    e.preventDefault();
    const r = board.getBoundingClientRect();
    // 触控板双指捏合会带 ctrlKey；鼠标滚轮则按 delta 大小连续缩放。
    const factor = e.ctrlKey ? Math.exp(-e.deltaY * 0.01) : Math.exp(-e.deltaY * 0.0015);
    setZoom((S.zoom || 1) * factor, { x: e.clientX - r.left, y: e.clientY - r.top });
  }, { passive: false });

  // 空白处拖动 / 中键 / 空格+拖动 = 平移画布；节点和工具栏上的按下不参与。
  board.addEventListener('pointerdown', e => {
    // 点在连线上时不启动平移，否则一次点击会被当成「拖 0 像素」，
    // 松手后还会把刚选中的线取消。
    if (e.target.closest?.('svg.wire')) return;
    const onBlank = !e.target.closest('.node,.board-tools,.job,.job-pill,button,a,input,textarea,select');
    const spacePan = !!S.spaceDown;
    if (!(e.button === 1 || (e.button === 0 && (onBlank || spacePan)))) return;
    e.preventDefault();
    const sx = e.clientX, sy = e.clientY;
    const p0 = { x: S.pan?.x || 0, y: S.pan?.y || 0 };
    board.classList.add('panning');
    const move = ev => {
      S.pan = { x: p0.x + (ev.clientX - sx), y: p0.y + (ev.clientY - sy) };
      applyZoom();
      drawWires();
    };
    const up = () => {
      board.classList.remove('panning');
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      saveCache();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  });
  // 双击空白：把全部节点拉回视野，和「整理」的收尾一致。
  board.addEventListener('dblclick', e => {
    if (e.target.closest?.('.node,.board-tools,.job,button,a,input,textarea,select')) return;
    fitView();
  });

  // 空格按住 = 临时抓手；只影响画布，不干扰输入框。
  window.addEventListener('keydown', e => {
    if (e.code !== 'Space' || e.repeat) return;
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    S.spaceDown = true;
    board.classList.add('space');
    e.preventDefault();
  });
  window.addEventListener('keyup', e => {
    if (e.code !== 'Space') return;
    S.spaceDown = false;
    board.classList.remove('space');
  });
}

/* ---------------- 左右栏宽度 ---------------- */
// 宽度存 localStorage，刷新后保持；双击分隔条复位。
const RAIL_KEY = ['laiyang', 'rails', 'v1'].join('.');
const RAIL_DEFAULT = { left: 330, right: 300 };

function applyRailWidths() {
  const w = S.rails || RAIL_DEFAULT;
  const stage = $('#stage');
  if (!stage) return;
  stage.style.setProperty('--rail-l', w.left + 'px');
  stage.style.setProperty('--rail-r', w.right + 'px');
  const r = $('#stage .rail.right');
  if (r) r.style.width = '';
  // 栏宽变了，画布列数跟着变，需要重排节点。
  if (S.state) renderNodes();
}

function loadRailWidths() {
  try {
    const v = JSON.parse(localStorage.getItem(RAIL_KEY) || 'null');
    if (v && v.left > 200 && v.right > 200) S.rails = v;
  } catch (_) {}
}

function saveRailWidths() {
  try { localStorage.setItem(RAIL_KEY, JSON.stringify(S.rails || RAIL_DEFAULT)); } catch (_) {}
}

function initSplitters() {
  $$('.splitter').forEach(sp => {
    sp.addEventListener('pointerdown', e => {
      if (innerWidth <= 1100) return;
      e.preventDefault();
      const stage = $('#stage');
      const side = sp.dataset.split;
      const r = stage.getBoundingClientRect();
      const w0 = (S.rails || RAIL_DEFAULT)[side];
      const x0 = e.clientX;
      sp.classList.add('on');
      stage.classList.add('resizing');
      sp.setPointerCapture(e.pointerId);
      const move = ev => {
        const dx = side === 'left' ? ev.clientX - x0 : x0 - ev.clientX;
        const next = Math.max(220, Math.min(560, w0 + dx));
        S.rails = Object.assign({}, S.rails || RAIL_DEFAULT, { [side]: Math.round(next) });
        applyRailWidths();
      };
      const up = () => {
        sp.classList.remove('on');
        stage.classList.remove('resizing');
        try { sp.releasePointerCapture(e.pointerId); } catch (_) {}
        sp.removeEventListener('pointermove', move);
        sp.removeEventListener('pointerup', up);
        saveRailWidths();
        renderNodes();
        drawWires();
      };
      sp.addEventListener('pointermove', move);
      sp.addEventListener('pointerup', up);
    });
    sp.addEventListener('dblclick', () => {
      S.rails = Object.assign({}, RAIL_DEFAULT);
      applyRailWidths();
      saveRailWidths();
      drawWires();
    });
  });
}

// 节点拖拽：监听挂在 window 上，指针滑出节点（尤其滑到图片上）也不会中断。
function startNodeDrag(e, el) {
  if (innerWidth <= 1100) return;
  if (e.button !== 0) return;
  // 按住空格时画布进入抓手模式，指针落在节点上也应该平移画布，
  // 否则同一次拖动会同时移动节点和画布。
  if (S.spaceDown) return;
  if (e.target.closest('button,textarea,input,select,.chip,a')) return;
  e.preventDefault();
  const z = S.zoom || 1;
  // 屏幕位移换算回画布坐标，缩放后拖动才不会「跟手但跑偏」。
  const node = S.nodes.find(n => n.id === el.dataset.id);
  const startX = node ? node.x : 0, startY = node ? node.y : 0;
  let moved = false;
  el.classList.add('dragging');
  document.body.classList.add('node-dragging');

  const move = ev => {
    if (Math.abs(ev.clientX - e.clientX) > 2 || Math.abs(ev.clientY - e.clientY) > 2) moved = true;
    // 不夹在画布内：无限画布允许拖到任意方向，内容尺寸会自动跟着长。
    const rawX = startX + (ev.clientX - e.clientX) / z;
    const rawY = startY + (ev.clientY - e.clientY) / z;
    // 吸附只影响当前拖动的这个节点，别的节点保持原位。
    const snapped = moved
      ? snapNode(el.dataset.id, rawX, rawY, el.offsetWidth || NODE_W, el.offsetHeight || 120)
      : { x: rawX, y: rawY };
    el.style.left = Math.round(snapped.x) + 'px';
    el.style.top = Math.round(snapped.y) + 'px';
    if (node) { node.x = Math.round(snapped.x); node.y = Math.round(snapped.y); }
    if (node) S.nodePos[node.id] = { x: node.x, y: node.y };
    drawWires();
  };
  const up = () => {
    el.classList.remove('dragging');
    document.body.classList.remove('node-dragging');
    clearGuides();
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', up);
    if (moved) {
      saveCache();
      // 拖出原内容边界时，重新渲染会把画布尺寸撑大。
      renderNodes();
    }
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
}

function renderAll() {
  renderCats();
  renderSubject();
  renderPoints();
  renderSlots();
  renderLibSlots();
  renderNarratives();
  renderSelects();
  $('#sku').value = S.sku;
  $('#userPrompt').value = S.userPrompt || '';
  $('#promptCount').textContent = (S.userPrompt || '').length;
  paintSummary();
  renderNodes();
  requestAnimationFrame(drawWires);
}

// 刷新后把上一单的成品恢复出来：工作台不空，图集页也能看到历史。
function restoreLastOrder() {
  const last = loadLastOrder() || (S.orders || [])[0];
  if (!last || !(last.items || []).length) return;
  S.order = last;
  renderGallery(last);
  $('#status').textContent = '已恢复上次成果 · ' + (last.items || []).length + ' 张';
}


/* ---------------- 母题库 · 岭南纹样志 ---------------- */
// 每个母题配一张真实生成的纹样图（assets/presets/motif-*.png），
// 文字按「出处 / 寓意 / 落笔」三段写，读起来像一页图录而不是产品卡。
const MOTIF_TEXT = {
  '荔枝': {
    seal: '荔', virtue: '丰饶', source: '岭南盛夏 · 广彩常见',
    text: '荔枝是岭南盛夏的果实，谐音「利」。在广彩盘心与侨批花边上，它常与枝叶同框，取生意顺遂、家族繁盛之意。',
    brush: '落笔宜疏：果取朱红，叶用石绿，留白处让器物自己说话。',
  },
  '佛手': {
    seal: '佛', virtue: '吉祥', source: '外销瓷 · 清中期',
    text: '佛手柑形似合掌，取「福寿」之意。外销瓷上常与寿桃、石榴同框，是送给长辈与主顾的稳妥选择。',
    brush: '形取其意，不必写实；一枚佛手，抵得上一句贺词。',
  },
  '荷莲': {
    seal: '荷', virtue: '清雅', source: '文人瓷 · 茶器',
    text: '出淤泥而不染，是文人瓷与茶器最常用的品格隐喻。适合克制的浅色叙事，也适合不想把话说满的商品。',
    brush: '墨分五色，荷只取一色；留白比花瓣更重要。',
  },
  '石榴': {
    seal: '石', virtue: '和合', source: '广彩 · 婚庆礼赠',
    text: '多籽，寓意多子多福。广彩常以「榴开百子」入画，适合婚庆与家族礼赠这类讲究彩头的场合。',
    brush: '开口处最见功夫：露籽而不俗，才叫喜气。',
  },
  '蝴蝶飞鸟': {
    seal: '蝶', virtue: '自由', source: '外销瓷 · 十三行时期',
    text: '外销瓷上的西洋蝶纹，是十三行时期中西纹样融合的直接证据。中国工匠照着西洋图册落笔，画出了自己的蝴蝶。',
    brush: '翅上的斑点可以洋，飞势要中国。',
  },
  '金线织法': {
    seal: '金', virtue: '工艺', source: '广彩 · 织金',
    text: '广彩「织金」把金彩织进画面，是它区别于其他彩瓷的核心工艺标识。金不是装饰，是身价的证明。',
    brush: '金线宜少不宜多；一线压住全局，多则俗。',
  },
  '满洲窗格': {
    seal: '窗', virtue: '秩序', source: '岭南骑楼 · 彩色玻璃',
    text: '岭南骑楼的彩色玻璃窗格，几何秩序强，光透进来会在地面留下色块。适合做背景分割与版式骨架。',
    brush: '格眼要正，色要旧；新玻璃做不出老骑楼的光。',
  },
  '侨批印章': {
    seal: '批', virtue: '信用', source: '侨批 · 商号票据',
    text: '侨批是汇款与家书合一的凭证，朱红印章盖下去，代表「钱到、话到、信用到」。在没有合同的年代，一枚章就是一份承诺。',
    brush: '印要正，边要残；太完整的印章，反而像假的。',
  },
};

function motifArt(name) {
  const L = lib();
  const it = (L.motifs || []).find(m => m.key === name);
  return it && it.rel ? imgUrl(it.rel) : '';
}

function renderMotifScroll() {
  const box = $('#motifScroll');
  if (!box) return;
  const names = Object.keys(MOTIF_TEXT);
  box.innerHTML = names.map((name, i) => {
    const m = MOTIF_TEXT[name];
    const art = motifArt(name);
    return `<article class="m-card" data-motif="${esc(name)}">
      <div class="m-art">
        ${art ? `<img src="${art}" alt="${esc(name)}纹样" loading="lazy">` : '<i>暂无图</i>'}
        <span class="m-no">${String(i + 1).padStart(2, '0')}</span>
        <span class="m-virtue">${esc(m.virtue)}</span>
      </div>
      <div class="m-body">
        <div class="m-title">
          <span class="m-seal">${esc(m.seal)}</span>
          <div><h3>${esc(name)}</h3><small>${esc(m.source)}</small></div>
        </div>
        <p class="m-text">${esc(m.text)}</p>
        <p class="m-brush"><span>落笔</span>${esc(m.brush)}</p>
        <button class="m-use" data-use="${esc(name)}">取此纹样 →</button>
      </div>
    </article>`;
  }).join('');
  $$('#motifScroll [data-use]').forEach(b => b.onclick = () => {
    S.motif = b.dataset.use;
    S.motifPath = '';
    renderMotifs(); paintSummary(); saveCache();
    setView('work');
    toast('已取「' + b.dataset.use + '」入工作台');
  });
}

/* ---------------- 三百年 · 来样编年 ---------------- */
// 编年条目写在 HTML 里（截图与搜索都能直接读到），
// 这里只负责进入视图时播一次淡入，让长页面有「翻卷」的节奏。
function renderChronicle() {
  const items = $$('#view-history .ch-item');
  items.forEach((el, i) => {
    el.style.setProperty('--i', i);
    el.classList.remove('in');
  });
  requestAnimationFrame(() => items.forEach(el => el.classList.add('in')));
}

boot();
