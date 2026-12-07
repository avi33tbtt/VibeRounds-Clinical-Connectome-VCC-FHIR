'use strict';
// VCC-FHIR signal contracts (T-012): signal-rule/1 (what may fire) and signal/1 (what the engine returns). Pure, no dependencies.
//   validateRule(x) / validateSignal(x)  ->  { ok, errors: [{ code, path, message }] }
//   findOrderWording(text)               ->  list of order-like words found (also used by T-063)
// A rule's condition is DATA from a closed grammar, never code: leaves present, absent, value, age, recency; combinators all, any, not.
// Anything else (strings, "expr", "script", functions) is refused. Signals are read-only and explainable.
// Self-test:  node src/signals/rule-schema.js --selftest

const { SYSTEMS, EVIDENCE_TYPES, _kit } = require('../connectome/schema');
const { isObj, isStr, ctx, shape, str, oneOf, done, RE } = _kit;

const FORMATS = { rule: 'vcc-fhir/signal-rule/1', signal: 'vcc-fhir/signal/1' };
const RULE_STATUSES = ['draft', 'reviewed', 'retired'];
const RULE_ORIGINS = ['human-authored', 'marketplace-package'];
const CATEGORIES = ['monitoring', 'missing-data', 'pathway', 'analytics', 'context'];
const SEVERITIES = ['info', 'attention'];
const MATCH_MODES = ['any', 'all'];
const CMP = ['lt', 'lte', 'gt', 'gte', 'eq', 'ne'];
const RECENCY_STATES = ['within', 'older-than'];
const LEAF_OPS = ['present', 'absent', 'value', 'age', 'recency'];
const COMBINATORS = ['all', 'any', 'not'];
const PACKAGE_TYPES = ['pathway', 'analytic', 'disease-module', 'profile'];
const LIMITS = { depth: 4, nodes: 20, children: 10, days: 3650, age: 130 };
const FORBIDDEN_KEYS = ['expr', 'expression', 'code', 'script', 'js', 'eval', 'function', 'fn', 'sql', 'jsonlogic', 'cql', 'fhirpath', 'regex', 'lambda'];
const NOTICE = 'Prototype. Synthetic data. Not for clinical use. Read-only information, not an order.';
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const PKG_RE = /^package\|(pathway|analytic|disease-module|profile)\|[a-z0-9][a-z0-9-]*$/;

// Words that turn information into an instruction. Rule text and signal text must not contain them.
const ORDER_WORDS = ['order', 'prescribe', 'start', 'stop', 'discontinue', 'initiate', 'titrate', 'increase', 'decrease', 'administer', 'must', 'should'];
const ORDER_RE = new RegExp('\\b(' + ORDER_WORDS.join('|') + ')\\b', 'gi');
const findOrderWording = text => [...new Set((String(text || '').match(ORDER_RE) || []).map(w => w.toLowerCase()))];

// "<system URI>|<code>" -> { system, code } or null
function parseConceptId(id) {
  if (typeof id !== 'string') return null;
  const i = id.indexOf('|');
  if (i < 1) return null;
  const system = id.slice(0, i), code = id.slice(i + 1);
  return Object.values(SYSTEMS).includes(system) && RE.code.test(code) ? { system, code } : null;
}
function conceptRef(c, v, path, { systems } = {}) {
  const p = parseConceptId(v);
  if (!p) { c.add('bad-concept-id', path, 'must be "<system URI>|<code>" with a known system'); return false; }
  if (systems && !systems.includes(p.system)) { c.add('wrong-concept-system', path, `must use system: ${systems.join(' or ')}`); return false; }
  return true;
}
const num = (c, v, path, { min, max, int = true, label }) => {
  if (typeof v !== 'number' || !Number.isFinite(v) || (int && !Number.isInteger(v)) || v < min || v > max) { c.add('bad-value', path, `${label || 'value'} must be ${int ? 'an integer' : 'a number'} from ${min} to ${max}`); return false; }
  return true;
};

