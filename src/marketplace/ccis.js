'use strict';
// VCC-FHIR CCIS artefact scanner (T-041b). Pure, deterministic, read-only. No dependencies.
//   extractCcis(mp)  -> result     mp = a VERIFIED Marketplace from reader.js loadMarketplace()
//   renderCcisSection(result, mp) -> markdown lines (added to docs/MARKETPLACE-CONCEPT-COVERAGE.md)
// Scans index.json entries of the CCIS market (pathways, contextual elements, element groups, analytics packages):
//   - one package node per artefact id (latest version; older versions listed in otherVersions)
//   - links between them, from the index "references" (exact versions), cross-checked with the artefact's own manifest
//   - the codes that elements carry on their fields (field.binding or field.concept) and which analytics read them
// CCIS elements here use LOCAL / DEMO code systems only, so they create NO concept nodes: they are reported as gaps until a
// versioned CCIS -> standard-code mapping exists (T-084). A field whose code system IS a standard one is returned in standardCodes.
// Records what the Marketplace says; it never infers a clinical relationship.
// Self-test:  node src/marketplace/ccis.js --selftest   (set VCC_MARKETPLACE_DIR to also check a real clone)

const fs = require('fs');
const path = require('path');
const S = require('../connectome/schema');

const FORMAT = 'vcc-fhir/marketplace-ccis/1';
const TYPE_MAP = { 'pathway': 'ccis-pathway', 'contextual-element': 'ccis-element', 'element-group': 'ccis-element-group', 'analytics-package': 'ccis-analytics-package' };
const LINK_KIND = {
  'pathway>contextual-element': 'element', 'pathway>analytics-package': 'analytic', 'pathway>element-group': 'group', 'pathway>pathway': 'includes-pathway',
  'element-group>contextual-element': 'member', 'analytics-package>contextual-element': 'input'
};
// code-system ids (lowercase) that mean a real standard terminology
const STANDARD_IDS = { 'loinc': S.SYSTEMS.loinc, 'snomed': S.SYSTEMS.snomed, 'snomed-ct': S.SYSTEMS.snomed, 'sct': S.SYSTEMS.snomed, 'icd10': S.SYSTEMS.icd10, 'icd-10': S.SYSTEMS.icd10, 'rxnorm': S.SYSTEMS.rxnorm };
for (const u of Object.values(S.SYSTEMS)) STANDARD_IDS[u.toLowerCase()] = u;

const isObj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const byStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const uniqSorted = arr => [...new Set(arr)].sort(byStr);
const semver = v => String(v).split('.').map(n => parseInt(n, 10) || 0);
const cmpVer = (a, b) => { const x = semver(a), y = semver(b); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0); return 0; };

