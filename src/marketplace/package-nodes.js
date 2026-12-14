'use strict';
// VCC-FHIR package nodes (T-042). Pure, deterministic, read-only. No dependencies (git is used only by readCloneCommit).
//   buildPackageNodes(mp, { marketplaceCommit, repo? }) -> { format, nodes, meta, problems }
//     mp = a VERIFIED Marketplace from reader.js loadMarketplace()
//     nodes   package nodes (vcc-fhir/package-node/1), sorted by id, each validated with schema.js validateNode
//     meta    per node id: { family, sourceId, status, checksumBasis, otherVersions? }  (status = Marketplace status, kept for T-055)
//     problems  anything that stopped a node being made; a node is never made from a doubtful source
//   readCloneCommit(dir) -> the 40-hex HEAD commit of a local Marketplace clone (git rev-parse HEAD)
// Source checksums (never invented, every one is re-checked against the verified Marketplace):
//   - a FHIR pathway / profile / disease module, and every CCIS artefact: the sha256 of its own file
//   - a FHIR analytic (17 case + 15 cohort): has NO file of its own, it is a catalogue entry in fhir/manifest.json,
//     so source.path is "fhir/manifest.json" and source.sha256 is the manifest's sha256 (V-021). meta.checksumBasis says so.
// The Marketplace commit is not stored in index.json, so the caller supplies it (readCloneCommit, or the sync state in T-044).
// Self-test:  node src/marketplace/package-nodes.js --selftest   (set VCC_MARKETPLACE_DIR to also check a real clone)

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const S = require('../connectome/schema');
const { extractConcepts } = require('./concepts');
const { extractCcis } = require('./ccis');

const FORMAT = 'vcc-fhir/marketplace-package-nodes/1';
const DEFAULT_REPO = 'avi33tbtt/Vibe-Rounds---Marketplace';
const MANIFEST_PATH = 'fhir/manifest.json';
const COMMIT_RE = /^[0-9a-f]{40}$/;
const byStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function readCloneCommit(dir) {
  const r = require('child_process').spawnSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
  const out = String(r.stdout || '').trim();
  if (r.status !== 0 || !COMMIT_RE.test(out)) throw new Error(`could not read a commit from "${dir}" (is it a git clone?)`);
  return out;
}

function buildPackageNodes(mp, opts) {
  const o = opts || {};
  if (typeof o.marketplaceCommit !== 'string' || !COMMIT_RE.test(o.marketplaceCommit)) throw new Error('marketplaceCommit is required: the 40-hex Marketplace commit these packages were read from');
  const repo = o.repo || DEFAULT_REPO;
  const problems = [];
  const nodes = [], meta = {}, seen = new Set();
  const problem = (where, message) => problems.push({ where, message });

  const concepts = extractConcepts(mp), ccis = extractCcis(mp);
  for (const p of concepts.problems) problem(p.where, 'concepts: ' + p.message);
  for (const p of ccis.problems) problem(p.where, 'ccis: ' + p.message);

  const add = (p, file, sha, basis, extra) => {
    const node = { id: p.id, kind: 'package', packageType: p.type, key: p.key, title: String(p.title || p.key), version: p.version == null ? null : String(p.version),
      source: { repo, path: file, commit: o.marketplaceCommit, sha256: sha } };
    const v = S.validateNode(node);
    if (!v.ok) return problem(p.id, 'node is not valid: ' + v.errors.map(e => `${e.code} ${e.path}`).join('; '));
    if (seen.has(node.id)) return problem(p.id, 'duplicate package id');
    seen.add(node.id); nodes.push(node);
    meta[node.id] = Object.assign({ status: p.status || null, checksumBasis: basis }, extra);
  };
  const shaOf = file => { try { return mp.sha256(file); } catch (e) { problem(file, 'cannot read a verified file: ' + e.message); return null; } };

  for (const p of concepts.packages) {
    const own = typeof p.file === 'string';
    const file = own ? p.file : MANIFEST_PATH;                     // analytics: catalogue entry in the manifest (V-021)
    const sha = shaOf(file); if (!sha) continue;
    add(p, file, sha, own ? 'own-file' : 'manifest-catalogue', { family: p.family, sourceId: p.sourceId, ...(p.module ? { module: p.module } : {}) });
  }
  for (const p of ccis.packages) {
    const sha = shaOf(p.file); if (!sha) continue;
    if (p.checksum !== 'sha256:' + sha) { problem(p.id, `index.json checksum does not match the verified file ${p.file}`); continue; }
    add(p, p.file, sha, 'own-file', { family: 'ccis', sourceId: p.key, ...(p.otherVersions.length ? { otherVersions: p.otherVersions.slice() } : {}) });
  }

  nodes.sort((a, b) => byStr(a.id, b.id));
  const sortedMeta = {}; for (const id of Object.keys(meta).sort(byStr)) sortedMeta[id] = meta[id];
  problems.sort((a, b) => byStr(a.where + a.message, b.where + b.message));
  return { format: FORMAT, nodes, meta: sortedMeta, problems };
}

