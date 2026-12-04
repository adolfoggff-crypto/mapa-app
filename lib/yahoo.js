// Precios y búsqueda usando los endpoints públicos de Yahoo Finance.
// Todo se convierte a EUR (divisa base) para poder sumar el patrimonio.

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const TTL_MS = 30_000;
const cache = new Map(); // clave -> { t, value }

// Algunas bolsas cotizan en la subunidad (peniques, etc.)
const SUBUNITS = { GBp: ['GBP', 100], GBX: ['GBP', 100], ZAc: ['ZAR', 100], ILA: ['ILS', 100] };

export let fetchImpl = (...args) => fetch(...args);
export function setFetch(fn) {
  fetchImpl = fn;
  cache.clear();
}

async function getJSON(url) {
  const res = await fetchImpl(url, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
  if (res.status === 404) throw new Error('símbolo no encontrado');
  if (!res.ok) throw new Error(`Yahoo respondió ${res.status}`);
  return res.json();
}

async function cached(key, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < TTL_MS) return hit.value;
  const value = await fn();
  cache.set(key, { t: Date.now(), value });
  return value;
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

    let price = m.regularMarketPrice ?? closes.at(-1);
    let prevClose = closes.length >= 2 ? closes.at(-2) : m.chartPreviousClose ?? m.previousClose ?? price;
    let currency = m.currency || 'EUR';
    if (SUBUNITS[currency]) {
      const [cur, div] = SUBUNITS[currency];
      currency = cur;
      price /= div;
      prevClose /= div;
    }
    if (typeof price !== 'number' || Number.isNaN(price)) throw new Error('Sin precio');

    return {
      symbol: m.symbol || symbol,
      name: m.longName || m.shortName || symbol,
      currency,
      price,
      prevClose,
      type: m.instrumentType || null,
      exchange: m.fullExchangeName || m.exchangeName || null,
      time: m.regularMarketTime ? m.regularMarketTime * 1000 : Date.now(),
    };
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
  });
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
  });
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
  });
}
