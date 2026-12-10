'use strict';
// VCC-FHIR concept identity (T-051). Pure, deterministic, read-only. No dependencies.
//   normalise(system, code) -> { ok:true, id, system, code, version|null } | { ok:false, reason: "unknown-system" | "bad-code" }
//   resolveIdentity(refs, { loinc?, snomed?, same? }) -> { format, concepts, duplicates, unresolved, versionMismatches }
//     refs   [{ system, code, version? }], as written by whoever names the concept
//     same   [{ a:{system,code}, b:{system,code}, source }]: equivalences somebody STATED. Nothing is ever matched by label or
//            guessed across code systems. `source` is required.
//     concepts    one per identity, sorted by id: { id, codes:[system|code], versions, seenAs, sameBy }
//     duplicates  the concepts reached through more than one spelling, version or code
//     unresolved  [{ id, reason }]: unknown-system, bad-code, no-index (no terminology index for that system), not-in-index
//     versionMismatches  [{ id, stated, index }]: a stated version that is not the loaded index's version
// Self-test:  node src/connectome/identity.js --selftest

const S = require('./schema');

const FORMAT = 'vcc-fhir/identity/1';
const NAMES = { snomed: ['snomed', 'snomedct', 'sct'], loinc: ['loinc'], icd10: ['icd10'], rxnorm: ['rxnorm'] };
const CODE = { snomed: /^\d{6,18}$/, loinc: /^\d{1,7}-\d$/, icd10: /^[A-Z]\d{2}(\.[0-9A-Z]{1,4})?$/, rxnorm: /^\d{1,10}$/ };
const byStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const uniq = a => [...new Set(a)].sort(byStr);

function systemKey(system) {
  const raw = String(system == null ? '' : system).trim().replace(/\/+$/, '');
  const edition = /^(http:\/\/snomed\.info\/sct)\/\d+(\/version\/\d+)?$/.exec(raw);
  const uri = edition ? edition[1] : raw;
  const name = uri.toLowerCase().replace(/[\s_-]/g, '');
  const key = Object.keys(S.SYSTEMS).find(k => S.SYSTEMS[k] === uri || (NAMES[k] || []).includes(name));
  return key ? { key, version: edition ? raw : null } : null;
}

function normalise(system, code) {
  const s = systemKey(system);
  if (!s || !CODE[s.key]) return { ok: false, reason: 'unknown-system' };
  let c = String(code == null ? '' : code).trim();
  if (s.key === 'icd10') c = c.toUpperCase();
  if (!CODE[s.key].test(c)) return { ok: false, reason: 'bad-code' };
  return { ok: true, id: S.conceptId(S.SYSTEMS[s.key], c), system: S.SYSTEMS[s.key], code: c, version: s.version };
}

function resolveIdentity(refs, opts) {
  const o = opts || {};
  const indexes = [o.loinc, o.snomed].filter(Boolean);
  const found = new Map(), bad = new Map(), mismatches = new Map(), parent = new Map(), stated = [];
  const root = id => (parent.get(id) === id ? id : root(parent.get(id)));
  const add = ref => {
    const raw = `${ref.system}|${ref.code}`;
    const n = normalise(ref.system, ref.code);
    if (!n.ok) { bad.set(raw, n.reason); return null; }
    if (!found.has(n.id)) { found.set(n.id, { ...n, versions: new Set(), seenAs: new Set() }); parent.set(n.id, n.id); }
    const f = found.get(n.id), version = ref.version || n.version;
    f.seenAs.add(raw);
    if (version) f.versions.add(String(version));
    const index = indexes.find(i => i.system === n.system);
    if (version && index && String(version) !== index.version) mismatches.set(`${n.id}|${version}`, { id: n.id, stated: String(version), index: index.version });
    return n.id;
  };
  for (const r of refs) add(r);
  for (const p of o.same || []) {
    if (!p.source) throw new Error('a stated equivalence needs a source');
    const a = add(p.a), b = add(p.b);
    if (!a || !b || a === b) continue;                 // an end that does not normalise is reported in unresolved
    stated.push({ a, source: String(p.source) });
    const [lo, hi] = [root(a), root(b)].sort(byStr);
    parent.set(hi, lo);
  }
  const groups = new Map();
  for (const id of [...found.keys()].sort(byStr)) { const r = root(id); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(id); }
  const concepts = [...groups].map(([id, codes]) => ({
    id, codes,
    versions: uniq(codes.flatMap(c => [...found.get(c).versions])),
    seenAs: uniq(codes.flatMap(c => [...found.get(c).seenAs])),
    sameBy: uniq(stated.filter(s => codes.includes(s.a)).map(s => s.source))
  })).sort((a, b) => byStr(a.id, b.id));
  const unresolved = [...bad].map(([id, reason]) => ({ id, reason }));
  for (const f of found.values()) {
    const index = indexes.find(i => i.system === f.system);
    if (!index) unresolved.push({ id: f.id, reason: 'no-index' });
    else if (!index.has(f.code)) unresolved.push({ id: f.id, reason: 'not-in-index' });
  }
  return {
    format: FORMAT, concepts,
    duplicates: concepts.filter(c => c.seenAs.length > 1 || c.versions.length > 1),
    unresolved: unresolved.sort((a, b) => byStr(a.id, b.id)),
    versionMismatches: [...mismatches.values()].sort((a, b) => byStr(a.id + a.stated, b.id + b.stated))
  };
}

