'use strict';
// LOINC lookup and search (T-020). Pure, no dependencies.
//   const L = require('./loinc');
//   const idx = L.loadSubsetFile('terminology/loinc-demo.json');          // small subset, status "unverified"
//   const idx = L.loadLoincCsvFile('/path/Loinc.csv', { version: '2.78' }); // your own free LOINC download (never committed)
//   idx.get('4548-4'), idx.has(code), idx.search('a1c', { limit }), idx.all(), idx.toConcept(code)
// toConcept() returns a node that passes src/connectome/schema.js (concept contract).
// Codes are checked with the LOINC mod-10 check digit; a code that fails is rejected when loading.
// LOINC is copyright Regenstrief Institute, Inc. (see NOTICE.md). Self-test:  node src/terminology/loinc.js --selftest

const fs = require('fs');
const path = require('path');

const SYSTEM = 'http://loinc.org';
const SUBSET_FORMAT = 'vcc-fhir/terminology-subset/1';
const KINDS = ['observation', 'panel'];
const CODE_RE = /^\d{1,7}-\d$/;
const VERSION_RE = /^\S{1,64}$/;

function fail(code, message) { const e = new Error(message); e.code = code; throw e; }

// LOINC mod-10: from the right, double every second digit starting with the rightmost digit of the number part; check = (10 - sum % 10) % 10.
function checkDigit(num) {
  let sum = 0;
  String(num).split('').reverse().forEach((ch, i) => { let d = Number(ch); if (i % 2 === 0) { d *= 2; if (d > 9) d -= 9; } sum += d; });
  return (10 - (sum % 10)) % 10;
}
function isValidCode(code) {
  if (typeof code !== 'string' || !CODE_RE.test(code)) return false;
  const [num, chk] = code.split('-');
  return checkDigit(num) === Number(chk);
}

// ---- search --------------------------------------------------------------------------------------------------------------
const tokens = s => String(s || '').toLowerCase().split(/[^a-z0-9.]+/).filter(Boolean);

function makeIndex({ version, source, entries }) {
  const byCode = new Map(entries.map(e => [e.code, e]));
  const sorted = [...byCode.values()].sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
  const prepared = sorted.map(e => ({
    e, terms: (e.terms || []).map(t => String(t).toLowerCase()), words: tokens(e.display + ' ' + (e.shortName || '') + ' ' + (e.component || ''))
  }));

  function search(text, { limit = 10 } = {}) {
    const q = String(text || '').trim().toLowerCase();
    if (!q) return [];
    const toks = tokens(q);
    const hits = [];
    for (const p of prepared) {
      if (p.e.code === q) { hits.push({ entry: p.e, score: 1000 }); continue; }
      if (!toks.length) continue;
      let score = 0, ok = true;
      for (const t of toks) {
        if (p.terms.includes(t) || p.terms.some(term => tokens(term).includes(t))) score += 5;
        else if (p.words.some(w => w.startsWith(t))) score += 3;
        else if (p.terms.some(term => term.includes(t)) || p.words.some(w => w.includes(t))) score += 1;
        else { ok = false; break; }
      }
      if (ok) hits.push({ entry: p.e, score });
    }
    // ties: the shorter (more general) name first, then code, so the order never depends on input order
    hits.sort((a, b) => b.score - a.score || a.entry.display.length - b.entry.display.length || (a.entry.code < b.entry.code ? -1 : 1));
    return hits.slice(0, Math.max(0, limit)).map(h => h.entry);
  }

  return {
    system: SYSTEM, version, source, size: byCode.size,
    has: code => byCode.has(code),
    get: code => byCode.get(code) || null,
    // T-022: every lookup says which terminology version answered
    lookup: code => (byCode.has(code) ? { system: SYSTEM, version, entry: byCode.get(code) } : null),
    all: () => sorted.slice(),
    search,
    toConcept(code) {
      const e = byCode.get(code);
      if (!e) fail('unknown-code', `LOINC code not in this index: ${code}`);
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
    if (!isValidCode(c.code)) bad(`${at}.code "${c && c.code}" is not a valid LOINC code (form or check digit)`);
    if (seen.has(c.code)) bad(`${at}.code "${c.code}" is duplicated`);
    seen.add(c.code);
    if (typeof c.display !== 'string' || !c.display.trim()) bad(`${at}.display is required`);
    if (!KINDS.includes(c.kind)) bad(`${at}.kind must be one of: ${KINDS.join(', ')}`);
    if (c.terms !== undefined && !(Array.isArray(c.terms) && c.terms.every(t => typeof t === 'string' && t.trim()))) bad(`${at}.terms must be an array of non-empty strings`);
    if (c.unit !== undefined && typeof c.unit !== 'string') bad(`${at}.unit must be a string`);
    entries.push({ code: c.code, display: c.display, kind: c.kind, unit: c.unit || null, terms: c.terms || [], status: obj.status });
  });
  return makeIndex({ version: obj.version, source: obj.name || 'LOINC subset', entries });
}
function loadSubsetFile(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { fail('file-not-found', `Cannot read LOINC subset file: ${file}`); }
  let obj;
  try { obj = JSON.parse(text); } catch (e) { fail('bad-subset', `${file}: not valid JSON (${e.message})`); }
  return fromSubset(obj, path.basename(file));
}

