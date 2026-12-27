"""Page (production build) against the real Worker running locally in workerd. Made-up data only.
Env: BASE (worker url), TOKEN (a session made by scripts/local-worker.mjs), PAGE (path to the production page build)."""
import os, sys, threading, http.server, socketserver, functools
from playwright.sync_api import sync_playwright

BASE, TOKEN, PAGE, PORT = os.environ['BASE'], os.environ['TOKEN'], os.environ['PAGE'], int(os.environ.get('PAGE_PORT', '18081'))
class Q(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a, **k): pass
socketserver.TCPServer.allow_reuse_address = True
srv = socketserver.TCPServer(('127.0.0.1', PORT), functools.partial(Q, directory=os.path.dirname(PAGE)))
threading.Thread(target=srv.serve_forever, daemon=True).start()
URL = f'http://127.0.0.1:{PORT}/' + os.path.basename(PAGE)
fails = []; n = 0
def check(name, cond, extra=''):
    global n
    if cond: n += 1; print('PASS', name)
    else: fails.append(name); print('FAIL', name, extra)

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    ctx = b.new_context(viewport={'width': 390, 'height': 844}, timezone_id='Australia/Melbourne')
    ctx.add_init_script("if (!localStorage.getItem('landfresh.session.v1')) localStorage.setItem('landfresh.session.v1', JSON.stringify({token: '%s'}));" % TOKEN)
    pg = ctx.new_page(); errs = []; reqs = []
    pg.on('pageerror', lambda e: errs.append(str(e)))
    # Google's sign-in script is blocked in this sandbox (only matters once signed out); everything else counts.
    pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' and 'ERR_TUNNEL_CONNECTION_FAILED' not in m.text else None)
    pg.on('request', lambda r: reqs.append(r.url))
    pg.goto(URL)
    pg.wait_for_selector('text=Set up your profile')
    check('real Worker: signed-in session opens the app, new user lands on profile setup', True)
    pg.locator('#bed').fill('23:30'); pg.locator('#wake').fill('07:30')
    pg.locator('#home').fill('MEL'); pg.locator('.aplist button').first.click()
    pg.get_by_role('button', name='Save profile').click()
    pg.wait_for_selector('h2:has-text("Trips")')
    check('profile saved to the Worker', True)
    pg.get_by_role('button', name='New trip').click()
    pg.locator('#to0').fill('LHR'); pg.locator('.aplist button').first.click()
    pg.locator('#dep0').fill('2027-01-20T21:00'); pg.locator('#arr0').fill('2027-01-21T06:30')
    pg.get_by_role('radio', name='2 days').click()
    pg.get_by_role('button', name='Make my plan').click()
    pg.wait_for_selector('text=What to do now')
    pg.wait_for_function("!document.body.innerText.includes('Saving')")
    # reload: everything must come back from the Worker, not from page memory
    pg.reload(); pg.wait_for_selector('h2:has-text("Trips")')
    check('trip survives a reload (stored in D1)', pg.locator('.tripcard:has-text("Trip to")').count() == 1)
    pg.locator('.tripcard').first.click(); pg.wait_for_selector('text=What to do now')
    check('reopened trip shows route and plan', pg.locator('.route:has-text("MEL → LHR")').count() == 1 and pg.locator('.daycard').count() >= 3)
    pg.get_by_role('button', name='Profile').click(); pg.wait_for_selector('#bed')
    check('profile survives a reload', pg.locator('#bed').input_value() == '23:30' and pg.locator('#wake').input_value() == '07:30')
    # edit the trip: version goes 1 -> 2 and the new flights are stored
    pg.get_by_role('button', name='Trips').click(); pg.locator('.tripcard').first.click(); pg.wait_for_selector('text=What to do now')
    pg.get_by_role('button', name='Edit flights').click()
    pg.locator('#arr0').fill('2027-01-21T07:30')
    pg.get_by_role('button', name='Save and re-plan').click(); pg.wait_for_selector('text=What to do now')
    pg.wait_for_function("!document.body.innerText.includes('Saving')")
    pg.reload(); pg.wait_for_selector('h2:has-text("Trips")'); pg.locator('.tripcard').first.click(); pg.wait_for_selector('text=What to do now')
    pg.get_by_role('button', name='Edit flights').click()
    check('edited arrival time was stored', pg.locator('#arr0').input_value() == '2027-01-21T07:30')
    pg.get_by_role('button', name='Cancel').click()
    # download my data, delete trip, delete account
    pg.get_by_role('button', name='Delete trip').click(); pg.get_by_role('alertdialog').get_by_role('button', name='Delete trip').click()
    pg.wait_for_selector('text=No trips yet')
    pg.reload(); pg.wait_for_selector('h2:has-text("Trips")')
    check('deleted trip stays deleted after reload', pg.locator('.tripcard').count() == 0)
    pg.get_by_role('button', name='Profile').click()
    with pg.expect_download() as d: pg.get_by_role('button', name='Download my data').click()
    check('export downloads', d.value.suggested_filename == 'landfresh-my-data.json')
    pg.get_by_role('button', name='Delete my data').click()
    pg.get_by_label('Type DELETE ACCOUNT to confirm').fill('DELETE ACCOUNT')
    pg.locator('.confirm button.primary').click()
    pg.wait_for_selector('text=Your data has been deleted')
    check('account deleted, page signed out', pg.locator('text=invite-only').count() == 1)
    tok = pg.evaluate("localStorage.getItem('landfresh.session.v1')")
    check('session removed from the browser', tok is None)
    r = ctx.request.get(BASE + '/me', headers={'Authorization': 'Bearer ' + TOKEN})
    check('the Worker no longer accepts that session', r.status == 401, r.status)
    hosts = sorted({u.split('/')[2] for u in reqs if u.startswith('http')})
    check('page only contacted its own host, the Worker and Google sign-in', all(h in (f'127.0.0.1:{PORT}', BASE.split('//')[1], 'accounts.google.com') for h in hosts), hosts)
    check('no page errors or console errors', not errs, errs)
    b.close()
print(f'\n{n} passed, {len(fails)} failed'); print('\n'.join(fails)); sys.exit(1 if fails else 0)
