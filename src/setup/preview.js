'use strict';
// VCC-FHIR setup preview (S6.19c): what a rule or slice would signal and what data it needs, in plain words, run on the synthetic fixtures only.
// Never a patient: there is no input but the item itself. Read-only, no clock (asOf is the fixtures' own date), no dependencies.
//   previewItem({ kind, item })  -> { format, kind, id, version, status, title, whatItDoes: [sentences], dataNeeded: [sentences], onFixtures: [{ fixture, outcome, text }], notice }
//     outcome: 'would-show' | 'would-not-show' (rule); 'would-suggest' | 'would-say-data-missing' | 'would-not-match' (slice)
//     Preview always runs in demo mode so a draft item can be seen; the item says draft in its status and in every sentence that rests on a draft relation.
//     Every text is checked with findOrderWording: an order-like word makes the function throw, it never returns such text.
// Self-test:  node src/setup/preview.js --selftest

const fs = require('fs');
const path = require('path');
const R = require('../signals/rule-schema');
const { evaluate } = require('../signals/engine');
const { explain, name } = require('../signals/explain');
const { resolveContext } = require('../context/resolver');
const { extractBundle } = require('../fhir/extract');
const { mergeSlices } = require('../connectome/slice');
const { match, matchSpecs } = require('../connectome/matcher');
const { fixtureNames, ASOF } = require('../signals/demo-rules');

const ROOT = path.join(__dirname, '..', '..');
const FORMAT = 'vcc-fhir/setup-preview/1';
const bundleOf = f => JSON.parse(fs.readFileSync(path.join(ROOT, 'fixtures', f + '.json'), 'utf8'));
const VERB = { requires: 'needs', signals: 'points to', memberOf: 'is part of', measuredBy: 'is measured by', involves: 'involves' };

function ruleNeeds(w, out) {
  if (!w || typeof w !== 'object') return out;
  if (Array.isArray(w.all)) w.all.forEach(x => ruleNeeds(x, out));
  if (Array.isArray(w.any)) w.any.forEach(x => ruleNeeds(x, out));
  if (w.not) ruleNeeds(w.not, out);
  const n = w.concept ? name(w.concept) : null;
  if (w.op === 'present') out.push(`${n} is found in the record.`);
  else if (w.op === 'absent') out.push(`${n} is not found in the record (this is what is looked for).`);
  else if (w.op === 'value') out.push(`${n} has a number with a unit that can be compared.`);
  else if (w.op === 'recency') out.push(`${n} is dated, so its age can be worked out.`);
  else if (w.op === 'age') out.push(`The date of birth is known (age ${w.minYears != null ? 'at least ' + w.minYears : 'is compared'}).`);
  return out;
}

function previewRule(rule) {
  const cond = (rule.appliesTo && rule.appliesTo.conditions || []).map(c => name(c));
  const out = { whatItDoes: [`"${rule.output.title}": ${rule.output.message}`, cond.length ? `It is looked at only for a patient with ${cond.join(rule.appliesTo.match === 'all' ? ' and ' : ' or ')}.` : 'It is looked at for every patient.'],
    dataNeeded: ruleNeeds(rule.when, []), onFixtures: [] };
  for (const f of fixtureNames()) {
    const ctx = resolveContext(bundleOf(f), { connectome: { nodes: [], edges: [] }, asOf: ASOF });
    const sg = evaluate(ctx, [rule], { demo: true }).signals.find(s => s.ruleId === rule.id);
    out.onFixtures.push(sg ? { fixture: f, outcome: 'would-show', text: explain(sg) } : { fixture: f, outcome: 'would-not-show', text: 'Nothing would be shown for this synthetic patient.' });
  }
  return out;
}

function previewSlice(slice) {
  const merged = mergeSlices([slice]), idOf = x => (x && typeof x === 'object' ? x.id : x), nm = x => { const id = idOf(x); return (slice.nodes.find(n => n.id === id) || {}).name || id; };
  const el = ref => nm(String(ref).replace(/^[a-z-]+:/, ''));
  const draftNote = slice.relations.some(r => r.reviewStatus !== 'reviewed') ? ' (draft relation, not reviewed)' : '';
  const whatItDoes = slice.relations.slice().sort((a, b) => (a.id < b.id ? -1 : 1)).map(r => `${nm(r.from)} ${VERB[r.relationType] || r.relationType} ${nm(r.to)}${r.reviewStatus === 'reviewed' ? '' : ' (draft, not reviewed)'}.`);
  if (!whatItDoes.length) whatItDoes.push('This item has no relations, so it would not suggest anything.');
  const needed = new Map();
  for (const q of slice.requirements) needed.set(q.element, `${nm(q.element)}: at least ${q.minReadings || 1} result${(q.minReadings || 1) > 1 ? 's' : ''}${q.maxIntervalHours ? `, no more than ${q.maxIntervalHours} hours apart` : ''}.`);
  for (const r of slice.relations) if (r.relationType === 'requires' && !needed.has(idOf(r.to)) && slice.nodes.some(n => n.id === idOf(r.to) && n.kind === 'element')) needed.set(idOf(r.to), `${nm(r.to)}: at least 1 result.`);
  const spec = slice.nodes.some(n => n.kind === 'analytics-spec');
  const onFixtures = [];
  for (const f of fixtureNames()) {
    const items = extractBundle(bundleOf(f)).items;
    const parts = [];
    let outcome = 'would-not-match';
    if (spec) {
      for (const s of matchSpecs(merged, items, { demo: true }).specs) {
        outcome = 'would-suggest';
        parts.push(s.fit === 'complete' ? `${nm(s.spec)} suits this data: everything it needs is there${draftNote}.` : `${nm(s.spec)} partly suits this data. Found: ${s.matched.map(nm).join(', ')}. Not found: ${s.missing.map(nm).join(', ')}${draftNote}.`);
      }
    } else {
      for (const r of match(merged, items, { demo: true, asOf: ASOF }).results) {
        if (r.kind === 'suggested') { if (outcome === 'would-not-match') outcome = 'would-suggest'; parts.push(`${el(r.target)} would be offered for review${r.draft ? ' (draft)' : ''}.`); }
        else if (r.kind === 'not-enough-data') { outcome = 'would-say-data-missing'; parts.push(`${el(r.target)} would say data is missing: ${r.missing.map(m => `${nm(m.element)} (${m.reason === 'absent' ? 'not found' : m.reason.replace(/-/g, ' ')})`).join(', ')}${r.draft ? ' (draft)' : ''}.`); }
      }
    }
    onFixtures.push({ fixture: f, outcome, text: parts.length ? parts.join(' ') : 'Nothing would be offered for this synthetic patient.' });
  }
  return { whatItDoes, dataNeeded: [...needed.values()], onFixtures };
}

