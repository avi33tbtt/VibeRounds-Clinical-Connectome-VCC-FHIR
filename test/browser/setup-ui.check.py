# Browser check for ui/setup.html (S6.19d). Not part of npm test (needs Playwright + Chromium).
#   python3 test/browser/setup-ui.check.py        starts the real server on a temp setup, drives headless Chromium at 1200 and 375 px
import subprocess, json, os, sys, tempfile, hashlib, time
from playwright.sync_api import sync_playwright
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
tmp = tempfile.mkdtemp(); TOK = 'browser-check-token-1'
json.dump([{'name': 'Dr Browser', 'tokenSha256': hashlib.sha256(TOK.encode()).hexdigest()}], open(f'{tmp}/admins.json', 'w'))
js = f"""const {{createServer}}=require('{ROOT}/src/server/app.js');const {{load}}=require('{ROOT}/src/signals/demo-rules');
createServer({{setupFile:'{tmp}/setup.json',adminsFile:'{tmp}/admins.json',slicesDir:'{ROOT}/fixtures/slices',connectome:{{nodes:[],edges:[]}},rules:load(),demo:true}}).listen(3917,'127.0.0.1',()=>console.log('up'));"""
srv = subprocess.Popen(['node', '-e', js], stdout=subprocess.PIPE); srv.stdout.readline()
BASE = 'http://127.0.0.1:3917'; fails = []; n = 0
def ck(name, ok):
    global n; n += 1
    if not ok: fails.append(name); print('FAIL', name)
