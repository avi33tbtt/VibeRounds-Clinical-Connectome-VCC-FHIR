'use strict';
// VCC-FHIR review state (T-055, V-014). Pure, deterministic, read-only. No dependencies.
//   reviewStates(connectome, { packageStatus?, statusMap? }) -> { nodes: Map(id -> state), edges: Map(id -> state), kept: Set(edge id) }
//     state          "reviewed" | "draft" | "proposed"
//     packageStatus  { packageId: Marketplace status } (buildConnectome returns it); statusMap defaults to mappings/review-state-map.json
//   package        reviewed only if its status maps to reviewed; unknown or missing status is draft
//   edge           proposed; reviewed (a human-reviewed edge, or a derived edge whose package ends are all reviewed); else draft
//   concept        reviewed if a reviewed edge touches it, else draft
//   kept           edges shown in the "reviewed" view: reviewed edges with no unreviewed package end, plus concept-to-concept
//                  terminology edges (kept, and still labelled draft)
// A view filter only: it never decides what may fire a signal (V-016). Self-test:  node src/connectome/review-state.js --selftest

const DEFAULT_MAP = require('../../mappings/review-state-map.json').map;

function reviewStates(connectome, opts) {
  const o = opts || {}, status = o.packageStatus || {}, map = o.statusMap || DEFAULT_MAP;
  const nodes = new Map(), edges = new Map(), kept = new Set(), packages = new Set();
  for (const n of connectome.nodes) {
    if (n.kind === 'package') packages.add(n.id);
    const s = status[n.id];
    nodes.set(n.id, n.kind === 'package' && Object.prototype.hasOwnProperty.call(map, s) && map[s] === 'reviewed' ? 'reviewed' : 'draft');
  }
  for (const e of connectome.edges) {
    const ends = [e.from, e.to].filter(id => packages.has(id));
    const endsOk = ends.every(id => nodes.get(id) === 'reviewed');
    let state = 'draft';
    if (e.class === 'proposed' || e.status === 'proposed') state = 'proposed';
    else if (e.status === 'reviewed' || (e.status === 'derived' && ends.length && endsOk)) state = 'reviewed';
    edges.set(e.id, state);
    if ((state === 'reviewed' && endsOk) || (state === 'draft' && e.class === 'terminology' && !ends.length)) kept.add(e.id);
  }
  for (const e of connectome.edges) {
    if (edges.get(e.id) === 'reviewed') for (const id of [e.from, e.to]) if (!packages.has(id)) nodes.set(id, 'reviewed');
  }
  return { nodes, edges, kept };
}

module.exports = { DEFAULT_MAP, reviewStates };

// ---- self-test ---------------------------------------------------------------------------------------------------------
module.exports.selftest = () => {
  const assert = require('assert');
  const { createGraph } = require('./queries');
  const concept = id => ({ id, kind: 'concept' }), pkg = id => ({ id, kind: 'package' });
  const edge = (from, to, cls, status) => ({ id: `${from}>${to}`, from, to, class: cls, type: 'uses', status });
  const c = {
    nodes: [concept('a'), concept('b'), concept('c'), concept('d'), pkg('good'), pkg('draft1'), pkg('draft2'), pkg('odd')],
    edges: [edge('a', 'b', 'reviewed-clinical', 'reviewed'), edge('draft1', 'draft2', 'structural', 'derived'), edge('a', 'c', 'proposed', 'proposed'),
      edge('odd', 'a', 'structural', 'derived'), edge('good', 'a', 'structural', 'derived'), edge('c', 'd', 'terminology', 'derived')]
  };
  const packageStatus = { good: 'reviewed', draft1: 'draft', draft2: 'demo', odd: 'approved-ish' };
  const s = reviewStates(c, { packageStatus });
  assert.deepStrictEqual([...s.nodes], [['a', 'reviewed'], ['b', 'reviewed'], ['c', 'draft'], ['d', 'draft'], ['good', 'reviewed'], ['draft1', 'draft'], ['draft2', 'draft'], ['odd', 'draft']]);
  assert.deepStrictEqual([...s.edges.values()], ['reviewed', 'draft', 'proposed', 'draft', 'reviewed', 'draft']);
  assert.deepStrictEqual([...s.kept].sort(), ['a>b', 'c>d', 'good>a']);

  const g = createGraph(c, { packageStatus });
  const view = { reviewState: 'reviewed' };
  const ids = r => r.items.map(x => x.id);
  assert.deepStrictEqual([ids(g.neighbours('a', view)), g.neighbours('a', view).hiddenCount], [['b', 'good'], 2]);
  assert.deepStrictEqual([ids(g.neighbours('a')), g.neighbours('a').hiddenCount], [['b', 'c', 'good', 'odd'], 0]);
  assert.deepStrictEqual([ids(g.packagesForConcept('a', view)), g.packagesForConcept('a', view).hiddenCount], [['good'], 1]);
  assert.deepStrictEqual(g.conceptsOfPackage('odd', view), { items: [], hiddenCount: 1 });
  assert.deepStrictEqual([g.path('a', 'c', view).items, g.path('a', 'c').items.length], [null, 1]);
  assert.deepStrictEqual([ids(g.nodes(view)), g.nodes(view).hiddenCount, g.nodes().items.length], [['a', 'b', 'c', 'd', 'good'], 3, 8]);
  assert.throws(() => g.nodes({ reviewState: 'Reviewed' }), /reviewState/);
  assert.ok(createGraph(c).nodes(view).items.every(n => n.kind === 'concept'), 'no statuses given: no package is reviewed');

  console.log('review-state.js selftest: ok (reviewed, draft, proposed, unknown status; both views)');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
