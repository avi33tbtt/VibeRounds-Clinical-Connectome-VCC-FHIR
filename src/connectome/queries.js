'use strict';
// VCC-FHIR graph queries (T-053). Pure, deterministic, read-only. No dependencies.
//   createGraph(connectome) ->
//     neighbours(id, { classes? })        [{ id, direction: "out"|"in", edge: { id, class, type, status } }]
//     path(from, to, { classes? })        { nodes:[id], steps:[{ from, to, direction, edge }] } (one shortest path), or null
//     packagesForConcept(conceptId)       [{ id, direct, via }]  packages naming it, and packages that reach those through package links
//     conceptsOfPackage(packageId)        [{ id, direct, via }]  its own concepts, and those of the packages it links to
//   `via` is the package that names the concept. An unknown id, or the wrong kind of node, throws (code "unknown-node").
//   A path or an indirect result is a link in package metadata or terminology, NOT a clinical relationship: read the edge classes.
//   is-a edges are not followed by the two package queries. No review-state filter here (T-055).
// Self-test:  node src/connectome/queries.js --selftest   (set VCC_MARKETPLACE_DIR to also query a real clone)

const byStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function createGraph(connectome) {
  const nodes = new Map(connectome.nodes.map(n => [n.id, n]));
  const out = new Map(), inn = new Map();
  const push = (m, k, v) => { if (!m.has(k)) m.set(k, []); m.get(k).push(v); };
  for (const e of [...connectome.edges].sort((a, b) => byStr(a.id, b.id))) { push(out, e.from, e); push(inn, e.to, e); }
  const need = (id, kind) => {
    const n = nodes.get(id);
    if (!n || (kind && n.kind !== kind)) { const e = new Error(`no ${kind || ''} node "${id}"`); e.code = 'unknown-node'; throw e; }
  };

  function neighbours(id, opts) {
    need(id);
    const classes = opts && opts.classes;
    const make = (e, other, direction) => ({ id: other, direction, edge: { id: e.id, class: e.class, type: e.type, status: e.status } });
    return [...(out.get(id) || []).map(e => make(e, e.to, 'out')), ...(inn.get(id) || []).map(e => make(e, e.from, 'in'))]
      .filter(x => !classes || classes.includes(x.edge.class))
      .sort((a, b) => byStr(a.id, b.id) || byStr(a.edge.id, b.edge.id));
  }

  function path(from, to, opts) {
    need(from); need(to);
    const came = new Map([[from, null]]), queue = [from];
    for (let i = 0; i < queue.length && !came.has(to); i++) {
      for (const n of neighbours(queue[i], opts)) {
        if (came.has(n.id)) continue;
        came.set(n.id, { from: queue[i], to: n.id, direction: n.direction, edge: n.edge });
        queue.push(n.id);
      }
    }
    if (!came.has(to)) return null;
    const steps = [];
    for (let s = came.get(to); s; s = came.get(s.from)) steps.unshift(s);
    return { nodes: [from, ...steps.map(s => s.to)], steps };
  }

  // the start package and every package reached by following package-to-package edges one way
  function reach(start, map, end) {
    const seen = new Set([start]), queue = [start];
    for (let i = 0; i < queue.length; i++) {
      for (const e of map.get(queue[i]) || []) {
        const next = e[end];
        if (!seen.has(next) && nodes.get(next).kind === 'package') { seen.add(next); queue.push(next); }
      }
    }
    return queue;
  }
  const conceptEnds = (map, id, end) => (map.get(id) || []).map(e => e[end]).filter(x => nodes.get(x).kind === 'concept');

  function conceptsOfPackage(id) {
    need(id, 'package');
    const found = new Map();                                   // the start package comes first, so direct wins
    for (const p of reach(id, out, 'to')) for (const c of conceptEnds(out, p, 'to')) if (!found.has(c)) found.set(c, { id: c, direct: p === id, via: p });
    return [...found.values()].sort((a, b) => byStr(a.id, b.id));
  }

  function packagesForConcept(id) {
    need(id, 'concept');
    const naming = [...new Set((inn.get(id) || []).map(e => e.from).filter(x => nodes.get(x).kind === 'package'))].sort(byStr);
    const found = new Map(naming.map(p => [p, { id: p, direct: true, via: p }]));
    for (const p of naming) for (const q of reach(p, inn, 'from')) if (!found.has(q)) found.set(q, { id: q, direct: false, via: p });
    return [...found.values()].sort((a, b) => byStr(a.id, b.id));
  }

  return { neighbours, path, packagesForConcept, conceptsOfPackage };
}

