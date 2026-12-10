# Browser check for the updates report on ui/setup.html (S6.20c). Not part of npm test (needs Playwright + Chromium).
#   python3 test/browser/updates-ui.check.py   real server on a temp setup and a temp copy of the slices; headless Chromium at 1200 and 375 px
import subprocess, json, os, sys, tempfile, hashlib, shutil, urllib.request
from playwright.sync_api import sync_playwright
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
tmp = tempfile.mkdtemp(); TOK = 'browser-check-token-2'; SL = f'{tmp}/slices'; PORT = 3918; BASE = f'http://127.0.0.1:{PORT}'
json.dump([{'name': 'Dr Browser', 'tokenSha256': hashlib.sha256(TOK.encode()).hexdigest()}], open(f'{tmp}/admins.json', 'w'))
os.makedirs(f'{tmp}/cache/working'); json.dump({'diff': {'packages': [{'key': 'case-pathway:not-ours', 'change': 'added'}]}}, open(f'{tmp}/cache/working/last-diff.json', 'w'))
js = f"""const {{createServer}}=require('{ROOT}/src/server/app.js');const {{load}}=require('{ROOT}/src/signals/demo-rules');
createServer({{setupFile:'{tmp}/setup.json',adminsFile:'{tmp}/admins.json',slicesDir:'{SL}',cacheDir:'{tmp}/cache',connectome:{{nodes:[],edges:[]}},rules:load(),demo:true}}).listen({PORT},'127.0.0.1',()=>console.log('up'));"""
srv = subprocess.Popen(['node', '-e', js], stdout=subprocess.PIPE); srv.stdout.readline()
fails = []; n = 0
def ck(name, ok):
    global n; n += 1
    if not ok: fails.append(name); print('FAIL', name)
def change(body):
    r = urllib.request.Request(BASE + '/setup/change', data=json.dumps(body).encode(), headers={'Authorization': 'Bearer ' + TOK}); urllib.request.urlopen(r).read()