module.exports = { buildPackageNodes, readCloneCommit, FORMAT, MANIFEST_PATH };

module.exports.selftest = async function selftest() {
  const assert = require('assert');
  const clone = x => JSON.parse(JSON.stringify(x));
  const sha = b => crypto.createHash('sha256').update(b).digest('hex');
  const COMMIT = 'c'.repeat(40);

  // mini Marketplace (in memory): 2 FHIR files + 2 analytics, and 3 CCIS artefacts (one with two versions)
  const fhir = {
    'fhir/cohort/modules/mA.json': { key: 'mA', title: 'Module A', version: '0.1.0', status: 'demo', condition: { codes: [{ system: 'SNOMED', code: '44054006' }] }, labs: [{ name: 'hba1c', loinc: '4548-4' }] },
    'fhir/case/pathways/pw1.json': { key: 'pw1', title: 'PW1', status: 'starter', appliesWhen: { conditions: ['dm2'] }, steps: [{ analytic: 'a-one' }] }
  };
  const manifest = { format: 'vibe-market-fhir/1', sources: {}, files: [{ path: 'fhir/cohort/modules/mA.json', role: 'disease-module' }, { path: 'fhir/case/pathways/pw1.json', role: 'template' }],
    case: { pathways: [], analytics: [{ id: 'a-one', title: 'One', version: '2', usedBy: ['pw1'] }] }, cohort: { modules: [], analytics: [{ id: 'm_a_overview', title: 'A overview', module: 'mA' }] } };
  const arts = {
    'el.a@0.1.0': { manifest: { name: 'Element A' }, fields: [{ key: 'h', type: 'quantity', concept: { code: 'h', codeSystem: { id: 'local', version: '0.1.0' }, display: 'h', mapping: { status: 'mapped' } } }] },
    'an.one@0.1.0': { manifest: { name: 'An one', references: [{ id: 'el.a', type: 'contextual-element', version: '0.1.0' }] }, inputs: [{ key: 'h', element: 'el.a', field: 'h', type: 'quantity' }] },
    'an.one@0.1.1': { manifest: { name: 'An one', references: [{ id: 'el.a', type: 'contextual-element', version: '0.1.0' }] }, inputs: [{ key: 'h', element: 'el.a', field: 'h', type: 'quantity' }] }
  };
  const artBytes = p => { const m = /^artefacts\/(.+)\/(\d+\.\d+\.\d+)\.json$/.exec(p); const k = m && `${m[1]}@${m[2]}`; if (!k || !(k in arts)) throw new Error('not in mini: ' + p); return Buffer.from(JSON.stringify(arts[k])); };
  const mkEntry = (id, type, version, references) => { const p = `artefacts/${id}/${version}.json`; return { id, type, version, status: 'draft', path: p, checksum: 'sha256:' + sha(artBytes(p)), references: references || [] }; };
  const ref = (id, type, version) => ({ id, type, version });
  const entries = [mkEntry('el.a', 'contextual-element', '0.1.0'), mkEntry('an.one', 'analytics-package', '0.1.0', [ref('el.a', 'contextual-element', '0.1.0')]), mkEntry('an.one', 'analytics-package', '0.1.1', [ref('el.a', 'contextual-element', '0.1.0')])];
  const mkMp = (over) => {
    const m = Object.assign({ manifest: clone(manifest), entries: () => clone(entries) }, over || {});
    return Object.assign({
      readFhirJson: p => { if (!(p in fhir)) throw new Error('not in mini: ' + p); return clone(fhir[p]); },
      readJson: p => JSON.parse(artBytes(p)), readFile: artBytes,
      sha256: p => (p === MANIFEST_PATH ? sha(JSON.stringify(manifest)) : p in fhir ? sha(JSON.stringify(fhir[p])) : sha(artBytes(p)))
    }, m);
  };

  const r = buildPackageNodes(mkMp(), { marketplaceCommit: COMMIT });
  assert.deepStrictEqual(r.problems, []);
  assert.strictEqual(r.nodes.length, 6);                                                    // module, pathway, 2 FHIR analytics, 1 CCIS element, 1 CCIS analytics package (2 versions -> 1 node)
  const N = id => r.nodes.find(n => n.id === id);
  assert.ok(N('package|disease-module|ma') && N('package|pathway|pw1') && N('package|analytic|case-a-one') && N('package|analytic|cohort-m-a-overview'));
  assert.ok(N('package|ccis-element|el.a') && N('package|ccis-analytics-package|an.one'));
  for (const n of r.nodes) assert.ok(S.validateNode(n).ok, n.id);
  // own-file packages carry their own file's checksum; analytics carry the manifest's, and say so
  assert.deepStrictEqual(N('package|disease-module|ma').source, { repo: DEFAULT_REPO, path: 'fhir/cohort/modules/mA.json', commit: COMMIT, sha256: sha(JSON.stringify(fhir['fhir/cohort/modules/mA.json'])) });
  assert.strictEqual(N('package|analytic|case-a-one').source.path, MANIFEST_PATH);
  assert.strictEqual(N('package|analytic|case-a-one').source.sha256, sha(JSON.stringify(manifest)));
  assert.strictEqual(r.meta['package|analytic|case-a-one'].checksumBasis, 'manifest-catalogue');
  assert.strictEqual(r.meta['package|analytic|cohort-m-a-overview'].module, 'mA');
  assert.strictEqual(r.meta['package|disease-module|ma'].checksumBasis, 'own-file');
  assert.strictEqual(r.meta['package|disease-module|ma'].status, 'demo');
  assert.strictEqual(N('package|pathway|pw1').version, null);                               // no version in source -> null, not invented
  assert.strictEqual(N('package|ccis-analytics-package|an.one').version, '0.1.1');          // latest version only
  assert.deepStrictEqual(r.meta['package|ccis-analytics-package|an.one'].otherVersions, ['0.1.0']);
  assert.strictEqual(N('package|ccis-element|el.a').source.sha256, entries[0].checksum.slice(7));
  assert.deepStrictEqual(r.nodes.map(n => n.id), r.nodes.map(n => n.id).slice().sort(byStr));

  // deterministic: same input -> identical bytes, also when the input order changes
  assert.strictEqual(JSON.stringify(buildPackageNodes(mkMp(), { marketplaceCommit: COMMIT })), JSON.stringify(r));
  const shuffledManifest = clone(manifest); shuffledManifest.files.reverse();
  assert.strictEqual(JSON.stringify(buildPackageNodes(mkMp({ manifest: shuffledManifest, entries: () => clone(entries).reverse() }), { marketplaceCommit: COMMIT }).nodes), JSON.stringify(r.nodes));
  // the commit changes only source.commit
  const r2 = buildPackageNodes(mkMp(), { marketplaceCommit: 'd'.repeat(40) });
  assert.deepStrictEqual(r2.nodes.map(n => n.id), r.nodes.map(n => n.id));
  assert.ok(r2.nodes.every(n => n.source.commit === 'd'.repeat(40)));

  // bad inputs
  for (const bad of [undefined, '', 'abc', 'C'.repeat(40), 'c'.repeat(39), 123]) assert.throws(() => buildPackageNodes(mkMp(), { marketplaceCommit: bad }), /marketplaceCommit is required/);
  assert.throws(() => buildPackageNodes(mkMp()), /marketplaceCommit is required/);
  // index checksum that disagrees with the verified file: no node, a problem is reported
  const badEntries = clone(entries); badEntries[0].checksum = 'sha256:' + 'f'.repeat(64);
  const rb = buildPackageNodes(mkMp({ entries: () => clone(badEntries) }), { marketplaceCommit: COMMIT });
  assert.ok(!rb.nodes.some(n => n.id === 'package|ccis-element|el.a'));
  assert.ok(rb.problems.some(p => p.where === 'package|ccis-element|el.a' && /checksum does not match/.test(p.message)));
  // a file the Marketplace cannot serve (not verified): no node, a problem is reported
  const rn = buildPackageNodes(mkMp({ sha256: p => { if (p === 'fhir/case/pathways/pw1.json') throw new Error('not verified'); return sha(p); } }), { marketplaceCommit: COMMIT });
  assert.ok(!rn.nodes.some(n => n.id === 'package|pathway|pw1'));
  assert.ok(rn.problems.some(p => p.where === 'fhir/case/pathways/pw1.json'));
  // an over-long title cannot make an invalid node: it is refused with the reason
  const longFhir = clone(fhir); longFhir['fhir/case/pathways/pw1.json'].title = 'x'.repeat(301);
  const rl = buildPackageNodes(Object.assign(mkMp(), { readFhirJson: p => clone(longFhir[p]) }), { marketplaceCommit: COMMIT });
  assert.ok(!rl.nodes.some(n => n.id === 'package|pathway|pw1') && rl.problems.some(p => p.where === 'package|pathway|pw1' && /not valid/.test(p.message)));
  // extractor problems are passed through, not hidden
  const rp = buildPackageNodes(mkMp({ manifest: Object.assign(clone(manifest), { files: manifest.files.concat([{ path: 'fhir/cohort/modules/missing.json', role: 'disease-module' }]) }) }), { marketplaceCommit: COMMIT });
  assert.ok(rp.problems.some(p => /missing\.json/.test(p.where)));
  // readCloneCommit refuses a non-clone
  assert.throws(() => readCloneCommit(path.join(__dirname, 'no-such-dir')), /could not read a commit/);

  // the real clone (plan check: nodes validate, checksums match the manifest / index)
  const { loadMarketplace } = require('./reader');
  const candidates = [process.env.VCC_MARKETPLACE_DIR, path.join(__dirname, '..', '..', '..', 'Vibe-Rounds---Marketplace'), path.join(__dirname, '..', '..', 'cache', 'Vibe-Rounds---Marketplace')].filter(Boolean);
  const realDir = candidates.find(d => fs.existsSync(path.join(d, 'fhir', 'manifest.json')));
  let note;
  if (realDir) {
    const mp = await loadMarketplace(realDir);
    let commit; try { commit = readCloneCommit(realDir); } catch (e) { commit = null; }
    const rr = buildPackageNodes(mp, { marketplaceCommit: commit || COMMIT });
    assert.deepStrictEqual(rr.problems, [], 'real Marketplace: ' + JSON.stringify(rr.problems));
    const fhirN = rr.nodes.filter(n => !n.packageType.startsWith('ccis-')), ccisN = rr.nodes.filter(n => n.packageType.startsWith('ccis-'));
    const cnt = t => fhirN.filter(n => n.packageType === t).length;
    // Expected counts come from the clone's own manifest, so they follow the Marketplace as it grows. Each must be at least 1: an empty read must not pass.
    const man = JSON.parse(fs.readFileSync(path.join(realDir, 'fhir', 'manifest.json'), 'utf8'));
    const want = { pathway: man.case.pathways.length, profile: man.files.filter(f => f.role === 'profile').length, 'disease-module': man.cohort.modules.length,
      'case analytic': man.case.analytics.length, 'cohort analytic': man.cohort.analytics.length };
    for (const [k, v] of Object.entries(want)) assert.ok(v >= 1, `manifest lists no ${k}`);
    assert.deepStrictEqual([cnt('pathway'), cnt('profile'), cnt('disease-module'), cnt('analytic')], [want.pathway, want.profile, want['disease-module'], want['case analytic'] + want['cohort analytic']]);
    assert.strictEqual(ccisN.length, new Set(mp.entries().map(e => e.id)).size);
    for (const n of rr.nodes) assert.ok(S.validateNode(n).ok, n.id);
    const manifestSha = new Map(mp.fhirFiles().map(f => [f.path, f.sha256]));
    for (const n of fhirN) assert.strictEqual(n.source.sha256, n.packageType === 'analytic' ? sha(mp.readFile(MANIFEST_PATH)) : manifestSha.get(n.source.path), n.id);
    const indexSha = new Map(mp.entries().map(e => [e.path, e.checksum.slice(7)]));
    for (const n of ccisN) assert.strictEqual(n.source.sha256, indexSha.get(n.source.path), n.id);
    assert.strictEqual(JSON.stringify(buildPackageNodes(mp, { marketplaceCommit: commit || COMMIT })), JSON.stringify(rr));
    note = `real clone: ${rr.nodes.length} package nodes (${fhirN.length} FHIR + ${ccisN.length} CCIS), checksums match manifest/index, commit ${commit ? commit.slice(0, 7) : 'not read (not a git clone)'}`;
  } else {
    note = 'real clone NOT FOUND, skipped (set VCC_MARKETPLACE_DIR)';
  }
  console.log(`package-nodes.js selftest: ok (mini Marketplace, checksums, determinism, bad inputs). ${note}`);
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest().catch(e => { console.error(e); process.exit(1); });