try:
    with sync_playwright() as p:
        br = p.chromium.launch()
        for w, h in [(1200, 800), (375, 700)]:
            if os.path.exists(f'{tmp}/setup.json'): os.remove(f'{tmp}/setup.json')
            pg = br.new_page(viewport={'width': w, 'height': h}); errs = []; outside = []
            pg.on('pageerror', lambda e: errs.append(str(e))); pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' and '401' not in m.text else None)   # the 401 is the wrong-token refusal this check causes on purpose
            pg.on('request', lambda r: outside.append(r.url) if not r.url.startswith(BASE) else None)
            pg.goto(BASE + '/setup.html'); pg.wait_for_selector('li.item')
            tag = f'{w}px '
            ck(tag + 'banner', 'Not for clinical use' in pg.inner_text('.banner'))
            ck(tag + '12 items (8 slices, 4 rules)', pg.locator('li.item').count() == 12)
            ck(tag + 'all draft labelled', pg.locator('.badge.draft').count() == 12 and pg.locator('.badge.reviewed').count() == 0)
            ck(tag + 'groups', pg.locator('h2').count() >= 2)
            ck(tag + 'switches disabled without token', pg.locator('input[role=switch]:not([disabled])').count() == 0)
            ck(tag + 'nothing on', 'Nothing is on until an admin chooses it' in pg.inner_text('#mode') and pg.locator('input[role=switch]:checked').count() == 0)
            ck(tag + 'no sideways scroll', pg.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth'))
            # wrong token: refused in words, switch reverts
            pg.fill('#tok', 'wrong-token-zzzz'); pg.click('#use')
            ck(tag + 'token field cleared', pg.input_value('#tok') == '')
            sw = pg.locator('input[role=switch]').first; sw.check()
            pg.wait_for_function("document.querySelector('#msg').className==='err'")
            ck(tag + 'wrong token in words', 'Only a signed-in admin' in pg.inner_text('#msg'))
            ck(tag + 'switch back off after refusal', pg.locator('input[role=switch]:checked').count() == 0)
            ck(tag + 'nothing written', not os.path.exists(f'{tmp}/setup.json'))
            # right token by keyboard
            pg.fill('#tok', TOK); pg.keyboard.press('Tab'); pg.keyboard.press('Enter')
            ck(tag + 'switches usable', pg.locator('input[role=switch]:not([disabled])').count() == 12)
            first = pg.locator('input[role=switch]').first; first.focus(); pg.keyboard.press('Space')
            pg.wait_for_function("document.querySelector('#msg').className==='okm' && document.querySelector('#msg').textContent.includes('is now on')")
            st = json.load(open(f'{tmp}/setup.json'))
            ck(tag + 'on, named admin', len(st['items']) == 1 and st['history'][-1]['by'] == 'Dr Browser' and st['history'][-1]['action'] == 'on')
            ck(tag + 'screen shows it on', pg.locator('input[role=switch]:checked').count() == 1 and '1 of 12' in pg.inner_text('#mode'))
            pg.locator('input[role=switch]:checked').first.uncheck()
            pg.wait_for_function("document.querySelector('#msg').textContent.includes('is now off')")
            ck(tag + 'off again', json.load(open(f'{tmp}/setup.json'))['items'] == [])
            # S6.19e: preview beside each item, and the show choice
            ck(tag + 'show choice reviewed by default', pg.locator('input[name=show][value=reviewed]').is_checked())
            pb = pg.locator('button.small').first; pb.focus(); pg.keyboard.press('Enter')
            pg.wait_for_selector('.pv:not([hidden]) .fx')
            ck(tag + 'preview opens by keyboard', pb.get_attribute('aria-expanded') == 'true')
            ck(tag + 'preview: seven fixtures, words, draft said', pg.locator('.pv:not([hidden]) .fx').count() == 7 and 'draft' in pg.inner_text('.pv:not([hidden])').lower() and 'synthetic' in pg.inner_text('.pv:not([hidden])').lower())
            ck(tag + 'preview: what it does and needs', 'What it does' in pg.inner_text('.pv:not([hidden])') and 'Data it needs' in pg.inner_text('.pv:not([hidden])'))
            ck(tag + 'no sideways scroll with preview open', pg.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth'))
            pg.locator('input[role=switch]').nth(1).check(); pg.wait_for_function("document.querySelector('#msg').textContent.includes('is now on')")
            ck(tag + 'preview stays open after a change', pg.locator('.pv:not([hidden])').count() == 1)
            pg.locator('input[role=switch]:checked').first.uncheck(); pg.wait_for_function("document.querySelector('#msg').textContent.includes('is now off')")
            pb = pg.locator('button.small').first; pb.press('Enter'); ck(tag + 'preview closes', pg.locator('.pv:not([hidden])').count() == 0 and pb.get_attribute('aria-expanded') == 'false')
            pg.locator('input[name=show][value=draft]').check()
            pg.wait_for_function("document.querySelector('#msg').textContent.includes('Draft and reviewed')")
            ck(tag + 'show draft saved with admin name', json.load(open(f'{tmp}/setup.json'))['show'] == 'draft' and json.load(open(f'{tmp}/setup.json'))['history'][-1]['by'] == 'Dr Browser' and pg.locator('input[name=show][value=draft]').is_checked())
            ck(tag + 'mode line says draft', 'draft and reviewed' in pg.inner_text('#mode'))
            pg.locator('input[name=show][value=reviewed]').check(); pg.wait_for_function("document.querySelector('#msg').textContent.includes('Only reviewed')")
            ck(tag + 'back to reviewed', json.load(open(f'{tmp}/setup.json'))['show'] == 'reviewed')
            pg.reload(); pg.wait_for_selector('li.item')
            ck(tag + 'show choice disabled after reload (token gone)', pg.locator('input[name=show]:not([disabled])').count() == 0)
            pg.locator('input[name=show][value=draft]').evaluate('e => { e.disabled = false; e.click(); }')
            pg.wait_for_function("document.querySelector('#msg').className==='err'")
            ck(tag + 'show change without token refused in words', 'Only a signed-in admin' in pg.inner_text('#msg') and json.load(open(f'{tmp}/setup.json'))['show'] == 'reviewed')
            ck(tag + 'no sideways scroll after changes', pg.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth'))
            ck(tag + 'no page error', not errs)
            ck(tag + 'no outside request', not outside)
            if errs: print(errs)
            pg.close()
        br.close()
finally:
    srv.terminate()
print(f'{n - len(fails)}/{n} passed'); sys.exit(1 if fails else 0)
