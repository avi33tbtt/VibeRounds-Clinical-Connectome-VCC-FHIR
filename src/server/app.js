'use strict';
// VCC-FHIR minimal web server (deploy stub, V-022). Read-only: GET/HEAD only. No dependencies.
//   GET /health  -> { ok, name, version, prototype }
//   GET /        -> ui/index.html;  other GETs serve files under ui/ only (path-checked)
// Listens on process.env.PORT (Render sets it), host 0.0.0.0.   Run: npm start
// Self-test:  node src/server/app.js --selftest
const http = require('http');
const fs = require('fs');
const path = require('path');
const UI = path.join(__dirname, '..', '..', 'ui');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };
const HEAD = { 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' };

function createServer() {
  return http.createServer((req, res) => {
    const send = (code, type, body) => { res.writeHead(code, Object.assign({ 'Content-Type': type }, HEAD)); res.end(req.method === 'HEAD' ? undefined : body); };
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, 'text/plain', 'read-only');
    let p; try { p = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch (e) { return send(400, 'text/plain', 'bad request'); }
    if (p === '/health') return send(200, TYPES['.json'], JSON.stringify({ ok: true, name: 'vcc-fhir', version: require('../../package.json').version, prototype: true }));
    if (p === '/') p = '/index.html';
    const full = path.resolve(UI, '.' + p);
    if (p.includes('\0') || (full !== UI && !full.startsWith(UI + path.sep))) return send(404, 'text/plain', 'not found');
    fs.readFile(full, (err, buf) => err ? send(404, 'text/plain', 'not found') : send(200, TYPES[path.extname(full)] || 'application/octet-stream', buf));
  });
}
module.exports = { createServer };

module.exports.selftest = async function selftest() {
  const assert = require('assert');
  const srv = createServer();
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    let r = await fetch(base + '/health'); const j = await r.json();
    assert.strictEqual(r.status, 200); assert.strictEqual(j.ok, true); assert.strictEqual(j.prototype, true);
    r = await fetch(base + '/'); assert.strictEqual(r.status, 200); assert.ok((await r.text()).includes('Prototype. Synthetic data only'));
    assert.strictEqual((await fetch(base + '/nope.html')).status, 404);
    assert.strictEqual((await fetch(base + '/%2e%2e/package.json')).status, 404);
    assert.strictEqual((await fetch(base + '/..%2fpackage.json')).status, 404);
    assert.strictEqual((await fetch(base + '/', { method: 'POST', body: 'x' })).status, 405);
  } finally { srv.close(); }
  console.log('app.js selftest: ok (health, ui, 404, path traversal refused, read-only)');
};
if (require.main === module) {
  if (process.argv.includes('--selftest')) module.exports.selftest().catch(e => { console.error(e); process.exit(1); });
  else { const port = Number(process.env.PORT) || 3000; createServer().listen(port, '0.0.0.0', () => console.log(`vcc-fhir listening on ${port}`)); }
}
