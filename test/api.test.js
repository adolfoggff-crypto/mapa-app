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
  '93M1.DE': chart('93M1.DE', 'EUR', 34.7, [34.55, 34.7]),
};

let base;
before(async () => {
  setFetch(async (url) => {
    const u = new URL(url);
    if (u.pathname.includes('/search') && u.searchParams.get('q') === 'DE000A289V03') {
      return Response.json({ quotes: [
        { symbol: '93M1.F', longname: 'MPH Health Care AG', quoteType: 'EQUITY', exchDisp: 'Frankfurt' },
        { symbol: 'DE000A289V03.SG', longname: 'MPH HealthCare AG konv.', quoteType: 'EQUITY', exchDisp: 'Stuttgart' },
        { symbol: '0P0000YXJO.F', longname: 'Fondo sin XETRA', quoteType: 'MUTUALFUND', exchDisp: 'Frankfurt' },
      ] });
    }
    if (u.pathname.includes('/search')) {
      return Response.json({ quotes: [{ symbol: '0P0000YXJO.F', longname: 'Vanguard Global Stock Index', quoteType: 'MUTUALFUND', exchDisp: 'Frankfurt' }] });
    }
    const sym = decodeURIComponent(u.pathname.split('/').pop());
    if (u.searchParams.get('interval') !== '1d' && FAKE[sym]) {
      const r = structuredClone(FAKE[sym]);
      r.chart.result[0].timestamp = [1000, 1300, 1600, 1900].slice(0, r.chart.result[0].indicators.quote[0].close.length);
      return Response.json(r);
    }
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

test('serie intradía en EUR, sin huecos', async () => {
  const r = await fetch(`${base}/api/intraday?symbols=AAPL,VUSA.L,NOPE`);
  const { series, errors } = await r.json();
  assert.equal(r.status, 200);
  assert.deepEqual(series.AAPL.t, [1000000, 1300000, 1900000]);
  assert.deepEqual(series.AAPL.p, [171, 175.5, 180]);
  assert.deepEqual(series['VUSA.L'].p, [105.6, 108]);
  assert.ok(errors.NOPE);
});

test('gráfica de un activo en su divisa (peniques -> libras)', async () => {
  const r = await fetch(`${base}/api/chart?symbol=VUSA.L&range=5d`);
  const body = await r.json();
  assert.equal(r.status, 200);
  assert.equal(body.currency, 'GBP');
  assert.equal(body.price, 90);
  assert.deepEqual(body.p, [88, 90]);
  assert.equal((await fetch(`${base}/api/chart?symbol=AAPL&range=99y`)).status, 400);
  assert.equal((await fetch(`${base}/api/chart?symbol=NOPE&range=1d`)).status, 502);
});

test('al buscar por ISIN añade la cotización de XETRA si existe', async () => {
  const r = await fetch(`${base}/api/search?q=DE000A289V03`);
  const { results } = await r.json();
  assert.deepEqual(results.map((x) => x.symbol), ['93M1.DE', '93M1.F', 'DE000A289V03.SG', '0P0000YXJO.F']);
  assert.equal(results[0].exchange, 'XETRA');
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
