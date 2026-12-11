// Mi patrimonio — todo tu dinero invertido en un solo sitio, en EUR y en directo.
// Las posiciones se guardan SOLO en este navegador (localStorage). Exporta una copia de vez en cuando.

import { nextOccurrence, occurrences } from './plans.js';

const KEY_POS = 'patrimonio.positions.v1';
const KEY_HIST = 'patrimonio.history.v1';
const KEY_PREFS = 'patrimonio.prefs.v1';
const KEY_QUOTES = 'patrimonio.quotes.v1'; // últimos precios buenos, por si Yahoo falla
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
let prefs = load(KEY_PREFS, { privacy: false, range: 'hoy' });
if (!prefs.hoySeen) { prefs.range = 'hoy'; prefs.hoySeen = true; save(KEY_PREFS, prefs); }
// símbolo -> cotización. Arranca con los últimos precios guardados (marcados como antiguos).
let quotes = Object.fromEntries(Object.entries(load(KEY_QUOTES, {})).map(([k, q]) => [k, { ...q, outdated: true }]));
let quoteErrors = {};
let intradayFailed = false;
let intraday = null; // { series: { símbolo: { t: [ms], p: [EUR] } }, errors }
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
const liveSymbols = () => [...new Set(positions.filter((p) => p.mode === 'live' && p.symbol).map((p) => p.symbol))];

