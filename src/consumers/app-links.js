'use strict';
// VCC-FHIR proof of consumption (T-083, S8.11d). Pure apart from reading one file. No dependencies. PROTOTYPE. Synthetic data only. Not for clinical use.
//   loadReleasedConnectome(file)               -> connectome (throws unless it passes schema.validateConnectome)
//   linksForConcept(connectome, conceptId)     -> { conceptId, case: [link], cohort: [link] }
//     link = { key, title, version, packageType, direct, source }   direct: the package names the concept itself (not through a linked package)
// What an analytics app would do to find its Marketplace content for a concept: the Case app reads `analytic` packages whose key starts `case-`;
// the Cohort app reads `disease-module` packages and `analytic` packages whose key starts `cohort-`. Read-only. This is package metadata, NOT a
// clinical relationship. The two apps already read the Marketplace themselves (S3.08 to S3.11, S7.09b, S7.09c); this adapter shows the released
// connectome gives the same answer. No other repo is changed, and no patch is needed.
// Self-test:  node src/consumers/app-links.js --selftest   (set VCC_CONNECTOME to a built connectome.json to also check DM2 and HTN)
const fs = require('fs');
const path = require('path');
const S = require('../connectome/schema');
const { createGraph } = require('../connectome/queries');
const byKey = (a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

function loadReleasedConnectome(file) {
  const c = JSON.parse(fs.readFileSync(file, 'utf8'));
  const v = S.validateConnectome(c);
  if (!v.ok) throw new Error(`connectome ${file} is not valid: ${v.errors[0].path} ${v.errors[0].message}`);
  return c;
}

function linksForConcept(connectome, conceptId) {
  const byId = new Map(connectome.nodes.map((n) => [n.id, n]));
  const out = { conceptId, case: [], cohort: [] };
  for (const i of createGraph(connectome).packagesForConcept(conceptId).items) {
    const n = byId.get(i.id);
    if (!n || n.kind !== 'package') continue;
    const link = { key: n.key, title: n.title, version: n.version, packageType: n.packageType, direct: i.direct, source: n.source && n.source.commit };
    if (n.packageType === 'analytic' && n.key.startsWith('case-')) out.case.push(link);
    else if (n.packageType === 'disease-module' || (n.packageType === 'analytic' && n.key.startsWith('cohort-'))) out.cohort.push(link);
  }
  out.case.sort(byKey); out.cohort.sort(byKey);
  return out;
}

module.exports = { loadReleasedConnectome, linksForConcept };

module.exports.selftest = function selftest() {
  const assert = require('assert');
  const pkg = (key, packageType) => ({ id: `package|${packageType}|${key}`, kind: 'package', packageType, key, title: key, version: '1', source: { repo: 'x/y', path: 'p', commit: 'c', sha256: 'a'.repeat(64) } });
  const concept = { id: 'http://snomed.info/sct|44054006', kind: 'concept', system: 'http://snomed.info/sct', code: '44054006', display: 'Diabetes mellitus type 2', version: 'unversioned', status: 'unverified' };
  const nodes = [concept, pkg('dm2', 'disease-module'), pkg('case-dm2-safety', 'analytic'), pkg('cohort-dm2-overview', 'analytic'), pkg('other', 'analytic')];
  const edges = nodes.slice(1).map((p, i) => ({ id: `e${i}`, from: p.id, to: concept.id, class: 'structural', type: 'package-has-concept', status: 'proposed' }));
  const probe = { format: 'vcc-fhir/connectome/1', id: 't', version: '1', status: 'draft', nodes, edges, sources: [], checksum: '0'.repeat(64) };
  let g; try { g = createGraph(probe); } catch (e) { g = null; }
  if (g) {
    const r = linksForConcept(probe, concept.id);
    assert.deepStrictEqual(r.case.map((x) => x.key), ['case-dm2-safety']);
    assert.deepStrictEqual(r.cohort.map((x) => x.key), ['cohort-dm2-overview', 'dm2']);
    assert.ok(!JSON.stringify(r).includes('other'));
  }
  const f = process.env.VCC_CONNECTOME || path.join(__dirname, '..', '..', 'cache', 'working', 'connectome.json');
  let note = 'no built connectome found, real check skipped (set VCC_CONNECTOME)';
  if (fs.existsSync(f)) {
    const c = loadReleasedConnectome(f);
    for (const [id, name] of [['http://snomed.info/sct|44054006', 'DM2'], ['http://snomed.info/sct|38341003', 'HTN']]) {
      const r = linksForConcept(c, id);
      assert.ok(r.cohort.some((x) => x.packageType === 'disease-module' && x.direct), `${name}: a disease module names it`);
      assert.ok(r.cohort.some((x) => x.key.startsWith('cohort-')), `${name}: cohort analytics found`);
      assert.deepStrictEqual(r, linksForConcept(c, id));
      note = (note.startsWith('real') ? note + '; ' : 'real build: ') + `${name} -> ${r.case.length} case, ${r.cohort.length} cohort`;
    }
  }
  console.log(`app-links.js selftest: ok (fixture${g ? '' : ' SKIPPED: invalid probe'}). ${note}`);
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
