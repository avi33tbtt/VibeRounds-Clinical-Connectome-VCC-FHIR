'use strict';
// FHIR concept map (T-032): for each demo concept, the R4 element that carries it. Data: mappings/fhir-concept-map.json. Pure, read-only, no dependencies.
//   const M = require('./concept-map');
//   const map = M.loadFile('mappings/fhir-concept-map.json');
//   M.check(map, { loinc: loincIndex, snomed: snomedIndex }) -> [{ code, path, message }]   (empty list = valid)
//   M.carriers(map, system, code) -> [{ element, value, componentOf? }]   (first one is the carrier the EMR writes; [] if unknown or grouping only)
// Self-test:  node src/fhir/concept-map.js --selftest

const fs = require('fs');
const path = require('path');

const FORMAT = 'vcc-fhir/fhir-concept-map/1';
const ROLES = ['observation', 'panel', 'finding', 'disorder', 'root'];
const VALUES = ['quantity', 'none'];
const SYSTEMS = { loinc: 'http://loinc.org', snomed: 'http://snomed.info/sct' };

function loadFile(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }

function check(map, idx) {
  const out = [];
  const bad = (code, p, message) => out.push({ code, path: p, message });
  if (!map || map.format !== FORMAT) { bad('bad-format', 'format', `format must be ${FORMAT}`); return out; }
  if (map.fhirVersion !== 'R4') bad('bad-value', 'fhirVersion', 'only R4 is mapped (docs/FHIR-VERSIONS.md)');
  if (map.status !== 'unverified') bad('bad-value', 'status', 'status must stay "unverified" until checked against the specification');
  const elements = map.elements || {};
  for (const [el, e] of Object.entries(elements)) if (!/^(Condition|Observation)(\.\w+)+$/.test(el) || !e.valueSet || !e.binding) bad('bad-element', `elements.${el}`, 'element needs a name like Observation.code, a valueSet and a binding');
  const byKey = new Map();
  (map.concepts || []).forEach((c, i) => {
    const p = `concepts[${i}]`, key = `${c.system}|${c.code}`;
    if (byKey.has(key)) { bad('duplicate', p, `${key} is listed twice`); return; }
    byKey.set(key, c);
    const index = c.system === SYSTEMS.loinc ? idx.loinc : c.system === SYSTEMS.snomed ? idx.snomed : null;
    if (!index) { bad('unknown-system', `${p}.system`, `${c.system} has no demo index`); return; }
    const hit = index.lookup(c.code);
    if (!hit) { bad('unknown-code', `${p}.code`, `${key} is not in the demo index`); return; }
    if (!ROLES.includes(c.role) || c.role !== hit.entry.kind) bad('role-mismatch', `${p}.role`, `role must equal the index kind "${hit.entry.kind}"`);
    if ((map.terminologyVersions || {})[c.system] !== hit.version) bad('version-mismatch', 'terminologyVersions', `${c.system} index is ${hit.version}`);
    const carriers = c.carriers;
    if (!Array.isArray(carriers)) { bad('bad-value', `${p}.carriers`, 'carriers must be a list'); return; }
    if (c.role === 'root' || /^(404684003|64572001)$/.test(c.code)) { if (carriers.length) bad('bad-carrier', `${p}.carriers`, 'a grouping concept has no carrier'); return; }
    if (!carriers.length) bad('bad-carrier', `${p}.carriers`, 'a concept used in records needs at least one carrier');
    carriers.forEach((k, j) => {
      const q = `${p}.carriers[${j}]`;
      if (!elements[k.element]) bad('bad-carrier', `${q}.element`, `${k.element} is not in elements`);
      else if (!VALUES.includes(k.value)) bad('bad-value', `${q}.value`, `value must be one of ${VALUES}`);
      else if (c.system === SYSTEMS.loinc && !k.element.startsWith('Observation.')) bad('bad-carrier', `${q}.element`, 'a LOINC concept is carried by an Observation');
      else if (k.value === 'quantity' && !k.element.startsWith('Observation.')) bad('bad-carrier', `${q}.element`, 'only an Observation carries a quantity');
      else if (k.value === 'quantity' && c.unit !== hit.entry.unit) bad('unit-mismatch', `${q}.value`, `unit must equal the index unit "${hit.entry.unit}"`);
      else if (k.componentOf && k.element !== 'Observation.component.code') bad('bad-carrier', `${q}.componentOf`, 'componentOf belongs on Observation.component.code');
    });
    for (const part of c.components || []) {
      const child = (map.concepts || []).find(x => x.system === c.system && x.code === part);
      if (!child || !child.carriers.some(k => k.componentOf === c.code)) bad('bad-component', `${p}.components`, `${part} must be mapped as a component of ${c.code}`);
    }
  });
  for (const [name, index] of [['loinc', idx.loinc], ['snomed', idx.snomed]]) {
    for (const e of index.all()) if (!byKey.has(`${SYSTEMS[name]}|${e.code}`)) bad('missing-concept', 'concepts', `${SYSTEMS[name]}|${e.code} is in the demo index but not in the map`);
  }
  return out;
}