function previewItem({ kind, item }) {
  const body = kind === 'rule' ? previewRule(item) : previewSlice(item);
  const status = kind === 'rule' ? item.status : (item.relations.length && item.relations.every(r => r.reviewStatus === 'reviewed') ? 'reviewed' : 'draft');
  const out = { format: FORMAT, kind, id: item.id, version: item.version, status, title: kind === 'rule' ? item.title : ((item.nodes.find(n => n.id === (item.package || {}).id) || {}).name || item.id),
    ...body, notice: 'Preview on synthetic patients only. Information, not advice. ' + (status === 'draft' ? 'This item is a draft and has not been reviewed.' : '') };
  const bad = R.findOrderWording(JSON.stringify([out.whatItDoes, out.dataNeeded, out.onFixtures.map(x => x.text)]));
  if (bad.length) throw new Error(`preview text of ${kind} ${item.id} has order-like wording: ${bad.join(', ')}`);
  return out;
}

module.exports = { FORMAT, previewItem };

if (require.main === module && process.argv.includes('--selftest')) {
  const assert = require('assert');
  const { readSlices } = require('./catalogue');
  const rules = require('../signals/demo-rules').load();
  const fixSlices = readSlices(path.join(ROOT, 'fixtures', 'slices')).slices;
  const byFix = p => Object.fromEntries(p.onFixtures.map(x => [x.fixture, x.outcome]));
  const frozen = JSON.stringify([rules, fixSlices]);
  const miss = previewItem({ kind: 'rule', item: rules.find(r => r.id === 'dm2-hba1c-missing') });
  assert.strictEqual(miss.status, 'draft'); assert.ok(miss.notice.includes('draft'));
  assert.deepStrictEqual(Object.entries(byFix(miss)).filter(([, o]) => o === 'would-show').map(([f]) => f), ['pt-dm2-missing-a1c']);
  assert.ok(miss.dataNeeded.some(t => /Hemoglobin A1c|4548-4/.test(t) && /not found/.test(t)) && miss.dataNeeded.some(t => /date of birth/.test(t)));
  assert.ok(miss.onFixtures.find(x => x.outcome === 'would-show').text.includes('draft'), 'a draft rule says draft');
  assert.strictEqual(previewItem({ kind: 'rule', item: rules.find(r => r.id === 'dm2-hba1c-overdue') }).onFixtures.filter(x => x.outcome === 'would-show').map(x => x.fixture).join(), 'pt-dm2-stale-a1c');
  for (const r of rules) previewItem({ kind: 'rule', item: r });
  const prof = previewItem({ kind: 'slice', item: fixSlices.find(s => s.id === 'case-profile-dm2.slice') });
  assert.strictEqual(byFix(prof)['pt-dm2-missing-a1c'], 'would-suggest'); assert.strictEqual(byFix(prof)['pt-empty'], 'would-not-match');
  assert.ok(prof.onFixtures.find(x => x.fixture === 'pt-dm2-missing-a1c').text.includes('partly') && prof.dataNeeded.length >= 1 && prof.status === 'draft');
  const mod = previewItem({ kind: 'slice', item: fixSlices.find(s => s.id === 'dm2-htn.module.slice') });
  assert.ok(Object.values(byFix(mod)).includes('would-say-data-missing') || Object.values(byFix(mod)).includes('would-suggest'));
  assert.strictEqual(byFix(previewItem({ kind: 'slice', item: fixSlices.find(s => s.id === 'fever.profile.slice') }))['pt-empty'], 'would-not-match');
  for (const s of fixSlices) previewItem({ kind: 'slice', item: s });   // no order-like wording anywhere, all 7 fixtures
  assert.strictEqual(JSON.stringify(previewItem({ kind: 'rule', item: rules[0] })), JSON.stringify(previewItem({ kind: 'rule', item: rules[0] })), 'same twice');
  assert.strictEqual(JSON.stringify([rules, fixSlices]), frozen, 'inputs unchanged');
  const real = path.join(ROOT, 'cache', 'slices');
  if (fs.existsSync(real)) { const rs = readSlices(real).slices; for (const s of rs) previewItem({ kind: 'slice', item: s }); console.log(`  real export: ${rs.length} slices previewed`); }
  console.log('setup preview selftest passed');
}
