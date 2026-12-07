'use strict';
// Copies chosen files from the sibling repos into vendor/ with a provenance header, and writes vendor/PROVENANCE.json.
// Usage: node scripts/vendor-copy.js <dir-containing-the-cloned-repos>
// The source bytes are kept exactly; only a header block is added in front. Never edit vendored files by hand:
// change the source repo and run this again (new commit = new provenance).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const END = '// ---- end of vendored header ----\n';
const REPOS = {
  case: { name: 'VibeRounds-Case-Based-Clinical-Analytics-App', slug: 'avi33tbtt/VibeRounds-Case-Based-Clinical-Analytics-App' }
};
const FILES = [
  { repo: 'case', src: 'lab-ranges.js', dest: 'vendor/case-app/lab-ranges.js', why: 'T-060 value comparison; ranges are demo defaults (unreviewed)' },
  { repo: 'case', src: 'import-core.js', dest: 'vendor/case-app/import-core.js', why: 'T-030 Bundle/NDJSON parsing helpers' },
  { repo: 'case', src: 'patient-graph-view.js', dest: 'vendor/case-app/patient-graph-view.js', why: 'T-071 graph canvas viewer' }
];
const sha = b => crypto.createHash('sha256').update(b).digest('hex');

function main(base) {
  if (!base) throw new Error('Usage: node scripts/vendor-copy.js <dir with cloned repos>');
  const root = path.join(__dirname, '..');
  const out = { format: 'vcc-fhir/vendor-provenance/1', headerEnd: END.trim(), files: [] };
  for (const f of FILES) {
    const repo = REPOS[f.repo], dir = path.join(base, repo.name);
    const commit = execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD']).toString().trim();
    const src = fs.readFileSync(path.join(dir, f.src));
    const header = [
      '// VENDORED FILE. DO NOT EDIT BY HAND.',
      `// Source repo: https://github.com/${repo.slug}`,
      `// Source path: ${f.src}`,
      `// Source commit: ${commit}`,
      `// Source sha256: ${sha(src)}`,
      '// Prototype, synthetic data only. See vendor/PROVENANCE.json and docs/REUSE-MAP.md.',
      END
    ].join('\n');
    const body = Buffer.concat([Buffer.from(header), src]);
    const dest = path.join(root, f.dest);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, body);
    out.files.push({ path: f.dest, repo: repo.slug, sourcePath: f.src, commit, sourceSha256: sha(src), vendoredSha256: sha(body), bytes: body.length, why: f.why });
  }
  fs.writeFileSync(path.join(root, 'vendor', 'PROVENANCE.json'), JSON.stringify(out, null, 2) + '\n');
  console.log('vendored ' + out.files.length + ' file(s)');
}
if (require.main === module) main(process.argv[2]);
module.exports = { END };
