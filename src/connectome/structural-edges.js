'use strict';
// VCC-FHIR structural edge generator (T-043). Pure, deterministic, read-only. No dependencies.
//   buildStructuralEdges(mp, { marketplaceCommit, repo? }) -> { format, edges, stats, problems }
//     mp = a VERIFIED Marketplace from reader.js loadMarketplace()
//     edges     structural edges (vcc-fhir/edge/1), sorted by id, each validated with schema.js validateEdge
//     stats     counts by kind
//     problems  anything that stopped an edge being made (extractor problems are passed through); an edge is never made from a doubtful source
// Two kinds of edge, both class "structural", status "derived", origin "marketplace-package" (V-023):
//   package -> concept   from extractConcepts().uses
//        role drill-code (case analytic, named by a case profile's drillCodes)  -> type "reports-on"
//        every other role (module condition / lab / drug-class / monitoring / complication / threshold) -> type "uses"
//        the role(s) are written in context.note; roles that share a package, concept and source are merged into one edge
//   package -> package   from extractConcepts().links and extractCcis().links
//        type "uses"; the link kind (step, template, includes, module, element, analytic, group, member, input, includes-pathway)
//        is written in context.note, with optional / requirement / fields / target versions when the Marketplace says so
// Honest attribution (no finer than the metadata):
//   - cohort analytics get NO analytic -> concept edge; they link to their disease module only, and the module links to the concepts
//   - CCIS local / demo field codes create no concept nodes (V-020), so CCIS packages have package -> package edges only
//   - the edge's provenance points at the file the statement was READ from: the module file for module roles, the case PROFILE file
//     for drill codes (the analytic itself has no file), the owning package's file for every link
// Edge ids are readable and deterministic; there are no timestamps, so the same Marketplace gives byte-identical output.
// A structural edge says "this package refers to this concept / package". It never claims a clinical relationship (PLAN section 3).
// Self-test:  node src/connectome/structural-edges.js --selftest   (set VCC_MARKETPLACE_DIR to also check a real clone)

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const S = require('./schema');
const { extractConcepts } = require('../marketplace/concepts');
const { extractCcis } = require('../marketplace/ccis');
const { buildPackageNodes } = require('../marketplace/package-nodes');

const FORMAT = 'vcc-fhir/structural-edges/1';
const CREATED_BY = 'vcc-fhir/structural-edges';
const NOTE_MAX = 500;
const byStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const uniqSorted = arr => [...new Set(arr)].sort(byStr);
const edgeId = (type, from, to, tag) => ['edge', 'structural', type, from, to, tag].join('|');

