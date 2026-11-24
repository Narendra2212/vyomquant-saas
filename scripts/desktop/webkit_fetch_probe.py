"""DESKTOP-SMOKE-03: can the Linux webview engine itself reach a URL with fetch()?

The packaged app hides a failed request behind "Could not reach VyomQuant". This loads a page
into the same WebKitGTK the app uses, runs one fetch, and prints the outcome -- status code,
or the error name and message WebKit gives -- so a failure has a reason.

    python3 scripts/desktop/webkit_fetch_probe.py <url> [origin-base-uri]
"""
import sys

import gi

gi.require_version("Gtk", "3.0")
gi.require_version("WebKit2", "4.1")
from gi.repository import GLib, Gtk, WebKit2  # noqa: E402

url = sys.argv[1]
base = sys.argv[2] if len(sys.argv) > 2 else "https://probe.invalid/"
anon = sys.argv[3] if len(sys.argv) > 3 else ""

page = f"""<!doctype html><script>
const h = {{ 'content-type': 'application/json;charset=UTF-8' }};
if ({anon!r}) Object.assign(h, {{ apikey: {anon!r}, authorization: 'Bearer ' + {anon!r},
  'x-client-info': 'supabase-js-web/2', 'x-supabase-api-version': '2024-01-01' }});
fetch({url!r}, {{ method: 'POST', headers: h,
  body: JSON.stringify({{ email: 'qa-cert-desktop-smoke@example.com', password: 'QA-CERT-x', gotrue_meta_security: {{}} }}) }})
  .then(r => {{ document.title = 'OK ' + r.status; }})
  .catch(e => {{ document.title = 'ERR ' + e.name + ': ' + e.message; }});
</script>"""

window = Gtk.Window()
view = WebKit2.WebView()
window.add(view)
window.show_all()
view.load_html(page, base)
result = {"line": "TIMEOUT after 40 s"}


def poll():
    title = view.get_title() or ""
    if title.startswith(("OK ", "ERR ")):
        result["line"] = title
        Gtk.main_quit()
        return False
    return True


def give_up():
    Gtk.main_quit()
    return False


GLib.timeout_add(250, poll)
GLib.timeout_add_seconds(40, give_up)
Gtk.main()
print(result["line"])
sys.exit(0 if result["line"].startswith("OK ") else 1)
