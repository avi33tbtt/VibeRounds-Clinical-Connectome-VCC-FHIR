'use strict';
// VCC-FHIR web server (deploy stub V-022, read-only API T-070). Browsing only: nothing is stored and there are no write routes. No dependencies.
// S6.22a (owner 2026-12-10: only VCF suggests to the EMR): POST /signals, POST /context and the /setup routes are gone. VCC takes no patient data.
//   GET /health  -> { ok, name, version, prototype }
//   GET /        -> ui/index.html;  other GETs serve files under ui/ only (path-checked), plus the npm bundles listed in vendor/PROVENANCE.json under /vendor/ (S8.04a)
//   GET /connectome[?reviewState=reviewed|all]  the built connectome (404 not-built when none is loaded)                (S6.11b)
//   GET /concept/:system/:code[?reviewState=]   one concept node, the packages naming it, its neighbours; :system is loinc, snomed, rxnorm, icd10
//                or the URL-encoded system address. reviewState default "reviewed": hidden results are counted in hiddenCount, not shown.
//   createServer({ connectome, cacheDir, packageStatus }): connectome (default: <cacheDir>/working/connectome.json if present, else an empty graph; cacheDir default cache/).
// Listens on process.env.PORT (Render sets it). Address: HOST if set, 0.0.0.0 on Render, otherwise 127.0.0.1 (S8.15g3). Host names: VCC_ALLOWED_HOSTS.   Run: npm start
// S8.01c (V-015): `--allow-refresh` [--marketplace-dir DIR] [--cache DIR] turns on POST /connectome/refresh (the only write: runs the Update, writes only under cache/) and listens on 127.0.0.1 only.
//   Without the flag the route answers 404 refresh-disabled. Refused: not a loopback caller or Host/Origin (403 not-local), not application/json (415), one already running (409). A failed refresh leaves the working connectome as it was (502).
// Self-test:  node src/server/app.js --selftest
const http = require('http');
const fs = require('fs');
const path = require('path');
const UI = path.join(__dirname, '..', '..', 'ui');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };
// S8.15g3 (security findings 8, 10): a page policy (the pages use inline script and style, so those stay allowed; nothing may load from, or send to, another site;
// no framing), and a Host check. HSTS is sent only when the request came over HTTPS (X-Forwarded-Proto from the stack's TLS proxy).
const CSP = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
const HEAD = { 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', 'Content-Security-Policy': CSP, 'Referrer-Policy': 'no-referrer' };
const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]'];
// Host names the server answers to: VCC_ALLOWED_HOSTS (comma list, no ports) and RENDER_EXTERNAL_HOSTNAME, plus loopback names. With none set: loopback only, except on Render
// (RENDER set), where the public name is not known here, so nothing is checked. Returns null for "no check".
const allowedHostList = (env = process.env) => {
  const named = [...String(env.VCC_ALLOWED_HOSTS || '').split(','), env.RENDER_EXTERNAL_HOSTNAME || ''].map(h => h.trim().toLowerCase()).filter(Boolean);
  if (named.length) return [...new Set([...named, ...LOOPBACK_HOSTS])];
  return env.RENDER ? null : LOOPBACK_HOSTS.slice();
};
// Which address to listen on: an explicit HOST wins; on Render 0.0.0.0 (Render cannot see a server bound to loopback); otherwise this machine only (S8.15g3, finding 7).
const listenHost = (env = process.env, allowRefresh = false) => allowRefresh ? '127.0.0.1' : (env.HOST && env.HOST.trim()) || (env.RENDER ? '0.0.0.0' : '127.0.0.1');
const hostOnly = h => { const m = typeof h === 'string' && /^(\[[0-9a-f:.]+\]|[a-z0-9.-]+)(:\d{1,5})?$/i.exec(h.trim()); return m ? m[1].toLowerCase() : ''; };

const ROOT = path.join(__dirname, '..', '..');
const MESSAGES = { 'not-found': 'not found', 'not-built': 'No connectome has been built yet. Run: npm run update.',
  'bad-system': 'Unknown code system. Use loinc, snomed, rxnorm, icd10 or the encoded system address.', 'bad-review-state': 'reviewState must be reviewed or all.' };
const NOTICE = require('../signals/rule-schema').NOTICE;
const EXPLORER = require('./explorer');
const SYSTEM_ALIASES = { loinc: 'http://loinc.org', snomed: 'http://snomed.info/sct', rxnorm: 'http://www.nlm.nih.gov/research/umls/rxnorm', icd10: 'http://hl7.org/fhir/sid/icd-10' };

