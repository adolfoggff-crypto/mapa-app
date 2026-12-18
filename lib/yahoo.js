// Precios y búsqueda usando los endpoints públicos de Yahoo Finance.
// Todo se convierte a EUR (divisa base) para poder sumar el patrimonio.

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const TTL_MS = 60_000;
const COOLDOWN_MS = 45_000; // pausa tras un 429 de Yahoo
const MAX_PARALLEL = 3;
const FETCH_TIMEOUT_MS = 10_000; // nunca esperar a Yahoo para siempre
const timeout = () => (typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(FETCH_TIMEOUT_MS) : undefined);

const cache = new Map(); // clave -> { t, value }  (se guarda aunque caduque, por si Yahoo falla)
const inflight = new Map(); // clave -> Promise  (no repetir la misma petición a la vez)
let cooldownUntil = 0;
let session = null; // { cookie, crumb, t } para el endpoint de cotizaciones en lote
let batchOffUntil = 0; // si el lote falla, no se reintenta en un buen rato (no afecta al resto)
const BATCH_OFF_MS = 30 * 60_000;

// Algunas bolsas cotizan en la subunidad (peniques, etc.)
const SUBUNITS = { GBp: ['GBP', 100], GBX: ['GBP', 100], ZAc: ['ZAR', 100], ILA: ['ILS', 100] };

export let fetchImpl = (...args) => fetch(...args);
export function setFetch(fn) {
  fetchImpl = fn;
  resetState();
}
/** Solo para tests: hace que todo lo cacheado parezca `ms` más antiguo. */
export function _ageCache(ms) {
  for (const v of cache.values()) v.t -= ms;
}
export function resetState() {
  cache.clear();
  inflight.clear();
  cooldownUntil = 0;
  batchOffUntil = 0;
  session = null;
}

// Limita cuántas peticiones a Yahoo van a la vez
let running = 0;
const queue = [];
async function limited(fn) {
  if (running >= MAX_PARALLEL) await new Promise((r) => queue.push(r));
  running++;
  try {
    return await fn();
  } finally {
    running--;
    queue.shift()?.();
  }
}

const RATE_MSG = 'Yahoo está limitando las peticiones, se reintentará en un momento';
function rateLimited() {
  cooldownUntil = Date.now() + COOLDOWN_MS;
  return new Error(RATE_MSG);
}
const otherHost = (url) =>
  url.includes('://query1.') ? url.replace('://query1.', '://query2.') : url.replace('://query2.', '://query1.');

async function getJSON(url, headers = {}) {
  if (Date.now() < cooldownUntil) throw new Error(RATE_MSG);
  for (const u of [url, otherHost(url)]) {
    let res;
    try {
      res = await limited(() =>
        fetchImpl(u, { headers: { 'User-Agent': UA, Accept: 'application/json', ...headers }, signal: timeout() })
      );
    } catch (e) {
      if (e.name === 'TimeoutError' || e.name === 'AbortError') throw new Error('Yahoo no contesta (tiempo agotado)');
      throw new Error('No se pudo conectar con Yahoo');
    }
    if (res.status === 429) continue; // probar el otro servidor de Yahoo
    if (res.status === 404) throw new Error('símbolo no encontrado');
    if (!res.ok) throw Object.assign(new Error(`Yahoo respondió ${res.status}`), { status: res.status });
    return res.json();
  }
  throw rateLimited();
}

/**
 * Caché con tres capas: valor fresco -> petición ya en marcha -> petición nueva.
 * Si Yahoo falla y hay un valor anterior, se devuelve ese (marcado como `stale`).
 */
