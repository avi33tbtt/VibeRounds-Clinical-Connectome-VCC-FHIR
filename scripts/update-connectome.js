'use strict';
// VCC-FHIR update (T-056): sync (T-044) -> diff (T-045) -> rebuild the working connectome (T-050).
//   npm run update -- [--dir <Marketplace clone>] [--pull] [--url <base URL> --commit <40 hex>] [--cache <dir>]
//   Default --dir: ../Vibe-Rounds---Marketplace. The commit of a clone is read from git (a clone with local changes is refused).
//   A web address carries no commit, so it must be given: it is never guessed (V-021).
//   Writes only under the cache folder: marketplace/ (snapshots) and working/connectome.json + working/meta.json (+ working/last-diff.json when something changed)
//   (snapshot, commit, checksum, packageStatus). It never touches connectome/released/.
//   If the Marketplace content is unchanged, the earlier commit is kept, so the checksum stays the same.
// Self-test:  node scripts/update-connectome.js --selftest

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { syncFrom, current } = require('../src/marketplace/sync');
const { diffSnapshots } = require('../src/marketplace/diff');
const { loadMarketplace } = require('../src/marketplace/reader');
const { readCloneCommit } = require('../src/marketplace/package-nodes');
const { buildConnectome } = require('../src/connectome/builder');

const META_FORMAT = 'vcc-fhir/working-meta/1';
const ROOT = path.join(__dirname, '..');

function writeAtomic(file, value) {
  fs.writeFileSync(file + '.tmp', JSON.stringify(value, null, 2) + '\n');
  fs.renameSync(file + '.tmp', file);
}

async function update(source, { cacheDir, commit, now }) {
  const working = path.join(cacheDir, 'working');
  const metaFile = path.join(working, 'meta.json');
  const before = fs.existsSync(metaFile) ? JSON.parse(fs.readFileSync(metaFile, 'utf8')) : null;
  const synced = await syncFrom([source], { cacheDir, now });
  let sourceCommit = commit;
  if (!sourceCommit) {
    const dirty = spawnSync('git', ['-C', source.dir, 'status', '--porcelain'], { encoding: 'utf8' });
    if (dirty.status !== 0 || dirty.stdout.trim()) throw new Error(`"${source.dir}" is not a clean git clone, so no commit can be named for its content`);
    sourceCommit = readCloneCommit(source.dir);
  }
  const same = !!before && before.snapshot === synced.snapshot;
  const used = same ? before.commit : sourceCommit;
  const snapshots = path.join(cacheDir, 'marketplace');
  const built = buildConnectome(await loadMarketplace(current(cacheDir).dir), { marketplaceCommit: used });
  if (!built.connectome || built.problems.length) {
    throw new Error(`build failed, working connectome left as it was: ${built.problems.slice(0, 3).map(p => `${p.where}: ${p.message}`).join('; ')}`);
  }
  const changes = before && !same ? await diffSnapshots(path.join(snapshots, before.snapshot), path.join(snapshots, synced.snapshot)) : null;
  fs.mkdirSync(working, { recursive: true });
  writeAtomic(path.join(working, 'connectome.json'), built.connectome);
  if (changes) writeAtomic(path.join(working, 'last-diff.json'), { format: 'vcc-fhir/last-diff/1', fromCommit: before.commit, toCommit: used, diff: changes });   // read by the setup updates report (S6.20a)
  writeAtomic(metaFile, { format: META_FORMAT, snapshot: synced.snapshot, commit: used, checksum: built.checksum, packageStatus: built.packageStatus });
  return { status: !before ? 'first' : same ? 'nothing-new' : 'updated', checksum: built.checksum, previousChecksum: before && before.checksum, stats: built.stats, diff: changes };
}

function summary(r) {
  const lines = [{ first: 'First build.', 'nothing-new': 'Nothing new.', updated: 'Marketplace changed.' }[r.status]];
  if (r.diff) {
    const s = r.diff.summary;
    lines.push(`Packages: ${s.added} added, ${s.removed} removed, ${s.changed} changed, ${s.unchanged} unchanged.`);
    for (const p of r.diff.packages) lines.push(`  ${p.change}: ${p.key}${p.changes ? ` (${[...new Set(p.changes.map(c => c.field))].join(', ')})` : ''}`);
  }
  lines.push(`Working connectome (draft): ${r.stats.nodes} nodes, ${r.stats.edges} edges, checksum ${r.checksum.slice(0, 12)}`);
  return lines.join('\n');
}

