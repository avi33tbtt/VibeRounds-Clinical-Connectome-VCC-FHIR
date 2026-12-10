'use strict';
// VCC-FHIR setup catalogue (S6.19b): what this installation could switch on. Read-only, pure apart from reading files. No dependencies.
//   readSlices(dir)                         -> { slices, skipped }   every *.slice.json in dir, validated; a bad one is skipped and named, never offered
//   buildCatalogue({ slices, rules, setup }) -> { groups, items, notOffered }
//     item: { kind, id, version, checksum, title, status: 'draft'|'reviewed', group: {by, key}, on: bool, pinnedVersion? }
//     status: a slice is "reviewed" only when it has relations and every one is reviewed (released does not mean reviewed); a rule is its own status.
//     group (Claude's choice, owner may correct): a slice whose package is a pathway -> by "pathway"; any other slice -> by "disease" (its package id);
//            a rule -> by "rules". The Marketplace has no clean disease or pathway tag on a package yet, so this is the package type.
//     notOffered: proposed or retired rules (they can never run).
//     on / pinnedVersion: from the setup, so the screen shows what is switched on, and when the pinned version is not the one offered.
// Self-test:  node src/setup/catalogue.js --selftest

const fs = require('fs');
const path = require('path');
const { validateSlice } = require('../connectome/slice');
const { pinOf } = require('./select');

function readSlices(dir) {
  const slices = [], skipped = [];
  let names = []; try { names = fs.readdirSync(dir).filter(n => n.endsWith('.slice.json')).sort(); } catch (e) { return { slices, skipped }; }
  for (const n of names) {
    try {
      const s = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8'));
      const v = validateSlice(s);
      if (v.ok) slices.push(s); else skipped.push({ file: n, reason: 'invalid' });
    } catch (e) { skipped.push({ file: n, reason: 'unreadable' }); }
  }
  return { slices, skipped };
}

const sliceStatus = s => s.relations.length && s.relations.every(r => r.reviewStatus === 'reviewed') ? 'reviewed' : 'draft';

function buildCatalogue({ slices = [], rules = [], setup = { items: [] } } = {}) {
  const items = [], notOffered = [];
  const mark = it => {
    const on = setup.items.find(x => x.kind === it.kind && x.id === it.id);
    return { ...it, on: !!on, ...(on && (on.version !== it.version || on.checksum !== it.checksum) ? { pinnedVersion: on.version } : {}) };
  };
  for (const s of slices) {
    const p = pinOf('slice', s), pk = s.package || {};
    items.push(mark({ ...p, title: (s.nodes.find(n => n.id === pk.id) || {}).name || s.id, status: sliceStatus(s),
      group: pk.type === 'pathway' ? { by: 'pathway', key: pk.id } : { by: 'disease', key: pk.id } }));
  }
  for (const r of rules) {
    if (r.status !== 'reviewed' && r.status !== 'draft') { notOffered.push({ kind: 'rule', id: r.id, reason: 'not-usable' }); continue; }
    items.push(mark({ ...pinOf('rule', r), title: r.title || r.id, status: r.status, group: { by: 'rules', key: 'signal rules' } }));
  }
  items.sort((a, b) => (a.group.by + a.group.key + a.kind + a.id) < (b.group.by + b.group.key + b.kind + b.id) ? -1 : 1);
  const groups = [];
  for (const it of items) {
    let g = groups.find(x => x.by === it.group.by && x.key === it.group.key);
    if (!g) groups.push(g = { by: it.group.by, key: it.group.key, items: [] });
    g.items.push(`${it.kind}:${it.id}`);
  }
  return { groups, items, notOffered };
}

module.exports = { readSlices, buildCatalogue, sliceStatus };

