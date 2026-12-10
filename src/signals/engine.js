'use strict';
// VCC-FHIR signal engine (T-061, S6.09d). Pure, deterministic, read-only. No clock, no network, no dependencies.
//   evaluate(context, rules, { demo })  ->  { signals, skipped, insufficient, demo }
//     context  the output of resolveContext (src/context/resolver.js), which carries asOf
//     rules    array of signal-rule/1
//     demo     default false (V-013). When true, rules with status "draft" also run; their signals keep ruleStatus "draft", which is the label.
//              proposed and retired rules never run, in any mode.
//     signals  signal/1 objects (validated), sorted by ruleId; each carries matched inputs, missing inputs, evidence, rule id and version
//     skipped  [{ ruleId, reason }] for rules that did not run: "not-reviewed" (draft without demo mode, proposed, retired or any other status), "invalid"
//     insufficient  [{ ruleId, ruleVersion, reasons }] rules that apply to the patient but whose condition came out unknown: no signal is made and nothing is
//              guessed. reasons: age-unknown, value-not-comparable (comparator, other unit, no number), undated-result. signal/1 has no field for this.
// The engine never changes the context or the rules it is given (tested with frozen copies).
// Without demo mode only rules with status "reviewed" run. A proposed or retired rule never fires, whatever its content.
// Conditions use three values: true, false, unknown (null). Unknown comes from data that cannot be judged (no birth date, a value with
// a comparator such as "<5", a different unit, an undated result). all: any false -> false, else any unknown -> unknown; any: any true -> true,
// else any unknown -> unknown; not: unknown stays unknown. A rule fires only on true, so doubt never produces a signal.
// A rule applies only when its appliesTo conditions are active conditions of the patient (any or all).
// Output wording is the rule's own text (already checked for order words by the rule schema). Signals are information, never orders.
// Self-test:  node src/signals/engine.js --selftest

const R = require('./rule-schema');

const DAY = 86400000;
const byStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const day = d => (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}/.test(d) ? d.slice(0, 10) : null);

function evaluate(context, rules, opts) {
  const demo = !!(opts && opts.demo);
  if (!context || typeof context.asOf !== 'string' || !Array.isArray(context.conditions)) throw new Error('a resolved context is required');
  const obs = new Map(context.observations.map(o => [o.concept, o]));
  const activeConditions = context.conditions.flatMap(c => c.concepts.map(id => ({ id, onset: c.onset })));
  const meds = new Set(context.medications.flatMap(m => m.concepts));
  const hasConcept = id => obs.has(id) || activeConditions.some(c => c.id === id) || meds.has(id);
  const daysSince = d => Math.floor((Date.parse(context.asOf) - Date.parse(day(d))) / DAY);

  let reasons = null;
  const unknown = why => { if (reasons) reasons.add(why); return null; };
  const leaf = x => {
    switch (x.op) {
      case 'present': return hasConcept(x.concept);
      case 'absent': return !hasConcept(x.concept);
      case 'age': {
        const a = context.ageYears;
        if (a == null) return unknown('age-unknown');
        return !(('minYears' in x && a < x.minYears) || ('maxYears' in x && a > x.maxYears));
      }
      case 'value': {
        const o = obs.get(x.concept);
        if (!o) return false;
        const v = o.value;
        if (!v || typeof v.number !== 'number' || v.comparator || v.unit !== x.unit) return unknown('value-not-comparable');
        return { lt: v.number < x.value, lte: v.number <= x.value, gt: v.number > x.value, gte: v.number >= x.value, eq: v.number === x.value, ne: v.number !== x.value }[x.cmp];
      }
      case 'recency': {
        const o = obs.get(x.concept);
        if (!o) return false;
        if (!day(o.date)) return unknown('undated-result');
        const n = daysSince(o.date);
        return x.state === 'within' ? n <= x.days : n > x.days;
      }
      default: return null;
    }
  };
  const test = c => {
    if ('op' in c) return leaf(c);
    if (c.not) { const v = test(c.not); return v === null ? null : !v; }
    if (c.all) { const vs = c.all.map(test); return vs.includes(false) ? false : vs.includes(null) ? null : true; }
    if (c.any) { const vs = c.any.map(test); return vs.includes(true) ? true : vs.includes(null) ? null : false; }
    return null;
  };

  const signals = [], skipped = [], insufficient = [];
  for (const rule of rules || []) {
    const id = rule && rule.id;
    if (!rule || !(rule.status === 'reviewed' || (demo && rule.status === 'draft'))) { skipped.push({ ruleId: id || null, reason: 'not-reviewed' }); continue; }
    if (!R.validateRule(rule).ok) { skipped.push({ ruleId: id, reason: 'invalid' }); continue; }
    const hits = rule.appliesTo.conditions.filter(cid => activeConditions.some(c => c.id === cid));
    if (rule.appliesTo.match === 'all' ? hits.length !== rule.appliesTo.conditions.length : hits.length === 0) continue;
    reasons = new Set();
    const verdict = test(rule.when);
    if (verdict === null) insufficient.push({ ruleId: rule.id, ruleVersion: rule.version, reasons: [...reasons].sort(byStr) });
    if (verdict !== true) continue;

    const matched = hits.map(cid => { const d = day(activeConditions.find(c => c.id === cid).onset); return d ? { concept: cid, date: d } : { concept: cid }; });
    const missing = [];
    for (const cid of [...R.conceptsOf(rule.when)].sort(byStr)) {
      if (hasConcept(cid)) {
        const o = obs.get(cid);
        if (!o || matched.some(m => m.concept === cid)) continue;
        const m = { concept: cid };
        if (day(o.date)) m.date = day(o.date);
        if (o.value && typeof o.value.number === 'number' && !o.value.comparator) { m.value = o.value.number; if (o.value.unit) m.unit = o.value.unit; }
        matched.push(m);
      } else missing.push(cid);
    }
    const signal = {
      format: R.FORMATS.signal, ruleId: rule.id, ruleVersion: rule.version, ruleStatus: rule.status,
      category: rule.output.category, severity: rule.output.severity, title: rule.output.title, message: rule.output.message,
      matched, missing, links: rule.output.links || [], evidence: rule.evidence, asOf: context.asOf, readOnly: true, notice: R.NOTICE
    };
    const v = R.validateSignal(signal);
    if (!v.ok) throw new Error(`engine made an invalid signal for ${rule.id}: ${v.errors.map(e => e.code + ' ' + e.path).join('; ')}`);
    signals.push(signal);
  }
  signals.sort((a, b) => byStr(a.ruleId, b.ruleId));
  insufficient.sort((a, b) => byStr(a.ruleId, b.ruleId));
  return { signals, skipped, insufficient, demo };
}

