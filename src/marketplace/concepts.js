'use strict';
// VCC-FHIR Marketplace concept extractor (T-041). Pure, deterministic, read-only. No dependencies.
//   extractConcepts(mp)  -> result       mp = a VERIFIED Marketplace from reader.js loadMarketplace()
//   renderCoverage(result, mp) -> markdown   (docs/MARKETPLACE-CONCEPT-COVERAGE.md, written by scripts/gen-concept-coverage.js)
// Scans the FHIR section: 3 case pathways, 3 case profiles, 3 cohort disease modules, 17 case analytics, 15 cohort analytics.
// Reports which clinical concepts each uses (SNOMED, LOINC, ICD10, RxNorm codes) and where only free text / local names exist.
// It records what the Marketplace metadata SAYS. It never infers a clinical relationship (PLAN section 3: co-occurrence is not a relationship).
// Attribution is only as fine as the metadata allows:
//   case analytic   -> concept   from a case profile's drillCodes (analytic named explicitly)   via "profile:<key>"
//   disease module  -> concept   from the module's own condition / labs / drugClasses / monitoring / complications / thresholds
//   cohort analytic -> concept   MODULE-LEVEL ONLY (via "module:<key>"): the metadata does not say which section uses which code
// Package keys (V-019): analytics are namespaced by family ("case-<id>", "cohort-<id>", underscores become hyphens) because
// case "dm2-complications" and cohort "dm2_complications" would otherwise collide.
// Self-test:  node src/marketplace/concepts.js --selftest   (set VCC_MARKETPLACE_DIR to also check a real clone)

const fs = require('fs');
const path = require('path');
const S = require('../connectome/schema');
const { extractCcis, renderCcisSection } = require('./ccis');

const FORMAT = 'vcc-fhir/marketplace-concepts/1';
// Marketplace files name a system as people write it ("SNOMED CT", "ICD-10", "RxNorm") or in the short form ("SNOMED", "ICD10"); both are accepted.
const SYS = { SNOMED: S.SYSTEMS.snomed, SNOMEDCT: S.SYSTEMS.snomed, LOINC: S.SYSTEMS.loinc, ICD10: S.SYSTEMS.icd10, RXNORM: S.SYSTEMS.rxnorm };
const sysKey = (name) => String(name).toUpperCase().replace(/[^A-Z0-9]/g, '');
const SYSTEM_LABEL = { [S.SYSTEMS.snomed]: 'SNOMED CT', [S.SYSTEMS.loinc]: 'LOINC', [S.SYSTEMS.icd10]: 'ICD-10', [S.SYSTEMS.rxnorm]: 'RxNorm' };
const isObj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const keyOf = s => String(s).toLowerCase().replace(/_/g, '-');
const byStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const uniqSorted = arr => [...new Set(arr)].sort(byStr);

