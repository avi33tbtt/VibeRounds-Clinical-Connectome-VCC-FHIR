'use strict';
// SNOMED CT index with IS-A queries (T-021, part a: the index and the demo subset; the RF2 loader is part b, snomed-rf2.js). Pure, no dependencies.
//   const S = require('./snomed');
//   const idx = S.loadSubsetFile('terminology/snomed-demo.json');    // tiny hand-made demo subset, status "unverified"
//   idx.get(code), idx.has(code), idx.lookup(code) -> { system, version, entry }, idx.search('dm2'), idx.toConcept(code)
//   idx.parents(code), idx.children(code), idx.ancestors(code), idx.descendants(code), idx.isA(code, ancestorCode)   (code order, no duplicates)
// Same shape as loinc.js, so src/terminology/pins.js works on it. No SNOMED CT release is in this repo (NOTICE.md, V-006).
// Identifiers are checked with the SNOMED check digit (Verhoeff) and the concept partition ("00" core or "10" extension): this catches a mistyped
// digit, not a wrong meaning. Self-test:  node src/terminology/snomed.js --selftest

const fs = require('fs');
const path = require('path');

const SYSTEM = 'http://snomed.info/sct';
const SUBSET_FORMAT = 'vcc-fhir/terminology-subset/1';
const KINDS = ['root', 'finding', 'disorder', 'procedure', 'substance', 'other'];
const VERSION_RE = /^\S{1,64}$/;

function fail(code, message) { const e = new Error(message); e.code = code; throw e; }

// Verhoeff check (the SNOMED identifier check digit is the last digit).
const D = [[0,1,2,3,4,5,6,7,8,9],[1,2,3,4,0,6,7,8,9,5],[2,3,4,0,1,7,8,9,5,6],[3,4,0,1,2,8,9,5,6,7],[4,0,1,2,3,9,5,6,7,8],[5,9,8,7,6,0,4,3,2,1],[6,5,9,8,7,1,0,4,3,2],[7,6,5,9,8,2,1,0,4,3],[8,7,6,5,9,3,2,1,0,4],[9,8,7,6,5,4,3,2,1,0]];
const P = [[0,1,2,3,4,5,6,7,8,9],[1,5,7,6,2,8,3,0,9,4],[5,8,0,3,7,9,6,1,4,2],[8,9,1,6,0,4,3,5,2,7],[9,4,5,3,1,2,6,8,7,0],[4,2,8,6,5,7,3,9,0,1],[2,7,9,3,8,0,6,4,1,5],[7,0,4,6,9,1,3,2,5,8]];
function verhoeffOk(digits) {
  let c = 0;
  String(digits).split('').reverse().forEach((ch, i) => { c = D[c][P[i % 8][Number(ch)]]; });
  return c === 0;
}
// A concept id: 6 to 18 digits, no leading zero, partition 00 or 10, valid check digit.
function isValidCode(code) {
  if (typeof code !== 'string' || !/^[1-9]\d{5,17}$/.test(code)) return false;
  const partition = code.slice(-3, -1);
  return (partition === '00' || partition === '10') && verhoeffOk(code);
}

const tokens = s => String(s || '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const byCodeOrder = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function makeIndex({ version, source, entries }) {
  const byCode = new Map(entries.map(e => [e.code, e]));
  const sorted = [...byCode.values()].sort((a, b) => byCodeOrder(a.code, b.code));
  const up = new Map(sorted.map(e => [e.code, [...new Set(e.parents || [])].sort(byCodeOrder)]));
  const down = new Map(sorted.map(e => [e.code, []]));
  for (const [code, ps] of up) for (const p of ps) down.get(p).push(code);
  for (const list of down.values()) list.sort(byCodeOrder);
  const need = code => { if (!byCode.has(code)) fail('unknown-code', `SNOMED CT code not in this index: ${code}`); };
  // breadth first over the graph; a code is visited once, so a diamond (two parents, one grandparent) counts the grandparent once
  const walk = (code, edges) => {
    need(code);
    const seen = new Set(), queue = [...edges.get(code)];
    while (queue.length) { const c = queue.shift(); if (seen.has(c)) continue; seen.add(c); queue.push(...edges.get(c)); }
    return [...seen].sort(byCodeOrder);
  };
  const prepared = sorted.map(e => ({ e, terms: (e.terms || []).map(t => String(t).toLowerCase()), words: tokens(e.display) }));

  function search(text, { limit = 10 } = {}) {
    const q = String(text || '').trim().toLowerCase();
    if (!q) return [];
    const toks = tokens(q), hits = [];
    for (const p of prepared) {
      if (p.e.code === q) { hits.push({ entry: p.e, score: 1000 }); continue; }
      if (!toks.length) continue;
      let score = 0, ok = true;
      for (const t of toks) {
        if (p.terms.some(term => tokens(term).includes(t))) score += 5;
        else if (p.words.some(w => w.startsWith(t))) score += 3;
        else if (p.terms.some(term => term.includes(t)) || p.words.some(w => w.includes(t))) score += 1;
        else { ok = false; break; }
      }
      if (ok) hits.push({ entry: p.e, score });
    }
    hits.sort((a, b) => b.score - a.score || a.entry.display.length - b.entry.display.length || byCodeOrder(a.entry.code, b.entry.code));
    return hits.slice(0, Math.max(0, limit)).map(h => h.entry);
  }

  return {
    system: SYSTEM, version, source, size: byCode.size,
    has: code => byCode.has(code),
    get: code => byCode.get(code) || null,
    lookup: code => (byCode.has(code) ? { system: SYSTEM, version, entry: byCode.get(code) } : null),
    all: () => sorted.slice(),
    search,
    parents: code => { need(code); return up.get(code).slice(); },
    children: code => { need(code); return down.get(code).slice(); },
    ancestors: code => walk(code, up),
    descendants: code => walk(code, down),
    isA: (code, ancestor) => { need(code); need(ancestor); return code === ancestor || walk(code, up).includes(ancestor); },
    toConcept(code) {
      const e = byCode.get(code);
      if (!e) fail('unknown-code', `SNOMED CT code not in this index: ${code}`);
      return { id: `${SYSTEM}|${e.code}`, kind: 'concept', system: SYSTEM, code: e.code, display: e.display, version, status: e.status };
    }
  };
}