function extractCcis(mp) {
  const problems = [], gaps = [], notes = [], links = [], localUses = [], standardCodes = [], localCodes = [], uncodedFields = [];
  const problem = (where, message) => problems.push({ where, message });
  const entries = mp.entries();

  // ---- group entries by id; node = latest version ----
  const byId = new Map();
  for (const e of entries) {
    if (!isObj(e) || typeof e.id !== 'string' || !TYPE_MAP[e.type]) { problem(String(e && e.path), `index entry has unknown type "${e && e.type}"`); continue; }
    if (!/^[a-z0-9][a-z0-9.-]*$/.test(e.id)) { problem(e.path, `id "${e.id}" is not a valid package key`); continue; }
    if (!byId.has(e.id)) byId.set(e.id, []);
    byId.get(e.id).push(e);
  }
  const nodes = new Map(); // id -> { pkgId, entry, others, type }
  for (const [id, list] of [...byId].sort((a, b) => byStr(a[0], b[0]))) {
    if (new Set(list.map(e => e.type)).size > 1) { problem(id, `id appears with several types: ${uniqSorted(list.map(e => e.type)).join(', ')}`); continue; }
    list.sort((a, b) => cmpVer(a.version, b.version));
    const latest = list[list.length - 1];
    const type = TYPE_MAP[latest.type];
    nodes.set(id, { id, pkgId: S.packageId(type, id), type, ccisType: latest.type, entry: latest, others: list.slice(0, -1).map(e => e.version) });
    if (list.length > 1) notes.push({ kind: 'multiple-versions', package: S.packageId(type, id), detail: `versions ${list.map(e => e.version).join(', ')} are published; the node uses the latest (${latest.version})` });
  }

  // ---- read artefacts (verified bytes) ----
  const art = new Map();
  for (const n of nodes.values()) { try { art.set(n.id, mp.readJson(n.entry.path)); } catch (e) { problem(n.entry.path, e.message); } }

  // ---- elements: fields and codes ----
  const elementFields = new Map(); // element id -> Map(fieldKey -> {coded, system, code, ...})
  for (const n of nodes.values()) {
    if (n.ccisType !== 'contextual-element' || !art.has(n.id)) continue;
    const fields = new Map();
    for (const f of art.get(n.id).fields || []) {
      if (!isObj(f) || typeof f.key !== 'string') { problem(n.pkgId, 'element field without key'); continue; }
      const b = isObj(f.binding) ? f.binding : isObj(f.concept) ? f.concept : null;
      if (isObj(f.binding) && isObj(f.concept)) problem(n.pkgId, `field "${f.key}" has both binding and concept`);
      if (!b || typeof b.code !== 'string') { fields.set(f.key, { coded: false }); uncodedFields.push({ package: n.pkgId, field: f.key, type: f.type || null }); continue; }
      const cs = isObj(b.codeSystem) ? b.codeSystem : {};
      const sysUri = STANDARD_IDS[String(cs.id || '').toLowerCase()] || null;
      const rec = { package: n.pkgId, field: f.key, code: b.code, codeSystem: String(cs.id || ''), codeSystemVersion: cs.version == null ? null : String(cs.version), display: b.display || null, mappingStatus: (b.mapping && b.mapping.status) || null };
      fields.set(f.key, Object.assign({ coded: true, standard: !!sysUri, system: sysUri }, rec));
      if (sysUri) standardCodes.push({ package: n.pkgId, field: f.key, system: sysUri, code: b.code }); else localCodes.push(rec);
    }
    elementFields.set(n.id, fields);
  }

  // ---- links from index references (exact versions), cross-checked with the artefact manifest ----
  const versionsOf = id => (byId.get(id) || []).map(e => e.version);
  for (const n of [...nodes.values()]) {
    const refs = Array.isArray(n.entry.references) ? n.entry.references : [];
    const a = art.get(n.id);
    if (a && isObj(a.manifest) && Array.isArray(a.manifest.references) && JSON.stringify(a.manifest.references) !== JSON.stringify(refs)) problem(n.pkgId, 'index references differ from the artefact\'s own manifest.references');
    const required = new Map(); // analytic id -> requirement (pathways)
    if (a && Array.isArray(a.analytics)) for (const x of a.analytics) if (isObj(x) && isObj(x.ref)) required.set(x.ref.id, x.requirement || null);
    for (const r of refs) {
      const target = nodes.get(r.id);
      if (!target || target.ccisType !== r.type) { problem(n.pkgId, `references ${r.type} "${r.id}" which is not in the Marketplace`); continue; }
      if (!versionsOf(r.id).includes(r.version)) { problem(n.pkgId, `references ${r.id}@${r.version} which is not published`); continue; }
      const kind = LINK_KIND[n.ccisType + '>' + r.type] || 'references';
      if (kind === 'references') notes.push({ kind: 'unexpected-reference-type', package: n.pkgId, detail: `${n.ccisType} references ${r.type} "${r.id}"` });
      const link = { from: n.pkgId, to: target.pkgId, kind, version: r.version };
      if (kind === 'analytic' && required.has(r.id) && required.get(r.id)) link.requirement = required.get(r.id);
      links.push(link);
      if (r.version !== target.entry.version) notes.push({ kind: 'references-older-version', package: n.pkgId, detail: `references ${r.id}@${r.version} but ${target.entry.version} is the latest published` });
    }
  }

  // ---- analytics: which element fields they read, and the codes on those fields ----
  const inputCodes = new Map(); // analytic pkg -> Set of "system|code" (local) reachable through inputs
  for (const n of nodes.values()) {
    if (n.ccisType !== 'analytics-package' || !art.has(n.id)) continue;
    const bucket = new Set(); inputCodes.set(n.pkgId, bucket);
    const perElement = new Map();
    for (const inp of art.get(n.id).inputs || []) {
      const el = nodes.get(inp.element);
      if (!el || el.ccisType !== 'contextual-element') { problem(n.pkgId, `input "${inp.key}" reads element "${inp.element}" which is not in the Marketplace`); continue; }
      const fld = (elementFields.get(el.id) || new Map()).get(inp.field);
      if (!fld) { problem(n.pkgId, `input "${inp.key}" reads field "${inp.field}" which element "${inp.element}" does not have`); continue; }
      if (!perElement.has(el.pkgId)) perElement.set(el.pkgId, new Set());
      perElement.get(el.pkgId).add(inp.field);
      if (fld.coded) { localUses.push({ package: n.pkgId, element: el.pkgId, field: inp.field, code: fld.code, codeSystem: fld.codeSystem, standard: fld.standard }); if (!fld.standard) bucket.add(fld.codeSystem + '|' + fld.code); }
      else uncodedFields.push({ package: n.pkgId, field: `${inp.element}.${inp.field}`, type: inp.type || null, via: 'analytic-input' });
    }
    for (const l of links) if (l.from === n.pkgId && l.kind === 'input' && perElement.has(l.to)) l.fields = uniqSorted([...perElement.get(l.to)]);
  }

  // ---- reachable local codes per package (elements: own; analytics: via inputs; groups/pathways: via elements, groups, included pathways) ----
  const ownCodes = id => { const m = elementFields.get(id); return new Set(m ? [...m.values()].filter(f => f.coded && !f.standard).map(f => f.codeSystem + '|' + f.code) : []); };
  const reach = (id, seen = new Set()) => {
    if (seen.has(id)) return new Set(); seen.add(id);
    const n = nodes.get(id); if (!n) return new Set();
    if (n.ccisType === 'contextual-element') return ownCodes(id);
    if (n.ccisType === 'analytics-package') return new Set(inputCodes.get(n.pkgId) || []);
    const out = new Set();
    for (const l of links.filter(l => l.from === n.pkgId && ['element', 'member', 'group', 'includes-pathway'].includes(l.kind))) {
      const t = [...nodes.values()].find(x => x.pkgId === l.to);
      if (t) for (const c of reach(t.id, seen)) out.add(c);
    }
    return out;
  };

  // ---- gaps ----
  for (const n of [...nodes.values()].sort((a, b) => byStr(a.pkgId, b.pkgId))) {
    if (n.ccisType === 'contextual-element' && elementFields.has(n.id)) {
      const fs_ = [...elementFields.get(n.id).values()];
      const coded = fs_.filter(f => f.coded), std = coded.filter(f => f.standard);
      if (!coded.length) gaps.push({ package: n.pkgId, kind: 'element-no-codes', detail: `${fs_.length} fields, none carries a code` });
      else if (std.length < coded.length) gaps.push({ package: n.pkgId, kind: 'element-local-codes-only', detail: `${coded.length} of ${fs_.length} fields carry a code, ${coded.length - std.length} of them in a non-standard system (${uniqSorted(coded.filter(f => !f.standard).map(f => f.codeSystem)).join(', ')}); ${fs_.length - coded.length} fields have no code` });
    }
    if (n.ccisType === 'analytics-package' && art.has(n.id)) {
      const uses = localUses.filter(u => u.package === n.pkgId);
      if (!uses.length) gaps.push({ package: n.pkgId, kind: 'analytic-no-coded-inputs', detail: 'none of the element fields it reads carries a code' });
      else if (uses.some(u => !u.standard)) gaps.push({ package: n.pkgId, kind: 'analytic-local-codes-only', detail: `reads ${uses.length} coded field(s), local codes: ${uniqSorted(uses.filter(u => !u.standard).map(u => u.code)).join(', ')}` });
    }
  }
  const mappedButLocal = localCodes.filter(c => c.mappingStatus === 'mapped').length;
  if (mappedButLocal) notes.push({ kind: 'mapping-status-mapped-but-local', package: null, detail: `${mappedButLocal} field codes have mapping status "mapped" although their code system is local or demo, not a standard terminology. Treat them as unmapped until T-084.` });

  const packages = [...nodes.values()].map(n => {
    const e = n.entry, a = art.get(n.id), m = a && isObj(a.manifest) ? a.manifest : {};
    return { id: n.pkgId, type: n.type, key: n.id, ccisType: n.ccisType, title: m.name || n.id, status: e.status || null, version: e.version, otherVersions: n.others, file: e.path, checksum: e.checksum,
      localCodeCount: reach(n.id).size, standardCodeCount: n.ccisType === 'contextual-element' ? standardCodes.filter(c => c.package === n.pkgId).length : 0 };
  }).sort((a, b) => byStr(a.id, b.id));
  const sortRec = (a, b) => byStr(JSON.stringify(a), JSON.stringify(b));
  return {
    format: FORMAT, packages,
    links: links.map(l => l).sort((a, b) => byStr(a.from + a.kind + a.to, b.from + b.kind + b.to)),
    localCodes: localCodes.sort(sortRec), standardCodes: standardCodes.sort(sortRec), localUses: localUses.sort(sortRec),
    uncodedFields: uncodedFields.sort(sortRec),
    gaps: gaps.sort((a, b) => byStr(a.package + a.kind, b.package + b.kind)),
    notes: notes.sort((a, b) => byStr(a.kind + (a.package || '') + a.detail, b.kind + (b.package || '') + b.detail)),
    problems
  };
}