async function cached(key, fn, ttl = TTL_MS) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < ttl) return hit.value;
  if (inflight.has(key)) return inflight.get(key);
  const p = (async () => {
    try {
      const value = await fn();
      cache.set(key, { t: Date.now(), value });
      return value;
    } catch (e) {
      if (hit && e.message !== 'símbolo no encontrado') return staleCopy(hit.value);
      throw e;
    } finally {
      inflight.delete(key);
    }
  })();
  inflight.set(key, p);
  return p;
}
const staleCopy = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? { ...v, stale: true } : v);
const isFresh = (key, ttl = TTL_MS) => {
  const hit = cache.get(key);
  return hit && Date.now() - hit.t < ttl;
};

function normalizeQuote(symbol, { price, prevClose, currency, name, type, exchange, time }) {
  currency = currency || 'EUR';
  if (SUBUNITS[currency]) {
    const [cur, div] = SUBUNITS[currency];
    currency = cur;
    price /= div;
    prevClose /= div;
  }
  if (typeof price !== 'number' || Number.isNaN(price)) throw new Error('Sin precio');
  return {
    symbol,
    name: name || symbol,
    currency,
    price,
    prevClose: typeof prevClose === 'number' && !Number.isNaN(prevClose) ? prevClose : price,
    type: type || null,
    exchange: exchange || null,
    time: time || Date.now(),
  };
}

// ---------- cotizaciones en lote (1 petición para todos los símbolos) ----------
function cookiesFrom(res) {
  const list = res.headers.getSetCookie?.() || [res.headers.get('set-cookie')].filter(Boolean);
  return list.map((c) => c.split(';')[0]).filter(Boolean).join('; ');
}

async function getSession() {
  if (session && Date.now() - session.t < 6 * 3600_000) return session;
  const r1 = await fetchImpl('https://fc.yahoo.com/', { headers: { 'User-Agent': UA }, redirect: 'manual', signal: timeout() });
  const cookie = cookiesFrom(r1);
  if (!cookie) throw new Error('Yahoo no dio cookie');
  const r2 = await fetchImpl('https://query1.finance.yahoo.com/v1/test/getcrumb', {
    headers: { 'User-Agent': UA, Cookie: cookie },
    signal: timeout(),
  });
  const crumb = r2.ok ? (await r2.text()).trim() : '';
  if (!crumb || crumb.length > 64 || /[<\s]/.test(crumb)) throw new Error('Yahoo no dio crumb');
  session = { cookie, crumb, t: Date.now() };
  return session;
}

/** Pide varias cotizaciones en una sola llamada y las deja en la caché. */
async function batchQuotes(symbols) {
  if (!symbols.length) return;
  const { cookie, crumb } = await getSession();
  for (let i = 0; i < symbols.length; i += 50) {
    const chunk = symbols.slice(i, i + 50);
    const url = `https://query1.finance.yahoo.com/v7/finance/quote?symbols=${encodeURIComponent(
      chunk.join(',')
    )}&crumb=${encodeURIComponent(crumb)}`;
    let json;
    try {
      json = await getJSON(url, { Cookie: cookie });
    } catch (e) {
      if (e.status === 401 || e.status === 403) session = null;
      throw e;
    }
    for (const r of json?.quoteResponse?.result || []) {
      if (!r?.symbol || r.regularMarketPrice == null) continue;
      try {
        const q = normalizeQuote(r.symbol, {
          price: r.regularMarketPrice,
          prevClose: r.regularMarketPreviousClose,
          currency: r.currency,
          name: r.longName || r.shortName,
          type: r.quoteType,
          exchange: r.fullExchangeName || r.exchange,
          time: r.regularMarketTime ? r.regularMarketTime * 1000 : null,
        });
        cache.set(`q:${r.symbol}`, { t: Date.now(), value: q });
      } catch {
        /* sin precio: lo intentará la ruta individual */
      }
    }
  }
}

