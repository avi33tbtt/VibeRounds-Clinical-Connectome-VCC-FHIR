'use strict';
// VCC-FHIR pinned copies (S6.20b, programme decision D-09): when an admin switches an item on, or accepts a newer version, a copy of the
// pinned content is kept beside the setup file (default data/pinned/, outside git). The matcher and the signal engine read that copy, so the
// same Bundle gives the same answer after an Update until an admin accepts the new version.
//   savePinned(dir, kind, content)      -> { kind, id, version, checksum }; writes <dir>/<kind>/<id>.<sha256 hex>.json atomically
//   readPinned(dir, setup)              -> { slices, rules }: the copy of each switched-on item, only if its content still has the pinned checksum
//   withPinned(dir, setup, offered)     -> { slices, rules }: the copies first, then what is offered now; give it to select() as `available`
//   prunePinned(dir, setup)             -> removes copies that no switched-on item pins any more (call after the setup was saved)
// A copy that is missing, unreadable or altered is simply not found: select() then reports the item as left out, never as something else.
// An item switched on before this existed has no copy and behaves as before (used only while the offered content still equals the pin).
// Self-test:  node src/setup/pinned.js --selftest

const fs = require('fs');
const path = require('path');
const { pinOf } = require('./select');

const hex = checksum => checksum.replace(/^sha256:/, '');
const fileFor = (dir, kind, id, checksum) => path.join(dir, kind, `${id}.${hex(checksum)}.json`);
const NAME = /^[a-z0-9][a-z0-9.-]*\.[0-9a-f]{64}\.json$/;

function savePinned(dir, kind, content) {
  const pin = pinOf(kind, content);
  const file = fileFor(dir, kind, pin.id, pin.checksum);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(content, null, 2) + '\n');
  fs.renameSync(tmp, file);
  return pin;
}

function readPinned(dir, setup) {
  const out = { slices: [], rules: [] };
  for (const item of setup.items) {
    try {
      const x = JSON.parse(fs.readFileSync(fileFor(dir, item.kind, item.id, item.checksum), 'utf8'));
      if (pinOf(item.kind, x).checksum === item.checksum) out[item.kind === 'slice' ? 'slices' : 'rules'].push(x);
    } catch (e) { /* no usable copy */ }
  }
  return out;
}

function withPinned(dir, setup, offered = {}) {
  const p = readPinned(dir, setup);
  return { slices: [...p.slices, ...(offered.slices || [])], rules: [...p.rules, ...(offered.rules || [])] };
}

function prunePinned(dir, setup) {
  const keep = new Set(setup.items.map(x => path.join(x.kind, `${x.id}.${hex(x.checksum)}.json`)));
  for (const kind of ['slice', 'rule']) {
    let names; try { names = fs.readdirSync(path.join(dir, kind)); } catch (e) { continue; }
    for (const n of names) if (NAME.test(n) && !keep.has(path.join(kind, n))) fs.rmSync(path.join(dir, kind, n), { force: true });
  }
}

module.exports = { savePinned, readPinned, withPinned, prunePinned };

if (require.main === module && process.argv.includes('--selftest')) {
  const assert = require('assert'), os = require('os');
  const { emptySetup, switchOn, switchOff } = require('./store');
  const rules = require('../signals/demo-rules').load();
  const [r0, r1] = rules;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vcc-pinned-'));
  try {
    const by = { by: 'Dr A', at: '2026-12-10T05:00:00Z' };
    const pin0 = savePinned(dir, 'rule', r0);
    assert.deepStrictEqual(pin0, pinOf('rule', r0));
    let setup = switchOn(emptySetup(), pin0, by);
    assert.deepStrictEqual(readPinned(dir, setup).rules, [r0], 'the copy is the pinned content');
    // offered content changed: the copy still comes first and matches the pin, the offered one does not
    const newer = { ...r0, version: r0.version + 1 };
    const both = withPinned(dir, setup, { rules: [newer] });
    assert.deepStrictEqual(both.rules.map(x => x.version), [r0.version, r0.version + 1]);
    // an item with no copy, a copy that was altered, and a copy of other content under the right name: not found
    setup = switchOn(setup, pinOf('rule', r1), by);
    assert.deepStrictEqual(readPinned(dir, setup).rules.map(x => x.id), [r0.id], 'no copy for r1');
    savePinned(dir, 'rule', r1);
    fs.writeFileSync(fileFor(dir, 'rule', r1.id, pinOf('rule', r1).checksum), JSON.stringify({ ...r1, title: 'Altered' }));
    assert.deepStrictEqual(readPinned(dir, setup).rules.map(x => x.id), [r0.id], 'an altered copy is not used');
    fs.writeFileSync(fileFor(dir, 'rule', r1.id, pinOf('rule', r1).checksum), '{');
    assert.deepStrictEqual(readPinned(dir, setup).rules.map(x => x.id), [r0.id], 'a damaged copy is not used');
    // accepting a newer version keeps the old copy until the setup is saved, then prune removes it
    savePinned(dir, 'rule', newer);
    const accepted = switchOn(setup, pinOf('rule', newer), by);
    assert.strictEqual(fs.readdirSync(path.join(dir, 'rule')).filter(n => n.startsWith(r0.id + '.')).length, 2);
    prunePinned(dir, accepted);
    assert.deepStrictEqual(readPinned(dir, accepted).rules.map(x => x.version), [r0.version + 1]);
    assert.strictEqual(fs.readdirSync(path.join(dir, 'rule')).filter(n => n.startsWith(r0.id + '.')).length, 1);
    // switching off removes the copy; a stranger file in the folder is left alone
    fs.writeFileSync(path.join(dir, 'rule', 'notes.txt'), 'x');
    prunePinned(dir, switchOff(accepted, { kind: 'rule', id: r0.id }, by));
    assert.ok(!fs.readdirSync(path.join(dir, 'rule')).some(n => n.startsWith(r0.id + '.')) && fs.existsSync(path.join(dir, 'rule', 'notes.txt')));
    prunePinned(path.join(dir, 'nothing-here'), accepted);   // no folder: no error
    console.log('setup pinned selftest passed');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