async function loadIntraday() {
  const symbols = liveSymbols();
  if (!symbols.length) { intraday = { series: {}, errors: {} }; return; }
  try {
    const res = await fetch(`api/intraday?symbols=${encodeURIComponent(symbols.join(','))}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
    intraday = data;
    intradayFailed = false;
  } catch (e) {
    intradayFailed = true;
    console.error(e);
  }
}

async function refresh() {
  const symbols = liveSymbols();
  if (!symbols.length) { render(); applyPlans(); return; }
  if (loading) return;
  loading = true;
  $('#btn-refresh').classList.add('spin');
  setStatus('Actualizando…');
  try {
    const day = prefs.range === 'hoy' ? loadIntraday() : null;
    const res = await fetch(`api/quotes?symbols=${encodeURIComponent(symbols.join(','))}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
    const now = Date.now();
    for (const [sym, q] of Object.entries(data.quotes || {})) {
      // `stale` = el servidor no pudo actualizarlo y devuelve el último bueno
      quotes[sym] = q.stale
        ? { ...q, outdated: true, fetchedAt: quotes[sym]?.fetchedAt ?? null }
        : { ...q, outdated: false, fetchedAt: now };
    }
    quoteErrors = data.errors || {};
    for (const [sym, err] of Object.entries(quoteErrors)) {
      if (err === 'símbolo no encontrado' || !quotes[sym]) delete quotes[sym];
      else quotes[sym] = { ...quotes[sym], outdated: true }; // seguimos con el último precio
    }
    saveQuotes();
    lastUpdate = new Date();
    const hm = (d) => new Date(d).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
    const missing = symbols.filter((x) => !quotes[x]).length;
    const old = symbols.filter((x) => quotes[x]?.outdated).length;
    if (missing) setStatus(`${missing} sin precio`, true);
    else if (old) setStatus(`${old} sin actualizar`, true);
    else setStatus(`Actualizado ${hm(lastUpdate)}`);
    await applyPlans();
    recordHistory();
    await day;
  } catch (e) {
    for (const q of Object.values(quotes)) q.outdated = true;
    setStatus(Object.keys(quotes).length ? 'Sin conexión: últimos precios' : 'Sin conexión con precios', true);
    console.error(e);
  } finally {
    loading = false;
    $('#btn-refresh').classList.remove('spin');
    render();
  }
}

// ---------- aportaciones mensuales ----------
const dmyFmt = new Intl.DateTimeFormat('es-ES', { day: 'numeric', month: 'short', year: 'numeric' });
const fmtDay = (d) => dmyFmt.format(new Date(d + 'T12:00:00'));
const hasPlan = (p) => p.plan && Number(p.plan.amount) > 0;
let plansRunning = false;

/** Precio en EUR de un activo en una fecha pasada (cierre de ese día o el anterior). */
async function priceOn(p, d) {
  const q = quotes[p.symbol];
  if (!q || q.outdated) return null;
  if (d >= today()) return q.priceEUR;
  const days = (Date.now() - new Date(d + 'T12:00:00').getTime()) / 86400000;
  if (days < 3) return q.priceEUR; // muy reciente: vale el precio actual
  const range = days < 360 ? '1y' : '5y';
  try {
    const res = await fetch(`api/chart?symbol=${encodeURIComponent(p.symbol)}&range=${range}`);
    const c = await res.json();
    if (!res.ok || !c.t?.length) return null;
    const limit = new Date(d + 'T23:59:59').getTime();
    let price = null;
    for (let i = 0; i < c.t.length && c.t[i] <= limit; i++) price = c.p[i];
    if (price == null) price = c.p[0];
    const fx = q.price ? q.priceEUR / q.price : 1; // misma conversión que el precio actual
    return price * fx;
  } catch {
    return null;
  }
}

/** Suma las aportaciones que tocan desde la última vez. */
async function applyPlans() {
  if (plansRunning) return;
  plansRunning = true;
  let changed = false;
  try {
    for (const p of positions) {
      if (!hasPlan(p)) continue;
      const plan = p.plan;
      for (const d of occurrences(plan, plan.appliedUntil || today(), today())) {
        const amount = Number(plan.amount);
        const entry = { d, amount };
        if (p.mode === 'manual') {
          p.value = (Number(p.value) || 0) + amount;
        } else {
          const price = await priceOn(p, d);
          if (!price) break; // sin precio: se reintenta en la próxima actualización
          const qty = amount / price;
          p.quantity = (Number(p.quantity) || 0) + qty;
          Object.assign(entry, { qty, price });
        }
        if (p.invested != null && p.invested !== '') p.invested = Number(p.invested) + amount;
        plan.appliedUntil = d;
        plan.log = [...(plan.log || []), entry].slice(-240);
        changed = true;
      }
    }
  } finally {
    plansRunning = false;
  }
  if (changed) {
    save(KEY_POS, positions);
    render();
  }
}

function planSummary(p) {
  const plan = p.plan;
  const next = nextOccurrence(plan, plan.appliedUntil || today());
  const parts = [`día ${plan.day}`];
  parts.push(next ? `próxima: ${fmtDay(next)}` : 'terminada');
  parts.push(plan.end ? `hasta ${fmtDay(plan.end)}` : 'sin fecha de fin');
  return { next, text: parts.join(' · ') };
}

function renderPlans() {
  const list = positions.filter(hasPlan);
  $('#plans-card').hidden = !list.length;
  if (!list.length) return;
  const active = list.filter((p) => planSummary(p).next);
  const total = active.reduce((acc, p) => acc + Number(p.plan.amount), 0);
  $('#plans-total').textContent = `${eur.format(total)} / mes`;
  list.sort((a, b) => (planSummary(a).next || '9999').localeCompare(planSummary(b).next || '9999'));
  $('#plans').innerHTML = list.map((p) => {
    const sum = planSummary(p);
    const done = (p.plan.log || []).reduce((acc, e) => acc + e.amount, 0);
    return `
      <div class="plan-row" data-id="${esc(p.id)}" tabindex="0" role="button" aria-label="Editar aportación de ${esc(p.name)}">
        <div class="name">${esc(p.name || p.symbol)} <span class="muted">· ${esc(p.platform)}</span></div>
        <div class="amt money">${esc(eur.format(Number(p.plan.amount)))}</div>
        <div class="sub">${esc(sum.text)}${done ? ` · <span class="money">${esc(eur.format(done))}</span> aportados desde la app` : ''}</div>
      </div>`;
  }).join('');
}

function saveQuotes() {
  const keep = {};
  for (const sym of liveSymbols()) {
    const q = quotes[sym];
    if (q) { const { outdated, stale, ...rest } = q; keep[sym] = rest; }
  }
  save(KEY_QUOTES, keep);
}

function recordHistory() {
  const t = totals();
  if (t.missing || !positions.length) return; // no guardar fotos incompletas
  if (liveSymbols().some((x) => quotes[x]?.outdated)) return; // ni con precios antiguos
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
  renderPlans();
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
    const old = staleNote(e.q);
    const notUpdated = e.q.outdated
      ? `sin actualizar${e.q.fetchedAt ? ' desde ' + new Date(e.q.fetchedAt).toLocaleString('es-ES', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : ''}`
      : '';
    const warns = [old, notUpdated].filter(Boolean).map((w) => `<span class="warn">${esc(w)}</span>`).join(' · ');
    sub = `${esc(num.format(p.quantity))} × <span class="money">${esc(formatPrice(e.q))}</span> · ${esc(p.symbol)}${e.q.exchange ? ` (${esc(e.q.exchange)})` : ''}${warns ? ` · ${warns}` : ''}`;
    const dp = e.q.prevCloseEUR ? e.q.priceEUR / e.q.prevCloseEUR - 1 : 0;
    chg = `<span class="${dp > 0 ? 'up' : dp < 0 ? 'down' : 'muted'}">${esc(pctFmt.format(dp))} hoy</span>`;
  }
  const inv = Number(p.invested);
  if (inv > 0 && e.ok) {
    const pl = e.value - inv;
    chg += `${chg ? ' · ' : ''}<span class="${pl >= 0 ? 'up' : 'down'}">${esc(pctFmt.format(pl / inv))} total</span>`;
  }
  if (hasPlan(p) && planSummary(p).next) {
    chg += `${chg ? ' · ' : ''}<span class="muted">+<span class="money">${esc(eur.format(Number(p.plan.amount)))}</span>/mes</span>`;
  }
  return `
    <div class="pos" data-id="${esc(p.id)}" tabindex="0" role="button" aria-label="Editar ${esc(p.name || p.symbol)}">
      <div class="name">${esc(p.name || p.symbol)}</div>
      <div class="val money">${e.ok ? esc(eur.format(e.value)) : '—'}</div>
      <div class="sub">${sub}</div>
      <div class="chg">${chg}</div>
    </div>`;
}

