import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setFetch } from '../lib/yahoo.js';
import { server } from '../server.js';

// Respuestas simuladas de Yahoo (mismo formato que la API real)
const chart = (symbol, currency, price, closes) => ({
  chart: { result: [{ meta: { symbol, currency, regularMarketPrice: price, longName: `${symbol} Inc` }, indicators: { quote: [{ close: closes }] } }] },
});
const FAKE = {
  AAPL: chart('AAPL', 'USD', 200, [190, 195, null, 200]),
  'USDEUR=X': chart('USDEUR=X', 'EUR', 0.9, [0.88, 0.9]),
  'VUSA.L': chart('VUSA.L', 'GBp', 9000, [8800, 9000]),
  'GBPEUR=X': chart('GBPEUR=X', 'EUR', 1.2, [1.2, 1.2]),
  '0P0000YXJO.F': chart('0P0000YXJO.F', 'EUR', 50, [49, 50]),
};

let base;
before(async () => {
  setFetch(async (url) => {
    const u = new URL(url);
    if (u.pathname.includes('/search')) {
      return Response.json({ quotes: [{ symbol: '0P0000YXJO.F', longname: 'Vanguard Global Stock Index', quoteType: 'MUTUALFUND', exchDisp: 'Frankfurt' }] });
    }
    const sym = decodeURIComponent(u.pathname.split('/').pop());
    if (FAKE[sym]) return Response.json(FAKE[sym]);
    return Response.json({ chart: { result: null, error: { description: 'No data found' } } }, { status: 404 });
  });
  await new Promise((r) => server.listen(0, r));
  base = `http://localhost:${server.address().port}`;
});
after(() => server.close());

test('convierte cotizaciones a EUR y separa errores', async () => {
  const r = await fetch(`${base}/api/quotes?symbols=AAPL,VUSA.L,0P0000YXJO.F,NOPE`);
  const { quotes, errors } = await r.json();
  assert.equal(r.status, 200);
  assert.equal(quotes.AAPL.priceEUR, 180);
  assert.equal(quotes.AAPL.prevCloseEUR, 195 * 0.88);
  assert.equal(quotes['VUSA.L'].currency, 'GBP');
  assert.equal(quotes['VUSA.L'].priceEUR, 90 * 1.2);
  assert.equal(quotes['0P0000YXJO.F'].priceEUR, 50);
  assert.ok(errors.NOPE);
});

test('busca por ISIN', async () => {
  const r = await fetch(`${base}/api/search?q=IE00B03HD191`);
  const { results } = await r.json();
  assert.equal(results[0].symbol, '0P0000YXJO.F');
  assert.equal(results[0].type, 'MUTUALFUND');
});

test('valida parámetros', async () => {
  assert.equal((await fetch(`${base}/api/quotes`)).status, 400);
  assert.equal((await fetch(`${base}/api/quotes?symbols=a/b`)).status, 400);
});

test('sirve la web y bloquea rutas fuera de public', async () => {
  const r = await fetch(`${base}/`);
  assert.equal(r.status, 200);
  assert.match(await r.text(), /Mi patrimonio/);
  const bad = await fetch(`${base}/..%2Fpackage.json`);
  assert.notEqual(bad.status, 200);
});
