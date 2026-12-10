'use strict';
// VCC-FHIR connectome builder (T-050). Pure, deterministic, read-only. No dependencies.
//   buildConnectome(mp, { marketplaceCommit, loinc?, snomed?, id?, version? }) -> { connectome, checksum, stats, problems, identity, packageStatus }
//     packageStatus { packageId: Marketplace status|null } for review-state.js; not part of the connectome or checksum
//     identity    identity.js report on the concepts the Marketplace names (duplicates, unresolved); not part of the connectome or checksum
//     mp          a VERIFIED Marketplace from reader.js loadMarketplace() (or a snapshot folder read through it)
//     loinc, snomed  terminology indexes (default: the demo subsets in terminology/, status "unverified")
//     connectome  a vcc-fhir/connectome/1 object, status "draft", checksum null (schema rule); nodes and edges sorted by id; no timestamps
//     checksum    checksumOf(connectome): sha256 of the canonical JSON (sorted keys) with checksum set to null. The publisher (T-054) writes it into
//                 a released connectome and checks it with the same function.
//   Nodes: package nodes (T-042) + concept nodes. Edges: structural (T-043) + SNOMED is-a (T-023).
//   A concept the Marketplace names gets its display, version and status from the LOINC or SNOMED index when that has the code; any other
//   concept (ICD-10, RxNorm, codes outside the demo subsets) is a node with the Marketplace's label, version "unversioned" and status "unverified".
//   Nothing is dropped silently: a problem from any generator, or a node or edge that is not valid, is returned in `problems`, and the
//   connectome is only returned when it validates as a whole (otherwise `connectome` is null).
// Self-test:  node src/connectome/builder.js --selftest   (set VCC_MARKETPLACE_DIR to also build from a real clone)

const path = require('path');
const crypto = require('crypto');
const S = require('./schema');
const { buildStructuralEdges } = require('./structural-edges');
const { buildTerminologyEdges } = require('./terminology-edges');
const { buildPackageNodes } = require('../marketplace/package-nodes');
const { extractConcepts } = require('../marketplace/concepts');
const { resolveIdentity } = require('./identity');

const FORMAT = 'vcc-fhir/connectome-build/1';
const MARKET_NAME = 'Vibe-Rounds---Marketplace';
const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

const canon = v => Array.isArray(v) ? `[${v.map(canon).join(',')}]` : v && typeof v === 'object'
  ? `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}` : JSON.stringify(v);
const checksumOf = c => crypto.createHash('sha256').update(canon({ ...c, checksum: null })).digest('hex');

function defaultIndexes() {
  const root = path.join(__dirname, '..', '..', 'terminology');
  return { loinc: require('../terminology/loinc').loadSubsetFile(path.join(root, 'loinc-demo.json')), snomed: require('../terminology/snomed').loadSubsetFile(path.join(root, 'snomed-demo.json')) };
}

