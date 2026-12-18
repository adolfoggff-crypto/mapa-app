import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setFetch, quotesEUR, _ageCache } from '../lib/yahoo.js';

const v7 = (rows) => ({ quoteResponse: { result: rows } });
const row = (symbol, currency, price, prev) => ({
  symbol, currency, regularMarketPrice: price, regularMarketPreviousClose: prev,
  longName: `${symbol} name`, quoteType: 'EQUITY', fullExchangeName: 'X', regularMarketTime: 1_700_000_000,
});
const chart = (symbol, currency, price, closes) => ({
  chart: { result: [{ meta: { symbol, currency, regularMarketPrice: price }, indicators: { quote: [{ close: closes }] } }] },
});

function yahooMock({ batch = true, rateLimitAll = () => false, crumb429 = false } = {}) {
  const calls = [];
  const fn = async (url, opts = {}) => {
    const u = new URL(url);
    calls.push(u.pathname);
    if (rateLimitAll()) return new Response('Too Many Requests', { status: 429 });
    if (u.hostname === 'fc.yahoo.com') {
      return new Response('', { status: 404, headers: { 'set-cookie': 'A3=xyz; Path=/; Domain=.yahoo.com' } });
    }
    if (u.pathname === '/v1/test/getcrumb') {
      assert.equal(opts.headers.Cookie, 'A3=xyz');
      if (crumb429) return new Response('Too Many Requests', { status: 429 });
      return batch ? new Response('abc123') : new Response('', { status: 401 });
    }
    if (u.pathname === '/v7/finance/quote') {
      assert.equal(u.searchParams.get('crumb'), 'abc123');
      const all = {
        NVDA: row('NVDA', 'USD', 100, 98),
        '93M1.DE': row('93M1.DE', 'EUR', 34.7, 34.55),
        'VUSA.L': row('VUSA.L', 'GBp', 9000, 8800),
        'USDEUR=X': row('USDEUR=X', 'EUR', 0.9, 0.88),
        'GBPEUR=X': row('GBPEUR=X', 'EUR', 1.2, 1.2),
      };
      return Response.json(v7(u.searchParams.get('symbols').split(',').map((s) => all[s]).filter(Boolean)));
    }
    const sym = decodeURIComponent(u.pathname.split('/').pop());
    const charts = { NVDA: chart('NVDA', 'USD', 100, [98, 100]), 'USDEUR=X': chart('USDEUR=X', 'EUR', 0.9, [0.88, 0.9]) };
    if (charts[sym]) return Response.json(charts[sym]);
    return Response.json({ chart: { result: null } }, { status: 404 });
  };
  return { fn, calls };
}

test('pide todas las cotizaciones en lote (pocas llamadas a Yahoo)', async () => {
  const m = yahooMock();
  setFetch(m.fn);
  const { quotes, errors } = await quotesEUR(['NVDA', '93M1.DE', 'VUSA.L', 'NOPE']);
  assert.equal(quotes.NVDA.priceEUR, 90);
  assert.equal(quotes.NVDA.prevCloseEUR, 98 * 0.88);
  assert.equal(quotes['93M1.DE'].priceEUR, 34.7);
  assert.equal(quotes['VUSA.L'].priceEUR, 90 * 1.2);
  assert.equal(errors.NOPE, 'símbolo no encontrado');
  // cookie + crumb + lote símbolos + lote divisas + 2 intentos del símbolo inexistente
  assert.equal(m.calls.filter((c) => c === '/v7/finance/quote').length, 2);
  assert.ok(m.calls.length <= 7, m.calls.join(' '));

  // segunda vez: todo sale de la caché
  const before = m.calls.length;
  await quotesEUR(['NVDA', '93M1.DE']);
  assert.equal(m.calls.length, before);
});

test('si el lote no funciona, usa peticiones sueltas', async () => {
  const m = yahooMock({ batch: false });
  setFetch(m.fn);
  const { quotes } = await quotesEUR(['NVDA']);
  assert.equal(quotes.NVDA.priceEUR, 90);
});

test('con 429 devuelve el último precio bueno y deja de insistir un rato', async () => {
  let limited = false;
  const m = yahooMock({ rateLimitAll: () => limited });
  setFetch(m.fn);
  await quotesEUR(['NVDA']);
  limited = true;
  _ageCache(10 * 60_000);
  const r1 = await quotesEUR(['NVDA']);
  assert.equal(r1.quotes.NVDA.priceEUR, 90);
  assert.equal(r1.quotes.NVDA.stale, true);
  const n = m.calls.length;
  const r2 = await quotesEUR(['NVDA']); // en pausa: no llama a Yahoo
  assert.equal(r2.quotes.NVDA.priceEUR, 90);
  assert.equal(m.calls.length, n);
});

test('con 429 y sin precio guardado, da un error claro', async () => {
  const m = yahooMock({ rateLimitAll: () => true });
  setFetch(m.fn);
  const { errors } = await quotesEUR(['NVDA']);
  assert.match(errors.NVDA, /limitando/);
});

test('si el lote da 429 (crumb), las peticiones normales siguen funcionando', async () => {
  const m = yahooMock({ crumb429: true });
  setFetch(m.fn);
  const { quotes, errors } = await quotesEUR(['NVDA']);
  assert.deepEqual(errors, {});
  assert.equal(quotes.NVDA.priceEUR, 90);
  // y no vuelve a pedir crumb en cada actualización
  _ageCache(10 * 60_000);
  const n = m.calls.filter((c) => c === '/v1/test/getcrumb').length;
  await quotesEUR(['NVDA']);
  assert.equal(m.calls.filter((c) => c === '/v1/test/getcrumb').length, n);
});

test('si Yahoo no contesta, da error claro y no se queda colgado', async () => {
  setFetch(async (url, opts) => {
    assert.ok(opts.signal, 'cada petición lleva tiempo máximo');
    throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
  });
  const { errors } = await quotesEUR(['NVDA']);
  assert.match(errors.NVDA, /no contesta/);
});
