'use strict';
// VCC-FHIR signal explanation text (T-063, S6.10c). Pure, deterministic, no dependencies.
//   explain(signal, { labels })  ->  string of plain sentences for one signal/1
//     labels  optional { "system|code": "name" }; the demo terminology subsets are used for names it does not give; else the code is shown
// Wording: the rule's own message first, then what was found and what was not found in the record, then where the signal came from.
// Only information is offered ("available", "consider" is left to the rule text); nothing is told to the reader to do.
// The finished text is checked with findOrderWording; if an order-like word is present the function throws, it never returns it.
// A draft rule is said to be a draft and unreviewed. Signals are never described as clinical advice.
// Self-test:  node src/signals/explain.js --selftest      Rewrite golden files:  node src/signals/explain.js --write-golden

const fs = require('fs');
const path = require('path');
const R = require('./rule-schema');

const ROOT = path.join(__dirname, '..', '..');
const SYS = { 'http://loinc.org': 'loinc-demo.json', 'http://snomed.info/sct': 'snomed-demo.json' };
let demoNames = null;
function demoLabel(id) {
  if (!demoNames) {
    demoNames = new Map();
    for (const [sys, file] of Object.entries(SYS)) for (const c of JSON.parse(fs.readFileSync(path.join(ROOT, 'terminology', file), 'utf8')).concepts) demoNames.set(`${sys}|${c.code}`, c.display);
  }
  return demoNames.get(id) || null;
}
const name = (id, labels) => (labels && labels[id]) || demoLabel(id) || id;
const list = a => (a.length <= 1 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1]);

function explain(signal, opts) {
  const v = R.validateSignal(signal);
  if (!v.ok) throw new Error('not a valid signal: ' + v.errors.map(e => e.code + ' ' + e.path).join('; '));
  const labels = (opts && opts.labels) || null;
  const out = [];
  if (signal.ruleStatus === 'draft') out.push('Draft rule, not reviewed by a clinician: shown for demonstration only.');
  out.push(signal.message);
  if (signal.matched.length) {
    out.push('Found in the record: ' + list(signal.matched.map(m => {
      let t = name(m.concept, labels);
      const bits = [];
      if (typeof m.value === 'number') bits.push(m.value + (m.unit ? ' ' + m.unit : ''));
      if (m.date) bits.push(m.date);
      return bits.length ? `${t} (${bits.join(', ')})` : t;
    })) + '.');
  }
  if (signal.missing.length) out.push('Not found in the record: ' + list(signal.missing.map(id => name(id, labels))) + '.');
  out.push(`Source: rule ${signal.ruleId}, version ${signal.ruleVersion}, status ${signal.ruleStatus}, as of ${signal.asOf}.`);
  out.push('Information only. Prototype with synthetic data, not for clinical use.');
  const text = out.join(' ');
  const bad = R.findOrderWording(text);
  if (bad.length) throw new Error('explanation contains order-like wording: ' + bad.join(', '));
  return text;
}
module.exports = { explain, name };

const goldenPath = n => path.join(ROOT, 'fixtures', 'golden', n + '.explanations.json');
const render = (n, signals) => JSON.stringify({ fixture: n, explanations: signals.map(s => ({ ruleId: s.ruleId, text: explain(s) })) }, null, 2) + '\n';

module.exports.selftest = () => {
  const assert = require('assert');
  const demo = require('./demo-rules');
  let count = 0;
  for (const n of demo.fixtureNames()) {
    const signals = demo.run(n, true).signals;
    for (const s of signals) {
      const t = explain(s);
      count++;
      assert.deepStrictEqual(R.findOrderWording(t), [], n + ' ' + s.ruleId + ': no order words');
      assert.ok(t.startsWith('Draft rule, not reviewed'), 'draft rules say so');
      assert.ok(/Source: rule \S+, version \d+, status draft/.test(t));
    }
    assert.strictEqual(fs.readFileSync(goldenPath(n), 'utf8'), render(n, signals), n + ': golden file differs (run --write-golden if the change is meant)');
  }
  // content: missing HbA1c names what is found and what is not, with codes turned into names
  const miss = explain(demo.run('pt-dm2-missing-a1c', true).signals.find(s => s.ruleId === 'dm2-hba1c-missing'));
  assert.ok(/Found in the record: .*\(\d{4}-\d{2}-\d{2}\)\./.test(miss) && /Not found in the record: Hemoglobin A1c/.test(miss), miss);
  // a value is shown with its unit; a caller's label wins over the demo name; an unknown code is shown as the code
  const base = demo.run('pt-dm2-missing-a1c', true).signals[0];
  const withValue = { ...base, matched: [{ concept: 'http://loinc.org|4548-4', value: 8.2, unit: '%', date: '2026-08-20' }], missing: ['http://loinc.org|99999-9'] };
  const t2 = explain(withValue, { labels: { 'http://loinc.org|4548-4': 'HbA1c' } });
  assert.ok(t2.includes('HbA1c (8.2 %, 2026-08-20)') && t2.includes('Not found in the record: http://loinc.org|99999-9.'), t2);
  // order-like wording in a signal is refused, not passed on
  assert.throws(() => explain({ ...base, message: 'The clinician should increase the dose.' }), /order|wording/);
  assert.throws(() => explain({ ...base, ruleId: 'x' , format: 'nope' }), /not a valid signal/);
  assert.strictEqual(explain(base), explain(JSON.parse(JSON.stringify(base))), 'same text twice');
  console.log(`explain.js selftest: ok (${count} explanations in golden files, no order words, draft said, order-like wording refused)`);
};
if (require.main === module) {
  if (process.argv.includes('--write-golden')) {
    const demo = require('./demo-rules');
    for (const n of demo.fixtureNames()) fs.writeFileSync(goldenPath(n), render(n, demo.run(n, true).signals));
    console.log('golden files written');
  } else if (process.argv.includes('--selftest')) module.exports.selftest();
}