function buildConnectome(mp, opts) {
  const o = opts || {};
  const idx = o.loinc && o.snomed ? { loinc: o.loinc, snomed: o.snomed } : { ...defaultIndexes(), ...(o.loinc ? { loinc: o.loinc } : {}), ...(o.snomed ? { snomed: o.snomed } : {}) };
  const problems = [];
  const note = (where, message) => problems.push({ where, message });

  const pn = buildPackageNodes(mp, { marketplaceCommit: o.marketplaceCommit });   // throws when the commit is missing or malformed
  const se = buildStructuralEdges(mp, { marketplaceCommit: o.marketplaceCommit });
  for (const p of se.problems) note(p.where, p.message);                           // includes the package-node and extractor problems

  const nodes = new Map(pn.nodes.map(n => [n.id, n]));
  const named = extractConcepts(mp).concepts;
  const fromIndex = c => (c.system === idx.loinc.system && idx.loinc.has(c.code) ? idx.loinc : c.system === idx.snomed.system && idx.snomed.has(c.code) ? idx.snomed : null);
  for (const c of named) {
    const index = fromIndex(c);
    nodes.set(c.id, index ? index.toConcept(c.code)
      : { id: c.id, kind: 'concept', system: c.system, code: c.code, display: (c.labels && c.labels[0]) || c.code, version: 'unversioned', status: 'unverified' });
  }
  const snomedCodes = named.filter(c => c.system === idx.snomed.system && idx.snomed.has(c.code)).map(c => c.code);
  const te = snomedCodes.length ? buildTerminologyEdges(idx.snomed, snomedCodes) : { concepts: [], edges: [], problems: [] };
  for (const p of te.problems) note(p.where, p.message);
  for (const c of te.concepts) nodes.set(c.id, c);                                  // ancestors of the named concepts

  const edges = new Map();
  for (const e of [...se.edges, ...te.edges]) { if (edges.has(e.id)) note(e.id, 'duplicate edge id'); else edges.set(e.id, e); }

  const sources = [{ kind: 'marketplace', name: MARKET_NAME, version: o.marketplaceCommit.slice(0, 12), commit: o.marketplaceCommit }];
  for (const [kind, i] of [['LOINC', idx.loinc], ['SNOMED CT', idx.snomed]]) sources.push({ kind: 'terminology', name: `${kind} ${i.version === 'demo-1' ? 'demo subset' : 'release'}`, version: i.version });
  const connectome = { format: S.FORMATS.connectome, id: o.id || 'working', version: o.version || '0.1.0', status: 'draft',
    nodes: [...nodes.values()].sort(byId), edges: [...edges.values()].sort(byId), sources, checksum: null };

  const v = S.validateConnectome(connectome);
  for (const e of v.errors) note(e.path, `${e.code}: ${e.message}`);
  const stats = { nodes: connectome.nodes.length, packages: pn.nodes.length, concepts: connectome.nodes.length - pn.nodes.length, edges: connectome.edges.length,
    structural: se.edges.length, terminology: te.edges.length };
  problems.sort((a, b) => (a.where + a.message < b.where + b.message ? -1 : 1));
  return { format: FORMAT, connectome: v.ok ? connectome : null, checksum: v.ok ? checksumOf(connectome) : null, stats, problems,
    packageStatus: Object.fromEntries(Object.entries(pn.meta).map(([id, m]) => [id, m.status])),
    identity: resolveIdentity(named, { loinc: idx.loinc, snomed: idx.snomed }) };
}

module.exports = { FORMAT, buildConnectome, checksumOf, canon };

