'use strict';
// Checks vendor/PROVENANCE.json against the files on disk.
//   node vendor/verify.js --selftest
// 1. every vendored file exists, and its sha256 and size match the record;
// 2. removing the header gives back exactly the source bytes (sourceSha256);
// 3. no file in vendor/ is missing from the record;
// 3b. (S8.04a) npm bundles in the `npm` list: file and licence exist, with the recorded sha256 and size, untouched (no header); version and tarball integrity are recorded;
// 4. the vendored modules load, and lab-ranges.js passes its own selftest.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const sha = b => crypto.createHash('sha256').update(b).digest('hex');

function listFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? listFiles(p) : [p];
  });
}

// Returns a list of problems (empty = fine).
function check(rootDir = ROOT) {
  const problems = [];
  const provPath = path.join(rootDir, 'vendor', 'PROVENANCE.json');
  if (!fs.existsSync(provPath)) return ['vendor/PROVENANCE.json is missing'];
  let prov;
  try { prov = JSON.parse(fs.readFileSync(provPath, 'utf8')); } catch (e) { return ['PROVENANCE.json is not valid JSON: ' + e.message]; }
  if (prov.format !== 'vcc-fhir/vendor-provenance/1') problems.push('unknown PROVENANCE format: ' + prov.format);
  const endMark = prov.headerEnd + '\n';
  const known = new Set();
  for (const f of prov.files || []) {
    known.add(path.join(rootDir, f.path));
    const p = path.join(rootDir, f.path);
    if (!fs.existsSync(p)) { problems.push('missing file: ' + f.path); continue; }
    const body = fs.readFileSync(p);
    if (sha(body) !== f.vendoredSha256) problems.push('vendored sha256 differs (file was edited?): ' + f.path);
    if (body.length !== f.bytes) problems.push('size differs: ' + f.path);
    const text = body.toString('utf8'), at = text.indexOf(endMark);
    if (at < 0) { problems.push('header end marker not found: ' + f.path); continue; }
    const src = body.subarray(Buffer.byteLength(text.slice(0, at + endMark.length)));
    if (sha(src) !== f.sourceSha256) problems.push('source bytes after header do not match sourceSha256: ' + f.path);
    if (!/^[0-9a-f]{40}$/.test(f.commit || '')) problems.push('commit is not a 40-char hash: ' + f.path);
  }
  for (const e of prov.npm || []) {   // npm bundles: the package's own bytes, no header
    for (const [file, want, label] of [[e.path, e.sha256, 'file'], [e.licensePath, e.licenseSha256, 'licence']]) {
      const p = path.join(rootDir, file || '');
      known.add(p);
      if (!file || !fs.existsSync(p)) { problems.push(`missing npm ${label}: ${file}`); continue; }
      if (sha(fs.readFileSync(p)) !== want) problems.push(`npm ${label} sha256 differs (edited?): ${file}`);
    }
    if (e.path && fs.existsSync(path.join(rootDir, e.path)) && fs.statSync(path.join(rootDir, e.path)).size !== e.bytes) problems.push('size differs: ' + e.path);
    if (!/^\d+\.\d+\.\d+$/.test(e.version || '') || !/^sha512-/.test(e.tarballIntegrity || '') || !/^[0-9a-f]{64}$/.test(e.tarballSha256 || '')) problems.push('npm version or tarball integrity not recorded: ' + e.package);
  }
  for (const p of listFiles(path.join(rootDir, 'vendor'))) {
    const rel = path.relative(rootDir, p).split(path.sep).join('/');
    if (rel === 'vendor/PROVENANCE.json' || rel === 'vendor/verify.js' || rel.endsWith('/.gitkeep')) continue;
    if (!known.has(p)) problems.push('file in vendor/ is not in PROVENANCE.json: ' + rel);
  }
  return problems;
}