// ---- official Loinc.csv (user-supplied, never committed) ----------------------------------------------------------------
// Minimal RFC 4180 reader: quoted fields, "" escapes, commas and line breaks inside quotes, CRLF, optional BOM.
function parseCsv(text) {
  const rows = []; let row = [], field = '', inQ = false, i = 0;
  const s = String(text).replace(/^\uFEFF/, '');
  while (i < s.length) {
    const ch = s[i];
    if (inQ) {
      if (ch === '"') { if (s[i + 1] === '"') { field += '"'; i += 2; continue; } inQ = false; i++; continue; }
      field += ch; i++; continue;
    }
    if (ch === '"') { inQ = true; i++; continue; }
    if (ch === ',') { row.push(field); field = ''; i++; continue; }
    if (ch === '\r') { i++; continue; }
    if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; i++; continue; }
    field += ch; i++;
  }
  if (inQ) fail('bad-csv', 'CSV ends inside a quoted field');
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}
function fromLoincCsv(text, { version, codes } = {}) {
  if (typeof version !== 'string' || !VERSION_RE.test(version)) fail('version-required', 'Give the LOINC release version, e.g. { version: "2.78" }; every concept pins it.');
  const rows = parseCsv(text);
  if (!rows.length) fail('bad-csv', 'The CSV is empty');
  const head = rows[0], col = n => head.indexOf(n);
  const iCode = col('LOINC_NUM'), iName = col('LONG_COMMON_NAME');
  if (iCode < 0 || iName < 0) fail('bad-csv', 'Missing required columns LOINC_NUM and LONG_COMMON_NAME (is this the Loinc.csv from the LOINC release?)');
  const iShort = col('SHORTNAME'), iComp = col('COMPONENT'), iStatus = col('STATUS'), iUnit = col('EXAMPLE_UNITS');
  const want = codes ? new Set(codes) : null;
  const entries = [];
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r], code = (row[iCode] || '').trim();
    if (!code || (want && !want.has(code))) continue;
    if (!isValidCode(code)) fail('bad-csv', `Row ${r + 1}: "${code}" is not a valid LOINC code`);
    const status = iStatus >= 0 ? (row[iStatus] || '').trim().toUpperCase() : 'ACTIVE';
    entries.push({
      code, display: (row[iName] || '').trim(), kind: 'observation', unit: iUnit >= 0 ? (row[iUnit] || '').trim() || null : null, terms: [],
      shortName: iShort >= 0 ? (row[iShort] || '').trim() : '', component: iComp >= 0 ? (row[iComp] || '').trim() : '',
      status: status === 'ACTIVE' || status === 'TRIAL' ? 'active' : 'inactive'
    });
  }
  return makeIndex({ version, source: 'LOINC release ' + version, entries });
}
function loadLoincCsvFile(file, opts) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { fail('file-not-found', `LOINC release file not found: ${file}. Download Loinc.csv from loinc.org (free licence) and pass its path; do not commit it.`); }
  return fromLoincCsv(text, opts);
}

