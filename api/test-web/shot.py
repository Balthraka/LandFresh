import sys, threading, http.server, socketserver, os, functools
from playwright.sync_api import sync_playwright
page_file = sys.argv[1]; out = sys.argv[2]
d = os.path.dirname(page_file)
h = functools.partial(http.server.SimpleHTTPRequestHandler, directory=d)
socketserver.TCPServer.allow_reuse_address = True
srv = socketserver.TCPServer(('127.0.0.1', 0), h); port = srv.server_address[1]
threading.Thread(target=srv.serve_forever, daemon=True).start()
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    ctx = b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, timezone_id='Australia/Melbourne')
    pg = ctx.new_page(); logs = []
    pg.on('console', lambda m: logs.append(m.type + ': ' + m.text)); pg.on('pageerror', lambda e: logs.append('PAGEERROR ' + str(e)))
    pg.goto(f'http://127.0.0.1:{port}/' + os.path.basename(page_file))
    pg.get_by_role('button', name='Continue (development build)').click()
    pg.wait_for_selector('text=Set up your profile')
    pg.screenshot(path=out + '-1-profile.png')
    pg.locator('#home').fill('MEL'); pg.locator('.aplist button').first.click()
    pg.get_by_role('button', name='Save profile').click()
    pg.wait_for_selector('h2:has-text("Trips")')
    pg.get_by_role('button', name='New trip').click()
    pg.wait_for_selector('text=Flight 1')
    pg.locator('#to0').fill('LHR'); pg.locator('.aplist button').first.click()
    pg.locator('#dep0').fill('2027-01-20T21:00'); pg.locator('#arr0').fill('2027-01-21T06:30')
    pg.get_by_role('radio', name='3 days').click()
    pg.screenshot(path=out + '-2-editor.png', full_page=True)
    pg.get_by_role('button', name='Make my plan').click()
    pg.wait_for_selector('text=What to do now')
    pg.locator('.now').screenshot(path=out + '-4-now.png')
    pg.locator('section[aria-labelledby=chart-h]').screenshot(path=out + '-5-chart.png')
    pg.locator('section[aria-labelledby=chart-h]').hover(position={'x':200,'y':120})
    pg.locator('section[aria-labelledby=chart-h]').screenshot(path=out + '-6-chart-hover.png')
    print('\n'.join(logs)); b.close()