function buildStructuralEdges(mp, opts) {
  const o = opts || {};
  const pn = buildPackageNodes(mp, { marketplaceCommit: o.marketplaceCommit, repo: o.repo });   // throws when the commit is missing or malformed
  const concepts = extractConcepts(mp), ccis = extractCcis(mp);
  const problems = pn.problems.slice();                                                       // extractor problems already pass through package-nodes
  const problem = (where, message) => problems.push({ where, message });

  const nodeById = new Map(pn.nodes.map(n => [n.id, n]));
  const conceptIds = new Set(concepts.concepts.map(c => c.id));
  const edges = [], seen = new Set();
  const stats = { edges: 0, packageToConcept: 0, packageToPackage: 0, byType: {}, byLink: {} };

  // the package node whose file a "via" refers to ("profile:<key>" or "module:<key>"); anything else: the edge's own from-node
  const viaNode = (via, fromNode) => {
    const m = /^(profile|module):(.+)$/.exec(via || '');
    if (!m) return fromNode;
    const type = m[1] === 'profile' ? 'profile' : 'disease-module';
    const p = concepts.packages.find(x => x.type === type && x.sourceId === m[2]);
    return (p && nodeById.get(p.id)) || null;
  };

  const add = (where, e) => {
    const v = S.validateEdge(e);
    if (!v.ok) return problem(where, 'edge is not valid: ' + v.errors.map(x => `${x.code} ${x.path}`).join('; '));
    if (seen.has(e.id)) return problem(where, `duplicate edge id ${e.id}`);
    seen.add(e.id); edges.push(e);
    return true;
  };
  const build = (type, from, to, tag, note, src, sourceLabel) => {
    const e = {
      id: edgeId(type, from, to, tag), type, class: 'structural', from, to,
      context: { note },
      evidence: [{ type: 'marketplace-package', ref: src.source.path }],
      provenance: Object.assign({ origin: 'marketplace-package', source: sourceLabel, sourceSha256: src.source.sha256 }, src.version == null ? {} : { sourceVersion: src.version }),
      status: 'derived', version: 1, createdBy: CREATED_BY
    };
    return e;
  };

  // ---- package -> concept (uses) ----
  const groups = new Map();   // from|to|via -> { from, to, via, roles:Set, details:Set }
  for (const u of concepts.uses) {
    const k = [u.package, u.concept, u.via].join('\u0000');
    if (!groups.has(k)) groups.set(k, { from: u.package, to: u.concept, via: u.via, roles: new Set(), details: new Set() });
    const g = groups.get(k); g.roles.add(u.role); if (u.detail) g.details.add(u.detail);
  }
  for (const g of [...groups.values()].sort((a, b) => byStr(a.from + a.to + a.via, b.from + b.to + b.via))) {
    const where = `${g.from} -> ${g.to}`;
    const fromNode = nodeById.get(g.from);
    if (!fromNode) { problem(where, `edge not made: package ${g.from} has no valid package node`); continue; }
    if (!conceptIds.has(g.to)) { problem(where, `edge not made: ${g.to} is not an extracted concept`); continue; }
    const src = viaNode(g.via, fromNode);
    if (!src) { problem(where, `edge not made: cannot find the file behind "${g.via}"`); continue; }
    const roles = uniqSorted([...g.roles]);
    const type = roles.every(r => r === 'drill-code') ? 'reports-on' : 'uses';
    if (roles.some(r => r === 'drill-code') && type !== 'reports-on') { problem(where, `edge not made: roles ${roles.join(', ')} mix a drill code with other roles`); continue; }
    const note = `role: ${roles.join(', ')}` + (g.details.size ? `; detail: ${uniqSorted([...g.details]).join(', ')}` : '');
    if (note.length > NOTE_MAX) { problem(where, `edge not made: note is longer than ${NOTE_MAX}`); continue; }
    const e = build(type, g.from, g.to, g.via, note, src, `${src.source.path} (${g.via})`);
    if (add(where, e)) { stats.packageToConcept++; stats.byType[type] = (stats.byType[type] || 0) + 1; }
  }

  // ---- package -> package (uses, link kind in the note) ----
  const lg = new Map();   // from|to|kind -> { from, to, kind, optional, requirements:Set, fields:Set, versions:Set }
  for (const l of concepts.links.concat(ccis.links)) {
    const k = [l.from, l.to, l.kind].join('\u0000');
    if (!lg.has(k)) lg.set(k, { from: l.from, to: l.to, kind: l.kind, optional: false, requirements: new Set(), fields: new Set(), versions: new Set() });
    const g = lg.get(k);
    if (l.optional) g.optional = true;
    if (l.requirement != null) g.requirements.add(typeof l.requirement === 'string' ? l.requirement : JSON.stringify(l.requirement));
    for (const f of l.fields || []) g.fields.add(f);
    if (l.version != null) g.versions.add(String(l.version));
  }
  for (const g of [...lg.values()].sort((a, b) => byStr(a.from + a.kind + a.to, b.from + b.kind + b.to))) {
    const where = `${g.from} -> ${g.to}`;
    const fromNode = nodeById.get(g.from);
    if (!fromNode) { problem(where, `edge not made: package ${g.from} has no valid package node`); continue; }
    if (!nodeById.has(g.to)) { problem(where, `edge not made: package ${g.to} has no valid package node`); continue; }
    const parts = [`link: ${g.kind}`];
    if (g.optional) parts.push('optional');
    if (g.requirements.size) parts.push(`requirement: ${uniqSorted([...g.requirements]).join(', ')}`);
    if (g.fields.size) parts.push(`fields: ${uniqSorted([...g.fields]).join(', ')}`);
    if (g.versions.size) parts.push(`target version${g.versions.size > 1 ? 's' : ''}: ${uniqSorted([...g.versions]).join(', ')}`);
    const note = parts.join('; ');
    if (note.length > NOTE_MAX) { problem(where, `edge not made: note is longer than ${NOTE_MAX}`); continue; }
    const e = build('uses', g.from, g.to, 'link:' + g.kind, note, fromNode, fromNode.source.path);
    if (add(where, e)) { stats.packageToPackage++; stats.byType.uses = (stats.byType.uses || 0) + 1; stats.byLink[g.kind] = (stats.byLink[g.kind] || 0) + 1; }
  }

  edges.sort((a, b) => byStr(a.id, b.id));
  problems.sort((a, b) => byStr(a.where + a.message, b.where + b.message));
  stats.edges = edges.length;
  const sortObj = x => Object.fromEntries(Object.keys(x).sort(byStr).map(k => [k, x[k]]));
  stats.byType = sortObj(stats.byType); stats.byLink = sortObj(stats.byLink);
  return { format: FORMAT, edges, stats, problems };
}

