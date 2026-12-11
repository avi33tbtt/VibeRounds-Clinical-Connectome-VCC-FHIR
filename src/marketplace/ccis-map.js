'use strict';
// VCC-FHIR CCIS mapping stub (T-084, S8.11e). Pure, read-only. No dependencies. PROTOTYPE. Synthetic data only. Not for clinical use.
//   validateCcisMap(map) -> [problem strings]   (empty = valid)
//   uncoveredCodes(map, ccisResult) -> local codes found by ccis.js that the map does not list
// mappings/ccis-vcc-map.json lists each native CCIS field code (codeSystem + code) once, with target null and status "unmapped" until a standard
// concept is chosen. A target is {system, code} with a system from schema.js SYSTEMS. Nothing here is "reviewed"; status is unmapped or proposed.
// Self-test:  node src/marketplace/ccis-map.js --selftest   (set VCC_MARKETPLACE_DIR to also check a real clone)
const fs = require('fs');
const path = require('path');
const S = require('../connectome/schema');
const FORMAT = 'vcc-fhir/ccis-vcc-map/1';
const STATUS = ['unmapped', 'proposed'];
const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const keyOf = (e) => `${e.codeSystem}|${e.code}`;

function validateCcisMap(map) {
  const p = [];
  if (!isObj(map)) return ['map is not an object'];
  if (map.format !== FORMAT) p.push(`format must be ${FORMAT}`);
  if (typeof map.version !== 'string' || !map.version) p.push('version missing');
  if (map.status !== 'unverified') p.push('status must be unverified');
  if (!Array.isArray(map.entries)) return p.concat('entries is not an array');
  const seen = new Set(), systems = new Set(Object.values(S.SYSTEMS));
  map.entries.forEach((e, i) => {
    const w = `entries[${i}]`;
    if (!isObj(e)) return p.push(`${w} is not an object`);
    if (typeof e.codeSystem !== 'string' || !e.codeSystem || typeof e.code !== 'string' || !e.code) return p.push(`${w} needs codeSystem and code`);
    if (systems.has(e.codeSystem)) p.push(`${w} ${keyOf(e)}: a standard code system needs no mapping`);
    if (seen.has(keyOf(e))) p.push(`${w} ${keyOf(e)} listed twice`);
    seen.add(keyOf(e));
    if (!STATUS.includes(e.status)) p.push(`${w} status must be one of ${STATUS.join(', ')}`);
    if (e.status === 'unmapped' && e.target !== null) p.push(`${w} unmapped needs target null`);
    if (e.status === 'proposed') {
      if (!isObj(e.target) || !systems.has(e.target.system) || typeof e.target.code !== 'string' || !e.target.code) p.push(`${w} proposed needs target {system, code} of a standard system`);
    }
  });
  return p;
}

function uncoveredCodes(map, ccis) {
  const have = new Set(map.entries.map(keyOf));
  return [...new Set(ccis.localCodes.map(keyOf))].filter((k) => !have.has(k)).sort();
}

module.exports = { validateCcisMap, uncoveredCodes, FORMAT };

module.exports.selftest = async function selftest() {
  const assert = require('assert');
  const map = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'mappings', 'ccis-vcc-map.json'), 'utf8'));
  assert.deepStrictEqual(validateCcisMap(map), []);
  const bad = (f) => { const m = JSON.parse(JSON.stringify(map)); f(m); return validateCcisMap(m); };
  assert.ok(bad((m) => { m.entries.push(m.entries[0]); }).some((x) => /twice/.test(x)));
  assert.ok(bad((m) => { m.entries[0].target = { system: S.SYSTEMS.loinc, code: '1' }; }).some((x) => /target null/.test(x)));
  assert.ok(bad((m) => { m.entries[0].status = 'proposed'; }).some((x) => /proposed needs target/.test(x)));
  assert.ok(bad((m) => { m.entries[0].status = 'reviewed'; }).some((x) => /status must be one of/.test(x)));
  assert.ok(bad((m) => { m.entries[0].codeSystem = S.SYSTEMS.loinc; }).some((x) => /needs no mapping/.test(x)));
  assert.ok(bad((m) => { m.status = 'reviewed'; }).some((x) => /unverified/.test(x)));
  assert.ok(bad((m) => { m.entries[0].status = 'proposed'; m.entries[0].target = { system: S.SYSTEMS.loinc, code: '4548-4' }; }).length === 0);
  assert.deepStrictEqual(validateCcisMap(null), ['map is not an object']);
  const dirs = [process.env.VCC_MARKETPLACE_DIR, path.join(__dirname, '..', '..', '..', 'Vibe-Rounds---Marketplace'), path.join(__dirname, '..', '..', 'cache', 'Vibe-Rounds---Marketplace')].filter(Boolean);
  const real = dirs.find((d) => fs.existsSync(path.join(d, 'fhir', 'manifest.json')));
  let note = 'real clone NOT FOUND, skipped (set VCC_MARKETPLACE_DIR)';
  if (real) {
    const { loadMarketplace } = require('./reader');
    const { extractCcis } = require('./ccis');
    const r = extractCcis(await loadMarketplace(real));
    assert.deepStrictEqual(uncoveredCodes(map, r), []);
    note = `real clone: all ${new Set(r.localCodes.map(keyOf)).size} local codes are listed`;
  }
  console.log(`ccis-map.js selftest: ok (${map.entries.length} entries, bad inputs). ${note}`);
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest().catch((e) => { console.error(e); process.exit(1); });
