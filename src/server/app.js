'use strict';
// VCC-FHIR web server (deploy stub V-022, read-only API T-070). Read-only except POST /setup/change (S6.19a): nothing else is stored, no other write routes. No dependencies.
//   GET /health  -> { ok, name, version, prototype }
//   GET /        -> ui/index.html;  other GETs serve files under ui/ only (path-checked)
//   POST /context[?asOf=YYYY-MM-DD]  one patient's FHIR Bundle -> { format, asOf, connectome, context }          (S6.11a)
//   POST /signals[?asOf=YYYY-MM-DD]  one patient's FHIR Bundle -> signals response, contract EMR-2: docs/SIGNALS-API.md (S6.11a)
//   GET /connectome[?reviewState=reviewed|all]  the built connectome (404 not-built when none is loaded)                (S6.11b)
//   GET /concept/:system/:code[?reviewState=]   one concept node, the packages naming it, its neighbours; :system is loinc, snomed, rxnorm, icd10
//                or the URL-encoded system address. reviewState default "reviewed": hidden results are counted in hiddenCount, not shown.
//   GET /setup   the installation's setup, read-only (S6.18c): show and what is on. No names of who changed it, no history (there is no sign-in).
//   POST /signals runs only the rules the setup has switched on; the setup file is read on each request, and nothing is on by default.
//   A damaged setup file gives setup-damaged 500: no signals rather than a guess.
//   POST /setup/change (S6.19a, the only write route): admin only (Authorization: Bearer <token>, admins in VCC_ADMINS_FILE, see src/setup/admin.js).
//   GET /setup/catalogue (S6.19b): what could be switched on (installed rules and slices from cache/slices, or createServer slicesDir), grouped, draft or reviewed, with on and pinnedVersion.
//   Pinned copies (S6.20b): switching an item on or accepting keeps a copy of the pinned content in <setup folder>/pinned (createServer pinnedDir); /signals reads the copy, so an Update changes nothing until an admin accepts (POST /setup/change action accept).
//   GET /setup/updates (S6.20a): switched-on items whose pinned version is not what is offered now (newer-version, changed, other-version, not-offered), and a count of other changes the last Update saw; report only, applied: false.
//   GET /setup/preview?kind=rule|slice&id=  (S6.19c): plain-words preview of one item on the synthetic fixtures (what it would show, what data it needs); no patient input.
//        body { action:'on'|'off', kind:'rule'|'slice', id } or { action:'show', show:'reviewed'|'draft' }; 401 not-admin, 400 bad-json/bad-change, 404 unknown-item, 409 save-refused.
//        The admin's name and the time go into the setup history; version and checksum come from the installed rule, not from the request.
//   These two POST routes only compute an answer: the Bundle is not stored, not logged and never echoed back, also not in an error.
//   Errors are fixed text with a code: bad-json 400, bad-as-of 400, too-large 413, not-a-bundle / many-patients 422.
//   createServer({ connectome, rules, demo, now, cacheDir, packageStatus, setupFile }): setupFile (default: env VCC_SETUP_FILE, else data/setup.json), connectome (default: <cacheDir>/working/connectome.json if present, else an empty graph; cacheDir default cache/),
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
  'bad-system': 'Unknown code system. Use loinc, snomed, rxnorm, icd10 or the encoded system address.', 'bad-review-state': 'reviewState must be reviewed or all.', 'setup-damaged': 'The setup of this installation cannot be read. No signals are given.',
  'not-admin': 'Only a signed-in admin may change the setup.', 'bad-change': 'The change is not understood. Use action on, off or accept with kind rule or slice and an id, or action show with reviewed or draft.',
  'not-on': 'That item is not switched on, so there is no pinned version to accept.', 'pin-failed': 'The pinned copy could not be saved. Nothing was changed.',
  'unknown-item': 'This installation does not have that item.', 'admins-damaged': 'The list of admins cannot be read. Nothing was changed.', 'preview-failed': 'The preview could not be made for this item.', 'save-refused': 'The setup was changed by someone else meanwhile. Read it again and retry.' };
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
  return { demo, connectome, loaded, rules, packageStatus, now: o.now || (() => new Date()),
    cacheDir: o.cacheDir || path.join(ROOT, 'cache'),
    slicesDir: o.slicesDir || path.join(o.cacheDir || path.join(ROOT, 'cache'), 'slices'),
    adminsFile: o.adminsFile || process.env.VCC_ADMINS_FILE || path.join(ROOT, 'data', 'admins.json'),
    setupFile: o.setupFile || process.env.VCC_SETUP_FILE || path.join(ROOT, 'data', 'setup.json'),
    pinnedDir: o.pinnedDir || null };   // null: a folder 'pinned' beside the setup file (S6.20b)
}

