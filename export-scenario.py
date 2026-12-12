"""Export Android's Tenda DOM actions without copying or rewriting selectors."""
import pathlib
import re

root = pathlib.Path(__file__).resolve().parent
java = root.parent / "router-master/app/src/main/java/ru/artemzozula/mobileindicator/TendaSetup.java"
source = java.read_text(encoding="utf-8-sig")
body = re.search(r'String\.format\(java\.util\.Locale\.ROOT, """\n(.*?)^\s*""",', source, re.S | re.M)
if not body:
    raise SystemExit("Android scenario template not found")
template = body.group(1).replace("\\\\", "\\")
slots = re.findall(r"%[sd]", template)
if slots != ["%s", "%d"] + ["%s"] * 5:
    raise SystemExit("Android template arguments changed. Review the exporter.")
arguments = iter(["origin", "stepNumber"] + ["password"] * 5)
template = re.sub(r"%[sd]", lambda _: next(arguments), template)
(root / "tenda-dom.mjs").write_text(
    "// Generated from Android TendaSetup.java by export-scenario.py.\n"
    "export function action(origin, step, password) {\n"
    '    return "(" + function (origin, stepNumber, password) {\n'
    "        return " + template.strip() + ";\n"
    '    }.toString() + ")(" + [origin, step, password].map(JSON.stringify).join(",") + ")";\n'
    "}\n",
    encoding="utf-8",
)