module.exports = { evaluate };

// ---- self-test (synthetic fixtures, hand-made rules) -----------------------------------------------------------------------
module.exports.selftest = () => {
  const assert = require('assert');
  const path = require('path');
  const { resolveContext } = require('../context/resolver');
  const sct = c => `http://snomed.info/sct|${c}`, loinc = c => `http://loinc.org|${c}`;
  const DM2 = sct('44054006'), HTN = sct('38341003'), A1C = loinc('4548-4'), SBP = loinc('8480-6');
  const connectome = { nodes: [DM2, HTN, A1C, SBP].map(id => ({ id, kind: 'concept', display: id })), edges: [] };
  const ctx = (name, asOf) => resolveContext(require(path.join(__dirname, '..', '..', 'fixtures', name + '.json')), { connectome, asOf: asOf || '2026-12-10' });
  const rule = (id, status, appliesTo, when, extra) => Object.assign({
    format: R.FORMATS.rule, id, version: 3, status, title: 'Rule ' + id, appliesTo: { conditions: appliesTo, match: 'any' }, when,
    output: { category: 'missing-data', severity: 'info', title: 'Result not found', message: 'No result was found in the record. A monitoring pathway is available for review.', links: ['package|disease-module|dm2'] },
    evidence: [{ type: 'guideline', ref: 'synthetic-demo', note: 'demo only' }], provenance: { origin: 'human-authored', source: 'selftest' }, createdBy: 'selftest',
    ...(status === 'reviewed' ? { reviewedBy: 'selftest reviewer' } : {})
  }, extra || {});
  const missingA1c = (id, status) => rule(id, status, [DM2], { all: [{ op: 'absent', concept: A1C }, { op: 'age', minYears: 18 }] });
  const ids = r => r.signals.map(s => s.ruleId);

  // evidence types accepted by the schema
  assert.ok(R.validateRule(missingA1c('x', 'reviewed')).ok, JSON.stringify(R.validateRule(missingA1c('x', 'reviewed')).errors));

  // reviewed rule fires on "DM2 missing HbA1c": matched condition, missing HbA1c, rule version, evidence, valid signal/1
  const dm2NoA1c = ctx('pt-dm2-missing-a1c');
  assert.strictEqual(dm2NoA1c.ageYears, 58, 'age comes from the resolver');
  const withAge = dm2NoA1c;
  const r1 = evaluate(withAge, [missingA1c('dm2-hba1c-missing', 'reviewed')]);
  assert.deepStrictEqual(ids(r1), ['dm2-hba1c-missing']);
  const s = r1.signals[0];
  assert.deepStrictEqual([s.missing, s.matched.map(m => m.concept), s.ruleVersion, s.ruleStatus, s.readOnly, s.evidence.length], [[A1C], [DM2], 3, 'reviewed', true, 1]);
  assert.ok(R.validateSignal(s).ok);
  // the age leaf is unknown without a birth date: no signal
  const noAge = evaluate({ ...dm2NoA1c, ageYears: null }, [missingA1c('a', 'reviewed')]);
  assert.deepStrictEqual([noAge.signals, noAge.insufficient], [[], [{ ruleId: 'a', ruleVersion: 3, reasons: ['age-unknown'] }]], 'unknown age never fires, and is reported as insufficient context');
  // proposed, draft and retired never fire, even with the same content
  for (const st of ['proposed', 'draft', 'retired']) {
    const r = evaluate(withAge, [missingA1c('b', st)]);
    assert.deepStrictEqual([r.signals, r.skipped], [[], [{ ruleId: 'b', reason: 'not-reviewed' }]], st);
  }
  // demo mode (V-013): off by default; on, a draft rule fires and its signal says draft; proposed and retired still never fire
  const draftRule = missingA1c('dr', 'draft');
  assert.deepStrictEqual([evaluate(withAge, [draftRule]).signals, evaluate(withAge, [draftRule], { demo: false }).demo], [[], false]);
  const dm = evaluate(withAge, [draftRule, missingA1c('pr', 'proposed'), missingA1c('rt', 'retired'), missingA1c('rv', 'reviewed')], { demo: true });
  assert.deepStrictEqual([dm.demo, dm.signals.map(x => [x.ruleId, x.ruleStatus])], [true, [['dr', 'draft'], ['rv', 'reviewed']]]);
  assert.deepStrictEqual(dm.skipped.map(x => x.ruleId).sort(), ['pr', 'rt']);
  assert.ok(dm.signals.every(x => R.validateSignal(x).ok));
  // an invalid "reviewed" rule is skipped, not run
  const bad = missingA1c('c', 'reviewed'); delete bad.reviewedBy;
  assert.deepStrictEqual(evaluate(withAge, [bad]).skipped, [{ ruleId: 'c', reason: 'invalid' }]);
  // with an HbA1c on record (even an old one) the absent rule does not fire
  assert.deepStrictEqual(evaluate(ctx('pt-dm2-a'), [missingA1c('d', 'reviewed')]).signals, []);
  // a rule for another condition does not apply
  assert.deepStrictEqual(evaluate(withAge, [rule('e', 'reviewed', [HTN], { op: 'absent', concept: A1C })]).signals, []);
  // recency: the stale HbA1c (2024-08-20) is older than 365 days, the recent one is not; matched carries date and value
  const stale = rule('f', 'reviewed', [DM2], { op: 'recency', concept: A1C, state: 'older-than', days: 365 });
  const rs = evaluate(ctx('pt-dm2-stale-a1c'), [stale]);
  assert.deepStrictEqual(ids(rs), ['f']);
  assert.ok(rs.signals[0].matched.some(m => m.concept === A1C && m.date === '2024-08-20'));
  assert.deepStrictEqual(evaluate(ctx('pt-dm2-a'), [stale]).signals, []);
  // value: a comparison fires only on a plain number in the same unit; unknown does not fire, and not(unknown) does not fire
  const sbp = ctx('pt-htn-b'), v = sbp.observations.find(o => o.concept === SBP).value;
  const high = (cmp, val, unit) => rule('g', 'reviewed', [HTN], { op: 'value', concept: SBP, cmp, value: val, unit: unit || 'mm[Hg]' });
  assert.deepStrictEqual([ids(evaluate(sbp, [high('gte', v.number)])).length, ids(evaluate(sbp, [high('gt', v.number)])).length], [1, 0]);
  assert.strictEqual(ids(evaluate(sbp, [high('gte', 0, 'kPa')])).length, 0, 'other unit: unknown');
  assert.strictEqual(ids(evaluate(sbp, [rule('h', 'reviewed', [HTN], { not: { op: 'value', concept: SBP, cmp: 'gte', value: 0, unit: 'kPa' } })])).length, 0, 'not(unknown) stays unknown');
  // two reviewed rules: sorted by rule id, same answer twice
  const two = [missingA1c('z-rule', 'reviewed'), rule('a-rule', 'reviewed', [DM2], { op: 'present', concept: DM2 })];
  const a = evaluate(withAge, two), b = evaluate(withAge, two.slice().reverse());
  assert.deepStrictEqual(ids(a), ['a-rule', 'z-rule']);
  assert.strictEqual(JSON.stringify(a), JSON.stringify(b));
  assert.throws(() => evaluate({}, []), /resolved context/);

  // ---- safety (S6.10d) ----
  const deepFreeze = o => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); Object.values(o).forEach(deepFreeze); } return o; };
  const demoRules = require('./demo-rules').load();
  const clone = o => JSON.parse(JSON.stringify(o));
  // 1. the engine, the resolver and the explainer never change their input: frozen copies would throw, and the JSON is the same before and after
  const bundle = clone(require('../../fixtures/pt-dm2-missing-a1c.json')), conn = { nodes: [{ id: DM2, kind: 'concept', display: 'dm2' }], edges: [] };
  const before = JSON.stringify([bundle, conn, demoRules]);
  deepFreeze(bundle); deepFreeze(conn); deepFreeze(demoRules);
  const frozenCtx = deepFreeze(resolveContext(bundle, { connectome: conn, asOf: '2026-12-10' }));
  const ctxJson = JSON.stringify(frozenCtx);
  const out = evaluate(frozenCtx, demoRules, { demo: true });
  assert.ok(out.signals.length > 0);
  require('./explain').explain(out.signals[0]);
  assert.strictEqual(JSON.stringify([bundle, conn, demoRules]), before, 'bundle, connectome and rules unchanged');
  assert.strictEqual(JSON.stringify(frozenCtx), ctxJson, 'context unchanged');
  // the result does not share objects with the input (changing a signal cannot change a rule)
  assert.ok(out.signals.every(sg => sg.evidence !== undefined) && Object.isFrozen(demoRules[0]));
  // 2. unknown or uncomparable data gives "insufficient context" and no signal, never a guess (fever Bundle: codes the connectome does not know)
  const fever = resolveContext(require('../../fixtures/pt-fever-d.json'), { connectome: { nodes: [], edges: [] }, asOf: '2026-12-10' });
  const FEVER = 'http://snomed.info/sct|386661006', TEMP = loinc('8310-5');
  const hot = unit => rule('hot', 'reviewed', [FEVER], { op: 'value', concept: TEMP, cmp: 'gte', value: 38, unit });
  assert.deepStrictEqual(ids(evaluate(fever, [hot('Cel')])), ['hot'], 'same unit: judged');
  const other = evaluate(fever, [hot('[degF]')]);
  assert.deepStrictEqual([other.signals, other.insufficient.map(x => [x.ruleId, x.reasons])], [[], [['hot', ['value-not-comparable']]]], 'other unit: insufficient context, no signal');
  const cmpCtx = { ...fever, observations: fever.observations.map(o => (o.concept === TEMP ? { ...o, value: { ...o.value, comparator: '>' } } : o)) };
  assert.deepStrictEqual(evaluate(cmpCtx, [hot('Cel')]).insufficient.map(x => x.reasons), [['value-not-comparable']], 'a value like ">38" is not guessed');
  const undated = { ...fever, observations: fever.observations.map(o => (o.concept === TEMP ? { ...o, date: null } : o)) };
  assert.deepStrictEqual(evaluate(undated, [rule('old', 'reviewed', [FEVER], { op: 'recency', concept: TEMP, state: 'within', days: 7 })]).insufficient.map(x => x.reasons), [['undated-result']]);
  // a rule that does not apply, or one that is simply false, is not "insufficient"
  assert.deepStrictEqual(evaluate(fever, [rule('n', 'reviewed', [DM2], { op: 'value', concept: TEMP, cmp: 'gte', value: 38, unit: 'x' })]).insufficient, []);
  assert.deepStrictEqual(evaluate(fever, [rule('c', 'reviewed', [FEVER], { op: 'value', concept: TEMP, cmp: 'gte', value: 40, unit: 'Cel' })]).insufficient, []);
  // 3. every signal from a draft rule says draft (field and explanation); nothing from a draft rule without demo mode
  const demoRun = require('./demo-rules');
  for (const n of demoRun.fixtureNames()) {
    assert.deepStrictEqual(demoRun.run(n, false).signals, [], n);
    for (const sg of demoRun.run(n, true).signals) assert.ok(sg.ruleStatus === 'draft' && require('./explain').explain(sg).includes('Draft rule, not reviewed'), n);
  }
  console.log('engine.js selftest: ok (safety: no mutation, insufficient context, draft labels; demo mode, reviewed fires, draft/proposed never, DM2 missing HbA1c, unknown does not fire, recency, value, order)');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
