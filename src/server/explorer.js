'use strict';
// VCC-FHIR explorer API, part a (S8.01a, T-075). Read-only, pure: no I/O, no dependencies. PROTOTYPE. Synthetic data only. Not for clinical use.
//   handle(graph, connectome, meta, url, lastDiff) -> { status, body } | null   (null: not an explorer route; lastDiff: the parsed working/last-diff.json or null)
//   GET /connectome/status          source of the build, counts by node kind, package type and review state, edges by class, "N of M packages reviewed"
//   GET /graph/search?q=            nodes whose id, display or title contains q (case-insensitive)
//   GET /graph/nodes[?q=]           (S8.02a) list nodes for a table: like search, but q is optional (no q lists every node that passes the filters)
//   GET /graph/edges[?q=]           (S8.02a) list relationships (edges) for a table: id, type, class, review state, both ends with label and type; q matches the edge type or either end; nodeType matches either end
//   GET /graph/neighbours?id=       the edges at one node and the node at the other end of each
//   GET /graph/path?from=&to=       one shortest path (items and nodes are null when there is none); honours reviewState and edgeClass only (nodeType, edgeType and limit are ignored)
//   GET /graph/packages[?id=]      every package with its type, version, review state and concept count; with id: that one package and its concepts (direct, or via a linked package)
//   GET /graph/changes[?change=&type=]   what the last Update changed in the Marketplace (added, removed, changed), from working/last-diff.json; available:false when no Update changed anything
//   GET /graph/detail?id=           (S8.05) everything held about one node or one edge (ids, codes, class, review state, evidence, provenance, context, version; a package also its source and checksum), plus `history`: the build it comes from and what the last Update did to it (only the last Update's diff is stored, not a full history); hidden:true when the review filter hides it
//   Every graph route accepts reviewState=reviewed|all (default reviewed), nodeType= (a node kind or a package type), edgeClass= and edgeType= (comma lists), limit= (default 50, at most 200).
//   A path or a neighbour is a link in package metadata or terminology, NOT a clinical relationship: read the edge classes.
// Errors: { error, message }: bad-review-state, bad-query, bad-limit, bad-node-type, bad-edge-class, missing-id, unknown-node (404).
// Self-test:  node src/server/explorer.js --selftest
const { NOTICE } = require('../signals/rule-schema');
const FORMAT = 'vcc-fhir/explorer-response/1';
const ROUTES = ['/connectome/status', '/graph/search', '/graph/nodes', '/graph/edges', '/graph/neighbours', '/graph/path', '/graph/packages', '/graph/changes', '/graph/detail'];
const MAX = 200, DEFAULT = 50;
const MESSAGES = { 'bad-review-state': 'reviewState must be reviewed or all.', 'bad-query': 'q is needed (at least one character).', 'bad-limit': `limit must be a whole number from 1 to ${MAX}.`,
  'bad-node-type': 'nodeType must be a node kind or a package type, for example concept, package or pathway.', 'bad-edge-class': 'edgeClass must be a known edge class.',
  'missing-id': 'This route needs the node ids in the query.', 'unknown-node': 'No such node.', 'bad-change': 'change must be added, removed or changed.', 'not-a-package': 'That node is not a package.', 'unknown-id': 'No node or relationship has that id.' };
const EDGE_CLASSES = ['structural', 'terminology', 'proposed', 'reviewed-clinical'];
const KINDS = ['concept', 'package'];
const fail = (status, error, extra) => ({ status, body: { error, message: MESSAGES[error], ...extra } });
const list = v => (v === null || v === '' ? null : v.split(',').map(s => s.trim()).filter(Boolean));
const tally = (items, key) => { const o = {}; for (const x of items) { const k = key(x); if (k) o[k] = (o[k] || 0) + 1; } return Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1))); };
const typeOf = n => (n.kind === 'package' ? n.packageType : n.kind);
const label = n => n.display || n.title || n.id;