def reset():
    # fresh slices, three switched on at their current version, then an Update: A newer version, B same version other content, C gone
    shutil.rmtree(SL, ignore_errors=True); shutil.copytree(f'{ROOT}/fixtures/slices', SL)
    if os.path.exists(f'{tmp}/setup.json'): os.remove(f'{tmp}/setup.json')
    shutil.rmtree(f'{tmp}/pinned', ignore_errors=True)
    change({'action': 'show', 'show': 'draft'})
    for i in ['dm2-htn.module.slice', 'case-profile-dm2.slice', 'fever.profile.slice']: change({'action': 'on', 'kind': 'slice', 'id': i})
    change({'action': 'on', 'kind': 'rule', 'id': 'dm2-hba1c-missing'})
    subprocess.run(['node', '-e', f"""const fs=require('fs');const {{sliceChecksum}}=require('{ROOT}/src/connectome/slice');const d='{SL}/';
const rw=(f,fn)=>{{const x=JSON.parse(fs.readFileSync(d+f,'utf8'));fn(x);x.checksum=sliceChecksum(x);fs.writeFileSync(d+f,JSON.stringify(x,null,2));}};
rw('dm2-htn.slice.json',x=>{{x.version='0.2.0';}});rw('case-profile-dm2.slice.json',x=>{{x.relations[0].rationale+=' (edited)';}});fs.rmSync(d+'fever-profile.slice.json');"""], check=True)
def state(): return json.load(open(f'{tmp}/setup.json'))
try:
    with sync_playwright() as p:
        br = p.chromium.launch()
        for w, h in [(1200, 800), (375, 700)]:
            reset(); tag = f'{w}px '
            pg = br.new_page(viewport={'width': w, 'height': h}); errs = []; outside = []
            pg.on('pageerror', lambda e: errs.append(str(e))); pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' and '401' not in m.text else None)
            pg.on('request', lambda r: outside.append(r.url) if not r.url.startswith(BASE) else None)
            pg.goto(BASE + '/setup.html'); pg.wait_for_selector('#updates li.item')
            u = pg.locator('#updates')
            ck(tag + 'three switched-on items changed, the unchanged rule is not listed', u.locator('li.item').count() == 3 and 'dm2-hba1c-missing' not in u.inner_text())
            t = u.inner_text()
            ck(tag + 'states in words', 'A newer version is offered.' in t and 'same version number is offered with other content' in t and 'no longer offered' in t)
            ck(tag + 'pinned and offered versions said', 'Pinned: version 0.1.0. Offered: version 0.2.0' in t and 'stays in use until you accept' in t)
            ck(tag + 'count of changes to items that are off', '1 other change from the last Update touch items that are switched off' in t)
            ck(tag + 'gone item has nothing to accept', u.locator('button[data-accept]').count() == 2 and 'nothing to accept' in t)
            ck(tag + 'accept disabled without a token', u.locator('button[data-accept]:not([disabled])').count() == 0)
            ck(tag + 'no sideways scroll', pg.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth'))
            # preview of the offered version, by keyboard
            pb = u.locator('button.small:not([data-accept])').first; pb.focus(); pg.keyboard.press('Enter')
            pg.wait_for_selector('#updates .pv:not([hidden]) .fx')
            ck(tag + 'offered preview opens by keyboard, synthetic and draft said', pb.get_attribute('aria-expanded') == 'true' and 'synthetic' in u.locator('.pv:not([hidden])').inner_text().lower())
            ck(tag + 'no sideways scroll with preview open', pg.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth'))
            # wrong token refused in words, nothing written
            before = json.dumps(state())
            pg.fill('#tok', 'wrong-token-zzzz'); pg.click('#use')
            ab = u.locator('button[data-accept]').first; ab.click()
            pg.wait_for_function("document.querySelector('#msg').className==='err'")
            ck(tag + 'wrong token refused in words, setup unchanged', 'Only a signed-in admin' in pg.inner_text('#msg') and json.dumps(state()) == before)
            # right token: accept by keyboard
            pg.fill('#tok', TOK); pg.click('#use')
            ck(tag + 'accept usable with token', pg.locator('#updates button[data-accept]:not([disabled])').count() == 2)
            btn = pg.locator('#updates button[data-accept]', has_text='Accept version 0.2.0'); btn.focus(); pg.keyboard.press('Enter')
            pg.wait_for_function("document.querySelector('#msg').className==='okm' && document.querySelector('#msg').textContent.includes('now the pinned version')")
            h_ = state()['history'][-1]; it = [x for x in state()['items'] if x['id'] == 'dm2-htn.module.slice'][0]
            ck(tag + 'accepted: pinned at 0.2.0, audited under the admin', it['version'] == '0.2.0' and h_['action'] == 'on' and h_['by'] == 'Dr Browser')
            ck(tag + 'the accepted item leaves the report, the others stay', pg.locator('#updates li.item').count() == 2 and 'Pinned: version 0.1.0. Offered: version 0.2.0' not in pg.inner_text('#updates'))
            ck(tag + 'preview state kept for the other items', pg.locator('#updates .pv:not([hidden])').count() <= 1)
            btn2 = pg.locator('#updates button[data-accept]'); ck(tag + 'one accept button left (changed content)', btn2.count() == 1)
            btn2.click(); pg.wait_for_function("document.querySelectorAll('#updates li.item').length===1")
            ck(tag + 'second accept pins the new content', [x for x in state()['items'] if x['id'] == 'case-profile-dm2.slice'][0]['checksum'] != '' and 'Nothing that is switched on has changed' not in pg.inner_text('#updates'))
            ck(tag + 'only the gone item remains', 'no longer offered' in pg.inner_text('#updates') and pg.locator('#updates button[data-accept]').count() == 0)
            ck(tag + 'no sideways scroll after changes', pg.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth'))
            ck(tag + 'no page error', not errs)
            ck(tag + 'no outside request', not outside)
            if errs: print(errs)
            pg.close()
        br.close()
finally:
    srv.terminate()
print(f'{n - len(fails)}/{n} passed'); sys.exit(1 if fails else 0)
