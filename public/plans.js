// Aportaciones mensuales: cálculo de fechas (sin dependencias, también se usa en los tests).
// Un plan es { amount, day, start: 'AAAA-MM-DD', end: 'AAAA-MM-DD' | null, appliedUntil, log: [] }.
// Las fechas son cadenas AAAA-MM-DD, así que se comparan como texto.

const pad = (n) => String(n).padStart(2, '0');
export const toDateStr = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/**
 * Fechas de aportación posteriores a `after` (sin incluirla) y hasta `until` (incluida).
 * Si el día no existe en un mes (p. ej. 31 en febrero) se usa el último día de ese mes.
 */
export function occurrences(plan, after, until, limit = 600) {
  const out = [];
  if (!plan || !(Number(plan.amount) > 0) || !plan.start) return out;
  let [y, m] = plan.start.split('-').map(Number);
  const last = plan.end && plan.end < until ? plan.end : until;
  for (let guard = 0; guard < 2400 && out.length < limit; guard++) {
    const dim = new Date(y, m, 0).getDate();
    const d = `${y}-${pad(m)}-${pad(Math.min(Number(plan.day) || 1, dim))}`;
    if (d > last) break;
    if (d >= plan.start && d > after) out.push(d);
    if (++m > 12) { m = 1; y++; }
  }
  return out;
}

/** Próxima fecha de aportación después de `after`, o null si el plan ya terminó. */
export function nextOccurrence(plan, after) {
  return occurrences(plan, after, '9999-12-31', 1)[0] ?? null;
}