// ---- condition tree -----------------------------------------------------------------------------------------------------
function checkCondition(c, x, path, depth, counter) {
  counter.n++;
  if (counter.n === LIMITS.nodes + 1) c.add('condition-too-large', path, `a condition may have at most ${LIMITS.nodes} parts`);
  if (typeof x === 'string' || typeof x === 'function') return c.add('free-form-expression', path, 'conditions are structured data, not text or code');
  if (!isObj(x)) return c.add('not-object', path, 'condition must be an object');
  const bad = Object.keys(x).filter(k => FORBIDDEN_KEYS.includes(k.toLowerCase()));
  if (bad.length) return c.add('free-form-expression', `${path}.${bad[0]}`, `"${bad[0]}" suggests free-form code, which is not allowed`);
  if (depth > LIMITS.depth) return c.add('condition-too-deep', path, `conditions may nest at most ${LIMITS.depth} levels`);

  const keys = Object.keys(x);
  if ('op' in x) {
    if (!oneOf(c, x.op, LEAF_OPS, `${path}.op`, 'unknown-op')) return;
    const L = (req, opt = []) => shape(c, x, path, ['op', ...req], opt);
    switch (x.op) {
      case 'present': case 'absent':
        if (L(['concept'])) conceptRef(c, x.concept, `${path}.concept`);
        break;
      case 'value':
        if (L(['concept', 'cmp', 'value', 'unit'])) {
          conceptRef(c, x.concept, `${path}.concept`, { systems: [SYSTEMS.loinc] });
          oneOf(c, x.cmp, CMP, `${path}.cmp`);
          num(c, x.value, `${path}.value`, { min: -1e9, max: 1e9, int: false, label: 'value' });
          str(c, x.unit, `${path}.unit`, { max: 40, label: 'unit' });
        }
        break;
      case 'age':
        if (L([], ['minYears', 'maxYears'])) {
          if (!('minYears' in x) && !('maxYears' in x)) c.add('missing-field', path, 'age needs minYears and/or maxYears');
          for (const k of ['minYears', 'maxYears']) if (k in x) num(c, x[k], `${path}.${k}`, { min: 0, max: LIMITS.age, label: k });
          if (Number.isInteger(x.minYears) && Number.isInteger(x.maxYears) && x.minYears > x.maxYears) c.add('bad-value', path, 'minYears cannot exceed maxYears');
        }
        break;
      case 'recency':
        if (L(['concept', 'state', 'days'])) {
          conceptRef(c, x.concept, `${path}.concept`);
          oneOf(c, x.state, RECENCY_STATES, `${path}.state`);
          num(c, x.days, `${path}.days`, { min: 1, max: LIMITS.days, label: 'days' });
        }
        break;
    }
    return;
  }
  const comb = keys.filter(k => COMBINATORS.includes(k));
  if (comb.length !== 1 || keys.length !== 1) {
    c.add(keys.length && !comb.length ? 'unknown-property' : 'bad-value', path, `a condition has either "op" (${LEAF_OPS.join(', ')}) or exactly one of: ${COMBINATORS.join(', ')}`);
    return;
  }
  const k = comb[0], v = x[k];
  if (k === 'not') return checkCondition(c, v, `${path}.not`, depth + 1, counter);
  if (!Array.isArray(v) || v.length < 1 || v.length > LIMITS.children) return c.add('bad-value', `${path}.${k}`, `${k} needs 1 to ${LIMITS.children} conditions`);
  v.forEach((child, i) => checkCondition(c, child, `${path}.${k}[${i}]`, depth + 1, counter));
}

// Every concept id used by a condition (for the engine's "inputs matched / missing" report).
function conceptsOf(cond, out = new Set()) {
  if (!isObj(cond)) return out;
  if (typeof cond.concept === 'string') out.add(cond.concept);
  if (cond.not) conceptsOf(cond.not, out);
  for (const k of ['all', 'any']) if (Array.isArray(cond[k])) cond[k].forEach(ch => conceptsOf(ch, out));
  return out;
}

// ---- rule ---------------------------------------------------------------------------------------------------------------
function checkEvidence(c, ev, path) {
  if (!Array.isArray(ev)) return c.add('bad-type', path, 'evidence must be an array');
  ev.forEach((e, i) => {
    const p = `${path}[${i}]`;
    if (!shape(c, e, p, ['type', 'ref'], ['note'])) return;
    oneOf(c, e.type, EVIDENCE_TYPES, `${p}.type`, 'unknown-evidence-type');
    str(c, e.ref, `${p}.ref`, { label: 'ref' });
    if ('note' in e) str(c, e.note, `${p}.note`, { label: 'note' });
  });
}
function checkWording(c, text, path) {
  const w = findOrderWording(text);
  if (w.length) c.add('order-wording', path, `wording must inform, not instruct; found: ${w.join(', ')}`);
}

