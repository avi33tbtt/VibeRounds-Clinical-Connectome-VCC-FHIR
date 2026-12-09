'use strict';
// Checks the synthetic Bundles in fixtures/ (T-031): basic structure, checksums in fixtures/index.json, and that extract.js reads them.
// Self-test:  node src/fhir/fixtures-check.js --selftest

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { extractBundle } = require('./extract');

const DIR = path.join(__dirname, '..', '..', 'fixtures');
const HBA1C = 'http://loinc.org|4548-4';

module.exports.selftest = () => {
  const assert = require('assert');
  const index = JSON.parse(fs.readFileSync(path.join(DIR, 'index.json'), 'utf8'));
  const names = fs.readdirSync(DIR).filter(f => f.startsWith('pt-') && f.endsWith('.json')).map(f => f.slice(0, -5)).sort();
  assert.deepStrictEqual(names, Object.keys(index.sha256).sort(), 'index.json lists exactly the fixtures');

  const read = {};
  for (const name of names) {
    const bytes = fs.readFileSync(path.join(DIR, `${name}.json`));
    assert.strictEqual(crypto.createHash('sha256').update(bytes).digest('hex'), index.sha256[name], `${name} checksum`);
    const b = JSON.parse(bytes);
    assert.strictEqual(b.resourceType, 'Bundle', name);
    const resources = b.entry.map(e => e.resource);
    assert.ok(resources.every(r => r && typeof r.resourceType === 'string' && r.id), `${name}: every entry has a resource with an id`);
    assert.deepStrictEqual(resources.filter(r => r.resourceType === 'Patient').map(r => r.id), [name], `${name}: one patient, named as the file`);
    const out = extractBundle(b);
    assert.deepStrictEqual(out.uncoded, [], name);
    assert.ok(out.skipped.every(s => s.reason === 'type-not-read'), name);
    read[name] = out.items;
  }
  const a1c = name => read[name].filter(i => i.concepts.includes(HBA1C)).map(i => i.date).sort();
  const diabetic = name => read[name].some(i => i.concepts.includes('http://snomed.info/sct|44054006'));
  assert.ok(a1c('pt-dm2-a').length > 0);
  assert.ok(diabetic('pt-dm2-missing-a1c') && a1c('pt-dm2-missing-a1c').length === 0);
  assert.ok(diabetic('pt-dm2-stale-a1c') && a1c('pt-dm2-stale-a1c').length === a1c('pt-dm2-a').length);
  assert.ok(a1c('pt-dm2-stale-a1c').pop() < a1c('pt-dm2-a')[0], 'every stale result is older than every current one');
  assert.deepStrictEqual(read['pt-empty'], []);
  console.log(`fixtures-check.js selftest: ok (${names.length} synthetic Bundles)`);
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest();