// Does an artefact name a standard terminology at all? (text search, as a cross-check of the field-level scan)
function standardTermMentions(mp) {
  const re = /loinc|snomed|icd-?10|rxnorm/i;
  const entries = mp.entries();
  return { total: entries.length, mentioning: entries.filter(e => re.test(mp.readFile(e.path).toString('utf8'))).map(e => e.id + '@' + e.version).sort(byStr) };
}

function renderCcisSection(r, mp) {
  const L = [];
  const esc = s => String(s).replace(/\|/g, '\\|');
  const tm = standardTermMentions(mp);
  const pk = new Map(r.packages.map(p => [p.id, p]));
  const outLinks = id => r.links.filter(l => l.from === id).length;
  const typeCount = t => r.packages.filter(p => p.type === t).length;
  L.push('## CCIS artefacts (T-041b)');
  L.push('');
  L.push(`The Marketplace holds ${tm.total} CCIS index entries, which are ${r.packages.length} distinct artefact ids (${r.packages.reduce((n, p) => n + p.otherVersions.length, 0)} older version(s) folded into their latest). Package node types: ` + ['ccis-pathway', 'ccis-element', 'ccis-element-group', 'ccis-analytics-package'].map(t => `${t} ${typeCount(t)}`).join(', ') + '.');
  L.push('');
  L.push(`A text search finds a standard terminology name (LOINC, SNOMED, ICD-10, RxNorm) in **${tm.mentioning.length}** of the ${tm.total} entries. The field-level scan agrees: ` + (r.standardCodes.length ? `${r.standardCodes.length} field(s) carry a standard code.` : `${r.localCodes.length} element fields carry a code, **all in local or demo systems** (${uniqSorted(r.localCodes.map(c => c.codeSystem)).join(', ') || 'none'}), and ${r.uncodedFields.filter(u => !u.via).length} element fields carry no code. No concept nodes are created from them (they cannot be valid concepts yet); see T-084.`));
  L.push('');
  L.push('| Package | Type | Version | Status | Links out | Local codes reachable |');
  L.push('|---|---|---|---|---:|---:|');
  for (const p of r.packages) L.push(`| \`${esc(p.key)}\` | ${p.ccisType} | ${p.version}${p.otherVersions.length ? ` (also ${p.otherVersions.join(', ')})` : ''} | ${p.status || '-'} | ${outLinks(p.id)} | ${p.localCodeCount} |`);
  L.push('');
  L.push('Local codes reachable: for an element, the coded fields it has; for an analytics package, the coded fields it reads; for a pathway or group, the codes of the elements reachable through element, group and included-pathway links.');
  L.push('');
  L.push('### CCIS gaps');
  L.push('');
  const kinds = [...new Set(r.gaps.map(g => g.kind))].sort(byStr);
  if (!kinds.length) L.push('None.');
  for (const k of kinds) { const gs = r.gaps.filter(g => g.kind === k); L.push(`**${k}** (${gs.length})`); L.push(''); for (const g of gs) L.push(`- \`${pk.get(g.package).key}\`: ${g.detail}`); L.push(''); }
  L.push('### CCIS notes');
  L.push('');
  if (!r.notes.length) L.push('None.');
  for (const n of r.notes) L.push(`- ${n.package ? '`' + pk.get(n.package).key + '`: ' : ''}${n.detail}`);
  L.push('');
  if (r.problems.length) { L.push('### CCIS problems found'); L.push(''); for (const p of r.problems) L.push(`- ${p.where}: ${p.message}`); L.push(''); }
  return L;
}