function extractConcepts(mp) {
  const problems = [], gaps = [], notes = [];
  const problem = (where, message) => problems.push({ where, message });
  const concepts = new Map();      // id -> { id, system, code, labels:Set, prefix }
  const uses = [];                 // { package, concept, role, via, detail? }
  const links = [];                // { from, to, kind }
  const pkgs = new Map();          // package id -> descriptor

  const manifest = mp.manifest;
  if (!isObj(manifest) || !isObj(manifest.case) || !isObj(manifest.cohort)) throw new Error('manifest has no case/cohort sections');

  const addPkg = (type, key, extra) => { const id = S.packageId(type, key); pkgs.set(id, Object.assign({ id, type, key, direct: new Set(), effective: new Set() }, extra)); return id; };
  const addConcept = (sysName, code, label, pkgId, role, via, detail) => {
    const system = SYS[sysKey(sysName)];
    if (!system) { problem(pkgId, `unknown code system "${sysName}" for code "${code}"`); return null; }
    code = String(code);
    if (!S.validateNode({ id: S.conceptId(system, code), kind: 'concept', system, code, display: 'x', version: 'unpinned', status: 'unverified' }).ok) { problem(pkgId, `code "${code}" is not a valid concept code`); return null; }
    const id = S.conceptId(system, code);
    let c = concepts.get(id);
    if (!c) { c = { id, system, code, labels: new Set(), prefix: false }; concepts.set(id, c); }
    if (label) c.labels.add(String(label));
    if (system === S.SYSTEMS.icd10) c.prefix = true;   // modules say: "ICD10 codes are prefixes"
    pkgs.get(pkgId).direct.add(id);
    if (!uses.some(u => u.package === pkgId && u.concept === id && u.role === role && u.via === via)) uses.push({ package: pkgId, concept: id, role, via, ...(detail ? { detail } : {}) });
    return id;
  };

  // ---- read the manifest-listed files (already verified by reader.js) ----
  const filesByRole = role => manifest.files.filter(f => f.role === role).sort((a, b) => byStr(a.path, b.path));
  const read = f => { try { return mp.readFhirJson(f.path); } catch (e) { problem(f.path, e.message); return null; } };

  // case analytics + cohort analytics (descriptors live in the manifest, they have no file of their own)
  const caseAnalytics = new Map(), cohortAnalytics = new Map();
  for (const a of manifest.case.analytics || []) {
    if (!isObj(a) || typeof a.id !== 'string') { problem('manifest.case.analytics', 'entry without id'); continue; }
    const id = addPkg('analytic', 'case-' + keyOf(a.id), { family: 'case', sourceId: a.id, title: a.title || a.id, status: a.status || null, version: a.version == null ? null : String(a.version) });
    caseAnalytics.set(a.id, { pkg: id, usedBy: a.usedBy || [] });
  }
  for (const a of manifest.cohort.analytics || []) {
    if (!isObj(a) || typeof a.id !== 'string') { problem('manifest.cohort.analytics', 'entry without id'); continue; }
    const id = addPkg('analytic', 'cohort-' + keyOf(a.id), { family: 'cohort', sourceId: a.id, title: a.title || a.id, status: a.status || null, version: null, module: a.module });
    cohortAnalytics.set(a.id, { pkg: id, module: a.module });
  }

  // modules
  const modules = new Map(); // key -> { pkg, data }
  for (const f of filesByRole('disease-module')) {
    const d = read(f); if (!d) continue;
    const key = String(d.key);
    const pkg = addPkg('disease-module', keyOf(key), { family: 'cohort', sourceId: key, title: d.title || key, status: d.status || null, version: d.version || null, file: f.path });
    modules.set(key, { pkg, data: d });
    const via = 'module:' + key;
    const cond = isObj(d.condition) ? d.condition : {};
    for (const c of cond.codes || []) addConcept(c.system, c.code, d.title, pkg, 'condition', via);
    for (const l of d.labs || []) if (l.loinc) addConcept('LOINC', l.loinc, l.name, pkg, 'lab', via);
    for (const dc of d.drugClasses || []) for (const r of dc.rxnorm || []) addConcept('RxNorm', r, dc.name, pkg, 'drug-class', via);
    for (const m of d.monitoring || []) {
      const sys = m.kind === 'lab' ? 'LOINC' : m.kind === 'procedure' ? 'SNOMED' : null;   // assumption, reported in notes
      if (!sys) { gaps.push({ package: pkg, kind: 'monitoring-unknown-kind', detail: `monitoring item "${m.item}" has kind "${m.kind}": code system not determined, skipped` }); continue; }
      addConcept(sys, m.code, m.item, pkg, 'monitoring', via);
    }
    for (const comp of d.complications || []) for (const c of comp.codes || []) addConcept(c.system, c.code, comp.name, pkg, 'complication', via);
    for (const [tname, t] of Object.entries(d.thresholds || {})) if (isObj(t) && t.loinc) addConcept('LOINC', t.loinc, tname, pkg, 'threshold', via);
    for (const inc of d.includes || []) links.push({ from: pkg, to: S.packageId('disease-module', keyOf(inc)), kind: 'includes' });
  }
  for (const l of links.filter(l => l.kind === 'includes')) if (!pkgs.has(l.to)) problem(l.from, `includes a module that is not in the Marketplace: ${l.to}`);

  // effective concepts of a module = own + included (cycle-safe)
  const effModule = (pkgId, seen = new Set()) => {
    if (seen.has(pkgId)) return new Set(); seen.add(pkgId);
    const p = pkgs.get(pkgId); if (!p) return new Set();
    const out = new Set(p.direct);
    for (const l of links) if (l.from === pkgId && l.kind === 'includes') for (const c of effModule(l.to, seen)) out.add(c);
    return out;
  };
  for (const m of modules.values()) pkgs.get(m.pkg).effective = effModule(m.pkg);

  // cohort analytics -> module (module-level attribution only)
  for (const [sid, a] of [...cohortAnalytics].sort((x, y) => byStr(x[0], y[0]))) {
    const modPkg = S.packageId('disease-module', keyOf(a.module));
    if (!pkgs.has(modPkg)) { problem(a.pkg, `cohort analytic "${sid}" names module "${a.module}" which is not in the Marketplace`); continue; }
    links.push({ from: a.pkg, to: modPkg, kind: 'module' });
    for (const c of effModule(modPkg)) { pkgs.get(a.pkg).effective.add(c); }
    pkgs.get(a.pkg).viaModule = true;
  }

  // case pathways and profiles
  const pathways = new Map(), profileByTemplate = new Map();
  for (const f of filesByRole('profile')) {
    const d = read(f); if (!d) continue;
    const key = String(d.key);
    const pkg = addPkg('profile', keyOf(key), { family: 'case', sourceId: key, title: d.title || key, status: null, version: null, file: f.path });
    profileByTemplate.set(d.template, pkg);
    links.push({ from: pkg, to: S.packageId('pathway', keyOf(d.template)), kind: 'template' });
    for (const dc of d.drillCodes || []) {
      const a = caseAnalytics.get(dc.analytic);
      if (!a) { problem(pkg, `drillCode names analytic "${dc.analytic}" which is not in the Marketplace`); continue; }
      const detail = String(dc.source || '');
      const via = 'profile:' + key;
      const cid = addConcept(dc.system, dc.code, null, a.pkg, 'drill-code', via, detail);
      if (cid) {
        pkgs.get(pkg).direct.add(cid); pkgs.get(pkg).effective.add(cid); pkgs.get(a.pkg).effective.add(cid);
        if (!detail.startsWith('terminology:')) notes.push({ kind: 'code-source-not-terminology', package: a.pkg, detail: `${dc.system} ${dc.code} in profile "${key}" has source "${detail}" (not the terminology table)` });
      }
    }
  }
  for (const f of filesByRole('template')) {
    const d = read(f); if (!d) continue;
    const key = String(d.key);
    const pkg = addPkg('pathway', keyOf(key), { family: 'case', sourceId: key, title: d.title || key, status: d.status || null, version: null, file: f.path });
    pathways.set(key, pkg);
    const stepIds = [];
    for (const st of d.steps || []) {
      const a = caseAnalytics.get(st.analytic);
      if (!a) { problem(pkg, `step names analytic "${st.analytic}" which is not in the Marketplace`); continue; }
      if (!stepIds.includes(st.analytic)) { stepIds.push(st.analytic); links.push({ from: pkg, to: a.pkg, kind: 'step', ...(st.optional ? { optional: true } : {}) }); }
    }
    const conds = (d.appliesWhen && d.appliesWhen.conditions) || [];
    gaps.push({ package: pkg, kind: 'pathway-free-text-conditions', detail: `appliesWhen.conditions are ${conds.length} free-text terms with no code: ${uniqSorted(conds).join(', ') || '(none)'}` });
    const prof = profileByTemplate.get(key);
    if (!prof) gaps.push({ package: pkg, kind: 'pathway-no-profile', detail: 'no case profile names this pathway as its template, so no codes can be attributed' });
    else for (const st of stepIds) for (const c of pkgs.get(caseAnalytics.get(st).pkg).effective) pkgs.get(pkg).effective.add(c);
  }
  for (const l of links.filter(l => l.kind === 'template')) if (!pkgs.has(l.to)) problem(l.from, `profile template "${l.to}" is not a pathway in the Marketplace`);

  // case analytics: usedBy must exist; no concept link -> gap
  for (const [sid, a] of [...caseAnalytics].sort((x, y) => byStr(x[0], y[0]))) {
    for (const pw of a.usedBy) if (!pathways.has(pw)) problem(a.pkg, `usedBy names pathway "${pw}" which is not in the Marketplace`);
    if (pkgs.get(a.pkg).direct.size === 0) gaps.push({ package: a.pkg, kind: 'analytic-no-concepts', detail: 'no case profile lists a code for this analytic' });
  }

  notes.push({ kind: 'monitoring-system-assumed', package: null, detail: 'Module monitoring items give a code and kind only; kind "lab" is read as LOINC and kind "procedure" as SNOMED CT (not stated in the file).' });
  notes.push({ kind: 'cohort-attribution-module-level', package: null, detail: 'Cohort analytics are linked to concepts through their module only; the metadata does not say which analytic uses which code.' });
  notes.push({ kind: 'icd10-prefix', package: null, detail: 'ICD-10 codes in the modules are category prefixes (e.g. E11), not full codes.' });
  notes.push({ kind: 'labels-local', package: null, detail: 'Labels are the Marketplace\'s own local names, not terminology displays. Official displays come from T-020/T-021.' });

  // stable output
  const conceptList = [...concepts.values()].map(c => ({ id: c.id, system: c.system, code: c.code, labels: uniqSorted([...c.labels]), ...(c.prefix ? { prefix: true } : {}) })).sort((a, b) => byStr(a.id, b.id));
  const packageList = [...pkgs.values()].map(p => ({
    id: p.id, type: p.type, key: p.key, family: p.family, sourceId: p.sourceId, title: p.title, status: p.status, version: p.version,
    ...(p.file ? { file: p.file } : {}), ...(p.module ? { module: p.module } : {}),
    concepts: uniqSorted([...p.direct]), effectiveConcepts: uniqSorted([...p.effective])
  })).sort((a, b) => byStr(a.id, b.id));
  const sortUse = (a, b) => byStr(a.package + a.concept + a.role + a.via, b.package + b.concept + b.role + b.via);
  const sortNote = (a, b) => byStr(a.kind + (a.package || '') + a.detail, b.kind + (b.package || '') + b.detail);
  const dedupe = (arr, f) => { const seen = new Set(); return arr.filter(x => { const k = f(x); if (seen.has(k)) return false; seen.add(k); return true; }); };
  return {
    format: FORMAT,
    source: { manifestFormat: manifest.format, sources: manifest.sources || null },
    concepts: conceptList,
    packages: packageList,
    uses: uses.slice().sort(sortUse),
    links: dedupe(links, l => l.from + '>' + l.kind + '>' + l.to).sort((a, b) => byStr(a.from + a.kind + a.to, b.from + b.kind + b.to)),
    gaps: gaps.slice().sort((a, b) => byStr(a.package + a.kind, b.package + b.kind)),
    notes: dedupe(notes, n => n.kind + n.package + n.detail).sort(sortNote),
    problems
  };
}

