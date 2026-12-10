'use strict';
// VCC-FHIR setup admins and the one change route's logic (S6.19a, programme decision D-09: only an admin changes the setup, audited).
// Claude's choice (owner may correct): an admin is a name plus the sha256 of a secret token, in a file outside git
// (env VCC_ADMINS_FILE, default data/admins.json): [{ "name": "Dr A", "tokenSha256": "<64 hex>" }]. No file or no admins means nobody may change anything.
// The name that goes into the setup history is the admin's name from the file, never anything the request says.
//   loadAdmins(file)                          -> [{name, tokenSha256}]; a missing file gives []; a damaged one throws
//   whoIs(authorizationHeader, admins)        -> the admin's name, or null (needs "Bearer <token>")
//   applyChange(setup, body, who, at, {rules}) -> { ok:true, setup, pinned? } | { ok:false, code }   (inputs unchanged)
//        body: { action:'on'|'off'|'accept', kind:'rule'|'slice', id }  or  { action:'show', show:'reviewed'|'draft' }
//        accept (S6.20b): the item must be switched on ('not-on' otherwise); it is pinned again at the highest version on offer, audited under the admin's name
//        (the same history entry as switching on). `pinned` is the content now pinned, for the caller to keep a copy of (src/setup/pinned.js).
//        The version and checksum come from the installed rule, never from the body. A slice or rule not on offer gives 'unknown-item'.
// Self-test:  node src/setup/admin.js --selftest

const fs = require('fs');
const crypto = require('crypto');
const { switchOn, switchOff, setShow } = require('./store');
const { pinOf } = require('./select');
const { cmp } = require('./updates');

const sha = t => crypto.createHash('sha256').update(t, 'utf8').digest('hex');

function loadAdmins(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  let a; try { a = JSON.parse(text); } catch { throw new Error('admins file is damaged: not JSON'); }
  if (!Array.isArray(a) || a.some(x => !x || typeof x.name !== 'string' || !x.name.trim() || !/^[0-9a-f]{64}$/.test(x.tokenSha256 || ''))) throw new Error('admins file is damaged: each admin needs a name and a 64-hex tokenSha256');
  return a;
}

function whoIs(header, admins) {
  const m = /^Bearer (\S{8,200})$/.exec(typeof header === 'string' ? header : '');
  if (!m) return null;
  const got = Buffer.from(sha(m[1]), 'hex');
  let found = null;
  for (const a of admins) if (crypto.timingSafeEqual(got, Buffer.from(a.tokenSha256, 'hex')) && !found) found = a.name;
  return found;
}

function applyChange(setup, body, who, at, { rules = [], slices = [] } = {}) {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const by = { by: who, at };
  if (b.action === 'show') {
    if (b.show !== 'reviewed' && b.show !== 'draft') return { ok: false, code: 'bad-change' };
    return { ok: true, setup: setShow(setup, b.show, by) };
  }
  if (b.action !== 'on' && b.action !== 'off' && b.action !== 'accept') return { ok: false, code: 'bad-change' };
  if ((b.kind !== 'rule' && b.kind !== 'slice') || typeof b.id !== 'string') return { ok: false, code: 'bad-change' };
  if (b.action === 'off') return { ok: true, setup: switchOff(setup, { kind: b.kind, id: b.id }, by) };
  if (b.action === 'accept' && !setup.items.some(x => x.kind === b.kind && x.id === b.id)) return { ok: false, code: 'not-on' };
  const usable = r => r.id === b.id && (b.kind === 'slice' || r.status === 'reviewed' || r.status === 'draft');
  const offered = (b.kind === 'rule' ? rules : slices).filter(usable);
  // accept takes the highest version on offer; switching on takes the first one found
  const item = b.action === 'accept' ? offered.slice().sort((x, y) => (cmp(b.kind, y.version, x.version) || 0))[0] : offered[0];
  if (!item) return { ok: false, code: 'unknown-item' };
  return { ok: true, setup: switchOn(setup, pinOf(b.kind, item), by), pinned: item };
}

module.exports = { loadAdmins, whoIs, applyChange, sha };

