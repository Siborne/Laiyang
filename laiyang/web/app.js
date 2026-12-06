/* 来样 LAIYANG · 递样台前端
 * 单文件原生 JS，无构建。所有控件都接真实接口；没有后端能力时明确显示「未配置」。
 */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const api = async (path, body, method = 'GET') => {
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
  subject: null,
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
  slotRefs: {},
  cameraRefs: {},
  lightRefs: {},
  bgRefs: {},
  motifRefs: {},
  narrative: 'standard',
  provider: '',
  sku: 'LAIYANG-001',
  order: null,
  orders: [],
  zoom: 1,
  rails: { left: 330, right: 300 },
  // 用户自己上传的参考图：不进左侧面板，只在画布上作为节点存在。
  extraRefs: [],
  batch: Array(10).fill(''),
  batchOver: {},
  batchJob: null,
  batchResult: null,
  batchBusy: false,
  busy: false,
  shelf: false,
  nodes: [],
  folded: new Set(),
  pickKind: '',
  jobId: '',
  jobTimer: null,
  jobMin: false,
};

const CAT_ICON = { ceramic: '瓷', apparel: '衣', tea: '茶', craft: '文', produce: '果' };
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const curCat = () => ((S.state || {}).categories || []).find(c => c.key === S.cat);
const curSubject = () => (curCat()?.subjects || []).find(s => s.rel === S.subject) || null;
const ratioOf = it => it.size[0] + '×' + it.size[1];
const imgUrl = rel => '/api/img?p=' + encodeURIComponent(rel);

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
  S.slots = new Set(S.state.default_slots || []);
  S.provider = S.state.default_provider || 'mock';
  loadRailWidths();
  loadBatch();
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
  // 有缓存就回到上次的视图，避免加载慢时把用户刚点开的工作台又切回素材库。
  setView(S.view || 'library');
}

