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
  slots: new Set(),
  sp: new Set(),
  motif: '',
  motifPath: '',
  userPrompt: '',
  light: 'natural',
  camera: 'front',
  ratio: '1:1',
  mode: 'lock',
  slotRefs: {},
  cameraRefs: {},
  lightRefs: {},
  narrative: 'standard',
  provider: '',
  sku: 'LAIYANG-001',
  order: null,
  orders: [],
  busy: false,
  shelf: false,
};

const CAT_ICON = { ceramic: '瓷', apparel: '衣', tea: '茶', craft: '文', produce: '果' };
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const curCat = () => (S.state.categories || []).find(c => c.key === S.cat);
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
  renderCats();
  pickCategory('ceramic', true);
  await loadProviders();
  await loadOrders();
  bind();
  renderAll();
  setView('work');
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
  } catch (_) {}
}

/* ---------------- 品类 / 主体 ---------------- */
function renderCats() {
  $('#catBox').innerHTML = (S.state.categories || []).map(c =>
    `<button class="cat" data-key="${c.key}" aria-pressed="${c.key === S.cat}">
      <span class="cat-ic">${CAT_ICON[c.key] || '样'}</span>${esc(c.label)}
    </button>`).join('');
  $$('#catBox .cat').forEach(b => b.onclick = () => pickCategory(b.dataset.key));
  // 默认打开第一个图位的模板预览
  S.activeSlot = S.activeSlot || null;
}

