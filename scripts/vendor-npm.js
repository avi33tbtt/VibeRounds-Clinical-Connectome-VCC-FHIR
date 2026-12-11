'use strict';
// Vendors one npm package's browser bundle into vendor/<name>/ with provenance (S8.04a, V-028). No dependencies (Node >= 18, `tar` on the PATH).
//   node scripts/vendor-npm.js <package> <version> <file inside the tarball> [--license LICENSE]
//   Example: node scripts/vendor-npm.js cytoscape 3.35.0 dist/cytoscape.min.js
// Downloads the tarball from registry.npmjs.org, refuses it unless its sha512 equals the registry's `dist.integrity`, copies the file and the licence
// UNTOUCHED (no header: the bytes are the package's bytes), and records version, tarball integrity and sha256 of both files in vendor/PROVENANCE.json (`npm` list).
// Pick a version that has been out for at least two weeks. No CDN is used at run time: the server serves the vendored file (src/server/app.js).
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto'), https = require('https');
const { spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const sha = (b, a = 'sha256') => crypto.createHash(a).update(b).digest('hex');
const get = url => new Promise((res, rej) => https.get(url, r => {
  if (r.statusCode !== 200) { r.resume(); return rej(new Error(`${url}: HTTP ${r.statusCode}`)); }
  const c = []; r.on('data', d => c.push(d)); r.on('end', () => res(Buffer.concat(c)));
}).on('error', rej));

async function vendor(name, version, file, licence = 'LICENSE') {
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(name) || !/^\d+\.\d+\.\d+$/.test(version)) throw new Error('package name or version looks wrong');
  const meta = JSON.parse(await get(`https://registry.npmjs.org/${name}/${version}`));
  const tgz = await get(meta.dist.tarball);
  const integrity = 'sha512-' + crypto.createHash('sha512').update(tgz).digest('base64');
  if (integrity !== meta.dist.integrity) throw new Error('tarball does not match the registry integrity: nothing written');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vcc-npm-'));
  fs.writeFileSync(path.join(tmp, 'p.tgz'), tgz);
  const x = spawnSync('tar', ['xzf', 'p.tgz'], { cwd: tmp }); if (x.status !== 0) throw new Error('tar failed');
  const body = fs.readFileSync(path.join(tmp, 'package', file)), lic = fs.readFileSync(path.join(tmp, 'package', licence));
  fs.rmSync(tmp, { recursive: true, force: true });
  const dir = path.join(ROOT, 'vendor', name);
  fs.mkdirSync(dir, { recursive: true });
  const out = path.join('vendor', name, path.basename(file)).split(path.sep).join('/'), outLic = `vendor/${name}/LICENSE`;
  fs.writeFileSync(path.join(ROOT, out), body); fs.writeFileSync(path.join(ROOT, outLic), lic);
  const pf = path.join(ROOT, 'vendor', 'PROVENANCE.json'), prov = JSON.parse(fs.readFileSync(pf, 'utf8'));
  prov.npm = (prov.npm || []).filter(e => e.package !== name);
  prov.npm.push({ package: name, version, license: meta.license, path: out, sourcePath: file, sha256: sha(body), bytes: body.length, licensePath: outLic, licenseSha256: sha(lic), tarballIntegrity: meta.dist.integrity, tarballSha256: sha(tgz), why: 'S8.04 graph canvas (MIT; no CDN at run time)' });
  fs.writeFileSync(pf, JSON.stringify(prov, null, 2) + '\n');
  return prov.npm[prov.npm.length - 1];
}
module.exports = { vendor };
if (require.main === module) {
  const a = process.argv.slice(2), li = a.indexOf('--license');
  if (a.length < 3) { console.error('usage: node scripts/vendor-npm.js <package> <version> <file in tarball> [--license FILE]'); process.exit(2); }
  vendor(a[0], a[1], a[2], li >= 0 ? a[li + 1] : undefined).then(e => console.log(`vendored ${e.package}@${e.version}: ${e.path} (${e.bytes} bytes, sha256 ${e.sha256.slice(0, 12)})`), e => { console.error(e.message); process.exit(1); });
}
