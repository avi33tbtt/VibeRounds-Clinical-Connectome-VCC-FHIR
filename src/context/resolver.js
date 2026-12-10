'use strict';
// VCC-FHIR context resolver (T-060, part a). Pure, read-only, no clock, no network, no dependencies.
//   resolveContext(bundle, { connectome, asOf }) -> patient state
//     asOf          "YYYY-MM-DD", required; records dated after it are left out and counted
//     conditions    active ones: { concepts, nodes, onset }        (otherConditions: the rest, with their status)
//     observations  latest per concept: { concept, node, date, value, count }; an undated record is used only if none is dated
//     medications   active ones: { concepts, nodes, classes, draftClasses }; a class is the Marketplace's drug-class label, only for codes it names;
//                   draftClasses come from mappings/draft-drug-classes.json (unverified, S6.09c), only for codes with no Marketplace class
//     ageYears      whole years at asOf from Patient.birthDate, or null when there is none or it is after asOf
//     encounter     { lastDate, daysAgo } or null
//     uncoded, ignoredFuture   counts
//   nodes / node name connectome concept nodes with the same system|code; empty or null when the connectome has none.
//   missingExpected  (S6.09b) for each active condition that has a connectome node: the disease-module packages whose structural edge
//                names that concept with role "condition" expect their "lab" and "threshold" concepts (observations). Those with no observation
//                at all (any date; staleness is not judged here) are listed: { concept, display, roles, forConditions, packages }.
//                "monitoring" is not expected here: it is often a procedure, which this resolver does not read. Self-test:  node src/context/resolver.js --selftest

const { extractBundle } = require('../fhir/extract');
const DRAFT_CLASSES = require('../../mappings/draft-drug-classes.json');   // unverified (S6.09c)

const FORMAT = 'vcc-fhir/context/1';
const ACTIVE_CONDITION = ['active', 'recurrence', 'relapse'];
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const byStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const day = d => (typeof d === 'string' ? d.slice(0, 10) : null);
const time = d => { const t = Date.parse(d); return Number.isNaN(t) ? -Infinity : t; };