module.exports = { SYSTEM, SUBSET_FORMAT, checkDigit, isValidCode, parseCsv, fromSubset, loadSubsetFile, fromLoincCsv, loadLoincCsvFile };

// ---- self-test ----------------------------------------------------------------------------------------------------------
module.exports.selftest = () => {
  const assert = require('assert');
  const schema = require('../connectome/schema');
  const clone = x => JSON.parse(JSON.stringify(x));
  const root = path.join(__dirname, '..', '..');
  const demoPath = path.join(root, 'terminology', 'loinc-demo.json');
  const raw = JSON.parse(fs.readFileSync(demoPath, 'utf8'));
  const idx = loadSubsetFile(demoPath);

  // check digit
  for (const ok of ['4548-4', '8480-6', '85354-9', '33914-3']) assert.ok(isValidCode(ok), ok);
  for (const no of ['4548-5', '8480-0', '4548', 'abc', '', '12345678-1', '4548-44', null]) assert.ok(!isValidCode(no), String(no));
  assert.strictEqual(checkDigit('4548'), 4);

  // demo subset
  assert.strictEqual(idx.size, raw.concepts.length);
  assert.ok(idx.size >= 20);
  assert.strictEqual(idx.version, 'demo-1');
  for (const c of idx.all()) assert.ok(isValidCode(c.code), 'valid code ' + c.code);
  for (const code of ['4548-4', '85354-9', '8480-6', '8462-4', '2339-0', '38483-4', '33914-3', '2093-3', '2085-9', '18262-6', '2571-8', '9318-7']) assert.ok(idx.has(code), 'demo has ' + code);
  assert.match(idx.get('4548-4').display, /Hemoglobin A1c/);
  assert.strictEqual(idx.get('4548-4').unit, '%');
  assert.strictEqual(idx.get('9999-9'), null);
  assert.strictEqual(idx.has('9999-9'), false);
  assert.deepStrictEqual(idx.all().map(c => c.code), idx.all().map(c => c.code).slice().sort(), 'all() is sorted by code');

  // search
  const top = (q, n = 1) => idx.search(q, { limit: n }).map(e => e.code);
  assert.strictEqual(top('hba1c')[0], '4548-4');
  assert.ok(top('a1c', 5).includes('4548-4') && top('a1c', 5).includes('17856-6'));
  assert.strictEqual(top('systolic')[0], '8480-6');
  assert.strictEqual(top('diastolic')[0], '8462-4');
  for (const c of ['85354-9', '8480-6', '8462-4']) assert.ok(top('blood pressure', 10).includes(c), 'blood pressure finds ' + c);
  assert.ok(top('egfr', 10).includes('33914-3'));
  for (const c of ['2160-0', '38483-4', '9318-7']) assert.ok(top('creatinine', 10).includes(c), 'creatinine finds ' + c);
  assert.ok(['18262-6', '13457-7'].includes(top('ldl cholesterol')[0]));
  assert.ok(top('ldl', 5).includes('18262-6') && !top('ldl', 25).includes('2085-9'));
  assert.ok(top('lipid', 25).includes('2571-8'));
  assert.strictEqual(top('8462-4')[0], '8462-4', 'exact code first');
  assert.deepStrictEqual(top('zzzzqq', 5), []);
  assert.deepStrictEqual(top('', 5), []);
  assert.deepStrictEqual(top('   ', 5), []);
  assert.strictEqual(idx.search('glucose', { limit: 2 }).length, 2);
  assert.deepStrictEqual(idx.search('glucose', { limit: 25 }).map(e => e.code), idx.search('glucose', { limit: 25 }).map(e => e.code), 'deterministic');
  assert.strictEqual(top('HbA1c Blood')[0], '4548-4', 'case-insensitive, several words must all match');
  assert.ok(!top('hba1c urine', 10).includes('4548-4'), 'every word must match');

  // concept nodes pass the concept contract
  for (const c of idx.all()) {
    const node = idx.toConcept(c.code);
    assert.deepStrictEqual(schema.validateNode(node).errors, [], 'concept contract for ' + c.code);
    assert.strictEqual(node.status, 'unverified');
    assert.strictEqual(node.version, 'demo-1');
    assert.strictEqual(node.id, schema.conceptId(schema.SYSTEMS.loinc, c.code));
  }
  assert.strictEqual(schema.SYSTEMS.loinc, SYSTEM);
  assert.throws(() => idx.toConcept('9999-9'), e => e.code === 'unknown-code');

  // bad subset files
  const badSubsets = [
    ['wrong format', x => { x.format = 'x'; }, 'bad-subset'],
    ['wrong system', x => { x.system = 'http://snomed.info/sct'; }, 'bad-subset'],
    ['missing version', x => { delete x.version; }, 'bad-subset'],
    ['bad status', x => { x.status = 'verified'; }, 'bad-subset'],
    ['no concepts', x => { x.concepts = []; }, 'bad-subset'],
    ['code fails check digit', x => { x.concepts[0].code = '4548-5'; }, 'bad-subset'],
    ['duplicate code', x => { x.concepts[1].code = x.concepts[0].code; }, 'bad-subset'],
    ['empty display', x => { x.concepts[0].display = ' '; }, 'bad-subset'],
    ['unknown kind', x => { x.concepts[0].kind = 'drug'; }, 'bad-subset'],
    ['terms not strings', x => { x.concepts[0].terms = [1]; }, 'bad-subset'],
    ['not an object', () => 'oops', 'bad-subset']
  ];
  for (const [name, mutate, code] of badSubsets) {
    let x = clone(raw); const r = mutate(x); if (r !== undefined) x = r;
    assert.throws(() => fromSubset(x), e => e.code === code, 'bad subset must be refused: ' + name);
  }
  assert.throws(() => loadSubsetFile(path.join(root, 'terminology', 'nope.json')), e => e.code === 'file-not-found');

  // CSV: parser
  assert.deepStrictEqual(parseCsv('a,b\r\n"x,1","he said ""hi"""\n"two\nlines",z\n'), [['a', 'b'], ['x,1', 'he said "hi"'], ['two\nlines', 'z']]);
  assert.deepStrictEqual(parseCsv('\uFEFFa,b\n1,2'), [['a', 'b'], ['1', '2']]);
  assert.throws(() => parseCsv('a,"open'), e => e.code === 'bad-csv');

  // CSV: Loinc.csv shape (synthetic rows)
  const csv = ['LOINC_NUM,COMPONENT,LONG_COMMON_NAME,SHORTNAME,STATUS,EXAMPLE_UNITS',
    '4548-4,Hemoglobin A1c/Hemoglobin.total,"Hemoglobin A1c/Hemoglobin.total in Blood","Hgb A1c MFr Bld",ACTIVE,%',
    '8480-6,Intravascular systolic,"Systolic blood pressure","BP sys",ACTIVE,mm[Hg]',
    '2339-0,Glucose,"Glucose [Mass/volume] in Blood","Glucose Bld-mCnc",DEPRECATED,mg/dL'].join('\r\n');
  const ci = fromLoincCsv(csv, { version: '2.78' });
  assert.strictEqual(ci.size, 3);
  assert.strictEqual(ci.get('4548-4').status, 'active');
  assert.strictEqual(ci.get('2339-0').status, 'inactive');
  assert.strictEqual(ci.toConcept('2339-0').status, 'inactive');
  assert.strictEqual(ci.toConcept('4548-4').version, '2.78');
  assert.deepStrictEqual(schema.validateNode(ci.toConcept('4548-4')).errors, []);
  assert.strictEqual(ci.search('bp sys')[0].code, '8480-6', 'short name is searchable');
  assert.strictEqual(fromLoincCsv(csv, { version: '2.78', codes: ['8480-6'] }).size, 1);
  assert.throws(() => fromLoincCsv(csv), e => e.code === 'version-required');
  assert.throws(() => fromLoincCsv('A,B\n1,2', { version: '2.78' }), e => e.code === 'bad-csv');
  assert.throws(() => fromLoincCsv(csv.replace('4548-4', '4548-9'), { version: '2.78' }), e => e.code === 'bad-csv');
  assert.throws(() => loadLoincCsvFile('/no/such/Loinc.csv', { version: '2.78' }), e => e.code === 'file-not-found' && /do not commit/.test(e.message));

  console.log(`loinc.js selftest: ok (${idx.size} demo concepts, ${badSubsets.length} bad subsets)`);
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
