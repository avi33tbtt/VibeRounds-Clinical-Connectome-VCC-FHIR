'use strict';
// VCC-FHIR setup selection (S6.18b, D-09): what the matcher and the signal engine may read under the installation's setup. Pure, no clock.
//   select(setup, { slices, rules }, { demo })  -> { demo, merged, rules, leftOut }
//     demo     true only when the server is in demo mode AND the setup says show "draft". Pass it on to match() and evaluate().
//     merged   mergeSlices of the switched-on slices (give it to match); draft relations are removed when demo is false
//     rules    the switched-on rules that may run (give them to evaluate)
//     leftOut  [{ kind, id, reason }] switched on but not used: not-available, version-changed, checksum-changed, invalid, draft-hidden,
//              not-usable (a proposed or retired rule)
//   pinOf(kind, content)  -> { kind, id, version, checksum }  what switchOn() pins
// Nothing that is not switched on is returned. A changed item is never used in place of the pinned one (accepting it is S6.20).
// Self-test:  node src/setup/select.js --selftest

const crypto = require('crypto');
const { validateSetup } = require('./store');
const { validateSlice, sliceChecksum, mergeSlices, canonical } = require('../connectome/slice');
const { validateRule } = require('../signals/rule-schema');

const checksumOf = (kind, x) => kind === 'slice' ? sliceChecksum(x) : 'sha256:' + crypto.createHash('sha256').update(canonical(x)).digest('hex');
const pinOf = (kind, x) => ({ kind, id: x.id, version: x.version, checksum: checksumOf(kind, x) });

function select(setup, available = {}, opts = {}) {
  const v = validateSetup(setup);
  if (!v.ok) throw new Error(`invalid setup: ${v.errors.join('; ')}`);
  const demo = opts.demo === true && setup.show === 'draft';
  const slices = [], rules = [], leftOut = [];
  for (const item of setup.items) {
    const out = reason => leftOut.push({ kind: item.kind, id: item.id, reason });
    const same = ((item.kind === 'slice' ? available.slices : available.rules) || []).filter(x => x && x.id === item.id);
    if (!same.length) { out('not-available'); continue; }
    const versioned = same.filter(x => x.version === item.version);
    if (!versioned.length) { out('version-changed'); continue; }
    const x = versioned.find(c => checksumOf(item.kind, c) === item.checksum);
    if (!x) { out('checksum-changed'); continue; }
    if (!(item.kind === 'slice' ? validateSlice(x) : validateRule(x)).ok) { out('invalid'); continue; }
    if (item.kind === 'slice') {
      if (!demo && x.relations.length && x.relations.every(r => r.reviewStatus === 'draft')) out('draft-hidden');
      else slices.push(x);
    } else if (x.status === 'reviewed' || (demo && x.status === 'draft')) rules.push(x);
    else out(x.status === 'draft' ? 'draft-hidden' : 'not-usable');
  }
  const merged = mergeSlices(slices);
  if (!demo) merged.relations = merged.relations.filter(r => r.reviewStatus !== 'draft');
  return { demo, merged, rules, leftOut };
}

module.exports = { select, pinOf };

if (require.main === module && process.argv.includes('--selftest')) {
  const assert = require('assert');
  const fs = require('fs');
  const path = require('path');
  const { emptySetup, switchOn, setShow } = require('./store');
  const { match } = require('../connectome/matcher');
  const { evaluate } = require('../signals/engine');
  const { resolveContext } = require('../context/resolver');
  const { extractBundle } = require('../fhir/extract');
  const demoRules = require('../signals/demo-rules').load();
  const root = path.join(__dirname, '..', '..');
  const read = f => JSON.parse(fs.readFileSync(path.join(root, f), 'utf8'));
  const slice = read(path.join('fixtures', 'slices', 'dm2-htn.slice.json'));
  const bundle = read(path.join('fixtures', 'pt-dm2-missing-a1c.json'));
  const available = { slices: [slice], rules: demoRules };
  const admin = { by: 'admin-a', at: '2026-12-10T04:00:00Z' };
  const rule = id => demoRules.find(r => r.id === id);
  const on = (...pins) => pins.reduce((s, p) => switchOn(s, p, admin), setShow(emptySetup(), 'draft', admin));
  const answer = (setup, demo, avail = available) => {
    const s = select(setup, avail, { demo });
    return {
      signals: evaluate(resolveContext(bundle, { connectome: { nodes: [], edges: [] }, asOf: '2026-12-10' }), s.rules, { demo: s.demo }).signals.map(x => x.ruleId),
      matches: match(s.merged, extractBundle(bundle).items, { demo: s.demo }).results.length,
      leftOut: s.leftOut.map(x => `${x.id}:${x.reason}`)
    };
  };

  // empty setup: nothing, even in demo mode and with "show draft"
  assert.deepStrictEqual(answer(emptySetup(), true), { signals: [], matches: 0, leftOut: [] });
  assert.deepStrictEqual(answer(on(), true), { signals: [], matches: 0, leftOut: [] });
  // the same Bundle under two setups gives two answers
  const a = on(pinOf('rule', rule('dm2-hba1c-missing')));
  const b = on(pinOf('rule', rule('cohort-analytics-available')), pinOf('slice', slice));
  assert.deepStrictEqual(answer(a, true), { signals: ['dm2-hba1c-missing'], matches: 0, leftOut: [] });
  const second = answer(b, true);
  assert.deepStrictEqual(second.signals, ['cohort-analytics-available']);
  assert.ok(second.matches > 0);
  // draft stays hidden outside demo mode, and in demo mode when the setup says reviewed only
  const hidden = { signals: [], matches: 0, leftOut: ['cohort-analytics-available:draft-hidden', `${slice.id}:draft-hidden`] };
  assert.deepStrictEqual(answer(b, false), hidden);
  assert.deepStrictEqual(answer(setShow(b, 'reviewed', admin), true), hidden);
  // a partly reviewed slice gives only its reviewed relations outside demo mode
  const part = JSON.parse(JSON.stringify(slice));
  Object.assign(part.relations[0], { reviewStatus: 'reviewed', reviewer: 'Test reviewer', evidence: 'Test evidence' });
  part.checksum = sliceChecksum(part);
  const p = select(on(pinOf('slice', part)), { slices: [part] });
  assert.deepStrictEqual([p.demo, p.merged.relations.map(r => r.id), p.leftOut], [false, [part.relations[0].id], []]);
  // changed, missing, or unusable items are left out and reported
  const reason = (setup, avail) => select(setup, avail, { demo: true }).leftOut.map(x => x.reason);
  const edited = { ...rule('dm2-hba1c-missing'), title: 'Edited' };
  assert.deepStrictEqual(reason(a, { rules: [edited] }), ['checksum-changed']);
  assert.deepStrictEqual(reason(a, { rules: [{ ...edited, version: 2 }] }), ['version-changed']);
  assert.deepStrictEqual(reason(a, {}), ['not-available']);
  assert.deepStrictEqual(reason(b, { rules: demoRules, slices: [{ ...slice, nodes: [] }] }), ['checksum-changed']);
  const retired = { ...rule('dm2-hba1c-missing'), status: 'retired' };
  assert.ok(['not-usable', 'invalid'].includes(reason(on(pinOf('rule', retired)), { rules: [retired] })[0]));
  console.log('setup selection selftest passed');
}