/** Rellena la caché con lo que falte; si el lote falla, se sigue con peticiones sueltas. */
async function prefetch(symbols) {
  const need = [...new Set(symbols)].filter((s) => !isFresh(`q:${s}`));
  if (!need.length || Date.now() < batchOffUntil) return;
  const pause = cooldownUntil;
  try {
    await batchQuotes(need);
  } catch (e) {
    // El lote es opcional: si falla, se apaga un rato y se usa la vía normal,
    // sin que su 429 frene a las demás peticiones.
    batchOffUntil = Date.now() + BATCH_OFF_MS;
    cooldownUntil = pause;
    session = null;
    console.warn('Lote de Yahoo no disponible, uso peticiones sueltas:', e.message);
  }
}

/** Cotización en la divisa original del activo. */
export function rawQuote(symbol) {
  return cached(`q:${symbol}`, async () => {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
      symbol
    )}?range=5d&interval=1d`;
    const json = await getJSON(url);
    const result = json?.chart?.result?.[0];
    if (!result) throw new Error(json?.chart?.error?.description || 'Símbolo no encontrado');
    const m = result.meta || {};
    const closes = (result.indicators?.quote?.[0]?.close || []).filter((c) => c != null);

    const price = m.regularMarketPrice ?? closes.at(-1);
    const prevClose = closes.length >= 2 ? closes.at(-2) : m.chartPreviousClose ?? m.previousClose ?? price;
    return normalizeQuote(m.symbol || symbol, {
      price,
      prevClose,
      currency: m.currency,
      name: m.longName || m.shortName,
      type: m.instrumentType,
      exchange: m.fullExchangeName || m.exchangeName,
      time: m.regularMarketTime ? m.regularMarketTime * 1000 : null,
    });
  });
}

/** Tipo de cambio de `currency` a EUR (actual y del cierre anterior). */
export async function fxToEUR(currency) {
  if (!currency || currency === 'EUR') return { rate: 1, prevRate: 1 };
  const q = await rawQuote(`${currency}EUR=X`);
  return { rate: q.price, prevRate: q.prevClose || q.price };
}

/** Cotización con precios ya convertidos a EUR. */
export async function quoteEUR(symbol) {
  const q = await rawQuote(symbol);
  const fx = await fxToEUR(q.currency);
  return {
    ...q,
    priceEUR: q.price * fx.rate,
    prevCloseEUR: q.prevClose * fx.prevRate,
    fx: fx.rate,
  };
}

/** Varias cotizaciones a la vez; los fallos se devuelven aparte. */
export async function quotesEUR(symbols) {
  const quotes = {};
  const errors = {};
  await prefetch(symbols);
  // divisas de lo que ya tenemos, también en lote
  const curs = new Set();
  for (const sym of symbols) {
    const c = cache.get(`q:${sym}`)?.value?.currency;
    if (c && c !== 'EUR') curs.add(`${c}EUR=X`);
  }
  await prefetch([...curs]);
  await Promise.all(
    symbols.map(async (s) => {
      try {
        quotes[s] = await quoteEUR(s);
      } catch (e) {
        errors[s] = e.message || String(e);
      }
    })
  );
  return { quotes, errors };
}

/** Busca por nombre, ticker o ISIN. */
export function search(query) {
  return cached(`s:${query.toLowerCase()}`, async () => {
    const url = `https://query2.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(
      query
    )}&quotesCount=10&newsCount=0&listsCount=0&lang=es-ES&region=ES`;
    const json = await getJSON(url);
    const results = (json.quotes || [])
      .filter((q) => q.symbol && q.quoteType !== 'OPTION' && q.quoteType !== 'FUTURE')
      .map((q) => ({
        symbol: q.symbol,
        name: q.longname || q.shortname || q.symbol,
        type: q.quoteType || null,
        exchange: q.exchDisp || q.exchange || null,
      }));
    return addXetra(results);
  }, 3600_000);
}

// Yahoo a veces solo devuelve bolsas alemanas pequeñas (Frankfurt, Stuttgart…).
// Si es así, añadimos la de XETRA (.DE), que es la que más se negocia.
const GERMAN_MINOR = /^([A-Z0-9]{1,6})\.(F|SG|BE|DU|MU|HM|HA)$/;
async function addXetra(results) {
  const have = new Set(results.map((r) => r.symbol));
  const extra = [];
  for (const r of results) {
    const m = GERMAN_MINOR.exec(r.symbol);
    if (!m || have.has(`${m[1]}.DE`)) continue;
    const sym = `${m[1]}.DE`;
    have.add(sym);
    try {
      const q = await rawQuote(sym);
      extra.push({ symbol: sym, name: r.name, type: r.type, exchange: 'XETRA', _q: q });
    } catch {
      /* no cotiza en XETRA */
    }
  }
  return [...extra.map(({ _q, ...r }) => r), ...results];
}

/**
 * Precios intradía (cada 5 min) de las dos últimas sesiones, en EUR.
 * Se usa el tipo de cambio actual para toda la serie (suficiente para ver la forma del día).
 */
export function intradayEUR(symbol) {
  return cached(`i:${symbol}`, async () => {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
      symbol
    )}?range=2d&interval=5m`;
    const json = await getJSON(url);
    const result = json?.chart?.result?.[0];
    if (!result) throw new Error(json?.chart?.error?.description || 'Símbolo no encontrado');
    let currency = result.meta?.currency || 'EUR';
    let div = 1;
    if (SUBUNITS[currency]) [currency, div] = SUBUNITS[currency];
    const { rate } = await fxToEUR(currency);
    const ts = result.timestamp || [];
    const closes = result.indicators?.quote?.[0]?.close || [];
    const t = [], p = [];
    for (let i = 0; i < ts.length; i++) {
      if (closes[i] == null || Number.isNaN(closes[i])) continue;
      t.push(ts[i] * 1000);
      p.push(Math.round(((closes[i] / div) * rate) * 1e6) / 1e6);
    }
    return { t, p };
  }, 120_000);
}

