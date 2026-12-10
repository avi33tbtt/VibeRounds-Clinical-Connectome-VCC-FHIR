'use strict';
// VCC-FHIR slice export command (S6.15c): the working connectome (npm run update) + a Marketplace clone's encyclopedia -> slice files.
//   npm run export-slices -- [--dir <Marketplace clone>] [--cache <dir>]
//   Default --dir: ../Vibe-Rounds---Marketplace. Writes only <cache>/slices/: one <slice id>.json per package that has a slice, and
//   index.json (both commits, each slice's checksum, why the other packages have none, what was left out). Nothing is published (S7.11).
//   The folder is replaced as a whole, so a slice that no longer exists does not linger. The same input writes identical bytes.
//   Refused, with the old folder left as it was: no working connectome, a clone with local changes, a package file that differs from
//   the one the connectome was built from, or a slice that does not validate.
// Self-test:  node scripts/export-slices.js --selftest

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { readCloneCommit } = require('../src/marketplace/package-nodes');
const { readEncyclopedia } = require('../src/marketplace/encyclopedia');
const { exportSlice } = require('../src/connectome/export-slices');

const ROOT = path.join(__dirname, '..');
const FORMAT = 'vcc-fhir/slice-export/1';
const text = o => JSON.stringify(o, null, 2) + '\n';
const sha = b => crypto.createHash('sha256').update(b).digest('hex');

function exportAll({ dir, cacheDir }) {
  const read = f => {
    try { return JSON.parse(fs.readFileSync(path.join(cacheDir, 'working', f), 'utf8')); } catch (e) { throw new Error('no working connectome: run npm run update first'); }
  };
  const connectome = read('connectome.json'), meta = read('meta.json');
  const dirty = spawnSync('git', ['-C', dir, 'status', '--porcelain'], { encoding: 'utf8' });
  if (dirty.status !== 0 || dirty.stdout.trim()) throw new Error(`"${dir}" is not a clean git clone, so no commit can be named for its content`);
  const encyclopedia = readEncyclopedia(dir);
  const slices = [], without = {}, problems = [];
  for (const node of connectome.nodes.filter(n => n.kind === 'package')) {
    const r = exportSlice(connectome, encyclopedia, node.id);
    for (const p of r.problems) problems.push(`${node.id}: ${p}`);
    if (r.reason === 'invalid') throw new Error(`the slice of ${node.id} does not validate: ${r.problems.join('; ')}`);
    if (!r.slice) { without[r.reason] = (without[r.reason] || 0) + 1; continue; }
    const file = path.join(dir, node.source.path);
    if (!fs.existsSync(file) || sha(fs.readFileSync(file)) !== node.source.sha256) throw new Error(`${node.source.path} differs from the one the connectome was built from: run npm run update first`);
    slices.push(r.slice);
  }
  slices.sort((a, b) => (a.id < b.id ? -1 : 1));
  const index = { format: FORMAT, connectomeCommit: meta.commit, encyclopediaCommit: readCloneCommit(dir),
    slices: slices.map(s => ({ id: s.id, file: `${s.id}.json`, package: s.package, checksum: s.checksum })), without, problems };
  const out = path.join(cacheDir, 'slices'), tmp = out + '.tmp';
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  for (const s of slices) fs.writeFileSync(path.join(tmp, `${s.id}.json`), text(s));
  fs.writeFileSync(path.join(tmp, 'index.json'), text(index));
  fs.rmSync(out, { recursive: true, force: true });
  fs.renameSync(tmp, out);
  return { out, index };
}

function summary({ out, index }) {
  const none = Object.entries(index.without);
  return [`${index.slices.length} slice(s) written to ${out} (draft, not published).`,
    `${none.reduce((n, [, c]) => n + c, 0)} package(s) with no slice${none.length ? ': ' + none.map(([r, c]) => `${r} ${c}`).join(', ') : ''}.`,
    ...index.problems.map(p => `  left out: ${p}`)].join('\n');
}

function main(argv) {
  const arg = name => { const i = argv.indexOf(name); return i < 0 ? undefined : argv[i + 1]; };
  console.log(summary(exportAll({ dir: path.resolve(arg('--dir') || path.join(ROOT, '..', 'Vibe-Rounds---Marketplace')), cacheDir: path.resolve(arg('--cache') || path.join(ROOT, 'cache')) })));
}

module.exports = { exportAll, summary };