// CCIS artefacts: do they mention a standard terminology at all? (text search; they are not parsed for codes in T-041)
function scanCcis(mp) {
  const re = /loinc|snomed|icd-?10|rxnorm/i;
  const entries = mp.entries();
  const mentioning = entries.filter(e => re.test(mp.readFile(e.path).toString('utf8'))).map(e => e.id + '@' + e.version).sort(byStr);
  return { total: entries.length, mentioning };
}

function renderCoverage(r, mp, ccis) {
  const esc = s => String(s).replace(/\|/g, '\\|');
  const pk = new Map(r.packages.map(p => [p.id, p]));
  const typeLabel = p => p.type === 'analytic' ? `${p.family} analytic` : p.type;
  const groups = ['pathway', 'profile', 'disease-module', 'case analytic', 'cohort analytic'];
  const grp = p => (p.type === 'analytic' ? `${p.family} analytic` : p.type);
  const L = [];
  L.push('# Marketplace concept coverage');
  L.push('');
  L.push('**Prototype. Synthetic data only. Not for clinical use.** Generated by `node scripts/gen-concept-coverage.js <marketplace clone>` (T-041). Do not edit by hand.');
  L.push('');
  L.push(`Marketplace snapshot: \`fhir/manifest.json\` sha256 \`${mp.sha256('fhir/manifest.json')}\`. Source commits: case app \`${r.source.sources && r.source.sources.case ? r.source.sources.case.commit.slice(0, 12) : '?'}\`, cohort app \`${r.source.sources && r.source.sources.cohort ? r.source.sources.cohort.commit.slice(0, 12) : '?'}\`.`);
  L.push('');
  L.push('This lists what the Marketplace metadata says. It records which codes a package uses; it does not claim any clinical relationship between them.');
  L.push('');
  L.push('## Summary');
  L.push('');
  L.push('| Package type | Count | With codes | Without codes |');
  L.push('|---|---:|---:|---:|');
  for (const g of groups) {
    const ps = r.packages.filter(p => grp(p) === g);
    const withC = ps.filter(p => p.effectiveConcepts.length > 0).length;
    L.push(`| ${g} | ${ps.length} | ${withC} | ${ps.length - withC} |`);
  }
  const bySys = {};
  for (const c of r.concepts) bySys[c.system] = (bySys[c.system] || 0) + 1;
  L.push('');
  L.push('Cohort analytics count as "with codes" only through their module (module-level, see Notes). Case analytics count only where a case profile names a code for them.');
  L.push('');
  L.push(`Distinct concepts: **${r.concepts.length}** (` + Object.keys(bySys).sort().map(s => `${SYSTEM_LABEL[s]} ${bySys[s]}`).join(', ') + ').');
  L.push('');
  L.push('## Concept inventory');
  L.push('');
  L.push('| Concept | System | Local labels | Used by (packages) |');
  L.push('|---|---|---|---:|');
  for (const c of r.concepts) {
    const n = r.packages.filter(p => p.concepts.includes(c.id)).length;
    L.push(`| \`${esc(c.code)}\`${c.prefix ? ' (prefix)' : ''} | ${SYSTEM_LABEL[c.system]} | ${esc(c.labels.join(', ') || '(none)')} | ${n} |`);
  }
  L.push('');
  L.push('## Per package');
  L.push('');
  for (const g of groups) {
    const ps = r.packages.filter(p => grp(p) === g);
    L.push(`### ${({ 'pathway': 'Pathways', 'profile': 'Profiles', 'disease-module': 'Disease modules', 'case analytic': 'Case analytics', 'cohort analytic': 'Cohort analytics' })[g]} (${ps.length})`);
    L.push('');
    L.push('| Package | Status | Direct concepts | Effective concepts | How |');
    L.push('|---|---|---:|---:|---|');
    for (const p of ps) {
      const how = g === 'cohort analytic' ? 'via module (module-level)' : g === 'pathway' ? 'via profile drill codes of its steps' : g === 'case analytic' ? 'via profile drill codes' : g === 'profile' ? 'drill codes' : 'own codes + includes';
      L.push(`| \`${p.key}\` | ${p.status || '-'} | ${p.concepts.length} | ${p.effectiveConcepts.length} | ${how} |`);
    }
    L.push('');
  }
  L.push('## Gaps');
  L.push('');
  const gapKinds = [...new Set(r.gaps.map(g => g.kind))].sort(byStr);
  if (!gapKinds.length) L.push('None.'); 
  for (const k of gapKinds) {
    const gs = r.gaps.filter(g => g.kind === k);
    L.push(`**${k}** (${gs.length})`);
    L.push('');
    for (const g of gs) L.push(`- \`${pk.get(g.package).key}\` (${typeLabel(pk.get(g.package))}): ${g.detail}`);
    L.push('');
  }
  L.push('## Notes');
  L.push('');
  for (const n of r.notes.filter(n => !n.package)) L.push(`- ${n.detail}`);
  const pkgNotes = r.notes.filter(n => n.package);
  if (pkgNotes.length) { L.push(''); L.push(`Code sources other than the terminology table (${pkgNotes.length}):`); L.push(''); for (const n of pkgNotes) L.push(`- ${n.detail}`); }
  L.push('');
  if (ccis) { for (const line of renderCcisSection(ccis, mp)) L.push(line); }
  else {
    L.push('## Not scanned: CCIS artefacts');
    L.push('');
    const cc = scanCcis(mp);
    L.push(`The Marketplace also holds ${cc.total} CCIS entries. They are not part of this scan (pass the CCIS result to renderCoverage). A text search finds a standard terminology name in **${cc.mentioning.length}** of them.`);
    L.push('');
  }
  if (r.problems.length) { L.push('## Problems found'); L.push(''); for (const p of r.problems) L.push(`- ${p.where}: ${p.message}`); L.push(''); }
  return L.join('\n');
}