function checkRule(c, r, path) {
  if (!shape(c, r, path, ['format', 'id', 'version', 'status', 'title', 'appliesTo', 'when', 'output', 'evidence', 'provenance', 'createdBy'], ['reviewedBy'])) return;
  if (r.format !== FORMATS.rule) c.add('bad-format', `${path}.format`, `format must be "${FORMATS.rule}"`);
  str(c, r.id, `${path}.id`, { re: RE.key, max: 100, label: 'id' });
  if (!Number.isInteger(r.version) || r.version < 1) c.add('bad-value', `${path}.version`, 'version must be an integer >= 1');
  const stOk = oneOf(c, r.status, RULE_STATUSES, `${path}.status`, 'unknown-status');
  str(c, r.title, `${path}.title`, { max: 200, label: 'title' });
  checkWording(c, r.title, `${path}.title`);

  if (shape(c, r.appliesTo, `${path}.appliesTo`, ['conditions', 'match'])) {
    oneOf(c, r.appliesTo.match, MATCH_MODES, `${path}.appliesTo.match`);
    const cs = r.appliesTo.conditions;
    if (!Array.isArray(cs) || cs.length < 1 || cs.length > 10) c.add('bad-value', `${path}.appliesTo.conditions`, 'conditions needs 1 to 10 concept ids');
    else cs.forEach((id, i) => conceptRef(c, id, `${path}.appliesTo.conditions[${i}]`, { systems: [SYSTEMS.snomed, SYSTEMS.icd10] }));
  }

  checkCondition(c, r.when, `${path}.when`, 1, { n: 0 });

  if (shape(c, r.output, `${path}.output`, ['category', 'severity', 'title', 'message'], ['links'])) {
    oneOf(c, r.output.category, CATEGORIES, `${path}.output.category`);
    oneOf(c, r.output.severity, SEVERITIES, `${path}.output.severity`);
    for (const k of ['title', 'message']) if (str(c, r.output[k], `${path}.output.${k}`, { max: k === 'title' ? 200 : 600, label: k })) checkWording(c, r.output[k], `${path}.output.${k}`);
    if ('links' in r.output) {
      if (!Array.isArray(r.output.links) || r.output.links.length > 10) c.add('bad-value', `${path}.output.links`, 'links must be an array of at most 10 package node ids');
      else r.output.links.forEach((l, i) => { if (typeof l !== 'string' || !PKG_RE.test(l)) c.add('bad-package-link', `${path}.output.links[${i}]`, 'must be a package node id: package|<type>|<key>'); });
    }
  }

  checkEvidence(c, r.evidence, `${path}.evidence`);
  if (shape(c, r.provenance, `${path}.provenance`, ['origin', 'source'], ['sourceVersion'])) {
    oneOf(c, r.provenance.origin, RULE_ORIGINS, `${path}.provenance.origin`);
    str(c, r.provenance.source, `${path}.provenance.source`, { label: 'source' });
    if ('sourceVersion' in r.provenance) str(c, r.provenance.sourceVersion, `${path}.provenance.sourceVersion`, { max: 64, label: 'sourceVersion' });
  }
  str(c, r.createdBy, `${path}.createdBy`, { max: 100, label: 'createdBy' });
  if ('reviewedBy' in r) str(c, r.reviewedBy, `${path}.reviewedBy`, { max: 100, label: 'reviewedBy' });
  if (stOk && r.status === 'draft' && 'reviewedBy' in r) c.add('reviewer-not-allowed', `${path}.reviewedBy`, 'a draft rule cannot carry reviewedBy');
  if (stOk && r.status === 'reviewed') {
    if (!('reviewedBy' in r)) c.add('reviewer-required', `${path}.reviewedBy`, 'a reviewed rule needs reviewedBy');
    if (Array.isArray(r.evidence) && r.evidence.length === 0) c.add('evidence-required', `${path}.evidence`, 'a reviewed rule needs at least one evidence entry');
    if (isObj(r.provenance) && r.provenance.origin !== 'human-authored') c.add('origin-status-mismatch', `${path}.provenance.origin`, 'a reviewed rule must be human-authored');
  }
}
const validateRule = r => { const c = ctx(); checkRule(c, r, '$'); return done(c); };

