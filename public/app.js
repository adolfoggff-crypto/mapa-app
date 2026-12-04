// Mi patrimonio — todo tu dinero invertido en un solo sitio, en EUR y en directo.
// Las posiciones se guardan SOLO en este navegador (localStorage). Exporta una copia de vez en cuando.

const KEY_POS = 'patrimonio.positions.v1';
const KEY_HIST = 'patrimonio.history.v1';
const KEY_PREFS = 'patrimonio.prefs.v1';
const REFRESH_MS = 60_000;

const CATEGORIES = ['Acciones', 'ETFs', 'Fondos', 'Cripto', 'Efectivo', 'Otros'];
const KNOWN_PLATFORMS = ['Revolut', 'MyInvestor', 'CaixaBank', 'Trade Republic'];
const YAHOO_TYPE_TO_CATEGORY = {
  EQUITY: 'Acciones',
  ETF: 'ETFs',
  MUTUALFUND: 'Fondos',
  CRYPTOCURRENCY: 'Cripto',
  CURRENCY: 'Efectivo',
};

// ---------- utilidades ----------
const $ = (sel, root = document) => root.querySelector(sel);
const eur = new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR' });
const eurShort = new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR', notation: 'compact', maximumFractionDigits: 1 });
const num = new Intl.NumberFormat('es-ES', { maximumFractionDigits: 6 });
const pctFmt = new Intl.NumberFormat('es-ES', { style: 'percent', minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: 'always' });
const pctPlain = new Intl.NumberFormat('es-ES', { style: 'percent', maximumFractionDigits: 1 });
const signedEur = (v) => (v > 0 ? '+' : '') + eur.format(v);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
const today = () => new Date().toLocaleDateString('sv-SE'); // AAAA-MM-DD local

function load(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}
function save(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    setStatus('No se pudo guardar en el navegador', true);
  }
}

// ---------- estado ----------
let positions = load(KEY_POS, []);
let history = load(KEY_HIST, []);
let prefs = load(KEY_PREFS, { privacy: false, range: 0 });
let quotes = {}; // símbolo -> cotización
let quoteErrors = {};
let lastUpdate = null;
let loading = false;

// Colores: siguen a la entidad, nunca al orden.
function platformColor(name) {
  const order = [...KNOWN_PLATFORMS];
  for (const p of positions) if (!order.includes(p.platform)) order.push(p.platform);
  const i = order.indexOf(name);
  return i >= 0 && i < 8 ? `var(--series-${i + 1})` : 'var(--series-other)';
}
const categoryColor = (c) => {
  const i = CATEGORIES.indexOf(c);
  return i >= 0 ? `var(--series-${i + 1})` : 'var(--series-other)';
};

// ---------- cálculo ----------
function evaluate(p) {
  if (p.mode === 'manual') {
    const value = Number(p.value) || 0;
    return { value, prev: value, live: false, ok: true };
  }
  const q = quotes[p.symbol];
  if (!q) return { value: 0, prev: 0, live: true, ok: false, error: quoteErrors[p.symbol] };
  const qty = Number(p.quantity) || 0;
  return { value: qty * q.priceEUR, prev: qty * q.prevCloseEUR, live: true, ok: true, q };
}

function totals() {
  let value = 0, prev = 0, invested = 0, valueWithCost = 0, missing = 0;
  const byPlatform = new Map();
  const byCategory = new Map();
  for (const p of positions) {
    const e = evaluate(p);
    if (!e.ok) { missing++; continue; }
    value += e.value;
    prev += e.prev;
    if (Number(p.invested) > 0) {
      invested += Number(p.invested);
      valueWithCost += e.value;
    }
    byPlatform.set(p.platform, (byPlatform.get(p.platform) || 0) + e.value);
    byCategory.set(p.category, (byCategory.get(p.category) || 0) + e.value);
  }
  return { value, day: value - prev, prev, invested, pl: valueWithCost - invested, missing, byPlatform, byCategory };
}