module.exports = { extractConcepts, renderCoverage, scanCcis, FORMAT };

// ---------------- self-test ----------------
module.exports.selftest = async function selftest() {
  const assert = require('assert');
  const clone = x => JSON.parse(JSON.stringify(x));

  // synthetic mini Marketplace (in memory): same shapes as the real fhir/ section
  const files = {
    'fhir/case/pathways/pw1.json': { key: 'pw1', title: 'PW1', status: 'starter', appliesWhen: { conditions: ['diabetes', 'dm2'] }, steps: [{ analytic: 'a-hba1c', optional: false }, { analytic: 'a-plain', optional: true }] },
    'fhir/case/profiles/mA.json': { key: 'mA', title: 'Profile A', template: 'pw1', drillCodes: [
      { analytic: 'a-hba1c', resource: 'Observation', system: 'LOINC', code: '4548-4', source: 'terminology:LABS.hba1c' },
      { analytic: 'a-hba1c', resource: 'Observation', system: 'LOINC', code: '9318-7', source: 'sql:uc4' }] },
    'fhir/cohort/modules/mA.json': { key: 'mA', title: 'Module A', version: '0.1.0', status: 'demo',
      condition: { codes: [{ system: 'SNOMED', code: '44054006' }, { system: 'ICD10', code: 'E11' }] },
      labs: [{ name: 'hba1c', loinc: '4548-4' }], drugClasses: [{ name: 'metformin', rxnorm: ['861007'] }],
      monitoring: [{ item: 'UACR', kind: 'lab', code: '9318-7' }, { item: 'Retinal exam', kind: 'procedure', code: '274795007' }, { item: 'Odd', kind: 'weird', code: '1' }],
      complications: [{ name: 'CKD', codes: [{ system: 'SNOMED', code: '709044004' }] }], thresholds: { goal: { value: 7, loinc: '4548-4' }, age: { value: 75 } } },
    'fhir/cohort/modules/mB.json': { key: 'mB', title: 'Module B', version: '0.1.0', status: 'demo', condition: { codes: [{ system: 'SNOMED', code: '38341003' }] } },
    'fhir/cohort/modules/mAB.json': { key: 'mAB', title: 'A + B', version: '0.1.0', status: 'demo', includes: ['mA', 'mB'] }
  };
  const manifest = { format: 'vibe-market-fhir/1', sources: { case: { repo: 'r', commit: 'a'.repeat(40) }, cohort: { repo: 'r', commit: 'b'.repeat(40) } },
    files: [
      { path: 'fhir/case/pathways/pw1.json', role: 'template' }, { path: 'fhir/case/profiles/mA.json', role: 'profile' },
      { path: 'fhir/cohort/modules/mA.json', role: 'disease-module' }, { path: 'fhir/cohort/modules/mB.json', role: 'disease-module' }, { path: 'fhir/cohort/modules/mAB.json', role: 'disease-module' }],
    case: { pathways: [], analytics: [{ id: 'a-hba1c', title: 'HbA1c', version: '2', usedBy: ['pw1'] }, { id: 'a-plain', title: 'Plain', version: '1', usedBy: ['pw1'] }, { id: 'dup', usedBy: [] }] },
    cohort: { modules: [], analytics: [{ id: 'dup', module: 'mA' }, { id: 'm_ab_overview', module: 'mAB' }] } };
  const mkMp = (m = manifest, f = files) => ({ manifest: m, readFhirJson: p => { if (!(p in f)) throw new Error('not in mini: ' + p); return clone(f[p]); } });

  const r = extractConcepts(mkMp());
  assert.deepStrictEqual(r.problems, []);
  const pk = key => r.packages.find(p => p.id === key);
  const has = (pkgId, concept) => assert.ok(pk(pkgId).concepts.includes(concept) || pk(pkgId).effectiveConcepts.includes(concept), `${pkgId} should have ${concept}`);
  const L = id => S.conceptId(S.SYSTEMS.loinc, id), SN = id => S.conceptId(S.SYSTEMS.snomed, id);
  // collision avoided: case "dup" and cohort "dup" are two different packages
  assert.ok(pk('package|analytic|case-dup') && pk('package|analytic|cohort-dup'));
  assert.strictEqual(pk('package|analytic|cohort-m-ab-overview').key, 'cohort-m-ab-overview');   // underscores -> hyphens
  // module concepts, ICD10 prefix, rxnorm, monitoring system mapping, complication, threshold
  has('package|disease-module|ma', SN('44054006')); has('package|disease-module|ma', L('4548-4'));
  has('package|disease-module|ma', S.conceptId(S.SYSTEMS.rxnorm, '861007'));
  has('package|disease-module|ma', SN('274795007'));            // procedure -> SNOMED
  has('package|disease-module|ma', L('9318-7'));                // lab -> LOINC
  assert.ok(r.concepts.find(c => c.code === 'E11').prefix);
  assert.ok(!r.concepts.find(c => c.code === '4548-4').prefix);
  assert.ok(r.uses.some(u => u.package === 'package|disease-module|ma' && u.concept === L('4548-4') && u.role === 'threshold'));
  assert.ok(r.gaps.some(g => g.kind === 'monitoring-unknown-kind'));                        // unknown kind skipped, reported
  assert.ok(!r.concepts.some(c => c.code === '1'));
  // includes closure: mAB has no codes of its own but inherits A and B
  assert.deepStrictEqual(pk('package|disease-module|mab').concepts, []);
  has('package|disease-module|mab', SN('38341003')); has('package|disease-module|mab', L('4548-4'));
  // cohort analytics are module-level
  has('package|analytic|cohort-m-ab-overview', SN('38341003'));
  assert.ok(r.links.some(l => l.from === 'package|analytic|cohort-dup' && l.kind === 'module' && l.to === 'package|disease-module|ma'));
  // case analytics via profile drill codes; sql source noted; analytic without codes is a gap
  has('package|analytic|case-a-hba1c', L('4548-4')); has('package|analytic|case-a-hba1c', L('9318-7'));
  assert.ok(r.uses.some(u => u.package === 'package|analytic|case-a-hba1c' && u.via === 'profile:mA' && u.detail === 'sql:uc4'));
  assert.ok(r.notes.some(n => n.kind === 'code-source-not-terminology'));
  assert.ok(r.gaps.some(g => g.kind === 'analytic-no-concepts' && g.package === 'package|analytic|case-a-plain'));
  assert.ok(r.gaps.some(g => g.kind === 'analytic-no-concepts' && g.package === 'package|analytic|case-dup'));
  // pathway: free-text gap, concepts through its profile, step links incl. optional flag
  assert.ok(r.gaps.some(g => g.kind === 'pathway-free-text-conditions' && g.package === 'package|pathway|pw1'));
  has('package|pathway|pw1', L('4548-4'));
  assert.ok(r.links.some(l => l.kind === 'step' && l.to === 'package|analytic|case-a-plain' && l.optional === true));
  assert.ok(r.links.some(l => l.kind === 'template' && l.from === 'package|profile|ma' && l.to === 'package|pathway|pw1'));
  // determinism
  assert.strictEqual(JSON.stringify(extractConcepts(mkMp())), JSON.stringify(r));
  assert.strictEqual(JSON.stringify(extractConcepts(mkMp(clone(manifest), Object.fromEntries(Object.entries(files).reverse())))), JSON.stringify(r));
  // every concept id is a valid concept node
  for (const c of r.concepts) assert.ok(S.validateNode({ id: c.id, kind: 'concept', system: c.system, code: c.code, display: c.labels[0] || c.code, version: 'unpinned', status: 'unverified' }).ok, c.id);

  // a system may be named as people write it
  for (const [n, sys] of [['SNOMED CT', S.SYSTEMS.snomed], ['SNOMED', S.SYSTEMS.snomed], ['ICD-10', S.SYSTEMS.icd10], ['ICD10', S.SYSTEMS.icd10], ['RxNorm', S.SYSTEMS.rxnorm], ['LOINC', S.SYSTEMS.loinc]]) assert.strictEqual(SYS[sysKey(n)], sys, n);
  assert.strictEqual(SYS[sysKey('MADEUP')], undefined);

  // bad inputs are reported, never guessed
  const badFiles = clone(files);
  badFiles['fhir/cohort/modules/mA.json'].condition.codes.push({ system: 'MADEUP', code: '1' }, { system: 'LOINC', code: 'has space' });
  badFiles['fhir/case/profiles/mA.json'].drillCodes.push({ analytic: 'ghost', system: 'LOINC', code: '1-1' });
  badFiles['fhir/case/profiles/mA.json'].template = 'no-such-pathway';
  const bm = clone(manifest); bm.case.analytics[0].usedBy = ['nope']; bm.cohort.analytics.push({ id: 'x', module: 'ghost-module' });
  const rb = extractConcepts(mkMp(bm, badFiles));
  const msgs = rb.problems.map(p => p.message).join(' | ');
  for (const frag of ['unknown code system "MADEUP"', 'not a valid concept code', 'analytic "ghost"', 'template "package|pathway|no-such-pathway"', 'pathway "nope"', 'module "ghost-module"']) assert.ok(msgs.includes(frag), `expected problem containing: ${frag}\n${msgs}`);
  assert.throws(() => extractConcepts({ manifest: { files: [] }, readFhirJson() {} }), /no case\/cohort/);
  delete files['fhir/cohort/modules/mB.json'];   // a manifest-listed file that cannot be read is reported as a problem
  assert.ok(extractConcepts(mkMp(manifest, files)).problems.some(p => p.where === 'fhir/cohort/modules/mB.json'));

  // markdown renders from the mini set
  const md = renderCoverage(r, { sha256: () => '0'.repeat(64), entries: () => [{ id: 'x', version: '1', path: 'p' }], readFile: () => Buffer.from('{"code":"hba1c"}') });
  assert.ok(md.includes('# Marketplace concept coverage') && md.includes('## Gaps') && md.includes('pathway-free-text-conditions') && md.includes('**0** of them'));

  // the real clone (plan check): counts, key facts, and docs/MARKETPLACE-CONCEPT-COVERAGE.md up to date for this exact snapshot
  const { loadMarketplace } = require('./reader');
  const candidates = [process.env.VCC_MARKETPLACE_DIR, path.join(__dirname, '..', '..', '..', 'Vibe-Rounds---Marketplace'), path.join(__dirname, '..', '..', 'cache', 'Vibe-Rounds---Marketplace')].filter(Boolean);
  const realDir = candidates.find(d => fs.existsSync(path.join(d, 'fhir', 'manifest.json')));
  let note;
  const docPath = path.join(__dirname, '..', '..', 'docs', 'MARKETPLACE-CONCEPT-COVERAGE.md');
  if (realDir) {
    const mp = await loadMarketplace(realDir);
    const rr = extractConcepts(mp);
    assert.deepStrictEqual(rr.problems, [], 'real Marketplace has integrity problems: ' + JSON.stringify(rr.problems));
    const n = t => rr.packages.filter(p => (p.type === 'analytic' ? p.family + ' analytic' : p.type) === t).length;
    // Expected counts come from the clone's own manifest, so they follow the Marketplace as it grows. Each must be at least 1: an empty read must not pass.
    const man = JSON.parse(fs.readFileSync(path.join(realDir, 'fhir', 'manifest.json'), 'utf8'));
    const want = { pathway: man.case.pathways.length, profile: man.files.filter(f => f.role === 'profile').length, 'disease-module': man.cohort.modules.length,
      'case analytic': man.case.analytics.length, 'cohort analytic': man.cohort.analytics.length };
    for (const [k, v] of Object.entries(want)) assert.ok(v >= 1, `manifest lists no ${k}`);
    assert.deepStrictEqual([n('pathway'), n('profile'), n('disease-module'), n('case analytic'), n('cohort analytic')], [want.pathway, want.profile, want['disease-module'], want['case analytic'], want['cohort analytic']]);
    const a1c = S.conceptId(S.SYSTEMS.loinc, '4548-4');
    assert.ok(rr.packages.find(p => p.id === 'package|disease-module|dm2').concepts.includes(a1c));
    assert.ok(rr.packages.find(p => p.id === 'package|analytic|case-dm2-hba1c-control').concepts.includes(a1c));
    assert.ok(rr.packages.find(p => p.id === 'package|analytic|cohort-dm2-overview').effectiveConcepts.includes(a1c));
    assert.strictEqual(JSON.stringify(extractConcepts(mp)), JSON.stringify(rr));
    assert.ok(fs.existsSync(docPath), 'docs/MARKETPLACE-CONCEPT-COVERAGE.md missing: run node scripts/gen-concept-coverage.js <clone>');
    const doc = fs.readFileSync(docPath, 'utf8');
    if (doc.includes(mp.sha256('fhir/manifest.json'))) assert.strictEqual(doc, renderCoverage(rr, mp, extractCcis(mp)) + '\n', 'coverage doc is out of date: run node scripts/gen-concept-coverage.js <clone>');
    note = `real clone: ${rr.packages.length} packages, ${rr.concepts.length} concepts, ${rr.gaps.length} gaps; coverage doc ${doc.includes(mp.sha256('fhir/manifest.json')) ? 'matches this snapshot' : 'was generated from a different snapshot (regenerate to refresh)'}`;
  } else {
    assert.ok(fs.existsSync(docPath), 'docs/MARKETPLACE-CONCEPT-COVERAGE.md missing');
    note = 'real clone NOT FOUND, skipped (set VCC_MARKETPLACE_DIR)';
  }
  console.log(`concepts.js selftest: ok (mini Marketplace, bad inputs, determinism). ${note}`);
};
if (require.main === module && process.argv.includes('--selftest')) module.exports.selftest().catch(e => { console.error(e); process.exit(1); });
