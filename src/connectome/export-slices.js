'use strict';
// VCC-FHIR slice export (S6.15b). Pure, deterministic: no files, no clock, no network.
//   exportSlice(connectome, encyclopedia, packageId)  -> { slice, reason, problems }
//     connectome    a built connectome (builder.js); encyclopedia  readEncyclopedia() (marketplace/encyclopedia.js)
//     slice         a sealed, validated connectome-slice/1, or null with reason: not-a-package, not-sliceable (a package type a slice cannot
//                   belong to), no-codes, no-element (it names no code an element is anchored on), no-relation, invalid
//     problems      what was left out and why (never silently)
// The package's elements are those whose anchor codes it names (structural edges). The slice holds the relations touching them, the
// `requires` of a pathway they reach, and the relations of a group they are in. Relations keep their review state and are copied unchanged.
// Only the highest version of an element or relation set is used. `requirements` is empty until packages declare data needs (S7.11).
// A form, pathway or other end has no encyclopedia entry: its node takes the relation's version and its id as name.
// A whole-number package version ("4") is written 4.0.0. The slice status is always "draft": exporting is not releasing.
// Self-test:  node src/connectome/export-slices.js --selftest

const { validateSlice, sliceChecksum, canonical, FORMAT } = require('./slice');

const TYPE_MAP = { 'disease-module': 'disease-module', pathway: 'pathway', profile: 'profile', analytic: 'analytics-package',
  'ccis-analytics-package': 'analytics-package', 'ccis-pathway': 'pathway' };
const SYSTEMS = ['http://snomed.info/sct', 'http://loinc.org', 'http://www.nlm.nih.gov/research/umls/rxnorm'];
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const newer = (a, b) => a.split('.').map(Number).reduce((r, n, i) => r || n - Number(b.split('.')[i]), 0) > 0;
const latest = list => {
  const by = new Map();
  for (const x of list) if (!by.has(x.id) || newer(x.version, by.get(x.id).version)) by.set(x.id, x);
  return [...by.values()].sort((a, b) => cmp(a.id, b.id));
};

