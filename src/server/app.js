'use strict';
// VCC-FHIR web server (deploy stub V-022, read-only API T-070). Read-only: nothing is stored, no write routes. No dependencies.
//   GET /health  -> { ok, name, version, prototype }
//   GET /        -> ui/index.html;  other GETs serve files under ui/ only (path-checked)
//   POST /context[?asOf=YYYY-MM-DD]  one patient's FHIR Bundle -> { format, asOf, connectome, context }          (S6.11a)
//   POST /signals[?asOf=YYYY-MM-DD]  one patient's FHIR Bundle -> signals response, contract EMR-2: docs/SIGNALS-API.md (S6.11a)
//   These two POST routes only compute an answer: the Bundle is not stored, not logged and never echoed back, also not in an error.
//   Errors are fixed text with a code: bad-json 400, bad-as-of 400, too-large 413, not-a-bundle / many-patients 422.
//   createServer({ connectome, rules, demo, now }): connectome (default: cache/working/connectome.json if present, else an empty graph),
//   rules (default: rules/reviewed/*.rule.json, plus rules/demo only when demo is true), demo (default: env VCC_DEMO=1), now (clock, default new Date()).
// Listens on process.env.PORT (Render sets it), host 0.0.0.0.   Run: npm start
// Self-test:  node src/server/app.js --selftest
const http = require('http');
const fs = require('fs');
const path = require('path');
const UI = path.join(__dirname, '..', '..', 'ui');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };
const HEAD = { 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' };

const MAX_BODY = 2 * 1024 * 1024;
const ROOT = path.join(__dirname, '..', '..');
const MESSAGES = { 'bad-json': 'The body is not valid JSON.', 'bad-as-of': 'asOf must be a date as YYYY-MM-DD.', 'too-large': 'The body is larger than 2 MB.',
  'not-a-bundle': 'Expected one FHIR Bundle.', 'many-patients': 'A Bundle must hold one patient only.', 'not-found': 'not found', 'read-only': 'read-only' };

function loadRulesDir(dir) {
  const R = require('../signals/rule-schema');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(f => f.endsWith('.rule.json')).sort().map(f => {
    const r = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    const v = R.validateRule(r);
    if (!v.ok) throw new Error(`rule file ${f} is not valid: ${v.errors.map(e => e.code + ' ' + e.path).join('; ')}`);   // fail closed at start
    return r;
  });
}
function defaults(o) {
  const demo = o.demo !== undefined ? !!o.demo : process.env.VCC_DEMO === '1';
  let connectome = o.connectome, loaded = !!o.connectome;
  if (!connectome) {
    const f = path.join(ROOT, 'cache', 'working', 'connectome.json');
    loaded = fs.existsSync(f);
    connectome = loaded ? JSON.parse(fs.readFileSync(f, 'utf8')) : { nodes: [], edges: [] };
  }
  const rules = o.rules || loadRulesDir(path.join(ROOT, 'rules', 'reviewed')).concat(demo ? loadRulesDir(path.join(ROOT, 'rules', 'demo')) : []);
  return { demo, connectome, loaded, rules, now: o.now || (() => new Date()) };
}

function createServer(options) {
  const cfg = defaults(options || {});
  const { resolveContext } = require('../context/resolver');
  const { evaluate } = require('../signals/engine');
  const { explain } = require('../signals/explain');
  const R = require('../signals/rule-schema');
  return http.createServer((req, res) => {
    const send = (code, type, body) => { res.writeHead(code, Object.assign({ 'Content-Type': type }, HEAD)); res.end(req.method === 'HEAD' ? undefined : body); };
    const fail = (code, status) => send(status, TYPES['.json'], JSON.stringify({ error: code, message: MESSAGES[code] }));
    let u; try { u = new URL(req.url, 'http://x'); } catch (e) { return send(400, 'text/plain', 'bad request'); }
    if (req.method === 'POST' && (u.pathname === '/context' || u.pathname === '/signals')) {
      const asOfParam = u.searchParams.get('asOf');
      if (asOfParam !== null && !(/^\d{4}-\d{2}-\d{2}$/.test(asOfParam) && !Number.isNaN(Date.parse(asOfParam)))) { req.resume(); return fail('bad-as-of', 400); }
      const chunks = []; let size = 0, over = false;
      req.on('data', c => { size += c.length; if (size > MAX_BODY) over = true; else chunks.push(c); });
      req.on('end', () => {
        if (over) return fail('too-large', 413);
        let bundle; try { bundle = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (e) { return fail('bad-json', 400); }
        const asOf = asOfParam || cfg.now().toISOString().slice(0, 10);
        let context; try { context = resolveContext(bundle, { connectome: cfg.connectome, asOf }); } catch (e) { return fail(e.code === 'many-patients' ? 'many-patients' : 'not-a-bundle', 422); }
        const connectome = { loaded: cfg.loaded };
        if (u.pathname === '/context') return send(200, TYPES['.json'], JSON.stringify({ format: 'vcc-fhir/context-response/1', asOf, connectome, context }));
        const out = evaluate(context, cfg.rules, { demo: cfg.demo });
        const explanations = {};
        for (const sg of out.signals) explanations[sg.ruleId] = explain(sg);
        return send(200, TYPES['.json'], JSON.stringify({ format: 'vcc-fhir/signals-response/1', asOf, demo: out.demo, connectome,
          signals: out.signals, explanations, insufficient: out.insufficient, readOnly: true, notice: R.NOTICE }));
      });
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, 'text/plain', 'read-only');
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
  const srv = createServer({ connectome: { nodes: [], edges: [] }, rules: loadRulesDir(path.join(ROOT, 'rules', 'demo')), demo: true, now: () => new Date('2026-12-10T05:00:00Z') });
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

    // ---- POST /context and POST /signals (S6.11a): every fixture gives the golden signals; the clock is only the default asOf ----
    const post = (route, body, q) => fetch(base + route + (q === undefined ? '' : q), { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) });
    const fx = n => JSON.parse(fs.readFileSync(path.join(ROOT, 'fixtures', n + '.json'), 'utf8'));
    const names = Object.keys(JSON.parse(fs.readFileSync(path.join(ROOT, 'fixtures', 'index.json'), 'utf8')).sha256);
    assert.strictEqual(names.length, 7);
    for (const n of names) {
      const golden = JSON.parse(fs.readFileSync(path.join(ROOT, 'fixtures', 'golden', n + '.signals.json'), 'utf8'));
      const gx = JSON.parse(fs.readFileSync(path.join(ROOT, 'fixtures', 'golden', n + '.explanations.json'), 'utf8'));
      let r = await post('/signals', fx(n)); const j = await r.json();            // no asOf: the injected clock gives 2026-12-10
      assert.strictEqual(r.status, 200, n);
      assert.deepStrictEqual([j.format, j.asOf, j.demo, j.readOnly, j.connectome], ['vcc-fhir/signals-response/1', '2026-12-10', true, true, { loaded: true }], n);
      assert.deepStrictEqual(j.signals, golden.signals, n + ': signals equal the golden file');
      assert.deepStrictEqual(Object.fromEntries(gx.explanations.map(e => [e.ruleId, e.text])), j.explanations, n + ': explanations equal the golden file');
      assert.deepStrictEqual(j.insufficient, [], n);
      r = await post('/context', fx(n), '?asOf=2026-12-10'); const c = await r.json();
      assert.strictEqual(r.status, 200); assert.deepStrictEqual([c.format, c.context.format, c.context.asOf], ['vcc-fhir/context-response/1', 'vcc-fhir/context/1', '2026-12-10']);
    }
    // asOf from the query changes the answer: HbA1c of pt-dm2-a is recent in December, so no overdue signal; in 2028 it is overdue
    let late = await (await post('/signals', fx('pt-dm2-a'), '?asOf=2028-12-10')).json();
    assert.ok(late.signals.some(x => x.ruleId === 'dm2-hba1c-overdue'));
    // without demo mode a draft rule gives nothing
    const plain = createServer({ connectome: { nodes: [], edges: [] }, rules: loadRulesDir(path.join(ROOT, 'rules', 'demo')), demo: false });
    await new Promise(r => plain.listen(0, '127.0.0.1', r));
    try { const j = await (await fetch(`http://127.0.0.1:${plain.address().port}/signals?asOf=2026-12-10`, { method: 'POST', body: JSON.stringify(fx('pt-dm2-missing-a1c')) })).json(); assert.deepStrictEqual([j.demo, j.signals], [false, []]); } finally { plain.close(); }
    // refusals: fixed text, no echo of the body
    const secret = 'Zelda Planted-Name';
    const twoPatients = { resourceType: 'Bundle', type: 'collection', entry: [{ resource: { resourceType: 'Patient', id: 'a', name: [{ text: secret }] } }, { resource: { resourceType: 'Patient', id: 'b' } }] };
    const refusals = [['bad-json', 400, await post('/signals', '{' + secret)], ['not-a-bundle', 422, await post('/signals', { resourceType: 'Patient', name: [{ text: secret }] })],
      ['many-patients', 422, await post('/signals', twoPatients)], ['bad-as-of', 400, await post('/signals', fx('pt-empty'), '?asOf=' + encodeURIComponent('yesterday ' + secret))],
      ['too-large', 413, await post('/signals', JSON.stringify({ resourceType: 'Bundle', pad: 'x'.repeat(2 * 1024 * 1024 + 10) }))]];
    for (const [code, status, r] of refusals) { const t = await r.text(); assert.strictEqual(r.status, status, code); assert.strictEqual(JSON.parse(t).error, code); assert.ok(!t.includes('Zelda'), code + ': body not echoed'); }
    // still read-only: other methods and other POST routes are refused
    for (const m of ['PUT', 'DELETE', 'PATCH']) assert.strictEqual((await fetch(base + '/signals', { method: m, body: '{}' })).status, 405, m);
    assert.strictEqual((await fetch(base + '/signals')).status, 404);
    assert.strictEqual((await post('/connectome', {})).status, 405);
  } finally { srv.close(); }
  console.log('app.js selftest: ok (health, ui, 404, path traversal refused, read-only; POST /context and /signals on 7 fixtures equal the golden files, refusals, no echo)');
};
if (require.main === module) {
  if (process.argv.includes('--selftest')) module.exports.selftest().catch(e => { console.error(e); process.exit(1); });
  else { const port = Number(process.env.PORT) || 3000; createServer().listen(port, '0.0.0.0', () => console.log(`vcc-fhir listening on ${port}`)); }
}
