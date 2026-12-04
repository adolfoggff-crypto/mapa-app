import { CHART_RANGES, chartSeries, intradaysEUR, quotesEUR, search } from './yahoo.js';

const SYMBOL_RE = /^[A-Za-z0-9.^=\-_]{1,32}$/;

function parseSymbols(params) {
  const symbols = [...new Set((params.get('symbols') || '').split(',').map((s) => s.trim()).filter(Boolean))];
  if (!symbols.length) return { error: { status: 400, body: { error: 'Falta el parámetro symbols' } } };
  if (symbols.length > 100) return { error: { status: 400, body: { error: 'Máximo 100 símbolos' } } };
  const bad = symbols.find((s) => !SYMBOL_RE.test(s));
  if (bad) return { error: { status: 400, body: { error: `Símbolo no válido: ${bad}` } } };
  return { symbols };
}

export async function handleQuotes(params) {
  const { symbols, error } = parseSymbols(params);
  if (error) return error;
  return { status: 200, body: await quotesEUR(symbols) };
}

export async function handleIntraday(params) {
  const { symbols, error } = parseSymbols(params);
  if (error) return error;
  return { status: 200, body: await intradaysEUR(symbols) };
}

export async function handleSearch(params) {
  const q = (params.get('q') || '').trim();
  if (q.length < 1 || q.length > 64) return { status: 400, body: { error: 'Búsqueda no válida' } };
  try {
    return { status: 200, body: { results: await search(q) } };
  } catch (e) {
    return { status: 502, body: { error: e.message } };
  }
}

export async function handleChart(params) {
  const symbol = (params.get('symbol') || '').trim();
  const range = params.get('range') || '1d';
  if (!SYMBOL_RE.test(symbol)) return { status: 400, body: { error: 'Símbolo no válido' } };
  if (!CHART_RANGES[range]) return { status: 400, body: { error: 'Rango no válido' } };
  try {
    return { status: 200, body: await chartSeries(symbol, range) };
  } catch (e) {
    return { status: 502, body: { error: e.message } };
  }
}