module.exports.selftest = async function selftest() {
  const assert = require('assert');
  const os = require('os');
  const { update } = require('./update-connectome');
  const mkt = fs.mkdtempSync(path.join(os.tmpdir(), 'vcc-sl-mkt-')), base = fs.mkdtempSync(path.join(os.tmpdir(), 'vcc-sl-c-'));
  const cacheDir = path.join(base, 'cache');
  const put = (rel, obj) => { const t = Buffer.from(text(obj)); fs.mkdirSync(path.dirname(path.join(mkt, rel)), { recursive: true }); fs.writeFileSync(path.join(mkt, rel), t); return t; };
  const git = (...a) => assert.strictEqual(spawnSync('git', ['-C', mkt, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a]).status, 0, a.join(' '));
  const commitAll = () => { git('add', '-A'); git('commit', '-qm', 'x'); };
  const modules = (keys, title = 'Module') => {
    const files = keys.map(([key, code]) => {
      const p = `fhir/cohort/modules/${key}.json`;
      const t = put(p, { key, title: `${title} ${key}`, version: '0.1.0', status: 'demo', condition: { codes: [{ system: 'SNOMED', code }] }, labs: [] });
      return { path: p, role: 'disease-module', sha256: sha(t), bytes: t.length };
    });
    put('fhir/manifest.json', { format: 'vibe-market-fhir/1', sources: {}, files,
      case: { pathways: [], analytics: [] }, cohort: { modules: keys.map(([key]) => ({ key, version: '0.1.0', status: 'demo', file: `fhir/cohort/modules/${key}.json` })), analytics: [] } });
  };
  const items = [
    { type: 'encyclopedia-element', id: 'dm.type-2-diabetes', version: '0.1.0', status: 'draft', name: 'DM2', anchor: { codes: [{ system: 'http://snomed.info/sct', code: '44054006', version: 'demo-1' }] } },
    { type: 'encyclopedia-element', id: 'dm.hba1c', version: '0.1.0', status: 'draft', name: 'HbA1c', anchor: { codes: [{ system: 'http://loinc.org', code: '4548-4', version: 'demo-1' }] } },
    { type: 'relation-set', id: 'dm.r', version: '0.1.0', status: 'draft', relations: [{ id: 'dm2-signals-hba1c', relationType: 'signals', from: { kind: 'element', id: 'dm.type-2-diabetes' }, to: { kind: 'element', id: 'dm.hba1c' },
      rationale: 'Synthetic.', source: 'authored', reviewStatus: 'draft', version: '0.1.0' }] },
  ];
  put('encyclopedia/index.json', { format: 'vibe-encyclopedia/1', entries: items.map(x => {
    const p = `encyclopedia/${x.type}/${x.id}/${x.version}.json`;
    return { id: x.id, type: x.type, version: x.version, status: x.status, path: p, checksum: 'sha256:' + sha(put(p, x)) };
  }) });
  put('index.json', { format: 'ccis-market/1', entries: [] });
  try {
    git('init', '-q'); modules([['dm2', '44054006'], ['htn', '38341003']]); commitAll();
    assert.throws(() => exportAll({ dir: mkt, cacheDir }), /run npm run update/);
    await update({ kind: 'local', dir: mkt }, { cacheDir, now: () => new Date('2026-12-10T08:00:00Z') });
    const out = path.join(cacheDir, 'slices');
    const files = () => fs.readdirSync(out).sort().map(f => [f, fs.readFileSync(path.join(out, f), 'utf8')]);
    const r = exportAll({ dir: mkt, cacheDir });
    assert.deepStrictEqual([r.index.slices.map(s => s.id), r.index.without], [['disease-module.dm2.slice'], { 'no-element': 1 }]);
    assert.ok(/1 slice\(s\)[\s\S]*1 package\(s\) with no slice: no-element 1/.test(summary(r)));
    const first = files();
    fs.writeFileSync(path.join(out, 'stale.json'), '{}');
    exportAll({ dir: mkt, cacheDir });
    assert.deepStrictEqual(files(), first, 'two runs write identical files, and nothing stale stays');
    modules([['dm2', '44054006'], ['htn', '38341003']], 'Changed');
    assert.throws(() => exportAll({ dir: mkt, cacheDir }), /not a clean git clone/);
    commitAll();
    assert.throws(() => exportAll({ dir: mkt, cacheDir }), /differs from the one the connectome was built from/);
    assert.deepStrictEqual(files(), first, 'a refused run leaves the folder as it was');
  } finally { for (const d of [mkt, base]) fs.rmSync(d, { recursive: true, force: true }); }
  console.log('export-slices command selftest: ok (identical twice, no-slice count, stale file removed, refusals)');
};
if (require.main === module) {
  const argv = process.argv.slice(2);
  if (argv.includes('--selftest')) module.exports.selftest().catch(e => { console.error(e); process.exit(1); });
  else try { main(argv); } catch (e) { console.error(e.message || e); process.exit(1); }
}
