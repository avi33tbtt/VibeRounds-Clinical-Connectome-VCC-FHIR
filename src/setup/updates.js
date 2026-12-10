'use strict';
// VCC-FHIR setup updates report (S6.20a, programme decision D-09): after an Update, which switched-on items are no longer offered as pinned,
// and how many other Marketplace changes touch items that are off. Report only: nothing is applied, the setup is never changed here.
//   updatesReport(setup, { slices, rules }, lastDiff)  -> { format, applied: false, onChanged: [...], offChangedCount, diffSeen }
//     onChanged: one entry for each switched-on item whose pin (version and checksum) is not what is offered now:
//        { kind, id, state, pinned: {version, checksum}, offered: {version, checksum} | null }
//        state: 'newer-version' (offered version is higher), 'other-version' (offered version is lower or not comparable), 'changed' (same version, other content), 'not-offered' (gone)
//     offChangedCount: the packages in lastDiff (the S6.05c diff saved by npm run update) that no switched-on slice belongs to. Counted, never listed as a change to apply.
//     diffSeen: whether a diff was given. A rule has no Marketplace package, so a rule change shows only through its own pin.
//   Keeping the pinned content in use is src/setup/pinned.js; accepting the new version is action "accept" in src/setup/admin.js (S6.20b).
// Self-test:  node src/setup/updates.js --selftest

const { pinOf } = require('./select');

const FORMAT = 'vcc-fhir/setup-updates/1';
const parts = v => String(v).split('.').map(Number);
function cmp(kind, a, b) {   // -1, 0, 1, or null when not comparable
  if (kind === 'rule') return Number.isInteger(a) && Number.isInteger(b) ? Math.sign(a - b) : null;
  const x = parts(a), y = parts(b);
  if (x.length !== 3 || y.length !== 3 || [...x, ...y].some(Number.isNaN)) return null;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
}

function updatesReport(setup, offered = {}, lastDiff = null) {
  const onChanged = [], onKeys = new Set();
  for (const it of setup.items) {
    const all = ((it.kind === 'slice' ? offered.slices : offered.rules) || []).filter(x => x && x.id === it.id);
    if (it.kind === 'slice') for (const s of all) if (s.package) onKeys.add(`${s.package.type}:${s.package.id}`);
    const pins = all.map(x => pinOf(it.kind, x));
    if (pins.some(p => p.version === it.version && p.checksum === it.checksum)) continue;
    const pinned = { version: it.version, checksum: it.checksum };
    if (!pins.length) { onChanged.push({ kind: it.kind, id: it.id, state: 'not-offered', pinned, offered: null }); continue; }
    const o = pins.slice().sort((a, b) => (cmp(it.kind, b.version, a.version) || 0))[0];   // the highest offered version
    const c = cmp(it.kind, o.version, it.version);
    onChanged.push({ kind: it.kind, id: it.id, state: c === 0 ? 'changed' : c === 1 ? 'newer-version' : 'other-version', pinned, offered: { version: o.version, checksum: o.checksum } });
  }
  onChanged.sort((a, b) => (a.kind + a.id < b.kind + b.id ? -1 : 1));
  const pk = lastDiff && Array.isArray(lastDiff.packages) ? lastDiff.packages : [];
  return { format: FORMAT, applied: false, onChanged, offChangedCount: pk.filter(p => !onKeys.has(p.key)).length, diffSeen: !!lastDiff };
}

module.exports = { FORMAT, updatesReport, cmp };

if (require.main === module && process.argv.includes('--selftest')) {
  const assert = require('assert'), path = require('path');
  const { readSlices } = require('./catalogue');
  const { emptySetup, switchOn } = require('./store');
  const { select } = require('./select');
  const { sliceChecksum } = require('../connectome/slice');
  const rules = require('../signals/demo-rules').load();
  const sl = readSlices(path.join(__dirname, '..', '..', 'fixtures', 'slices')).slices;
  const A = sl.find(s => s.id === 'dm2-htn.module.slice'), B = sl.find(s => s.id === 'case-profile-dm2.slice'), C = sl.find(s => s.id === 'fever.profile.slice');
  const bump = (s, version) => { const n = JSON.parse(JSON.stringify(s)); n.version = version; n.checksum = sliceChecksum(n); return n; };
  const edit = s => { const n = JSON.parse(JSON.stringify(s)); n.relations[0].rationale += ' (edited)'; n.checksum = sliceChecksum(n); return n; };
  const by = { by: 'Dr A', at: '2026-12-10T05:00:00Z' };
  let setup = emptySetup();
  for (const x of [A, B, C]) setup = switchOn(setup, pinOf('slice', x), by);
  setup = switchOn(setup, pinOf('rule', rules[0]), by); setup = switchOn(setup, pinOf('rule', rules[1]), by);
  const frozen = JSON.stringify(setup);
  const diff = { packages: [{ key: 'disease-module:dm2-htn', change: 'changed' }, { key: 'cohort-module:htn', change: 'changed' }, { key: 'case-pathway:x', change: 'added' }] };
  // nothing changed: nothing reported
  let r = updatesReport(setup, { slices: sl, rules }, null);
  assert.deepStrictEqual([r.onChanged, r.offChangedCount, r.diffSeen, r.applied], [[], 0, false, false]);
  // A has a newer version, B changed in place, C is gone, rule 0 has a newer version, rule 1 is unchanged
  const offered = { slices: [bump(A, '0.2.0'), edit(B), ...sl.filter(s => ![A, B, C].includes(s))], rules: [{ ...rules[0], version: rules[0].version + 1 }, ...rules.slice(1)] };
  r = updatesReport(setup, offered, diff);
  assert.deepStrictEqual(r.onChanged.map(x => `${x.kind}:${x.id}:${x.state}`), ['rule:' + rules[0].id + ':newer-version', 'slice:case-profile-dm2.slice:changed', 'slice:dm2-htn.module.slice:newer-version', 'slice:fever.profile.slice:not-offered']);
  assert.deepStrictEqual(r.onChanged[2].offered.version, '0.2.0'); assert.strictEqual(r.onChanged[2].pinned.version, A.version); assert.strictEqual(r.onChanged[3].offered, null);
  // the diff counts only what no switched-on slice belongs to: dm2-htn belongs to a switched-on slice, the other two do not
  assert.deepStrictEqual([r.offChangedCount, r.diffSeen], [2, true]);
  // not applied: the setup is unchanged, and select() does not use the changed item in place of the pinned one
  assert.strictEqual(JSON.stringify(setup), frozen);
  const used = select(setup, offered, { demo: true });
  assert.ok(!used.merged.checksums.some(c => c.id === A.id || c.id === B.id), 'neither the changed nor the newer item is used');
  assert.deepStrictEqual(used.leftOut.filter(x => x.id === A.id || x.id === B.id).map(x => x.reason).sort(), ['checksum-changed', 'version-changed']);
  // an offered lower version is reported as other-version; with both offered, the pinned one is still current
  r = updatesReport(setup, { slices: [bump(A, '0.0.1')], rules: [] }, null); assert.strictEqual(r.onChanged.find(x => x.id === A.id).state, 'other-version');
  r = updatesReport(setup, { slices: [bump(A, '0.2.0'), A, B, C], rules }, null); assert.deepStrictEqual(r.onChanged, []);
  // an off item that changed is only counted
  r = updatesReport(emptySetup(), { slices: [bump(A, '0.2.0')], rules: [] }, diff); assert.deepStrictEqual([r.onChanged, r.offChangedCount], [[], 3]);
  console.log('setup updates selftest passed');
}
