'use strict';
// SNOMED CT RF2 snapshot loader (T-021, part b). Reads the user's own licensed release from a local path; nothing from it is committed (V-006).
//   const idx = loadRf2('terminology/licensed/<release>', { codes: ['44054006'] });   // same index as snomed.js
// path: the release folder, its Snapshot folder or Snapshot/Terminology. codes (optional): keep these and all their ancestors only,
// so children() and descendants() see only that set. version (optional): defaults to the date in the file names.
// Display is the English fully specified name without its tag (the language refset is not read, so it is not the preferred term).
// Active concepts, descriptions and inferred is-a rows only. Self-test:  node src/terminology/snomed-rf2.js --selftest

const fs = require('fs');
const path = require('path');
const { StringDecoder } = require('string_decoder');
const S = require('./snomed');

const IS_A = '116680003', FSN = '900000000000003001', SYNONYM = '900000000000013009', INFERRED = '900000000000011006', ROOT = '138875005';
const FILES = {
  concept: { re: /^sct2_Concept_Snapshot_(.+)_(\d{8})\.txt$/, columns: ['id', 'active'] },
  description: { re: /^sct2_Description_Snapshot(?:-en[^_]*)?_(.+)_(\d{8})\.txt$/, columns: ['active', 'conceptId', 'typeId', 'term'] },
  relationship: { re: /^sct2_Relationship_Snapshot_(.+)_(\d{8})\.txt$/, columns: ['active', 'sourceId', 'destinationId', 'typeId', 'characteristicTypeId'] }
};

function fail(code, message) { const e = new Error(message); e.code = code; throw e; }

function findFiles(root) {
  if (typeof root !== 'string' || !root.trim()) fail('rf2-not-found', 'No SNOMED CT RF2 path given (see docs/TERMINOLOGY.md)');
  const dirs = [path.join(root, 'Snapshot', 'Terminology'), path.join(root, 'Terminology'), root];
  const dir = dirs.find(d => { try { return fs.readdirSync(d).some(n => FILES.concept.re.test(n)); } catch (e) { return false; } });
  if (!dir) fail('rf2-not-found', `No RF2 snapshot concept file (sct2_Concept_Snapshot_*.txt) under: ${root}`);
  const names = fs.readdirSync(dir), found = {};
  for (const [kind, spec] of Object.entries(FILES)) {
    const hits = names.filter(n => spec.re.test(n));
    if (hits.length !== 1) fail('rf2-not-found', `Expected one RF2 snapshot ${kind} file in ${dir}, found ${hits.length}`);
    found[kind] = { file: path.join(dir, hits[0]), date: spec.re.exec(hits[0])[2] };
  }
  if (new Set(Object.values(found).map(f => f.date)).size !== 1) fail('bad-rf2', `RF2 files in ${dir} have different release dates`);
  return found;
}

// Line by line in chunks: a full relationship file is too large to read as one string.
function eachRow(file, columns, onRow) {
  const fd = fs.openSync(file, 'r'), buf = Buffer.alloc(1 << 20), decoder = new StringDecoder('utf8');
  let rest = '', at = null, width = 0, line = 0;
  const take = raw => {
    line++;
    const cells = raw.replace(/\r$/, '').split('\t');
    if (!at) {
      cells[0] = cells[0].replace(/^﻿/, '');
      at = columns.map(c => { const i = cells.indexOf(c); if (i < 0) fail('bad-rf2', `${path.basename(file)}: column "${c}" is missing`); return i; });
      width = cells.length;
    } else if (raw.trim()) {
      if (cells.length !== width) fail('bad-rf2', `${path.basename(file)} line ${line}: ${cells.length} columns, expected ${width}`);
      onRow(at.map(i => cells[i]));
    }
  };
  try {
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      const lines = (rest + decoder.write(buf.subarray(0, n))).split('\n');
      rest = lines.pop();
      lines.forEach(take);
    }
    rest += decoder.end();
    if (rest) take(rest);
  } finally { fs.closeSync(fd); }
  if (!at) fail('bad-rf2', `${path.basename(file)} is empty`);
}

function kindOf(code, tag) {
  if (code === ROOT) return 'root';
  return ['finding', 'disorder', 'procedure', 'substance'].includes(tag) ? tag : 'other';
}

function loadRf2(root, { codes, version } = {}) {
  const f = findFiles(root);
  const active = new Set(), parents = new Map();
  eachRow(f.concept.file, FILES.concept.columns, ([id, on]) => { if (on === '1') active.add(id); });
  eachRow(f.relationship.file, FILES.relationship.columns, ([on, source, destination, type, characteristic]) => {
    if (on !== '1' || type !== IS_A || characteristic !== INFERRED) return;
    if (!active.has(source) || !active.has(destination)) fail('bad-rf2', `Active is-a link ${source} -> ${destination} uses a concept that is not active`);
    if (!parents.has(source)) parents.set(source, []);
    parents.get(source).push(destination);
  });
  let keep = active;
  if (codes !== undefined) {
    if (!Array.isArray(codes) || !codes.length) fail('bad-rf2', 'codes must be a non-empty array when given');
    keep = new Set();
    const queue = codes.map(String);
    for (const c of queue) if (!active.has(c)) fail('unknown-code', `Not an active concept in this release: ${c}`);
    while (queue.length) { const c = queue.pop(); if (!keep.has(c)) { keep.add(c); queue.push(...(parents.get(c) || [])); } }
  }
  const names = new Map(), terms = new Map();
  eachRow(f.description.file, FILES.description.columns, ([on, concept, type, term]) => {
    if (on !== '1' || !keep.has(concept)) return;
    if (type === FSN) names.set(concept, term);
    else if (type === SYNONYM) { if (!terms.has(concept)) terms.set(concept, []); terms.get(concept).push(term); }
  });
  const entries = [...keep].map(code => {
    if (!S.isValidCode(code)) fail('bad-rf2', `Not a valid SNOMED CT concept id: ${code}`);
    const fsn = names.get(code);
    if (!fsn) fail('bad-rf2', `No active English fully specified name for concept ${code}`);
    const m = /^(.*\S)\s+\(([^()]+)\)$/.exec(fsn);
    return { code, display: m ? m[1] : fsn, kind: kindOf(code, m && m[2]), terms: terms.get(code) || [], parents: parents.get(code) || [], status: 'active' };
  });
  return S.makeIndex({ version: version || f.concept.date, source: 'SNOMED CT RF2 snapshot', entries });
}