// ---- subset file (JSON) --------------------------------------------------------------------------------------------------
function fromSubset(obj, label = 'subset') {
  const bad = m => fail('bad-subset', `${label}: ${m}`);
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) bad('must be an object');
  if (obj.format !== SUBSET_FORMAT) bad(`format must be "${SUBSET_FORMAT}"`);
  if (obj.system !== SYSTEM) bad(`system must be "${SYSTEM}"`);
  if (typeof obj.version !== 'string' || !VERSION_RE.test(obj.version)) bad('version is required (e.g. "demo-1")');
  if (!['unverified', 'active'].includes(obj.status)) bad('status must be "unverified" or "active"');
  if (!Array.isArray(obj.concepts) || obj.concepts.length === 0) bad('concepts must be a non-empty array');
  const seen = new Set(), entries = [];
  obj.concepts.forEach((c, i) => {
    const at = `concepts[${i}]`;
    if (!c || typeof c !== 'object') bad(`${at} must be an object`);
    if (!isValidCode(c.code)) bad(`${at}.code "${c && c.code}" is not a valid SNOMED CT concept id (form, partition or check digit)`);
    if (seen.has(c.code)) bad(`${at}.code "${c.code}" is duplicated`);
    seen.add(c.code);
    if (typeof c.display !== 'string' || !c.display.trim()) bad(`${at}.display is required`);
    if (!KINDS.includes(c.kind)) bad(`${at}.kind must be one of: ${KINDS.join(', ')}`);
    if (c.terms !== undefined && !(Array.isArray(c.terms) && c.terms.every(t => typeof t === 'string' && t.trim()))) bad(`${at}.terms must be an array of non-empty strings`);
    if (c.parents !== undefined && !(Array.isArray(c.parents) && c.parents.every(p => typeof p === 'string'))) bad(`${at}.parents must be an array of codes`);
    entries.push({ code: c.code, display: c.display, kind: c.kind, terms: c.terms || [], parents: c.parents || [], status: obj.status });
  });
  entries.forEach((e, i) => e.parents.forEach(p => {
    if (!seen.has(p)) bad(`concepts[${i}].parents has "${p}", which is not in the subset`);
    if (p === e.code) bad(`concepts[${i}] is its own parent`);
  }));
  const index = makeIndex({ version: obj.version, source: obj.name || 'SNOMED CT subset', entries });
  entries.forEach((e, i) => { if (index.ancestors(e.code).includes(e.code)) bad(`concepts[${i}] (${e.code}) is its own ancestor: the is-a links loop`); });
  return index;
}
function loadSubsetFile(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { fail('file-not-found', `Cannot read SNOMED CT subset file: ${file}`); }
  let obj;
  try { obj = JSON.parse(text); } catch (e) { fail('bad-subset', `${file}: not valid JSON (${e.message})`); }
  return fromSubset(obj, path.basename(file));
}

module.exports = { SYSTEM, SUBSET_FORMAT, isValidCode, verhoeffOk, makeIndex, fromSubset, loadSubsetFile };