// Días desde la última cotización (bolsas pequeñas pueden tener precios de hace días)
function staleDays(q) {
  if (!q?.time) return 0;
  return Math.floor((Date.now() - q.time) / 86400000);
}
function staleNote(q) {
  const d = staleDays(q);
  return d >= 4 ? `precio de hace ${d} días` : '';
}

function formatPrice(q) {
  const local = new Intl.NumberFormat('es-ES', { style: 'currency', currency: q.currency, maximumSignificantDigits: 6 }).format(q.price);
  return q.currency === 'EUR' ? local : `${local} (${eur.format(q.priceEUR)})`;
}

// ---------- gráfico de evolución ----------
// Valor de la cartera durante el día, a partir de los precios cada 5 minutos.
function intradaySeries() {
  if (!intraday) return { loading: true };
  const t0 = new Date().setHours(0, 0, 0, 0);
  const now = Date.now();
  let manual = 0;
  const live = [];
  for (const p of positions) {
    if (p.mode === 'manual') { manual += Number(p.value) || 0; continue; }
    const s = intraday.series[p.symbol];
    const q = quotes[p.symbol];
    if (!s && !q) return { missing: true };
    live.push({ qty: Number(p.quantity) || 0, s: s || { t: [], p: [] }, q, i: 0, cur: undefined });
  }
  // Precio de partida de cada valor: el último antes de hoy (≈ cierre de ayer)
  for (const l of live) {
    if (!l.s.t.length) { l.cur = l.q?.priceEUR; continue; } // fondos: un precio al día
    while (l.i < l.s.t.length && l.s.t[l.i] < t0) l.cur = l.s.p[l.i++];
    if (l.cur === undefined) l.cur = l.q?.prevCloseEUR ?? l.s.p[0];
  }
  const sum = () => live.reduce((acc, l) => acc + l.qty * (l.cur ?? 0), manual);
  const tt = totals();
  // Referencia = cierre anterior, el mismo que usa "Hoy" arriba (así cuadran)
  const ref = !tt.missing ? tt.prev : sum();

  const times = new Set();
  for (const l of live) for (const t of l.s.t) if (t >= t0 && t <= now) times.add(t);
  const grid = [...times].sort((a, b) => a - b);
  const data = [];
  for (const t of grid) {
    for (const l of live) while (l.i < l.s.t.length && l.s.t[l.i] <= t) l.cur = l.s.p[l.i++];
    data.push({ d: new Date(t), v: sum() });
  }
  if (!tt.missing && positions.length && data.length && now - data.at(-1).d.getTime() > 30_000) {
    data.push({ d: new Date(now), v: tt.value }); // el precio más reciente
  }
  return { data, ref };
}

function renderHistory() {
  const root = $('#history');
  for (const b of document.querySelectorAll('[data-range]')) b.setAttribute('aria-pressed', String(b.dataset.range === String(prefs.range)));

  if (prefs.range === 'hoy') {
    if (!positions.length) { root.innerHTML = '<div class="empty">Añade posiciones para ver cómo se mueve tu cartera durante el día.</div>'; return; }
    if (!liveSymbols().length) { root.innerHTML = '<div class="empty">Todas tus posiciones son saldos manuales, así que no se mueven durante el día. Añade acciones, ETFs, fondos o cripto para verlo en directo.</div>'; return; }
    const r = intradaySeries();
    if (r.loading || r.missing) {
      const why = intradayFailed || Object.keys(quoteErrors).length
        ? 'Ahora mismo no llegan los precios de hoy de algún valor (Yahoo está limitando las peticiones). Se reintentará solo cada minuto.'
        : 'Cargando precios de hoy…';
      root.innerHTML = `<div class="empty">${why}</div>`;
      return;
    }
    if (r.data.length < 2) {
      root.innerHTML = '<div class="empty">Hoy todavía no ha abierto ningún mercado de tus valores. El gráfico empezará a moverse cuando abran.</div>';
      return;
    }
    const tfmt = new Intl.DateTimeFormat('es-ES', { hour: '2-digit', minute: '2-digit' });
    drawChart(root, r.data, {
      ref: r.ref,
      refLabel: 'ayer',
      live: true,
      axisFmt: (d) => tfmt.format(d),
      tipDate: (d) => `Hoy, ${tfmt.format(d)}`,
      tipDiff: (p) => `${signedEur(p.v - r.ref)} (${pctFmt.format(r.ref ? p.v / r.ref - 1 : 0)}) vs ayer`,
    });
    return;
  }

  let data = history.map((h) => ({ d: new Date(h.d + 'T12:00:00'), v: h.v }));
  if (prefs.range) {
    const from = Date.now() - prefs.range * 86400000;
    data = data.filter((p) => p.d.getTime() >= from);
  }
  if (data.length < 2) {
    root.innerHTML = `<div class="empty">${history.length < 2
      ? 'La evolución se irá dibujando sola: cada día que abras la app se guarda una foto del total. Mientras tanto, mira "Hoy".'
      : 'Aún no hay datos suficientes en este rango.'}</div>`;
    return;
  }
  const dfmt = new Intl.DateTimeFormat('es-ES', { day: 'numeric', month: 'short' });
  drawChart(root, data, {
    axisFmt: (d) => dfmt.format(d),
    tipDate: (d) => d.toLocaleDateString('es-ES', { day: 'numeric', month: 'long', year: 'numeric' }),
    tipDiff: (p, prev) => (prev ? `${signedEur(p.v - prev.v)} vs anterior` : ''),
  });
}

