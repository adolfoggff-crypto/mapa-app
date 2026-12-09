// Diagnóstico: comprueba desde el servidor qué fuentes de precios responden.
// No envía ningún dato tuyo: solo pide el precio de NVIDIA / un fondo de ejemplo.
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

async function probe(name, url, { headers = {}, check } = {}) {
  const t = Date.now();
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA, ...headers }, redirect: 'manual', signal: AbortSignal.timeout(8000) });
    const body = await res.text();
    const out = { name, status: res.status, ms: Date.now() - t };
    if (check) out.ok = check(body, res);
    out.muestra = body.replace(/\s+/g, ' ').slice(0, 120);
    return { out, res, body };
  } catch (e) {
    return { out: { name, error: e.message, ms: Date.now() - t } };
  }
}

let last = null;
export async function runDiag() {
  if (last && Date.now() - last.t < 30_000) return last.value; // no machacar a nadie
  const results = [];
  const add = async (...a) => { const r = await probe(...a); results.push(r.out); return r; };

  await add('yahoo chart (query1)', 'https://query1.finance.yahoo.com/v8/finance/chart/NVDA?range=1d&interval=1d',
    { check: (b) => b.includes('regularMarketPrice') });
  await add('yahoo chart (query2)', 'https://query2.finance.yahoo.com/v8/finance/chart/NVDA?range=1d&interval=1d',
    { check: (b) => b.includes('regularMarketPrice') });
  const fc = await add('yahoo cookie', 'https://fc.yahoo.com/');
  const list = fc.res?.headers.getSetCookie?.() || [];
  const cookie = list.map((c) => c.split(';')[0]).join('; ');
  results.at(-1).cookie = Boolean(cookie);
  if (cookie) {
    const cr = await add('yahoo crumb', 'https://query1.finance.yahoo.com/v1/test/getcrumb', { headers: { Cookie: cookie } });
    const crumb = cr.res?.ok ? cr.body.trim() : '';
    if (crumb) {
      await add('yahoo lote', `https://query1.finance.yahoo.com/v7/finance/quote?symbols=NVDA&crumb=${encodeURIComponent(crumb)}`,
        { headers: { Cookie: cookie }, check: (b) => b.includes('regularMarketPrice') });
    }
  }
  const start = new Date(Date.now() - 20 * 86400000).toISOString().slice(0, 10);
  const more = await Promise.all([
    probe('yahoo chart (UA simple)', 'https://query1.finance.yahoo.com/v8/finance/chart/NVDA?range=1d&interval=1d',
      { headers: { 'User-Agent': 'curl/8.5.0' }, check: (b) => b.includes('regularMarketPrice') }),
    probe('morningstar fondo (lt)', `https://lt.morningstar.com/api/rest.svc/timeseries_price/9vehuxllxs?id=0P00000WLG&currencyId=EUR&idtype=Morningstar&frequency=daily&startDate=${start}&outputType=COMPACTJSON`,
      { check: (b) => b.trim().startsWith('[[') }),
    probe('stooq XETRA', 'https://stooq.com/q/l/?s=93m1.de&f=sd2t2ohlc&h&e=csv', { check: (b) => /93M1\.DE,\d/.test(b) }),
  ]);
  results.push(...more.map((r) => r.out));
  await add('google finance', 'https://www.google.com/finance/quote/NVDA:NASDAQ', { check: (b) => b.includes('data-last-price') });
  await add('stooq', 'https://stooq.com/q/l/?s=nvda.us&f=sd2t2ohlc&h&e=csv', { check: (b) => /NVDA\.US,\d/.test(b) });
  await add('ft fondos', 'https://markets.ft.com/data/funds/tearsheet/summary?s=IE00B03HD191:EUR', { check: (b) => b.includes('mod-ui-data-list__value') });

  const value = {
    version: process.env.RENDER_GIT_COMMIT?.slice(0, 7) || 'local',
    hora: new Date().toISOString(),
    resultados: results,
  };
  last = { t: Date.now(), value };
  return value;
}
