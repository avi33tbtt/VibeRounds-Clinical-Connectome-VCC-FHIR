'use strict';
// VCC-FHIR web server (deploy stub V-022, read-only API T-070). Browsing only: nothing is stored and there are no write routes. No dependencies.
// S6.22a (owner 2026-12-10: only VCF suggests to the EMR): POST /signals, POST /context and the /setup routes are gone. VCC takes no patient data.
//   GET /health  -> { ok, name, version, prototype }
//   GET /        -> ui/index.html;  other GETs serve files under ui/ only (path-checked)
//   GET /connectome[?reviewState=reviewed|all]  the built connectome (404 not-built when none is loaded)                (S6.11b)
//   GET /concept/:system/:code[?reviewState=]   one concept node, the packages naming it, its neighbours; :system is loinc, snomed, rxnorm, icd10
//                or the URL-encoded system address. reviewState default "reviewed": hidden results are counted in hiddenCount, not shown.
//   createServer({ connectome, cacheDir, packageStatus }): connectome (default: <cacheDir>/working/connectome.json if present, else an empty graph; cacheDir default cache/).
// Listens on process.env.PORT (Render sets it), host 0.0.0.0.   Run: npm start
// Self-test:  node src/server/app.js --selftest
const http = require('http');
const fs = require('fs');
const path = require('path');
const UI = path.join(__dirname, '..', '..', 'ui');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };
const HEAD = { 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' };

const ROOT = path.join(__dirname, '..', '..');
const MESSAGES = { 'not-found': 'not found', 'not-built': 'No connectome has been built yet. Run: npm run update.',
  'bad-system': 'Unknown code system. Use loinc, snomed, rxnorm, icd10 or the encoded system address.', 'bad-review-state': 'reviewState must be reviewed or all.' };
const NOTICE = require('../signals/rule-schema').NOTICE;
const EXPLORER = require('./explorer');
const SYSTEM_ALIASES = { loinc: 'http://loinc.org', snomed: 'http://snomed.info/sct', rxnorm: 'http://www.nlm.nih.gov/research/umls/rxnorm', icd10: 'http://hl7.org/fhir/sid/icd-10' };

function defaults(o) {
  const cacheDir = o.cacheDir || path.join(ROOT, 'cache');
  let connectome = o.connectome, loaded = !!o.connectome;
  if (!connectome) {
    const f = path.join(cacheDir, 'working', 'connectome.json');
    loaded = fs.existsSync(f);
    connectome = loaded ? JSON.parse(fs.readFileSync(f, 'utf8')) : { nodes: [], edges: [] };
  }
  let packageStatus = o.packageStatus;
  if (!packageStatus && !o.connectome) {
    const m = path.join(cacheDir, 'working', 'meta.json');
    packageStatus = fs.existsSync(m) ? (JSON.parse(fs.readFileSync(m, 'utf8')).packageStatus || undefined) : undefined;
  }
  let meta = null;
  if (!o.connectome) { const m = path.join(cacheDir, 'working', 'meta.json'); if (fs.existsSync(m)) meta = JSON.parse(fs.readFileSync(m, 'utf8')); }
  let lastDiff = null;
  if (!o.connectome) { const d = path.join(cacheDir, 'working', 'last-diff.json'); if (fs.existsSync(d)) lastDiff = JSON.parse(fs.readFileSync(d, 'utf8')); }
  return { connectome, loaded, packageStatus, meta, lastDiff };
}

function createServer(options) {
  const cfg = defaults(options || {});
  const graph = require('../connectome/queries').createGraph(cfg.connectome, { packageStatus: cfg.packageStatus });
  return http.createServer((req, res) => {
    const send = (code, type, body) => { res.writeHead(code, Object.assign({ 'Content-Type': type }, HEAD)); res.end(req.method === 'HEAD' ? undefined : body); };
    const fail = (code, status) => send(status, TYPES['.json'], JSON.stringify({ error: code, message: MESSAGES[code] }));
    let u; try { u = new URL(req.url, 'http://x'); } catch (e) { return send(400, 'text/plain', 'bad request'); }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, 'text/plain', 'read-only');
    if (EXPLORER.ROUTES.includes(u.pathname)) {   // S8.01a: explorer API (read-only)
      if (!cfg.loaded) return fail('not-built', 404);
      const x = EXPLORER.handle(graph, cfg.connectome, cfg.meta, u, cfg.lastDiff);
      return send(x.status, TYPES['.json'], JSON.stringify(x.body));
    }
    if (u.pathname === '/connectome' || u.pathname.startsWith('/concept/')) {
      const rs = u.searchParams.get('reviewState') || 'reviewed';
      if (rs !== 'reviewed' && rs !== 'all') return fail('bad-review-state', 400);
      const json = (code, o) => send(code, TYPES['.json'], JSON.stringify(o));
      if (!cfg.loaded) return fail('not-built', 404);
      if (u.pathname === '/connectome') return json(200, { format: 'vcc-fhir/connectome-response/1', reviewState: rs, connectome: cfg.connectome, packageStatus: cfg.packageStatus || null, readOnly: true, notice: NOTICE });
      let seg; try { seg = u.pathname.split('/').slice(2).map(decodeURIComponent); } catch (e) { return send(400, 'text/plain', 'bad request'); }
      if (seg.length !== 2 || !seg[1]) return fail('not-found', 404);
      const system = SYSTEM_ALIASES[seg[0].toLowerCase()] || (Object.values(SYSTEM_ALIASES).includes(seg[0]) ? seg[0] : null);
      if (!system) return fail('bad-system', 400);
      const id = `${system}|${seg[1]}`;
      const node = graph.nodes({ reviewState: 'all' }).items.find(n => n.id === id && n.kind === 'concept');
      if (!node) return fail('not-found', 404);
      return json(200, { format: 'vcc-fhir/concept-response/1', reviewState: rs, node, packages: graph.packagesForConcept(id, { reviewState: rs }),
        neighbours: graph.neighbours(id, { reviewState: rs }), readOnly: true, notice: NOTICE });
    }
    let p; try { p = decodeURIComponent(u.pathname); } catch (e) { return send(400, 'text/plain', 'bad request'); }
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
  const example = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs', 'examples', 'connectome-draft.json'), 'utf8'));
  const withGraph = createServer({ connectome: example });
  const nothing = createServer({ cacheDir: path.join(require('os').tmpdir(), 'vcc-no-such-cache-' + process.pid) });
  for (const x of [withGraph, nothing]) await new Promise(r => x.listen(0, '127.0.0.1', r));
  const g = `http://127.0.0.1:${withGraph.address().port}`, n0 = `http://127.0.0.1:${nothing.address().port}`;
  try {
    let r = await fetch(g + '/health'); const j = await r.json();
    assert.deepStrictEqual([r.status, j.ok, j.prototype], [200, true, true]);
    r = await fetch(g + '/'); assert.strictEqual(r.status, 200); assert.ok((await r.text()).includes('Prototype. Synthetic data only'));
    for (const u of ['/nope.html', '/%2e%2e/package.json', '/..%2fpackage.json']) assert.strictEqual((await fetch(g + u)).status, 404, u);

    // S6.22a: VCC offers nothing to the EMR
    for (const u of ['/signals', '/context', '/setup', '/setup/change', '/setup/catalogue', '/setup/updates', '/setup/preview', '/setup.html']) {
      assert.strictEqual((await fetch(g + u)).status, 404, 'GET ' + u);
      assert.strictEqual((await fetch(g + u, { method: 'POST', body: '{}' })).status, 405, 'POST ' + u);
    }

    // S6.11b: GET /connectome and GET /concept
    const get = async (b, u) => { const x = await fetch(b + u); return [x.status, await x.json().catch(() => null)]; };
    let [st, body] = await get(g, '/connectome');
    assert.deepStrictEqual([st, body.format, body.reviewState, body.connectome.nodes.length, body.readOnly], [200, 'vcc-fhir/connectome-response/1', 'reviewed', 3, true]);
    [st, body] = await get(n0, '/connectome'); assert.deepStrictEqual([st, body.error], [404, 'not-built']);
    [st, body] = await get(n0, '/concept/loinc/4548-4'); assert.deepStrictEqual([st, body.error], [404, 'not-built']);
    const all = (await get(g, '/concept/loinc/4548-4?reviewState=all'))[1], rev = (await get(g, '/concept/loinc/4548-4'))[1];
    assert.deepStrictEqual([all.node.id, all.node.display, all.packages.items.map(x => x.id)], ['http://loinc.org|4548-4', 'Hemoglobin A1c', ['package|disease-module|dm2']]);
    assert.ok(all.neighbours.items.length >= rev.neighbours.items.length && rev.neighbours.hiddenCount + rev.neighbours.items.length === all.neighbours.items.length, 'reviewed view hides, and says how many');
    assert.ok(!rev.neighbours.items.some(x => x.edge.class === 'proposed'), 'a proposed edge is not shown in the reviewed view');
    assert.ok(all.neighbours.items.some(x => x.edge.class === 'proposed'));
    const enc = (await get(g, '/concept/' + encodeURIComponent('http://loinc.org') + '/4548-4?reviewState=all'))[1];
    assert.strictEqual(enc.node.id, all.node.id, 'the encoded system address works');
    assert.deepStrictEqual([(await get(g, '/concept/loinc/00000-0'))[0], (await get(g, '/concept/loinc'))[0], (await get(g, '/concept/nope/1'))[1].error, (await get(g, '/connectome?reviewState=x'))[1].error],
      [404, 404, 'bad-system', 'bad-review-state']);
    // S8.01a: explorer routes over HTTP
    [st, body] = await get(g, '/connectome/status'); assert.deepStrictEqual([st, body.format, body.packages.text, body.readOnly], [200, 'vcc-fhir/explorer-response/1', '0 of 1 packages reviewed', true]);
    [st, body] = await get(g, '/graph/search?q=hemoglobin&reviewState=all'); assert.deepStrictEqual([st, body.items.map(x => x.id)], [200, ['http://loinc.org|4548-4']]);
    [st, body] = await get(g, '/graph/neighbours?id=' + encodeURIComponent('http://loinc.org|4548-4') + '&reviewState=all'); assert.deepStrictEqual([st, body.items.length], [200, 2]);
    [st, body] = await get(g, '/graph/path?from=' + encodeURIComponent('package|disease-module|dm2') + '&to=' + encodeURIComponent('http://snomed.info/sct|44054006') + '&reviewState=all'); assert.deepStrictEqual([st, body.found], [200, true]);
    assert.deepStrictEqual([(await get(g, '/graph/search'))[0], (await get(g, '/graph/neighbours?id=nope'))[0], (await get(g, '/graph/nope'))[0]], [400, 404, 404]);
    for (const u of ['/connectome/status', '/graph/search?q=a', '/graph/neighbours?id=a', '/graph/path?from=a&to=b', '/graph/packages', '/graph/changes']) assert.deepStrictEqual([(await get(n0, u))[0], (await get(n0, u))[1].error], [404, 'not-built'], 'no build: ' + u);
    // S8.01b: packages and changes
    [st, body] = await get(g, '/graph/packages?reviewState=all'); assert.deepStrictEqual([st, body.total, body.items[0].id, body.items[0].type, body.items[0].conceptCount, body.items[0].reviewState], [200, 1, 'package|disease-module|dm2', 'disease-module', 1, body.items[0].reviewState]);
    [st, body] = await get(g, '/graph/packages?id=' + encodeURIComponent('package|disease-module|dm2') + '&reviewState=all'); assert.deepStrictEqual([st, body.concepts.map(x => x.id)], [200, ['http://loinc.org|4548-4']]);
    assert.deepStrictEqual([(await get(g, '/graph/packages?id=' + encodeURIComponent('http://loinc.org|4548-4')))[1].error, (await get(g, '/graph/packages?id=nope'))[0]], ['not-a-package', 404]);
    [st, body] = await get(g, '/graph/changes'); assert.deepStrictEqual([st, body.available, body.items], [200, false, []], 'no diff: not an error');
    assert.deepStrictEqual([(await get(n0, '/graph/packages'))[1].error, (await get(n0, '/graph/changes'))[1].error], ['not-built', 'not-built']);
    // nothing can write
    for (const u of ['/health', '/', '/connectome', '/concept/loinc/4548-4', '/connectome/status', '/graph/search?q=a', '/graph/neighbours?id=a', '/graph/path?from=a&to=b', '/graph/packages', '/graph/changes']) for (const m of ['POST', 'PUT', 'DELETE', 'PATCH']) assert.strictEqual((await fetch(g + u, { method: m, body: '{}' })).status, 405, m + ' ' + u);
  } finally { withGraph.close(); nothing.close(); }
  console.log('app.js selftest: ok (health, ui, path traversal refused, GET /connectome and /concept, read-only; no signals, context or setup routes)');
};
if (require.main === module) {
  if (process.argv.includes('--selftest')) module.exports.selftest().catch(e => { console.error(e); process.exit(1); });
  else { const port = Number(process.env.PORT) || 3000; createServer().listen(port, '0.0.0.0', () => console.log(`vcc-fhir listening on ${port}`)); }
}