// ---- signal (engine output) ---------------------------------------------------------------------------------------------
function checkSignal(c, s, path) {
  if (!shape(c, s, path, ['format', 'ruleId', 'ruleVersion', 'ruleStatus', 'category', 'severity', 'title', 'message', 'matched', 'missing', 'links', 'evidence', 'asOf', 'readOnly', 'notice'])) return;
  if (s.format !== FORMATS.signal) c.add('bad-format', `${path}.format`, `format must be "${FORMATS.signal}"`);
  str(c, s.ruleId, `${path}.ruleId`, { re: RE.key, max: 100, label: 'ruleId' });
  if (!Number.isInteger(s.ruleVersion) || s.ruleVersion < 1) c.add('bad-value', `${path}.ruleVersion`, 'ruleVersion must be an integer >= 1');
  oneOf(c, s.ruleStatus, ['draft', 'reviewed'], `${path}.ruleStatus`, 'unknown-status');   // a retired rule never fires
  oneOf(c, s.category, CATEGORIES, `${path}.category`);
  oneOf(c, s.severity, SEVERITIES, `${path}.severity`);
  for (const k of ['title', 'message']) if (str(c, s[k], `${path}.${k}`, { max: 600, label: k })) checkWording(c, s[k], `${path}.${k}`);
  if (!Array.isArray(s.matched)) c.add('bad-type', `${path}.matched`, 'matched must be an array');
  else s.matched.forEach((m, i) => {
    const p = `${path}.matched[${i}]`;
    if (!shape(c, m, p, ['concept'], ['date', 'value', 'unit'])) return;
    conceptRef(c, m.concept, `${p}.concept`);
    if ('date' in m && !(typeof m.date === 'string' && DATE_RE.test(m.date))) c.add('bad-value', `${p}.date`, 'date must be YYYY-MM-DD');
    if ('value' in m) num(c, m.value, `${p}.value`, { min: -1e9, max: 1e9, int: false, label: 'value' });
    if ('unit' in m) str(c, m.unit, `${p}.unit`, { max: 40, label: 'unit' });
  });
  if (!Array.isArray(s.missing)) c.add('bad-type', `${path}.missing`, 'missing must be an array');
  else s.missing.forEach((id, i) => conceptRef(c, id, `${path}.missing[${i}]`));
  if (!Array.isArray(s.links)) c.add('bad-type', `${path}.links`, 'links must be an array');
  else s.links.forEach((l, i) => { if (typeof l !== 'string' || !PKG_RE.test(l)) c.add('bad-package-link', `${path}.links[${i}]`, 'must be a package node id'); });
  checkEvidence(c, s.evidence, `${path}.evidence`);
  if (!(typeof s.asOf === 'string' && DATE_RE.test(s.asOf))) c.add('bad-value', `${path}.asOf`, 'asOf must be YYYY-MM-DD (the evaluation date; given, never read from the clock)');
  if (s.readOnly !== true) c.add('bad-value', `${path}.readOnly`, 'readOnly must be true');
  if (!isStr(s.notice) || s.notice !== NOTICE) c.add('bad-value', `${path}.notice`, 'notice must be the standard prototype notice');
}
const validateSignal = s => { const c = ctx(); checkSignal(c, s, '$'); return done(c); };