module.exports = { loadRf2 };

// ---- self-test (a made-up RF2 tree built from the demo codes; no release content) -----------------------------------------
module.exports.selftest = () => {
  const assert = require('assert');
  const os = require('os');
  const schema = require('../connectome/schema');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vcc-rf2-'));
  const dir = path.join(tmp, 'Snapshot', 'Terminology');
  const NAMES = {
    concept: 'sct2_Concept_Snapshot_TEST_20990101.txt',
    description: 'sct2_Description_Snapshot-en_TEST_20990101.txt',
    relationship: 'sct2_Relationship_Snapshot_TEST_20990101.txt'
  };
  const write = (kind, rows, name = NAMES[kind]) => fs.writeFileSync(path.join(dir, name),
    [FILES[kind].columns, ...rows].map(r => r.join('\t')).join('\r\n') + '\r\n');
  const concepts = [[ROOT, '1'], ['64572001', '1'], ['73211009', '1'], ['44054006', '1'], ['38341003', '1'], ['386661006', '0']];
  const descriptions = [
    ['1', ROOT, FSN, 'Test root (test tag)'], ['1', '64572001', FSN, 'Disease (disorder)'], ['1', '73211009', FSN, 'Diabetes (disorder)'],
    ['1', '44054006', FSN, 'Type 2 diabetes (disorder)'], ['1', '44054006', SYNONYM, 'DM2'], ['0', '44054006', SYNONYM, 'retired name'],
    ['1', '38341003', FSN, 'Hypertension (disorder)']
  ];
  const rel = (source, destination, on = '1', type = IS_A, ch = INFERRED) => [on, source, destination, type, ch];
  const relationships = [
    rel('64572001', ROOT), rel('73211009', '64572001'), rel('44054006', '73211009'), rel('38341003', '64572001'),
    rel('44054006', '38341003', '0'), rel('44054006', '38341003', '1', '363698007'), rel('44054006', '38341003', '1', IS_A, '900000000000010007')
  ];
  try {
    for (const bad of [undefined, '', path.join(tmp, 'missing'), tmp]) assert.throws(() => loadRf2(bad), e => e.code === 'rf2-not-found', String(bad));
    fs.mkdirSync(dir, { recursive: true });
    write('concept', concepts);
    write('description', descriptions);
    assert.throws(() => loadRf2(tmp), e => e.code === 'rf2-not-found' && /relationship/.test(e.message));
    write('relationship', relationships);

    const idx = loadRf2(tmp);
    assert.strictEqual(idx.size, 5, 'the inactive concept is left out');
    assert.strictEqual(idx.version, '20990101');
    assert.deepStrictEqual(idx.parents('44054006'), ['73211009'], 'inactive, non is-a and non inferred rows are ignored');
    assert.deepStrictEqual(idx.ancestors('44054006'), [ROOT, '64572001', '73211009']);
    assert.strictEqual(idx.get('44054006').display, 'Type 2 diabetes');
    assert.strictEqual(idx.get('44054006').kind, 'disorder');
    assert.strictEqual(idx.get(ROOT).kind, 'root');
    assert.deepStrictEqual(idx.get('44054006').terms, ['DM2']);
    assert.strictEqual(idx.search('dm2')[0].code, '44054006');
    assert.strictEqual(schema.validateNode(idx.toConcept('44054006')).ok, true);
    for (const d of [path.join(tmp, 'Snapshot'), dir]) assert.strictEqual(loadRf2(d).size, 5);

    const some = loadRf2(tmp, { codes: ['44054006'], version: 'int-test' });
    assert.strictEqual(some.size, 4);
    assert.ok(!some.has('38341003'));
    assert.strictEqual(some.version, 'int-test');
    assert.throws(() => loadRf2(tmp, { codes: ['386661006'] }), e => e.code === 'unknown-code');
    assert.throws(() => loadRf2(tmp, { codes: [] }), e => e.code === 'bad-rf2');

    write('relationship', [...relationships, rel('44054006', '386661006')]);
    assert.throws(() => loadRf2(tmp), e => e.code === 'bad-rf2' && /not active/.test(e.message));
    write('relationship', [['1', '44054006']]);
    assert.throws(() => loadRf2(tmp), e => e.code === 'bad-rf2' && /columns/.test(e.message));
    write('relationship', relationships);
    write('description', descriptions.slice(1));
    assert.throws(() => loadRf2(tmp), e => e.code === 'bad-rf2' && /fully specified name/.test(e.message));
    write('description', descriptions);
    fs.renameSync(path.join(dir, NAMES.relationship), path.join(dir, NAMES.relationship.replace('20990101', '20990201')));
    assert.throws(() => loadRf2(tmp), e => e.code === 'bad-rf2' && /dates/.test(e.message));
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  console.log('snomed-rf2.js selftest: ok (made-up RF2 files)');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