function pickCategory(key, silent) {
  S.cat = key;
  const c = curCat();
  if (!c) return;
  const subj = (c.subjects || [])[0];
  S.subject = subj ? subj.rel : null;
  S.sp.clear();
  if (!silent) toast('已切到' + c.label + '，主体与卖点已同步');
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
  const c = curCat();
  $('#subjectName').textContent = subj ? subj.label : (c?.subject || '未选择主体');
  $('#subjectMeta').textContent = subj ? (subj.alpha ? '透明通道已锁定 · 原始像素' : '无透明通道 · 不能发样') : '请上传商品照';
  $('#thumb').src = subj ? imgUrl(subj.rel) : '';
  $('#thumb').classList.toggle('empty', !subj);
  $('#nodeThumb').src = subj ? imgUrl(subj.rel) : '';
  $('#subjectSize').textContent = subj ? subj.size[0] + '×' + subj.size[1] : '—';
  const box = $('#subjectLib');
  box.innerHTML = (c?.subjects || []).map(s =>
    `<button class="subj-thumb ${s.rel === S.subject ? 'on' : ''}" data-rel="${esc(s.rel)}" title="${esc(s.label)}">
       <img src="${imgUrl(s.rel)}" alt="${esc(s.label)}"><span>${esc(s.label)}</span>
       ${s.alpha ? '' : '<i class="warn-dot" title="缺少透明通道"></i>'}
     </button>`).join('');
  $$('.subj-thumb', box).forEach(b => b.onclick = () => {
    S.subject = b.dataset.rel;
    renderSubject();
    auditSoon();
  });
  $('#cutHint').textContent = subj
    ? '商品本体像素已锁定；后续只生成背景、光影与融合层。'
    : '请先上传一张商品照并完成抠像。';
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

/* ---------------- 图位 ---------------- */
function renderSlots() {
  const slots = S.state.slots || [];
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
  const picked = slots.filter(s => S.slots.has(s.key));
  $('#slotPreview').innerHTML = picked.map((s, i) =>
    `<div class="pv-row"><span>${String(i + 1).padStart(2, '0')}</span>${esc(s.label)}<b>${esc(s.ratio)}</b></div>`
  ).join('') || '<div class="pv-empty">至少勾选 1 个图位</div>';
  renderSlotRef();
}

function activeSlot() {
  const first = (S.state.slots || []).find(s => S.slots.has(s.key));
  return S.activeSlot && S.slots.has(S.activeSlot) ? S.activeSlot : (first ? first.key : null);
}

function renderSlotRef() {
  const key = activeSlot();
  if (!key) {
    $('#slotRefThumb').className = 'ref-thumb empty';
    $('#slotRefThumb').textContent = '先勾选图位';
    return;
  }
  const slot = (S.state.slots || []).find(s => s.key === key);
  const rel = S.slotRefs[key] || slot?.preset;
  $('#slotRefThumb').className = 'ref-thumb';
  $('#slotRefThumb').innerHTML = rel
    ? `<img src="${imgUrl(rel)}" alt="${esc(slot?.label || '')}模板">`
    : '无模板';
  $('#slotRefHint').textContent = S.slotRefs[key]
    ? `已上传自定义模板：${key}`
    : '预设只是构图示意；图生图时会作为第 2 张参考图送入模型。';
}

/* ---------------- 叙事 / 机位 / 光位 ---------------- */
function renderNarratives() {
  const list = S.state.narratives || [];
  $('#narrBox').innerHTML = list.map(n =>
    `<button class="nar" data-k="${n.key}" aria-pressed="${S.narrative === n.key}">
      <b>${esc(n.label)}</b><small>${esc(n.audience)}</small></button>`).join('');
  $$('#narrBox .nar').forEach(b => b.onclick = () => {
    S.narrative = b.dataset.k;
    renderNarratives();
    paintSummary();
  });
}

function renderSelects() {
  $('#camera').innerHTML = (S.state.cameras || []).map(c =>
    `<option value="${c.key}" ${c.key === S.camera ? 'selected' : ''}>${esc(c.label)}</option>`).join('');
  $('#light').innerHTML = (S.state.lights || []).map(l =>
    `<option value="${l.key}" ${l.key === S.light ? 'selected' : ''}>${esc(l.label)}</option>`).join('');
  $('#ratio').innerHTML = (S.state.ratios || ['1:1']).map(r =>
    `<option value="${r}" ${r === S.ratio ? 'selected' : ''}>${r}${r === '1:1' ? ' 方图' : r === '3:4' ? ' 竖版' : ' 横版'}</option>`).join('');
  $('#camera').onchange = e => { S.camera = e.target.value; renderRefThumbs(); paintSummary(); };
  $('#light').onchange = e => { S.light = e.target.value; renderRefThumbs(); paintSummary(); };
  $('#ratio').onchange = e => { S.ratio = e.target.value; paintSummary(); };
  renderMode();
  renderRefThumbs();
}

function renderMode() {
  const modes = S.state.modes || [];
  $('#modeBox').innerHTML = modes.map(m =>
    `<button class="mode" data-m="${m.key}" aria-pressed="${S.mode === m.key}" title="${esc(m.note)}">${esc(m.label)}</button>`).join('');
  $$('#modeBox .mode').forEach(b => b.onclick = () => {
    S.mode = b.dataset.m;
    renderMode();
    $('#modePill').textContent = (modes.find(m => m.key === S.mode) || {}).label || '';
    toast((modes.find(m => m.key === S.mode) || {}).note || '');
  });
  $('#modePill').textContent = (modes.find(m => m.key === S.mode) || {}).label || '像素锁定';
}

function renderRefThumbs() {
  const cam = (S.state.cameras || []).find(c => c.key === S.camera) || {};
  const light = (S.state.lights || []).find(l => l.key === S.light) || {};
  const camRel = S.cameraRefs[S.camera] || cam.preset;
  const lightRel = S.lightRefs[S.light] || light.preset;
  $('#cameraRefThumb').innerHTML = camRel ? `<img src="${imgUrl(camRel)}" alt="机位参考">` : '';
  $('#lightRefThumb').innerHTML = lightRel ? `<img src="${imgUrl(lightRel)}" alt="光位参考">` : '';
}

/* ---------------- 纹样 ---------------- */
function renderMotifs() {
  $('#motifChips').innerHTML = (S.state.motifs || []).map(m =>
    `<button class="chip sm" data-m="${esc(m)}" aria-pressed="${S.motif === m}">${esc(m)}</button>`).join('');
  $$('#motifChips .chip').forEach(b => b.onclick = () => {
    S.motif = S.motif === b.dataset.m ? '' : b.dataset.m;
    if (S.motif) { S.motifPath = ''; $('#motifThumb').classList.remove('on'); }
    S.motifPreset = S.motif ? ((S.state.motif_presets || []).find(p => p.key === S.motif) || {}).rel : '';
    if (S.motifPreset) {
      $('#motifThumb').src = imgUrl(S.motifPreset);
      $('#motifThumb').classList.add('on');
    }
    renderMotifs();
    paintSummary();
    auditSoon();
  });
  $('#motifPresets').innerHTML = (S.state.motif_presets || []).map(p =>
    `<button data-mp="${esc(p.key)}" aria-pressed="${S.motif === p.key}">
       ${p.rel ? `<img src="${imgUrl(p.rel)}" alt="${esc(p.label)}">` : esc(p.label)}
     </button>`).join('');
  $$('#motifPresets button').forEach(b => b.onclick = () => {
    const k = b.dataset.mp;
    S.motif = S.motif === k ? '' : k;
    S.motifPath = '';
    S.motifPreset = S.motif ? ((S.state.motif_presets || []).find(p => p.key === k) || {}).rel : '';
    if (S.motifPreset) {
      $('#motifThumb').src = imgUrl(S.motifPreset);
      $('#motifThumb').classList.add('on');
    } else {
      $('#motifThumb').classList.remove('on');
    }
    renderMotifs();
    paintSummary();
    auditSoon();
  });
}

/* ---------------- 汇总 ---------------- */
function paintSummary() {
  const c = curCat();
  $('#nodeSp').innerHTML = S.sp.size
    ? [...S.sp].map(t => `<span class="chip sm on">${esc(t)}</span>`).join('')
    : '<span class="muted">尚未选择卖点</span>';
  $('#nodeScene').innerHTML = `
    <div class="row"><span>叙事</span><b>${esc((S.state.narratives || []).find(n => n.key === S.narrative)?.label || '标准商拍')}</b></div>
    <div class="row"><span>机位</span><b>${esc((S.state.cameras || []).find(n => n.key === S.camera)?.label || '正视')}</b></div>
    <div class="row"><span>光位</span><b>${esc((S.state.lights || []).find(n => n.key === S.light)?.label || '自然侧光')}</b></div>
    <div class="row"><span>画幅</span><b>${esc(S.ratio)}</b></div>`;
  $('#outCount').textContent = S.slots.size;
  $('#willGen').textContent = S.slots.size;
  $('#sumSubject').textContent = curSubject()?.label || '未选择';
  $('#sumPoints').textContent = S.sp.size ? [...S.sp].join('、') : '未选';
  $('#sumNarr').textContent = (S.state.narratives || []).find(n => n.key === S.narrative)?.label || '—';
  $('#sumSlots').textContent = S.slots.size + ' 张';
  $('#nodeNarr').textContent = c?.label || '';
  drawWires();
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

/* ---------------- 出图 ---------------- */
async function placeOrder() {
  if (S.busy) return;
  if (!S.subject) return toast('请先选择或上传商品主体', 'err');
  if (!S.slots.size) return toast('请至少选择一个图位', 'err');
  if (S.sp.size < 3) toast('建议选 3–5 个卖点，当前 ' + S.sp.size + ' 个', 'warn');
  setBusy(true, '发样中：生成背景 → 合成 → 校验');
  setView('gallery');
  $('#gallery').innerHTML = [...S.slots].map(() => '<div class="skeleton"></div>').join('');
  $('#galleryEmpty').style.display = 'none';
  const t0 = Date.now();
  try {
    const r = await api('/api/order', {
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
      motif_path: S.motifPath || S.motifPreset || '',
      user_prompt: S.userPrompt,
      provider: S.provider,
      mode: S.mode,
      slot_refs: S.slotRefs,
      camera_refs: S.cameraRefs,
      light_refs: S.lightRefs,
    }, 'POST');
    S.order = r;
    renderGallery(r);
    renderAudit(r.audit || { ok: true, issues: [], conflicts: [] });
    $('#status').textContent = '完成 · ' + r.items.length + ' 张 · ' + ((Date.now() - t0) / 1000).toFixed(1) + ' 秒';
    if (r.errors?.length) {
      $('#status').className = 'status err';
      $('#status').textContent += ' · ' + r.errors.length + ' 张失败';
    }
    loadOrders();
  } catch (e) {
    $('#gallery').innerHTML = '<div class="empty"><div><span class="big">未 发 样</span>' + esc(e.message) + '</div></div>';
    $('#status').className = 'status err';
    $('#status').textContent = '发样被拦下：' + e.message;
    if (e.data?.audit) renderAudit(e.data.audit);
  } finally {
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
  $$('[data-regen]').forEach(b => b.onclick = () => regenerate(b.dataset.regen, b));
  renderShelf(items);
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
    toast('已切到「' + ((S.state.narratives || []).find(n => n.key === S.narrative)?.label || '') + '」，点发样重出');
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
  }).join('') : '<div class="pv-empty">还没有来样单</div>';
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
  setView('gallery');
  toast('已载入来样单 ' + o.id);
}

/* ---------------- 设置 ---------------- */
async function openSettings() {
  try {
    const cfg = await api('/api/config');
    $('#cfgJson').value = JSON.stringify({ default: cfg.default, providers: cfg.providers }, null, 2);
    $('#modal').classList.add('on');
  } catch (e) {
    toast('读取配置失败：' + e.message, 'err');
  }
}

async function saveSettings() {
  let cfg;
  try {
    cfg = JSON.parse($('#cfgJson').value);
  } catch (e) {
    return toast('JSON 格式错误：' + e.message, 'err');
  }
  try {
    await api('/api/config', cfg, 'POST');
    toast('配置已保存到本机 config.json');
    $('#modal').classList.remove('on');
    await loadProviders();
  } catch (e) {
    toast('保存失败：' + e.message, 'err');
  }
}

/* ---------------- 视图 ---------------- */
function setView(v) {
  $$('.nav a').forEach(a => a.classList.toggle('on', a.dataset.view === v));
  $$('.view').forEach(el => el.classList.toggle('on', el.id === 'view-' + v));
  if (v === 'work') requestAnimationFrame(drawWires);
}

/* ---------------- 编排连线 ---------------- */
function drawWires() {
  const svg = $('#wire');
  if (!svg || getComputedStyle(svg).display === 'none') return;
  const board = $('#board').getBoundingClientRect();
  const n = k => {
    const el = document.querySelector(`.node[data-node="${k}"]`);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left - board.left, y: r.top - board.top, w: r.width, h: r.height };
  };
  const d = n(4);
  if (!d) return;
  svg.setAttribute('viewBox', `0 0 ${board.width} ${board.height}`);
  svg.innerHTML = [1, 2, 3].map(k => {
    const p = n(k);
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
  on('#btnExport', exportZip);
  on('#btnExport2', exportZip);
  on('#btnExport3', exportZip);
  on('#btnSet', openSettings);
  on('#btnSet2', openSettings);
  on('#btnSaveCfg', saveSettings);
  on('#btnCloseModal', () => $('#modal').classList.remove('on'));
  $('#modal').onclick = e => { if (e.target.id === 'modal') $('#modal').classList.remove('on'); };
  $('#provider').onchange = e => { S.provider = e.target.value; };
  $('#sku').oninput = e => { S.sku = e.target.value.trim() || 'LAIYANG-001'; };
  $('#userPrompt').oninput = e => {
    S.userPrompt = e.target.value;
    $('#promptCount').textContent = e.target.value.length;
  };
  on('#btnUploadAct', () => $('#fileInput').click());
  $('#fileInput').onchange = upload;
  on('#btnMotifUp', () => $('#motifFile').click());
  $('#motifFile').onchange = uploadMotif;
  on('#btnMotifClear', () => {
    S.motif = ''; S.motifPath = ''; S.motifPreset = '';
    $('#motifThumb').classList.remove('on');
    $('#motifThumb').src = '';
    renderMotifs(); paintSummary();
  });
  on('#spClear', () => { S.sp.clear(); renderPoints(); paintSummary(); auditSoon(); });
  on('#btnFocus', () => {
    document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.();
  });
  on('#btnSlotRefUp', () => $('#slotRefFile').click());
  $('#slotRefFile').onchange = async e => {
    const f = e.target.files[0];
    if (!f) return;
    const key = activeSlot();
    if (!key) return toast('先勾选一个图位', 'warn');
    const r = await uploadRef(f, 'slot');
    if (r) {
      S.slotRefs[key] = r.rel;
      renderSlotRef();
      toast('已替换「' + ((S.state.slots || []).find(s => s.key === key) || {}).label + '」模板');
    }
  };
  $$('[data-up]').forEach(b => b.onclick = () => {
    const kind = b.dataset.up;
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.onchange = async () => {
      const f = input.files[0];
      if (!f) return;
      const r = await uploadRef(f, kind);
      if (!r) return;
      if (kind === 'camera') S.cameraRefs[S.camera] = r.rel;
      else S.lightRefs[S.light] = r.rel;
      renderRefThumbs();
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
  on('#btnDemo', () => {
    const s = (curCat()?.subjects || [])[0];
    if (s) { S.subject = s.rel; renderSubject(); }
  });
  window.addEventListener('resize', () => drawWires());
  initDrag();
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
    $('#nodeThumb').src = r.url;
    $('#subjectMeta').textContent = '透明通道已锁定 · ' + r.method;
    $('#cutHint').textContent = '抠像完成。商品本体不会进入生成模型。';
    toast('抠像完成：' + r.method);
  } catch (err) {
    $('#subjectMeta').textContent = '抠像失败';
    $('#cutHint').textContent = '抠像失败：' + err.message;
    toast('抠像失败：' + err.message, 'err');
  }
}

async function uploadMotif(e) {
  const f = e.target.files[0];
  if (!f) return;
  const b64 = await new Promise(res => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(f); });
  try {
    const r = await api('/api/motif', { image: b64 }, 'POST');
    S.motifPath = r.path;
    S.motif = '自定义纹样';
    $('#motifThumb').src = r.url;
    $('#motifThumb').classList.add('on');
    renderMotifs();
    paintSummary();
    toast('纹样已上传，只叠背景层');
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

/* ---------------- 节点拖拽 ---------------- */
function layoutNodes(reset) {
  const box = $('#nodes');
  if (!box) return;
  const w = Math.max(box.clientWidth, 860);
  const h = Math.max(box.clientHeight, 600);
  const base = { 1: [0.03, 0.05], 2: [0.53, 0.03], 3: [0.03, 0.56], 4: [0.53, 0.56] };
  Object.keys(base).forEach(k => {
    const el = document.querySelector(`.node[data-node="${k}"]`);
    if (!el) return;
    if (!el.dataset.placed || reset) {
      el.style.left = Math.round(w * base[k][0]) + 'px';
      el.style.top = Math.round(h * base[k][1]) + 'px';
      el.dataset.placed = '1';
    }
  });
  drawWires();
}

function initDrag() {
  $$('.node').forEach(el => {
    el.addEventListener('pointerdown', e => {
      if (innerWidth <= 1100) return;
      if (e.target.closest('button,textarea,input,select,.chip,a')) return;
      const box = $('#nodes').getBoundingClientRect();
      const r = el.getBoundingClientRect();
      const ox = e.clientX - r.left, oy = e.clientY - r.top;
      el.classList.add('dragging');
      el.setPointerCapture(e.pointerId);
      const move = ev => {
        el.style.left = Math.max(0, ev.clientX - box.left - ox) + 'px';
        el.style.top = Math.max(0, ev.clientY - box.top - oy) + 'px';
        drawWires();
      };
      const up = ev => {
        el.classList.remove('dragging');
        try { el.releasePointerCapture(ev.pointerId); } catch (_) {}
        el.removeEventListener('pointermove', move);
        el.removeEventListener('pointerup', up);
      };
      el.addEventListener('pointermove', move);
      el.addEventListener('pointerup', up);
    });
  });
}

function renderAll() {
  renderNarratives();
  renderSelects();
  $('#sku').value = S.sku;
  paintSummary();
  runAudit();
  requestAnimationFrame(() => { layoutNodes(true); drawWires(); });
}

boot();