module.exports = { FORMAT, normalise, resolveIdentity };

// ---- self-test ---------------------------------------------------------------------------------------------------------
module.exports.selftest = () => {
  const assert = require('assert');
  const path = require('path');
  const dir = path.join(__dirname, '..', '..', 'terminology');
  const loinc = require('../terminology/loinc').loadSubsetFile(path.join(dir, 'loinc-demo.json'));
  const snomed = require('../terminology/snomed').loadSubsetFile(path.join(dir, 'snomed-demo.json'));
  const dm2 = `${S.SYSTEMS.snomed}|44054006`, e11 = `${S.SYSTEMS.icd10}|E11`;

  // duplicate: three spellings and two versions of one code are one concept
  const refs = [{ system: 'SNOMED', code: '44054006' }, { system: S.SYSTEMS.snomed + '/', code: ' 44054006 ', version: 'demo-1' },
    { system: 'SNOMED CT', code: '44054006', version: 'other' }, { system: 'icd-10', code: 'e11' }];
  const r = resolveIdentity(refs, { loinc, snomed });
  assert.deepStrictEqual(r.concepts.map(c => c.id), [dm2, e11].sort(byStr));
  assert.deepStrictEqual(r.duplicates.map(c => [c.id, c.seenAs.length, c.versions]), [[dm2, 3, ['demo-1', 'other']]]);
  assert.deepStrictEqual(r.versionMismatches, [{ id: dm2, stated: 'other', index: 'demo-1' }]);
  // ICD-10 and SNOMED stay apart unless somebody states they are the same
  const j = resolveIdentity(refs, { snomed, same: [{ a: { system: 'ICD10', code: 'E11' }, b: { system: 'SNOMED', code: '44054006' }, source: 'test table' }] });
  assert.deepStrictEqual(j.concepts.map(c => [c.codes.length, c.sameBy]), [[2, ['test table']]]);
  assert.throws(() => resolveIdentity([], { same: [{ a: refs[0], b: refs[3] }] }), /source/);

  // unresolved: each reason, and nothing is dropped silently
  const u = resolveIdentity([{ system: 'local', code: 'x' }, { system: 'LOINC', code: 'abc' }, { system: 'RxNorm', code: '6809' }, { system: 'LOINC', code: '8310-5' }], { loinc, snomed });
  assert.deepStrictEqual(u.unresolved.map(x => x.reason).sort(), ['bad-code', 'no-index', 'not-in-index', 'unknown-system']);
  assert.strictEqual(normalise('http://snomed.info/sct/900000000000207008/version/20240101', '44054006').id, dm2);
  assert.strictEqual(JSON.stringify(resolveIdentity(refs.slice().reverse(), { loinc, snomed })), JSON.stringify(r), 'order does not matter');

  console.log('identity.js selftest: ok (duplicate, stated equivalence, unresolved, version mismatch)');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