const VENDOR_NPM = () => {   // url path -> { file, sha256 } for each npm file and licence in the record
  const m = new Map();
  try { for (const e of JSON.parse(fs.readFileSync(path.join(ROOT, 'vendor', 'PROVENANCE.json'), 'utf8')).npm || []) { m.set(e.path, { file: e.path, sha256: e.sha256 }); m.set(e.licensePath, { file: e.licensePath, sha256: e.licenseSha256 }); } } catch (e) { /* no record: nothing is served */ }
  return m;
};

function defaults(o) {
  let cacheDir = o.cacheDir || path.join(ROOT, 'cache');
  // Fresh checkouts and hosts without a disk (Render free) have no cache/working: fall back to the committed seed snapshot (seed/working).
  if (!o.connectome && !o.cacheDir && !fs.existsSync(path.join(cacheDir, 'working', 'connectome.json')) && fs.existsSync(path.join(ROOT, 'seed', 'working', 'connectome.json'))) cacheDir = path.join(ROOT, 'seed');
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
  const o = options || {};
  let cfg, graph;
  const load = () => { cfg = defaults(o); graph = require('../connectome/queries').createGraph(cfg.connectome, { packageStatus: cfg.packageStatus }); };
  load();
  // S8.01c (V-015): the one write. Off unless allowRefresh; loopback callers only; writes only under cacheDir (update-connectome.js); one at a time.
  const cacheDir = o.cacheDir || path.join(ROOT, 'cache');
  const refresher = o.refresh || (() => { const U = require('../../scripts/update-connectome'); return U.update({ kind: 'local', dir: path.resolve(o.marketplaceDir || path.join(ROOT, '..', 'Vibe-Rounds---Marketplace')), pull: false }, { cacheDir }); });
  let busy = false;
  const LOOP = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']), LOOPHOST = new Set(['127.0.0.1', 'localhost', '[::1]']);
  const hostName = h => { try { return new URL('http://' + h).hostname; } catch (e) { return null; } };
  const hosts = o.allowedHosts === undefined ? new Set(LOOPBACK_HOSTS) : (o.allowedHosts ? new Set(o.allowedHosts.map(h => String(h).toLowerCase())) : null);
  return http.createServer((req, res) => {
    const headers = Object.assign({}, HEAD, req.headers['x-forwarded-proto'] === 'https' || req.socket.encrypted ? { 'Strict-Transport-Security': 'max-age=15552000' } : {});
    const send = (code, type, body) => { res.writeHead(code, Object.assign({ 'Content-Type': type }, headers)); res.end(req.method === 'HEAD' ? undefined : body); };
    if (hosts && !hosts.has(hostOnly(req.headers.host))) return send(421, 'application/json; charset=utf-8', JSON.stringify({ error: 'bad-host', message: 'This host name is not allowed. Set VCC_ALLOWED_HOSTS.' }));
    const fail = (code, status) => send(status, TYPES['.json'], JSON.stringify({ error: code, message: MESSAGES[code] }));
    let u; try { u = new URL(req.url, 'http://x'); } catch (e) { return send(400, 'text/plain', 'bad request'); }
    if (u.pathname === '/connectome/refresh') {
      const out = (code, o2) => send(code, TYPES['.json'], JSON.stringify(o2));
      if (!o.allowRefresh) return out(404, { error: 'refresh-disabled', message: 'Refresh is off. Start the server with --allow-refresh to enable it.' });
      if (req.method !== 'POST') return out(405, { error: 'post-only', message: 'Use POST.' });
      const origin = req.headers.origin;
      if (!LOOP.has(req.socket.remoteAddress) || !LOOPHOST.has(hostName(req.headers.host || '')) || (origin && hostName(origin.replace(/^[a-z]+:\/\//i, '')) !== hostName(req.headers.host || ''))) return out(403, { error: 'not-local', message: 'Refresh is only for this machine.' });
      if (!/^application\/json(\s*;|$)/i.test(req.headers['content-type'] || '')) return out(415, { error: 'bad-content-type', message: 'Send Content-Type: application/json.' });
      if (busy) return out(409, { error: 'busy', message: 'A refresh is already running.' });
      busy = true;
      req.resume();
      return Promise.resolve().then(refresher).then(r => { load(); out(200, { format: 'vcc-fhir/refresh-response/1', status: r.status, checksum: r.checksum, previousChecksum: r.previousChecksum || null, stats: r.stats, summary: r.diff ? r.diff.summary : null, readOnly: false, notice: NOTICE }); },
        e => out(502, { error: 'refresh-failed', message: String(e && e.message || e).slice(0, 300) + ' The working connectome was left as it was.' })).finally(() => { busy = false; });
    }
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
    if (p.startsWith('/vendor/')) {   // S8.04a: only the npm bundles recorded in vendor/PROVENANCE.json, and only while their bytes still match the record (fails closed)
      const hit = VENDOR_NPM().get(p.slice(1));
      if (!hit) return send(404, 'text/plain', 'not found');
      let buf; try { buf = fs.readFileSync(path.join(ROOT, hit.file)); } catch (e) { return send(404, 'text/plain', 'not found'); }
      if (require('crypto').createHash('sha256').update(buf).digest('hex') !== hit.sha256) return send(500, 'text/plain', 'vendored file does not match vendor/PROVENANCE.json');
      return send(200, hit.file.endsWith('.js') ? TYPES['.js'] : 'text/plain; charset=utf-8', buf);
    }
    if (p === '/') p = '/index.html';
    const full = path.resolve(UI, '.' + p);
    if (p.includes('\0') || (full !== UI && !full.startsWith(UI + path.sep))) return send(404, 'text/plain', 'not found');
    fs.readFile(full, (err, buf) => err ? send(404, 'text/plain', 'not found') : send(200, TYPES[path.extname(full)] || 'application/octet-stream', buf));
  });
}
module.exports = { createServer, allowedHostList, listenHost };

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
    // S8.15g3: page policy, Host check, HSTS only over HTTPS, listen address
    { const csp = r.headers.get('content-security-policy') || '';
      assert.ok(csp.includes("frame-ancestors 'none'") && csp.includes("connect-src 'self'") && csp.includes("object-src 'none'") && !/https?:/.test(csp), 'a page policy that allows no other site');
      assert.strictEqual(r.headers.get('strict-transport-security'), null, 'no HSTS over plain http');
      const viaHost = (host, hdrs = {}) => new Promise((ok, no) => http.get({ host: '127.0.0.1', port: withGraph.address().port, path: '/health', headers: Object.assign({ Host: host }, hdrs) }, x => { x.resume(); x.on('end', () => ok(x)); }).on('error', no));
      for (const h of ['evil.example', 'evil.example:3000', '127.0.0.1.evil.example', 'localhost@evil.example']) assert.strictEqual((await viaHost(h)).statusCode, 421, h);
      for (const h of ['127.0.0.1', '127.0.0.1:3000', 'LOCALHOST:3000', '[::1]:3000']) assert.strictEqual((await viaHost(h)).statusCode, 200, h);
      assert.match((await viaHost('127.0.0.1', { 'X-Forwarded-Proto': 'https' })).headers['strict-transport-security'], /^max-age=\d{7,}$/);
      assert.deepStrictEqual(allowedHostList({}), LOOPBACK_HOSTS); assert.strictEqual(allowedHostList({ RENDER: '1' }), null);
      assert.deepStrictEqual(allowedHostList({ VCC_ALLOWED_HOSTS: 'Vcc.Example.org, ' }), ['vcc.example.org', ...LOOPBACK_HOSTS]);
      assert.deepStrictEqual([listenHost({}), listenHost({ RENDER: '1' }), listenHost({ HOST: '10.0.0.5' }), listenHost({ RENDER: '1' }, true)], ['127.0.0.1', '0.0.0.0', '10.0.0.5', '127.0.0.1']);
      const open = createServer({ connectome: example, allowedHosts: null }); await new Promise(rr => open.listen(0, '127.0.0.1', rr));
      try { assert.strictEqual((await fetch(`http://127.0.0.1:${open.address().port}/health`)).status, 200, 'no check when null'); } finally { open.close(); } }
    r = await fetch(g + '/graph.html'); assert.strictEqual(r.status, 200); { const t = await r.text(); assert.ok(t.includes('Prototype. Synthetic data only') && t.includes('/vendor/cytoscape/cytoscape.min.js') && !/https?:\/\/[^\s"']*\.(js|css)/.test(t.replace(/https?:\/\/localhost/g, '')), 'S8.04b graph page is served and loads only the vendored library'); assert.ok(t.includes('id="m-global"') && t.includes('id="m-concept"') && t.includes('id="m-pathway"') && t.includes('id="m-analytics"'), 'S8.06a to c mode switcher'); }
    r = await fetch(g + '/market.html'); assert.strictEqual(r.status, 200); assert.ok((await r.text()).includes('Prototype. Synthetic data only'), 'S8.03 value view is served');
    r = await fetch(g + '/vendor/cytoscape/cytoscape.min.js'); const cy = Buffer.from(await r.arrayBuffer());
    assert.deepStrictEqual([r.status, /javascript/.test(r.headers.get('content-type')), require('crypto').createHash('sha256').update(cy).digest('hex')], [200, true, JSON.parse(fs.readFileSync(path.join(ROOT, 'vendor', 'PROVENANCE.json'), 'utf8')).npm[0].sha256], 'the vendored library is served, byte for byte');
    for (const u of ['/vendor/case-app/lab-ranges.js', '/vendor/PROVENANCE.json', '/vendor/verify.js', '/vendor/cytoscape/', '/vendor/%2e%2e/package.json', '/vendor/cytoscape/..%2f..%2fpackage.json']) assert.strictEqual((await fetch(g + u)).status, 404, u);
    assert.strictEqual((await fetch(g + '/vendor/cytoscape/LICENSE')).status, 200);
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
    for (const u of ['/connectome/status', '/graph/search?q=a', '/graph/neighbours?id=a', '/graph/path?from=a&to=b', '/graph/packages', '/graph/changes', '/graph/nodes', '/graph/edges']) assert.deepStrictEqual([(await get(n0, u))[0], (await get(n0, u))[1].error], [404, 'not-built'], 'no build: ' + u);
    // S8.02a: list routes for the tables
    [st, body] = await get(g, '/graph/nodes?reviewState=all'); assert.deepStrictEqual([st, body.total], [200, 3]);
    [st, body] = await get(g, '/graph/edges?reviewState=all'); assert.deepStrictEqual([st, body.total, body.items[0].from.label !== undefined], [200, 2, true]);
    assert.deepStrictEqual([(await get(n0, '/graph/nodes'))[1].error, (await get(n0, '/graph/edges'))[1].error], ['not-built', 'not-built']);
    // S8.01b: packages and changes
    [st, body] = await get(g, '/graph/packages?reviewState=all'); assert.deepStrictEqual([st, body.total, body.items[0].id, body.items[0].type, body.items[0].conceptCount, body.items[0].reviewState], [200, 1, 'package|disease-module|dm2', 'disease-module', 1, body.items[0].reviewState]);
    [st, body] = await get(g, '/graph/packages?id=' + encodeURIComponent('package|disease-module|dm2') + '&reviewState=all'); assert.deepStrictEqual([st, body.concepts.map(x => x.id)], [200, ['http://loinc.org|4548-4']]);
    assert.deepStrictEqual([(await get(g, '/graph/packages?id=' + encodeURIComponent('http://loinc.org|4548-4')))[1].error, (await get(g, '/graph/packages?id=nope'))[0]], ['not-a-package', 404]);
    [st, body] = await get(g, '/graph/changes'); assert.deepStrictEqual([st, body.available, body.items], [200, false, []], 'no diff: not an error');
    assert.deepStrictEqual([(await get(n0, '/graph/packages'))[1].error, (await get(n0, '/graph/changes'))[1].error], ['not-built', 'not-built']);
    // S8.01c: refresh is off by default, and on only with the flag
    for (const m of ['POST', 'GET']) { const x = await fetch(g + '/connectome/refresh', { method: m, headers: { 'Content-Type': 'application/json' }, body: m === 'POST' ? '{}' : undefined }); assert.deepStrictEqual([x.status, (await x.json()).error], [404, 'refresh-disabled'], m + ' without the flag'); }
    const cache = fs.mkdtempSync(path.join(require('os').tmpdir(), 'vcc-refresh-'));
    const work = path.join(cache, 'working');
    const write = (nodes) => { fs.mkdirSync(work, { recursive: true }); fs.writeFileSync(path.join(work, 'connectome.json'), JSON.stringify({ nodes, edges: [] })); };
    const concept = n => ({ id: 'http://loinc.org|' + n, kind: 'concept', system: 'http://loinc.org', code: n, display: 'c' + n, version: 'demo-1', status: 'unverified' });
    write([concept('1-1')]);
    let calls = 0, mode = 'ok', release;
    const refreshing = createServer({ cacheDir: cache, allowRefresh: true, refresh: async () => { calls++; if (mode === 'slow') await new Promise(r => { release = r; }); if (mode === 'fail') throw new Error('checksum mismatch'); write([concept('1-1'), concept('2-2')]); return { status: 'updated', checksum: 'c2', previousChecksum: 'c1', stats: { nodes: 2, edges: 0 }, diff: { summary: { added: 1, removed: 0, changed: 0, unchanged: 0 } } }; } });
    await new Promise(r => refreshing.listen(0, '127.0.0.1', r));
    const rf = `http://127.0.0.1:${refreshing.address().port}`;
    const post = (h, b) => fetch(rf + '/connectome/refresh', { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, h), body: b || '{}' });
    try {
      assert.strictEqual((await get(rf, '/connectome/status'))[1].nodes.total, 1);
      assert.strictEqual((await fetch(rf + '/connectome/refresh')).status, 405, 'GET is not a refresh');
      const raw = h => new Promise(r => { const q = require('http').request({ port: refreshing.address().port, host: '127.0.0.1', method: 'POST', path: '/connectome/refresh', headers: Object.assign({ 'Content-Type': 'application/json' }, h) }, x => { x.resume(); x.on('end', () => r(x.statusCode)); }); q.end('{}'); });   // fetch cannot set Host
      assert.deepStrictEqual([await raw({ 'Content-Type': 'text/plain' }), await raw({ Origin: 'http://evil.example' }), await raw({ Host: 'evil.example' })], [415, 403, 421], 'wrong type and foreign origin are refused by the route; a foreign host is refused earlier by the Host check (S8.15g3)');
      assert.strictEqual(calls, 0, 'nothing ran for a refused call');
      let x = await post({ Origin: rf }); body = await x.json();
      assert.deepStrictEqual([x.status, body.status, body.checksum, body.summary.added, calls], [200, 'updated', 'c2', 1, 1]);
      assert.strictEqual((await get(rf, '/connectome/status'))[1].nodes.total, 2, 'the server reads the new connectome without a restart');
      mode = 'fail'; x = await post(); body = await x.json();
      assert.deepStrictEqual([x.status, body.error], [502, 'refresh-failed']); assert.ok(body.message.includes('left as it was'));
      assert.strictEqual((await get(rf, '/connectome/status'))[1].nodes.total, 2, 'a failed refresh changes nothing');
      mode = 'slow'; const first = post(); await new Promise(r => setTimeout(r, 50));
      assert.strictEqual((await post()).status, 409, 'one at a time'); release(); assert.strictEqual((await first).status, 200);
      mode = 'ok'; assert.strictEqual((await post()).status, 200, 'free again afterwards');
    } finally { refreshing.close(); fs.rmSync(cache, { recursive: true, force: true }); }
    // nothing can write
    for (const u of ['/health', '/', '/connectome', '/concept/loinc/4548-4', '/connectome/status', '/graph/search?q=a', '/graph/neighbours?id=a', '/graph/path?from=a&to=b', '/graph/packages', '/graph/changes']) for (const m of ['POST', 'PUT', 'DELETE', 'PATCH']) assert.strictEqual((await fetch(g + u, { method: m, body: '{}' })).status, 405, m + ' ' + u);
  } finally { withGraph.close(); nothing.close(); }
  console.log('app.js selftest: ok (health, ui, path traversal refused, GET /connectome and /concept, explorer routes, opt-in refresh, read-only otherwise; no signals, context or setup routes)');
};
if (require.main === module) {
  if (process.argv.includes('--selftest')) module.exports.selftest().catch(e => { console.error(e); process.exit(1); });
  else {
    const argv = process.argv.slice(2), arg = n => { const i = argv.indexOf(n); return i < 0 ? undefined : argv[i + 1]; };
    const allowRefresh = argv.includes('--allow-refresh'), port = Number(process.env.PORT) || 3000;
    // refresh writes the cache, so the server then listens on this machine only (V-015)
    createServer({ allowRefresh, allowedHosts: allowedHostList(), marketplaceDir: arg('--marketplace-dir'), cacheDir: arg('--cache') && path.resolve(arg('--cache')) }).listen(port, listenHost(process.env, allowRefresh), () => console.log(`vcc-fhir listening on ${port}${allowRefresh ? ' (refresh enabled, this machine only)' : ''}`));
  }
}
