'use strict';
// VCC-FHIR installation setup store (S6.18a, programme decision D-09). One record per installation. No dependencies, no clock.
// The setup only CHOOSES among published slices and rules; nothing is written or reviewed here. Nothing is on by default.
//   emptySetup()                                   -> a setup with nothing on, showing reviewed content only
//   switchOn(setup, {kind,id,version,checksum}, {by,at})  -> new setup; pins that version (switching on another version replaces the pin)
//   switchOff(setup, {kind,id}, {by,at})           -> new setup
//   setShow(setup, 'reviewed'|'draft', {by,at})    -> new setup ('draft' is only the choice: it takes effect in demo mode only, S6.18b)
//   validateSetup(x)                               -> { ok, errors }
//   loadSetup(file)                                -> the stored setup; a missing file is an empty setup; a damaged one throws
//   saveSetup(file, setup)                         -> writes atomically; refuses a record whose history does not extend the stored one
// Every change appends to `history` (who and when), the audit trail. The inputs are never changed. Who may change the setup (admin only)
// is enforced by whatever offers a change (S6.19); there is no write route yet.
// Self-test:  node src/setup/store.js --selftest

const fs = require('fs');
const path = require('path');

const FORMAT = 'vcc-fhir/setup/1';
const KINDS = ['slice', 'rule'];
const SHOW = ['reviewed', 'draft'];
const ACTIONS = ['on', 'off', 'show'];
const SHA = /^sha256:[0-9a-f]{64}$/;
const ID = /^[a-z0-9][a-z0-9.-]*$/;
const AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const isWho = v => typeof v === 'string' && v.trim() !== '' && v.length <= 200;
const isAt = v => typeof v === 'string' && AT.test(v) && !Number.isNaN(Date.parse(v));
// a slice version is MAJOR.MINOR.PATCH; a rule version is a whole number
const isVersion = (kind, v) => kind === 'rule' ? Number.isInteger(v) && v >= 1 : typeof v === 'string' && /^\d+\.\d+\.\d+$/.test(v);
const keyOf = x => `${x.kind}|${x.id}`;

const emptySetup = () => ({ format: FORMAT, show: 'reviewed', items: [], history: [] });

function validateSetup(s) {
  const errors = [];
  const bad = (at, m) => errors.push(`${at}: ${m}`);
  const only = (o, at, names) => {
    if (!isObj(o)) { bad(at, 'must be an object'); return false; }
    for (const k of names) if (!(k in o)) bad(`${at}.${k}`, 'is required');
    for (const k of Object.keys(o)) if (!names.includes(k)) bad(`${at}.${k}`, 'is not a field of this schema');
    return true;
  };
  const target = (x, at) => {
    if (!KINDS.includes(x.kind)) bad(`${at}.kind`, `must be one of: ${KINDS.join(', ')}`);
    if (typeof x.id !== 'string' || !ID.test(x.id)) bad(`${at}.id`, 'must be a slice or rule id');
  };
  const pin = (x, at) => {
    if (!isVersion(x.kind, x.version)) bad(`${at}.version`, 'is not a version of this kind');
    if (typeof x.checksum !== 'string' || !SHA.test(x.checksum)) bad(`${at}.checksum`, 'must be sha256:<64 hex>');
  };
  const who = (x, at) => {
    if (!isWho(x.by)) bad(`${at}.by`, 'must name who made the change');
    if (!isAt(x.at)) bad(`${at}.at`, 'must be a UTC date and time');
  };
  if (!only(s, 'setup', ['format', 'show', 'items', 'history'])) return { ok: false, errors };
  if (s.format !== FORMAT) bad('setup.format', `must be "${FORMAT}"`);
  if (!SHOW.includes(s.show)) bad('setup.show', `must be one of: ${SHOW.join(', ')}`);
  if (!Array.isArray(s.items)) bad('setup.items', 'must be a list');
  else {
    const seen = new Set();
    s.items.forEach((x, i) => {
      const at = `setup.items[${i}]`;
      if (!only(x, at, ['kind', 'id', 'version', 'checksum', 'by', 'at'])) return;
      target(x, at); pin(x, at); who(x, at);
      if (seen.has(keyOf(x))) bad(`${at}.id`, 'is listed twice');
      seen.add(keyOf(x));
    });
  }
  if (!Array.isArray(s.history)) bad('setup.history', 'must be a list');
  else s.history.forEach((x, i) => {
    const at = `setup.history[${i}]`;
    if (!isObj(x) || !ACTIONS.includes(x.action)) { bad(`${at}.action`, `must be one of: ${ACTIONS.join(', ')}`); return; }
    const names = x.action === 'show' ? ['show'] : x.action === 'on' ? ['kind', 'id', 'version', 'checksum'] : ['kind', 'id'];
    only(x, at, ['action', ...names, 'by', 'at']);
    who(x, at);
    if (x.action === 'show') { if (!SHOW.includes(x.show)) bad(`${at}.show`, `must be one of: ${SHOW.join(', ')}`); return; }
    target(x, at);
    if (x.action === 'on') pin(x, at);
  });
  // the current state must be what the history says, so a hand edit that skips the audit trail is noticed
  if (!errors.length) {
    const items = new Map(); let show = 'reviewed';
    for (const { action, ...x } of s.history) {
      if (action === 'show') show = x.show;
      else if (action === 'on') items.set(keyOf(x), x);
      else items.delete(keyOf(x));
    }
    const flat = list => JSON.stringify(list.map(x => [x.kind, x.id, x.version, x.checksum, x.by, x.at]).sort());
    if (show !== s.show) bad('setup.show', 'does not agree with the history');
    if (flat([...items.values()]) !== flat(s.items)) bad('setup.items', 'do not agree with the history');
  }
  return { ok: errors.length === 0, errors };
}

