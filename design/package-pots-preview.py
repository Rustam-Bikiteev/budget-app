"""Bundle the isolated Budget pots preview as one offline HTML file."""
from pathlib import Path
import base64
import json
import posixpath
import re
import sys

ROOT = Path(__file__).resolve().parents[1]
MODULES = (
    "shared/period-state.mjs", "ui/entry-writes.mjs", "ui/amount-pad.mjs",
    "app.js", "design/demo.js", "design/close-sprint-preview.mjs", "ui/close-sprint.mjs", "shared/close-sprint.mjs", "design/pots-model.mjs", "design/pots-view.mjs",
    "ui/amount-fields.mjs", "design/forecast-model.mjs", "ui/forecast-view.mjs", "ui/forecast-report.mjs",
    "shared/core.js", "shared/domain.mjs", "shared/forecast.mjs", "shared/inline-bridge.mjs", "ui/lilac.js",
    "design/cashback-demo.mjs", "shared/cashback.mjs", "ui/cashback.mjs", "ui/forecast-replan.mjs", "shared/forecast-replan.mjs",
)

def data_url(mime, content):
    return "data:" + mime + ";base64," + base64.b64encode(content).decode("ascii")

def js_module(path):
    code = (ROOT / path).read_text(encoding="utf-8")
    def dependency(match):
        spec = match[2].split("?", 1)[0]
        target = posixpath.normpath(posixpath.join(posixpath.dirname(path), spec))
        if target not in MODULES:
            raise ValueError(f"{path}: unbundled module {target}")
        return f"{match[1]}'demo/{target}'"
    code = re.sub(r"(\bfrom\s*)['\"]([.][^'\"]+)['\"]", dependency, code)
    if path == "app.js":
        assets = {name: data_url("image/png", (ROOT / f"ui/category-icons/{name}.png").read_bytes())
                  for name in ("rustam", "nastya", "shared")}
        anchor = 'new URL("./ui/category-icons/" + expenseCategoryImages[key] + ".png", import.meta.url)'
        if code.count(anchor) != 1:
            raise ValueError("Category image URL guard did not match")
        code = code.replace(anchor, f"new URL(({json.dumps(assets)})[expenseCategoryImages[key]])")
    return data_url("text/javascript", code.encode("utf-8"))

def build(close_sprint=False, cashback=False, annual=False):
    html = (ROOT / "index.html").read_text(encoding="utf-8")
    html = re.sub(r"<script\b[^>]*>.*?</script\s*>", "", html, flags=re.S | re.I)
    html = re.sub(r'<link[^>]+rel="(?:manifest|apple-touch-icon|icon)"[^>]*>', "", html, flags=re.I)
    def inline_style(match):
        path = match[1].split("?", 1)[0]
        css = (ROOT / path).read_text(encoding="utf-8")
        if path == "ui/fonts/fonts.css":
            css = re.sub(r"url\(([^)]+\.woff2)\)", lambda m: "url(" + data_url("font/woff2", (ROOT / "ui/fonts" / m[1]).read_bytes()) + ")", css)
        return "<style>\n" + css + "\n</style>"
    html = re.sub(r'<link rel="stylesheet" href="([^"]+)">', inline_style, html)
    html = html.replace('data-theme="lilac"', 'data-theme="lilac" data-palette="ember" data-portable-pots', 1)
    if cashback:
        html = html.replace("data-portable-pots", "data-portable-pots data-portable-cashback", 1)
    if annual:
        html = html.replace("data-portable-pots", "data-portable-pots data-portable-annual", 1)
    if close_sprint:
        html = html.replace('data-portable-pots', 'data-portable-pots data-portable-close-sprint', 1)
    html = html.replace('<title>Бюджет</title>', '<title>Бюджет · Демо закрытия спринта</title>' if close_sprint else '<title>Бюджет · Кэшбэк · Демо</title>' if cashback else '<title>Бюджет · План накоплений · Демо</title>')
    html = html.replace('</head>', '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\' data:; style-src \'unsafe-inline\'; img-src data:; font-src data:;">\n'
                        + '</head>')
    mapping = json.dumps({"imports": {f"demo/{path}": js_module(path) for path in MODULES}}, separators=(",",":"))
    html = html.replace('</body>', '<script type="importmap">'+mapping+'</script>\n'
                        '<script type="module">import "demo/design/demo.js";</script>\n</body>')
    return html

if __name__ == "__main__":
    Path(sys.argv[1]).write_text(build("--close-sprint" in sys.argv[2:], "--cashback" in sys.argv[2:], "--annual" in sys.argv[2:]), encoding="utf-8")
