'use strict';
// VCC-FHIR encyclopedia reader (S6.15a). Read-only, no dependencies. Reads a local Marketplace clone's encyclopedia/ folder.
//   readEncyclopedia(dir)  -> { elements, relationSets }  each item is the file's own content, sorted by id then version
// Every file is checked against encyclopedia/index.json (format vibe-encyclopedia/1): path, sha256 of the bytes, and type, id, version and
// status inside the file. Anything wrong throws EncyclopediaError (with .code); nothing partial is returned. Files the index does not list
// are not read. Relations are not judged here: the slice contract does that when a slice is made (S6.15b).
// Self-test:  node src/marketplace/encyclopedia.js --selftest

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const FORMAT = 'vibe-encyclopedia/1';
const TYPES = { 'encyclopedia-element': 'elements', 'relation-set': 'relationSets' };
// Other types the Marketplace index lists (it has a validator for each). Slices need only elements and relation sets, so these entries are skipped, not read.
const OTHER_TYPES = new Set(['analytics-spec', 'cql-library', 'decision-support-package', 'form', 'terminology-reference', 'trajectory-definition',
  // S25.02 (W73): package format v2 adds three types. Like the others, they are listed in the index and skipped here: slices need only elements and relation sets.
  'clinical-rule', 'agentic-workflow', 'hybrid']);
const ID = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)*$/;
const VERSION = /^\d+\.\d+\.\d+$/;

class EncyclopediaError extends Error { constructor(code, message) { super(message); this.name = 'EncyclopediaError'; this.code = code; } }
const fail = (code, m) => { throw new EncyclopediaError(code, m); };
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function parse(bytes, where) {
  try { return JSON.parse(bytes.toString('utf8')); } catch (e) { return fail('bad-json', `${where} is not valid JSON`); }
}
function readFile(dir, rel) {
  try { return fs.readFileSync(path.join(dir, rel)); } catch (e) { return fail('missing', `${rel} cannot be read`); }
}

function readEncyclopedia(dir) {
  const index = parse(readFile(dir, 'encyclopedia/index.json'), 'encyclopedia/index.json');
  if (!index || index.format !== FORMAT || !Array.isArray(index.entries)) fail('bad-format', `the index is not ${FORMAT}`);
  const out = { elements: [], relationSets: [] };
  const seen = new Set();
  for (const e of index.entries) {
    const where = e && typeof e.path === 'string' ? e.path : 'an index entry';
    if (e && OTHER_TYPES.has(e.type)) continue;
    if (!e || !Object.hasOwn(TYPES, e.type)) fail('unknown-type', `${where}: unknown type`);
    if (!ID.test(e.id) || !VERSION.test(e.version) || e.path !== `encyclopedia/${e.type}/${e.id}/${e.version}.json`) fail('bad-entry', `${where}: id, version and path do not agree`);
    if (seen.has(e.path)) fail('bad-entry', `${where}: listed twice`);
    seen.add(e.path);
    const bytes = readFile(dir, e.path);
    if (e.checksum !== 'sha256:' + crypto.createHash('sha256').update(bytes).digest('hex')) fail('checksum', `${e.path} does not match its checksum`);
    const x = parse(bytes, e.path);
    if (x.type !== e.type || x.id !== e.id || x.version !== e.version || x.status !== e.status) fail('bad-entry', `${e.path}: the file and the index disagree`);
    if (e.type === 'relation-set' && !Array.isArray(x.relations)) fail('bad-entry', `${e.path}: has no relations list`);
    out[TYPES[e.type]].push(x);
  }
  for (const list of Object.values(out)) list.sort((a, b) => cmp(a.id, b.id) || cmp(a.version, b.version));
  return out;
}

module.exports = { readEncyclopedia, EncyclopediaError };

if (require.main === module && process.argv.includes('--selftest')) {
  const assert = require('assert');
  const os = require('os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vcc-enc-'));
  try {
    const files = [
      { type: 'encyclopedia-element', id: 'core.b', version: '0.1.0', status: 'draft', name: 'B' },
      { type: 'encyclopedia-element', id: 'core.a', version: '0.1.0', status: 'draft', name: 'A' },
      { type: 'relation-set', id: 'core.rel', version: '0.1.0', status: 'draft', relations: [] },
    ];
    const entries = files.map(x => {
      const rel = `encyclopedia/${x.type}/${x.id}/${x.version}.json`, text = JSON.stringify(x);
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), text);
      return { id: x.id, type: x.type, version: x.version, status: x.status, path: rel, checksum: 'sha256:' + crypto.createHash('sha256').update(text).digest('hex') };
    });
    const index = list => fs.writeFileSync(path.join(dir, 'encyclopedia', 'index.json'), JSON.stringify({ format: FORMAT, entries: list }));
    index(entries);
    const got = readEncyclopedia(dir);
    assert.deepStrictEqual([got.elements.map(x => x.id), got.relationSets.map(x => x.id)], [['core.a', 'core.b'], ['core.rel']]);
    const refused = (list, code) => { index(list); assert.throws(() => readEncyclopedia(dir), e => e.code === code, code); };
    refused([{ ...entries[0], checksum: 'sha256:' + '0'.repeat(64) }], 'checksum');
    refused([{ ...entries[0], path: '../outside.json' }], 'bad-entry');
    refused([{ ...entries[0], status: 'reviewed' }], 'bad-entry');
    refused([entries[0], entries[0]], 'bad-entry');
    refused([{ ...entries[0], type: 'other' }], 'unknown-type');
    index([...entries, { id: 'dm.spec', type: 'analytics-spec', version: '0.1.0', status: 'draft', path: 'encyclopedia/analytics-spec/dm.spec/0.1.0.json', checksum: 'sha256:' + '0'.repeat(64) }]);
    assert.strictEqual(readEncyclopedia(dir).elements.length, 2, 'a listed analytics-spec is skipped, not read');
    for (const type of ['clinical-rule', 'agentic-workflow', 'hybrid']) {
      index([...entries, { id: 'ckd.rule', type, version: '0.1.0', status: 'draft', path: `encyclopedia/${type}/ckd.rule/0.1.0.json`, checksum: 'sha256:' + '0'.repeat(64) }]);
      assert.strictEqual(readEncyclopedia(dir).elements.length, 2, `a listed ${type} is skipped, not read`);
    }
    refused([{ ...entries[0], type: 'clinical-rules' }], 'unknown-type');
    index(entries);
    fs.appendFileSync(path.join(dir, entries[0].path), ' ');
    assert.throws(() => readEncyclopedia(dir), e => e.code === 'checksum', 'an edited file is refused');
    fs.rmSync(path.join(dir, entries[0].path));
    assert.throws(() => readEncyclopedia(dir), e => e.code === 'missing');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }

  const real = [process.env.VCC_MARKETPLACE_DIR, path.join(__dirname, '..', '..', '..', 'Vibe-Rounds---Marketplace')]
    .filter(Boolean).find(d => fs.existsSync(path.join(d, 'encyclopedia', 'index.json')));
  if (!real) console.log('encyclopedia.js selftest: ok (mini); real clone NOT FOUND, skipped (set VCC_MARKETPLACE_DIR)');
  else {
    const r = readEncyclopedia(real);
    assert.ok(r.elements.length > 0 && r.relationSets.length > 0);
    console.log(`encyclopedia.js selftest: ok (mini; real clone ${r.elements.length} elements, ${r.relationSets.length} relation sets, ${r.relationSets.reduce((n, s) => n + s.relations.length, 0)} relations)`);
  }
}
