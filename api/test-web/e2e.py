"""Browser tests against the mock-API build. Made-up data only.
Usage: python3 test-web/e2e.py /path/to/mock-build.html"""
import sys, os, threading, http.server, socketserver, functools, re
from playwright.sync_api import sync_playwright, expect

page_file = sys.argv[1]
h = functools.partial(http.server.SimpleHTTPRequestHandler, directory=os.path.dirname(page_file))
h.log_message = lambda *a, **k: None
class Q(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a, **k): pass
h = functools.partial(Q, directory=os.path.dirname(page_file))
socketserver.TCPServer.allow_reuse_address = True
srv = socketserver.TCPServer(('127.0.0.1', 0), h); port = srv.server_address[1]
threading.Thread(target=srv.serve_forever, daemon=True).start()
URL = f'http://127.0.0.1:{port}/' + os.path.basename(page_file)
fails = []; passed = 0

def check(name, cond, extra=''):
    global passed
    if cond: passed += 1; print('PASS', name)
    else: fails.append(name); print('FAIL', name, extra)

def sign_in(pg):
    pg.get_by_role('button', name='Continue (development build)').click()

def make_profile(pg):
    pg.wait_for_selector('text=Set up your profile')
    pg.locator('#home').fill('MEL'); pg.locator('.aplist button').first.click()
    pg.get_by_role('button', name='Save profile').click()
    pg.wait_for_selector('h2:has-text("Trips")')