if (require.main === module && process.argv.includes('--selftest')) {
  const assert = require('assert'), os = require('os'), path = require('path');
  const { emptySetup } = require('./store');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vcc-admin-'));
  assert.deepStrictEqual(loadAdmins(path.join(dir, 'none.json')), []);
  const f = path.join(dir, 'admins.json');
  fs.writeFileSync(f, JSON.stringify([{ name: 'Dr A', tokenSha256: sha('token-of-dr-a') }]));
  const admins = loadAdmins(f);
  assert.strictEqual(whoIs('Bearer token-of-dr-a', admins), 'Dr A');
  for (const h of [undefined, '', 'token-of-dr-a', 'Bearer wrong-token-x', 'Bearer short', 'Basic token-of-dr-a']) assert.strictEqual(whoIs(h, admins), null);
  assert.strictEqual(whoIs('Bearer token-of-dr-a', []), null);
  fs.writeFileSync(f, '{"x":1}'); assert.throws(() => loadAdmins(f), /damaged/);
  const rules = require('../signals/demo-rules').load();
  assert.ok(rules.length >= 1, 'demo rules load');
  const r0 = rules[0], at = '2026-12-10T05:00:00Z', s0 = emptySetup();
  const frozen = JSON.stringify(s0);
  const on = applyChange(s0, { action: 'on', kind: 'rule', id: r0.id, version: 99, checksum: 'sha256:' + '0'.repeat(64), by: 'someone else' }, 'Dr A', at, { rules });
  assert.ok(on.ok); assert.strictEqual(on.setup.items.length, 1);
  assert.strictEqual(on.setup.items[0].version, pinOf('rule', r0).version, 'version from the rule, not the body');
  assert.strictEqual(on.setup.items[0].by, 'Dr A'); assert.strictEqual(JSON.stringify(s0), frozen);
  assert.strictEqual(applyChange(on.setup, { action: 'off', kind: 'rule', id: r0.id }, 'Dr A', at, { rules }).setup.items.length, 0);
  assert.strictEqual(applyChange(s0, { action: 'show', show: 'draft' }, 'Dr A', at, {}).setup.show, 'draft');
  const code = b => applyChange(s0, b, 'Dr A', at, { rules }).code;
  assert.strictEqual(code({ action: 'on', kind: 'rule', id: 'nope' }), 'unknown-item');
  assert.strictEqual(code({ action: 'on', kind: 'slice', id: 'x' }), 'unknown-item');
  { const sl = require('../setup/catalogue').readSlices(require('path').join(__dirname, '..', '..', 'fixtures', 'slices')).slices; const x = applyChange(s0, { action: 'on', kind: 'slice', id: sl[0].id }, 'Dr A', at, { slices: sl });
    assert.ok(x.ok); assert.deepStrictEqual(x.setup.items[0], { ...pinOf('slice', sl[0]), by: 'Dr A', at }); assert.strictEqual(applyChange(x.setup, { action: 'off', kind: 'slice', id: sl[0].id }, 'Dr A', at, {}).setup.items.length, 0); }
  { // S6.20b: accept pins the highest version on offer, under the admin's name; only for an item that is on
    const newer = { ...r0, version: r0.version + 1, title: 'Newer' }, older = { ...r0, version: r0.version - 1 || 0 };
    assert.strictEqual(applyChange(s0, { action: 'accept', kind: 'rule', id: r0.id }, 'Dr A', at, { rules: [newer] }).code, 'not-on');
    const a = applyChange(on.setup, { action: 'accept', kind: 'rule', id: r0.id, version: 99 }, 'Dr B', '2026-12-10T06:00:00Z', { rules: [r0, newer] });
    assert.ok(a.ok); assert.deepStrictEqual([a.setup.items[0].version, a.setup.items[0].by, a.setup.history.at(-1).action, a.pinned], [newer.version, 'Dr B', 'on', newer]);
    assert.strictEqual(on.setup.items[0].version, r0.version, 'the input is unchanged');
    assert.strictEqual(applyChange(on.setup, { action: 'accept', kind: 'rule', id: r0.id }, 'Dr B', at, { rules: [r0] }).setup, on.setup, 'nothing newer: nothing recorded');
    assert.strictEqual(applyChange(on.setup, { action: 'accept', kind: 'rule', id: r0.id }, 'Dr B', at, { rules: [] }).code, 'unknown-item');
    assert.strictEqual(applyChange(on.setup, { action: 'accept', kind: 'rule', id: r0.id }, 'Dr B', at, { rules: [{ ...newer, status: 'retired' }] }).code, 'unknown-item');
  }
  assert.strictEqual(code({ action: 'on', kind: 'rule', id: rules[0].id, x: 1 }) , undefined);
  for (const b of [null, [], {}, { action: 'wipe' }, { action: 'show', show: 'all' }, { action: 'on', kind: 'form', id: 'x' }, { action: 'on', kind: 'rule' }]) assert.strictEqual(code(b), 'bad-change');
  console.log('setup admin selftest passed');
}
