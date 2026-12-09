'use strict';
// VCC-FHIR terminology edges (T-023). Pure, deterministic, read-only. No dependencies.
//   buildTerminologyEdges(index, codes) -> { format, concepts, edges, problems }
//     index     a SNOMED CT index (terminology/snomed.js loadSubsetFile, or snomed-rf2.js loadRf2)
//     codes     the chosen concept codes; their ancestors are added, so every edge is a direct is-a link from the index
//     concepts  nodes for the chosen codes and ancestors, sorted by id
//     edges     class "terminology", type "is-a" (child -> parent), status "derived", sorted by id, each validated
//     problems  chosen codes the index does not have; nothing is made for them
// An is-a edge is hierarchy only: it never fires a signal. Self-test:  node src/connectome/terminology-edges.js --selftest

const S = require('./schema');

const FORMAT = 'vcc-fhir/terminology-edges/1';
const CREATED_BY = 'vcc-fhir/terminology-edges';
const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

function fail(code, message) { const e = new Error(message); e.code = code; throw e; }

function buildTerminologyEdges(index, codes) {
  if (!index || typeof index.parents !== 'function') fail('no-hierarchy', 'This terminology index has no is-a hierarchy');
  if (!Array.isArray(codes) || !codes.length) fail('no-codes', 'Choose at least one concept code');
  const problems = [], keep = new Set();
  for (const code of new Set(codes)) {
    if (!index.has(code)) { problems.push({ where: String(code), message: 'code is not in this terminology index' }); continue; }
    keep.add(code);
    for (const a of index.ancestors(code)) keep.add(a);
  }
  const concepts = [...keep].map(code => index.toConcept(code)).sort(byId);
  const nodes = new Map(concepts.map(n => [n.code, n]));
  const edges = [];
  for (const child of concepts) {
    for (const parentCode of index.parents(child.code)) {
      const parent = nodes.get(parentCode);
      const unverified = child.status === 'unverified' || parent.status === 'unverified';
      const edge = {
        id: ['edge', 'terminology', 'is-a', child.id, parent.id].join('|'), type: 'is-a', class: 'terminology', from: child.id, to: parent.id,
        context: unverified ? { note: 'unverified: not checked against a terminology release' } : {},
        evidence: [{ type: 'terminology', ref: `${index.system}|${index.version}` }],
        provenance: { origin: 'terminology-release', source: index.source, sourceVersion: index.version },
        status: 'derived', version: 1, createdBy: CREATED_BY
      };
      const v = S.validateEdge(edge);
      if (!v.ok) fail('invalid-edge', `${edge.id}: ${v.errors.map(x => `${x.code} ${x.path}`).join('; ')}`);
      edges.push(edge);
    }
  }
  return { format: FORMAT, concepts, edges: edges.sort(byId), problems };
}

module.exports = { FORMAT, buildTerminologyEdges };

// ---- self-test ----------------------------------------------------------------------------------------------------------
module.exports.selftest = () => {
  const assert = require('assert');
  const path = require('path');
  const T = require('../terminology/snomed');
  const L = require('../terminology/loinc');
  const idx = T.loadSubsetFile(path.join(__dirname, '..', '..', 'terminology', 'snomed-demo.json'));
  const id = code => `${T.SYSTEM}|${code}`;
  const pairs = r => r.edges.map(e => `${e.from.split('|')[1]}>${e.to.split('|')[1]}`).sort();

  // diabetic kidney disease has two parents: both links, and the shared upper levels only once
  const r = buildTerminologyEdges(idx, ['127013003']);
  assert.deepStrictEqual(pairs(r), ['127013003>73211009', '127013003>90708001', '404684003>138875005', '64572001>404684003', '73211009>64572001', '90708001>64572001']);
  assert.strictEqual(r.concepts.length, 6);
  assert.deepStrictEqual(r.problems, []);
  for (const n of r.concepts) assert.strictEqual(S.validateNode(n).ok, true, n.id);
  for (const e of r.edges) {
    assert.strictEqual(S.validateEdge(e).ok, true, e.id);
    assert.strictEqual(e.provenance.sourceVersion, 'demo-1');
    assert.ok(/unverified/.test(e.context.note));
  }
  // order and repeats of the chosen codes do not change the output
  const a = buildTerminologyEdges(idx, ['44054006', '38341003']), b = buildTerminologyEdges(idx, ['38341003', '44054006', '44054006']);
  assert.strictEqual(JSON.stringify(a), JSON.stringify(b));
  assert.ok(a.edges.some(e => e.from === id('44054006') && e.to === id('73211009')));
  assert.ok(!a.edges.some(e => e.from === id('73211009') && e.to === id('44054006')), 'child to parent only');
  // a code the index lacks is reported, not invented
  const u = buildTerminologyEdges(idx, ['44054006', '99999999']);
  assert.strictEqual(u.problems.length, 1);
  assert.ok(!u.concepts.some(n => n.code === '99999999'));
  assert.throws(() => buildTerminologyEdges(idx, []), e => e.code === 'no-codes');
  assert.throws(() => buildTerminologyEdges(L.loadSubsetFile(path.join(__dirname, '..', '..', 'terminology', 'loinc-demo.json')), ['4548-4']), e => e.code === 'no-hierarchy');

  console.log(`terminology-edges.js selftest: ok (${a.edges.length} is-a edges for DM2 + HTN)`);
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