def add_trip(pg, to='LHR', dep='2027-01-20T21:00', arr='2027-01-21T06:30', early=None):
    pg.get_by_role('button', name='New trip').click()
    pg.locator('#to0').fill(to); pg.locator('.aplist button').first.click()
    pg.locator('#dep0').fill(dep); pg.locator('#arr0').fill(arr)
    if early: pg.get_by_role('radio', name=early).click()
    pg.get_by_role('button', name='Make my plan').click()
    pg.wait_for_selector('text=What to do now')

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    def fresh(w=390):
        ctx = b.new_context(viewport={'width': w, 'height': 844}, timezone_id='Australia/Melbourne', color_scheme='light')
        pg = ctx.new_page(); errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.goto(URL); pg.errs = errs; return ctx, pg

    # 1 sign-in screen + disclaimer + no external scripts besides GSI (mock: none)
    ctx, pg = fresh()
    check('sign-in screen shows invite-only and disclaimer', pg.locator('text=invite-only').count() == 1 and pg.locator('text=general wellness guidance').count() >= 1)
    srcs = pg.evaluate("[...document.scripts].map(s=>s.src).filter(Boolean)")
    check('no external script tags in the built page', srcs == [], str(srcs))
    # 2 profile validation
    sign_in(pg); pg.wait_for_selector('text=Set up your profile')
    pg.locator('#bed').fill('23:00'); pg.locator('#wake').fill('23:30')
    check('sleep under 4 h blocks save', pg.get_by_role('button', name='Save profile').is_disabled() and pg.locator('text=between 4 and 12 hours').count() == 1)
    pg.locator('#wake').fill('07:00')
    check('16px inputs on phones', pg.evaluate("getComputedStyle(document.querySelector('#bed')).fontSize") == '16px')
    make_profile(pg)
    # 3 trip editor validation
    pg.get_by_role('button', name='New trip').click()
    pg.get_by_role('button', name='Make my plan').click()
    check('empty trip shows field errors, no plan', pg.locator('.err:has-text("Choose an airport")').count() >= 1 and pg.locator('text=What to do now').count() == 0)
    pg.locator('#to0').fill('MEL'); pg.locator('.aplist button').first.click()
    pg.get_by_role('button', name='Make my plan').click()
    check('same airport rejected', pg.locator('text=Pick a different airport').count() == 1)
    pg.locator('#to0').fill('LHR'); pg.locator('.aplist button').first.click()
    pg.locator('#dep0').fill('2027-01-21T06:00'); pg.locator('#arr0').fill('2027-01-19T21:00')
    pg.get_by_role('button', name='Make my plan').click()
    check('arrival before departure rejected', pg.locator('text=Arrival must be after departure').count() == 1)
    pg.locator('#arr0').fill(''); pg.locator('#dep0').fill('2027-01-20T21:00')
    first = pg.locator('#arr0').input_value()
    check('arrival is filled in from the departure', first > '2027-01-21T00:00' and pg.locator('text=Estimated for a direct flight').count() == 1)
    pg.locator('#dep0').fill('2027-01-20T22:00')
    check('estimated arrival follows a changed departure', pg.locator('#arr0').input_value() > first)
    pg.locator('#arr0').fill('2027-01-21T06:30'); pg.locator('#dep0').fill('2027-01-20T21:00')
    check('a typed arrival is kept, with the flight time shown', pg.locator('#arr0').input_value() == '2027-01-21T06:30' and pg.locator('text=Flight time').count() == 1)
    pg.get_by_role('button', name='Add return flight').click()
    check('return flight prefilled', pg.locator('#from1').input_value().startswith('LHR') and pg.locator('#to1').input_value().startswith('MEL'))
    pg.locator('#dep1').fill('2027-01-22T10:00'); pg.locator('#arr1').fill('2027-01-23T08:00')
    check('short stay suggests short-trip mode', pg.locator('text=Use short-trip mode').count() == 1)
    pg.locator('text=Use short-trip mode').click()
    pg.get_by_role('button', name='Make my plan').click(); pg.wait_for_selector('text=What to do now')
    check('short-trip plan has no light or melatonin steps', pg.locator('.ev.light_seek, .ev.melatonin').count() == 0)
    check('trip header lists the route', pg.locator('.route:has-text("MEL → LHR → MEL")').count() == 1)
    check('page: no errors so far', not pg.errs, str(pg.errs)); ctx.close()

    # 4 plan view, done/missed, re-plan, local dates, delete trip
    ctx, pg = fresh(); sign_in(pg); make_profile(pg)
    add_trip(pg, early='3 days')
    check('what-now card present', pg.locator('.headline').count() == 1)
    check('chart has a table view', (pg.locator('summary:has-text("Body clock graph")').click() or pg.get_by_role('button', name='Show table').click() or True) and pg.locator('table').count() == 1)
    check('days are listed with sunrise and sunset', pg.locator('.daycard .sun:has-text("Sunrise")').count() >= 3)
    # fake "now" inside the plan: use the clock
    ctx.close()
    ctx = b.new_context(viewport={'width': 390, 'height': 844}, timezone_id='Australia/Melbourne')
    ctx.clock.install(time='2027-01-19T12:00:00+11:00')
    pg = ctx.new_page(); pg.errs = []; pg.on('pageerror', lambda e: pg.errs.append(str(e))); pg.goto(URL)
    sign_in(pg); make_profile(pg); add_trip(pg, early='3 days')
    pg.wait_for_selector('.ev .mini')
    n_before = pg.locator('.ev .mini:has-text("I missed this")').count()
    check('past steps offer Done / I missed this', n_before >= 1)
    pg.locator('.ev .mini:has-text("I missed this")').first.click()
    pg.wait_for_selector('.ev.ismissed')
    check('missed step is marked and plan recomputed without error', pg.locator('.ev.ismissed').count() == 1 and not pg.errs, str(pg.errs))
    pg.get_by_role('button', name='Re-plan from now').click(); pg.wait_for_timeout(200)
    check('re-plan works', pg.locator('text=What to do now').count() == 1 and not pg.errs)
    # local dates (Melbourne tz, 22:30 local on a day is not the next UTC day)
    pg.get_by_role('button', name='Edit flights').click()
    check('editor shows dates as typed, in the airport zone', pg.locator('#dep0').input_value() == '2027-01-20T21:00' and pg.locator('#arr0').input_value() == '2027-01-21T06:30')
    pg.get_by_role('button', name='Cancel').click()
    pg.get_by_role('button', name='Delete trip').click(); pg.get_by_role('alertdialog').get_by_role('button', name='Delete trip').click()
    pg.wait_for_selector('text=No trips yet')
    check('trip deleted', pg.locator('.tripcard').count() == 0)
    ctx.close()

    # 5 409 keeps the form; 401 signs out with a message; first-load failure
    ctx, pg = fresh(); sign_in(pg); make_profile(pg)
    pg.get_by_role('button', name='New trip').click()
    pg.locator('#to0').fill('LHR'); pg.locator('.aplist button').first.click()
    pg.locator('#dep0').fill('2027-01-20T21:00'); pg.locator('#arr0').fill('2027-01-21T06:30')
    pg.evaluate("window.__mock.fail.putTrip='conflict'")
    pg.get_by_role('button', name='Make my plan').click()
    pg.wait_for_selector('.err:has-text("changed somewhere else")')
    check('409 keeps the form and what was typed', pg.locator('#dep0').input_value() == '2027-01-20T21:00' and pg.locator('text=Flight 1').count() == 1)
    pg.get_by_role('button', name='Cancel').click()
    pg.get_by_role('button', name='Profile').click()
    pg.evaluate("window.__mock.fail.putProfile='unauthorized'")
    pg.get_by_role('button', name='Save profile').click()
    pg.wait_for_selector('text=Your session has ended')
    check('401 returns to sign-in with a message', pg.get_by_role('button', name='Continue (development build)').count() == 1)
    ctx.close()

    ctx = b.new_context(viewport={'width': 390, 'height': 844})
    ctx.add_init_script("localStorage.setItem('landfresh.session.v1', JSON.stringify({token:'x'})); window.__mock={fail:{listTrips:'network'},delay:0,calls:{}};")
    pg = ctx.new_page(); pg.goto(URL)
    pg.wait_for_selector('text=Could not reach the server')
    check('first-load failure shows a message and Try again, not a blank page', pg.get_by_role('button', name='Try again').count() == 1)
    pg.get_by_role('button', name='Try again').click()
    pg.wait_for_selector('text=Set up your profile')
    check('Try again recovers', pg.locator('text=Set up your profile').count() == 1)
    ctx.close()

    # 6 delete-my-data: real clicks
    ctx, pg = fresh(); sign_in(pg); make_profile(pg)
    pg.get_by_role('button', name='Profile').click()
    pg.get_by_role('button', name='Delete my data').click()
    btn = pg.locator('.confirm button.primary')
    check('delete disabled with empty box', btn.is_disabled())
    box = pg.get_by_label('Type DELETE ACCOUNT to confirm')
    for wrong in ['delete account', 'DELETE ACCOUNT ', 'DELETE', 'DELETE ACCOUNTS']:
        box.fill(wrong)
        check(f'delete disabled for "{wrong}"', btn.is_disabled())
    box.fill('DELETE ACCOUNT')
    check('delete enabled for exact phrase', btn.is_enabled())
    pg.evaluate("window.__mock.delay=600")
    btn.click(); pg.wait_for_timeout(100)
    check('button disabled while running', btn.is_disabled())
    try: btn.click(force=True, timeout=500)
    except Exception: pass
    pg.wait_for_selector('text=Your data has been deleted')
    check('deleteMe called exactly once', pg.evaluate("window.__mock.calls.deleteMe") == 1)
    check('signed out after delete', pg.get_by_role('button', name='Continue (development build)').count() == 1)
    ctx.close()

    # 7 download my data
    ctx, pg = fresh(); sign_in(pg); make_profile(pg)
    pg.get_by_role('button', name='Profile').click()
    with pg.expect_download() as d: pg.get_by_role('button', name='Download my data').click()
    check('download file is named landfresh-my-data.json', d.value.suggested_filename == 'landfresh-my-data.json')
    ctx.close()

    # 8 dark mode + wide layout render without errors
    ctx = b.new_context(viewport={'width': 1200, 'height': 900}, color_scheme='dark', timezone_id='Australia/Melbourne')
    pg = ctx.new_page(); pg.errs = []; pg.on('pageerror', lambda e: pg.errs.append(str(e))); pg.goto(URL)
    sign_in(pg); make_profile(pg); add_trip(pg, early='2 days')
    bg = pg.evaluate("getComputedStyle(document.body).backgroundColor")
    check('dark mode applies', bg == 'rgb(14, 20, 36)', bg)
    check('no horizontal scroll on desktop', pg.evaluate("document.documentElement.scrollWidth <= innerWidth"))
    pg.screenshot(path='/tmp/lf-dark.png')
    check('no page errors in dark/desktop', not pg.errs, str(pg.errs)); ctx.close()
    # 9 choosing the other way round, on a journey the rules call marginal
    # MEL to Chicago sits on the advance/delay line: the plan advances 7 h over 8 days, and going the other
    # way delays 17 h over 12. Both are supported by the research, so the page offers the choice. This is
    # the only place the traveller can change what the engine decided, so it is clicked rather than trusted.
    ctx, pg = fresh()
    sign_in(pg); make_profile(pg)
    add_trip(pg, to='ORD', dep='2027-01-20T21:00', arr='2027-01-20T23:00')
    offer = pg.locator('li.choice')
    check('a marginal journey offers the other way round', offer.count() == 1, f'{offer.count()} offers')
    txt = offer.first.inner_text() if offer.count() else ''
    check('the offer gives both day counts, not a coin flip',
          'on the line' in txt and ' days' in txt and 'against' in txt, txt[:160])
    check('a 7 to 10 hour move says the clock can re-adjust the long way round',
          'long way round' in txt, txt[:160])
    saves_before = pg.evaluate("(window.__mock && window.__mock.calls && window.__mock.calls.putTrip) || 0")
    pg.get_by_role('button', name='Plan it the later way instead').click()
    pg.wait_for_selector('li.choice:has-text("You chose the later way round")')
    check('choosing the other way replans the trip',
          pg.locator('text=hours later').count() >= 1 and pg.locator('li.choice:has-text("You chose")').count() == 1)
    # The choice has to reach the API, or it is lost the moment the page reloads. The mock does not expose
    # its store, so this checks the save happened rather than reading it back.
    saves_after = pg.evaluate("(window.__mock && window.__mock.calls && window.__mock.calls.putTrip) || 0")
    check('the choice is saved, not only shown', saves_after > saves_before, f'{saves_before} -> {saves_after}')
    pg.get_by_role('button', name='Go back to the recommended way').click()
    pg.wait_for_selector('li.choice:has-text("on the line")')
    check('going back restores the recommended plan',
          pg.locator('li.choice:has-text("You chose")').count() == 0 and pg.locator('text=hours earlier').count() >= 1)
    check('no page errors while choosing a direction', not pg.errs, str(pg.errs)); ctx.close()
    # 10 profile form: the night-person checkbox replaced the three-way chronotype control, and the
    # melatonin hints now interpolate their numbers from engine/rates.js rather than hard-coding them.
    ctx, pg = fresh(); sign_in(pg); pg.wait_for_selector('text=Set up your profile')
    check('the old Morning option is gone',
          pg.get_by_role('radio', name='Morning').count() == 0 and pg.locator('text=morning or night person').count() == 0)
    night = pg.get_by_role('checkbox', name=re.compile('night person'))
    check('a night-person checkbox is offered, off by default', night.count() == 1 and not night.first.is_checked())
    check('its hint gives the half-hour rate', pg.locator('text=half an hour a day rather than an hour').count() == 1)
    check('melatonin hint interpolates the zone count', pg.locator('text=across 5 or more time zones').count() >= 1)
    check('lab melatonin hint interpolates and rounds the hours',
          pg.locator('text=about 10 hours before the midpoint of your sleep').count() == 1)
    pg.locator('#bed').fill('00:30'); pg.locator('#wake').fill('07:00')
    check('a bedtime after midnight is accepted',
          not pg.get_by_role('button', name='Save profile').is_disabled()
          and pg.locator('text=between 4 and 12 hours').count() == 0)
    night.first.check()
    make_profile(pg)
    pg.get_by_role('button', name='Profile').click(); pg.wait_for_selector('h2:has-text("Your profile")')
    check('the night-person choice and the after-midnight bedtime both survive a reopen',
          pg.get_by_role('checkbox', name=re.compile('night person')).first.is_checked()
          and pg.locator('#bed').input_value() == '00:30')
    check('no page errors on the profile form', not pg.errs, str(pg.errs)); ctx.close()
    b.close()

print(f'\n{passed} passed, {len(fails)} failed'); print('\n'.join(fails)); sys.exit(1 if fails else 0)