function handle(graph, connectome, meta, u, lastDiff) {
  const p = u.pathname;
  if (!ROUTES.includes(p)) return null;
  const q = u.searchParams;
  const reviewState = q.get('reviewState') || 'reviewed';
  if (reviewState !== 'reviewed' && reviewState !== 'all') return fail(400, 'bad-review-state');
  const base = { format: FORMAT, reviewState, readOnly: true, notice: NOTICE };

  if (p === '/connectome/status') {
    const all = graph.nodes({ reviewState: 'all' }).items, shown = graph.nodes({ reviewState }).items;
    const packages = all.filter(n => n.kind === 'package');
    const reviewed = packages.filter(n => n.reviewState === 'reviewed').length;
    const edges = connectome.edges;
    const edgeState = {};
    for (const e of edges) { const s = graph.neighbours(e.from, { reviewState: 'all' }).items.find(x => x.edge.id === e.id); const k = s ? s.edge.reviewState : 'unknown'; edgeState[k] = (edgeState[k] || 0) + 1; }
    return { status: 200, body: { ...base, source: meta ? { snapshot: meta.snapshot || null, commit: meta.commit || null, checksum: meta.checksum || null } : null,
      nodes: { total: all.length, shown: shown.length, hiddenCount: all.length - shown.length, byKind: tally(all, n => n.kind), byPackageType: tally(packages, n => n.packageType), byReviewState: tally(all, n => n.reviewState) },
      edges: { total: edges.length, byClass: tally(edges, e => e.class), byReviewState: Object.fromEntries(Object.entries(edgeState).sort(([a], [b]) => (a < b ? -1 : 1))) },
      packages: { total: packages.length, reviewed, text: `${reviewed} of ${packages.length} packages reviewed` } } };
  }

  let limit = DEFAULT;
  if (q.has('limit')) { const s = q.get('limit'); limit = /^\d+$/.test(s) ? Number(s) : 0; if (limit < 1 || limit > MAX) return fail(400, 'bad-limit'); }
  const nodeType = list(q.get('nodeType')), edgeClass = list(q.get('edgeClass')), edgeType = list(q.get('edgeType'));
  const types = new Set([...KINDS, 'pathway', 'analytic', 'disease-module', 'profile', 'ccis-pathway', 'ccis-element', 'ccis-element-group', 'ccis-analytics-package']);
  if (nodeType && !nodeType.every(t => types.has(t))) return fail(400, 'bad-node-type');
  if (edgeClass && !edgeClass.every(c => EDGE_CLASSES.includes(c))) return fail(400, 'bad-edge-class');
  const byId = new Map(connectome.nodes.map(n => [n.id, n]));
  const nodeOk = n => !nodeType || nodeType.includes(typeOf(n)) || nodeType.includes(n.kind);
  const edgeOk = x => !edgeType || edgeType.includes(x.edge.type);

  if (p === '/graph/edges') {   // S8.02a: the Relationships table
    const text = (q.get('q') || '').trim().toLowerCase();
    const end = id => { const n = byId.get(id); return n ? { id, label: label(n), type: typeOf(n) } : { id, label: id, type: 'unknown' }; };
    const stateOf = new Map(), seen = new Set(), shownIds = new Set();
    for (const e of connectome.edges) {
      if (seen.has(e.from)) continue; seen.add(e.from);
      for (const x of graph.neighbours(e.from, { reviewState: 'all' }).items) stateOf.set(x.edge.id, x.edge.reviewState);
      for (const x of graph.neighbours(e.from, { reviewState }).items) shownIds.add(x.edge.id);
    }
    const match = connectome.edges.filter(e => (!edgeClass || edgeClass.includes(e.class)) && (!edgeType || edgeType.includes(e.type))
      && (!nodeType || [e.from, e.to].some(id => byId.has(id) && nodeOk(byId.get(id))))
      && (!text || [e.type, e.from, e.to, label(byId.get(e.from) || {}), label(byId.get(e.to) || {})].some(s => typeof s === 'string' && s.toLowerCase().includes(text))))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const shown = match.filter(e => shownIds.has(e.id));
    return { status: 200, body: { ...base, q: text || null, total: shown.length, limit, hiddenCount: match.length - shown.length, byClass: tally(shown, e => e.class), byType: tally(shown, e => e.type),
      items: shown.slice(0, limit).map(e => ({ id: e.id, type: e.type, class: e.class, status: e.status, reviewState: stateOf.get(e.id), from: end(e.from), to: end(e.to) })) } };
  }
  if (p === '/graph/search' || p === '/graph/nodes') {
    const text = (q.get('q') || '').trim().toLowerCase();
    if (!text && p === '/graph/search') return fail(400, 'bad-query');
    const r = graph.nodes({ reviewState });
    const matchAll = items => items.filter(n => nodeOk(n) && (!text || [n.id, n.display, n.title, n.code, n.key].some(s => typeof s === 'string' && s.toLowerCase().includes(text))));
    const hits = r.items.filter(n => nodeOk(n) && (!text || [n.id, n.display, n.title, n.code, n.key].some(s => typeof s === 'string' && s.toLowerCase().includes(text))))
      .sort((a, b) => (label(a).toLowerCase() === text ? 0 : 1) - (label(b).toLowerCase() === text ? 0 : 1) || (a.id < b.id ? -1 : 1));
    return { status: 200, body: { ...base, q: text || null, total: hits.length, limit, items: hits.slice(0, limit).map(n => ({ ...n, type: typeOf(n), label: label(n) })), hiddenCount: matchAll(graph.nodes({ reviewState: 'all' }).items).length - hits.length } };
  }
  const known = id => (byId.has(id) ? null : fail(404, 'unknown-node', { id }));
  if (p === '/graph/packages') {
    const r = graph.nodes({ reviewState });
    const pkgs = r.items.filter(n => n.kind === 'package' && nodeOk(n));
    const id = q.get('id');
    if (id) {
      const bad = known(id); if (bad) return bad;
      if (byId.get(id).kind !== 'package') return fail(404, 'not-a-package', { id });
      const node = pkgs.find(n => n.id === id) || null;
      const c = graph.conceptsOfPackage(id, { reviewState });
      return { status: 200, body: { ...base, id, hidden: !node, package: node && { ...node, type: typeOf(node), label: label(node) }, concepts: c.items.slice(0, limit).map(x => ({ ...x, node: byId.get(x.id) && { ...byId.get(x.id), label: label(byId.get(x.id)) } })), conceptTotal: c.items.length, limit, hiddenCount: c.hiddenCount } };
    }
    const items = pkgs.slice(0, limit).map(n => ({ ...n, type: typeOf(n), label: label(n), conceptCount: graph.conceptsOfPackage(n.id, { reviewState }).items.length }));
    return { status: 200, body: { ...base, total: pkgs.length, limit, byReviewState: tally(pkgs, n => n.reviewState), items, hiddenCount: graph.nodes({ reviewState: 'all' }).items.filter(n => n.kind === 'package' && nodeOk(n)).length - pkgs.length } };
  }
  if (p === '/graph/detail') {   // S8.05
    const id = q.get('id');
    if (!id) return fail(400, 'missing-id');
    const end = x => { const n = byId.get(x); return n ? { id: x, label: label(n), type: typeOf(n) } : { id: x, label: x, type: 'unknown' }; };
    const history = (n) => {
      const h = { build: meta ? { snapshot: meta.snapshot || null, commit: meta.commit || null } : null, lastUpdate: null, note: 'Only what the last Update changed is stored, not a full version history.' };
      if (n && n.kind === 'package' && lastDiff && lastDiff.diff) {
        const hit = (Array.isArray(lastDiff.diff.packages) ? lastDiff.diff.packages : []).find(x => x.id === n.key);
        h.lastUpdate = { fromCommit: lastDiff.fromCommit || null, toCommit: lastDiff.toCommit || null, change: hit ? hit.change : 'unchanged' };
      }
      return h;
    };
    const node = byId.get(id);
    if (node) {
      const st = graph.nodes({ reviewState: 'all' }).items.find(x => x.id === id), vis = graph.nodes({ reviewState }).items.some(x => x.id === id);
      if (!vis) return { status: 200, body: { ...base, id, hidden: true, item: null } };
      return { status: 200, body: { ...base, id, hidden: false, kind: 'node', item: { ...node, type: typeOf(node), label: label(node), reviewState: st.reviewState }, linkCount: graph.neighbours(id, { reviewState }).items.length, history: history(node) } };
    }
    const e = connectome.edges.find(x => x.id === id);
    if (!e) return fail(404, 'unknown-id', { id });
    const st = (graph.neighbours(e.from, { reviewState: 'all' }).items.find(x => x.edge.id === id) || {}).reviewState || 'draft';
    if (reviewState === 'reviewed' && st !== 'reviewed') return { status: 200, body: { ...base, id, hidden: true, item: null } };
    return { status: 200, body: { ...base, id, hidden: false, kind: 'edge', item: { ...e, reviewState: st, fromNode: end(e.from), toNode: end(e.to) }, history: history(null) } };
  }
  if (p === '/graph/changes') {
    const change = q.get('change'), diffType = list(q.get('type'));   // the diff's own package types (pathway, analytics-package, case-pathway ...), not graph node types
    if (change && !['added', 'removed', 'changed'].includes(change)) return fail(400, 'bad-change');
    if (!lastDiff || !lastDiff.diff) return { status: 200, body: { ...base, available: false, message: 'No Update has changed anything yet (or none has run). Run: npm run update.', fromCommit: null, toCommit: null, summary: null, total: 0, items: [] } };
    const all = Array.isArray(lastDiff.diff.packages) ? lastDiff.diff.packages : [];
    const kept = all.filter(x => (!change || x.change === change) && (!diffType || diffType.includes(x.type)));
    return { status: 200, body: { ...base, available: true, fromCommit: lastDiff.fromCommit || null, toCommit: lastDiff.toCommit || null, summary: lastDiff.diff.summary || null, total: kept.length, limit, items: kept.slice(0, limit) } };
  }
  if (p === '/graph/neighbours') {
    const id = q.get('id');
    if (!id) return fail(400, 'missing-id');
    const bad = known(id); if (bad) return bad;
    const r = graph.neighbours(id, { reviewState, classes: edgeClass || undefined });
    const items = r.items.filter(x => edgeOk(x) && nodeOk(byId.get(x.id)));
    return { status: 200, body: { ...base, id, total: items.length, limit, items: items.slice(0, limit).map(x => ({ ...x, node: { ...byId.get(x.id), type: typeOf(byId.get(x.id)), label: label(byId.get(x.id)) } })), hiddenCount: r.hiddenCount } };
  }
  const from = q.get('from'), to = q.get('to');
  if (!from || !to) return fail(400, 'missing-id');
  const bad = known(from) || known(to); if (bad) return bad;
  const r = graph.path(from, to, { reviewState, classes: edgeClass || undefined });
  return { status: 200, body: { ...base, from, to, found: Boolean(r.items), items: r.items, nodes: r.nodes, hiddenCount: r.hiddenCount } };
}

