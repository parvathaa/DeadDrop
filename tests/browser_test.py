"""Headless Chrome tests for Dead Drop. Run: python3 tests/browser_test.py (needs playwright + Chrome)."""
import asyncio, os, sys
from playwright.async_api import async_playwright
URL = 'file://' + os.path.abspath(os.path.join(os.path.dirname(__file__), '..', 'dist', 'dead_drop.html'))
CHROME = os.environ.get('CHROME', '/usr/bin/google-chrome')
results = []
def check(name, ok, extra=''):
    results.append(ok); print(('PASS ' if ok else 'FAIL ') + name + (f'  [{extra}]' if extra else ''))
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path=CHROME)
        ctx = await b.new_context()
        A, B, C = await ctx.new_page(), await ctx.new_page(), await ctx.new_page()
        errs = []
        for pg in (A, B, C):
            pg.on('pageerror', lambda e: errs.append(str(e)))
            await pg.goto(URL)
        await A.evaluate("localStorage.clear()")
        for pg in (A, B, C): await pg.reload()
        await A.fill('#pass', 'winterpalace'); await A.fill('#call', 'ALPHA')
        await C.fill('#pass', 'winterpalace'); await C.fill('#call', 'CHARLIE')
        # 1. sound round trips
        ok = 0
        for t in ['first message', 'rendezvous north gate 14:00', 'third', 'fourth one', 'fifth test']:
            r = await A.evaluate(f"window.__dd.loop('{t}')")
            ok += bool(r['got']) and r['log']['body'] == t
        check('encrypted sound round trip x5', ok == 5, f'{ok}/5')
        # 2. relay without key, read with key
        f = await A.evaluate("window.__dd.make('meet at the bridge')")
        await B.evaluate(f"window.__dd.hear('{f}')")
        check('keyless station logs sealed relay', 'Sealed' in (await B.evaluate("window.__dd.last()"))['body'])
        rf = 'DD2' + f[3:]
        await C.evaluate(f"window.__dd.hear('{rf}')")
        last = await C.evaluate("window.__dd.last()")
        check('key holder reads relayed message', last['body'] == 'meet at the bridge' and last['hops'] == 1)
        await C.evaluate(f"window.__dd.hear('{rf}')")
        check('duplicate suppressed', await C.evaluate("document.querySelectorAll('#log li').length") == 1)
        # 3. replay protection
        old = await A.evaluate("window.__dd.make('move to north gate', 45)")
        await C.evaluate(f"window.__dd.hear('{old}')")
        last = await C.evaluate("window.__dd.last()")
        check('45-minute-old frame rejected as replay', last['dir'] == 'warn' and 'replay' in last['body'])
        # 4. seen IDs survive reload (replay after restart)
        await C.reload(); await C.fill('#pass', 'winterpalace')
        n0 = await C.evaluate("document.querySelectorAll('#log li').length")
        await C.evaluate(f"window.__dd.hear('{rf}')")
        check('already-seen frame ignored after reload', await C.evaluate("document.querySelectorAll('#log li').length") == n0)
        # 5. numbers station cipher
        gs = await A.evaluate("window.__dd.enc('RENDEZVOUS NORTH GATE 14:00', 7)")
        back = await C.evaluate(f"window.__dd.dec('{' '.join(gs)}', 7)")
        check('numbers-station encipher/decipher', back == 'RENDEZVOUS NORTH GATE 14:00', ' '.join(gs[:3]) + ' ...')
        wrong = await C.evaluate(f"window.__dd.dec('{' '.join(gs)}', 8)")
        check('wrong pad page gives nonsense', wrong != back)
        check('no page errors', not errs, '; '.join(errs[:2]))
        await A.screenshot(path=os.path.join(os.path.dirname(__file__), 'screenshot.png'), full_page=True)
        await b.close()
    print(f'{sum(results)}/{len(results)} passed'); sys.exit(0 if all(results) else 1)
asyncio.run(main())
