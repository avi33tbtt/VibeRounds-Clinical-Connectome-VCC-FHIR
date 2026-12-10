'use strict';
// S5.09c1: the optional `when` on a `signals` relation (decision D-10). Pure, no dependencies, no clock.
//   checkWhen(x, at, bad)  calls bad(path, message) for each problem; nothing returned
// The grammar is the Marketplace one (Market scripts/relation-schema.js, S5.09b), which restates VCF's closed `when` grammar: DATA, never code.
// Combinators all, any, not (exactly one key); leaves recency and form-completed only. The selftest pins the rules so a change in one place is noticed.
// Judging a condition against a patient is the next step (S5.09c2); this file only says what is well-formed.
// Self-test:  node src/connectome/when.js --selftest

const SYSTEMS = ['http://snomed.info/sct', 'http://loinc.org', 'http://www.nlm.nih.gov/research/umls/rxnorm'];
const LIMITS = { depth: 4, nodes: 20, children: 10, days: 3650 };
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);

function checkWhen(x, at, bad, depth = 1, counter = { n: 0 }) {
  if (++counter.n === LIMITS.nodes + 1) bad(at, `a condition may have at most ${LIMITS.nodes} parts`);
  if (!isObj(x)) return bad(at, 'a condition must be an object (structured data, not text or code)');
  if (depth > LIMITS.depth) return bad(at, `conditions may nest at most ${LIMITS.depth} levels`);
  const keys = Object.keys(x);
  const days = (v, k) => { if (!Number.isInteger(v) || v < 1 || v > LIMITS.days) bad(`${at}.${k}`, `must be a whole number of days, 1 to ${LIMITS.days}`); };
  const only = allowed => { for (const k of keys) if (!allowed.includes(k)) bad(`${at}.${k}`, 'is not allowed here'); for (const k of allowed) if (!(k in x)) bad(`${at}.${k}`, 'is required'); };
  if ('op' in x) {
    if (x.op === 'recency') {
      only(['op', 'concept', 'state', 'days']);
      const m = typeof x.concept === 'string' && x.concept.split('|');
      if (!m || m.length !== 2 || !SYSTEMS.includes(m[0]) || !/^[^\s|]{1,64}$/.test(m[1])) bad(`${at}.concept`, 'must be "<SNOMED CT, LOINC or RxNorm system URI>|<code>"');
      if (!['within', 'older-than'].includes(x.state)) bad(`${at}.state`, 'must be within or older-than');
      days(x.days, 'days');
    } else if (x.op === 'form-completed') {
      only(['op', 'formId', 'withinDays']);
      if (typeof x.formId !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(x.formId)) bad(`${at}.formId`, 'must be a form id (lower-case words and hyphens)');
      days(x.withinDays, 'withinDays');
    } else bad(`${at}.op`, 'must be recency or form-completed');
    return;
  }
  const comb = ['all', 'any', 'not'].filter(k => k in x);
  if (keys.length !== 1 || comb.length !== 1) return bad(at, 'a condition has either "op" (recency, form-completed) or exactly one of: all, any, not');
  if (comb[0] === 'not') return checkWhen(x.not, `${at}.not`, bad, depth + 1, counter);
  const list = x[comb[0]];
  if (!Array.isArray(list) || !list.length || list.length > LIMITS.children) return bad(`${at}.${comb[0]}`, `must be a list of 1 to ${LIMITS.children} conditions`);
  list.forEach((c, i) => checkWhen(c, `${at}.${comb[0]}[${i}]`, bad, depth + 1, counter));
}

module.exports = { checkWhen, LIMITS, SYSTEMS };

if (require.main === module && process.argv.includes('--selftest')) {
  const assert = require('assert');
  const L = 'http://loinc.org|8310-5';
  const run = w => { const e = []; checkWhen(w, 'when', (p, m) => e.push(`${p}: ${m}`)); return e.join(' | '); };
  // the two conditions held by VCF's relationships (fever 7 days, DM2 90 days) are accepted
  const f = d => ({ all: [{ not: { op: 'form-completed', formId: 'body-temperature', withinDays: d } }, { not: { op: 'recency', concept: L, state: 'within', days: d } }] });
  assert.strictEqual(run(f(7)), ''); assert.strictEqual(run(f(90)), '');
  assert.strictEqual(run({ any: [{ op: 'recency', concept: L, state: 'older-than', days: 3650 }] }), '');
  // pinned against Market scripts/relation-schema.js (same messages for the same faults)
  const bad = [
    ['recency(8310-5) > 7', /must be an object/], [{ op: 'recency', concept: L, state: 'within', days: 7, script: 'x' }, /script: is not allowed/],
    [{ op: 'present', concept: L }, /op: must be recency or form-completed/], [{ op: 'recency', concept: 'http://example.org|1', state: 'within', days: 7 }, /concept: must be/],
    [{ op: 'recency', concept: L, state: 'recent', days: 7 }, /state: must be within or older-than/], [{ op: 'recency', concept: L, state: 'within', days: 4000 }, /days: must be a whole number/],
    [{ op: 'form-completed', formId: 'Hba1c', withinDays: 7 }, /formId: must be a form id/], [{ op: 'form-completed', formId: 'x', withinDays: 1.5 }, /withinDays: must be a whole number/],
    [{ all: [], any: [] }, /exactly one of/], [{ all: [] }, /list of 1 to 10/], [{ op: 'recency', all: [] }, /is not allowed here/]];
  for (const [w, re] of bad) assert.match(run(w), re, JSON.stringify(w));
  let deep = { op: 'form-completed', formId: 'x', withinDays: 1 }; for (let i = 0; i < 5; i++) deep = { not: deep };
  assert.match(run(deep), /nest at most 4/);
  assert.match(run({ all: Array.from({ length: 10 }, () => ({ all: Array.from({ length: 3 }, () => ({ op: 'form-completed', formId: 'x', withinDays: 1 })) })) }), /at most 20 parts/);
  console.log(`src/connectome/when.js selftest: ok (3 accepted, ${bad.length + 2} refused)`);
}