async function main(argv) {
  const arg = name => { const i = argv.indexOf(name); return i < 0 ? undefined : argv[i + 1]; };
  const url = arg('--url'), commit = arg('--commit');
  if (url && !commit) throw new Error('--url needs --commit: the Marketplace commit that address serves');
  if (commit && !url) throw new Error('--commit is only for --url; a clone names its own commit');
  const source = url ? { kind: 'http', baseUrl: url }
    : { kind: 'local', dir: path.resolve(arg('--dir') || path.join(ROOT, '..', 'Vibe-Rounds---Marketplace')), pull: argv.includes('--pull') };
  console.log(summary(await update(source, { cacheDir: path.resolve(arg('--cache') || path.join(ROOT, 'cache')), commit })));
}

module.exports = { update, summary };

// ---- self-test ---------------------------------------------------------------------------------------------------------
module.exports.selftest = async function selftest() {
  const assert = require('assert');
  const os = require('os'), crypto = require('crypto');
  const sha = b => crypto.createHash('sha256').update(b).digest('hex');
  const mk = p => fs.mkdtempSync(path.join(os.tmpdir(), p));
  const mkt = mk('vcc-up-mkt-'), cacheDir = path.join(mk('vcc-up-c-'), 'cache');
  const put = (rel, obj) => { const t = Buffer.from(JSON.stringify(obj) + '\n'); fs.mkdirSync(path.dirname(path.join(mkt, rel)), { recursive: true }); fs.writeFileSync(path.join(mkt, rel), t); return t; };
  const git = (...a) => assert.strictEqual(spawnSync('git', ['-C', mkt, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a]).status, 0, a.join(' '));
  const commitAll = () => { git('add', '-A'); git('commit', '-qm', 'x'); };
  const build = labs => {
    const mod = put('fhir/cohort/modules/dm2.json', { key: 'dm2', title: 'Type 2 diabetes', version: '0.1.0', status: 'demo', condition: { codes: [{ system: 'SNOMED', code: '44054006' }] }, labs });
    put('index.json', { format: 'ccis-market/1', entries: [] });
    put('fhir/manifest.json', { format: 'vibe-market-fhir/1', sources: {}, files: [{ path: 'fhir/cohort/modules/dm2.json', role: 'disease-module', sha256: sha(mod), bytes: mod.length }],
      case: { pathways: [], analytics: [] }, cohort: { modules: [{ key: 'dm2', version: '0.1.0', status: 'demo', file: 'fhir/cohort/modules/dm2.json' }], analytics: [] } });
  };
  // a released folder that must come out byte for byte as it went in
  const released = path.join(ROOT, 'connectome', 'released');
  const listing = d => (fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).map(e => e.isDirectory() ? [e.name, listing(path.join(d, e.name))] : [e.name, sha(fs.readFileSync(path.join(d, e.name)))]) : null);
  const releasedBefore = JSON.stringify(listing(released));
  let tick = 0; const now = () => new Date(Date.UTC(2026, 11, 10, 8, 0, tick++));
  const run = () => update({ kind: 'local', dir: mkt }, { cacheDir, now });

  git('init', '-q'); build([]); commitAll();
  const a = await run();
  assert.deepStrictEqual([a.status, a.diff], ['first', null]);
  // a new commit that changes no package: nothing new, same checksum
  fs.writeFileSync(path.join(mkt, 'NOTES.md'), 'x'); commitAll();
  const b = await run();
  assert.deepStrictEqual([b.status, b.checksum, b.diff], ['nothing-new', a.checksum, null]);
  assert.ok(/Nothing new/.test(summary(b)));
  build([{ name: 'hba1c', loinc: '4548-4' }]); commitAll();
  const c = await run();
  assert.strictEqual(c.status, 'updated');
  assert.notStrictEqual(c.checksum, a.checksum);
  assert.deepStrictEqual(c.diff.packages.map(p => `${p.change}:${p.key}`), ['changed:cohort-module:dm2']);
  assert.ok(/changed: cohort-module:dm2 \(checksum\)/.test(summary(c)));
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(cacheDir, 'working', 'last-diff.json'), 'utf8')).diff.packages, c.diff.packages);   // S6.20a: saved for the setup report
  // uncommitted changes: refused, working connectome unchanged
  const kept = fs.readFileSync(path.join(cacheDir, 'working', 'meta.json'), 'utf8');
  build([]);
  await assert.rejects(run(), /not a clean git clone/);
  assert.strictEqual(fs.readFileSync(path.join(cacheDir, 'working', 'meta.json'), 'utf8'), kept);
  // the refused run had already synced; the next good run still diffs from what was last built
  commitAll();
  assert.deepStrictEqual((await run()).diff.summary.changed, 1);
  await assert.rejects(main(['--url', 'http://127.0.0.1:1/']), /--commit/);
  assert.strictEqual(JSON.stringify(listing(released)), releasedBefore);
  console.log('update-connectome.js selftest: ok (first, nothing new, changed, dirty clone, released untouched)');
};
if (require.main === module) {
  const argv = process.argv.slice(2);
  (argv.includes('--selftest') ? module.exports.selftest() : main(argv)).catch(e => { console.error(e.message || e); process.exit(1); });
}
