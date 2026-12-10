'use strict';
// VCC-FHIR publisher (T-054): the working connectome (npm run update) -> an immutable release.
//   npm run publish-connectome -- --version <x.y.z> [--id <key>] [--cache <dir>] [--out <dir>]
//   Writes connectome/released/<id>/<version>.json (status "released", checksum), <version>.status.json (Marketplace package
//   statuses, for review-state.js) and index.json. A version already there is refused, and so is publishing when an earlier
//   release no longer matches its checksum. Proposed edges are left out.
//   "released" means frozen. It does NOT mean clinically reviewed: the index records how many packages are reviewed.
// Self-test:  node scripts/publish-connectome.js --selftest

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const S = require('../src/connectome/schema');
const { checksumOf } = require('../src/connectome/builder');
const { reviewStates } = require('../src/connectome/review-state');

const INDEX_FORMAT = 'vcc-fhir/release-index/1';
const ROOT = path.join(__dirname, '..');
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const text = v => JSON.stringify(v, null, 2) + '\n';

function readIndex(dir) {
  const file = path.join(dir, 'index.json');
  if (!fs.existsSync(file)) return { format: INDEX_FORMAT, releases: [] };
  const index = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (index.format !== INDEX_FORMAT || !Array.isArray(index.releases)) throw new Error('index.json is not a release index');
  return index;
}

// every listed release is still there and unchanged
function verifyReleases(dir) {
  const index = readIndex(dir);
  for (const r of index.releases) {
    const c = JSON.parse(fs.readFileSync(path.join(dir, r.path), 'utf8'));
    if (c.checksum !== r.checksum || checksumOf(c) !== r.checksum) throw new Error(`release ${r.id} ${r.version} does not match its checksum`);
    if (sha(fs.readFileSync(path.join(dir, r.statusPath))) !== r.statusSha256) throw new Error(`status file of ${r.id} ${r.version} was changed`);
  }
  return index;
}

function publish(draft, packageStatus, { id, version, releasedDir }) {
  const edges = draft.edges.filter(e => e.class !== 'proposed' && e.status !== 'proposed');
  const release = { ...draft, id, version, status: 'released', edges, checksum: null };
  release.checksum = checksumOf(release);
  const v = S.validateConnectome(release);          // also checks id and version before they become a path
  if (!v.ok) throw new Error(`not publishable: ${v.errors.slice(0, 3).map(e => `${e.code} ${e.path}`).join('; ')}`);
  const index = verifyReleases(releasedDir);
  const rel = `${id}/${version}.json`, statusRel = `${id}/${version}.status.json`;
  const file = path.join(releasedDir, rel), statusFile = path.join(releasedDir, statusRel);
  if (index.releases.some(r => r.id === id && r.version === version) || fs.existsSync(file) || fs.existsSync(statusFile)) {
    throw new Error(`${id} ${version} is already published; use a new version`);
  }
  const states = reviewStates(release, { packageStatus });
  const packages = release.nodes.filter(n => n.kind === 'package');
  const statusText = text(packageStatus);
  const entry = { id, version, path: rel, checksum: release.checksum, statusPath: statusRel, statusSha256: sha(statusText),
    packages: packages.length, reviewedPackages: packages.filter(n => states.nodes.get(n.id) === 'reviewed').length,
    droppedProposedEdges: draft.edges.length - edges.length };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text(release), { flag: 'wx' });
  fs.writeFileSync(statusFile, statusText, { flag: 'wx' });
  index.releases.push(entry);
  index.releases.sort((a, b) => (a.path < b.path ? -1 : 1));
  fs.writeFileSync(path.join(releasedDir, 'index.json.tmp'), text(index));
  fs.renameSync(path.join(releasedDir, 'index.json.tmp'), path.join(releasedDir, 'index.json'));
  return entry;
}

function main(argv) {
  const arg = name => { const i = argv.indexOf(name); return i < 0 ? undefined : argv[i + 1]; };
  if (!arg('--version')) throw new Error('--version x.y.z is required');
  const working = path.join(path.resolve(arg('--cache') || path.join(ROOT, 'cache')), 'working');
  if (!fs.existsSync(path.join(working, 'meta.json'))) throw new Error('no working connectome: run "npm run update" first');
  const draft = JSON.parse(fs.readFileSync(path.join(working, 'connectome.json'), 'utf8'));
  const meta = JSON.parse(fs.readFileSync(path.join(working, 'meta.json'), 'utf8'));
  if (checksumOf(draft) !== meta.checksum) throw new Error('the working connectome was changed after it was built: run "npm run update" again');
  const e = publish(draft, meta.packageStatus, { id: arg('--id') || 'viberounds', version: arg('--version'),
    releasedDir: path.resolve(arg('--out') || path.join(ROOT, 'connectome', 'released')) });
  console.log(`Published ${e.id} ${e.version}, checksum ${e.checksum.slice(0, 12)}; ${e.reviewedPackages} of ${e.packages} packages reviewed.`);
}

module.exports = { publish, verifyReleases };

// ---- self-test ---------------------------------------------------------------------------------------------------------
module.exports.selftest = () => {
  const assert = require('assert');
  const os = require('os');
  const releasedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vcc-pub-'));
  const draft = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs', 'examples', 'connectome-draft.json'), 'utf8'));
  const proposed = draft.edges.filter(e => e.class === 'proposed').length;

  const a = publish(draft, {}, { id: 'demo', version: '0.1.0', releasedDir });
  const file = path.join(releasedDir, a.path), bytes = fs.readFileSync(file, 'utf8');
  const released = JSON.parse(bytes);
  assert.ok(S.validateConnectome(released).ok && released.status === 'released' && checksumOf(released) === a.checksum);
  assert.ok(released.edges.every(e => e.class !== 'proposed'));
  assert.deepStrictEqual([a.droppedProposedEdges, a.reviewedPackages], [proposed, 0]);
  // the same version fails, even with other content; the file is untouched
  assert.throws(() => publish({ ...draft, edges: [] }, {}, { id: 'demo', version: '0.1.0', releasedDir }), /already published/);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), bytes);
  publish(draft, {}, { id: 'demo', version: '0.2.0', releasedDir });
  assert.deepStrictEqual(verifyReleases(releasedDir).releases.map(r => r.version), ['0.1.0', '0.2.0']);
  assert.throws(() => publish(draft, {}, { id: '../x', version: '0.3.0', releasedDir }), /not publishable/);
  fs.writeFileSync(file, bytes.replace('"released"', '"draft"'));
  assert.throws(() => publish(draft, {}, { id: 'demo', version: '0.3.0', releasedDir }), /does not match/);
  assert.ok(!fs.existsSync(path.join(releasedDir, 'demo', '0.3.0.json')));
  console.log(`publish-connectome.js selftest: ok (publish, same version refused, new version, altered release; ${proposed} proposed edge(s) left out)`);
};
if (require.main === module) {
  try { process.argv.includes('--selftest') ? module.exports.selftest() : main(process.argv.slice(2)); }
  catch (e) { console.error(e.message); process.exit(1); }
}
