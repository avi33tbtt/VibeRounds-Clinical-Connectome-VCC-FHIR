'use strict';
// VCC-FHIR demo rules (T-062, S6.10b). Four DRAFT rules in rules/demo/*.rule.json, unreviewed, for the engine's demo mode only (V-013).
//   load()  -> the rules, sorted by id, each checked with validateRule
// Golden files: fixtures/golden/<fixture>.signals.json = what evaluate(...) returns in demo mode for each synthetic fixture at asOf 2026-12-10.
// Self-test:  node src/signals/demo-rules.js --selftest        Rewrite the golden files:  node src/signals/demo-rules.js --write-golden
const fs = require('fs');
const path = require('path');
const R = require('./rule-schema');
const { evaluate } = require('./engine');
const { resolveContext } = require('../context/resolver');

const ROOT = path.join(__dirname, '..', '..');
const ASOF = '2026-12-10';

function load() {
  const dir = path.join(ROOT, 'rules', 'demo');
  const rules = fs.readdirSync(dir).filter(f => f.endsWith('.rule.json')).sort().map(f => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
  for (const r of rules) { const v = R.validateRule(r); if (!v.ok) throw new Error(`demo rule ${r.id} is not valid: ${v.errors.map(e => e.code + ' ' + e.path).join('; ')}`); }
  return rules.sort((a, b) => (a.id < b.id ? -1 : 1));
}
const fixtureNames = () => Object.keys(JSON.parse(fs.readFileSync(path.join(ROOT, 'fixtures', 'index.json'), 'utf8')).sha256).sort();
function run(name, demo) {
  const bundle = JSON.parse(fs.readFileSync(path.join(ROOT, 'fixtures', name + '.json'), 'utf8'));
  const context = resolveContext(bundle, { connectome: { nodes: [], edges: [] }, asOf: ASOF });
  return evaluate(context, load(), { demo });
}
const goldenPath = name => path.join(ROOT, 'fixtures', 'golden', name + '.signals.json');
const text = o => JSON.stringify(o, null, 2) + '\n';

module.exports = { ASOF, load, run, fixtureNames };

module.exports.selftest = () => {
  const assert = require('assert');
  const rules = load();
  assert.deepStrictEqual(rules.map(r => r.id), ['cohort-analytics-available', 'dm2-hba1c-missing', 'dm2-hba1c-overdue', 'dm2-htn-pathway']);
  assert.ok(rules.every(r => r.status === 'draft' && !('reviewedBy' in r)), 'all demo rules are draft and unreviewed');
  // expected sets, written by hand from the fixtures (not copied from the golden files)
  const expected = {
    'pt-dm2-a': ['cohort-analytics-available'],
    'pt-dm2-missing-a1c': ['cohort-analytics-available', 'dm2-hba1c-missing'],
    'pt-dm2-stale-a1c': ['cohort-analytics-available', 'dm2-hba1c-overdue'],
    'pt-dm2htn-c': ['cohort-analytics-available', 'dm2-htn-pathway'],
    'pt-htn-b': ['cohort-analytics-available'],
    'pt-fever-d': [], 'pt-empty': []
  };
  assert.deepStrictEqual(fixtureNames(), Object.keys(expected).sort());
  for (const name of fixtureNames()) {
    const demo = run(name, true);
    assert.deepStrictEqual(demo.signals.map(s => s.ruleId), expected[name], name);
    assert.ok(demo.signals.every(s => s.ruleStatus === 'draft' && R.validateSignal(s).ok), name + ': draft label and valid signal');
    assert.deepStrictEqual(run(name, false).signals, [], name + ': nothing outside demo mode');
    assert.strictEqual(fs.readFileSync(goldenPath(name), 'utf8'), text({ fixture: name, asOf: ASOF, demo: true, signals: demo.signals }), name + ': golden file differs (run --write-golden if the change is meant)');
  }
  console.log('demo-rules.js selftest: ok (4 draft rules, 7 fixtures in golden files, none outside demo mode)');
};
if (require.main === module) {
  if (process.argv.includes('--write-golden')) {
    for (const name of fixtureNames()) fs.writeFileSync(goldenPath(name), text({ fixture: name, asOf: ASOF, demo: true, signals: run(name, true).signals }));
    console.log('golden files written');
  } else if (process.argv.includes('--selftest')) module.exports.selftest();
}