function resolveContext(bundle, opts) {
  const { connectome, asOf } = opts || {};
  if (!connectome || !Array.isArray(connectome.nodes)) throw new Error('a connectome is required');
  if (!DAY.test(asOf || '') || Number.isNaN(Date.parse(asOf))) throw new Error('asOf is required as YYYY-MM-DD');
  const known = new Set(connectome.nodes.filter(n => n.kind === 'concept').map(n => n.id));
  const label = new Map(connectome.nodes.map(n => [n.id, n.display]));
  const drugs = new Set((connectome.edges || []).filter(e => /role: [^;]*drug-class/.test((e.context || {}).note || '')).map(e => e.to));
  const nodesOf = codes => codes.filter(c => known.has(c));

  const extracted = extractBundle(bundle);
  const items = extracted.items.filter(i => !i.date || day(i.date) <= asOf);
  const of = (...types) => items.filter(i => types.includes(i.type));

  const conditions = [], otherConditions = [];
  for (const i of of('Condition')) {
    const c = { concepts: i.concepts, nodes: nodesOf(i.concepts), onset: i.date };
    if (ACTIVE_CONDITION.includes(i.status)) conditions.push(c); else otherConditions.push({ ...c, status: i.status });
  }

  const latest = new Map();
  for (const i of of('Observation')) {
    if (!['final', 'amended', 'corrected', 'preliminary'].includes(i.status)) continue;
    for (const concept of i.concepts) {
      const was = latest.get(concept);
      const newer = !was || time(i.date) > time(was.date);
      latest.set(concept, { concept, node: known.has(concept) ? concept : null,
        date: newer ? i.date : was.date, value: newer ? i.value : was.value, count: was ? was.count + 1 : 1 });
    }
  }

  const medications = of('MedicationRequest', 'MedicationStatement').filter(i => i.status === 'active').map(i => ({
    concepts: i.concepts, nodes: nodesOf(i.concepts), classes: [...new Set(i.concepts.filter(c => drugs.has(c)).map(c => label.get(c)))].sort(byStr),
    draftClasses: [...new Set(i.concepts.filter(c => !drugs.has(c) && c.startsWith(DRAFT_CLASSES.system + '|')).map(c => (DRAFT_CLASSES.classes[c.slice(DRAFT_CLASSES.system.length + 1)] || {}).class).filter(Boolean))].sort(byStr)
  }));

  const lastDate = of('Encounter').filter(i => !['planned', 'arrived', 'triaged'].includes(i.status))
    .map(i => day(i.end && day(i.end) <= asOf ? i.end : i.date)).filter(Boolean).sort().pop() || null;
  const order = (a, b) => byStr(JSON.stringify(a), JSON.stringify(b));
  const pat = ((bundle.entry || []).map(e => e && e.resource).find(r => r && r.resourceType === 'Patient')) || {};
  const born = /^\d{4}-\d{2}-\d{2}/.test(pat.birthDate || '') ? pat.birthDate.slice(0, 10) : null;
  let ageYears = null;
  if (born && born <= asOf) { ageYears = +asOf.slice(0, 4) - +born.slice(0, 4); if (asOf.slice(5) < born.slice(5)) ageYears--; }

  // S6.09b: expected observations, from structural edges "package -> concept" with the role in the note
  const rolesOf = e => { const m = /role: ([^;]*)/.exec((e.context || {}).note || ''); return m ? m[1].split(',').map(r => r.trim()) : []; };
  const uses = (connectome.edges || []).filter(e => e.class === 'structural' && e.type === 'uses' && known.has(e.to));
  const activeNodes = new Set(conditions.flatMap(c => c.nodes));
  const seen = new Set(latest.keys());
  const expected = new Map();
  for (const pkg of new Set(uses.filter(e => rolesOf(e).includes('condition') && activeNodes.has(e.to)).map(e => e.from))) {
    const forConditions = uses.filter(e => e.from === pkg && rolesOf(e).includes('condition') && activeNodes.has(e.to)).map(e => e.to);
    for (const e of uses.filter(x => x.from === pkg)) {
      const roles = rolesOf(e).filter(r => r === 'lab' || r === 'threshold');
      if (!roles.length || seen.has(e.to)) continue;
      const m = expected.get(e.to) || { concept: e.to, display: label.get(e.to) || null, roles: new Set(), forConditions: new Set(), packages: new Set() };
      roles.forEach(r => m.roles.add(r)); forConditions.forEach(c => m.forConditions.add(c)); m.packages.add(pkg);
      expected.set(e.to, m);
    }
  }
  const missingExpected = [...expected.values()].map(m => ({ concept: m.concept, display: m.display, roles: [...m.roles].sort(byStr),
    forConditions: [...m.forConditions].sort(byStr), packages: [...m.packages].sort(byStr) })).sort((a, b) => byStr(a.concept, b.concept));

  return {
    format: FORMAT, asOf,
    conditions: conditions.sort(order), otherConditions: otherConditions.sort(order),
    observations: [...latest.values()].sort((a, b) => byStr(a.concept, b.concept)),
    medications: medications.sort(order),
    ageYears,
    missingExpected,
    encounter: lastDate ? { lastDate, daysAgo: Math.round((Date.parse(asOf) - Date.parse(lastDate)) / 86400000) } : null,
    uncoded: extracted.uncoded.length, ignoredFuture: extracted.items.length - items.length
  };
}

module.exports = { FORMAT, resolveContext };