function checked(s) {
  const v = validateSetup(s);
  if (!v.ok) throw new Error(`invalid setup: ${v.errors.join('; ')}`);
  return s;
}
const sorted = items => items.slice().sort((a, b) => keyOf(a) < keyOf(b) ? -1 : 1);

function switchOn(setup, item, { by, at } = {}) {
  checked(setup);
  const entry = { kind: item.kind, id: item.id, version: item.version, checksum: item.checksum };
  const old = setup.items.find(x => keyOf(x) === keyOf(entry));
  if (old && old.version === entry.version && old.checksum === entry.checksum) return setup;
  return checked({ ...setup, items: sorted([...setup.items.filter(x => x !== old), { ...entry, by, at }]), history: [...setup.history, { action: 'on', ...entry, by, at }] });
}

function switchOff(setup, { kind, id }, { by, at } = {}) {
  checked(setup);
  const rest = setup.items.filter(x => keyOf(x) !== keyOf({ kind, id }));
  if (rest.length === setup.items.length) return setup;
  return checked({ ...setup, items: rest, history: [...setup.history, { action: 'off', kind, id, by, at }] });
}

function setShow(setup, show, { by, at } = {}) {
  checked(setup);
  if (setup.show === show) return setup;
  return checked({ ...setup, show, history: [...setup.history, { action: 'show', show, by, at }] });
}

function loadSetup(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return emptySetup(); throw e; }
  let s;
  try { s = JSON.parse(text); } catch { throw new Error('setup file is damaged: not JSON'); }
  return checked(s);
}

function saveSetup(file, setup) {
  checked(setup);
  const stored = loadSetup(file).history;
  if (JSON.stringify(setup.history.slice(0, stored.length)) !== JSON.stringify(stored)) throw new Error('refused: the setup was changed since it was read (history does not extend the stored one)');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(setup, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

module.exports = { FORMAT, KINDS, emptySetup, validateSetup, switchOn, switchOff, setShow, loadSetup, saveSetup };

if (require.main === module && process.argv.includes('--selftest')) {
  const assert = require('assert');
  const os = require('os');
  const sha = c => `sha256:${c.repeat(64)}`;
  const admin = { by: 'admin-a', at: '2026-12-10T04:00:00Z' };
  const slice = { kind: 'slice', id: 'fever.slice', version: '0.1.0', checksum: sha('a') };
  const rule = { kind: 'rule', id: 'dm2-hba1c-missing', version: 1, checksum: sha('b') };

  const empty = emptySetup();
  assert.deepStrictEqual([empty.items, empty.show, validateSetup(empty).ok], [[], 'reviewed', true], 'nothing is on by default');
  const frozen = JSON.stringify(empty);
  const one = switchOn(empty, slice, admin);
  const two = switchOn(one, rule, admin);
  assert.strictEqual(JSON.stringify(empty), frozen, 'inputs are not changed');
  assert.deepStrictEqual(two.items.map(x => `${x.kind}:${x.id}@${x.version}:${x.by}`), ['rule:dm2-hba1c-missing@1:admin-a', 'slice:fever.slice@0.1.0:admin-a']);
  assert.strictEqual(switchOn(two, slice, admin), two, 'the same pin again records nothing');
  const newer = switchOn(two, { ...slice, version: '0.2.0', checksum: sha('c') }, admin);
  assert.deepStrictEqual([newer.items.length, newer.items[1].version, newer.history.length], [2, '0.2.0', 3]);
  const off = switchOff(newer, slice, admin);
  assert.deepStrictEqual([off.items.map(x => x.kind), off.history.length], [['rule'], 4]);
  assert.strictEqual(switchOff(off, slice, admin), off);
  assert.deepStrictEqual([setShow(off, 'draft', admin).show, setShow(off, 'reviewed', admin)], ['draft', off]);

  // a change without a person or a time, an unknown kind, a bad pin: refused
  assert.throws(() => switchOn(empty, slice, { at: admin.at }), /name who/);
  assert.throws(() => switchOn(empty, slice, { by: 'admin-a', at: 'today' }), /UTC/);
  assert.throws(() => switchOn(empty, { ...slice, kind: 'relation' }, admin), /kind/);
  assert.throws(() => switchOn(empty, { ...slice, checksum: 'x' }, admin), /checksum/);
  assert.throws(() => switchOn(empty, { ...rule, version: '1.0.0' }, admin), /version/);
  assert.throws(() => setShow(empty, 'all', admin), /show/);
  // a hand edit that skips the history is noticed
  assert.ok(!validateSetup({ ...empty, show: 'draft' }).ok);
  assert.ok(!validateSetup({ ...two, items: [] }).ok);

  // file: missing is empty, round trip, stale writer refused, damaged refused
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vcc-setup-'));
  try {
    const file = path.join(dir, 'sub', 'setup.json');
    assert.deepStrictEqual(loadSetup(file), emptySetup());
    saveSetup(file, one);
    saveSetup(file, two);
    assert.deepStrictEqual(loadSetup(file), two);
    assert.throws(() => saveSetup(file, switchOn(one, { ...rule, id: 'other' }, admin)), /changed since/);
    assert.throws(() => saveSetup(file, emptySetup()), /changed since/);
    assert.deepStrictEqual(loadSetup(file), two);
    assert.deepStrictEqual(fs.readdirSync(path.dirname(file)), ['setup.json']);
    fs.writeFileSync(file, '{');
    assert.throws(() => loadSetup(file), /damaged/);
    assert.throws(() => saveSetup(file, one), /damaged/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  console.log('setup store selftest passed');
}
