'use strict';
// Runs every module's selftest listed in SELFTESTS. Add a line per new module.
const { spawnSync } = require('child_process');
const path = require('path');

const SELFTESTS = [
  'vendor/verify.js',
  'src/connectome/schema.js',
  'src/signals/rule-schema.js',
  'src/signals/engine.js',
  'src/signals/demo-rules.js',
  'src/signals/explain.js',
  'src/terminology/loinc.js',
  'src/terminology/pins.js',
  'src/terminology/snomed.js',
  'src/terminology/snomed-rf2.js',
  'src/marketplace/reader.js',
  'src/marketplace/encyclopedia.js',
  'src/marketplace/sync.js',
  'src/marketplace/diff.js',
  'src/marketplace/concepts.js',
  'src/marketplace/ccis.js',
  'src/marketplace/package-nodes.js',
  'src/connectome/structural-edges.js',
  'src/connectome/terminology-edges.js',
  'src/connectome/slice.js',
  'src/connectome/when.js',
  'src/connectome/export-slices.js',
  'src/connectome/identity.js',
  'src/connectome/builder.js',
  'src/connectome/review-state.js',
  'src/connectome/queries.js',
  'scripts/update-connectome.js',
  'scripts/export-slices.js',
  'scripts/publish-connectome.js',
  'src/connectome/matcher.js',
  'src/server/app.js',
  'src/fhir/extract.js',
  'src/fhir/fixtures-check.js',
  'src/fhir/concept-map.js',
  'src/context/resolver.js',
  'src/setup/store.js',
  'src/setup/select.js',
  'src/setup/admin.js',
  'src/setup/catalogue.js',
  'src/setup/preview.js',
  'src/setup/updates.js',
  'src/setup/pinned.js',
  // e.g. 'src/connectome/schema.js',
];

let failed = 0;
for (const rel of SELFTESTS) {
  const r = spawnSync(process.execPath, [path.join(__dirname, '..', rel), '--selftest'], { stdio: 'inherit' });
  if (r.status !== 0) { failed++; console.error('FAIL: ' + rel); } else { console.log('ok:   ' + rel); }
}
console.log(`\n${SELFTESTS.length} selftest(s), ${failed} failed`);
process.exit(failed ? 1 : 0);