function carriers(map, system, code) {
  const c = (map.concepts || []).find(x => x.system === system && x.code === code);
  return c ? c.carriers.map(k => ({ ...k })) : [];
}

module.exports = { FORMAT, loadFile, check, carriers };

// ---- self-test ---------------------------------------------------------------------------------------------------------
module.exports.selftest = () => {
  const assert = require('assert');
  const root = path.join(__dirname, '..', '..');
  const idx = { loinc: require('../terminology/loinc').loadSubsetFile(path.join(root, 'terminology/loinc-demo.json')), snomed: require('../terminology/snomed').loadSubsetFile(path.join(root, 'terminology/snomed-demo.json')) };
  const map = loadFile(path.join(root, 'mappings/fhir-concept-map.json'));
  assert.deepStrictEqual(check(map, idx), [], 'the real map is valid');
  assert.strictEqual(map.concepts.length, idx.loinc.all().length + idx.snomed.all().length, 'one entry per demo concept');
  assert.deepStrictEqual(carriers(map, SYSTEMS.snomed, '44054006'), [{ element: 'Condition.code', value: 'none' }]);
  assert.strictEqual(carriers(map, SYSTEMS.loinc, '8480-6')[0].componentOf, '85354-9');
  assert.deepStrictEqual(carriers(map, SYSTEMS.loinc, '0000-0'), []);

  // each rule fires on its own damage
  const broken = (fn) => { const m = JSON.parse(JSON.stringify(map)); fn(m); return check(m, idx).map(e => e.code); };
  const find = (m, code) => m.concepts.find(c => c.code === code);
  assert.deepStrictEqual(broken(m => { m.format = 'x'; }), ['bad-format']);
  assert.ok(broken(m => { m.status = 'verified'; }).includes('bad-value'), 'nothing is marked verified here');
  assert.ok(broken(m => { m.concepts.pop(); }).includes('missing-concept'));
  assert.ok(broken(m => { m.concepts.push(m.concepts[0]); }).includes('duplicate'));
  assert.ok(broken(m => { find(m, '4548-4').code = '1234-5'; }).includes('unknown-code'));
  assert.ok(broken(m => { find(m, '4548-4').unit = 'mg/dL'; }).includes('unit-mismatch'));
  assert.ok(broken(m => { find(m, '44054006').role = 'finding'; }).includes('role-mismatch'));
  assert.ok(broken(m => { find(m, '44054006').carriers[0].element = 'Observation.value'; }).includes('bad-carrier'));
  assert.ok(broken(m => { find(m, '4548-4').carriers[0].element = 'Condition.code'; }).includes('bad-carrier'));
  assert.ok(broken(m => { find(m, '404684003').carriers = [{ element: 'Condition.code', value: 'none' }]; }).includes('bad-carrier'));
  assert.ok(broken(m => { find(m, '44054006').carriers = []; }).includes('bad-carrier'));
  assert.ok(broken(m => { find(m, '85354-9').components = ['2339-0']; }).includes('bad-component'));
  assert.ok(broken(m => { m.terminologyVersions['http://loinc.org'] = 'v9'; }).includes('version-mismatch'));

  // the map agrees with what extract.js reads from the seven synthetic Bundles
  const { extractBundle } = require('./extract');
  const dir = path.join(root, 'fixtures');
  const gaps = new Set();
  for (const f of fs.readdirSync(dir).filter(n => n.startsWith('pt-'))) {
    for (const it of extractBundle(JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))).items) {
      for (const concept of it.concepts) {
        const cut = concept.lastIndexOf('|'), system = concept.slice(0, cut), code = concept.slice(cut + 1);
        if (!Object.values(SYSTEMS).includes(system)) { gaps.add(concept); continue; }
        const ks = carriers(map, system, code);
        if (!ks.length) { gaps.add(concept); continue; }
        const own = it.componentOf ? ks.filter(k => k.componentOf === it.componentOf.slice(it.componentOf.lastIndexOf('|') + 1)) : ks.filter(k => !k.componentOf);
        assert.ok(own.some(k => k.element.startsWith(it.type + '.')), `${f}: ${concept} read as ${it.type}${it.componentOf ? ' component' : ''}`);
        if (it.value && it.value.number !== undefined) assert.ok(own.some(k => k.value === 'quantity') && find(map, code).unit === it.value.unit, `${f}: ${concept} unit`);
      }
    }
  }
  // known gaps, listed so a change is noticed: body temperature is not in the LOINC demo subset (needed for fever), and there is no RxNorm demo subset
  assert.deepStrictEqual([...gaps].sort(), ['http://loinc.org|8310-5', 'http://www.nlm.nih.gov/research/umls/rxnorm|161', 'http://www.nlm.nih.gov/research/umls/rxnorm|29046', 'http://www.nlm.nih.gov/research/umls/rxnorm|6809']);
  console.log(`concept-map.js selftest: ok (${map.concepts.length} concepts; ${gaps.size} fixture codes outside the demo indexes)`);
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