// ---------- precios ----------
async function refresh() {
  const symbols = [...new Set(positions.filter((p) => p.mode === 'live' && p.symbol).map((p) => p.symbol))];
  if (!symbols.length) { render(); return; }
  if (loading) return;
  loading = true;
  $('#btn-refresh').classList.add('spin');
  setStatus('Actualizando…');
  try {
    const res = await fetch(`api/quotes?symbols=${encodeURIComponent(symbols.join(','))}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
    quotes = { ...quotes, ...data.quotes };
    quoteErrors = data.errors || {};
    for (const s of Object.keys(quoteErrors)) delete quotes[s];
    lastUpdate = new Date();
    const failed = Object.keys(quoteErrors).length;
    setStatus(failed ? `${failed} sin precio` : `Actualizado ${lastUpdate.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })}`, failed > 0);
    recordHistory();
  } catch (e) {
    setStatus('Sin conexión con precios', true);
    console.error(e);
  } finally {
    loading = false;
    $('#btn-refresh').classList.remove('spin');
    render();
  }
}

function recordHistory() {
  const t = totals();
  if (t.missing || !positions.length) return; // no guardar fotos incompletas
  const d = today();
  const last = history.at(-1);
  if (last && last.d === d) last.v = t.value;
  else history.push({ d, v: t.value });
  if (history.length > 3000) history = history.slice(-3000);
  save(KEY_HIST, history);
}

function setStatus(text, isError = false) {
  const el = $('#status');
  el.textContent = text;
  el.classList.toggle('err', isError);
}

// ---------- render ----------
function render() {
  const t = totals();
  const hasAny = positions.length > 0;

  $('#total').textContent = hasAny ? eur.format(t.value) : eur.format(0);
  const dayPct = t.prev ? t.day / t.prev : 0;
  setDelta($('#day'), hasAny ? t.day : null, dayPct);
  setDelta($('#pl'), t.invested ? t.pl : null, t.invested ? t.pl / t.invested : 0);
  $('#invested').textContent = t.invested ? eur.format(t.invested) : '—';

  renderBreakdown($('#by-platform'), t.byPlatform, t.value, platformColor);
  renderBreakdown($('#by-category'), t.byCategory, t.value, categoryColor);
  renderPositions();
  renderHistory();
}

function setDelta(el, value, pct) {
  el.classList.remove('up', 'down');
  if (value == null) { el.textContent = '—'; return; }
  const arrow = value > 0.005 ? '▲' : value < -0.005 ? '▼' : '';
  el.innerHTML = `${arrow} <span class="money">${esc(signedEur(value))}</span> (${esc(pctFmt.format(pct || 0))})`;
  if (arrow === '▲') el.classList.add('up');
  if (arrow === '▼') el.classList.add('down');
}

function renderBreakdown(root, map, total, colorOf) {
  const entries = [...map.entries()].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  if (!entries.length || total <= 0) {
    root.innerHTML = '<p class="muted">Añade posiciones para ver el reparto.</p>';
    return;
  }
  root.innerHTML = `
    <div class="stack" role="img" aria-label="Reparto">
      ${entries.map(([k, v]) => `<div style="flex:${v};background:${colorOf(k)}" data-tip="${esc(k)}|${v}|${v / total}"></div>`).join('')}
    </div>
    <ul class="legend">
      ${entries.map(([k, v]) => `
        <li><span class="swatch" style="background:${colorOf(k)}"></span>
        <span>${esc(k)}</span><span class="money">${esc(eur.format(v))}</span><span class="pct">${esc(pctPlain.format(v / total))}</span></li>`).join('')}
    </ul>`;
}

function renderPositions() {
  const root = $('#positions');
  if (!positions.length) {
    root.innerHTML = `
      <div class="empty-state">
        <p>Empieza añadiendo lo que tienes en cada app. Ideas:</p>
        <ul>
          <li><b>Revolut</b> — acciones por ticker (<i>AAPL</i>, <i>TSLA</i>), ETFs y cripto (<i>BTC-EUR</i>, <i>ETH-EUR</i>). Las "Cuentas remuneradas/Flexible" ponlas como saldo manual.</li>
          <li><b>MyInvestor</b> — busca tus fondos indexados por su <b>ISIN</b> (lo ves en la ficha del fondo, p. ej. <i>IE00B03HD191</i>) y pon tus participaciones.</li>
          <li><b>CaixaBank</b> — cuentas y depósitos como saldo manual; fondos o planes de pensiones por ISIN, o como valor manual si no aparecen.</li>
          <li><b>Trade Republic</b> — acciones y ETFs por <b>ISIN</b> (sale en la ficha de cada valor, p. ej. <i>IE00B4L5Y983</i>), cripto como <i>BTC-EUR</i>. El efectivo remunerado, como saldo manual.</li>
        </ul>
      </div>`;
    return;
  }
  const groups = new Map();
  for (const p of positions) {
    if (!groups.has(p.platform)) groups.set(p.platform, []);
    groups.get(p.platform).push(p);
  }
  const rows = [];
  const sortedGroups = [...groups.entries()]
    .map(([name, list]) => [name, list, list.reduce((s, p) => s + evaluate(p).value, 0)])
    .sort((a, b) => b[2] - a[2]);
  for (const [name, list, sum] of sortedGroups) {
    list.sort((a, b) => evaluate(b).value - evaluate(a).value);
    rows.push(`<div class="group"><div class="group-head"><span class="swatch" style="background:${platformColor(name)}"></span>${esc(name)}<span class="money">${esc(eur.format(sum))}</span></div>`);
    for (const p of list) rows.push(positionRow(p));
    rows.push('</div>');
  }
  root.innerHTML = rows.join('');
}

function positionRow(p) {
  const e = evaluate(p);
  let sub, chg = '';
  if (p.mode === 'manual') {
    sub = `${esc(p.category)} · saldo manual`;
  } else if (!e.ok) {
    sub = `${esc(p.symbol)} · <span class="warn">${esc(e.error ? 'sin precio: ' + e.error : 'cargando…')}</span>`;
  } else {
    sub = `${esc(num.format(p.quantity))} × <span class="money">${esc(formatPrice(e.q))}</span>`;
    const dp = e.q.prevCloseEUR ? e.q.priceEUR / e.q.prevCloseEUR - 1 : 0;
    chg = `<span class="${dp > 0 ? 'up' : dp < 0 ? 'down' : 'muted'}">${esc(pctFmt.format(dp))} hoy</span>`;
  }
  const inv = Number(p.invested);
  if (inv > 0 && e.ok) {
    const pl = e.value - inv;
    chg += `${chg ? ' · ' : ''}<span class="${pl >= 0 ? 'up' : 'down'}">${esc(pctFmt.format(pl / inv))} total</span>`;
  }
  return `
    <div class="pos" data-id="${esc(p.id)}" tabindex="0" role="button" aria-label="Editar ${esc(p.name || p.symbol)}">
      <div class="name">${esc(p.name || p.symbol)}</div>
      <div class="val money">${e.ok ? esc(eur.format(e.value)) : '—'}</div>
      <div class="sub">${sub}</div>
      <div class="chg">${chg}</div>
    </div>`;
}

function formatPrice(q) {
  const local = new Intl.NumberFormat('es-ES', { style: 'currency', currency: q.currency, maximumSignificantDigits: 6 }).format(q.price);
  return q.currency === 'EUR' ? local : `${local} (${eur.format(q.priceEUR)})`;
}

// ---------- gráfico de evolución ----------
function renderHistory() {
  const root = $('#history');
  let data = history.map((h) => ({ d: new Date(h.d + 'T12:00:00'), v: h.v }));
  if (prefs.range) {
    const from = Date.now() - prefs.range * 86400000;
    data = data.filter((p) => p.d.getTime() >= from);
  }
  for (const b of document.querySelectorAll('[data-range]')) b.setAttribute('aria-pressed', String(Number(b.dataset.range) === prefs.range));

  if (data.length < 2) {
    root.innerHTML = `<div class="empty">${history.length < 2
      ? 'La evolución se irá dibujando sola: cada día que abras la app se guarda una foto del total.'
      : 'Aún no hay datos suficientes en este rango.'}</div>`;
    return;
  }

  const W = root.clientWidth || 600, H = root.clientHeight || 200;
  const m = { t: 10, r: 8, b: 22, l: 52 };
  const xs = data.map((p) => p.d.getTime());
  const vs = data.map((p) => p.v);
  let lo = Math.min(...vs), hi = Math.max(...vs);
  const pad = (hi - lo) * 0.1 || hi * 0.02 || 1;
  lo -= pad; hi += pad;
  const x0 = xs[0], x1 = xs.at(-1);
  const X = (t) => m.l + ((t - x0) / (x1 - x0)) * (W - m.l - m.r);
  const Y = (v) => m.t + (1 - (v - lo) / (hi - lo)) * (H - m.t - m.b);

  const ticks = 4;
  const gy = Array.from({ length: ticks }, (_, i) => lo + ((hi - lo) * i) / (ticks - 1));
  const path = data.map((p, i) => `${i ? 'L' : 'M'}${X(p.d.getTime()).toFixed(1)},${Y(p.v).toFixed(1)}`).join('');
  const area = `${path}L${X(x1).toFixed(1)},${H - m.b}L${X(x0).toFixed(1)},${H - m.b}Z`;
  const dfmt = new Intl.DateTimeFormat('es-ES', { day: 'numeric', month: 'short' });

  root.innerHTML = `
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Evolución del valor total">
      <g class="axis">
        ${gy.map((v) => `<line class="gridline" x1="${m.l}" x2="${W - m.r}" y1="${Y(v)}" y2="${Y(v)}"/><text class="money" x="${m.l - 6}" y="${Y(v) + 4}" text-anchor="end">${esc(eurShort.format(v))}</text>`).join('')}
        <text x="${m.l}" y="${H - 4}">${esc(dfmt.format(data[0].d))}</text>
        <text x="${W - m.r}" y="${H - 4}" text-anchor="end">${esc(dfmt.format(data.at(-1).d))}</text>
      </g>
      <path class="area" d="${area}"/>
      <path class="line" d="${path}"/>
      <line class="cross" y1="${m.t}" y2="${H - m.b}" visibility="hidden"/>
      <circle class="dot" r="4.5" visibility="hidden"/>
      <rect x="${m.l}" y="0" width="${W - m.l - m.r}" height="${H}" fill="transparent" class="hit"/>
    </svg>`;

  const svg = root.querySelector('svg');
  const cross = svg.querySelector('.cross');
  const dot = svg.querySelector('.dot');
  const hit = svg.querySelector('.hit');
  const hide = () => { cross.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden'); hideTip(); };
  const move = (ev) => {
    const r = svg.getBoundingClientRect();
    const px = ((ev.clientX - r.left) / r.width) * W;
    let best = 0;
    for (let i = 1; i < data.length; i++) if (Math.abs(X(xs[i]) - px) < Math.abs(X(xs[best]) - px)) best = i;
    const p = data[best];
    const cx = X(xs[best]), cy = Y(p.v);
    cross.setAttribute('x1', cx); cross.setAttribute('x2', cx); cross.setAttribute('visibility', 'visible');
    dot.setAttribute('cx', cx); dot.setAttribute('cy', cy); dot.setAttribute('visibility', 'visible');
    const prev = data[best - 1];
    const diff = prev ? `<div class="muted">${esc(signedEur(p.v - prev.v))} vs anterior</div>` : '';
    showTip(`<div class="muted">${esc(p.d.toLocaleDateString('es-ES', { day: 'numeric', month: 'long', year: 'numeric' }))}</div><b class="money">${esc(eur.format(p.v))}</b>${diff}`, ev.clientX, ev.clientY);
  };
  hit.addEventListener('pointermove', move);
  hit.addEventListener('pointerdown', move);
  hit.addEventListener('pointerleave', hide);
}

// ---------- tooltip ----------
const tip = $('#tooltip');
function showTip(html, x, y) {
  tip.innerHTML = html;
  tip.hidden = false;
  const w = tip.offsetWidth, h = tip.offsetHeight;
  let left = x + 14, top = y - h - 10;
  if (left + w > window.innerWidth - 8) left = x - w - 14;
  if (top < 8) top = y + 16;
  tip.style.left = `${Math.max(8, left)}px`;
  tip.style.top = `${top}px`;
}
function hideTip() { tip.hidden = true; }
document.addEventListener('pointermove', (ev) => {
  const seg = ev.target.closest?.('[data-tip]');
  if (!seg) { if (!ev.target.closest?.('.history')) hideTip(); return; }
  const [name, v, share] = seg.dataset.tip.split('|');
  showTip(`<b>${esc(name)}</b><div><span class="money">${esc(eur.format(Number(v)))}</span> · ${esc(pctPlain.format(Number(share)))}</div>`, ev.clientX, ev.clientY);
});

// ---------- diálogo ----------
const dlg = $('#dlg');
const form = $('#form');
let editingId = null;
let searchTimer = null;

$('select[name=category]').innerHTML = CATEGORIES.map((c) => `<option>${c}</option>`).join('');

function platformsList() {
  return [...new Set([...KNOWN_PLATFORMS, ...positions.map((p) => p.platform)])];
}

function setMode(mode) {
  form.mode.value = mode;
  for (const el of form.querySelectorAll('[data-show]')) el.hidden = el.dataset.show !== mode;
  form.symbol.required = mode === 'live';
  form.quantity.required = mode === 'live';
  form.value.required = mode === 'manual';
  if (mode === 'manual' && !editingId && form.category.value === 'Acciones') form.category.value = 'Efectivo';
}

function openDialog(p = null) {
  editingId = p?.id ?? null;
  form.reset();
  $('#platform-list').innerHTML = platformsList().map((x) => `<option value="${esc(x)}">`).join('');
  $('#dlg-title').textContent = p ? 'Editar posición' : 'Añadir posición';
  $('#btn-delete').hidden = !p;
  $('#results').innerHTML = '';
  $('#preview').textContent = '';
  if (p) {
    form.platform.value = p.platform;
    form.symbol.value = p.symbol || '';
    form.quantity.value = p.quantity ?? '';
    form.value.value = p.value ?? '';
    form.name.value = p.name || '';
    form.category.value = p.category;
    form.invested.value = p.invested ?? '';
  } else {
    form.category.value = 'Acciones';
  }
  setMode(p?.mode || 'live');
  dlg.showModal();
  if (!p) form.platform.focus();
}

form.addEventListener('change', (ev) => {
  if (ev.target.name === 'mode') setMode(ev.target.value);
});

$('#search').addEventListener('input', (ev) => {
  clearTimeout(searchTimer);
  const q = ev.target.value.trim();
  if (q.length < 2) { $('#results').innerHTML = ''; return; }
  searchTimer = setTimeout(() => doSearch(q), 300);
});

async function doSearch(q) {
  const list = $('#results');
  list.innerHTML = '<li><button type="button" disabled>Buscando…</button></li>';
  try {
    const res = await fetch(`api/search?q=${encodeURIComponent(q)}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    if (!data.results.length) {
      list.innerHTML = '<li><button type="button" disabled>Sin resultados. Prueba con el ISIN o el ticker, o añádelo como valor manual.</button></li>';
      return;
    }
    list.innerHTML = data.results
      .map((r, i) => `<li><button type="button" data-i="${i}"><span>${esc(r.name)}</span><small>${esc(r.symbol)} · ${esc(r.type || '')} · ${esc(r.exchange || '')}</small></button></li>`)
      .join('');
    list.onclick = (ev) => {
      const b = ev.target.closest('button[data-i]');
      if (!b) return;
      const r = data.results[Number(b.dataset.i)];
      form.symbol.value = r.symbol;
      form.name.value = r.name;
      if (YAHOO_TYPE_TO_CATEGORY[r.type]) form.category.value = YAHOO_TYPE_TO_CATEGORY[r.type];
      list.innerHTML = '';
      previewSymbol();
      form.quantity.focus();
    };
  } catch {
    list.innerHTML = '<li><button type="button" disabled>No se pudo buscar ahora mismo.</button></li>';
  }
}