module.exports = { buildStructuralEdges, FORMAT, CREATED_BY };

module.exports.selftest = async function selftest() {
  const assert = require('assert');
  const clone = x => JSON.parse(JSON.stringify(x));
  const sha = b => crypto.createHash('sha256').update(b).digest('hex');
  const COMMIT = 'c'.repeat(40);
  const MANIFEST = 'fhir/manifest.json';
  const P = (t, k) => S.packageId(t, k);

  // ---- mini Marketplace (in memory) ----
  // module mA: condition + lab 4548-4 + threshold 4548-4 (same code, same source -> ONE merged edge), includes mB (HTN)
  // pathways pw1 (steps a-one, a-two optional) and pw2 (step a-one); profiles pr1 -> pw1 and pr2 -> pw2 both name drill code 4548-4 for a-one
  // case analytic a-two has no drill code; cohort analytic m_a_overview belongs to module mA
  const fhir = {
    'fhir/cohort/modules/mA.json': { key: 'mA', title: 'Module A', version: '0.1.0', status: 'demo', condition: { codes: [{ system: 'SNOMED', code: '44054006' }] },
      labs: [{ name: 'hba1c', loinc: '4548-4' }], thresholds: { hba1cTarget: { loinc: '4548-4' } }, includes: ['mB'] },
    'fhir/cohort/modules/mB.json': { key: 'mB', title: 'Module B', version: '0.1.0', status: 'demo', condition: { codes: [{ system: 'SNOMED', code: '38341003' }] } },
    'fhir/case/pathways/pw1.json': { key: 'pw1', title: 'PW1', status: 'starter', appliesWhen: { conditions: ['dm2'] }, steps: [{ analytic: 'a-one' }, { analytic: 'a-two', optional: true }] },
    'fhir/case/pathways/pw2.json': { key: 'pw2', title: 'PW2', status: 'starter', appliesWhen: { conditions: ['htn'] }, steps: [{ analytic: 'a-one' }] },
    'fhir/case/profiles/pr1.json': { key: 'pr1', title: 'PR1', template: 'pw1', drillCodes: [{ analytic: 'a-one', system: 'LOINC', code: '4548-4', source: 'terminology:loinc' }] },
    'fhir/case/profiles/pr2.json': { key: 'pr2', title: 'PR2', template: 'pw2', drillCodes: [{ analytic: 'a-one', system: 'LOINC', code: '4548-4', source: 'terminology:loinc' }] }
  };
  const manifest = {
    format: 'vibe-market-fhir/1', sources: {},
    files: [
      { path: 'fhir/cohort/modules/mA.json', role: 'disease-module' }, { path: 'fhir/cohort/modules/mB.json', role: 'disease-module' },
      { path: 'fhir/case/pathways/pw1.json', role: 'template' }, { path: 'fhir/case/pathways/pw2.json', role: 'template' },
      { path: 'fhir/case/profiles/pr1.json', role: 'profile' }, { path: 'fhir/case/profiles/pr2.json', role: 'profile' }],
    case: { pathways: [], analytics: [{ id: 'a-one', title: 'One', version: '2', usedBy: ['pw1', 'pw2'] }, { id: 'a-two', title: 'Two', version: '1', usedBy: ['pw1'] }] },
    cohort: { modules: [], analytics: [{ id: 'm_a_overview', title: 'A overview', module: 'mA' }] }
  };
  const arts = {
    'el.a@0.1.0': { manifest: { name: 'Element A' }, fields: [{ key: 'h', type: 'quantity', concept: { code: 'h', codeSystem: { id: 'local', version: '0.1.0' }, display: 'h', mapping: { status: 'mapped' } } }, { key: 'w', type: 'quantity', concept: { code: 'w', codeSystem: { id: 'local', version: '0.1.0' }, display: 'w' } }] },
    'an.one@0.1.0': { manifest: { name: 'An one', references: [{ id: 'el.a', type: 'contextual-element', version: '0.1.0' }] }, inputs: [{ key: 'h', element: 'el.a', field: 'h', type: 'quantity' }, { key: 'w', element: 'el.a', field: 'w', type: 'quantity' }] }
  };
  const artBytes = p => { const m = /^artefacts\/(.+)\/(\d+\.\d+\.\d+)\.json$/.exec(p); const k = m && `${m[1]}@${m[2]}`; if (!k || !(k in arts)) throw new Error('not in mini: ' + p); return Buffer.from(JSON.stringify(arts[k])); };
  const mkEntry = (id, type, version, references) => { const p = `artefacts/${id}/${version}.json`; return { id, type, version, status: 'draft', path: p, checksum: 'sha256:' + sha(artBytes(p)), references: references || [] }; };
  const entries = [mkEntry('el.a', 'contextual-element', '0.1.0'), mkEntry('an.one', 'analytics-package', '0.1.0', [{ id: 'el.a', type: 'contextual-element', version: '0.1.0' }])];
  const mkMp = over => Object.assign({
    manifest: clone(manifest), entries: () => clone(entries),
    readFhirJson: p => { if (!(p in fhir)) throw new Error('not in mini: ' + p); return clone(fhir[p]); },
    readJson: p => JSON.parse(artBytes(p)), readFile: artBytes,
    sha256: p => (p === MANIFEST ? sha(JSON.stringify(manifest)) : p in fhir ? sha(JSON.stringify(fhir[p])) : sha(artBytes(p)))
  }, over || {});
  const fileSha = p => sha(JSON.stringify(fhir[p]));

  const r = buildStructuralEdges(mkMp(), { marketplaceCommit: COMMIT });
  assert.deepStrictEqual(r.problems, []);
  const E = id => r.edges.find(e => e.id === id);
  const LOINC = S.SYSTEMS.loinc + '|4548-4', DM2 = S.SYSTEMS.snomed + '|44054006';

  // every edge validates, is structural / derived, and uses only the two structural types we claim (never a clinical type)
  assert.ok(r.edges.length > 0);
  for (const e of r.edges) {
    assert.ok(S.validateEdge(e).ok, e.id);
    assert.strictEqual(e.class, 'structural'); assert.strictEqual(e.status, 'derived'); assert.strictEqual(e.provenance.origin, 'marketplace-package');
    assert.ok(['uses', 'reports-on'].includes(e.type), e.id); assert.ok(!('reviewedBy' in e));
  }
  assert.deepStrictEqual(r.edges.map(e => e.id), r.edges.map(e => e.id).slice().sort(byStr));

  // module -> concept: condition, and lab + threshold on the same code merge into ONE edge with both roles
  const modA = P('disease-module', 'ma');
  const eCond = E(`edge|structural|uses|${modA}|${DM2}|module:mA`);
  assert.ok(eCond && eCond.context.note === 'role: condition');
  assert.strictEqual(eCond.provenance.source, 'fhir/cohort/modules/mA.json (module:mA)');
  assert.strictEqual(eCond.provenance.sourceSha256, fileSha('fhir/cohort/modules/mA.json'));
  assert.strictEqual(eCond.provenance.sourceVersion, '0.1.0');
  const eLab = E(`edge|structural|uses|${modA}|${LOINC}|module:mA`);
  assert.strictEqual(eLab.context.note, 'role: lab, threshold');
  assert.strictEqual(r.edges.filter(e => e.from === modA && e.to === LOINC).length, 1);

  // case analytic -> concept: "reports-on", one edge per profile, provenance = that PROFILE file (the analytic has no file)
  const aOne = P('analytic', 'case-a-one');
  const e1 = E(`edge|structural|reports-on|${aOne}|${LOINC}|profile:pr1`), e2 = E(`edge|structural|reports-on|${aOne}|${LOINC}|profile:pr2`);
  assert.ok(e1 && e2);
  assert.strictEqual(e1.provenance.source, 'fhir/case/profiles/pr1.json (profile:pr1)');
  assert.strictEqual(e2.provenance.sourceSha256, fileSha('fhir/case/profiles/pr2.json'));
  assert.strictEqual(e1.context.note, 'role: drill-code; detail: terminology:loinc');
  assert.ok(!r.edges.some(e => e.from === P('analytic', 'case-a-two') && e.to.startsWith('http')));   // no drill code -> no concept edge (no guessing)

  // cohort analytic: module-level only. A package -> package edge to its module, and NO edge to any concept
  const coh = P('analytic', 'cohort-m-a-overview');
  assert.ok(E(`edge|structural|uses|${coh}|${modA}|link:module`));
  assert.ok(!r.edges.some(e => e.from === coh && e.to.startsWith('http')));
  assert.strictEqual(E(`edge|structural|uses|${coh}|${modA}|link:module`).provenance.source, MANIFEST);   // read from the manifest catalogue (V-021)

  // package -> package links: kind in the note, optional kept, provenance = the owning package's file
  assert.strictEqual(E(`edge|structural|uses|${modA}|${P('disease-module', 'mb')}|link:includes`).context.note, 'link: includes');
  assert.strictEqual(E(`edge|structural|uses|${P('pathway', 'pw1')}|${P('analytic', 'case-a-two')}|link:step`).context.note, 'link: step; optional');
  assert.strictEqual(E(`edge|structural|uses|${P('pathway', 'pw1')}|${aOne}|link:step`).context.note, 'link: step');
  assert.strictEqual(E(`edge|structural|uses|${P('profile', 'pr1')}|${P('pathway', 'pw1')}|link:template`).provenance.source, 'fhir/case/profiles/pr1.json');
  const el = P('ccis-element', 'el.a'), an = P('ccis-analytics-package', 'an.one');
  assert.strictEqual(E(`edge|structural|uses|${an}|${el}|link:input`).context.note, 'link: input; fields: h, w; target version: 0.1.0');
  assert.strictEqual(E(`edge|structural|uses|${an}|${el}|link:input`).provenance.source, 'artefacts/an.one/0.1.0.json');
  assert.ok(!r.edges.some(e => (e.from === el || e.from === an) && e.to.startsWith('http')));            // CCIS local codes make no concept edges (V-020)

  // stats add up
  assert.strictEqual(r.stats.edges, r.edges.length);
  assert.strictEqual(r.stats.packageToConcept + r.stats.packageToPackage, r.edges.length);
  assert.strictEqual(r.stats.byType.uses + r.stats.byType['reports-on'], r.edges.length);
  assert.strictEqual(r.stats.byLink.step, 3);

  // the edges drop into a valid draft connectome (package nodes + concept stubs, as the builder T-050 will make them)
  const pkgNodes = buildPackageNodes(mkMp(), { marketplaceCommit: COMMIT }).nodes;
  const stubs = ids => ids.map(id => { const [system, code] = id.split('|'); return { id, kind: 'concept', system, code, display: code, version: 'unpinned', status: 'unverified' }; });
  const conceptTargets = uniqSorted(r.edges.filter(e => e.to.startsWith('http')).map(e => e.to));
  const cn = { format: S.FORMATS.connectome, id: 'mini', version: '0.0.1', status: 'draft', nodes: pkgNodes.concat(stubs(conceptTargets)), edges: r.edges, sources: [], checksum: null };
  assert.deepStrictEqual(S.validateConnectome(cn).errors, []);

  // deterministic: same input -> identical bytes, also when the input order changes
  assert.strictEqual(JSON.stringify(buildStructuralEdges(mkMp(), { marketplaceCommit: COMMIT })), JSON.stringify(r));
  const shuffled = clone(manifest); shuffled.files.reverse();
  assert.strictEqual(JSON.stringify(buildStructuralEdges(mkMp({ manifest: shuffled, entries: () => clone(entries).reverse() }), { marketplaceCommit: COMMIT }).edges), JSON.stringify(r.edges));
  // the commit changes nothing in the edges (it lives on the package nodes)
  assert.strictEqual(JSON.stringify(buildStructuralEdges(mkMp(), { marketplaceCommit: 'd'.repeat(40) }).edges), JSON.stringify(r.edges));

  // bad inputs
  for (const bad of [undefined, '', 'abc', 'C'.repeat(40), 123]) assert.throws(() => buildStructuralEdges(mkMp(), { marketplaceCommit: bad }), /marketplaceCommit is required/);
  assert.throws(() => buildStructuralEdges(mkMp()), /marketplaceCommit is required/);
  // a package whose file cannot be verified has no node: no edge touches it, and the reason is reported
  const base = mkMp(), baseSha = base.sha256;
  const rn = buildStructuralEdges(Object.assign(base, { sha256: p => { if (p === 'fhir/case/pathways/pw1.json') throw new Error('not verified'); return baseSha(p); } }), { marketplaceCommit: COMMIT });
  assert.ok(!rn.edges.some(e => e.from === P('pathway', 'pw1') || e.to === P('pathway', 'pw1')));
  assert.ok(rn.problems.some(p => /pw1/.test(p.where + p.message)));
  assert.ok(rn.problems.some(p => /edge not made/.test(p.message)));
  // a note that is too long is refused, not cut (a cut note would state something the Marketplace did not say)
  const longFhir = clone(fhir);
  longFhir['fhir/case/profiles/pr1.json'].drillCodes[0].source = 'terminology:' + 'y'.repeat(NOTE_MAX);
  const rl = buildStructuralEdges(Object.assign(mkMp(), { readFhirJson: p => clone(longFhir[p]) }), { marketplaceCommit: COMMIT });
  assert.ok(!rl.edges.some(e => e.id.endsWith('|profile:pr1')) && rl.problems.some(p => /note is longer/.test(p.message)));
  // a drill code naming an analytic that is not in the Marketplace is reported by the extractor and makes no edge
  const badFhir = clone(fhir); badFhir['fhir/case/profiles/pr1.json'].drillCodes[0].analytic = 'ghost';
  const rg = buildStructuralEdges(Object.assign(mkMp(), { readFhirJson: p => clone(badFhir[p]) }), { marketplaceCommit: COMMIT });
  assert.ok(rg.problems.some(p => /ghost/.test(p.message)) && !rg.edges.some(e => /ghost/.test(e.id)));

  // ---- the real clone (plan check: same input -> byte-identical output) ----
  const { loadMarketplace } = require('../marketplace/reader');
  const { readCloneCommit } = require('../marketplace/package-nodes');
  const candidates = [process.env.VCC_MARKETPLACE_DIR, path.join(__dirname, '..', '..', '..', 'Vibe-Rounds---Marketplace'), path.join(__dirname, '..', '..', 'cache', 'Vibe-Rounds---Marketplace')].filter(Boolean);
  const realDir = candidates.find(d => fs.existsSync(path.join(d, 'fhir', 'manifest.json')));
  let note;
  if (realDir) {
    const mp = await loadMarketplace(realDir);
    let commit; try { commit = readCloneCommit(realDir); } catch (e) { commit = null; }
    const opt = { marketplaceCommit: commit || COMMIT };
    const rr = buildStructuralEdges(mp, opt);
    assert.deepStrictEqual(rr.problems, [], 'real Marketplace: ' + JSON.stringify(rr.problems));
    assert.strictEqual(JSON.stringify(buildStructuralEdges(mp, opt)), JSON.stringify(rr), 'real Marketplace: output is not byte-identical');
    const concepts = extractConcepts(mp), ccis = extractCcis(mp);
    const nodes = buildPackageNodes(mp, opt).nodes;
    // every edge validates; no edge is clinical
    for (const e of rr.edges) { assert.ok(S.validateEdge(e).ok, e.id); assert.strictEqual(e.class, 'structural'); }
    // nothing lost: every (package, concept, source) use and every package link of the extractors is on an edge
    const useKeys = new Set(concepts.uses.map(u => [u.package, u.concept, u.via].join('\u0000')));
    assert.strictEqual(rr.stats.packageToConcept, useKeys.size);
    const linkKeys = new Set(concepts.links.concat(ccis.links).map(l => [l.from, l.to, l.kind].join('\u0000')));
    assert.strictEqual(rr.stats.packageToPackage, linkKeys.size);
    // every concept the extractor found is reached by at least one edge; every package node touches at least one edge
    const reached = new Set(rr.edges.map(e => e.to));
    for (const c of concepts.concepts) assert.ok(reached.has(c.id), 'concept without an edge: ' + c.id);
    const touched = new Set(rr.edges.flatMap(e => [e.from, e.to]));
    const isolated = nodes.filter(n => !touched.has(n.id)).map(n => n.id);
    // the whole thing is a valid draft connectome
    const cnodes = nodes.concat(concepts.concepts.map(c => ({ id: c.id, kind: 'concept', system: c.system, code: c.code, display: (c.labels[0] || c.code).slice(0, 300), version: 'unpinned', status: 'unverified' })));
    const real = { format: S.FORMATS.connectome, id: 'real', version: '0.0.1', status: 'draft', nodes: cnodes, edges: rr.edges, sources: [], checksum: null };
    assert.deepStrictEqual(S.validateConnectome(real).errors, [], 'real Marketplace: connectome is not valid');
    // honesty: no cohort analytic, no CCIS package has a concept edge
    assert.ok(!rr.edges.some(e => /^package\|analytic\|cohort-/.test(e.from) && !e.to.startsWith('package|')));
    assert.ok(!rr.edges.some(e => /^package\|ccis-/.test(e.from) && !e.to.startsWith('package|')));
    note = `real clone: ${rr.stats.edges} edges (${rr.stats.packageToConcept} package->concept, ${rr.stats.packageToPackage} package->package), byte-identical on re-run, valid draft connectome (${cnodes.length} nodes), ${isolated.length} package node(s) with no edge`;
  } else {
    note = 'real clone NOT FOUND, skipped (set VCC_MARKETPLACE_DIR)';
  }
  console.log(`structural-edges.js selftest: ok (mini Marketplace, merge, provenance, determinism, bad inputs). ${note}`);
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest().catch(e => { console.error(e); process.exit(1); });