// ---- self-test ----------------------------------------------------------------------------------------------------------
module.exports.selftest = () => {
  const assert = require('assert');
  const schema = require('../connectome/schema');
  const pins = require('./pins');
  const clone = x => JSON.parse(JSON.stringify(x));
  const demoPath = path.join(__dirname, '..', '..', 'terminology', 'snomed-demo.json');
  const raw = JSON.parse(fs.readFileSync(demoPath, 'utf8'));
  const idx = loadSubsetFile(demoPath);

  // identifier check
  for (const ok of ['44054006', '38341003', '709044004', '404684003', '138875005']) assert.ok(isValidCode(ok), ok);
  for (const no of ['44054007', '44054060', '4405400', '044054006', '44054016', 'abc', '', null, 44054006]) assert.ok(!isValidCode(no), String(no));   // last digit, middle digit, short, leading zero, partition 01, text, number

  // demo subset
  assert.strictEqual(idx.size, raw.concepts.length);
  assert.strictEqual(idx.version, 'demo-1');
  assert.strictEqual(idx.system, SYSTEM);
  for (const c of idx.all()) { assert.ok(isValidCode(c.code), c.code); assert.strictEqual(c.status, 'unverified'); }
  for (const code of ['44054006', '38341003', '709044004', '386661006']) assert.ok(idx.has(code), code);
  assert.strictEqual(idx.lookup('44054006').version, 'demo-1');
  assert.strictEqual(idx.lookup('99999999'), null);

  // is-a queries
  assert.deepStrictEqual(idx.parents('44054006'), ['73211009']);
  assert.deepStrictEqual(idx.children('73211009'), ['127013003', '44054006']);
  assert.deepStrictEqual(idx.ancestors('44054006'), ['138875005', '404684003', '64572001', '73211009']);
  assert.ok(idx.isA('44054006', '64572001') && idx.isA('44054006', '44054006') && !idx.isA('64572001', '44054006'));
  assert.ok(!idx.isA('44054006', '38341003'), 'DM2 is not a hypertensive disorder');
  assert.ok(idx.isA('59621000', '38341003') && idx.isA('433144002', '90708001'));
  // two parents: diabetic kidney disease is under kidney disease and under diabetes, and the shared grandparent is listed once
  assert.deepStrictEqual(idx.parents('127013003'), ['73211009', '90708001']);
  assert.deepStrictEqual(idx.ancestors('127013003'), ['138875005', '404684003', '64572001', '73211009', '90708001']);
  assert.deepStrictEqual(idx.descendants('709044004'), ['433144002']);
  assert.deepStrictEqual(idx.descendants('433144002'), []);
  assert.ok(idx.descendants('138875005').length === idx.size - 1, 'everything is under the root');
  assert.throws(() => idx.ancestors('1'), e => e.code === 'unknown-code');
  assert.throws(() => idx.isA('44054006', '99999999'), e => e.code === 'unknown-code');

  // search
  assert.strictEqual(idx.search('dm2')[0].code, '44054006');
  assert.strictEqual(idx.search('44054006')[0].code, '44054006');
  assert.strictEqual(idx.search('high blood pressure')[0].code, '38341003');
  assert.deepStrictEqual(idx.search('zzz'), []);
  assert.deepStrictEqual(idx.search(''), []);

  // concept nodes pass the contract, pin the version, and work with pins.js
  for (const c of idx.all()) assert.strictEqual(schema.validateNode(idx.toConcept(c.code)).ok, true, c.code);
  const node = idx.toConcept('44054006');
  assert.strictEqual(node.version, 'demo-1');
  assert.deepStrictEqual(pins.changed(pins.checkPins([node], { [SYSTEM]: idx })), []);
  const v2 = fromSubset({ ...clone(raw), version: 'demo-2' });
  assert.strictEqual(pins.checkPins([node], { [SYSTEM]: v2 })[0].status, 'version-changed');

  // bad subsets
  const mutations = [
    ['not an object', () => 5], ['wrong format', x => { x.format = 'x'; return x; }], ['wrong system', x => { x.system = 'http://loinc.org'; return x; }],
    ['missing version', x => { delete x.version; return x; }], ['bad status', x => { x.status = 'verified'; return x; }], ['no concepts', x => { x.concepts = []; return x; }],
    ['mistyped code', x => { x.concepts[3].code = '386661007'; return x; }], ['duplicate code', x => { x.concepts[4].code = x.concepts[3].code; return x; }],
    ['empty display', x => { x.concepts[3].display = ' '; return x; }], ['bad kind', x => { x.concepts[3].kind = 'drug'; return x; }],
    ['parent not in subset', x => { x.concepts[3].parents = ['195967001']; return x; }], ['own parent', x => { x.concepts[3].parents = [x.concepts[3].code]; return x; }],
    ['loop', x => { x.concepts[0].parents = ['44054006']; return x; }]
  ];
  for (const [name, f] of mutations) assert.throws(() => fromSubset(f(clone(raw))), e => e.code === 'bad-subset', name);
  assert.throws(() => loadSubsetFile('/no/such/file.json'), e => e.code === 'file-not-found');

  console.log(`snomed.js selftest: ok (${idx.size} demo concepts, ${mutations.length} bad subsets)`);
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
