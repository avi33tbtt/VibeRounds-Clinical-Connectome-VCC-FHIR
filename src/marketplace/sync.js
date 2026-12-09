'use strict';
// VCC-FHIR Marketplace sync, the "Update" engine core (T-044, part a). No dependencies (Node >= 18).
//   sync(source, { cacheDir, now? }) -> Promise<{ status, snapshot, fingerprint, counts, previous }>
//     source: anything reader.js accepts (local clone path, { kind: 'http', baseUrl })
//     status: 'first' (no snapshot yet) | 'updated' (content differs from the current snapshot) | 'up-to-date' (nothing written)
//   Everything is verified by reader.js first (sha256 of every listed file). FAILS CLOSED: on any problem it throws, writes nothing
//   that is promoted, and the previous snapshot stays current. A snapshot is built in a temporary folder and renamed, then
//   cache/sync-state.json is replaced. Older snapshots are never deleted here.
//   current(cacheDir) -> { dir, state } | null
// Layout:  <cacheDir>/marketplace/<timestamp>/ (same relative paths as the Marketplace)  and  <cacheDir>/sync-state.json
// catalog.json and refresh.json are navigation data read as JSON by the reader; they are stored re-serialised, not byte for byte.
// Not here (S6.05b): Pages URL with raw-GitHub fallback, `git pull` of a clone, the refresh.json reviewed-checksum rule.
// Self-test:  node src/marketplace/sync.js --selftest

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { loadMarketplace, MarketplaceError } = require('./reader');

const STATE_FORMAT = 'vcc-fhir/sync-state/1';
const sha = b => crypto.createHash('sha256').update(b).digest('hex');

class SyncError extends MarketplaceError { constructor(message, failures) { super(message, failures); this.name = 'SyncError'; } }

function readState(cacheDir) {
  const file = path.join(cacheDir, 'sync-state.json');
  if (!fs.existsSync(file)) return null;
  let s;
  try { s = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { throw new SyncError('sync-state.json is not valid JSON; refusing to guess', [{ code: 'bad-state', path: 'sync-state.json' }]); }
  if (!s || s.format !== STATE_FORMAT || typeof s.current !== 'string' || !/^[A-Za-z0-9._-]+$/.test(s.current)) throw new SyncError('sync-state.json is not a sync state; refusing to guess', [{ code: 'bad-state', path: 'sync-state.json' }]);
  return s;
}

function current(cacheDir) {
  const state = readState(cacheDir);
  return state ? { dir: path.join(cacheDir, 'marketplace', state.current), state } : null;
}

// What is stored, as { relative path -> bytes }: index, manifest, every listed file, and the two optional JSON files.
function collect(mp) {
  const files = new Map();
  for (const rel of ['index.json', 'fhir/manifest.json']) files.set(rel, mp.readFile(rel));
  for (const f of mp.fhirFiles()) files.set(f.path, mp.readFile(f.path));
  for (const e of mp.entries()) files.set(e.path, mp.readFile(e.path));
  if (mp.catalog) files.set('catalog.json', Buffer.from(JSON.stringify(mp.catalog, null, 2) + '\n'));
  if (mp.refresh) files.set('refresh.json', Buffer.from(JSON.stringify(mp.refresh, null, 2) + '\n'));
  return files;
}
const fingerprintOf = files => sha([...files].map(([p, b]) => `${p}\t${sha(b)}`).sort().join('\n'));

function writeAtomic(file, text) { const tmp = file + '.tmp'; fs.writeFileSync(tmp, text); fs.renameSync(tmp, file); }

async function sync(source, options) {
  const opts = options || {};
  if (!opts.cacheDir) throw new SyncError('cacheDir is required');
  const now = (opts.now || (() => new Date()))();
  const previous = readState(opts.cacheDir);
  const mp = await loadMarketplace(source, opts.reader);          // throws on any mismatch: nothing below runs
  const files = collect(mp);
  const fingerprint = fingerprintOf(files);
  const counts = { files: files.size, ...mp.verification.counts };
  if (previous && previous.fingerprint === fingerprint) return { status: 'up-to-date', snapshot: previous.current, fingerprint, counts, previous: previous.current };

  const root = path.join(opts.cacheDir, 'marketplace');
  fs.mkdirSync(root, { recursive: true });
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  let name = stamp, n = 0;
  while (fs.existsSync(path.join(root, name))) name = `${stamp}-${++n}`;
  const tmp = path.join(root, `.tmp-${name}`);
  fs.rmSync(tmp, { recursive: true, force: true });
  try {
    for (const [rel, bytes] of files) {
      const full = path.join(tmp, rel);
      if (!full.startsWith(tmp + path.sep)) throw new SyncError(`path escapes the snapshot: ${rel}`, [{ code: 'unsafe-path', path: rel }]);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, bytes);
    }
    fs.renameSync(tmp, path.join(root, name));
  } catch (e) { fs.rmSync(tmp, { recursive: true, force: true }); throw e; }
  writeAtomic(path.join(opts.cacheDir, 'sync-state.json'), JSON.stringify({ format: STATE_FORMAT, current: name, fingerprint, source: mp.source, fetchedAt: now.toISOString(), counts, previous: previous ? previous.current : null }, null, 2) + '\n');
  return { status: previous ? 'updated' : 'first', snapshot: name, fingerprint, counts, previous: previous ? previous.current : null };
}