module.exports = { handle, FORMAT, ROUTES };

if (require.main === module && process.argv.includes('--selftest')) {
  const assert = require('assert');
  const fs = require('fs');
  const path = require('path');
  const { createGraph } = require('../connectome/queries');
  const c = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'docs', 'examples', 'connectome-draft.json'), 'utf8'));
  const g = createGraph(c);
  const get = (url, meta) => handle(g, c, meta === undefined ? { snapshot: 's1', commit: 'abc', checksum: 'sha256:x' } : meta, new URL(url, 'http://x'));
  const A1C = 'http://loinc.org|4548-4', DM2 = 'http://snomed.info/sct|44054006', MOD = 'package|disease-module|dm2';
  assert.strictEqual(get('/health'), null, 'not an explorer route');
  // status
  let r = get('/connectome/status');
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual([r.body.nodes.total, r.body.nodes.byKind, r.body.nodes.byPackageType, r.body.edges.total, r.body.edges.byClass, r.body.source.commit], [3, { concept: 2, package: 1 }, { 'disease-module': 1 }, 2, { proposed: 1, structural: 1 }, 'abc']);
  assert.strictEqual(r.body.packages.text, '0 of 1 packages reviewed', 'nothing in the demo is reviewed');
  assert.strictEqual(get('/connectome/status', null).body.source, null, 'no build record: no source is made up');
  // search
  r = get('/graph/search?q=HEMOGLOBIN&reviewState=all');
  assert.deepStrictEqual([r.body.total, r.body.items.map(x => x.id), r.body.items[0].label, r.body.items[0].type], [1, [A1C], 'Hemoglobin A1c', 'concept']);
  assert.deepStrictEqual(get('/graph/search?q=4548&nodeType=package&reviewState=all').body.items, [], 'nodeType filters');
  assert.deepStrictEqual(get('/graph/search?q=diabetes&nodeType=disease-module&reviewState=all').body.items.map(x => x.id), [MOD], 'a package type works as nodeType');
  assert.strictEqual(get('/graph/search?q=a&limit=1&reviewState=all').body.items.length, 1);
  assert.ok(get('/graph/search?q=a&reviewState=all').body.total >= 2);
  // nodes and edges (S8.02a)
  r = get('/graph/nodes?reviewState=all');
  assert.deepStrictEqual([r.status, r.body.total, r.body.q], [200, 3, null], 'nodes lists everything without q');
  assert.deepStrictEqual(get('/graph/nodes?reviewState=all&nodeType=concept&q=hemo').body.items.map(x => x.id), [A1C]);
  assert.deepStrictEqual([get('/graph/nodes?nodeType=concept').body.total, get('/graph/nodes?nodeType=concept').body.hiddenCount], [0, 2], 'hiddenCount counts only nodes that match the filters (not the package)');
  assert.strictEqual(get('/graph/search?q=&reviewState=all').body.error, 'bad-query', 'search still needs q');
  // detail (S8.05): a concept, a package, a structural edge, and a reviewed-clinical edge
  {
    const D = u => get(u).body, c2 = { ...c, edges: c.edges.concat([JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'docs', 'examples', 'edge-reviewed-clinical.json'), 'utf8'))]) };
    const g2 = createGraph(c2), get2 = u => handle(g2, c2, { snapshot: 's1', commit: 'abc' }, new URL(u, 'http://x'), { fromCommit: 'old', toCommit: 'abc', diff: { packages: [{ id: 'dm2', change: 'changed' }] } }).body;
    let d = D('/graph/detail?id=' + encodeURIComponent(A1C) + '&reviewState=all');
    assert.deepStrictEqual([d.kind, d.item.type, d.item.code, d.item.reviewState, d.hidden, d.history.build.commit, d.history.lastUpdate], ['node', 'concept', '4548-4', 'draft', false, 'abc', null], 'concept');
    assert.strictEqual(D('/graph/detail?id=' + encodeURIComponent(A1C)).hidden, true, 'reviewed view hides a draft concept');
    d = get2('/graph/detail?id=' + encodeURIComponent(MOD) + '&reviewState=all');
    assert.deepStrictEqual([d.item.type, d.item.key, d.history.lastUpdate.change, d.history.lastUpdate.fromCommit], ['disease-module', 'dm2', 'changed', 'old'], 'package with its last change');
    const se = c.edges.find(e => e.class === 'structural');
    d = D('/graph/detail?id=' + encodeURIComponent(se.id) + '&reviewState=all');
    assert.deepStrictEqual([d.kind, d.item.class, d.item.reviewState, d.item.fromNode.label !== undefined, Array.isArray(d.item.evidence)], ['edge', 'structural', 'draft', true, true], 'structural edge');
    d = get2('/graph/detail?id=' + encodeURIComponent(c2.edges[c2.edges.length - 1].id));
    assert.deepStrictEqual([d.hidden, d.item.class, d.item.reviewState, d.item.reviewedBy, d.item.evidence.length, d.item.toNode.id], [false, 'reviewed-clinical', 'reviewed', 'example-reviewer', 1, A1C], 'reviewed-clinical edge shows in the reviewed view with its reviewer and evidence');
    assert.strictEqual(get('/graph/detail?id=nope').status, 404); assert.strictEqual(get('/graph/detail').body.error, 'missing-id');
  }
  r = get('/graph/edges?reviewState=all');
  assert.deepStrictEqual([r.body.total, r.body.hiddenCount, r.body.byClass, r.body.items.map(x => x.class)], [2, 0, { proposed: 1, structural: 1 }, ['proposed', 'structural']]);
  assert.ok(r.body.items.every(x => x.reviewState && x.from.label && x.to.type), 'each edge has a review state and both ends');
  r = get('/graph/edges');
  assert.ok(r.body.total + r.body.hiddenCount === 2 && !r.body.items.some(x => x.class === 'proposed') && r.body.hiddenCount >= 1, 'reviewed view hides a proposed edge and counts it');
  assert.deepStrictEqual(get('/graph/edges?reviewState=all&edgeClass=proposed').body.items.map(x => [x.from.id, x.to.id]), [[DM2, A1C]]);
  assert.deepStrictEqual(get('/graph/edges?reviewState=all&edgeType=uses').body.items.map(x => x.class), ['structural']);
  assert.strictEqual(get('/graph/edges?reviewState=all&q=diabetes').body.total, 2, 'q matches an end label');
  assert.strictEqual(get('/graph/edges?reviewState=all&q=zzz').body.total, 0);
  assert.strictEqual(get('/graph/edges?reviewState=all&nodeType=disease-module').body.total, 1, 'nodeType matches either end');
  assert.strictEqual(get('/graph/edges?reviewState=all&limit=1').body.items.length, 1);
  assert.deepStrictEqual([get('/graph/edges?edgeClass=nope').body.error, get('/graph/edges?limit=0').body.error], ['bad-edge-class', 'bad-limit']);
  // neighbours
  r = get(`/graph/neighbours?id=${encodeURIComponent(A1C)}&reviewState=all`);
  assert.deepStrictEqual(r.body.items.map(x => x.edge.class).sort(), ['proposed', 'structural']);
  assert.ok(r.body.items.every(x => x.node && x.node.label && x.edge.reviewState), 'each item carries its node and the edge review state');
  r = get(`/graph/neighbours?id=${encodeURIComponent(A1C)}&reviewState=all&edgeClass=proposed`);
  assert.deepStrictEqual(r.body.items.map(x => x.id), [DM2]);
  assert.deepStrictEqual(get(`/graph/neighbours?id=${encodeURIComponent(A1C)}&reviewState=all&edgeType=uses`).body.items.map(x => x.id), [MOD]);
  r = get(`/graph/neighbours?id=${encodeURIComponent(A1C)}`);
  assert.ok(!r.body.items.some(x => x.edge.class === 'proposed') && r.body.hiddenCount >= 1, 'reviewed view hides a proposed edge and counts it');
  // path
  r = get(`/graph/path?from=${encodeURIComponent(MOD)}&to=${encodeURIComponent(DM2)}&reviewState=all`);
  assert.deepStrictEqual([r.body.found, r.body.nodes], [true, [MOD, A1C, DM2]]);
  r = get(`/graph/path?from=${encodeURIComponent(MOD)}&to=${encodeURIComponent(DM2)}`);
  assert.deepStrictEqual([r.body.found, r.body.items, r.body.nodes], [false, null, null], 'no path in the reviewed view');
  assert.strictEqual(get(`/graph/path?from=${encodeURIComponent(MOD)}&to=${encodeURIComponent(DM2)}&reviewState=all&edgeClass=structural`).body.found, false, 'edgeClass limits the path');
  // packages
  r = get('/graph/packages?reviewState=all');
  assert.deepStrictEqual([r.body.total, r.body.items[0].id, r.body.items[0].conceptCount, r.body.items[0].label, r.body.hiddenCount], [1, MOD, 1, 'Type 2 diabetes', 0]);
  assert.deepStrictEqual(get('/graph/packages?reviewState=all&nodeType=pathway').body.items, [], 'nodeType filters');
  r = get('/graph/packages');
  assert.deepStrictEqual([r.body.total, r.body.hiddenCount], [0, 1], 'an unreviewed package is hidden in the reviewed view and counted');
  r = get(`/graph/packages?id=${encodeURIComponent(MOD)}&reviewState=all`);
  assert.deepStrictEqual([r.body.package.id, r.body.concepts.map(x => [x.id, x.direct]), r.body.conceptTotal], [MOD, [[A1C, true]], 1]);
  assert.strictEqual(get(`/graph/packages?id=${encodeURIComponent(MOD)}`).body.package, null, 'hidden package: no details, said so');
  assert.deepStrictEqual([get(`/graph/packages?id=${encodeURIComponent(A1C)}`).status, get('/graph/packages?id=nope').status], [404, 404]);
  // changes
  const diff = { format: 'vcc-fhir/last-diff/1', fromCommit: 'a'.repeat(40), toCommit: 'b'.repeat(40), diff: { summary: { added: 1, removed: 0, changed: 1, unchanged: 5 }, packages: [{ key: 'pathway:z', type: 'pathway', id: 'z', change: 'added' }, { key: 'analytics-package:c', type: 'analytics-package', id: 'c', change: 'changed', changes: [] }] } };
  const chg = (url, d) => handle(g, c, null, new URL(url, 'http://x'), d === undefined ? diff : d);
  assert.deepStrictEqual([chg('/graph/changes').body.available, chg('/graph/changes').body.total, chg('/graph/changes').body.summary.unchanged, chg('/graph/changes').body.toCommit[0]], [true, 2, 5, 'b']);
  assert.deepStrictEqual(chg('/graph/changes?change=added').body.items.map(x => x.key), ['pathway:z']);
  assert.deepStrictEqual(chg('/graph/changes?type=analytics-package').body.items.map(x => x.key), ['analytics-package:c']);
  assert.deepStrictEqual([chg('/graph/changes', null).status, chg('/graph/changes', null).body.available, chg('/graph/changes', null).body.items], [200, false, []], 'no diff file is not an error');
  assert.deepStrictEqual([chg('/graph/changes?change=x').status, chg('/graph/changes?change=x').body.error], [400, 'bad-change']);
  assert.strictEqual(chg('/graph/changes?limit=1').body.items.length, 1);
  // errors
  const code = u => { const x = get(u); return [x.status, x.body.error]; };
  assert.deepStrictEqual(code('/graph/search'), [400, 'bad-query']);
  assert.deepStrictEqual(code('/graph/search?q=a&limit=0'), [400, 'bad-limit']);
  assert.deepStrictEqual(code('/graph/search?q=a&limit=201'), [400, 'bad-limit']);
  assert.deepStrictEqual(code('/graph/search?q=a&limit=x'), [400, 'bad-limit']);
  assert.deepStrictEqual(code('/graph/search?q=a&nodeType=nope'), [400, 'bad-node-type']);
  assert.deepStrictEqual(code('/graph/search?q=a&edgeClass=nope'), [400, 'bad-edge-class']);
  assert.deepStrictEqual(code('/graph/search?q=a&reviewState=x'), [400, 'bad-review-state']);
  assert.deepStrictEqual(code('/graph/neighbours'), [400, 'missing-id']);
  assert.deepStrictEqual(code('/graph/neighbours?id=nope'), [404, 'unknown-node']);
  assert.deepStrictEqual(code('/graph/path?from=nope&to=nope'), [404, 'unknown-node']);
  assert.deepStrictEqual(code(`/graph/path?from=${encodeURIComponent(A1C)}`), [400, 'missing-id']);
  console.log('src/server/explorer.js selftest: ok (status, search, neighbours, path, filters, limits, errors)');
}
