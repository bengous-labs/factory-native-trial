# The places and the counts of a review's findings, without a word of them.
import json, re, sys

d = json.load(open(sys.argv[1]))
if isinstance(d, list):
    d = [x for x in d if x.get("type") == "result"][-1]
t = d.get("result") or ""
marks = {"\U0001f534": "important", "\U0001f7e1": "nit", "\U0001f7e3": "pre-existing"}
found, tagged = [], t.count("[R]")
block = re.search(r"```json\s*(\[.*\])\s*```", t, re.S) or re.search(r"(\[\s*(?:\{.*\})?\s*\])\s*$", t, re.S)
try:
    found = [(x.get("severity"), f'{x.get("file")}:{x.get("line")}', x.get("category")) for x in json.loads(block.group(1))]
except (AttributeError, ValueError):
    found = [(marks[m], p, None) for m, p in re.findall("^\\s*(?:\\d+\\.|[-*])\\s*\\**(\U0001f534|\U0001f7e1|\U0001f7e3)[^`\\n]*`([^`\\n]+)`", t, re.M)]
rules = [x[:220] for x in re.findall(r"[^.\n]*(?:REVIEW\.md|review-md|review instructions)[^\n]*", t)][:3]
print("RESULT " + json.dumps({"subtype": d.get("subtype"), "ms": d.get("duration_ms"), "cost": d.get("total_cost_usd"), "chars": len(t), "announced": re.findall("(\\d+) findings?", t)[:1], "rules": rules, "denials": len(d.get("permission_denials") or []), "tagged": tagged, "found": found}))

if len(sys.argv) > 2:
    print("TEXT\n" + t)