function selftest() {
  const assert = require('assert');
  const os = require('os');

  // 1. the real repo is clean
  assert.deepStrictEqual(check(), [], 'real vendor/ must verify');

  // 2. the vendored modules load and do what they claim
  const prov = JSON.parse(fs.readFileSync(path.join(ROOT, 'vendor', 'PROVENANCE.json'), 'utf8'));
  assert.strictEqual(prov.files.length, 3);
  const importCore = require('./case-app/import-core.js');
  const parsed = importCore.parseJsonText(JSON.stringify({ resourceType: 'Bundle', entry: [{ resource: { resourceType: 'Patient', id: 'p1' } }] }), 'x.json');
  assert.strictEqual(parsed.count, 1);
  assert.strictEqual(typeof require('./case-app/patient-graph-view.js').layout, 'function');
  const lr = spawnSync(process.execPath, [path.join(__dirname, 'case-app', 'lab-ranges.js'), '--selftest'], { encoding: 'utf8' });
  assert.strictEqual(lr.status, 0, 'lab-ranges selftest failed: ' + (lr.stderr || lr.stdout));

  // 3. tampering is caught (work on a temp copy)
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vcc-vendor-'));
  const copy = (from, to) => { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(from, to); };
  const fresh = () => { for (const f of [...prov.files, ...(prov.npm || []).flatMap(e => [{ path: e.path }, { path: e.licensePath }])]) copy(path.join(ROOT, f.path), path.join(tmp, f.path)); copy(path.join(ROOT, 'vendor/PROVENANCE.json'), path.join(tmp, 'vendor/PROVENANCE.json')); };
  const target = path.join(tmp, prov.files[0].path);

  fresh();
  assert.deepStrictEqual(check(tmp), [], 'temp copy starts clean');

  fs.appendFileSync(target, '\n// edited\n');
  assert.ok(check(tmp).some(p => p.includes('was edited')), 'edit must be caught');

  fresh(); fs.writeFileSync(target, fs.readFileSync(target, 'utf8').replace('Source commit:', 'Source commit (changed):'));
  assert.ok(check(tmp).length > 0, 'header change must be caught');

  fresh(); fs.unlinkSync(target);
  assert.ok(check(tmp).some(p => p.startsWith('missing file')), 'missing file must be caught');

  fresh(); fs.writeFileSync(path.join(tmp, 'vendor', 'stray.js'), '// stray\n');
  assert.ok(check(tmp).some(p => p.includes('not in PROVENANCE')), 'stray file must be caught');

  fresh(); fs.rmSync(path.join(tmp, 'vendor', 'PROVENANCE.json'));
  assert.ok(check(tmp).some(p => p.includes('PROVENANCE.json is missing')), 'missing record must be caught');

  // S8.04a: the npm bundle is checked too
  assert.ok((prov.npm || []).some(e => e.package === 'cytoscape'), 'cytoscape is recorded');
  const npmFile = path.join(tmp, prov.npm[0].path);
  fs.rmSync(path.join(tmp, 'vendor', 'stray.js'), { force: true });
  fresh(); assert.deepStrictEqual(check(tmp), [], 'copy with npm files starts clean');
  fs.appendFileSync(npmFile, '\n// edited\n'); assert.ok(check(tmp).some(p => p.includes('npm file sha256 differs')), 'edited npm bundle must be caught');
  fresh(); fs.unlinkSync(path.join(tmp, prov.npm[0].licensePath)); assert.ok(check(tmp).some(p => p.startsWith('missing npm licence')), 'missing licence must be caught');
  fresh(); fs.writeFileSync(path.join(tmp, 'vendor', 'cytoscape', 'extra.js'), '// extra\n'); assert.ok(check(tmp).some(p => p.includes('not in PROVENANCE')), 'unlisted file next to the bundle must be caught');

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('vendor/verify.js selftest: ok');
}

if (require.main === module && process.argv.includes('--selftest')) selftest();
module.exports = { check, selftest };