module.exports = { extractCcis, renderCcisSection, standardTermMentions, FORMAT, TYPE_MAP };

// ---------------- self-test ----------------
module.exports.selftest = async function selftest() {
  const assert = require('assert');
  const clone = x => JSON.parse(JSON.stringify(x));
  const sha = 'sha256:' + 'a'.repeat(64);
  const mkEntry = (id, type, version, references) => ({ id, type, version, status: 'draft', path: `artefacts/${id}/${version}.json`, checksum: sha, references: references || [] });
  const ref = (id, type, version) => ({ id, type, version });
  const field = (key, code, sys, shape) => { const o = { key, type: 'quantity' }; if (code) o[shape || 'concept'] = { code, codeSystem: { id: sys || 'local', version: '0.1.0' }, display: key, mapping: { status: 'mapped' } }; return o; };

  const E = { // artefacts by id@version
    'el.a@0.1.0': { manifest: { name: 'Element A' }, fields: [field('hba1c', 'hba1c', 'local'), field('note', null), field('std', '4548-4', 'LOINC', 'binding'), field('dm', 'dm-x', 'ccis-demo', 'binding')] },
    'el.b@0.1.0': { manifest: { name: 'Element B' }, fields: [field('x', null)] },
    'grp.g@0.1.0': { manifest: { name: 'Group', references: [ref('el.a', 'contextual-element', '0.1.0'), ref('el.b', 'contextual-element', '0.1.0')] }, members: [] },
    'an.one@0.1.0': { manifest: { name: 'An one', references: [ref('el.a', 'contextual-element', '0.1.0')] }, inputs: [{ key: 'h', element: 'el.a', field: 'hba1c', type: 'quantity' }, { key: 'n', element: 'el.a', field: 'note', type: 'string' }] },
    'an.one@0.1.1': { manifest: { name: 'An one', references: [ref('el.a', 'contextual-element', '0.1.0')] }, inputs: [{ key: 'h', element: 'el.a', field: 'hba1c', type: 'quantity' }, { key: 'n', element: 'el.a', field: 'note', type: 'string' }] },
    'an.two@0.1.0': { manifest: { name: 'An two', references: [ref('el.b', 'contextual-element', '0.1.0')] }, inputs: [{ key: 'x', element: 'el.b', field: 'x', type: 'quantity' }] },
    'pw.p@0.1.0': { manifest: { name: 'Pathway', references: [ref('grp.g', 'element-group', '0.1.0'), ref('an.one', 'analytics-package', '0.1.0'), ref('pw.q', 'pathway', '0.1.0')] }, analytics: [{ ref: { id: 'an.one', type: 'analytics-package' }, requirement: 'optional' }] },
    'pw.q@0.1.0': { manifest: { name: 'Included', references: [ref('el.a', 'contextual-element', '0.1.0')] }, elements: [] }
  };
  const entries = [
    mkEntry('el.a', 'contextual-element', '0.1.0'), mkEntry('el.b', 'contextual-element', '0.1.0'),
    mkEntry('grp.g', 'element-group', '0.1.0', [ref('el.a', 'contextual-element', '0.1.0'), ref('el.b', 'contextual-element', '0.1.0')]),
    mkEntry('an.one', 'analytics-package', '0.1.0', [ref('el.a', 'contextual-element', '0.1.0')]), mkEntry('an.one', 'analytics-package', '0.1.1', [ref('el.a', 'contextual-element', '0.1.0')]),
    mkEntry('an.two', 'analytics-package', '0.1.0', [ref('el.b', 'contextual-element', '0.1.0')]),
    mkEntry('pw.p', 'pathway', '0.1.0', [ref('grp.g', 'element-group', '0.1.0'), ref('an.one', 'analytics-package', '0.1.0'), ref('pw.q', 'pathway', '0.1.0')]),
    mkEntry('pw.q', 'pathway', '0.1.0', [ref('el.a', 'contextual-element', '0.1.0')])
  ];
  const mkMp = (ents = entries, arts = E) => ({
    entries: () => ents.slice(),
    readJson: p => { const m = /^artefacts\/(.+)\/(\d+\.\d+\.\d+)\.json$/.exec(p); const k = m && `${m[1]}@${m[2]}`; if (!k || !(k in arts)) throw new Error('not in mini: ' + p); return clone(arts[k]); },
    readFile: p => Buffer.from(JSON.stringify(arts[/^artefacts\/(.+)\/(\d+\.\d+\.\d+)\.json$/.exec(p).slice(1, 3).join('@')]))
  });

  const r = extractCcis(mkMp());
  assert.deepStrictEqual(r.problems, []);
  assert.strictEqual(r.packages.length, 7);                                                 // 8 entries, an.one has 2 versions
  const P = key => r.packages.find(p => p.key === key);
  assert.strictEqual(P('an.one').version, '0.1.1'); assert.deepStrictEqual(P('an.one').otherVersions, ['0.1.0']);
  assert.strictEqual(P('el.a').type, 'ccis-element'); assert.strictEqual(P('el.a').id, 'package|ccis-element|el.a');
  assert.strictEqual(P('pw.p').type, 'ccis-pathway'); assert.strictEqual(P('grp.g').type, 'ccis-element-group'); assert.strictEqual(P('an.two').type, 'ccis-analytics-package');
  // every node would pass the (extended) package contract
  for (const p of r.packages) assert.ok(S.validateNode({ id: p.id, kind: 'package', packageType: p.type, key: p.key, title: p.title, version: p.version, source: { repo: 'x/y', path: p.file, commit: 'b'.repeat(40), sha256: 'a'.repeat(64) } }).ok, p.id);
  // field codes: binding and concept shapes, local vs standard
  assert.deepStrictEqual(r.localCodes.map(c => c.code).sort(), ['dm-x', 'hba1c']);
  assert.deepStrictEqual(r.standardCodes.map(c => [c.code, c.system]), [['4548-4', S.SYSTEMS.loinc]]);
  assert.ok(r.uncodedFields.some(u => u.package === 'package|ccis-element|el.a' && u.field === 'note'));
  // links: kinds, exact versions, requirement, fields
  const lk = (from, kind, to) => r.links.find(l => l.from === from && l.kind === kind && l.to === to);
  assert.ok(lk('package|ccis-pathway|pw.p', 'group', 'package|ccis-element-group|grp.g'));
  assert.strictEqual(lk('package|ccis-pathway|pw.p', 'analytic', 'package|ccis-analytics-package|an.one').requirement, 'optional');
  assert.strictEqual(lk('package|ccis-pathway|pw.p', 'analytic', 'package|ccis-analytics-package|an.one').version, '0.1.0');
  assert.ok(lk('package|ccis-pathway|pw.p', 'includes-pathway', 'package|ccis-pathway|pw.q'));
  assert.ok(lk('package|ccis-element-group|grp.g', 'member', 'package|ccis-element|el.b'));
  assert.deepStrictEqual(lk('package|ccis-analytics-package|an.one', 'input', 'package|ccis-element|el.a').fields, ['hba1c', 'note']);
  assert.ok(r.notes.some(n => n.kind === 'references-older-version' && n.package === 'package|ccis-pathway|pw.p'));   // pw.p pins an.one@0.1.0, 0.1.1 exists
  assert.ok(r.notes.some(n => n.kind === 'multiple-versions'));
  assert.ok(r.notes.some(n => n.kind === 'mapping-status-mapped-but-local'));
  // reachable local codes: pathway -> group -> elements, and included pathway
  assert.strictEqual(P('el.a').localCodeCount, 2); assert.strictEqual(P('el.b').localCodeCount, 0);
  assert.strictEqual(P('an.one').localCodeCount, 1); assert.strictEqual(P('pw.p').localCodeCount, 2); assert.strictEqual(P('pw.q').localCodeCount, 2);
  // gaps
  const gk = (pkg, kind) => r.gaps.some(g => g.package === pkg && g.kind === kind);
  assert.ok(gk('package|ccis-element|el.a', 'element-local-codes-only')); assert.ok(gk('package|ccis-element|el.b', 'element-no-codes'));
  assert.ok(gk('package|ccis-analytics-package|an.one', 'analytic-local-codes-only')); assert.ok(gk('package|ccis-analytics-package|an.two', 'analytic-no-coded-inputs'));
  // determinism (also when entries arrive in another order)
  assert.strictEqual(JSON.stringify(extractCcis(mkMp())), JSON.stringify(r));
  assert.strictEqual(JSON.stringify(extractCcis(mkMp(entries.slice().reverse()))), JSON.stringify(r));

  // bad inputs are reported, never guessed
  const bad = clone(E);
  bad['an.two@0.1.0'].inputs.push({ key: 'g', element: 'ghost', field: 'x' }, { key: 'f', element: 'el.b', field: 'nofield' });
  bad['pw.q@0.1.0'].manifest.references = [];                                                       // index vs artefact manifest differ
  const badEntries = clone(entries);
  badEntries.push(mkEntry('Bad.Id', 'pathway', '0.1.0'), mkEntry('weird', 'mystery-type', '0.1.0'), mkEntry('pw.z', 'pathway', '0.1.0', [ref('nope', 'contextual-element', '0.1.0'), ref('el.a', 'contextual-element', '9.9.9')]));
  bad['pw.z@0.1.0'] = { manifest: { references: [ref('nope', 'contextual-element', '0.1.0'), ref('el.a', 'contextual-element', '9.9.9')] } };
  const rb = extractCcis(mkMp(badEntries, bad));
  const msgs = rb.problems.map(p => p.message).join(' | ');
  for (const frag of ['element "ghost"', 'field "nofield"', 'differ from the artefact', 'not a valid package key', 'unknown type "mystery-type"', '"nope" which is not in the Marketplace', 'el.a@9.9.9 which is not published']) assert.ok(msgs.includes(frag), `expected problem containing: ${frag}\n${msgs}`);

  // markdown from the mini set
  const md = renderCcisSection(r, mkMp()).join('\n');
  assert.ok(md.includes('## CCIS artefacts') && md.includes('`pw.p`') && md.includes('element-local-codes-only') && md.includes('(also 0.1.0)'));

  // the real clone (plan check): every CCIS entry is covered, nothing is dangling
  const { loadMarketplace } = require('./reader');
  const candidates = [process.env.VCC_MARKETPLACE_DIR, path.join(__dirname, '..', '..', '..', 'Vibe-Rounds---Marketplace'), path.join(__dirname, '..', '..', 'cache', 'Vibe-Rounds---Marketplace')].filter(Boolean);
  const realDir = candidates.find(d => fs.existsSync(path.join(d, 'fhir', 'manifest.json')));
  let note;
  if (realDir) {
    const mp = await loadMarketplace(realDir);
    const rr = extractCcis(mp);
    assert.deepStrictEqual(rr.problems, [], JSON.stringify(rr.problems));
    const ids = new Set(mp.entries().map(e => e.id));
    assert.strictEqual(rr.packages.length, ids.size);
    for (const e of mp.entries()) assert.ok(rr.packages.some(p => p.key === e.id && (p.version === e.version || p.otherVersions.includes(e.version))), `entry ${e.id}@${e.version} not covered`);
    assert.strictEqual(JSON.stringify(extractCcis(mp)), JSON.stringify(rr));
    note = `real clone: ${mp.entries().length} entries -> ${rr.packages.length} packages, ${rr.links.length} links, ${rr.localCodes.length} local codes, ${rr.standardCodes.length} standard, ${rr.gaps.length} gaps`;
  } else note = 'real clone NOT FOUND, skipped (set VCC_MARKETPLACE_DIR)';
  console.log(`ccis.js selftest: ok (mini CCIS market, bad inputs, determinism). ${note}`);
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest().catch(e => { console.error(e); process.exit(1); });