// ---- JSON Schema (documentation; generated) -----------------------------------------------------------------------------
function jsonSchemas() {
  const S = (extra = {}) => Object.assign({ type: 'string', minLength: 1 }, extra);
  const conceptId = { type: 'string', pattern: '^(' + Object.values(SYSTEMS).map(u => u.replace(/[.]/g, '\\.')).join('|') + ')\\|[^\\s|]+$' };
  const ev = { type: 'array', items: { type: 'object', additionalProperties: false, required: ['type', 'ref'], properties: { type: { enum: EVIDENCE_TYPES }, ref: S(), note: S() } } };
  const links = { type: 'array', items: { type: 'string', pattern: PKG_RE.source } };
  const sch = 'https://json-schema.org/draft/2020-12/schema';
  const cond = {
    oneOf: [
      { type: 'object', additionalProperties: false, required: ['op', 'concept'], properties: { op: { enum: ['present', 'absent'] }, concept: conceptId } },
      { type: 'object', additionalProperties: false, required: ['op', 'concept', 'cmp', 'value', 'unit'], properties: { op: { const: 'value' }, concept: conceptId, cmp: { enum: CMP }, value: { type: 'number' }, unit: S({ maxLength: 40 }) } },
      { type: 'object', additionalProperties: false, required: ['op'], anyOf: [{ required: ['minYears'] }, { required: ['maxYears'] }],
        properties: { op: { const: 'age' }, minYears: { type: 'integer', minimum: 0, maximum: LIMITS.age }, maxYears: { type: 'integer', minimum: 0, maximum: LIMITS.age } } },
      { type: 'object', additionalProperties: false, required: ['op', 'concept', 'state', 'days'], properties: { op: { const: 'recency' }, concept: conceptId, state: { enum: RECENCY_STATES }, days: { type: 'integer', minimum: 1, maximum: LIMITS.days } } },
      { type: 'object', additionalProperties: false, required: ['all'], properties: { all: { type: 'array', minItems: 1, maxItems: LIMITS.children, items: { $ref: '#/$defs/condition' } } } },
      { type: 'object', additionalProperties: false, required: ['any'], properties: { any: { type: 'array', minItems: 1, maxItems: LIMITS.children, items: { $ref: '#/$defs/condition' } } } },
      { type: 'object', additionalProperties: false, required: ['not'], properties: { not: { $ref: '#/$defs/condition' } } }
    ]
  };
  const rule = {
    $schema: sch, $id: FORMATS.rule, title: 'VCC-FHIR signal rule',
    description: `Conditions are a closed grammar (no code). Limits: depth ${LIMITS.depth}, ${LIMITS.nodes} parts. Order-like wording is refused by the JS validator, which also enforces status rules (reviewed needs reviewedBy, evidence, human origin). Only reviewed rules fire unless the engine is run in explicit demo mode.`,
    type: 'object', additionalProperties: false, required: ['format', 'id', 'version', 'status', 'title', 'appliesTo', 'when', 'output', 'evidence', 'provenance', 'createdBy'],
    $defs: { condition: cond },
    properties: {
      format: { const: FORMATS.rule }, id: S({ pattern: RE.key.source, maxLength: 100 }), version: { type: 'integer', minimum: 1 }, status: { enum: RULE_STATUSES }, title: S({ maxLength: 200 }),
      appliesTo: { type: 'object', additionalProperties: false, required: ['conditions', 'match'], properties: { conditions: { type: 'array', minItems: 1, maxItems: 10, items: conceptId }, match: { enum: MATCH_MODES } } },
      when: { $ref: '#/$defs/condition' },
      output: { type: 'object', additionalProperties: false, required: ['category', 'severity', 'title', 'message'],
        properties: { category: { enum: CATEGORIES }, severity: { enum: SEVERITIES }, title: S({ maxLength: 200 }), message: S({ maxLength: 600 }), links } },
      evidence: ev,
      provenance: { type: 'object', additionalProperties: false, required: ['origin', 'source'], properties: { origin: { enum: RULE_ORIGINS }, source: S(), sourceVersion: S({ maxLength: 64 }) } },
      createdBy: S({ maxLength: 100 }), reviewedBy: S({ maxLength: 100 })
    }
  };
  const signal = {
    $schema: sch, $id: FORMATS.signal, title: 'VCC-FHIR signal (engine output)',
    description: 'Read-only, explainable result of one rule for one patient context. Retired rules never produce signals. asOf is the evaluation date supplied to the engine.',
    type: 'object', additionalProperties: false, required: ['format', 'ruleId', 'ruleVersion', 'ruleStatus', 'category', 'severity', 'title', 'message', 'matched', 'missing', 'links', 'evidence', 'asOf', 'readOnly', 'notice'],
    properties: {
      format: { const: FORMATS.signal }, ruleId: S({ pattern: RE.key.source }), ruleVersion: { type: 'integer', minimum: 1 }, ruleStatus: { enum: ['draft', 'reviewed'] },
      category: { enum: CATEGORIES }, severity: { enum: SEVERITIES }, title: S({ maxLength: 600 }), message: S({ maxLength: 600 }),
      matched: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['concept'],
        properties: { concept: conceptId, date: { type: 'string', pattern: DATE_RE.source }, value: { type: 'number' }, unit: S({ maxLength: 40 }) } } },
      missing: { type: 'array', items: conceptId }, links, evidence: ev,
      asOf: { type: 'string', pattern: DATE_RE.source }, readOnly: { const: true }, notice: { const: NOTICE }
    }
  };
  return { 'signal-rule.schema.json': rule, 'signal.schema.json': signal };
}