async function loadProviders() {
  try {
    const pv = await api('/api/providers');
    const sel = $('#provider');
    sel.innerHTML = (pv.items || []).map(p =>
      `<option value="${esc(p.name)}" ${p.name === pv.default ? 'selected' : ''}>${esc(p.label)}${p.ready ? '' : '（未配置）'}</option>`
    ).join('');
    S.provider = pv.default;
    const cur = (pv.items || []).find(p => p.name === pv.default);
    $('#provPill').textContent = cur ? cur.label : '未配置';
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
    renderOrders();
  if (S.order) renderHistory(S.order);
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
  if (key === S.cat) return;
  S.cat = key;
  const c = curCat();
  if (!c) return;
  const subj = (c.subjects || [])[0];
  S.subject = subj ? subj.rel : null;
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
  auditSoon();
}

function renderSubject() {
  const subj = curSubject();
  $('#subjectName').textContent = subj ? subj.label : '未选择主体';
  $('#subjectMeta').textContent = subj ? (subj.alpha ? '透明通道已锁定 · 原始像素' : '无透明通道 · 不能发样') : '请上传商品照';
  $('#thumb').src = subj ? imgUrl(subj.rel) : '';
  $('#thumb').classList.toggle('empty', !subj);
  $('#subjectSize').textContent = subj ? subj.size[0] + '×' + subj.size[1] : '—';
  $('#cutHint').textContent = subj
    ? '主体作为第 1 张参考图送进模型，纹样与背景都由模型重画。'
    : '请先上传一张商品照；白底图会走快通道抠像。';
}

/* ---------------- 卖点 ---------------- */
function renderPoints() {
  const c = curCat();
  const pts = c?.points || [];
  $('#spChips').innerHTML = pts.map(p =>
    `<button class="chip sm" data-p="${esc(p)}" aria-pressed="${S.sp.has(p)}">${esc(p)}</button>`).join('');
  $$('#spChips .chip').forEach(b => b.onclick = () => {
    S.sp.has(b.dataset.p) ? S.sp.delete(b.dataset.p) : S.sp.add(b.dataset.p);
    renderPoints();
    paintSummary();
    auditSoon();
  });
  $('#spCount').textContent = S.sp.size;
}

/* ---------------- 构图 ---------------- */
function renderSlots() {
  const slots = (S.state || {}).slots || [];
  $('#slotBox').innerHTML = slots.map((s, i) => {
    const on = S.slots.has(s.key);
    return `<button class="slot" data-s="${s.key}" aria-pressed="${on}">
      <span class="slot-no">${String(i + 1).padStart(2, '0')}</span>
      <b>${esc(s.label)}</b>
      <small>${esc(s.ratio)}</small>
      <span class="slot-check">✓</span>
    </button>`;
  }).join('');
  $$('#slotBox .slot').forEach(b => b.onclick = () => {
    const k = b.dataset.s;
    S.slots.has(k) ? S.slots.delete(k) : S.slots.add(k);
    S.activeSlot = k;
    renderSlots();
    paintSummary();
    auditSoon();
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
  $('#ratio').innerHTML = (S.state.ratios || ['1:1']).map(r =>
    `<option value="${r}" ${r === S.ratio ? 'selected' : ''}>${r}${r === '1:1' ? ' 方图' : r === '3:4' ? ' 竖版' : ' 横版'}</option>`).join('');
  $('#ratio').onchange = e => { S.ratio = e.target.value; paintSummary(); };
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
    { kind: 'slot', label: '构图', key: '', item: {},
      custom: '', note: '可多选', count: S.slots.size },
    // 参考图不在左侧选，但要在槽位里露出已上传张数，否则用户不知道它有没有生效。
    { kind: 'ref', label: '参考图', key: '', item: {},
      custom: '', note: '自己上传，可拖动', count: (S.extraRefs || []).length },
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
    const name = (s.kind === 'slot' || s.kind === 'ref')
      ? (s.count ? '已选 ' + s.count + ' 个' : '未选择')
      : s.key ? (s.item.label || s.key) : '未选择';
    return `<button class="lib-slot" data-kind="${s.kind}" aria-pressed="${!!s.key}">
      <span class="ls-img">${rel ? `<img src="${imgUrl(rel)}" alt="${esc(name)}">` : '<i>＋</i>'}</span>
      <span class="ls-tx"><b>${esc(s.label)}</b><small>${esc(name)}</small></span>
      <span class="ls-arrow">›</span>
    </button>`;
  }).join('');
  $$('#libSlots .lib-slot').forEach(b => b.onclick = () => {
    // 参考图不在素材库里挑，直接开文件选择框。
    if (b.dataset.kind === 'ref') return pickRefImage();
    openPicker(b.dataset.kind);
  });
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
  $('#pickUpload').style.display = (kind === 'motif' || kind === 'slot' || kind === 'subject') ? 'none' : '';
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
    const on = kind === 'slot' ? S.slots.has(it.key) : it.key === cur;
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
      if (cat) S.cat = cat.key;
      S.subject = k;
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
    if (kind !== 'slot') closePicker();
    else paintPicker();
    renderSlots(); renderLibSlots(); renderSubject(); paintSummary(); renderNodes(); auditSoon();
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
  auditSoon();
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

// 画布是固定尺寸的虚拟工作区，节点用像素坐标，数量变多也不会互相压住。
const NODE_W = 214, NODE_GAP_X = 22, ROW_H = 196, PAD_X = 16, PAD_Y = 58;

// 列数跟着画布实际宽度走：宽屏三列，窄屏两列，不产生横向滚动。
function gridCols() {
  const w = $('#board')?.clientWidth || 0;
  // 视图隐藏时宽度为 0，先不算；等切到工作台再用真实宽度排。
  if (w < NODE_W) return 0;
  return Math.max(1, Math.floor((w - PAD_X * 2 + NODE_GAP_X) / (NODE_W + NODE_GAP_X)));
}

// 「整理」= 按连线方向分层：素材在左，输出在右。
// 左列放商品主体，中间一列放各类参考（构图 / 机位 / 光位 / 背景 / 纹样），
// 最右一列放「成套输出」。这样整理后的排布和连线的阅读方向一致。
function layoutNodes(list = S.nodes) {
  const cols = gridCols();
  // 画布还没显示（宽度 0）时不排布，等切到工作台再按真实列数落位。
  if (!cols) return;
  const order = ['subject', 'slot', 'camera', 'light', 'bg', 'motif', 'output'];
  const rank = k => {
    const i = order.indexOf(k);
    return i < 0 ? order.length : i;
  };
  const sorted = list.slice().sort((a, b) => rank(a.kind) - rank(b.kind));

  // 列数不够（≤2 列）时按顺序填满网格：主体 → 参考 → 输出。
  // 输出自然落在最后一格（右下角），既紧凑又保持「输出在右」的阅读方向。
  if (cols < 3) {
    sorted.forEach((n, i) => {
      n.x = PAD_X + (i % cols) * (NODE_W + NODE_GAP_X);
      n.y = PAD_Y + Math.floor(i / cols) * ROW_H;
    });
    return;
  }

  const left = sorted.filter(n => n.kind === 'subject');
  const out = sorted.filter(n => n.kind === 'output');
  const refs = sorted.filter(n => n.kind !== 'subject' && n.kind !== 'output');
  // 参考列数：总列数减掉「主体列」和「输出列」，至少 1 列。
  const refCols = Math.max(1, cols - 2);
  const colW = NODE_W + NODE_GAP_X;

  left.forEach((n, i) => {
    n.x = PAD_X;
    n.y = PAD_Y + i * ROW_H;
  });
  refs.forEach((n, i) => {
    n.x = PAD_X + colW * (1 + (i % refCols));
    n.y = PAD_Y + Math.floor(i / refCols) * ROW_H;
  });
  // 输出放在参考区右侧、垂直居中，连线的汇聚点更直观。
  const refRows = Math.max(1, Math.ceil(refs.length / refCols));
  out.forEach((n, i) => {
    n.x = PAD_X + colW * (1 + refCols);
    n.y = PAD_Y + Math.floor((refRows - 1) / 2) * ROW_H + i * ROW_H;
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
function placeUnpositioned() {
  const cols = gridCols();
  if (!cols) return;
  const occupied = new Set(S.nodes.filter(n => Number.isFinite(n.x) && Number.isFinite(n.y))
    .map(n => Math.round(n.x) + ':' + Math.round(n.y)));
  let cell = 0;
  S.nodes.forEach(n => {
    if (Number.isFinite(n.x) && Number.isFinite(n.y)) return;
    while (cell < 200) {
      const x = PAD_X + (cell % cols) * (NODE_W + NODE_GAP_X);
      const y = PAD_Y + Math.floor(cell / cols) * ROW_H;
      cell += 1;
      const key = x + ':' + y;
      if (!occupied.has(key)) { n.x = x; n.y = y; occupied.add(key); break; }
    }
  });
}

function slotKeys() {
  return (S.state?.slots || []).filter(s => S.slots.has(s.key)).map(s => s.key);
}

// 节点 = 当前真实生效的参考。面板是唯一数据源：
// 选了才有节点，取消选择节点消失，删节点等于取消选择。
function syncNodes() {
  const keep = new Map(S.nodes.map(n => [n.id, n]));
  const next = [];
  const put = (id, kind, extra) => {
    const old = keep.get(id);
    next.push(old ? Object.assign(old, extra || {}) : Object.assign({ id, kind }, extra || {}));
  };

  put('n-subject', 'subject');
  slotKeys().forEach(k => put('n-slot-' + k, 'slot', { slot: k }));
  if (S.camera) put('n-camera', 'camera');
  if (S.light) put('n-light', 'light');
  if (S.bg) put('n-bg', 'bg');
  if (S.motif) put('n-motif', 'motif');
  // 用户上传的参考图：每张一个节点，位置记在 extraRefs 里，拖到哪下次还在哪。
  (S.extraRefs || []).forEach(r => put('n-ref-' + r.id, 'ref',
    { refId: r.id, x: Number.isFinite(r.x) ? r.x : null, y: Number.isFinite(r.y) ? r.y : null }));
  put('n-out', 'output');

  // 新节点落到第一个空网格位；已有节点保留用户拖过的位置。
  const occupied = new Set(next.filter(n => n.x != null).map(n => n.x + ':' + n.y));
  const cols = gridCols();
  // 画布还没显示（宽度 0，比如首屏在素材库）时不落位：
  // 否则会按 1 列竖着堆，切到工作台后再也不会自动摆正。
  if (!cols) { S.nodes = next; return; }
  let cell = 0;
  next.forEach(n => {
    if (n.x != null) return;
    while (cell < 60) {
      const x = PAD_X + (cell % cols) * (NODE_W + NODE_GAP_X);
      const y = PAD_Y + Math.floor(cell / cols) * ROW_H;
      cell += 1;
      const key = x + ':' + y;
      if (!occupied.has(key)) { n.x = x; n.y = y; occupied.add(key); break; }
    }
  });
  S.nodes = next;
}

function nodeBody(n) {
  if (n.kind === 'subject') {
    const subj = curSubject();
    return `<div class="n-img">${subj ? `<img src="${imgUrl(subj.rel)}" alt="商品主体">` : '<i>未选择</i>'}</div>
      <div class="n-cap">${subj ? esc(subj.label) : '请选择商品'}</div>`;
  }
  if (n.kind === 'slot') {
    const s = ((S.state || {}).slots || []).find(x => x.key === n.slot) || {};
    const rel = slotPreset(s) || findIn(lib().slots, n.slot).rel;
    return `<div class="n-img">${rel ? `<img src="${imgUrl(rel)}" alt="${esc(s.label || '')}">` : '<i>无构图预览</i>'}</div>
      <div class="n-cap">${esc(s.label || n.slot)}<b> ${esc(s.ratio || '')}</b></div>`;
  }
  if (n.kind === 'camera' || n.kind === 'light' || n.kind === 'bg') {
    const L = lib();
    const map = { camera: L.cameras, light: L.lights, bg: L.backgrounds };
    const keyMap = { camera: S.camera, light: S.light, bg: S.bg };
    const custom = { camera: S.cameraRefs, light: S.lightRefs, bg: S.bgRefs };
    if (!keyMap[n.kind]) {
      return `<div class="n-img"><i>已移除</i></div><div class="n-cap">点「＋ 节点」重新加入</div>`;
    }
    const it = findIn(map[n.kind], keyMap[n.kind]);
    const rel = custom[n.kind][keyMap[n.kind]]
      || (n.kind === 'camera' ? camRel(it) : n.kind === 'light' ? lightRel(it) : it.rel);
    return `<div class="n-img">${rel ? `<img src="${imgUrl(rel)}" alt="${esc(it.label || '')}">` : '<i>未选择</i>'}</div>
      <div class="n-cap">${esc(it.label || '未选择')}</div>`;
  }
  if (n.kind === 'motif') {
    const it = findIn(lib().motifs, S.motif);
    const rel = S.motifPath || it.rel;
    return `<div class="n-img">${rel ? `<img src="${imgUrl(rel)}" alt="${esc(S.motif)}">` : '<i>未选择</i>'}</div>
      <div class="n-cap">${esc(S.motif)}</div>`;
  }
  if (n.kind === 'ref') {
    const r = (S.extraRefs || []).find(x => x.id === n.refId);
    if (!r) return '<div class="n-img"><i>已移除</i></div><div class="n-cap">参考图已删除</div>';
    return `<div class="n-img"><img src="${imgUrl(r.rel)}" alt="${esc(r.label || '参考图')}"></div>
      <div class="n-cap">${esc(r.label || '参考图')}</div>`;
  }
  return `<div class="n-big serif">${S.slots.size}</div>
    <div class="n-cap">张 · 1 套图</div>`;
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
  // 固定虚拟画布：节点多了往下长，由 .board 滚动，不再互相覆盖。
  const cols = Math.max(1, colsNow);
  // 画布高度要容纳最靠下的节点（用户可能把节点拖到别处），不能只按行数算。
  const rows = Math.max(1, Math.ceil(S.nodes.length / cols),
    Math.ceil((Math.max(0, ...S.nodes.map(n => (n.y || 0) + 120)) - PAD_Y) / ROW_H));
  // 宽度同样按最靠右的节点撑开，栏宽收窄时节点不会被挤到画布外。
  const gridW = PAD_X * 2 + cols * NODE_W + (cols - 1) * NODE_GAP_X;
  const needW = Math.max(0, ...S.nodes.map(n => (n.x || 0) + NODE_W + PAD_X));
  const cw = Math.max(gridW, needW);
  const ch = PAD_Y + rows * ROW_H + 30;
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
    const removable = n.kind !== 'output' && n.kind !== 'subject';
  const x = Math.max(0, Math.min(cw - (folded ? 180 : NODE_W) - 8, n.x));
  const y = Math.max(0, n.y);
    return `<div class="node ${n.kind === 'output' ? 'out' : ''} ${folded ? 'folded' : ''}"
        data-id="${n.id}" data-kind="${n.kind}" style="left:${Math.round(x)}px;top:${Math.round(y)}px">
      <div class="n-head">
        ${no ? `<span class="n-no ${n.kind === 'output' ? 'zhu' : ''}">${no}</span>` : ''}
        <span class="n-title">${esc(title)}</span>
        <button class="n-fold" data-fold="${n.id}" title="${folded ? '展开' : '折叠'}">${folded ? '＋' : '－'}</button>
        ${removable ? `<button class="n-del" data-del="${n.id}" title="删除节点">×</button>` : ''}
      </div>
      <div class="n-body">${folded ? '' : nodeBody(n)}</div>
    </div>`;
  }).join('');
  $$('#nodes .n-fold').forEach(b => b.onclick = e => {
    e.stopPropagation();
    const id = b.dataset.fold;
    S.folded.has(id) ? S.folded.delete(id) : S.folded.add(id);
    renderNodes(); drawWires();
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
  if (n.kind === 'subject') return toast('商品主体不能删，请在左侧换商品', 'warn');
  // 删节点等于取消这个参考：左侧选项同步取消，节点由 syncNodes 统一移除。
  if (n.kind === 'camera') S.camera = '';
  else if (n.kind === 'light') S.light = '';
  else if (n.kind === 'bg') S.bg = '';
  else if (n.kind === 'motif') { S.motif = ''; S.motifPath = ''; }
  else if (n.kind === 'ref') {
    // 参考图只属于画布，删节点就是把它从本次送图里去掉。
    S.extraRefs = (S.extraRefs || []).filter(x => x.id !== n.refId);
    renderNodes();
    renderLibSlots();
    paintSummary();
    auditSoon();
    return toast('已移除参考图');
  }
  else if (n.kind === 'slot') {
    S.slots.delete(n.slot);
    if (S.activeSlot === n.slot) S.activeSlot = null;
  }
  renderLibSlots();
  renderSlots();
  paintSummary();
  renderNodes();
  auditSoon();
  toast('已移除「' + (NODE_DEF[n.kind]?.title || n.kind) + '」，左侧选择已同步取消');
}

const ADD_MENU = [
  { kind: 'ref', label: '参考图（上传）' },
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
    // 参考图不是从素材库里选，直接开文件选择框上传。
    if (b.dataset.k === 'ref') return pickRefImage();
    openPicker(b.dataset.k);
  });
  m.classList.toggle('on', open);
}

/* ---------------- 汇总 ---------------- */
function paintSummary() {
  const c = curCat();
  $('#willGen').textContent = S.slots.size;
  $('#sumSubject').textContent = curSubject()?.label || '未选择';
  $('#sumPoints').textContent = S.sp.size ? [...S.sp].join('、') : '未选';
  $('#sumSlots').textContent = S.slots.size ? S.slots.size + ' 张' : '未选';
  $('#sumCamera').textContent = findIn(lib().cameras, S.camera).label || '—';
  $('#sumLight').textContent = findIn(lib().lights, S.light).label || '—';
  $('#sumBg').textContent = findIn(lib().backgrounds, S.bg).label || '未选';
  const mSurface = (S.state?.motif_surface || {})[S.cat];
  $('#sumMotif').textContent = S.motif
    ? S.motif + (mSurface ? ' · 印在' + mSurface.surface : '')
    : '不叠';
  $('#sumRatio').textContent = S.ratio;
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
    bg: S.bg, motif_name: S.motif, motif_path: S.motifPath,
    user_prompt: S.userPrompt,
    // 农产品确认后，预览要和真正发出去的一致；否则预览会一直显示「需要确认」。
    motif_confirmed: !!S.motifConfirmed,
    subject_path: S.subject,
    slot_refs: S.slotRefs, camera_refs: S.cameraRefs, light_refs: S.lightRefs,
    bg_refs: S.bgRefs, motif_refs: S.motifRefs,
    extra_refs: (S.extraRefs || []).map(r => r.rel),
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
  box.innerHTML = items.map(it => {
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

/* ---------------- 诚信校验 ---------------- */
let auditTimer = null;
function auditSoon() {
  clearTimeout(auditTimer);
  auditTimer = setTimeout(runAudit, 260);
}

async function runAudit() {
  if (!S.state) return;
  try {
    const r = await api('/api/audit', {
      category: S.cat,
      selling_points: [...S.sp],
      slots: [...S.slots],
      motif_name: S.motif,
      user_prompt: S.userPrompt,
    }, 'POST');
    renderAudit(r);
  } catch (e) {
    renderAudit({ ok: false, issues: [{ level: 'warn', reason: '校验服务不可用：' + e.message, fix: '' }], conflicts: [] });
  }
}

function renderAudit(r) {
  const block = (r.issues || []).filter(i => i.level === 'block');
  const warn = (r.issues || []).filter(i => i.level !== 'block');
  const conf = r.conflicts || [];
  $('#auditDot').className = 'dot ' + (block.length ? 'bad' : (warn.length || conf.length ? 'warn' : ''));
  $('#auditTitle').textContent = block.length ? '有 ' + block.length + ' 项会拦截发样' : (warn.length || conf.length ? '有提示，仍可发样' : '通过');
  const list = [
    ...block.map(i => ({ ...i, cls: 'block' })),
    ...warn.map(i => ({ ...i, cls: 'warn' })),
    ...conf.map(c => ({ cls: 'warn', reason: c.reason, fix: c.fix, hits: [...c.left, ...c.right] })),
  ];
  $('#auditList').innerHTML = list.length ? list.map(i =>
    `<div class="audit-item ${i.cls}">
      <b>${i.cls === 'block' ? '拦截' : '提示'}${i.hits?.length ? ' · ' + esc(i.hits.join('、')) : ''}</b>
      <p>${esc(i.reason)}</p>${i.fix ? `<small>改法：${esc(i.fix)}</small>` : ''}
    </div>`).join('') : '<div class="audit-ok">四类诚信检查已通过：材质、尺寸、绝对化用语、纹样来源。</div>';
  $('#btnOrder').classList.toggle('blocked', block.length > 0);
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
    cat: S.cat, subject: S.subject, slots: [...S.slots], sp: [...S.sp],
    motif: S.motif, motifPath: S.motifPath, light: S.light, camera: S.camera,
    bg: S.bg, ratio: S.ratio, narrative: S.narrative, sku: S.sku,
    userPrompt: S.userPrompt, slotRefs: S.slotRefs, cameraRefs: S.cameraRefs,
    lightRefs: S.lightRefs, bgRefs: S.bgRefs, motifRefs: S.motifRefs,
    promptDraft: S.promptDraft || {}, motifConfirmed: !!S.motifConfirmed,
    extraRefs: S.extraRefs || [],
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
  if (typeof c.subject === 'string') S.subject = c.subject || null;
  // 缓存里的主体可能已被删掉 / 是旧路径；回退到该品类第一个预设主体，
  // 否则刷新后工作台是一张「未选择商品」的空壳。
  if (!curSubject()) {
    const first = (curCat()?.subjects || [])[0];
    S.subject = first ? first.rel : null;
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
  if (c.promptDraft && typeof c.promptDraft === 'object') S.promptDraft = c.promptDraft;
  if (typeof c.motifConfirmed === 'boolean') S.motifConfirmed = c.motifConfirmed;
  if (Array.isArray(c.extraRefs)) {
    // 只恢复文件还在的参考图，避免刷新后出现一堆空白节点。
    S.extraRefs = c.extraRefs.filter(r => r && r.rel && r.id);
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
  try { localStorage.setItem(ORDER_KEY, JSON.stringify(r)); } catch (_) {}
}

function loadLastOrder() {
  try { return JSON.parse(localStorage.getItem(ORDER_KEY) || 'null'); } catch (_) { return null; }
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
      renderAudit(r.audit || { ok: true, issues: [], conflicts: [] });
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
      if (job.result?.audit) renderAudit(job.result.audit);
      $('#status').className = 'status err';
      $('#status').textContent = '发样被拦下：' + (job.error || '');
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
      slots: [...S.slots],
      selling_points: [...S.sp],
      light: S.light,
      camera: S.camera,
      ratio: S.ratio,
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
      extra_refs: (S.extraRefs || []).map(r => r.rel),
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
    $('#galleryPage').innerHTML = '';
    $('#galleryPageEmpty').style.display = '';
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
  $('#galleryPage').innerHTML = html;
  $('#galleryPageEmpty').style.display = 'none';
  $('#galleryMeta').textContent = `${items.length} 张 · ${r.sku || ''} · ${r.narrative_label || ''}`;
  renderHistory(r);
  $$('[data-regen]').forEach(b => b.onclick = () => regenerate(b.dataset.regen, b));
  renderShelf(items);
}

// 图集页：按来样单分组，把历史成品全部铺出来；最近一单排最前。
function renderHistory(current) {
  const box = $('#galleryHistory');
  if (!box) return;
  const list = (S.orders || []).slice();
  if (current?.id && !list.some(o => o.id === current.id)) list.unshift(current);
  const withItems = list.filter(o => (o.items || []).length);
  if (!withItems.length) {
    // 空状态要告诉用户下一步做什么，不要留一块白。
    box.innerHTML = `<div class="hist-empty">
      <b>还没有成套样张</b>
      <span>回工作台选好主体与构图，点「发样」；出过的每一单都会按来样单分组留在这里。</span>
      <button class="tbtn" data-gowork>去工作台</button>
    </div>`;
    box.querySelector('[data-gowork]').onclick = () => setView('work');
    return;
  }
  box.innerHTML = withItems.map(o => `
    <section class="hist-group">
      <div class="hist-head">
        <b>${esc(o.sku || '未命名')}</b>
        <span>${esc(o.time || '')} · ${esc(o.narrative_label || o.narrative || '')} · ${(o.items || []).length} 张</span>
        <button class="mini" data-open="${esc(o.id)}">载入这一单</button>
      </div>
      <div class="hist-grid">
        ${(o.items || []).map(it => `<a class="hist-cell" href="${it.url}" target="_blank" rel="noopener">
          <img src="${it.url}" alt="${esc(it.label)}" loading="lazy">
          <span>${esc(it.label)}</span></a>`).join('')}
      </div>
    </section>`).join('');
  $$('#galleryHistory [data-open]').forEach(b => b.onclick = () => openOrder(b.dataset.open));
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

/* ---------------- 货架 ---------------- */
function renderShelf(items) {
  const pick = items.find(i => i.slot === 'hero') || items[0];
  if (!pick) return;
  $('#shelfHero').src = pick.url;
  $('#shelfGrid').innerHTML = items.slice(0, 4).map(it =>
    `<div class="shelf-cell"><img src="${it.url}" alt="${esc(it.label)}"><span>${esc(it.label)}</span></div>`).join('');
  const nars = (S.state?.narratives || []).filter(n => n.key !== 'standard');
  $('#abGrid').innerHTML = nars.map((n, i) => {
    const it = items[i % items.length];
    return `<div class="ab-card">
      <img src="${it.url}" alt="${esc(n.label)}">
      <b>${esc(n.label)}</b>
      <small>${esc(n.audience)}</small>
      <button class="mini" data-ab="${esc(n.key)}">用这套重出</button>
    </div>`;
  }).join('');
  $$('#abGrid [data-ab]').forEach(b => b.onclick = () => {
    S.narrative = b.dataset.ab;
    renderNarratives();
    setView('work');
    toast('已切到「' + (((S.state || {}).narratives || []).find(n => n.key === S.narrative)?.label || '') + '」，点发样重出');
  });
}

/* ---------------- 历史 ---------------- */
function renderOrders() {
  $('#orderList').innerHTML = S.orders.length ? S.orders.map(o => {
    const n = (o.items || []).length;
    return `<button class="order-item" data-id="${esc(o.id)}">
      <span class="oi-top"><b>${esc(o.sku)}</b><small>${esc(o.time)}</small></span>
      <span class="oi-sub">${esc(o.narrative_label || o.narrative)} · ${n} 张 · ${esc(o.category)}</span>
    </button>`;
  }).join('') : `<div class="hist-empty wide">
      <b>还没有来样单</b>
      <span>每发一次样，就会存成一单：主体、卖点、机位、光位、纹样都能原样载入继续改。</span>
      <button class="tbtn" data-gowork>去工作台发第一单</button>
    </div>`;
  $$('#orderList [data-gowork]').forEach(b => b.onclick = () => setView('work'));
  $$('#orderList .order-item').forEach(b => b.onclick = () => openOrder(b.dataset.id));
}

function openOrder(id) {
  const o = S.orders.find(x => x.id === id);
  if (!o) return;
  S.order = o;
  S.cat = o.category || S.cat;
  S.subject = o.subject_path || S.subject;
  S.slots = new Set(o.slots || []);
  S.sp = new Set(o.selling_points || []);
  S.motif = o.motif_name || '';
  S.light = o.light || 'natural';
  S.camera = o.camera || 'front';
  S.ratio = o.ratio || '1:1';
  S.narrative = o.narrative || 'standard';
  S.sku = o.sku || S.sku;
  $('#sku').value = S.sku;
  renderCats(); renderSubject(); renderPoints(); renderSlots(); renderNarratives(); renderSelects(); renderMotifs();
  paintSummary();
  renderGallery(o);
  saveLastOrder(o);
  setView('gallery');
  toast('已载入来样单 ' + o.id);
}

/* ---------------- 设置 ---------------- */
// 客户在这里自己填服务商、地址、密钥、模型名。密钥只写本机 config.json。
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
  $('#modal').classList.add('on');
}

function collectProvider() {
  const p = PRESETS.find(x => x.id === setPid);
  const old = (setCfg?.providers || {})[setPid] || {};
  const item = Object.assign({}, old, {
    type: p.type,
    label: p.label,
    base_url: $('#cfgBase').value.trim(),
    model: $('#cfgModel').value.trim(),
  });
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
  delete item.has_key;
  const key = $('#cfgKey').value.trim();
  if (key) item.api_key = key;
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
    setMsg('已保存到本机 config.json', 'ok');
    toast('配置已保存');
    await loadProviders();
    setTimeout(() => $('#modal').classList.remove('on'), 600);
  } catch (e) {
    setMsg('保存失败：' + e.message, 'err');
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
  if (!confirm('清除这台机器上保存的密钥？')) return;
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
  if (v === 'work') requestAnimationFrame(() => { renderNodes(); drawWires(); });
  if (v === 'library') renderLibrary();
  if (v === 'batch') renderBatch();
  if (v === 'atlas') renderAtlas();
  if (v === 'motifs') renderMotifScroll();
  if (v === 'history') renderChronicle();
}

/* ---------------- 编排连线 ---------------- */
function drawWires() {
  const svg = $('#wire');
  if (!svg || getComputedStyle(svg).display === 'none') return;
  const nodes = $('#nodes');
  svg.style.width = nodes.offsetWidth + 'px';
  svg.style.height = nodes.offsetHeight + 'px';
  const base = nodes.getBoundingClientRect();
  const z = S.zoom || 1;
  const n = k => {
    const el = document.querySelector(`.node[data-id="${k}"]`);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    // 除以 zoom：把缩放后的屏幕尺寸还原成节点坐标系里的值。
    return { x: (r.left - base.left) / z, y: (r.top - base.top) / z,
             w: r.width / z, h: r.height / z };
  };
  const d = n('n-out');
  if (!d) return;
  svg.setAttribute('viewBox', `0 0 ${nodes.offsetWidth} ${nodes.offsetHeight}`);
  svg.innerHTML = S.nodes.filter(x => x.kind !== 'output').map(x => {
    const p = n(x.id);
    if (!p) return '';
    const y1 = p.y + p.h / 2, y2 = d.y + d.h / 2;
    const x1 = p.x + p.w, x2 = d.x, mx = (x1 + x2) / 2;
    return `<path d="M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}"/>
      <circle cx="${x1}" cy="${y1}" r="3"/><circle cx="${x2}" cy="${y2}" r="3"/>`;
  }).join('');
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
  on('#btnExport3', exportZip);
  on('#btnSet', openSettings);
  on('#btnSet2', openSettings);
  on('#btnSaveCfg', saveSettings);
  on('#cfgTest', testConnection);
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
  $('#provider').onchange = e => { S.provider = e.target.value; };
  $('#sku').oninput = e => { S.sku = e.target.value.trim() || 'LAIYANG-001'; };
  $('#userPrompt').oninput = e => {
    S.userPrompt = e.target.value;
    $('#promptCount').textContent = e.target.value.length;
    saveCache();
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
    $$('.tabs button').forEach(x => x.classList.toggle('on', x.dataset.tab === 'gallery'));
    $('#board').style.display = 'none';
    $('#galleryWrap').classList.add('on');
    toast('已切到图集，整页图集在顶部「图集」');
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
  $('#refInput').onchange = uploadRefs;
  on('#spClear', () => { S.sp.clear(); renderPoints(); paintSummary(); auditSoon(); });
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
    renderNodes();
    toast('已按「素材 → 输出」分层重排 ' + S.nodes.length + ' 个节点');
  });
  on('#btnZoomIn', () => setZoom((S.zoom || 1) + ZOOM_STEP));
  on('#btnZoomOut', () => setZoom((S.zoom || 1) - ZOOM_STEP));
  on('#btnZoomReset', () => setZoom(1));
  on('#btnGoWork', () => setView('work'));
  on('#btnBatchGoWork', () => setView('work'));
  on('#btnAtlasWork', () => setView('work'));
  on('#btnBatchRun', runBatch);
  on('#btnBatchFill', () => {
    S.batch = Array.from({ length: BATCH_ROWS }, (_, i) =>
      'LAIYANG-' + String(i + 1).padStart(3, '0'));
    S.batchOver = {};
    saveBatch();
    renderBatch();
  });
  // 每个品类各来一个 SKU，并自动带上该品类的首个主体。
  on('#btnBatchSplit', () => {
    const cats = (S.state || {}).categories || [];
    const skus = Array(BATCH_ROWS).fill('');
    const over = {};
    cats.slice(0, BATCH_ROWS).forEach((c, i) => {
      skus[i] = 'LAIYANG-' + c.key.toUpperCase() + '-01';
      const first = (c.subjects || [])[0];
      over[i] = { category: c.key };
      if (first) over[i].subject_path = first.rel;
    });
    S.batch = skus;
    S.batchOver = over;
    saveBatch();
    renderBatch();
    toast('已按 5 个品类各填 1 个 SKU');
  });
  on('#btnBatchClear', () => {
    S.batch = Array(BATCH_ROWS).fill('');
    S.batchOver = {};
    S.batchResult = null;
    S.batchJob = null;
    saveBatch();
    renderBatch();
  });
  on('#pickClose', closePicker);
  on('#pickClear', () => {
    const kind = S.pickKind;
    if (kind === 'camera') S.camera = '';
    else if (kind === 'light') S.light = '';
    else if (kind === 'bg') S.bg = '';
    else if (kind === 'motif') { S.motif = ''; S.motifPath = ''; S.motifConfirmed = false; }
    closePicker();
    renderLibSlots(); renderSlots(); paintSummary(); renderNodes(); auditSoon();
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
    $('#board').style.display = g ? 'none' : '';
    $('#galleryWrap').classList.toggle('on', g);
  });
  on('#btnPickSubject', () => openPicker('subject'));
  initBoardZoom();
  initSplitters();
  window.addEventListener('resize', () => { renderNodes(); applyZoom(); drawWires(); });
}

async function upload(e) {
  const f = e.target.files[0];
  if (!f) return;
  const local = URL.createObjectURL(f);
  $('#thumb').src = local;
  $('#thumb').classList.remove('empty');
  $('#subjectName').textContent = f.name.slice(0, 18);
  $('#subjectMeta').textContent = '抠像中…';
  const b64 = await new Promise(res => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(f); });
  try {
    const r = await api('/api/cutout', { image: b64 }, 'POST');
    S.subject = r.path;
    $('#thumb').src = r.url;
    $('#subjectMeta').textContent = '透明通道已锁定 · ' + r.method;
    $('#cutHint').textContent = '抠像完成。商品作为第 1 张参考图送进生成模型，纹样会画在它表面上。';
    renderNodes(); paintSummary();
    toast('抠像完成：' + r.method);
  } catch (err) {
    $('#subjectMeta').textContent = '抠像失败';
    $('#cutHint').textContent = '抠像失败：' + err.message;
    toast('抠像失败：' + err.message, 'err');
  }
}

/* ---------------- 参考图：用户自己上传的图片节点 ---------------- */
// 这些图不进左侧面板，只在画布上作为一个节点存在，可自由拖动、可删除。
// 送图时按顺序排在「补充参考」位置，和主体 / 构图 / 机位 / 光位一起进模型。
function pickRefImage() {
  const inp = $('#refInput');
  if (!inp) return;
  inp.value = '';
  inp.click();
}

async function uploadRefs(e) {
  const files = [...(e.target.files || [])].slice(0, 5);
  if (!files.length) return;
  toast('正在上传 ' + files.length + ' 张参考图…');
  for (const f of files) {
    try {
      const b64 = await new Promise(res => {
        const r = new FileReader();
        r.onload = () => res(r.result);
        r.readAsDataURL(f);
      });
      const r = await api('/api/upload', { image: b64, kind: 'ref' }, 'POST');
      if (!r || !r.rel) throw new Error('上传失败');
      const ref = {
        id: 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        rel: r.rel,
        label: (f.name || '参考图').slice(0, 24),
        // 位置存在参考图自己身上：节点被 syncNodes 重建后仍能回到用户拖到的地方。
        x: null, y: null,
      };
      S.extraRefs = [...(S.extraRefs || []), ref];
    } catch (err) {
      toast('「' + (f.name || '图片') + '」上传失败：' + err.message, 'err');
    }
  }
  renderNodes();
  renderLibSlots();
  paintSummary();
  auditSoon();
  saveCache();
  toast('已加入 ' + (S.extraRefs || []).length + ' 张参考图');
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
  const inner = $('#zoomInner');
  if (!board || !layer) return;
  const next = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, z));
  const prev = S.zoom || 1;
  if (Math.abs(next - prev) < 0.001) return;
  // 以鼠标位置为锚点缩放，视野不会突然跳到左上角。
  const r = board.getBoundingClientRect();
  const rx = anchor ? anchor.x : r.width / 2;
  const ry = anchor ? anchor.y : r.height / 2;
  // 锚点在内容坐标系里的位置（缩放前）。
  const cx = (board.scrollLeft + rx) / prev;
  const cy = (board.scrollTop + ry) / prev;
  S.zoom = next;
  applyZoom();
  // 缩放后把同一个内容点重新对齐到鼠标位置。
  board.scrollLeft = cx * next - rx;
  board.scrollTop = cy * next - ry;
  drawWires();
  saveCache();
}

function applyZoom() {
  const layer = $('#zoomLayer');
  const inner = $('#zoomInner');
  const nodes = $('#nodes');
  if (!layer || !inner || !nodes) return;
  // 窄屏是上下堆叠的静态网格，缩放层会把页面撑出横向滚动，直接关掉。
  if (innerWidth <= 1100) {
    layer.style.transform = '';
    layer.style.width = '';
    layer.style.height = '';
    inner.style.width = '';
    inner.style.height = '';
    return;
  }
  const z = S.zoom || 1;
  // 用 style 上写死的画布尺寸，别读 offsetWidth：节点是绝对定位，
  // 缩放后父级量出来的宽度会缩水，越缩越小。
  const w = parseFloat(nodes.style.width) || nodes.offsetWidth || 0;
  const h = parseFloat(nodes.style.height) || nodes.offsetHeight || 0;
  layer.style.width = w + 'px';
  layer.style.height = h + 'px';
  layer.style.transform = 'scale(' + z + ')';
  // 外层按缩放后的尺寸占位，父级才有正确的滚动范围。
  inner.style.width = Math.round(w * z) + 'px';
  inner.style.height = Math.round(h * z) + 'px';
  const btn = $('#btnZoomReset');
  if (btn) btn.textContent = Math.round(z * 100) + '%';
}

function initBoardZoom() {
  const board = $('#board');
  if (!board) return;
  board.addEventListener('wheel', e => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    const r = board.getBoundingClientRect();
    const dir = e.deltaY > 0 ? -1 : 1;
    setZoom((S.zoom || 1) + dir * ZOOM_STEP, { x: e.clientX - r.left, y: e.clientY - r.top });
  }, { passive: false });

  // 空白处拖动 = 平移画布；节点和工具栏上的按下不参与。
  board.addEventListener('pointerdown', e => {
    if (e.button !== 0 && e.button !== 1) return;
    if (e.target.closest('.node,.board-tools,.job,.job-pill,button,a,input,textarea,select')) return;
    e.preventDefault();
    const sx = e.clientX, sy = e.clientY;
    const l0 = board.scrollLeft, t0 = board.scrollTop;
    board.classList.add('panning');
    const move = ev => {
      board.scrollLeft = l0 - (ev.clientX - sx);
      board.scrollTop = t0 - (ev.clientY - sy);
    };
    const up = () => {
      board.classList.remove('panning');
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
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
  if (e.target.closest('button,textarea,input,select,.chip,a')) return;
  e.preventDefault();
  const box = $('#nodes').getBoundingClientRect();
  const r = el.getBoundingClientRect();
  const z = S.zoom || 1;
  // 屏幕位移换算回画布坐标，缩放后拖动才不会「跟手但跑偏」。
  const ox = (e.clientX - r.left) / z, oy = (e.clientY - r.top) / z;
  const node = S.nodes.find(n => n.id === el.dataset.id);
  const startX = node ? node.x : 0, startY = node ? node.y : 0;
  let moved = false;
  el.classList.add('dragging');
  document.body.classList.add('node-dragging');

  const move = ev => {
    if (Math.abs(ev.clientX - e.clientX) > 2 || Math.abs(ev.clientY - e.clientY) > 2) moved = true;
    const rawX = Math.max(0, Math.min(box.width / z - NODE_W, startX + (ev.clientX - e.clientX) / z));
    const rawY = Math.max(0, Math.min(box.height / z - 40, startY + (ev.clientY - e.clientY) / z));
    // 吸附只影响当前拖动的这个节点，别的节点保持原位。
    const snapped = moved
      ? snapNode(el.dataset.id, rawX, rawY, el.offsetWidth || NODE_W, el.offsetHeight || 120)
      : { x: rawX, y: rawY };
    el.style.left = Math.round(snapped.x) + 'px';
    el.style.top = Math.round(snapped.y) + 'px';
    if (node) { node.x = Math.round(snapped.x); node.y = Math.round(snapped.y); }
    // 参考图的位置另存一份到它自己的数据上，节点重建后不会跳回原位。
    if (node && node.kind === 'ref') {
      const ref = (S.extraRefs || []).find(x => x.id === node.refId);
      if (ref) { ref.x = node.x; ref.y = node.y; }
    }
    drawWires();
  };
  const up = () => {
    el.classList.remove('dragging');
    document.body.classList.remove('node-dragging');
    clearGuides();
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', up);
    if (moved) saveCache();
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
  runAudit();
  renderNodes();
  requestAnimationFrame(drawWires);
}

// 刷新后把上一单的成品恢复出来：工作台不空，图集页也能看到历史。
function restoreLastOrder() {
  const last = loadLastOrder() || (S.orders || [])[0];
  if (!last || !(last.items || []).length) return;
  S.order = last;
  renderGallery(last);
  renderShelf(last.items || []);
  $('#status').textContent = '已恢复上次成果 · ' + (last.items || []).length + ' 张';
}

/* ---------------- 批量出样 ---------------- */
// 一次跑多个 SKU，共用工作台当前这套模板。
// 每个 SKU 后端独立成一单，所以重出、导出、图集历史都能沿用。
const BATCH_KEY = ['laiyang', 'batch', 'v1'].join('.');
const BATCH_ROWS = 10;

function batchSkus() {
  if (!Array.isArray(S.batch)) S.batch = Array(BATCH_ROWS).fill('');
  return S.batch;
}

// 逐 SKU 覆盖：下标与 SKU 行一一对应，只允许覆盖品类与主体。
function batchOverrides() {
  if (!S.batchOver || typeof S.batchOver !== 'object') S.batchOver = {};
  return S.batchOver;
}

function saveBatch() {
  try {
    localStorage.setItem(BATCH_KEY, JSON.stringify({
      skus: batchSkus(),
      overrides: batchOverrides(),
      result: S.batchResult || null,
    }));
  } catch (_) {}
}

function loadBatch() {
  try {
    const v = JSON.parse(localStorage.getItem(BATCH_KEY) || 'null');
    if (v && Array.isArray(v.skus)) S.batch = v.skus.slice(0, BATCH_ROWS);
    if (v && v.overrides && typeof v.overrides === 'object') S.batchOver = v.overrides;
    if (v && v.result) S.batchResult = v.result;
  } catch (_) {}
}

function renderBatch() {
  const rows = batchSkus();
  const used = rows.filter(x => x && x.trim()).length;
  const countEl = $('#batchCount');
  if (countEl) countEl.textContent = used + ' / ' + rows.length;

  const box = $('#batchRows');
  if (box) {
    const cats = (S.state || {}).categories || [];
    box.innerHTML = rows.map((v, i) => {
      const ov = batchOverrides()[i] || {};
      const ovCat = ov.category || '';
      const catObj = cats.find(c => c.key === ovCat);
      const subjOpts = catObj ? (catObj.subjects || []) : [];
      return `
      <div class="batch-row">
        <span class="no">${String(i + 1).padStart(2, '0')}</span>
        <input data-i="${i}" value="${esc(v || '')}" maxlength="40"
               placeholder="${i === 0 ? '例如 LAIYANG-001' : '留空则不生成'}">
        <select class="cat-sel ${ovCat ? 'over' : ''}" data-cat="${i}"
                title="这一行单独用哪个品类（不选则用当前模板）">
          <option value="">沿用模板</option>
          ${cats.map(c => `<option value="${esc(c.key)}" ${c.key === ovCat ? 'selected' : ''}>${esc(c.label)}</option>`).join('')}
        </select>
        <select class="subj-sel ${ov.subject_path ? 'over' : ''}" data-subj="${i}"
                title="这一行单独用哪个主体（需先选品类）" ${catObj ? '' : 'disabled'}>
          <option value="">${catObj ? '品类首个主体' : '先选品类'}</option>
          ${subjOpts.map(s => `<option value="${esc(s.rel)}" ${s.rel === ov.subject_path ? 'selected' : ''}>${esc(s.label)}</option>`).join('')}
        </select>
        <button class="rm" data-rm="${i}" title="清空这一行">×</button>
      </div>`;
    }).join('');
    $$('#batchRows input').forEach(inp => {
      inp.oninput = e => {
        rows[Number(e.target.dataset.i)] = e.target.value;
        $('#batchCount').textContent = rows.filter(x => x && x.trim()).length + ' / ' + rows.length;
        saveBatch();
      };
    });
    $$('#batchRows .cat-sel').forEach(sel => {
      sel.onchange = e => {
        const i = Number(e.target.dataset.cat);
        const ov = batchOverrides();
        if (e.target.value) ov[i] = { category: e.target.value };
        else delete ov[i];
        saveBatch();
        renderBatch();
      };
    });
    $$('#batchRows .subj-sel').forEach(sel => {
      sel.onchange = e => {
        const i = Number(e.target.dataset.subj);
        const ov = batchOverrides();
        ov[i] = Object.assign({}, ov[i] || {}, { subject_path: e.target.value || '' });
        if (!e.target.value) delete ov[i].subject_path;
        if (!Object.keys(ov[i]).length) delete ov[i];
        saveBatch();
        renderBatch();
      };
    });
    $$('#batchRows .rm').forEach(b => {
      b.onclick = () => {
        rows[Number(b.dataset.rm)] = '';
        delete batchOverrides()[Number(b.dataset.rm)];
        saveBatch();
        renderBatch();
      };
    });
  }
  renderBatchTemplate();
  renderBatchResult();
  renderBatchProgress();
}

// 模板摘要：让用户清楚这一批用的是哪套槽位，避免「批量跑错模板」。
function renderBatchTemplate() {
  const cat = curCat() || {};
  const L = lib();
  const set = (id, v) => { const el = $(id); if (el) el.textContent = v || '—'; };
  set('#batchCat', cat.label);
  set('#batchSubject', curSubject()?.label);
  set('#batchSlots', S.slots.size ? S.slots.size + ' 张' : '未选');
  set('#batchCamLight', (findIn(L.cameras, S.camera).label || '—') + ' / ' +
    (findIn(L.lights, S.light).label || '—'));
  set('#batchBgMotif', (findIn(L.backgrounds, S.bg).label || '无背景') + ' / ' + (S.motif || '不叠'));
  set('#batchPoints', S.sp.size ? [...S.sp].join('、') : '未选');
  set('#batchRoute', S.subject ? '有图 · 图生图' : '无图 · 文生图');
  const run = $('#btnBatchRun');
  if (run) run.disabled = !!S.batchBusy;
}

function renderBatchProgress() {
  const job = S.batchJob || {};
  const pct = job.total ? Math.round((job.done / job.total) * 100) : 0;
  const bar = $('#batchBar');
  if (bar) bar.style.width = pct + '%';
  const st = $('#batchState');
  if (st) {
    st.textContent = S.batchBusy ? '进行中'
      : job.state === 'done' ? '完成'
        : job.state === 'error' ? '失败' : '待开始';
  }
  const step = $('#batchStep');
  if (step) step.textContent = job.label || '填好 SKU 后点开始';
  const done = $('#batchDone');
  if (done) done.textContent = (job.done || 0) + ' / ' + (job.total || 0);
}

function renderBatchResult() {
  const box = $('#batchResult');
  if (!box) return;
  const r = S.batchResult;
  if (!r) { box.innerHTML = ''; return; }
  const orders = r.orders || [];
  const failed = r.failed || [];
  box.innerHTML = orders.map(o => `
    <section class="batch-group">
      <div class="batch-group-h">
        <b>${esc(o.sku || '未命名')}</b>
        <span>${(o.items || []).length} 张${(o.errors || []).length ? ' · ' + o.errors.length + ' 张失败' : ''}</span>
        <button class="mini" data-open-order="${esc(o.id)}">载入这一单</button>
        <button class="mini" data-export-order="${esc(o.id)}">导出 ZIP</button>
      </div>
      <div class="hist-grid">
        ${(o.items || []).map(it => `<a class="hist-cell" href="${it.url}" target="_blank" rel="noopener">
          <img src="${it.url}" alt="${esc(it.label)}" loading="lazy">
          <span>${esc(it.label)}</span></a>`).join('')}
      </div>
    </section>`).join('') + (failed.length ? `
    <section class="batch-group">
      <div class="batch-group-h"><b>失败项</b><span>${failed.length} 个 SKU</span></div>
      ${failed.map(f => `<div class="batch-fail-row"><b>${esc(f.sku || '—')}</b>
        <span class="batch-fail">${esc(f.error || '未知错误')}</span></div>`).join('')}
    </section>` : '');

  $$('#batchResult [data-open-order]').forEach(b => {
    b.onclick = () => openOrder(b.dataset.openOrder);
  });
  $$('#batchResult [data-export-order]').forEach(b => {
    b.onclick = () => exportOrder(b.dataset.exportOrder);
  });
}

async function exportOrder(id) {
  try {
    const r = await api('/api/export', { id }, 'POST');
    if (r.url) window.open(r.url, '_blank');
    toast('已导出 ' + (r.name || '压缩包'));
  } catch (e) {
    toast('导出失败：' + e.message, 'err');
  }
}

async function runBatch() {
  if (S.batchBusy) return;
  // 按行收集：保留行号，才能把 overrides 对上；空行跳过。
  if (!S.slots.size) return toast('请至少选一个构图', 'err');
  const over = batchOverrides();
  const rows = [];
  batchSkus().forEach((v, i) => {
    const sku = (v || '').trim();
    if (!sku) return;
    const ov = over[i] || {};
    rows.push({ sku, ov, i });
  });
  if (!rows.length) return toast('至少填一个 SKU', 'err');
  // 主体可以来自模板，也可以来自某一行的覆盖；两者都没有才拦。
  const anySubject = !!S.subject || rows.some(r => r.ov.subject_path);
  if (!anySubject) return toast('请先在工作台选好商品主体，或给每行指定主体', 'err');

  S.batchBusy = true;
  S.batchResult = null;
  S.batchJob = { state: 'running', done: 0, total: rows.length * S.slots.size, label: '准备中' };
  $('#btnBatchRun').disabled = true;
  $('#batchStatus').className = 'status';
  $('#batchStatus').textContent = '已提交 ' + rows.length + ' 个 SKU';
  renderBatchProgress();
  saveBatch();

  try {
    const { id } = await api('/api/batch', {
      // 逐 SKU 覆盖：只有选了品类 / 主体的行才带 overrides。
      items: rows.map(r => (Object.keys(r.ov).length
        ? { sku: r.sku, overrides: r.ov } : { sku: r.sku })),
      category: S.cat,
      subject_path: S.subject,
      slots: [...S.slots],
      selling_points: [...S.sp],
      light: S.light,
      camera: S.camera,
      ratio: S.ratio,
      narrative: S.narrative,
      motif_name: S.motif,
      motif_path: S.motifPath || '',
      user_prompt: S.userPrompt,
      provider: S.provider,
      bg: S.bg,
      slot_refs: S.slotRefs,
      camera_refs: S.cameraRefs,
      light_refs: S.lightRefs,
      bg_refs: S.bgRefs,
      motif_refs: S.motifRefs,
    }, 'POST');
    S.batchJobId = id;
    await pollBatch(id);
  } catch (e) {
    $('#batchStatus').className = 'status err';
    $('#batchStatus').textContent = '提交失败：' + e.message;
    S.batchBusy = false;
    $('#btnBatchRun').disabled = false;
    renderBatchProgress();
  }
}

async function pollBatch(id) {
  while (S.batchJobId === id) {
    let job;
    try {
      job = await api('/api/jobs/' + id);
    } catch (e) {
      $('#batchStatus').className = 'status err';
      $('#batchStatus').textContent = '进度查询失败：' + e.message;
      break;
    }
    S.batchJob = job;
    renderBatchProgress();
    $('#batchStatus').textContent = job.state === 'running'
      ? (job.label || '生成中') + ' · ' + job.done + '/' + job.total
      : job.state === 'done'
        ? '完成 · ' + ((job.result?.orders || []).reduce((n, o) => n + (o.items || []).length, 0)) + ' 张'
        : '失败：' + (job.error || '');

    if (job.state === 'done' || job.state === 'error') {
      S.batchResult = job.result || { orders: [], failed: [] };
      S.batchBusy = false;
      S.batchJobId = '';
      $('#btnBatchRun').disabled = false;
      if (job.state === 'error') $('#batchStatus').className = 'status err';
      renderBatchResult();
      renderBatchProgress();
      saveBatch();
      loadOrders();
      return;
    }
    await new Promise(r => setTimeout(r, 1500));
  }
  S.batchBusy = false;
  $('#btnBatchRun').disabled = false;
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
    renderMotifs(); paintSummary(); auditSoon(); saveCache();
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

/* ---------------- 预设图鉴 ---------------- */
// 把素材库按「类型 × 品类」全部摊开：一屏看完 288 张预设，
// 点任意一张直接套用到工作台，不用先猜哪个弹窗里有图。
const ATLAS_TABS = [
  { id: 'camera', label: '机位' },
  { id: 'light', label: '光位' },
  { id: 'slot', label: '构图' },
  { id: 'bg', label: '背景' },
  { id: 'motif', label: '纹样' },
  { id: 'subject', label: '商品' },
];
let atlasTab = 'camera';
let atlasCat = 'all';

function atlasItems() {
  const L = lib();
  const cats = (S.state || {}).categories || [];
  const catLabel = k => (cats.find(c => c.key === k) || {}).label || k;
  const want = atlasCat === 'all' ? null : atlasCat;

  // 机位 / 光位 / 构图：每个品类各一套，全部列出来。
  if (['camera', 'light', 'slot'].includes(atlasTab)) {
    const src = atlasTab === 'camera' ? L.cameras : atlasTab === 'light' ? L.lights : L.slots;
    const out = [];
    cats.forEach(c => {
      if (want && c.key !== want) return;
      (src || []).forEach(it => {
        const rel = (it.presets || {})[c.key] || it.rel;
        if (!rel) return;
        out.push({ key: it.key, label: it.label, rel, url: imgUrl(rel),
                   meta: catLabel(c.key), cat: c.key, kind: atlasTab });
      });
    });
    return out;
  }
  if (atlasTab === 'bg') {
    return (L.backgrounds || []).map(b => ({
      key: b.key, label: b.label, rel: b.rel, url: b.url, meta: b.group || '背景', kind: 'bg',
    }));
  }
  if (atlasTab === 'motif') {
    return (L.motifs || []).map(m => ({
      key: m.key, label: m.label, rel: m.rel, url: m.url, meta: '岭南母题', kind: 'motif',
    }));
  }
  const out = [];
  cats.forEach(c => {
    if (want && c.key !== want) return;
    (c.subjects || []).forEach(s => out.push({
      key: s.rel, label: s.label, rel: s.rel, url: imgUrl(s.rel),
      meta: c.label, cat: c.key, kind: 'subject',
    }));
  });
  return out;
}

function renderAtlas() {
  const tabs = $('#atlasTabs');
  if (!tabs) return;
  tabs.innerHTML = ATLAS_TABS.map(t =>
    `<button data-t="${t.id}" class="${atlasTab === t.id ? 'on' : ''}">${t.label}</button>`).join('');
  $$('#atlasTabs button').forEach(b => b.onclick = () => {
    atlasTab = b.dataset.t;
    atlasCat = 'all';
    renderAtlas();
  });

  const catBox = $('#atlasCats');
  const showCats = ['camera', 'light', 'slot', 'subject'].includes(atlasTab);
  catBox.style.display = showCats ? '' : 'none';
  if (showCats) {
    const cats = (S.state || {}).categories || [];
    catBox.innerHTML = [{ key: 'all', label: '全部' }, ...cats]
      .map(c => `<button data-c="${esc(c.key)}" class="${atlasCat === c.key ? 'on' : ''}">${esc(c.label)}</button>`)
      .join('');
    $$('#atlasCats button').forEach(b => b.onclick = () => { atlasCat = b.dataset.c; renderAtlas(); });
  }

  const items = atlasItems();
  const count = $('#atlasCount');
  if (count) count.textContent = items.length + ' 张';
  const grid = $('#atlasGrid');
  grid.innerHTML = items.map(it => `
    <button class="atlas-card" data-kind="${esc(it.kind)}" data-key="${esc(it.key)}"
            data-cat="${esc(it.cat || '')}" title="套用到工作台">
      <span class="ac-img"><img src="${it.url}" alt="${esc(it.label)}" loading="lazy"></span>
      <span class="ac-tx"><b>${esc(it.label)}</b><small>${esc(it.meta)}</small></span>
    </button>`).join('') || '<div class="pv-empty">这一类还没有预设图</div>';

  $$('#atlasGrid .atlas-card').forEach(b => b.onclick = () => {
    applyAtlas(b.dataset.kind, b.dataset.key, b.dataset.cat);
  });
}

// 点图鉴卡片 = 套用到工作台对应槽位，并切过去，形成「看图选素材」的闭环。
function applyAtlas(kind, key, cat) {
  if (kind === 'subject') {
    const c = ((S.state || {}).categories || []).find(x => x.key === cat);
    if (c) { S.cat = c.key; S.subject = key; }
  } else if (kind === 'camera') {
    S.cat = cat || S.cat; S.camera = key; delete S.cameraRefs[key];
  } else if (kind === 'light') {
    S.cat = cat || S.cat; S.light = key; delete S.lightRefs[key];
  } else if (kind === 'slot') {
    S.cat = cat || S.cat; S.slots.add(key); S.activeSlot = key;
  } else if (kind === 'bg') {
    S.bg = key; delete S.bgRefs[key];
  } else if (kind === 'motif') {
    S.motif = key; S.motifPath = ''; S.motifConfirmed = false;
  }
  renderCats(); renderSubject(); renderSlots(); renderMotifs();
  renderLibSlots(); paintSummary(); renderNodes(); auditSoon();
  saveCache();
  setView('work');
  toast('已套用「' + (ATLAS_TABS.find(t => t.id === kind)?.label || '') + '」并进入工作台');
}

boot();
