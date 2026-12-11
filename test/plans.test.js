import { test } from 'node:test';
import assert from 'node:assert/strict';
import { occurrences, nextOccurrence } from '../public/plans.js';

const plan = (o) => ({ amount: 100, day: 5, start: '2026-01-01', end: null, ...o });

test('una aportación al mes, desde el inicio', () => {
  assert.deepEqual(occurrences(plan(), '2000-01-01', '2026-03-31'), ['2026-01-05', '2026-02-05', '2026-03-05']);
});

test('no repite lo ya aplicado y respeta la fecha de hoy', () => {
  assert.deepEqual(occurrences(plan(), '2026-02-05', '2026-03-04'), []);
  assert.deepEqual(occurrences(plan(), '2026-02-05', '2026-03-05'), ['2026-03-05']);
});

test('el día 31 cae en el último día de los meses cortos', () => {
  assert.deepEqual(occurrences(plan({ day: 31 }), '2000-01-01', '2026-04-30'), ['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30']);
});

test('empieza a mitad de mes y termina en la fecha de fin', () => {
  const p = plan({ day: 10, start: '2026-01-15', end: '2026-04-10' });
  assert.deepEqual(occurrences(p, '2000-01-01', '2030-01-01'), ['2026-02-10', '2026-03-10', '2026-04-10']);
  assert.equal(nextOccurrence(p, '2026-04-10'), null);
});

test('sin fecha de fin sigue para siempre', () => {
  assert.equal(nextOccurrence(plan({ day: 20 }), '2026-12-11'), '2026-12-20');
  assert.equal(nextOccurrence(plan({ day: 5 }), '2026-12-11'), '2027-01-05');
});

test('sin importe no hay aportaciones', () => {
  assert.deepEqual(occurrences(plan({ amount: 0 }), '2000-01-01', '2030-01-01'), []);
});