function drawChart(root, data, opts) {
  const W = root.clientWidth || 600, H = root.clientHeight || 200;
  const m = { t: 10, r: 8, b: 22, l: 62 };
  const xs = data.map((p) => p.d.getTime());
  const vs = data.map((p) => p.v);
  if (opts.ref != null) vs.push(opts.ref);
  let lo = Math.min(...vs), hi = Math.max(...vs);
  const pad = (hi - lo) * 0.1 || hi * 0.02 || 1;
  lo -= pad; hi += pad;
  const x0 = xs[0], x1 = xs.at(-1);
  const X = (t) => m.l + ((t - x0) / (x1 - x0)) * (W - m.l - m.r);
  const Y = (v) => m.t + (1 - (v - lo) / (hi - lo)) * (H - m.t - m.b);

  const ticks = 4;
  const gy = Array.from({ length: ticks }, (_, i) => lo + ((hi - lo) * i) / (ticks - 1));
  const span = hi - lo;
  const cur = opts.currency || 'EUR';
  const digits = span < 1 ? 3 : span < 40 ? 2 : 0;
  const axisMoney = span < 4000
    ? new Intl.NumberFormat('es-ES', { style: 'currency', currency: cur, maximumFractionDigits: digits, minimumFractionDigits: digits })
    : new Intl.NumberFormat('es-ES', { style: 'currency', currency: cur, notation: 'compact', maximumFractionDigits: 1 });
  const valueFmt = new Intl.NumberFormat('es-ES', { style: 'currency', currency: cur, maximumSignificantDigits: Math.max(6, Math.ceil(Math.log10(Math.abs(hi) || 1)) + 2) });
  const moneyCls = opts.private === false ? '' : 'money';
  const path = data.map((p, i) => `${i ? 'L' : 'M'}${X(xs[i]).toFixed(1)},${Y(p.v).toFixed(1)}`).join('');
  const area = `${path}L${X(x1).toFixed(1)},${H - m.b}L${X(x0).toFixed(1)},${H - m.b}Z`;
  const refLine = opts.ref != null
    ? `<line class="refline" x1="${m.l}" x2="${W - m.r}" y1="${Y(opts.ref)}" y2="${Y(opts.ref)}"/>
       <text class="reflabel" x="${W - m.r}" y="${Y(opts.ref) - 5}" text-anchor="end">${esc(opts.refLabel)}</text>`
    : '';
  const last = data.at(-1);

  root.innerHTML = `
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Evolución del valor total">
      <g class="axis">
        ${gy.map((v) => `<line class="gridline" x1="${m.l}" x2="${W - m.r}" y1="${Y(v)}" y2="${Y(v)}"/><text class="${moneyCls}" x="${m.l - 6}" y="${Y(v) + 4}" text-anchor="end">${esc(axisMoney.format(v))}</text>`).join('')}
        <text x="${m.l}" y="${H - 4}">${esc(opts.axisFmt(data[0].d))}</text>
        <text x="${W - m.r}" y="${H - 4}" text-anchor="end">${esc(opts.axisFmt(last.d))}</text>
      </g>
      ${refLine}
      <path class="area" d="${area}"/>
      <path class="line" d="${path}"/>
      ${opts.live ? `<circle class="live-dot" cx="${X(x1)}" cy="${Y(last.v)}" r="4"/>` : ''}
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
    const diff = opts.tipDiff(p, data[best - 1]);
    showTip(`<div class="muted">${esc(opts.tipDate(p.d))}</div><b class="${moneyCls}">${esc(cur === 'EUR' && opts.private !== false ? eur.format(p.v) : valueFmt.format(p.v))}</b>${diff ? `<div class="muted ${moneyCls}">${esc(diff)}</div>` : ''}`, ev.clientX, ev.clientY);
  };
  hit.addEventListener('pointermove', move);
  hit.addEventListener('pointerdown', move);
  hit.addEventListener('pointerleave', hide);
}

// ---------- tooltip ----------
const tip = $('#tooltip');
function showTip(html, x, y) {
  const host = document.querySelector('dialog[open]') || document.body; // los diálogos tapan todo lo demás
  if (tip.parentElement !== host) host.append(tip);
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
  updateQuantityRequired();
  form.value.required = mode === 'manual';
  if (mode === 'manual' && !editingId && form.category.value === 'Acciones') form.category.value = 'Efectivo';
  updatePlanFields();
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
    fillPlanFields(p.plan);
  } else {
    form.category.value = 'Acciones';
  }
  if (!p) fillPlanFields(null);
  setMode(p?.mode || 'live');
  dlg.showModal();
  if (!p) form.platform.focus();
}

form.addEventListener('change', (ev) => {
  if (ev.target.name === 'mode') setMode(ev.target.value);
  if (ev.target.name?.startsWith('plan')) updatePlanFields();
});
form.addEventListener('input', (ev) => {
  if (ev.target.name?.startsWith('plan')) updatePlanFields();
});

function fillPlanFields(plan) {
  const on = Boolean(plan && Number(plan.amount) > 0);
  form.planOn.checked = on;
  form.planAmount.value = on ? plan.amount : '';
  form.planDay.value = on ? plan.day : new Date().getDate();
  form.planStart.value = on ? plan.start : today();
  form.planEnd.value = on && plan.end ? plan.end : '';
  form.planNoEnd.checked = !(on && plan.end);
  updatePlanFields();
}

/** Lee el plan del formulario (sin aplicar). Devuelve null si está desactivado. */
function readPlanFields() {
  if (!form.planOn.checked) return null;
  return {
    amount: Number(form.planAmount.value),
    day: Math.min(31, Math.max(1, Math.round(Number(form.planDay.value) || 1))),
    start: form.planStart.value || today(),
    end: form.planNoEnd.checked ? null : form.planEnd.value || null,
  };
}

function planFrom(oldPlan, edited) {
  // Si no cambia el calendario, se respeta lo ya aplicado. Si cambia (o es nuevo),
  // solo se sumarán las aportaciones a partir de hoy: lo anterior ya va en la cantidad.
  const same = oldPlan && oldPlan.day === edited.day && oldPlan.start === edited.start;
  return {
    ...edited,
    appliedUntil: same ? oldPlan.appliedUntil || today() : today(),
    log: oldPlan?.log || [],
  };
}

// Participaciones: obligatorias salvo que se ponga el valor en € o haya aportación mensual
function updateQuantityRequired() {
  const live = form.mode.value === 'live';
  form.quantity.required = live && !form.planOn.checked && !(Number(form.liveValue.value) > 0);
  form.quantity.placeholder = live && form.planOn.checked ? '0 si aún no tienes' : '';
}
form.liveValue.addEventListener('input', () => {
  if (form.liveValue.value !== '') form.quantity.value = '';
  updateQuantityRequired();
  const q = quotes[form.symbol.value.trim().toUpperCase()];
  const v = Number(form.liveValue.value);
  if (q?.priceEUR && v > 0) $('#preview').textContent = `≈ ${num.format(v / q.priceEUR)} participaciones a ${formatPrice(q)}`;
});
form.quantity.addEventListener('input', () => {
  if (form.quantity.value !== '') form.liveValue.value = '';
  updateQuantityRequired();
});

function updatePlanFields() {
  updateQuantityRequired();
  const on = form.planOn.checked;
  $('#plan-fields').hidden = !on;
  form.planAmount.required = on;
  form.planEnd.disabled = form.planNoEnd.checked;
  form.planEnd.required = on && !form.planNoEnd.checked;
  form.planEnd.min = form.planStart.value || '';
  const hint = $('#plan-hint');
  if (!on) { hint.textContent = ''; return; }
  const edited = readPlanFields();
  const old = positions.find((x) => x.id === editingId)?.plan;
  const plan = planFrom(old, edited);
  const next = nextOccurrence(plan, plan.appliedUntil);
  const what = form.mode.value === 'manual' ? 'se sumará al saldo' : 'se comprará al precio de ese día';
  hint.textContent = !(edited.amount > 0)
    ? 'Pon cuánto aportas cada mes.'
    : next
      ? `Próxima: ${fmtDay(next)} (${what}). Lo que ya hayas aportado antes inclúyelo en la cantidad de arriba.`
      : 'Con estas fechas no queda ninguna aportación por hacer.';
}

$('#search').addEventListener('input', (ev) => {
  clearTimeout(searchTimer);
  const q = ev.target.value.trim();
  if (q.length < 2) { searchSeq++; $('#results').innerHTML = ''; return; }
  searchTimer = setTimeout(() => doSearch(q), 300);
});

let searchSeq = 0;
async function doSearch(q) {
  const seq = ++searchSeq;
  const list = $('#results');
  list.innerHTML = '<li><button type="button" disabled>Buscando…</button></li>';
  try {
    const res = await fetch(`api/search?q=${encodeURIComponent(q)}`);
    const data = await res.json();
    if (seq !== searchSeq) return; // ya hay una búsqueda más nueva
    if (!res.ok) throw new Error(data.error);
    if (!data.results.length) {
      list.innerHTML = '<li><button type="button" disabled>Sin resultados. Prueba con el ISIN o el ticker, o añádelo como valor manual.</button></li>';
      return;
    }
    list.innerHTML = data.results
      .map((r, i) => `<li><button type="button" data-i="${i}"><span>${esc(r.name)}</span><small>${esc(r.symbol)} · ${esc(r.type || '')} · ${esc(r.exchange || '')}</small></button></li>`)
      .join('');
    fillResultPrices(list, data.results, seq);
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
    if (seq !== searchSeq) return;
    list.innerHTML = '<li><button type="button" disabled>No se pudo buscar ahora mismo.</button></li>';
  }
}

// Muestra el precio de cada resultado para elegir bien la bolsa
async function fillResultPrices(list, results, seq) {
  const syms = results.map((r) => r.symbol).filter((x) => /^[A-Za-z0-9.^=\-_]{1,32}$/.test(x));
  if (!syms.length) return;
  try {
    const res = await fetch(`api/quotes?symbols=${encodeURIComponent(syms.join(','))}`);
    const data = await res.json();
    if (seq !== searchSeq) return;
    results.forEach((r, i) => {
      const q = data.quotes?.[r.symbol];
      const small = list.querySelector(`button[data-i="${i}"] small`);
      if (!small || small.querySelector('.price-extra')) return;
      const extra = document.createElement('span');
      extra.className = 'price-extra';
      if (q) {
        const old = staleNote(q);
        extra.innerHTML = ` · <b>${esc(formatPrice(q))}</b>${old ? ` · <span class="warn">${esc(old)}</span>` : ''}`;
      } else {
        extra.innerHTML = ' · <span class="warn">sin precio</span>';
      }
      small.append(extra);
    });
  } catch { /* opcional */ }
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
    const old = staleNote(q);
    out.textContent = `Precio actual: ${formatPrice(q)}${q.exchange ? ` en ${q.exchange}` : ''}${old ? ` — ojo: ${old}, prueba otra bolsa` : ''}`;
    if (!form.name.value) form.name.value = q.name;
  } catch (e) {
    out.textContent = `No encuentro precio para "${s}" (${e.message}). Revisa el símbolo o usa "valor manual".`;
  }
}
form.symbol.addEventListener('change', previewSymbol);

form.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const mode = form.mode.value;
  // Valor en € -> participaciones, con el precio actual
  let qtyFromValue = null;
  if (mode === 'live' && form.quantity.value === '' && Number(form.liveValue.value) > 0) {
    const sym = form.symbol.value.trim().toUpperCase();
    if (!quotes[sym] || quotes[sym].outdated) {
      try {
        const res = await fetch(`api/quotes?symbols=${encodeURIComponent(sym)}`);
        const data = await res.json();
        if (data.quotes?.[sym]) quotes[sym] = { ...data.quotes[sym], fetchedAt: Date.now() };
      } catch { /* abajo se avisa */ }
    }
    const price = quotes[sym]?.priceEUR;
    if (!price) {
      $('#preview').textContent = 'No tengo el precio ahora mismo para convertir € en participaciones. Prueba en un momento o pon las participaciones.';
      return;
    }
    qtyFromValue = Number(form.liveValue.value) / price;
  }
  const p = {
    id: editingId || uid(),
    platform: form.platform.value.trim(),
    mode,
    category: form.category.value,
    name: form.name.value.trim(),
    invested: form.invested.value === '' ? null : Number(form.invested.value),
  };
  const oldPlan = positions.find((x) => x.id === p.id)?.plan;
  const editedPlan = readPlanFields();
  if (editedPlan && editedPlan.amount > 0) p.plan = planFrom(oldPlan, editedPlan);
  if (mode === 'live') {
    p.symbol = form.symbol.value.trim().toUpperCase();
    p.quantity = qtyFromValue ?? (Number(form.quantity.value) || 0);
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
  intraday = null;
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

// ---------- ficha de un activo ----------
const detailDlg = $('#detail');
const DETAIL_RANGES = { '1d': 'Hoy', '5d': '5D', '1mo': '1M', '6mo': '6M', '1y': '1A', '5y': '5A' };
const RANGE_WORD = { '1d': 'hoy', '5d': 'en 5 días', '1mo': 'en 1 mes', '6mo': 'en 6 meses', '1y': 'en 1 año', '5y': 'en 5 años' };
let detailId = null;
let detailRange = '1d';
let detailReq = 0;

$('#d-ranges').innerHTML = Object.entries(DETAIL_RANGES)
  .map(([k, label]) => `<button type="button" data-r="${k}" aria-pressed="false">${label}</button>`).join('');

function openDetail(p) {
  if (!p) return;
  if (p.mode !== 'live') { openDialog(p); return; }
  detailId = p.id;
  detailRange = '1d';
  $('#d-chart').innerHTML = '<div class="empty">Cargando gráfica…</div>';
  renderDetailInfo(null);
  detailDlg.showModal();
  loadDetailChart();
}

async function loadDetailChart() {
  const p = positions.find((x) => x.id === detailId);
  if (!p) return;
  for (const b of $('#d-ranges').children) b.setAttribute('aria-pressed', String(b.dataset.r === detailRange));
  const req = ++detailReq;
  try {
    const res = await fetch(`api/chart?symbol=${encodeURIComponent(p.symbol)}&range=${detailRange}`);
    const c = await res.json();
    if (req !== detailReq || !detailDlg.open) return;
    if (!res.ok) throw new Error(c.error || `Error ${res.status}`);
    renderDetailInfo(c);
    drawDetailChart(c);
  } catch (e) {
    if (req !== detailReq) return;
    $('#d-chart').innerHTML = `<div class="empty">No se pudo cargar la gráfica (${esc(e.message)}).</div>`;
  }
}

function drawDetailChart(c) {
  const root = $('#d-chart');
  const data = c.t.map((t, i) => ({ d: new Date(t), v: c.p[i] }));
  if (detailRange === '1d' && c.price != null && data.length && Date.now() - data.at(-1).d.getTime() < 15 * 60000) {
    data.push({ d: new Date(Math.max(Date.now(), data.at(-1).d.getTime() + 1)), v: c.price });
  }
  if (data.length < 2) {
    root.innerHTML = '<div class="empty">No hay suficientes datos para este rango. Los fondos solo tienen un precio al día: prueba con 1M o más.</div>';
    return;
  }
  const sameDay = new Date(data[0].d).toDateString() === new Date().toDateString();
  const hm = new Intl.DateTimeFormat('es-ES', { hour: '2-digit', minute: '2-digit' });
  const dm = new Intl.DateTimeFormat('es-ES', { day: 'numeric', month: 'short' });
  const dmh = new Intl.DateTimeFormat('es-ES', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const my = new Intl.DateTimeFormat('es-ES', { month: 'short', year: 'numeric' });
  const dmy = new Intl.DateTimeFormat('es-ES', { day: 'numeric', month: 'long', year: 'numeric' });
  const axisFmt = detailRange === '1d' ? (d) => (sameDay ? hm.format(d) : dmh.format(d))
    : detailRange === '5y' || detailRange === '1y' ? (d) => my.format(d) : (d) => dm.format(d);
  const tipDate = ['1d', '5d', '1mo'].includes(detailRange) ? (d) => dmh.format(d) : (d) => dmy.format(d);
  const priceFmt = new Intl.NumberFormat('es-ES', { style: 'currency', currency: c.currency, maximumSignificantDigits: 6 });
  const ref = c.prevClose;
  drawChart(root, data, {
    currency: c.currency,
    private: false,
    ref: ref ?? undefined,
    refLabel: detailRange === '1d' ? 'cierre anterior' : 'inicio',
    live: detailRange === '1d',
    axisFmt,
    tipDate,
    tipDiff: (pt) => (ref ? `${pctFmt.format(pt.v / ref - 1)} (${priceFmt.format(pt.v - ref)})` : ''),
  });
}

function renderDetailInfo(c) {
  const p = positions.find((x) => x.id === detailId);
  if (!p) return;
  const e = evaluate(p);
  const q = e.q;
  $('#d-name').textContent = p.name || p.symbol;
  $('#d-sub').textContent = [p.symbol, q?.exchange, p.platform].filter(Boolean).join(' · ');

  const price = c?.price ?? q?.price;
  const cur = c?.currency ?? q?.currency ?? 'EUR';
  const priceFmt = new Intl.NumberFormat('es-ES', { style: 'currency', currency: cur, maximumSignificantDigits: 6 });
  $('#d-price').textContent = price != null ? priceFmt.format(price) : '—';
  const chg = $('#d-chg');
  chg.classList.remove('up', 'down');
  const ref = c ? c.prevClose : q?.prevClose;
  if (price != null && ref) {
    const d = price - ref;
    chg.textContent = `${d > 0 ? '▲' : d < 0 ? '▼' : ''} ${pctFmt.format(d / ref)} ${RANGE_WORD[c ? detailRange : '1d']}`;
    if (d > 0) chg.classList.add('up');
    if (d < 0) chg.classList.add('down');
  } else chg.textContent = '';

  const rows = [['Cantidad', esc(num.format(p.quantity))]];
  if (e.ok) {
    rows.push(['Valor', `<span class="money">${esc(eur.format(e.value))}</span>`]);
    const day = e.value - e.prev;
    rows.push(['Hoy', `<span class="${day > 0 ? 'up' : day < 0 ? 'down' : ''}"><span class="money">${esc(signedEur(day))}</span></span>`]);
  }
  const inv = Number(p.invested);
  if (inv > 0) {
    rows.push(['Invertido', `<span class="money">${esc(eur.format(inv))}</span>`]);
    if (e.ok) {
      const pl = e.value - inv;
      rows.push(['Rentabilidad', `<span class="${pl >= 0 ? 'up' : 'down'}"><span class="money">${esc(signedEur(pl))}</span> (${esc(pctFmt.format(pl / inv))})</span>`]);
    }
  }
  if (hasPlan(p)) {
    const sum = planSummary(p);
    rows.push(['Aportación', `<span class="money">${esc(eur.format(Number(p.plan.amount)))}</span>/mes · ${sum.next ? esc('próxima ' + fmtDay(sum.next)) : 'terminada'}`]);
  }
  const old = staleNote(q);
  if (old) rows.push(['Aviso', `<span class="warn">${esc(old)}</span>`]);
  $('#d-stats').innerHTML = rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('');
}

$('#d-ranges').addEventListener('click', (ev) => {
  const b = ev.target.closest('[data-r]');
  if (!b || b.dataset.r === detailRange) return;
  detailRange = b.dataset.r;
  $('#d-chart').innerHTML = '<div class="empty">Cargando gráfica…</div>';
  loadDetailChart();
});
$('#d-close').addEventListener('click', () => detailDlg.close());
$('#d-edit').addEventListener('click', () => {
  const p = positions.find((x) => x.id === detailId);
  detailDlg.close();
  openDialog(p);
});
detailDlg.addEventListener('click', (ev) => { if (ev.target === detailDlg) detailDlg.close(); });
detailDlg.addEventListener('close', () => { detailReq++; hideTip(); });

// ---------- acciones generales ----------
$('#btn-add').addEventListener('click', () => openDialog());
$('#btn-refresh').addEventListener('click', refresh);
$('#positions').addEventListener('click', (ev) => {
  const row = ev.target.closest('.pos');
  if (row) openDetail(positions.find((p) => p.id === row.dataset.id));
});
$('#plans').addEventListener('click', (ev) => {
  const row = ev.target.closest('.plan-row');
  if (row) openDialog(positions.find((p) => p.id === row.dataset.id));
});
$('#plans').addEventListener('keydown', (ev) => {
  if ((ev.key === 'Enter' || ev.key === ' ') && ev.target.classList.contains('plan-row')) {
    ev.preventDefault();
    ev.target.click();
  }
});
$('#positions').addEventListener('keydown', (ev) => {
  if ((ev.key === 'Enter' || ev.key === ' ') && ev.target.classList.contains('pos')) {
    ev.preventDefault();
    ev.target.click();
  }
});

// Tema: auto (sigue al sistema), claro u oscuro
function applyTheme() {
  const t = prefs.theme === 'light' || prefs.theme === 'dark' ? prefs.theme : 'auto';
  if (t === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = t;
  for (const b of document.querySelectorAll('[data-theme-opt]')) b.setAttribute('aria-pressed', String(b.dataset.themeOpt === t));
  const dark = t === 'dark' || (t === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  for (const m of document.querySelectorAll('meta[name=theme-color]')) {
    if (t === 'auto') m.content = m.media.includes('dark') ? '#141414' : '#f6f6f4';
    else m.content = dark ? '#141414' : '#f6f6f4';
  }
}
for (const b of document.querySelectorAll('[data-theme-opt]')) {
  b.addEventListener('click', () => {
    prefs.theme = b.dataset.themeOpt;
    save(KEY_PREFS, prefs);
    applyTheme();
  });
}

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
    prefs.range = b.dataset.range === 'hoy' ? 'hoy' : Number(b.dataset.range);
    save(KEY_PREFS, prefs);
    renderHistory();
    if (prefs.range === 'hoy') loadIntraday().then(renderHistory);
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
    intraday = null;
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
  save(KEY_QUOTES, {});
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
  resizeTimer = setTimeout(() => { renderHistory(); if (detailDlg.open) loadDetailChart(); }, 150);
});

// Actualización en directo: cada minuto mientras la pestaña está visible.
setInterval(() => {
  if (document.visibilityState !== 'visible') return;
  refresh();
  if (detailDlg.open) loadDetailChart();
}, REFRESH_MS);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refresh(); });

applyTheme();
applyPrivacy();
render();
if (!liveSymbols().length) applyPlans();
refresh();