function createServer(options) {
  const cfg = defaults(options || {});
  const { resolveContext } = require('../context/resolver');
  const { evaluate } = require('../signals/engine');
  const { explain } = require('../signals/explain');
  const R = require('../signals/rule-schema');
  const { loadSetup } = require('../setup/store');
  const { select } = require('../setup/select');
  const { saveSetup } = require('../setup/store');
  const { loadAdmins, whoIs, applyChange } = require('../setup/admin');
  const { readSlices, buildCatalogue } = require('../setup/catalogue');
  const { previewItem } = require('../setup/preview');
  const { updatesReport } = require('../setup/updates');
  const { savePinned, withPinned, prunePinned } = require('../setup/pinned');
  const pinnedDir = () => cfg.pinnedDir || path.join(path.dirname(cfg.setupFile), 'pinned');
  const readSetup = () => { try { return loadSetup(cfg.setupFile); } catch (e) { return null; } };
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
        const setup = readSetup();
        if (!setup) return fail('setup-damaged', 500);
        const on = select(setup, withPinned(pinnedDir(), setup, { rules: cfg.rules }), { demo: cfg.demo });   // the pinned copies come first (S6.20b); slices play no part in rule signals
        const out = evaluate(context, on.rules, { demo: on.demo });
        const explanations = {};
        for (const sg of out.signals) explanations[sg.ruleId] = explain(sg);
        return send(200, TYPES['.json'], JSON.stringify({ format: 'vcc-fhir/signals-response/1', asOf, demo: out.demo, connectome,
          setup: { show: setup.show, rulesOn: on.rules.map(x => x.id), leftOut: on.leftOut.filter(x => x.kind === 'rule') },
          signals: out.signals, explanations, insufficient: out.insufficient, readOnly: true, notice: R.NOTICE }));
      });
      return;
    }
    if (req.method === 'POST' && u.pathname === '/setup/change') {   // S6.19a: the only route that writes; admin only
      const chunks = []; let size = 0, over = false;
      req.on('data', c => { size += c.length; if (size > 4096) over = true; else chunks.push(c); });
      req.on('end', () => {
        let admins; try { admins = loadAdmins(cfg.adminsFile); } catch (e) { return fail('admins-damaged', 500); }
        const who = whoIs(req.headers.authorization, admins);
        if (!who) return fail('not-admin', 401);
        if (over) return fail('too-large', 413);
        let body; try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (e) { return fail('bad-json', 400); }
        const cur = readSetup(); if (!cur) return fail('setup-damaged', 500);
        const at = cfg.now().toISOString().replace(/\.\d+Z$/, 'Z');
        const r = applyChange(cur, body, who, at, { rules: cfg.rules, slices: readSlices(cfg.slicesDir).slices });
        if (!r.ok) return fail(r.code, r.code === 'unknown-item' ? 404 : 400);
        if (r.pinned) { try { savePinned(pinnedDir(), body.kind, r.pinned); } catch (e) { return fail('pin-failed', 500); } }
        try { saveSetup(cfg.setupFile, r.setup); } catch (e) { return fail('save-refused', 409); }
        try { prunePinned(pinnedDir(), r.setup); } catch (e) { /* an old copy left behind is harmless */ }
        return send(200, TYPES['.json'], JSON.stringify({ format: 'vcc-fhir/setup-response/1', show: r.setup.show, demoMode: cfg.demo,
          items: r.setup.items.map(({ kind, id, version, checksum, at }) => ({ kind, id, version, checksum, at })), readOnly: false, notice: R.NOTICE }));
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
    if (p === '/setup') {
      const s = readSetup();
      if (!s) return fail('setup-damaged', 500);
      return send(200, TYPES['.json'], JSON.stringify({ format: 'vcc-fhir/setup-response/1', show: s.show, demoMode: cfg.demo,
        items: s.items.map(({ kind, id, version, checksum, at }) => ({ kind, id, version, checksum, at })), readOnly: true, notice: R.NOTICE }));
    }
    if (p === '/setup/catalogue') {   // S6.19b: what could be switched on, read-only
      const s = readSetup();
      if (!s) return fail('setup-damaged', 500);
      const { slices, skipped } = readSlices(cfg.slicesDir);
      return send(200, TYPES['.json'], JSON.stringify({ format: 'vcc-fhir/setup-catalogue/1', show: s.show, demoMode: cfg.demo, ...buildCatalogue({ slices, rules: cfg.rules, setup: s }), skipped, readOnly: true, notice: R.NOTICE }));
    }
    if (p === '/setup/updates') {   // S6.20a: what an Update changed for what is switched on; report only, nothing is applied
      const s = readSetup();
      if (!s) return fail('setup-damaged', 500);
      let last = null; try { last = JSON.parse(fs.readFileSync(path.join(cfg.cacheDir, 'working', 'last-diff.json'), 'utf8')).diff; } catch (e) { /* none yet */ }
      return send(200, TYPES['.json'], JSON.stringify({ ...updatesReport(s, { slices: readSlices(cfg.slicesDir).slices, rules: cfg.rules }, last), readOnly: true, notice: R.NOTICE }));
    }
    if (p === '/setup/preview') {   // S6.19c: plain-words preview of one item on the synthetic fixtures; never a patient
      const kind = u.searchParams.get('kind'), id = u.searchParams.get('id');
      if ((kind !== 'rule' && kind !== 'slice') || !id) return fail('bad-change', 400);
      const item = (kind === 'rule' ? cfg.rules : readSlices(cfg.slicesDir).slices).find(x => x.id === id && (kind === 'slice' || x.status === 'reviewed' || x.status === 'draft'));
      if (!item) return fail('unknown-item', 404);
      let out; try { out = previewItem({ kind, item }); } catch (e) { return fail('preview-failed', 500); }
      return send(200, TYPES['.json'], JSON.stringify({ ...out, readOnly: true }));
    }
    if (p === '/') p = '/index.html';
    const full = path.resolve(UI, '.' + p);
    if (p.includes('\0') || (full !== UI && !full.startsWith(UI + path.sep))) return send(404, 'text/plain', 'not found');
    fs.readFile(full, (err, buf) => err ? send(404, 'text/plain', 'not found') : send(200, TYPES[path.extname(full)] || 'application/octet-stream', buf));
  });
}
module.exports = { createServer };

