"""
The client test player (ADR-027) in the real Safari app on macOS, opened from disk as a client would.
Run by .github/workflows/player-browsers.yml after `safaridriver --enable`. Playwright's WebKit is the same
engine but not Safari itself, so this checks the app a Mac client actually double-clicks into.

Usage: python3 safari-player-check.py <player.html> <out-dir>
The player file is the Pot-1 test program from e2e/player.spec.ts (left out = left in x Pot 1 while the
footswitch is on; a -12 dBFS sine in). Writes result.json and screenshots to <out-dir>; exits 1 on failure.
"""
import json
import pathlib
import sys
import time

from selenium import webdriver
from selenium.webdriver.common.by import By
from selenium.webdriver.support.ui import Select

player = pathlib.Path(sys.argv[1]).resolve()
out = pathlib.Path(sys.argv[2])
out.mkdir(parents=True, exist_ok=True)
result = {"browser": "Safari", "steps": [], "ok": False}


def step(name, ok, detail=""):
    result["steps"].append({"step": name, "ok": bool(ok), "detail": str(detail)})
    print(("PASS " if ok else "FAIL ") + name + (": " + str(detail) if detail else ""), flush=True)
    return ok


def by_id(d, tid):
    return d.find_element(By.CSS_SELECTOR, f'[data-testid="{tid}"]')


def meter_db(d, tid="out-meter", secs=1.5):
    """Median of the meter's readings over `secs` (it updates several times a second)."""
    vals = []
    end = time.time() + secs
    while time.time() < end:
        v = by_id(d, tid).get_attribute("data-peak-db")
        vals.append(float("-inf") if v in (None, "-inf") else float(v))
        time.sleep(0.1)
    vals.sort()
    return vals[len(vals) // 2]


def page_state(d):
    """What Safari actually shows: printed when the player's controls aren't there."""
    try:
        src = d.page_source or ""
    except Exception as e:  # noqa: BLE001
        src = f"<page_source failed: {e!r}>"
    return f"url={d.current_url!r} title={d.title!r} source[{len(src)}]={src[:300]!r}"


def open_player(d, url, label):
    """Load `url`; True when the Play button appears within 10 s."""
    d.get(url)
    end = time.time() + 10
    while time.time() < end:
        if d.find_elements(By.CSS_SELECTOR, '[data-testid="play"]'):
            return True
        time.sleep(0.25)
    print(f"NOTE the player did not appear from {label}: {page_state(d)}", flush=True)
    result.setdefault("notes", []).append(f"not loaded from {label}: {page_state(d)}")
    return False


def serve_locally():
    """Serve the player's folder on 127.0.0.1, in case WebDriver itself refuses file:// pages."""
    import functools
    import http.server
    import threading

    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(player.parent))
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return f"http://127.0.0.1:{httpd.server_address[1]}/{player.name}"


d = webdriver.Safari()
try:
    result["safari_version"] = d.capabilities.get("browserVersion")
    print("Safari", result["safari_version"], flush=True)
    d.set_window_size(1440, 900)
    result["opened_from"] = "file://"
    if not open_player(d, player.as_uri() + "?test", "file://"):
        # The client double-clicks the file, which Safari opens fine by hand; WebDriver may still refuse
        # file:// URLs. Then check everything else from a local server, and say so in the result.
        result["opened_from"] = "http://127.0.0.1 (WebDriver would not open file://)"
        if not open_player(d, serve_locally() + "?test", "http://127.0.0.1"):
            raise RuntimeError("the player did not load from file:// or a local server")
    print("opened from", result["opened_from"], flush=True)
    time.sleep(1)
    d.save_screenshot(str(out / "safari-opened.png"))
    play = by_id(d, "play")
    status = by_id(d, "status").text
    step("page opens and shows the pedal", play.is_displayed(), status)
    step("Play is enabled (AudioWorklet available)", play.is_enabled(), status)

    Select(by_id(d, "builtin")).select_by_value("test:sine")
    play.click()
    time.sleep(2.5)
    d.save_screenshot(str(out / "safari-playing.png"))
    step("Play starts (button shows Stop)", "Stop" in by_id(d, "play").text, by_id(d, "status").text)
    full = meter_db(d)
    step("sound comes out at the program's level (-12 dBFS, within 0.6 dB)", abs(full + 12) <= 0.6, f"{full} dBFS")

    pot = by_id(d, "pot-0")
    d.execute_script("arguments[0].focus()", pot)
    for _ in range(5):
        pot.send_keys("")  # PageDown
    time.sleep(0.6)
    half = meter_db(d)
    step("Pot 1 to 50 % lowers it 6 dB (within 0.6 dB)", abs(half - full + 6) <= 0.6, f"{full} -> {half} dBFS")

    by_id(d, "footswitch").click()
    time.sleep(0.8)
    off = meter_db(d)
    step("footswitch bypass silences this program", off < -90, f"{off} dBFS")
    by_id(d, "footswitch").click()
    time.sleep(0.8)

    ears = d.execute_script("return window.__fxplayer && window.__fxplayer.earPeaksDb()")
    step("stereo: left ear plays, right ear silent", ears and ears[0] > -20 and (ears[1] is None or ears[1] < -90), ears)
    Select(by_id(d, "listen")).select_by_value("left")
    time.sleep(0.8)
    ears = d.execute_script("return window.__fxplayer.earPeaksDb()")
    step("Left output in both ears", ears and ears[0] > -20 and ears[1] > -20, ears)

    by_id(d, "tab-live").click()
    time.sleep(1)
    d.save_screenshot(str(out / "safari-live-tab.png"))
    live_ok = d.execute_script("return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia)")
    step("Live guitar: Safari offers audio input on this page (" + result["opened_from"] + ")", live_ok)

    result["ok"] = all(s["ok"] for s in result["steps"])
except Exception as e:  # noqa: BLE001 - report every failure plainly
    step("no unexpected error", False, repr(e) + " | " + page_state(d))
    try:
        d.save_screenshot(str(out / "safari-error.png"))
    except Exception:  # noqa: BLE001
        pass
finally:
    (out / "result.json").write_text(json.dumps(result, indent=2))
    d.quit()
sys.exit(0 if result["ok"] else 1)
