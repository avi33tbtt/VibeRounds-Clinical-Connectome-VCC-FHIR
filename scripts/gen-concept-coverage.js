'use strict';
// Writes docs/MARKETPLACE-CONCEPT-COVERAGE.md from a verified Marketplace clone or URL (T-041).
//   node scripts/gen-concept-coverage.js <path-to-Marketplace-clone | https://base/url/>
// Exits non-zero if the Marketplace fails verification or the scan finds integrity problems.
const fs = require('fs');
const path = require('path');
const { loadMarketplace } = require('../src/marketplace/reader');
const { extractConcepts, renderCoverage } = require('../src/marketplace/concepts');

(async () => {
  const arg = process.argv[2] || process.env.VCC_MARKETPLACE_DIR;
  if (!arg) { console.error('usage: node scripts/gen-concept-coverage.js <Marketplace clone path or base URL>'); process.exit(2); }
  const mp = await loadMarketplace(/^https?:\/\//.test(arg) ? { kind: 'http', baseUrl: arg } : arg);
  const r = extractConcepts(mp);
  const out = path.join(__dirname, '..', 'docs', 'MARKETPLACE-CONCEPT-COVERAGE.md');
  fs.writeFileSync(out, renderCoverage(r, mp) + '\n');
  console.log(`wrote ${path.relative(process.cwd(), out)}: ${r.packages.length} packages, ${r.concepts.length} concepts, ${r.gaps.length} gaps, ${r.problems.length} problems`);
  if (r.problems.length) { console.error(r.problems.map(p => `${p.where}: ${p.message}`).join('\n')); process.exit(1); }
})().catch(e => { console.error(e.message); process.exit(1); });
