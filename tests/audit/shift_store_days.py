#!/usr/bin/env python3
"""Shift all YYYY-MM-DD and ISO-8601 timestamps in Scales store.json back by N days and bump rev."""
import datetime, json, re, sys

path = sys.argv[1]
days = int(sys.argv[2])
delta = datetime.timedelta(days=days)

with open(path, "r", encoding="utf-8") as f:
    doc = json.load(f)

iso_re = re.compile(r"\b(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)\b")
day_re = re.compile(r"\b(\d{4}-\d{2}-\d{2})\b")

def shift_str(s):
    def repl_iso(m):
        d = datetime.date.fromisoformat(m.group(1)) - delta
        return d.isoformat() + "T" + m.group(2)
    s = iso_re.sub(repl_iso, s)
    def repl_day(m):
        d = datetime.date.fromisoformat(m.group(1)) - delta
        return d.isoformat()
    # Replace remaining standalone YYYY-MM-DD (not followed by T)
    return re.sub(r"\b(\d{4}-\d{2}-\d{2})(?!T)\b", repl_day, s)

data = doc.get("data", {})
for k, v in list(data.items()):
    if isinstance(v, str):
        data[k] = shift_str(v)

doc["rev"] = int(doc.get("rev", 0)) + 10
with open(path, "w", encoding="utf-8") as f:
    json.dump(doc, f)
print(f"Shifted {path} back by {days} day(s); new rev={doc['rev']}")