async function previewSymbol() {
  const s = form.symbol.value.trim();
  const out = $('#preview');
  if (!s) { out.textContent = ''; return; }
  out.textContent = 'Comprobando precio…';
  try {
    const res = await fetch(`api/quotes?symbols=${encodeURIComponent(s)}`);
    const data = await res.json();
    const q = data.quotes?.[s];
    if (!q) throw new Error(data.errors?.[s] || data.error || 'sin precio');
    quotes[s] = q;
    out.textContent = `Precio actual: ${formatPrice(q)}`;
    if (!form.name.value) form.name.value = q.name;
  } catch (e) {
    out.textContent = `No encuentro precio para "${s}" (${e.message}). Revisa el símbolo o usa "valor manual".`;
  }
}
form.symbol.addEventListener('change', previewSymbol);

form.addEventListener('submit', (ev) => {
  ev.preventDefault();
  const mode = form.mode.value;
  const p = {
    id: editingId || uid(),
    platform: form.platform.value.trim(),
    mode,
    category: form.category.value,
    name: form.name.value.trim(),
    invested: form.invested.value === '' ? null : Number(form.invested.value),
  };
  if (mode === 'live') {
    p.symbol = form.symbol.value.trim().toUpperCase();
    p.quantity = Number(form.quantity.value);
    if (!p.name) p.name = quotes[p.symbol]?.name || p.symbol;
  } else {
    p.value = Number(form.value.value);
    if (!p.name) p.name = `${p.category} ${p.platform}`;
  }
  const i = positions.findIndex((x) => x.id === p.id);
  if (i >= 0) positions[i] = p;
  else positions.push(p);
  save(KEY_POS, positions);
  dlg.close();
  render();
  refresh();
});