// ---- self-test ---------------------------------------------------------------------------------------------------------
module.exports.selftest = async function selftest() {
  const assert = require('assert');
  const { loadMarketplace } = require('../marketplace/reader');
  const { readCloneCommit } = require('../marketplace/package-nodes');
  const COMMIT = 'c'.repeat(40);
  const fs = require('fs'), os = require('os');
  const wsha = b => crypto.createHash('sha256').update(b).digest('hex');

  // 1. mini Marketplace on disk (always runs): one disease module naming DM2 (SNOMED, in the demo subset), HbA1c (LOINC, in the subset)
  //    and a drug class (RxNorm, in no subset)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vcc-build-'));
  const put = (rel, obj) => { const t = Buffer.from(JSON.stringify(obj, null, 2) + '\n'); fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), t); return t; };
  const mod = put('fhir/cohort/modules/dm2.json', { key: 'dm2', title: 'Type 2 diabetes', version: '0.1.0', status: 'demo', condition: { codes: [{ system: 'SNOMED', code: '44054006' }] },
    labs: [{ name: 'hba1c', loinc: '4548-4' }], drugClasses: [{ name: 'Metformin', rxnorm: ['6809'] }] });
  put('index.json', { format: 'ccis-market/1', entries: [] });
  put('fhir/manifest.json', { format: 'vibe-market-fhir/1', sources: {}, files: [{ path: 'fhir/cohort/modules/dm2.json', role: 'disease-module', sha256: wsha(mod), bytes: mod.length }],
    case: { pathways: [], analytics: [] }, cohort: { modules: [], analytics: [] } });
  const mini = buildConnectome(await loadMarketplace(dir), { marketplaceCommit: COMMIT });
  assert.deepStrictEqual(mini.problems, [], JSON.stringify(mini.problems));
  assert.deepStrictEqual(mini.identity.unresolved, [{ id: 'http://www.nlm.nih.gov/research/umls/rxnorm|6809', reason: 'no-index' }]);
  const nodeIds = mini.connectome.nodes.map(n => n.id);
  for (const id of ['http://snomed.info/sct|44054006', 'http://snomed.info/sct|73211009', 'http://snomed.info/sct|64572001', 'http://loinc.org|4548-4']) assert.ok(nodeIds.includes(id), id);
  assert.ok(mini.connectome.nodes.some(n => n.kind === 'package' && n.key === 'dm2'));
  assert.ok(mini.connectome.edges.some(e => e.class === 'terminology' && e.from === 'http://snomed.info/sct|44054006' && e.to === 'http://snomed.info/sct|73211009'), 'DM2 is-a diabetes mellitus');
  assert.ok(mini.connectome.edges.some(e => e.class === 'structural' && e.to === 'http://loinc.org|4548-4'), 'module uses HbA1c');
  assert.deepStrictEqual([mini.connectome.nodes.find(n => n.id === 'http://loinc.org|4548-4').version, mini.stats.packages], ['demo-1', 1]);
  const drug = mini.connectome.nodes.find(n => n.system === 'http://www.nlm.nih.gov/research/umls/rxnorm');
  assert.ok(drug && drug.version === 'unversioned' && drug.status === 'unverified', 'a concept outside the subsets is kept, marked unverified');
  const again = buildConnectome(await loadMarketplace(dir), { marketplaceCommit: COMMIT });
  assert.deepStrictEqual([again.checksum, JSON.stringify(again.connectome)], [mini.checksum, JSON.stringify(mini.connectome)], 'twice identical');
  const moved = JSON.parse(JSON.stringify(mini.connectome)); moved.nodes[0].display = 'x';
  assert.notStrictEqual(checksumOf(moved), mini.checksum);
  assert.strictEqual(checksumOf({ ...mini.connectome, checksum: 'f'.repeat(64) }), mini.checksum, 'the stored checksum is not part of what is hashed');
  assert.throws(() => buildConnectome(mini, {}), /marketplaceCommit/);
  const bad = buildConnectome(await loadMarketplace(dir), { marketplaceCommit: COMMIT, id: 'Not A Key' });
  assert.deepStrictEqual([bad.connectome, bad.checksum], [null, null], 'a connectome that does not validate is not returned');
  assert.ok(bad.problems.some(p => /bad-value/.test(p.message)));

  // 2. a real clone, when there is one
  const candidates = [process.env.VCC_MARKETPLACE_DIR, path.join(__dirname, '..', '..', '..', 'Vibe-Rounds---Marketplace'), path.join(__dirname, '..', '..', '..', 'mkt'), path.join(__dirname, '..', '..', 'cache', 'Vibe-Rounds---Marketplace')].filter(Boolean);
  const real = candidates.find(d => fs.existsSync(path.join(d, 'fhir', 'manifest.json')));
  if (!real) { console.log('builder.js selftest: ok (mini Marketplace); real clone NOT FOUND, skipped (set VCC_MARKETPLACE_DIR)'); return; }
  const mp = await loadMarketplace(real);
  const commit = (() => { try { return readCloneCommit(real); } catch (e) { return COMMIT; } })();
  const a = buildConnectome(mp, { marketplaceCommit: commit }), b = buildConnectome(mp, { marketplaceCommit: commit });
  assert.deepStrictEqual(a.problems, [], 'no problems on the real Marketplace');
  assert.ok(a.connectome && S.validateConnectome(a.connectome).ok && a.connectome.status === 'draft' && a.connectome.checksum === null);
  assert.ok(a.stats.packages > 0 && a.stats.concepts > 0 && a.stats.structural > 0 && a.stats.terminology > 0, JSON.stringify(a.stats));
  assert.deepStrictEqual([a.checksum, JSON.stringify(a.connectome)], [b.checksum, JSON.stringify(b.connectome)], 'real clone: twice identical');
  assert.ok(a.connectome.nodes.some(n => n.kind === 'package' && n.key === 'dm2') && a.connectome.nodes.some(n => n.id === 'http://snomed.info/sct|38341003'));
  console.log(`builder.js selftest: ok (mini Marketplace; real clone ${a.stats.nodes} nodes, ${a.stats.edges} edges, checksum ${a.checksum.slice(0, 12)}, twice identical; ${a.identity.unresolved.length} unresolved, ${a.identity.duplicates.length} duplicate)`);
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest().catch(e => { console.error(e); process.exit(1); });
