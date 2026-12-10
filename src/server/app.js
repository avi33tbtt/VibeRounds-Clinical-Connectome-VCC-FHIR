'use strict';
// VCC-FHIR web server (deploy stub V-022, read-only API T-070). Read-only: nothing is stored, no write routes. No dependencies.
//   GET /health  -> { ok, name, version, prototype }
//   GET /        -> ui/index.html;  other GETs serve files under ui/ only (path-checked)
//   POST /context[?asOf=YYYY-MM-DD]  one patient's FHIR Bundle -> { format, asOf, connectome, context }          (S6.11a)
//   POST /signals[?asOf=YYYY-MM-DD]  one patient's FHIR Bundle -> signals response, contract EMR-2: docs/SIGNALS-API.md (S6.11a)
//   GET /connectome[?reviewState=reviewed|all]  the built connectome (404 not-built when none is loaded)                (S6.11b)
//   GET /concept/:system/:code[?reviewState=]   one concept node, the packages naming it, its neighbours; :system is loinc, snomed, rxnorm, icd10
//                or the URL-encoded system address. reviewState default "reviewed": hidden results are counted in hiddenCount, not shown.
//   These two POST routes only compute an answer: the Bundle is not stored, not logged and never echoed back, also not in an error.
//   Errors are fixed text with a code: bad-json 400, bad-as-of 400, too-large 413, not-a-bundle / many-patients 422.
//   createServer({ connectome, rules, demo, now, cacheDir, packageStatus }): connectome (default: <cacheDir>/working/connectome.json if present, else an empty graph; cacheDir default cache/),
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
  'not-a-bundle': 'Expected one FHIR Bundle.', 'many-patients': 'A Bundle must hold one patient only.', 'not-found': 'not found', 'read-only': 'read-only', 'not-built': 'No connectome has been built yet. Run: npm run update.',
  'bad-system': 'Unknown code system. Use loinc, snomed, rxnorm, icd10 or the encoded system address.', 'bad-review-state': 'reviewState must be reviewed or all.' };
const SYSTEM_ALIASES = { loinc: 'http://loinc.org', snomed: 'http://snomed.info/sct', rxnorm: 'http://www.nlm.nih.gov/research/umls/rxnorm', icd10: 'http://hl7.org/fhir/sid/icd-10' };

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
    const f = path.join(o.cacheDir || path.join(ROOT, 'cache'), 'working', 'connectome.json');
    loaded = fs.existsSync(f);
    connectome = loaded ? JSON.parse(fs.readFileSync(f, 'utf8')) : { nodes: [], edges: [] };
  }
  const rules = o.rules || loadRulesDir(path.join(ROOT, 'rules', 'reviewed')).concat(demo ? loadRulesDir(path.join(ROOT, 'rules', 'demo')) : []);
  let packageStatus = o.packageStatus;
  if (!packageStatus && !o.connectome) {
    const m = path.join(o.cacheDir || path.join(ROOT, 'cache'), 'working', 'meta.json');
    packageStatus = fs.existsSync(m) ? (JSON.parse(fs.readFileSync(m, 'utf8')).packageStatus || undefined) : undefined;
  }
  return { demo, connectome, loaded, rules, packageStatus, now: o.now || (() => new Date()) };
}

function createServer(options) {
  const cfg = defaults(options || {});
  const { resolveContext } = require('../context/resolver');
  const { evaluate } = require('../signals/engine');
  const { explain } = require('../signals/explain');
  const R = require('../signals/rule-schema');
  const graph = require('../connectome/queries').createGraph(cfg.connectome, { packageStatus: cfg.packageStatus });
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
    if (u.pathname === '/connectome' || u.pathname.startsWith('/concept/')) {
      const rs = u.searchParams.get('reviewState') || 'reviewed';
      if (rs !== 'reviewed' && rs !== 'all') return fail('bad-review-state', 400);
      const json = (code, o) => send(code, TYPES['.json'], JSON.stringify(o));
      if (!cfg.loaded) return fail('not-built', 404);
      if (u.pathname === '/connectome') return json(200, { format: 'vcc-fhir/connectome-response/1', reviewState: rs, connectome: cfg.connectome, packageStatus: cfg.packageStatus || null, readOnly: true, notice: R.NOTICE });
      let seg; try { seg = u.pathname.split('/').slice(2).map(decodeURIComponent); } catch (e) { return send(400, 'text/plain', 'bad request'); }
      if (seg.length !== 2 || !seg[1]) return fail('not-found', 404);
      const system = SYSTEM_ALIASES[seg[0].toLowerCase()] || (Object.values(SYSTEM_ALIASES).includes(seg[0]) ? seg[0] : null);
      if (!system) return fail('bad-system', 400);
      const id = `${system}|${seg[1]}`;
      const node = graph.nodes({ reviewState: 'all' }).items.find(n => n.id === id && n.kind === 'concept');
      if (!node) return fail('not-found', 404);
      return json(200, { format: 'vcc-fhir/concept-response/1', reviewState: rs, node, packages: graph.packagesForConcept(id, { reviewState: rs }),
        neighbours: graph.neighbours(id, { reviewState: rs }), readOnly: true, notice: R.NOTICE });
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

    // ---- S6.11b: GET /connectome and GET /concept, and a smoke test of every route ----
    const example = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs', 'examples', 'connectome-draft.json'), 'utf8'));
    const withGraph = createServer({ connectome: example, rules: [], demo: false });
    const nothing = createServer({ rules: [], demo: false, cacheDir: path.join(require('os').tmpdir(), 'vcc-no-such-cache-' + process.pid) });
    for (const x of [withGraph, nothing]) await new Promise(r => x.listen(0, '127.0.0.1', r));
    const g = `http://127.0.0.1:${withGraph.address().port}`, n0 = `http://127.0.0.1:${nothing.address().port}`;
    try {
      const get = async (b, u) => { const r = await fetch(b + u); return [r.status, await r.json().catch(() => null)]; };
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
      // smoke: every route answers, and nothing can write
      const routes = ['/health', '/', '/connectome', '/concept/loinc/4548-4', '/signals', '/context'];
      for (const r of routes) for (const m of ['PUT', 'DELETE', 'PATCH']) { const st2 = (await fetch(g + r, { method: m, body: '{}' })).status; assert.ok(st2 === 405 || st2 === 404, m + ' ' + r + ' -> ' + st2); }
      for (const r of ['/health', '/connectome', '/concept/loinc/4548-4']) assert.strictEqual((await fetch(g + r, { method: 'POST', body: '{}' })).status, 405, 'POST ' + r);
      for (const nme of names) assert.strictEqual((await fetch(g + '/signals?asOf=2026-12-10', { method: 'POST', body: JSON.stringify(fx(nme)) })).status, 200, nme);
    } finally { withGraph.close(); nothing.close(); }
  } finally { srv.close(); }
  console.log('app.js selftest: ok (health, ui, 404, path traversal refused, read-only; POST /context and /signals on 7 fixtures equal the golden files, refusals, no echo; GET /connectome and /concept, not-built, review state, no write route)');
};
if (require.main === module) {
  if (process.argv.includes('--selftest')) module.exports.selftest().catch(e => { console.error(e); process.exit(1); });
  else { const port = Number(process.env.PORT) || 3000; createServer().listen(port, '0.0.0.0', () => console.log(`vcc-fhir listening on ${port}`)); }
}