if (require.main === module && process.argv.includes('--selftest')) {
  const assert = require('assert');
  const ROOT = path.join(__dirname, '..', '..');
  const { emptySetup, switchOn } = require('./store');
  const fx = readSlices(path.join(ROOT, 'fixtures', 'slices'));
  assert.deepStrictEqual([fx.slices.length, fx.skipped.length], [8, 0]);
  const rules = require('../signals/demo-rules').load();
  const cat = buildCatalogue({ slices: fx.slices, rules, setup: emptySetup() });
  assert.strictEqual(cat.items.length, 8 + rules.length);
  assert.ok(cat.items.every(i => i.status === 'draft' && i.on === false && /^sha256:[0-9a-f]{64}$/.test(i.checksum)));
  assert.deepStrictEqual(cat.groups.map(g => g.by).filter((v, i, a) => a.indexOf(v) === i), ['disease', 'rules']);
  assert.strictEqual(JSON.stringify(cat), JSON.stringify(buildCatalogue({ slices: fx.slices.slice().reverse(), rules: rules.slice().reverse(), setup: emptySetup() })), 'order of input does not matter');
  // a switched-on item is marked; an older pin is reported
  const s1 = fx.slices[0], p = pinOf('slice', s1);
  let setup = switchOn(emptySetup(), p, { by: 'Dr A', at: '2026-12-10T05:00:00Z' });
  let c2 = buildCatalogue({ slices: fx.slices, rules, setup });
  assert.deepStrictEqual(c2.items.filter(i => i.on).map(i => i.id), [s1.id]); assert.ok(!c2.items.find(i => i.on).pinnedVersion);
  setup = switchOn(emptySetup(), { ...p, version: '0.0.9', checksum: 'sha256:' + '1'.repeat(64) }, { by: 'Dr A', at: '2026-12-10T05:00:00Z' });
  assert.strictEqual(buildCatalogue({ slices: fx.slices, rules, setup }).items.find(i => i.on).pinnedVersion, '0.0.9');
  // reviewed only when every relation is reviewed; pathway grouping; unusable rules not offered
  const rev = JSON.parse(JSON.stringify(s1)); rev.relations.forEach(r => { r.reviewStatus = 'reviewed'; });
  assert.strictEqual(sliceStatus(rev), 'reviewed'); assert.strictEqual(sliceStatus({ relations: [] }), 'draft');
  const pw = JSON.parse(JSON.stringify(s1)); pw.package.type = 'pathway';
  assert.strictEqual(buildCatalogue({ slices: [pw] }).items[0].group.by, 'pathway');
  assert.deepStrictEqual(buildCatalogue({ rules: [{ ...rules[0], status: 'proposed' }, { ...rules[1], status: 'retired' }] }).notOffered.map(x => x.reason), ['not-usable', 'not-usable']);
  // a damaged slice file is skipped and named, a missing folder gives nothing
  const tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'vcc-cat-'));
  fs.writeFileSync(path.join(tmp, 'a.slice.json'), '{'); fs.writeFileSync(path.join(tmp, 'b.slice.json'), JSON.stringify({ ...s1, version: '9' }));
  fs.copyFileSync(path.join(ROOT, 'fixtures', 'slices', 'fever-profile.slice.json'), path.join(tmp, 'c.slice.json'));
  assert.deepStrictEqual(readSlices(tmp).skipped, [{ file: 'a.slice.json', reason: 'unreadable' }, { file: 'b.slice.json', reason: 'invalid' }]);
  assert.strictEqual(readSlices(tmp).slices.length, 1);
  assert.deepStrictEqual(readSlices(path.join(tmp, 'none')), { slices: [], skipped: [] });
  // the real export, when this machine has one (npm run update, then npm run export-slices)
  const real = path.join(ROOT, 'cache', 'slices');
  if (fs.existsSync(path.join(real, 'index.json'))) {
    const idx = JSON.parse(fs.readFileSync(path.join(real, 'index.json'), 'utf8')), r = readSlices(real);
    assert.deepStrictEqual([r.slices.length, r.skipped.length], [Object.keys(idx.slices).length || idx.slices.length, 0]);
    const rc = buildCatalogue({ slices: r.slices, rules });
    assert.ok(rc.items.filter(i => i.kind === 'slice').every(i => i.status === 'draft'), 'nothing in the real Marketplace is reviewed');
    console.log(`  real export: ${r.slices.length} slices offered, all draft`);
  } else console.log('  (no real slice export here: skipped)');
  console.log('setup catalogue selftest passed');
}