module.exports = {
  FORMATS, RULE_STATUSES, RULE_ORIGINS, CATEGORIES, SEVERITIES, MATCH_MODES, CMP, RECENCY_STATES, LEAF_OPS, COMBINATORS, LIMITS, NOTICE, ORDER_WORDS,
  parseConceptId, findOrderWording, conceptsOf, validateRule, validateSignal, jsonSchemas
};

// ---- self-test ----------------------------------------------------------------------------------------------------------
module.exports.selftest = () => {
  const assert = require('assert');
  const fs = require('fs');
  const path = require('path');
  const clone = x => JSON.parse(JSON.stringify(x));
  const DM2 = 'http://snomed.info/sct|44054006', A1C = 'http://loinc.org|4548-4', SBP = 'http://loinc.org|8480-6';
  const PKG = 'package|disease-module|dm2';

  const rule = {
    format: FORMATS.rule, id: 'dm2-hba1c-missing', version: 1, status: 'draft', title: 'No HbA1c result found for a patient with type 2 diabetes',
    appliesTo: { conditions: [DM2], match: 'any' },
    when: { all: [{ op: 'absent', concept: A1C }, { op: 'age', minYears: 18 }] },
    output: { category: 'missing-data', severity: 'info', title: 'HbA1c result not found', message: 'No HbA1c result was found in the record. A diabetes monitoring pathway is available for review.', links: [PKG] },
    evidence: [], provenance: { origin: 'human-authored', source: 'docs/examples' }, createdBy: 'example-author'
  };
  const reviewed = Object.assign(clone(rule), { status: 'reviewed', reviewedBy: 'reviewer-1', evidence: [{ type: 'other', ref: 'illustrative example', note: 'not clinical evidence' }] });
  const signal = {
    format: FORMATS.signal, ruleId: rule.id, ruleVersion: 1, ruleStatus: 'draft', category: 'missing-data', severity: 'info', title: rule.output.title, message: rule.output.message,
    matched: [{ concept: DM2, date: '2026-01-15' }], missing: [A1C], links: [PKG], evidence: [], asOf: '2026-12-07', readOnly: true, notice: NOTICE
  };

  // good fixtures, including every leaf and combinator
  const leaves = [{ op: 'present', concept: DM2 }, { op: 'absent', concept: A1C }, { op: 'value', concept: SBP, cmp: 'gte', value: 140, unit: 'mm[Hg]' },
    { op: 'age', minYears: 18, maxYears: 90 }, { op: 'age', maxYears: 17 }, { op: 'recency', concept: A1C, state: 'older-than', days: 180 }, { op: 'recency', concept: A1C, state: 'within', days: 90 }];
  for (const l of leaves) { const r = clone(rule); r.when = l; assert.deepStrictEqual(validateRule(r).errors, [], 'leaf ' + JSON.stringify(l)); }
  for (const w of [{ all: leaves.slice(0, 2) }, { any: leaves.slice(0, 2) }, { not: leaves[0] }, { all: [{ any: [leaves[0], { not: leaves[1] }] }, leaves[2]] }]) { const r = clone(rule); r.when = w; assert.deepStrictEqual(validateRule(r).errors, [], 'combinator'); }
  for (const [n, fn, x] of [['draft rule', validateRule, rule], ['reviewed rule', validateRule, reviewed], ['signal', validateSignal, signal]]) assert.deepStrictEqual(fn(x).errors, [], `good: ${n}`);

  const R = rule, S = signal;
  const deep = d => { let w = leaves[0]; for (let i = 0; i < d; i++) w = { not: w }; return w; };
  const wide = n => ({ all: Array.from({ length: n }, () => ({ any: [leaves[0], leaves[1]] })) });
  const bad = [
    // free-form code / expressions
    ['when is a string expression',           validateRule, R, x => { x.when = "labs.hba1c > 9 && age >= 18"; }, 'free-form-expression'],
    ['when has an "expr" key',                validateRule, R, x => { x.when = { expr: 'a > 1' }; }, 'free-form-expression'],
    ['leaf has a "script" key',               validateRule, R, x => { x.when = { op: 'present', concept: DM2, script: 'alert(1)' }; }, 'free-form-expression'],
    ['nested condition is a string',          validateRule, R, x => { x.when = { all: ['present(HbA1c)'] }; }, 'free-form-expression'],
    ['jsonLogic-style key',                   validateRule, R, x => { x.when = { jsonLogic: { '>': [1, 0] } }; }, 'free-form-expression'],
    ['unknown operator',                      validateRule, R, x => { x.when = { op: 'regex', concept: DM2 }; }, 'unknown-op'],
    ['unknown condition keys',                validateRule, R, x => { x.when = { xor: [] }; }, 'unknown-property'],
    ['leaf with extra property',              validateRule, R, x => { x.when = { op: 'present', concept: DM2, weight: 2 }; }, 'unknown-property'],
    ['two combinators in one object',         validateRule, R, x => { x.when = { all: [leaves[0]], any: [leaves[1]] }; }, 'bad-value'],
    ['empty all list',                        validateRule, R, x => { x.when = { all: [] }; }, 'bad-value'],
    ['condition nested too deep',             validateRule, R, x => { x.when = deep(6); }, 'condition-too-deep'],
    ['condition has too many parts',          validateRule, R, x => { x.when = wide(9); }, 'condition-too-large'],
    ['value comparison on a SNOMED concept',  validateRule, R, x => { x.when = { op: 'value', concept: DM2, cmp: 'gt', value: 1, unit: '%' }; }, 'wrong-concept-system'],
    ['value comparison without unit',         validateRule, R, x => { x.when = { op: 'value', concept: A1C, cmp: 'gt', value: 9 }; }, 'missing-field'],
    ['value comparison with text value',      validateRule, R, x => { x.when = { op: 'value', concept: A1C, cmp: 'gt', value: '9', unit: '%' }; }, 'bad-value'],
    ['unknown comparison operator',           validateRule, R, x => { x.when = { op: 'value', concept: A1C, cmp: '>', value: 9, unit: '%' }; }, 'bad-value'],
    ['age with no bounds',                    validateRule, R, x => { x.when = { op: 'age' }; }, 'missing-field'],
    ['age with min above max',                validateRule, R, x => { x.when = { op: 'age', minYears: 80, maxYears: 20 }; }, 'bad-value'],
    ['recency with zero days',                validateRule, R, x => { x.when = { op: 'recency', concept: A1C, state: 'within', days: 0 }; }, 'bad-value'],
    ['recency with unknown state',            validateRule, R, x => { x.when = { op: 'recency', concept: A1C, state: 'recent', days: 30 }; }, 'bad-value'],
    ['concept id without a system',           validateRule, R, x => { x.when = { op: 'present', concept: '4548-4' }; }, 'bad-concept-id'],
    // rule envelope
    ['wrong rule format',                     validateRule, R, x => { x.format = 'vcc-fhir/signal-rule/2'; }, 'bad-format'],
    ['unknown rule status',                   validateRule, R, x => { x.status = 'approved'; }, 'unknown-status'],
    ['reviewed rule without reviewer',        validateRule, reviewed, x => { delete x.reviewedBy; }, 'reviewer-required'],
    ['reviewed rule without evidence',        validateRule, reviewed, x => { x.evidence = []; }, 'evidence-required'],
    ['reviewed rule from a package origin',   validateRule, reviewed, x => { x.provenance.origin = 'marketplace-package'; }, 'origin-status-mismatch'],
    ['draft rule with a reviewer',            validateRule, R, x => { x.reviewedBy = 'r'; }, 'reviewer-not-allowed'],
    ['rule applies to a LOINC concept',       validateRule, R, x => { x.appliesTo.conditions = [A1C]; }, 'wrong-concept-system'],
    ['rule applies to nothing',               validateRule, R, x => { x.appliesTo.conditions = []; }, 'bad-value'],
    ['rule without provenance',               validateRule, R, x => { delete x.provenance; }, 'missing-field'],
    ['unknown output category',               validateRule, R, x => { x.output.category = 'alert'; }, 'bad-value'],
    ['output message gives an order',         validateRule, R, x => { x.output.message = 'Start metformin and increase the dose.'; }, 'order-wording'],
    ['output title says "should"',            validateRule, R, x => { x.output.title = 'Patient should have HbA1c'; }, 'order-wording'],
    ['link is not a package id',              validateRule, R, x => { x.output.links = ['https://example.org']; }, 'bad-package-link'],
    ['extra property on rule',                validateRule, R, x => { x.autoExecute = true; }, 'unknown-property'],
    // signal
    ['signal that is not read-only',          validateSignal, S, x => { x.readOnly = false; }, 'bad-value'],
    ['signal without notice',                 validateSignal, S, x => { x.notice = ''; }, 'bad-value'],
    ['signal from a retired rule',            validateSignal, S, x => { x.ruleStatus = 'retired'; }, 'unknown-status'],
    ['signal with order wording',             validateSignal, S, x => { x.message = 'You must order an HbA1c.'; }, 'order-wording'],
    ['signal with a non-ISO date',            validateSignal, S, x => { x.asOf = '07/12/2026'; }, 'bad-value'],
    ['signal matched value not a number',     validateSignal, S, x => { x.matched = [{ concept: A1C, value: '9' }]; }, 'bad-value'],
    ['signal missing a concept id',           validateSignal, S, x => { x.missing = ['HbA1c']; }, 'bad-concept-id'],
    ['signal without evidence list',          validateSignal, S, x => { delete x.evidence; }, 'missing-field'],
    ['not an object',                         validateRule, R, () => 'oops', 'not-object']
  ];
  assert.ok(bad.length >= 10);
  for (const [name, fn, base, mutate, code] of bad) {
    let x = clone(base); const r = mutate(x); if (r !== undefined) x = r;
    const res = fn(x);
    assert.ok(!res.ok, `bad case must fail: ${name}`);
    assert.ok(res.errors.some(e => e.code === code), `bad case "${name}" expected ${code}, got ${JSON.stringify(res.errors.map(e => e.code))}`);
  }

  // order wording detector
  assert.deepStrictEqual(findOrderWording('Consider reviewing the HbA1c pathway.'), []);
  assert.deepStrictEqual(findOrderWording('You MUST start insulin'), ['must', 'start']);
  assert.deepStrictEqual(findOrderWording('Value has increased'), []);   // "increased" is a report, not an instruction
  // conceptsOf collects every concept a condition reads
  assert.deepStrictEqual([...conceptsOf({ all: [leaves[0], { not: leaves[1] }, { any: [leaves[2]] }] })].sort(), [A1C, DM2, SBP].sort());

  // generated schemas are up to date; examples validate
  const root = path.join(__dirname, '..', '..');
  for (const [file, schema] of Object.entries(jsonSchemas())) {
    const p = path.join(root, 'docs', 'schemas', file);
    assert.ok(fs.existsSync(p), `${file} missing: run node scripts/gen-schemas.js`);
    assert.strictEqual(fs.readFileSync(p, 'utf8'), JSON.stringify(schema, null, 2) + '\n', `${file} is out of date: run node scripts/gen-schemas.js`);
  }
  const ex = f => JSON.parse(fs.readFileSync(path.join(root, 'docs', 'examples', f), 'utf8'));
  assert.deepStrictEqual(validateRule(ex('signal-rule.json')).errors, []);
  assert.deepStrictEqual(validateSignal(ex('signal.json')).errors, []);
  console.log(`rule-schema.js selftest: ok (${bad.length} bad cases)`);
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