module.exports = { sync, current, SyncError, STATE_FORMAT };

// ---- self-test (a small local Marketplace in a temporary folder) ---------------------------------------------------------
module.exports.selftest = async function selftest() {
  const assert = require('assert');
  const os = require('os');
  const mk = p => fs.mkdtempSync(path.join(os.tmpdir(), p));
  const mkt = mk('vcc-sync-mkt-'), cache = path.join(mk('vcc-sync-cache-'), 'cache');
  const w = (rel, content) => { const p = path.join(mkt, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, content); return Buffer.from(content); };
  const build = (m1) => {
    const art = w('artefacts/demo/0.1.0.json', '{"id":"demo","version":"0.1.0"}');
    const f1 = w('fhir/case/pathways/p1.json', '{"id":"p1"}\n'), f2 = w('fhir/cohort/modules/m1.json', m1);
    w('index.json', JSON.stringify({ format: 'ccis-market/1', entries: [{ id: 'demo', type: 'pathway', version: '0.1.0', status: 'draft', path: 'artefacts/demo/0.1.0.json', checksum: 'sha256:' + sha(art) }] }));
    w('catalog.json', JSON.stringify({ format: 'x', counts: {} }));
    w('fhir/manifest.json', JSON.stringify({ format: 'vibe-market-fhir/1', files: [{ path: 'fhir/case/pathways/p1.json', sha256: sha(f1), bytes: f1.length }, { path: 'fhir/cohort/modules/m1.json', sha256: sha(f2), bytes: f2.length }] }));
  };
  const dirs = () => fs.readdirSync(path.join(cache, 'marketplace')).sort();
  const rejects = async (p, code) => { try { await p; } catch (e) { assert.ok(e instanceof MarketplaceError && e.failures.some(f => f.code === code), `expected ${code}, got ${e.message}`); return; } assert.fail('expected rejection: ' + code); };
  let tick = 0; const now = () => new Date(Date.UTC(2026, 11, 10, 8, 0, tick++));

  // first sync: snapshot is a byte copy, state points at it
  build('{"key":"m1"}\n');
  assert.strictEqual(current(cache), null);
  const a = await sync(mkt, { cacheDir: cache, now });
  assert.strictEqual(a.status, 'first');
  assert.deepStrictEqual(a.counts, { files: 6, fhirFiles: 2, artefacts: 1 });
  const snapA = path.join(cache, 'marketplace', a.snapshot);
  assert.ok(fs.readFileSync(path.join(snapA, 'fhir/cohort/modules/m1.json')).equals(fs.readFileSync(path.join(mkt, 'fhir/cohort/modules/m1.json'))));
  assert.strictEqual(current(cache).dir, snapA);
  // second sync, nothing changed: nothing written
  const stateBefore = fs.readFileSync(path.join(cache, 'sync-state.json'), 'utf8');
  const b = await sync(mkt, { cacheDir: cache, now });
  assert.deepStrictEqual([b.status, b.snapshot, dirs().length], ['up-to-date', a.snapshot, 1]);
  assert.strictEqual(fs.readFileSync(path.join(cache, 'sync-state.json'), 'utf8'), stateBefore);
  // a changed file is picked up; the old snapshot stays on disk
  build('{"key":"m1","v":2}\n');
  const c = await sync(mkt, { cacheDir: cache, now });
  assert.deepStrictEqual([c.status, c.previous, dirs().length], ['updated', a.snapshot, 2]);
  assert.notStrictEqual(c.fingerprint, a.fingerprint);
  assert.strictEqual(current(cache).state.current, c.snapshot);
  // a tampered file (listed checksum no longer matches): rejected, old snapshot stays current, no folder left behind
  fs.writeFileSync(path.join(mkt, 'fhir/case/pathways/p1.json'), '{"id":"pX"}\n');
  await rejects(sync(mkt, { cacheDir: cache, now }), 'sha-mismatch');
  assert.deepStrictEqual([current(cache).state.current, dirs().length], [c.snapshot, 2]);
  // a tampered first sync writes no state at all
  const fresh = path.join(mk('vcc-sync-cache-'), 'cache');
  await rejects(sync(mkt, { cacheDir: fresh, now }), 'sha-mismatch');
  assert.ok(!fs.existsSync(path.join(fresh, 'sync-state.json')) && !fs.existsSync(path.join(fresh, 'marketplace')));
  // a damaged state file is refused, not guessed
  build('{"key":"m1","v":2}\n');
  fs.writeFileSync(path.join(cache, 'sync-state.json'), '{nope');
  await rejects(sync(mkt, { cacheDir: cache, now }), 'bad-state');
  console.log('sync.js selftest: ok (first, up to date, changed, tampered, damaged state)');
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest().catch(e => { console.error(e); process.exit(1); });