function exportSlice(connectome, encyclopedia, packageId) {
  const problems = [];
  const none = reason => ({ slice: null, reason, problems });
  const pkg = connectome.nodes.find(n => n.id === packageId && n.kind === 'package');
  if (!pkg) return none('not-a-package');
  if (!Object.hasOwn(TYPE_MAP, pkg.packageType)) return none('not-sliceable');
  const named = new Set(connectome.edges.filter(e => e.class === 'structural' && e.from === packageId && !e.to.startsWith('package|')).map(e => e.to));
  if (!named.size) return none('no-codes');

  const elements = new Map(latest(encyclopedia.elements).map(e => [e.id, e]));
  const codesOf = e => ((e.anchor && e.anchor.codes) || []).filter(c => SYSTEMS.includes(c.system));
  const mine = new Set([...elements.values()].filter(e => codesOf(e).some(c => named.has(`${c.system}|${c.code}`))).map(e => e.id));
  if (!mine.size) return none('no-element');

  // relations by id; one id with two contents is reported and left out
  const byId = new Map();
  for (const set of latest(encyclopedia.relationSets)) for (const r of set.relations) {
    if (!byId.has(r.id)) byId.set(r.id, new Map());
    byId.get(r.id).set(canonical(r), r);
  }
  const all = [];
  for (const [id, forms] of byId) {
    if (forms.size > 1) problems.push(`relation ${id}: two different versions, left out`);
    else all.push([...forms.values()][0]);
  }
  const key = e => `${e.kind}:${e.id}`;
  const own = e => e.kind === 'element' && mine.has(e.id);
  const first = all.filter(r => own(r.from) || own(r.to));
  const pathways = new Set(first.flatMap(r => [r.from, r.to]).filter(e => e.kind === 'pathway').map(key));
  const groups = new Set(first.filter(r => r.relationType === 'memberOf' && own(r.from)).map(r => key(r.to)));
  const picked = all.filter(r => first.includes(r) || (r.relationType === 'requires' && pathways.has(key(r.from))) || groups.has(key(r.from)));
  const relations = picked.filter(r => {
    const lost = [r.from, r.to].find(e => e.kind === 'element' && !elements.has(e.id));
    if (lost) problems.push(`relation ${r.id}: element ${lost.id} is not in the encyclopedia, left out`);
    return !lost;
  }).sort((a, b) => cmp(a.id, b.id));
  if (!relations.length) return none('no-relation');

  const nodes = new Map();
  for (const r of relations) for (const e of [r.from, r.to]) {
    if (nodes.has(key(e))) continue;
    const el = e.kind === 'element' ? elements.get(e.id) : null;
    nodes.set(key(e), el ? { kind: 'element', id: el.id, version: el.version, name: el.name } : { kind: e.kind, id: e.id, version: e.version || r.version, name: e.id });
  }
  // one code for two elements cannot be matched: left out of both
  const sorted = [...nodes.keys()].sort(cmp).map(k => nodes.get(k));
  const inSlice = sorted.filter(n => n.kind === 'element').map(n => elements.get(n.id));
  const owners = new Map();
  for (const el of inSlice) for (const c of codesOf(el)) {
    const k = `${c.system}|${c.code}`;
    if (!owners.has(k)) owners.set(k, new Set());
    owners.get(k).add(el.id);
  }
  for (const [k, ids] of owners) if (ids.size > 1) problems.push(`code ${k}: given to ${[...ids].sort().join(' and ')}, left out`);
  const concepts = inSlice.map(el => {
    const seen = new Map();
    for (const c of codesOf(el)) {
      const k = `${c.system}|${c.code}`;
      if (owners.get(k).size === 1) seen.set(k, { system: c.system, code: c.code, version: String(c.version || 'unversioned') });
    }
    return { element: el.id, codes: [...seen.keys()].sort(cmp).map(k => seen.get(k)) };
  }).filter(c => c.codes.length);

  const version = /^\d+$/.test(pkg.version) ? `${pkg.version}.0.0` : pkg.version;
  const slice = { format: FORMAT, id: `${pkg.packageType}.${pkg.key}.slice`, version, status: 'draft',
    package: { id: pkg.key, type: TYPE_MAP[pkg.packageType], version }, nodes: sorted, relations, concepts, requirements: [] };
  slice.checksum = sliceChecksum(slice);
  const v = validateSlice(slice);
  if (!v.ok) { problems.push(...v.errors); return none('invalid'); }
  return { slice, reason: null, problems };
}

module.exports = { exportSlice };