export async function intradaysEUR(symbols) {
  const series = {};
  const errors = {};
  await Promise.all(
    symbols.map(async (s) => {
      try {
        series[s] = await intradayEUR(s);
      } catch (e) {
        errors[s] = e.message || String(e);
      }
    })
  );
  return { series, errors };
}

// Rangos de la gráfica de un activo -> intervalo de Yahoo
export const CHART_RANGES = { '1d': '5m', '5d': '15m', '1mo': '60m', '6mo': '1d', '1y': '1d', '5y': '1wk' };

/** Serie de precios de un activo en su propia divisa, para la ficha del activo. */
export function chartSeries(symbol, range) {
  const interval = CHART_RANGES[range];
  if (!interval) return Promise.reject(new Error('Rango no válido'));
  return cached(`c:${symbol}:${range}`, async () => {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
      symbol
    )}?range=${range}&interval=${interval}`;
    const json = await getJSON(url);
    const result = json?.chart?.result?.[0];
    if (!result) throw new Error(json?.chart?.error?.description || 'Símbolo no encontrado');
    const m = result.meta || {};
    let currency = m.currency || 'EUR';
    let div = 1;
    if (SUBUNITS[currency]) [currency, div] = SUBUNITS[currency];
    const ts = result.timestamp || [];
    const closes = result.indicators?.quote?.[0]?.close || [];
    const t = [], p = [];
    for (let i = 0; i < ts.length; i++) {
      if (closes[i] == null || Number.isNaN(closes[i])) continue;
      t.push(ts[i] * 1000);
      p.push(closes[i] / div);
    }
    const price = m.regularMarketPrice != null ? m.regularMarketPrice / div : p.at(-1);
    const prev = m.chartPreviousClose ?? m.previousClose;
    return {
      symbol: m.symbol || symbol,
      currency,
      price,
      prevClose: prev != null ? prev / div : p[0] ?? null,
      time: m.regularMarketTime ? m.regularMarketTime * 1000 : null,
      t,
      p,
    };
  }, range === '1d' ? 60_000 : 15 * 60_000);
}
