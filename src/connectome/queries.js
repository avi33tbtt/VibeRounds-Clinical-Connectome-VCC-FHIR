'use strict';
// VCC-FHIR graph queries (T-053). Pure, deterministic, read-only. No dependencies.
//   createGraph(connectome, { packageStatus?, statusMap? }) ->        every query takes { reviewState: "all" (default) | "reviewed" }
//     nodes(opts)                         { items:[node + reviewState], hiddenCount }
//     neighbours(id, { classes? })        { items:[{ id, direction: "out"|"in", reviewState, edge: { id, class, type, status, reviewState } }], hiddenCount }
//     path(from, to, { classes? })        { items: steps | null, nodes: [id] | null, hiddenCount (edges left out of the search) } (one shortest path)
//     packagesForConcept(conceptId)       { items:[{ id, direct, via, reviewState }], hiddenCount }  packages naming it, and those that reach them
//     conceptsOfPackage(packageId)        { items:[{ id, direct, via, reviewState }], hiddenCount }  its own concepts, and those of linked packages
//   `via` is the package that names the concept. An unknown id, or the wrong kind of node, throws (code "unknown-node").
//   A path or an indirect result is a link in package metadata or terminology, NOT a clinical relationship: read the edge classes.
//   is-a edges are not followed by the two package queries. Review state: review-state.js (T-055).
// Self-test:  node src/connectome/queries.js --selftest   (set VCC_MARKETPLACE_DIR to also query a real clone)

const { reviewStates } = require('./review-state');

const byStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function rawGraph(connectome) {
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

function createGraph(connectome, opts) {
  const state = reviewStates(connectome, opts);
  const all = rawGraph(connectome);
  const reviewed = rawGraph({ nodes: connectome.nodes, edges: connectome.edges.filter(e => state.kept.has(e.id)) });
  const pick = o => {
    const v = (o && o.reviewState) || 'all';
    if (v !== 'all' && v !== 'reviewed') throw new Error('reviewState must be "all" or "reviewed"');
    return v === 'all' ? all : reviewed;
  };
  const list = (name, id, o, mark) => {
    const items = pick(o)[name](id, o).map(mark || (x => ({ ...x, reviewState: state.nodes.get(x.id) })));
    return { items, hiddenCount: all[name](id, o).length - items.length };
  };
  return {
    nodes(o) {
      const view = pick(o), touched = new Set(connectome.edges.filter(e => state.kept.has(e.id)).flatMap(e => [e.from, e.to]));
      const shown = n => view === all || state.nodes.get(n.id) === 'reviewed' || (n.kind === 'concept' && touched.has(n.id));
      const items = connectome.nodes.filter(shown).map(n => ({ ...n, reviewState: state.nodes.get(n.id) })).sort((a, b) => byStr(a.id, b.id));
      return { items, hiddenCount: connectome.nodes.length - items.length };
    },
    neighbours: (id, o) => list('neighbours', id, o, x => ({ ...x, reviewState: state.nodes.get(x.id), edge: { ...x.edge, reviewState: state.edges.get(x.edge.id) } })),
    packagesForConcept: (id, o) => list('packagesForConcept', id, o),
    conceptsOfPackage: (id, o) => list('conceptsOfPackage', id, o),
    path(from, to, o) {
      const found = pick(o).path(from, to, o);
      return { items: found && found.steps.map(s => ({ ...s, edge: { ...s.edge, reviewState: state.edges.get(s.edge.id) } })),
        nodes: found && found.nodes, hiddenCount: pick(o) === all ? 0 : connectome.edges.length - state.kept.size };
    }
  };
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
  assert.deepStrictEqual(g.neighbours(DM2).items.map(n => [n.id, n.direction]), [['dm', 'out'], ['mod', 'in']]);
  assert.deepStrictEqual(g.path(DM2, HTN, { classes: ['structural'] }).nodes, [DM2, 'mod', 'report', HTN]);
  assert.strictEqual(g.path(DM2, HTN).items.length, 3);
  assert.deepStrictEqual(g.path(DM2, HTN, { classes: ['terminology'] }).nodes, [DM2, 'dm', 'disease', HTN]);
  assert.deepStrictEqual([g.path(DM2, 'alone').items, g.path(DM2, DM2).items], [null, []]);
  assert.deepStrictEqual(g.packagesForConcept(A1C).items.map(({ reviewState, ...x }) => x), [{ id: 'mod', direct: true, via: 'mod' }, { id: 'report', direct: false, via: 'mod' }]);
  assert.deepStrictEqual(g.conceptsOfPackage('report').items.map(c => [c.id, c.direct]), [[A1C, false], [HTN, true], [DM2, false]]);
  assert.deepStrictEqual(g.conceptsOfPackage('mod').items.map(c => c.id), [A1C, DM2]);
  for (const bad of [() => g.neighbours('nope'), () => g.packagesForConcept('mod'), () => g.conceptsOfPackage(DM2)]) assert.throws(bad, e => e.code === 'unknown-node');

  // 2. the built DM2 and HTN connectome from a real clone
  const real = [process.env.VCC_MARKETPLACE_DIR, nodePath.join(__dirname, '..', '..', '..', 'Vibe-Rounds---Marketplace')]
    .filter(Boolean).find(d => fs.existsSync(nodePath.join(d, 'fhir', 'manifest.json')));
  if (!real) { console.log('queries.js selftest: ok (hand-made graph); real clone NOT FOUND, skipped (set VCC_MARKETPLACE_DIR)'); return; }
  const { loadMarketplace } = require('../marketplace/reader');
  const built = require('./builder').buildConnectome(await loadMarketplace(real), { marketplaceCommit: 'c'.repeat(40) });
  const r = createGraph(built.connectome, { packageStatus: built.packageStatus });
  const dm2Module = 'package|disease-module|dm2', htnModule = 'package|disease-module|htn';
  assert.ok(r.packagesForConcept(DM2).items.some(p => p.id === dm2Module && p.direct));
  assert.ok(r.packagesForConcept(HTN).items.some(p => p.id === htnModule && p.direct));
  assert.ok(r.conceptsOfPackage(dm2Module).items.some(c => c.id === A1C && c.direct));
  assert.ok(r.neighbours(DM2).items.some(n => n.id === dm2Module && n.direction === 'in'));
  const shown = r.nodes({ reviewState: 'reviewed' }).items;
  assert.ok(Object.keys(built.packageStatus).length === built.stats.packages && shown.every(n => n.reviewState === 'reviewed' || n.kind === 'concept'));
  console.log(`queries.js: real clone reviewed view: ${shown.filter(n => n.kind === 'package').length} of ${built.stats.packages} packages reviewed`);
  const p = r.path(DM2, HTN);
  assert.ok(p && p.nodes[0] === DM2 && p.nodes[p.nodes.length - 1] === HTN && p.items.length === p.nodes.length - 1);
  console.log(`queries.js selftest: ok (hand-made graph; real clone: DM2 in ${r.packagesForConcept(DM2).items.length} packages, HTN in ${r.packagesForConcept(HTN).items.length}, DM2-HTN path ${p.items.length} steps)`);
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest().catch(e => { console.error(e); process.exit(1); });