$('#btn-cancel').addEventListener('click', () => dlg.close());
$('#btn-delete').addEventListener('click', () => {
  if (!editingId || !confirm('¿Eliminar esta posición?')) return;
  positions = positions.filter((p) => p.id !== editingId);
  save(KEY_POS, positions);
  dlg.close();
  render();
});

// ---------- acciones generales ----------
$('#btn-add').addEventListener('click', () => openDialog());
$('#btn-refresh').addEventListener('click', refresh);
$('#positions').addEventListener('click', (ev) => {
  const row = ev.target.closest('.pos');
  if (row) openDialog(positions.find((p) => p.id === row.dataset.id));
});
$('#positions').addEventListener('keydown', (ev) => {
  if ((ev.key === 'Enter' || ev.key === ' ') && ev.target.classList.contains('pos')) {
    ev.preventDefault();
    ev.target.click();
  }
});

function applyPrivacy() {
  document.body.classList.toggle('private', prefs.privacy);
  $('#btn-privacy').setAttribute('aria-pressed', String(prefs.privacy));
}
$('#btn-privacy').addEventListener('click', () => {
  prefs.privacy = !prefs.privacy;
  save(KEY_PREFS, prefs);
  applyPrivacy();
});

for (const b of document.querySelectorAll('[data-range]')) {
  b.addEventListener('click', () => {
    prefs.range = Number(b.dataset.range);
    save(KEY_PREFS, prefs);
    renderHistory();
  });
}

