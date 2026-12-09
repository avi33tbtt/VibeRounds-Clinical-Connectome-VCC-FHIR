'use strict';
// Terminology version pins (T-022). Pure, no dependencies.
// A concept node pins the terminology version it was made from (`node.version`, concept contract in docs/CONTRACTS.md section 1).
// checkPins(nodes, indexes) compares each pin with the version of the index now loaded for that system and says what changed.
//   indexes: { 'http://loinc.org': <index with .system, .version, .get(code)> }   (SNOMED CT joins in S6.02)
// A result per concept node: { id, system, code, pinned, current, status } with status
//   ok | version-changed | unknown-code (the code is not in the current release) | no-index (nothing loaded for that system).
// Nothing is changed or repaired here: a changed pin is a signal for a human to review the node's edges again.
// Self-test:  node src/terminology/pins.js --selftest

function checkPins(nodes, indexes) {
  const out = [];
  for (const n of nodes) {
    if (!n || n.kind !== 'concept') continue;                     // package nodes pin their own version elsewhere
    const idx = indexes && indexes[n.system];
    const r = { id: n.id, system: n.system, code: n.code, pinned: n.version, current: idx ? idx.version : null, status: 'ok' };
    if (!idx) r.status = 'no-index';
    else if (!idx.get(n.code)) r.status = 'unknown-code';
    else if (idx.version !== n.version) r.status = 'version-changed';
    out.push(r);
  }
  return out;
}

const changed = (results) => results.filter((r) => r.status !== 'ok');

module.exports = { checkPins, changed };

module.exports.selftest = () => {
  const assert = require('assert');
  const path = require('path');
  const L = require('./loinc');
  const schema = require('../connectome/schema');
  const demo = path.join(__dirname, '..', '..', 'terminology', 'loinc-demo.json');
  const v1 = L.loadSubsetFile(demo);

  // every lookup names its system and version
  const hit = v1.lookup('4548-4');
  assert.strictEqual(hit.system, 'http://loinc.org');
  assert.strictEqual(hit.version, 'demo-1');
  assert.strictEqual(hit.entry.code, '4548-4');
  assert.strictEqual(v1.lookup('9999-9'), null);

  // nodes made from the index pin its version and still pass the concept contract
  const nodes = ['4548-4', '8480-6', '85354-9'].map((c) => v1.toConcept(c));
  nodes.forEach((n) => assert.strictEqual(n.version, 'demo-1'));
  assert.deepStrictEqual(changed(checkPins(nodes, { [v1.system]: v1 })), [], 'same version: nothing changed');

  // a newer release of the same subset: every pin is reported, none is rewritten
  const raw = JSON.parse(require('fs').readFileSync(demo, 'utf8'));
  const v2 = L.fromSubset({ ...raw, version: 'demo-2' });
  const r2 = checkPins(nodes, { [v2.system]: v2 });
  assert.deepStrictEqual(r2.map((r) => r.status), ['version-changed', 'version-changed', 'version-changed']);
  assert.deepStrictEqual([r2[0].pinned, r2[0].current], ['demo-1', 'demo-2']);
  nodes.forEach((n) => assert.strictEqual(n.version, 'demo-1', 'a check never edits the node'));

  // a code that left the release is reported as such, not as a version change alone
  const without = L.fromSubset({ ...raw, version: 'demo-2', concepts: raw.concepts.filter((c) => c.code !== '4548-4') });
  const r3 = checkPins(nodes, { [without.system]: without });
  assert.strictEqual(r3[0].status, 'unknown-code');
  assert.strictEqual(r3[1].status, 'version-changed');

  // no index for the system, and non-concept nodes, are handled plainly
  assert.strictEqual(checkPins(nodes, {})[0].status, 'no-index');
  assert.strictEqual(checkPins(nodes, {})[0].current, null);
  assert.deepStrictEqual(checkPins([{ kind: 'package', id: 'p' }, null], { [v1.system]: v1 }), []);

  // planted fault: a check that ignored the version would pass r2 as unchanged
  assert.ok(r2.every((r) => r.status !== 'ok'));
  console.log('pins.js selftest: ok (lookup, same version, newer version, removed code, no index)');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