if (require.main === module && process.argv.includes('--selftest')) {
  const assert = require('assert');
  const fs = require('fs');
  const path = require('path');
  const SCT = 'http://snomed.info/sct', LOINC = 'http://loinc.org';
  const el = (id, system, code, version = '0.1.0') => ({ id, version, name: id, anchor: { codes: [{ system, code, version: 'demo-1' }] } });
  const rel = (id, relationType, from, to) => ({ id, relationType, from, to, rationale: 'Synthetic.', source: 'authored', reviewStatus: 'draft', version: '0.1.0' });
  const E = id => ({ kind: 'element', id }), P = { kind: 'pathway', id: 'fever.chart' };
  const enc = {
    elements: [el('core.fever', SCT, '386661006'), el('core.temp', LOINC, '8310-5'), el('core.other', LOINC, '1-1')],
    relationSets: [{ id: 'core.r', version: '0.1.0', relations: [
      rel('fever-signals-chart', 'signals', E('core.fever'), P), rel('chart-requires-temp', 'requires', P, E('core.temp')),
      rel('other-measured', 'measuredBy', E('core.other'), { kind: 'form', id: 'other' })] }],
  };
  const pkg = (key, packageType, version = '0.1.0') => ({ id: `package|${packageType}|${key}`, kind: 'package', packageType, key, version });
  const connectome = {
    nodes: [pkg('fever', 'disease-module'), pkg('count', 'analytic', '4'), pkg('empty', 'profile'), pkg('unknown', 'profile'), pkg('thing', 'ccis-element')],
    edges: [['disease-module|fever', `${SCT}|386661006`], ['analytic|count', `${SCT}|386661006`], ['profile|unknown', `${LOINC}|9-9`]]
      .map(([p, to]) => ({ class: 'structural', from: `package|${p}`, to })),
  };
  const get = (id, c = connectome, e = enc) => exportSlice(c, e, `package|${id}`);

  const a = get('disease-module|fever').slice;
  assert.deepStrictEqual(validateSlice(a).errors, []);
  assert.deepStrictEqual(a.relations.map(r => r.id), ['chart-requires-temp', 'fever-signals-chart'], 'the pathway brings its requires; unrelated relations stay out');
  assert.deepStrictEqual(a.concepts.map(c => c.element), ['core.fever', 'core.temp']);
  assert.ok(a.relations.every(r => r.reviewStatus === 'draft') && a.status === 'draft' && a.requirements.length === 0);
  // same input, in another order: same checksum
  const shuffled = { elements: [...enc.elements].reverse(), relationSets: [{ ...enc.relationSets[0], relations: [...enc.relationSets[0].relations].reverse() }] };
  assert.strictEqual(get('disease-module|fever', { nodes: [...connectome.nodes].reverse(), edges: [...connectome.edges].reverse() }, shuffled).slice.checksum, a.checksum);
  const c = get('analytic|count').slice;
  assert.deepStrictEqual([c.package, c.version], [{ id: 'count', type: 'analytics-package', version: '4.0.0' }, '4.0.0']);
  assert.deepStrictEqual(['profile|empty', 'profile|unknown', 'ccis-element|thing', 'profile|nope'].map(id => get(id).reason), ['no-codes', 'no-element', 'not-sliceable', 'not-a-package']);
  // two versions of one relation: left out and reported
  const two = { ...enc, relationSets: [...enc.relationSets, { id: 'core.s', version: '0.1.0', relations: [{ ...enc.relationSets[0].relations[0], rationale: 'Other.' }] }] };
  const t = get('disease-module|fever', connectome, two);
  assert.deepStrictEqual([t.reason, t.problems.length], ['no-relation', 1]);

  const real = [process.env.VCC_MARKETPLACE_DIR, path.join(__dirname, '..', '..', '..', 'Vibe-Rounds---Marketplace')]
    .filter(Boolean).find(d => fs.existsSync(path.join(d, 'encyclopedia', 'index.json')));
  if (!real) { console.log('export-slices.js selftest: ok (mini); real clone NOT FOUND, skipped (set VCC_MARKETPLACE_DIR)'); }
  else (async () => {
    const { loadMarketplace } = require('../marketplace/reader');
    const { readEncyclopedia } = require('../marketplace/encyclopedia');
    const { buildConnectome } = require('./builder');
    const built = buildConnectome(await loadMarketplace(real), { marketplaceCommit: 'c'.repeat(40) }).connectome;
    const r = readEncyclopedia(real);
    const run = () => built.nodes.filter(n => n.kind === 'package').map(n => exportSlice(built, r, n.id));
    const out = run(), made = out.filter(x => x.slice);
    assert.ok(made.length > 0 && !out.some(x => x.reason === 'invalid'), JSON.stringify(out.find(x => x.reason === 'invalid')));
    assert.deepStrictEqual(run().filter(x => x.slice).map(x => x.slice.checksum), made.map(x => x.slice.checksum));
    const why = {}; for (const x of out) if (!x.slice) why[x.reason] = (why[x.reason] || 0) + 1;
    console.log(`export-slices.js selftest: ok (mini; real clone ${made.length} slices of ${out.length} packages: ${made.map(x => x.slice.package.type + ' ' + x.slice.package.id).join(', ')}; none: ${JSON.stringify(why)}; ${out.reduce((n, x) => n + x.problems.length, 0)} problems)`);
  })().catch(e => { console.error(e); process.exit(1); });
}