$('#btn-export').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify({ version: 1, exported: new Date().toISOString(), positions, history }, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `patrimonio-${today()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  $('.menu').open = false;
});

$('#file-import').addEventListener('change', async (ev) => {
  const file = ev.target.files[0];
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (!Array.isArray(data.positions)) throw new Error('Formato no válido');
    if (!confirm(`Se cargarán ${data.positions.length} posiciones y se reemplazarán las actuales. ¿Seguir?`)) return;
    positions = data.positions;
    history = Array.isArray(data.history) ? data.history : [];
    save(KEY_POS, positions);
    save(KEY_HIST, history);
    render();
    refresh();
  } catch (e) {
    alert(`No se pudo importar: ${e.message}`);
  } finally {
    ev.target.value = '';
    $('.menu').open = false;
  }
});

$('#btn-reset').addEventListener('click', () => {
  if (!confirm('Se borrarán todas tus posiciones y el historial de este navegador. ¿Seguro?')) return;
  positions = [];
  history = [];
  quotes = {};
  save(KEY_POS, positions);
  save(KEY_HIST, history);
  $('.menu').open = false;
  render();
});

document.addEventListener('click', (ev) => {
  const menu = $('.menu');
  if (menu.open && !menu.contains(ev.target)) menu.open = false;
});

let resizeTimer;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(renderHistory, 150);
});

// Actualización en directo: cada minuto mientras la pestaña está visible.
setInterval(() => { if (document.visibilityState === 'visible') refresh(); }, REFRESH_MS);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refresh(); });

applyPrivacy();
render();
refresh();
