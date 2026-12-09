'use strict';
// VCC-FHIR Marketplace diff (T-045). Pure, deterministic, no dependencies (Node >= 18).
//   packagesOf(mp)        -> Map key -> { key, type, id, versions: [{ version, status, checksum }] }   (mp: anything with .index and .manifest, e.g. a loaded Marketplace)
//   diff(before, after)   -> { format, summary, packages }   (before and after are Marketplaces as above)
//   diffSnapshots(dirA, dirB) -> same, after reading both snapshot folders through reader.js (so both are verified again)
//   toJson(d)             -> stable text (same input, same bytes)
// A package is a CCIS artefact (key "<type>:<id>", one entry per version) or a FHIR catalogue item (case pathways and analytics, cohort modules and
// analytics; key "case-pathway:<id>" and so on). `changes` lists { field: version | status | checksum, version, from, to }; a package listed only on one
// side is `added` or `removed`. FHIR items: the checksum is the sha256 of the item's own file when it has one, else of the catalogue entry itself
// (no file of its own, V-021); version and status are null when the entry has none. Packages that did not change are only counted.
// Self-test:  node src/marketplace/diff.js --selftest

const crypto = require('crypto');

const FORMAT = 'vcc-fhir/marketplace-diff/1';
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const canon = v => Array.isArray(v) ? `[${v.map(canon)}]` : v && typeof v === 'object' ? `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canon(v[k])}`)}}` : JSON.stringify(v);

const FHIR = [
  ['case-pathway', m => (m.case || {}).pathways, e => e.id, e => `fhir/case/pathways/${e.id}.json`],
  ['case-analytic', m => (m.case || {}).analytics, e => e.id, () => null],
  ['cohort-module', m => (m.cohort || {}).modules, e => e.key, e => e.file],
  ['cohort-analytic', m => (m.cohort || {}).analytics, e => e.id, () => null]
];

function packagesOf(mp) {
  const out = new Map();
  const put = (type, id, v) => { const key = `${type}:${id}`; if (!out.has(key)) out.set(key, { key, type, id, versions: [] }); out.get(key).versions.push(v); };
  for (const e of (mp.index && mp.index.entries) || []) put(e.type, e.id, { version: e.version || null, status: e.status || null, checksum: String(e.checksum || '').replace(/^sha256:/, '') || null });
  const files = new Map((((mp.manifest || {}).files) || []).map(f => [f.path, f.sha256]));
  for (const [type, list, idOf, fileOf] of FHIR) {
    for (const e of list(mp.manifest || {}) || []) put(type, idOf(e), { version: e.version == null ? null : String(e.version), status: e.status || null, checksum: files.get(fileOf(e)) || sha(canon(e)) });
  }
  for (const p of out.values()) p.versions.sort((a, b) => String(a.version).localeCompare(String(b.version)));
  return out;
}

function compare(a, b) {                       // version lists of one package -> [{ field, version, from, to }]
  const byV = list => new Map(list.map(v => [v.version, v]));
  const A = byV(a), B = byV(b), out = [];
  const gone = [...A.keys()].filter(v => !B.has(v)), fresh = [...B.keys()].filter(v => !A.has(v));
  const pairs = [...[...A.keys()].filter(v => B.has(v)).map(v => [v, v])];
  if (a.length === 1 && b.length === 1 && gone.length === 1) {   // a bump is only certain when each side has one version
    out.push({ field: 'version', version: fresh[0], from: gone[0], to: fresh[0] }); pairs.push([gone[0], fresh[0]]); }
  else {
    for (const v of gone) out.push({ field: 'version', version: v, from: v, to: null });
    for (const v of fresh) out.push({ field: 'version', version: v, from: null, to: v });
  }
  for (const field of ['status', 'checksum']) for (const [x, y] of pairs) if (A.get(x)[field] !== B.get(y)[field]) out.push({ field, version: y, from: A.get(x)[field], to: B.get(y)[field] });
  return out;
}

function diff(before, after) {
  const A = packagesOf(before), B = packagesOf(after), packages = [];
  let unchanged = 0;
  for (const key of [...new Set([...A.keys(), ...B.keys()])].sort()) {
    const x = A.get(key), y = B.get(key), p = y || x;
    if (!x) packages.push({ key, type: p.type, id: p.id, change: 'added', versions: y.versions });
    else if (!y) packages.push({ key, type: p.type, id: p.id, change: 'removed', versions: x.versions });
    else {
      const changes = compare(x.versions, y.versions);
      if (changes.length) packages.push({ key, type: p.type, id: p.id, change: 'changed', changes }); else unchanged++;
    }
  }
  const n = c => packages.filter(p => p.change === c).length;
  return { format: FORMAT, summary: { added: n('added'), removed: n('removed'), changed: n('changed'), unchanged }, packages };
}

async function diffSnapshots(dirA, dirB) {
  const { loadMarketplace } = require('./reader');
  return diff(await loadMarketplace(dirA), await loadMarketplace(dirB));
}

const toJson = d => JSON.stringify(d, null, 2) + '\n';
module.exports = { FORMAT, packagesOf, diff, diffSnapshots, toJson };

// ---- self-test ---------------------------------------------------------------------------------------------------------
module.exports.selftest = async function selftest() {
  const assert = require('assert');
  const e = (type, id, version, status, c) => ({ type, id, version, status, checksum: 'sha256:' + c.repeat(64) });
  const mk = (entries, manifest) => ({ index: { entries }, manifest: manifest || { files: [], case: { pathways: [], analytics: [] }, cohort: { modules: [], analytics: [] } } });
  const base = () => mk([e('pathway', 'a', '0.1.0', 'draft', '1'), e('pathway', 'b', '0.1.0', 'draft', '2'), e('analytics-package', 'c', '0.1.0', 'draft', '3'), e('analytics-package', 'c', '0.1.1', 'draft', '4'), e('pathway', 'd', '0.1.0', 'draft', '5')]);
  const A = base();

  const none = diff(A, base());
  assert.deepStrictEqual([none.summary, none.packages], [{ added: 0, removed: 0, changed: 0, unchanged: 4 }, []], 'no change');

  const B = base();
  B.index.entries = B.index.entries.filter(x => x.id !== 'b');                                       // removed
  B.index.entries.push(e('pathway', 'z', '0.1.0', 'draft', '9'));                                    // added
  B.index.entries.find(x => x.id === 'a').version = '0.2.0';                                         // version bump (same slot)
  B.index.entries.find(x => x.id === 'd').status = 'reviewed';                                       // status change
  B.index.entries.find(x => x.id === 'c' && x.version === '0.1.1').checksum = 'sha256:' + '7'.repeat(64);   // checksum change in one version of two
  const d = diff(A, B);
  assert.deepStrictEqual(d.summary, { added: 1, removed: 1, changed: 3, unchanged: 0 });
  assert.deepStrictEqual(d.packages.map(p => `${p.change}:${p.key}`), ['changed:analytics-package:c', 'changed:pathway:a', 'removed:pathway:b', 'changed:pathway:d', 'added:pathway:z']);
  const by = k => d.packages.find(p => p.key === k);
  assert.deepStrictEqual(by('pathway:a').changes, [{ field: 'version', version: '0.2.0', from: '0.1.0', to: '0.2.0' }]);
  assert.deepStrictEqual(by('pathway:d').changes, [{ field: 'status', version: '0.1.0', from: 'draft', to: 'reviewed' }]);
  assert.deepStrictEqual(by('analytics-package:c').changes, [{ field: 'checksum', version: '0.1.1', from: '4'.repeat(64), to: '7'.repeat(64) }]);
  // one of two versions dropped, another added: reported as such, not paired
  const C = base(); C.index.entries = C.index.entries.filter(x => x.version !== '0.1.0' || x.id !== 'c'); C.index.entries.push(e('analytics-package', 'c', '0.2.0', 'draft', '6'));
  assert.deepStrictEqual(diff(A, C).packages[0].changes.map(c => `${c.field}:${c.from}>${c.to}`), ['version:0.1.0>null', 'version:null>0.2.0']);

  // FHIR catalogue items: with a file of their own, and without
  const fm = (sha, title) => mk([], { files: [{ path: 'fhir/cohort/modules/m1.json', sha256: sha.repeat(64) }], case: { pathways: [], analytics: [{ id: 'x', title, version: '4' }] }, cohort: { modules: [{ key: 'm1', version: '0.1.0', status: 'demo', file: 'fhir/cohort/modules/m1.json' }], analytics: [] } });
  const f = diff(fm('a', 'T'), fm('b', 'T2'));
  assert.deepStrictEqual(f.packages.map(p => [p.key, p.changes.map(c => c.field)]), [['case-analytic:x', ['checksum']], ['cohort-module:m1', ['checksum']]]);
  assert.deepStrictEqual(diff(fm('a', 'T'), fm('a', 'T')).packages, []);

  // stable: same input twice gives the same bytes; the inputs are not changed
  const before = JSON.stringify([A, B]);
  assert.strictEqual(toJson(diff(A, B)), toJson(diff(A, B)));
  assert.strictEqual(JSON.stringify([A, B]), before);

  // two snapshot folders through the reader
  const fs = require('fs'), os = require('os'), path = require('path');
  const { sync } = require('./sync');
  const mkt = fs.mkdtempSync(path.join(os.tmpdir(), 'vcc-diff-mkt-')), cache = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vcc-diff-c-')), 'cache');
  const put = (rel, text) => { const p = path.join(mkt, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); return Buffer.from(text); };
  const build = (status) => {
    const art = put('artefacts/demo/0.1.0.json', '{"id":"demo"}');
    put('index.json', JSON.stringify({ format: 'ccis-market/1', entries: [{ id: 'demo', type: 'pathway', version: '0.1.0', status, path: 'artefacts/demo/0.1.0.json', checksum: 'sha256:' + sha(art) }] }));
    put('fhir/manifest.json', JSON.stringify({ format: 'vibe-market-fhir/1', files: [] }));
  };
  build('draft'); const s1 = await sync(mkt, { cacheDir: cache, now: () => new Date(Date.UTC(2026, 11, 10, 1)) });
  build('proposed'); const s2 = await sync(mkt, { cacheDir: cache, now: () => new Date(Date.UTC(2026, 11, 10, 2)) });
  const real = await diffSnapshots(path.join(cache, 'marketplace', s1.snapshot), path.join(cache, 'marketplace', s2.snapshot));
  assert.deepStrictEqual(real.packages.map(p => [p.key, p.changes[0].field, p.changes[0].to]), [['pathway:demo', 'status', 'proposed']]);
  console.log('diff.js selftest: ok (none, add, remove, version, status, checksum, FHIR items, stable bytes, two snapshots)');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest().catch(e => { console.error(e); process.exit(1); });