module.exports.selftest = async function selftest() {
  const assert = require('assert');
  const { emptySetup, switchOn, setShow, saveSetup } = require('../setup/store');
  const { pinOf } = require('../setup/select');
  const tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'vcc-app-'));
  const admin = { by: 'admin-planted', at: '2026-12-10T04:00:00Z' };
  const demoRules = loadRulesDir(path.join(ROOT, 'rules', 'demo'));
  const setupWith = (name, rules) => {
    const f = path.join(tmp, name + '.json');
    saveSetup(f, rules.reduce((s, r) => switchOn(s, pinOf('rule', r), admin), setShow(emptySetup(), 'draft', admin)));
    return f;
  };
  const allOn = setupWith('all', demoRules);
  const srv = createServer({ setupFile: allOn, connectome: { nodes: [], edges: [] }, rules: loadRulesDir(path.join(ROOT, 'rules', 'demo')), demo: true, now: () => new Date('2026-12-10T05:00:00Z') });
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
    const plain = createServer({ setupFile: allOn, connectome: { nodes: [], edges: [] }, rules: loadRulesDir(path.join(ROOT, 'rules', 'demo')), demo: false });
    await new Promise(r => plain.listen(0, '127.0.0.1', r));
    try { const j = await (await fetch(`http://127.0.0.1:${plain.address().port}/signals?asOf=2026-12-10`, { method: 'POST', body: JSON.stringify(fx('pt-dm2-missing-a1c')) })).json(); assert.deepStrictEqual([j.demo, j.signals], [false, []]); } finally { plain.close(); }
    // ---- S6.18c: the stored setup decides which rules run ----
    {
      const file = path.join(tmp, 'live.json');
      const s = createServer({ setupFile: file, connectome: { nodes: [], edges: [] }, rules: demoRules, demo: true });
      await new Promise(r => s.listen(0, '127.0.0.1', r));
      const b = `http://127.0.0.1:${s.address().port}`;
      const ask = async () => { const r = await fetch(b + '/signals?asOf=2026-12-10', { method: 'POST', body: JSON.stringify(fx('pt-dm2-missing-a1c')) }); return [r.status, await r.json()]; };
      try {
        let [st, j] = await ask();   // no setup file: nothing is on
        assert.deepStrictEqual([st, j.signals, j.setup], [200, [], { show: 'reviewed', rulesOn: [], leftOut: [] }]);
        fs.copyFileSync(setupWith('one', demoRules.filter(r => r.id === 'dm2-hba1c-missing')), file);   // picked up without a restart
        [st, j] = await ask();
        assert.deepStrictEqual([j.signals.map(x => x.ruleId), j.setup.rulesOn, j.demo], [['dm2-hba1c-missing'], ['dm2-hba1c-missing'], true]);
        const t = await (await fetch(b + '/setup')).text(), g = JSON.parse(t);
        assert.deepStrictEqual([g.format, g.show, g.items.map(x => x.id), g.readOnly], ['vcc-fhir/setup-response/1', 'draft', ['dm2-hba1c-missing'], true]);
        assert.ok(!t.includes('admin-planted') && !('history' in g), 'who changed it is not served');
        for (const m of ['POST', 'PUT', 'DELETE', 'PATCH']) assert.strictEqual((await fetch(b + '/setup', { method: m, body: '{}' })).status, 405, m);
        fs.writeFileSync(file, '{');
        [st, j] = await ask();
        assert.deepStrictEqual([st, j.error, j.signals], [500, 'setup-damaged', undefined]);
        assert.strictEqual((await fetch(b + '/setup')).status, 500);
      } finally { s.close(); }
    }
    // ---- S6.19a: only an admin changes the setup; the name in the history is the admin's, not the request's ----
    {
      const file = path.join(tmp, 'change.json'), adminsFile = path.join(tmp, 'admins.json');
      const { sha } = require('../setup/admin');
      fs.writeFileSync(adminsFile, JSON.stringify([{ name: 'Dr A', tokenSha256: sha('secret-token-of-dr-a') }]));
      const noAdmins = createServer({ setupFile: file, adminsFile: path.join(tmp, 'no-such.json'), connectome: { nodes: [], edges: [] }, rules: demoRules, demo: true });
      const s = createServer({ setupFile: file, adminsFile, slicesDir: path.join(ROOT, 'fixtures', 'slices'), connectome: { nodes: [], edges: [] }, rules: demoRules, demo: true, now: () => new Date('2026-12-10T06:00:00.123Z') });
      await new Promise(r => s.listen(0, '127.0.0.1', r)); await new Promise(r => noAdmins.listen(0, '127.0.0.1', r));
      const b = `http://127.0.0.1:${s.address().port}`;
      const chg = (body, token, base) => fetch((base || b) + '/setup/change', { method: 'POST', headers: token ? { Authorization: 'Bearer ' + token } : {}, body: typeof body === 'string' ? body : JSON.stringify(body) });
      const ask = async () => (await (await fetch(b + '/signals?asOf=2026-12-10', { method: 'POST', body: JSON.stringify(fx('pt-dm2-missing-a1c')) })).json());
      try {
        const one = { action: 'on', kind: 'rule', id: 'dm2-hba1c-missing' };
        for (const [tok, base] of [[null], ['wrong-token-xxxx'], ['secret-token-of-dr-a', `http://127.0.0.1:${noAdmins.address().port}`]]) {
          const r = await chg(one, tok, base); assert.deepStrictEqual([r.status, (await r.json()).error], [401, 'not-admin']);
        }
        assert.ok(!fs.existsSync(file), 'a refused change writes nothing');
        let r = await chg({ action: 'show', show: 'draft', by: 'Mallory' }, 'secret-token-of-dr-a'); assert.strictEqual(r.status, 200);   // demo rules are draft: they run only with show draft
        r = await chg(one, 'secret-token-of-dr-a'); const j = await r.json();
        assert.deepStrictEqual([r.status, j.items.map(x => x.id), j.readOnly], [200, ['dm2-hba1c-missing'], false]);
        assert.deepStrictEqual((await ask()).setup.rulesOn, ['dm2-hba1c-missing'], 'the change is live without a restart');
        const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
        assert.deepStrictEqual(stored.history.map(h => [h.action, h.by, h.at]), [['show', 'Dr A', '2026-12-10T06:00:00Z'], ['on', 'Dr A', '2026-12-10T06:00:00Z']]);
        assert.ok(!(await (await fetch(b + '/setup')).text()).includes('Dr A'), 'who changed it is still not served');
        const codes = [];
        for (const [body, tok] of [['{', 'secret-token-of-dr-a'], [{ action: 'wipe' }, 'secret-token-of-dr-a'], [{ action: 'on', kind: 'rule', id: 'nope' }, 'secret-token-of-dr-a'], [{ action: 'on', kind: 'slice', id: 'x' }, 'secret-token-of-dr-a']]) { const x = await chg(body, tok); codes.push([x.status, (await x.json()).error]); }
        assert.deepStrictEqual(codes, [[400, 'bad-json'], [400, 'bad-change'], [404, 'unknown-item'], [404, 'unknown-item']]);
        // S6.19b: the catalogue lists what is on offer, a slice can be switched on by id only, and both are live
        const cat0 = await (await fetch(b + '/setup/catalogue')).json();
        assert.deepStrictEqual([cat0.format, cat0.readOnly, cat0.items.filter(i => i.kind === 'slice').length, cat0.items.filter(i => i.on).map(i => i.id).join(), cat0.skipped], ['vcc-fhir/setup-catalogue/1', true, 8, 'dm2-hba1c-missing', []]);
        r = await chg({ action: 'on', kind: 'slice', id: 'case-profile-dm2.slice', checksum: 'sha256:' + '0'.repeat(64) }, 'secret-token-of-dr-a'); const js = await r.json();
        assert.deepStrictEqual([r.status, js.items.map(x => x.id).sort()], [200, ['case-profile-dm2.slice', 'dm2-hba1c-missing']]);
        const cat1 = await (await fetch(b + '/setup/catalogue')).json();
        assert.deepStrictEqual(cat1.items.filter(i => i.on).map(i => i.id).sort(), ['case-profile-dm2.slice', 'dm2-hba1c-missing']);
        assert.strictEqual(js.items.find(i => i.id === 'case-profile-dm2.slice').checksum, cat1.items.find(i => i.id === 'case-profile-dm2.slice').checksum, 'pinned checksum is the slice\'s own, not the request\'s');
        for (const m of ['POST', 'PUT', 'DELETE']) assert.strictEqual((await fetch(b + '/setup/catalogue', { method: m, body: '{}' })).status, 405, m);
        await chg({ action: 'off', kind: 'slice', id: 'case-profile-dm2.slice' }, 'secret-token-of-dr-a');
        // S6.20a: the updates report; the offered rule moves to a newer version, the pin does not
        const up0 = await (await fetch(b + '/setup/updates')).json(); assert.deepStrictEqual([up0.format, up0.applied, up0.readOnly, up0.diffSeen], ['vcc-fhir/setup-updates/1', false, true, false]);
        const upSet = JSON.parse(fs.readFileSync(file, 'utf8')); upSet.items.push({ kind: 'slice', id: 'gone.slice', version: '0.1.0', checksum: 'sha256:' + '2'.repeat(64), by: 'Dr A', at: '2026-12-10T06:00:00Z' }); upSet.history.push({ action: 'on', kind: 'slice', id: 'gone.slice', version: '0.1.0', checksum: 'sha256:' + '2'.repeat(64), by: 'Dr A', at: '2026-12-10T06:00:00Z' });
        fs.writeFileSync(file, JSON.stringify(upSet));
        const up1 = await (await fetch(b + '/setup/updates')).json(); assert.deepStrictEqual(up1.onChanged.map(x => `${x.id}:${x.state}`), ['gone.slice:not-offered']);
        assert.strictEqual((await fetch(b + '/setup/updates', { method: 'POST', body: '{}' })).status, 405);
        fs.writeFileSync(file, JSON.stringify({ ...upSet, items: upSet.items.filter(x => x.id !== 'gone.slice'), history: upSet.history.slice(0, -1) }));
        // S6.19c: preview on fixtures only
        const pv = async q => { const x = await fetch(b + '/setup/preview' + q); return [x.status, await x.json()]; };
        let [ps, pj] = await pv('?kind=rule&id=dm2-hba1c-missing');
        assert.deepStrictEqual([ps, pj.format, pj.readOnly, pj.status, pj.onFixtures.length, pj.onFixtures.filter(f => f.outcome === 'would-show').map(f => f.fixture)], [200, 'vcc-fhir/setup-preview/1', true, 'draft', 7, ['pt-dm2-missing-a1c']]);
        [ps, pj] = await pv('?kind=slice&id=case-profile-dm2.slice'); assert.deepStrictEqual([ps, pj.kind, pj.dataNeeded.length > 0], [200, 'slice', true]);
        assert.deepStrictEqual([(await pv('?kind=rule&id=nope'))[0], (await pv('?kind=slice&id=nope'))[0], (await pv('?kind=form&id=x'))[0], (await pv(''))[0]], [404, 404, 400, 400]);
        assert.strictEqual((await fetch(b + '/setup/preview?kind=rule&id=dm2-hba1c-missing', { method: 'POST', body: JSON.stringify(fx('pt-dm2-a')) })).status, 405, 'a patient cannot be posted');
        r = await chg({ action: 'off', kind: 'rule', id: 'dm2-hba1c-missing' }, 'secret-token-of-dr-a'); assert.deepStrictEqual((await r.json()).items, []);
        assert.deepStrictEqual((await ask()).signals, [], 'off means no signal');
        assert.strictEqual((await fetch(b + '/setup/change')).status, 404);   // GET gives nothing
        assert.strictEqual((await chg('x'.repeat(5000), 'secret-token-of-dr-a')).status, 413);
      } finally { s.close(); noAdmins.close(); }
    }
    // ---- S6.20b: an Update changes nothing for a switched-on item until an admin accepts ----
    {
      const file = path.join(tmp, 'pin.json'), adminsFile = path.join(tmp, 'admins-pin.json'), TOK = 'secret-token-of-dr-b';
      const { sha } = require('../setup/admin');
      fs.writeFileSync(adminsFile, JSON.stringify([{ name: 'Dr B', tokenSha256: sha(TOK) }]));
      const offered = demoRules.map(r => ({ ...r }));   // the list the server reads on each request; replaced below to stand for an Update
      const s = createServer({ setupFile: file, adminsFile, slicesDir: path.join(ROOT, 'fixtures', 'slices'), connectome: { nodes: [], edges: [] }, rules: offered, demo: true, now: () => new Date('2026-12-10T07:00:00Z') });
      await new Promise(r => s.listen(0, '127.0.0.1', r));
      const b = `http://127.0.0.1:${s.address().port}`;
      const chg = async body => { const r = await fetch(b + '/setup/change', { method: 'POST', headers: { Authorization: 'Bearer ' + TOK }, body: JSON.stringify(body) }); return [r.status, await r.json()]; };
      const ask = async () => (await fetch(b + '/signals?asOf=2026-12-10', { method: 'POST', body: JSON.stringify(fx('pt-dm2-missing-a1c')) })).json();
      const id = 'dm2-hba1c-missing', idx = offered.findIndex(r => r.id === id), pinnedFiles = () => { try { return fs.readdirSync(path.join(path.dirname(file), 'pinned', 'rule')); } catch (e) { return []; } };
      try {
        assert.deepStrictEqual((await chg({ action: 'accept', kind: 'rule', id }))[1].error, 'not-on', 'accept needs a switched-on item');
        await chg({ action: 'show', show: 'draft' }); await chg({ action: 'on', kind: 'rule', id });
        assert.strictEqual(pinnedFiles().length, 1, 'a copy of the pinned content is kept beside the setup');
        const before = await ask();
        assert.deepStrictEqual(before.signals.map(x => [x.ruleId, x.ruleVersion]), [[id, 1]]);
        // an Update: the Marketplace now offers version 2 with other wording
        offered[idx] = { ...offered[idx], version: 2, output: { ...offered[idx].output, message: 'Newer wording after an Update.' } };
        const same = await ask();
        assert.deepStrictEqual([same.signals, same.explanations, same.setup], [before.signals, before.explanations, before.setup], 'same Bundle, same answer after the Update');
        assert.deepStrictEqual((await (await fetch(b + '/setup/updates')).json()).onChanged.map(x => `${x.id}:${x.state}`), [`${id}:newer-version`], 'the report says a newer version is offered');
        // accept: the offered version is pinned under the admin's name, and the signals follow it
        const [st, acc] = await chg({ action: 'accept', kind: 'rule', id, by: 'Mallory' });
        assert.deepStrictEqual([st, acc.items.find(x => x.id === id).version], [200, 2]);
        const after = await ask();
        assert.deepStrictEqual(after.signals.map(x => [x.ruleId, x.ruleVersion]), [[id, 2]]);
        assert.notDeepStrictEqual(after.explanations, before.explanations);
        assert.ok(JSON.stringify(after).includes('Newer wording after an Update.') && !JSON.stringify(same).includes('Newer wording'));
        const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
        assert.deepStrictEqual(stored.history.slice(-1).map(h => [h.action, h.id, h.version, h.by]), [['on', id, 2, 'Dr B']], 'audited under the admin, not the request');
        assert.strictEqual(pinnedFiles().length, 1, 'only the copy of the pinned version is kept');
        assert.deepStrictEqual((await (await fetch(b + '/setup/updates')).json()).onChanged, [], 'nothing left to accept');
        // an item no longer offered keeps working from its copy; accept then says it has nothing to take
        offered.splice(idx, 1);
        assert.deepStrictEqual((await ask()).signals.map(x => x.ruleVersion), [2], 'a switched-on item that is no longer offered still runs from its copy');
        assert.deepStrictEqual((await chg({ action: 'accept', kind: 'rule', id }))[1].error, 'unknown-item');
        // a copy that was altered on disk is not used: the rule is left out and reported, never run
        const cp = path.join(path.dirname(file), 'pinned', 'rule', pinnedFiles()[0]);
        fs.writeFileSync(cp, JSON.stringify({ ...JSON.parse(fs.readFileSync(cp, 'utf8')), title: 'Altered' }));
        const bad = await ask(); assert.deepStrictEqual([bad.signals, bad.setup.leftOut.map(x => x.reason)], [[], ['not-available']]);
        // switching off removes the copy
        await chg({ action: 'off', kind: 'rule', id }); assert.deepStrictEqual(pinnedFiles(), []);
        // accept needs the admin token like every change
        assert.strictEqual((await fetch(b + '/setup/change', { method: 'POST', body: JSON.stringify({ action: 'accept', kind: 'rule', id }) })).status, 401);
      } finally { s.close(); }
    }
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
  } finally { srv.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
  console.log('app.js selftest: ok (health, ui, 404, path traversal refused, read-only; POST /context and /signals on 7 fixtures equal the golden files, refusals, no echo; GET /connectome and /concept, not-built, review state, no write route; setup decides which rules run; only an admin changes the setup, named in the history)');
};
if (require.main === module) {
  if (process.argv.includes('--selftest')) module.exports.selftest().catch(e => { console.error(e); process.exit(1); });
  else { const port = Number(process.env.PORT) || 3000; createServer().listen(port, '0.0.0.0', () => console.log(`vcc-fhir listening on ${port}`)); }
}