// ---- self-test (all synthetic fixtures) ---------------------------------------------------------------------------------
module.exports.selftest = () => {
  const assert = require('assert');
  const path = require('path');
  const dir = path.join(__dirname, '..', '..', 'fixtures');
  const sct = c => `http://snomed.info/sct|${c}`, loinc = c => `http://loinc.org|${c}`, rx = c => `http://www.nlm.nih.gov/research/umls/rxnorm|${c}`;
  const node = id => ({ id, kind: 'concept', display: id });
  const connectome = { nodes: [node(sct('44054006')), node(sct('38341003')), node(loinc('4548-4')), { id: rx('6809'), kind: 'concept', display: 'metformin' }],
    edges: [{ to: rx('6809'), context: { note: 'role: drug-class' } },
      { class: 'structural', type: 'uses', from: 'package|disease-module|dm2', to: sct('44054006'), context: { note: 'role: condition' } },
      { class: 'structural', type: 'uses', from: 'package|disease-module|dm2', to: loinc('4548-4'), context: { note: 'role: lab, threshold' } },
      { class: 'structural', type: 'uses', from: 'package|disease-module|htn', to: sct('38341003'), context: { note: 'role: condition' } },
      { class: 'structural', type: 'uses', from: 'package|disease-module|htn', to: loinc('8480-6'), context: { note: 'role: lab' } },
      { class: 'structural', type: 'uses', from: 'package|disease-module|htn', to: loinc('8462-4'), context: { note: 'role: monitoring' } }] };
  connectome.nodes.push(node(loinc('8480-6')), node(loinc('8462-4')));
  const run = (name, asOf) => resolveContext(require(path.join(dir, name + '.json')), { connectome, asOf: asOf || '2026-12-10' });
  const a1c = s => s.observations.find(o => o.concept === loinc('4548-4'));
  for (const name of Object.keys(require(path.join(dir, 'index.json')).sha256)) assert.strictEqual(JSON.stringify(run(name)), JSON.stringify(run(name)), name);

  const dm2 = run('pt-dm2-a');
  assert.deepStrictEqual(dm2.conditions.map(c => c.nodes), [[sct('44054006')]]);
  assert.deepStrictEqual([a1c(dm2).date.slice(0, 10), a1c(dm2).count], ['2026-08-20', 2]);
  assert.deepStrictEqual([dm2.medications[0].classes, dm2.encounter], [['metformin'], { lastDate: '2026-08-20', daysAgo: 112 }]);
  assert.strictEqual(a1c(run('pt-dm2-missing-a1c')), undefined);
  assert.strictEqual(a1c(run('pt-dm2-stale-a1c')).date.slice(0, 10), '2024-08-20');
  assert.strictEqual(run('pt-dm2htn-c').conditions.length, 2);
  assert.strictEqual(run('pt-htn-b').observations.find(o => o.concept === loinc('8480-6')).count, 2);
  const fever = run('pt-fever-d');
  assert.deepStrictEqual([fever.conditions[0].nodes, fever.observations[0].node, fever.medications[0].classes], [[], null, []], 'codes outside the connectome are kept, unmapped');
  // S6.09c draft codes: temperature is a known LOINC concept; each fixture medicine gets a draft class, never a Marketplace one
  assert.ok(fever.observations.some(o => o.concept === loinc('8310-5')), 'body temperature is read from the fever Bundle');
  assert.deepStrictEqual(fever.medications[0].draftClasses, ['analgesic and antipyretic']);
  assert.deepStrictEqual(dm2.medications[0].draftClasses, [], 'a class the Marketplace names is not repeated as a draft');
  assert.deepStrictEqual(run('pt-htn-b').medications[0].draftClasses, ['ACE inhibitor']);
  assert.deepStrictEqual(run('pt-dm2htn-c').medications.map(m => m.draftClasses).sort(), [[], ['ACE inhibitor']]);
  const empty = run('pt-empty');
  assert.deepStrictEqual([empty.conditions, empty.observations, empty.medications, empty.encounter], [[], [], [], null]);
  // S6.09b missing expected data
  const miss = s => s.missingExpected.map(m => m.concept);
  assert.deepStrictEqual(miss(run('pt-dm2-missing-a1c')), [loinc('4548-4')], 'DM2 without HbA1c reports it missing');
  assert.deepStrictEqual(run('pt-dm2-missing-a1c').missingExpected[0].roles, ['lab', 'threshold']);
  assert.deepStrictEqual(run('pt-dm2-missing-a1c').missingExpected[0].forConditions, [sct('44054006')]);
  assert.deepStrictEqual(miss(dm2), [], 'DM2 with HbA1c: nothing missing');
  assert.deepStrictEqual(miss(run('pt-dm2-stale-a1c')), [], 'a stale value is not missing (recency is not judged here)');
  assert.deepStrictEqual(miss(run('pt-htn-b')), [], 'HTN with its blood pressure: nothing missing; monitoring is not expected');
  assert.deepStrictEqual(miss(empty).concat(miss(fever)), [], 'no mapped active condition: nothing expected');
  assert.deepStrictEqual([dm2.ageYears, run('pt-dm2-a', '2026-03-20').ageYears, run('pt-dm2-a', '2026-03-21').ageYears, run('pt-empty').ageYears], [58, 57, 58, 58], 'age at asOf from birthDate');
  const noPatient = { resourceType: 'Bundle', type: 'collection', entry: [] };
  assert.strictEqual(resolveContext(noPatient, { connectome, asOf: '2026-12-10' }).ageYears, null, 'no Patient: age unknown');
  assert.strictEqual(resolveContext({ ...noPatient, entry: [{ resource: { resourceType: 'Patient', id: 'p', birthDate: '2030-01-01' } }] }, { connectome, asOf: '2026-12-10' }).ageYears, null, 'born after asOf: unknown');
  const early = run('pt-dm2-a', '2026-03-01');
  assert.deepStrictEqual([a1c(early).date.slice(0, 10), early.ignoredFuture > 0], ['2026-02-17', true]);
  assert.throws(() => resolveContext({ resourceType: 'Bundle' }, { connectome }), /asOf/);
  console.log('resolver.js selftest: ok (seven fixtures, asOf, unmapped codes)');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