module.exports = { createGraph };

// ---- self-test ---------------------------------------------------------------------------------------------------------
module.exports.selftest = async function selftest() {
  const assert = require('assert');
  const fs = require('fs'), nodePath = require('path');
  const DM2 = 'http://snomed.info/sct|44054006', HTN = 'http://snomed.info/sct|38341003', A1C = 'http://loinc.org|4548-4';

  // 1. a hand-made DM2 and HTN graph (always runs)
  const concept = id => ({ id, kind: 'concept' }), pkg = id => ({ id, kind: 'package' });
  const edge = (from, to, cls) => ({ id: `${from}>${to}`, from, to, class: cls || 'structural', type: cls ? 'is-a' : 'uses', status: 'derived' });
  const mini = { nodes: [concept(DM2), concept(HTN), concept(A1C), concept('dm'), concept('alone'), concept('disease'), pkg('mod'), pkg('report')],
    edges: [edge('mod', DM2), edge('mod', A1C), edge('report', 'mod'), edge('report', HTN), edge(DM2, 'dm', 'terminology'), edge('dm', 'disease', 'terminology'), edge(HTN, 'disease', 'terminology')] };
  const g = createGraph(mini);
  assert.deepStrictEqual(g.neighbours(DM2).map(n => [n.id, n.direction]), [['dm', 'out'], ['mod', 'in']]);
  assert.deepStrictEqual(g.path(DM2, HTN, { classes: ['structural'] }).nodes, [DM2, 'mod', 'report', HTN]);
  assert.strictEqual(g.path(DM2, HTN).steps.length, 3);
  assert.deepStrictEqual(g.path(DM2, HTN, { classes: ['terminology'] }).nodes, [DM2, 'dm', 'disease', HTN]);
  assert.deepStrictEqual([g.path(DM2, 'alone'), g.path(DM2, DM2).steps], [null, []]);
  assert.deepStrictEqual(g.packagesForConcept(A1C), [{ id: 'mod', direct: true, via: 'mod' }, { id: 'report', direct: false, via: 'mod' }]);
  assert.deepStrictEqual(g.conceptsOfPackage('report').map(c => [c.id, c.direct]), [[A1C, false], [HTN, true], [DM2, false]]);
  assert.deepStrictEqual(g.conceptsOfPackage('mod').map(c => c.id), [A1C, DM2]);
  for (const bad of [() => g.neighbours('nope'), () => g.packagesForConcept('mod'), () => g.conceptsOfPackage(DM2)]) assert.throws(bad, e => e.code === 'unknown-node');

  // 2. the built DM2 and HTN connectome from a real clone
  const real = [process.env.VCC_MARKETPLACE_DIR, nodePath.join(__dirname, '..', '..', '..', 'Vibe-Rounds---Marketplace')]
    .filter(Boolean).find(d => fs.existsSync(nodePath.join(d, 'fhir', 'manifest.json')));
  if (!real) { console.log('queries.js selftest: ok (hand-made graph); real clone NOT FOUND, skipped (set VCC_MARKETPLACE_DIR)'); return; }
  const { loadMarketplace } = require('../marketplace/reader');
  const built = require('./builder').buildConnectome(await loadMarketplace(real), { marketplaceCommit: 'c'.repeat(40) });
  const r = createGraph(built.connectome);
  const dm2Module = 'package|disease-module|dm2', htnModule = 'package|disease-module|htn';
  assert.ok(r.packagesForConcept(DM2).some(p => p.id === dm2Module && p.direct));
  assert.ok(r.packagesForConcept(HTN).some(p => p.id === htnModule && p.direct));
  assert.ok(r.conceptsOfPackage(dm2Module).some(c => c.id === A1C && c.direct));
  assert.ok(r.neighbours(DM2).some(n => n.id === dm2Module && n.direction === 'in'));
  const p = r.path(DM2, HTN);
  assert.ok(p && p.nodes[0] === DM2 && p.nodes[p.nodes.length - 1] === HTN && p.steps.length === p.nodes.length - 1);
  console.log(`queries.js selftest: ok (hand-made graph; real clone: DM2 in ${r.packagesForConcept(DM2).length} packages, HTN in ${r.packagesForConcept(HTN).length}, DM2-HTN path ${p.steps.length} steps)`);
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest().catch(e => { console.error(e); process.exit(1); });
