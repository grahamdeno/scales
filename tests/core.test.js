// Tests for core.js (Scales 2) and the wiring around it.
// Run with: node --test   (Node 18 or later, no dependencies)

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const N = require("../core.js");

const root = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const at = (y, mo, d, h = 12, mi = 0) => new Date(y, mo - 1, d, h, mi);

test("classify: 20 s or less is skipped, 30 s or more is thought about, between is seen", () => {
  assert.equal(N.classify(0, false, false), "skipped");
  assert.equal(N.classify(20000, false, false), "skipped");
  assert.equal(N.classify(20001, false, false), "seen");
  assert.equal(N.classify(29999, false, false), "seen");
  assert.equal(N.classify(30000, false, false), "thought");
  assert.equal(N.classify(60000, false, false), "thought");
});

test("classify: editing or noting wins; a long idle gap is only seen", () => {
  assert.equal(N.classify(1000, true, false), "worked");
  assert.equal(N.classify(60000, true, true), "worked");
  assert.equal(N.classify(600000, false, true), "seen");
  assert.equal(N.classify(2000, false, true), "seen");
});

test("nextGap: skipped 5, seen 2, thought 2+2n capped at 21, worked 4+3n capped at 30", () => {
  assert.equal(N.nextGap({}, "skipped"), 5, "2.12.0: a skip comes back in 5 days");
  assert.equal(N.nextGap({}, "seen"), 2);
  assert.equal(N.nextGap({ thinks: 0 }, "thought"), 2);
  assert.equal(N.nextGap({ thinks: 3 }, "thought"), 8);
  assert.equal(N.nextGap({ thinks: 50 }, "thought"), 21);
  assert.equal(N.nextGap({ works: 0 }, "worked"), 4);
  assert.equal(N.nextGap({ works: 2 }, "worked"), 10);
  assert.equal(N.nextGap({ works: 50 }, "worked"), 30);
});

test("recordVisit: counts, due date, and engaging works off one skip", () => {
  const now = at(2026, 10, 29);
  const t = N.make("Rest is part of the work.", now);
  assert.equal(N.recordVisit(t, 3000, false, false, now), "skipped");
  assert.equal(t.skips, 1);
  assert.equal(t.due, "2026-11-03");
  assert.equal(N.recordVisit(t, 31000, false, false, now), "thought");
  assert.equal(t.thinks, 1);
  assert.equal(t.skips, 0, "thinking about it works off the skip");
  assert.equal(t.due, "2026-11-02", "the count includes this visit: 2 + 2 x 1 = 4 days");
  N.recordVisit(t, 1000, true, false, now);
  assert.equal(t.works, 1);
  assert.equal(t.due, "2026-11-05", "the count includes this visit: 4 + 3 x 1 = 7 days");
  assert.equal(t.skips, 0, "never below zero");
  assert.equal(t.visits.length, 3);
  assert.deepEqual(t.visits.map((v) => v.kind), ["skipped", "thought", "worked"]);
});

test("recordVisit keeps only the last 30 visits and never removes the thought", () => {
  const now = at(2026, 10, 29), t = N.make("x", now);
  for (let i = 0; i < 45; i++) N.recordVisit(t, 8000, false, false, now);
  assert.equal(t.visits.length, 30);
  assert.equal(t.away, null);
});

test("weight: 600 fresh, 50 heavier per skip, capped at 800", () => {
  assert.equal(N.weight({ skips: 0 }), 600);
  assert.equal(N.weight({ skips: 2 }), 700);
  assert.equal(N.weight({ skips: 4 }), 800);
  assert.equal(N.weight({ skips: 9 }), 800);
  assert.equal(N.weight({}), 600);
});

test("make: a new thought comes back tomorrow, in rotation", () => {
  const t = N.make("  Say it early.  ", at(2026, 10, 29));
  assert.equal(t.text, "Say it early.");
  assert.equal(t.due, "2026-10-30");
  assert.equal(t.away, null);
});

test("day starts at 4 AM", () => {
  assert.equal(N.dayKey(at(2026, 10, 29, 3, 59)), "2026-10-28");
  assert.equal(N.dayKey(at(2026, 10, 29, 4, 0)), "2026-10-29");
  assert.equal(N.dayKey(at(2026, 10, 29, 23, 30)), "2026-10-29");
  assert.equal(N.addDays("2026-10-31", 1), "2026-11-01");
  assert.equal(N.addDays("2026-12-31", 1), "2027-01-01");
});

test("dueToday: most skipped first, then oldest due; ignores put away and not yet due", () => {
  const now = at(2026, 10, 29);
  const mk = (id, o) => Object.assign({ id, text: id, created: "2026-01-01T00:00:00Z", due: "2026-10-29", away: null, skips: 0 }, o);
  const store = {
    a: mk("a", { skips: 0, due: "2026-10-27" }),
    b: mk("b", { skips: 3, due: "2026-10-29" }),
    c: mk("c", { skips: 3, due: "2026-10-28" }),
    d: mk("d", { skips: 9, away: "2026-10-01T00:00:00Z" }),
    e: mk("e", { skips: 9, due: "2026-10-30" })
  };
  assert.deepEqual(N.dueToday(store, now).map((t) => t.id), ["c", "b", "a"]);
  assert.equal(N.nextDue({ e: store.e, d: store.d }), "2026-10-30");
  assert.equal(N.nextDue({ d: store.d }), null);
  // soonest: who comes back first when nothing is due (ignores put away and the one named)
  assert.equal(N.soonest(store).id, "a");
  assert.equal(N.soonest(store, "a").id, "c");
  assert.equal(N.soonest({ d: store.d }), null);
  assert.equal(N.inRotation(store).length, 4);
  assert.equal(N.putAway(store).length, 1);
});

test("nextBack: the end screen names the day tomorrow's pile really brings something back (2.39.2)", () => {
  // One thought, and a few, swiped past quickly on five days running: due in 5 days, but back the next day every time.
  for (const n of [1, 5]) {
    const store = {}, log = [];
    for (let i = 0; i < n; i++) { const t = N.make("thought " + i, at(2026, 10, 28)); store[t.id] = t; }
    for (let d = 29; d <= 33; d++) {
      const now = new Date(2026, 9, d, 9);
      let c, met = 0;
      while ((c = N.nextCard(store, log, now)).card) {
        N.recordVisit(c.card, 3000, false, false, now);
        N.logVisit(log, { id: c.card.id, at: now.toISOString(), pile: c.pile, kind: "skipped" });
        met++;
      }
      assert.equal(met, n, "every thought is met on day " + d);
      assert.ok(N.nextDue(store) > N.addDays(N.dayKey(now), 1), "the due date is later than tomorrow");
      assert.equal(N.whenLabel(N.nextBack(store, log, now), now), "Tomorrow");
    }
  }
  assert.equal(N.nextBack({}, [], at(2026, 10, 29)), null);
  assert.equal(N.nextBack({ a: Object.assign(N.make("a", at(2026, 10, 28)), { away: "2026-10-28T00:00:00Z" }) }, [], at(2026, 10, 29)), null, "all put away: nothing comes back");
});

test("whenLabel", () => {
  const now = at(2026, 10, 29);
  assert.equal(N.whenLabel(null, now), "Today");
  assert.equal(N.whenLabel("2026-10-29", now), "Today");
  assert.equal(N.whenLabel("2026-10-20", now), "Today");
  assert.equal(N.whenLabel("2026-10-30", now), "Tomorrow");
  assert.equal(N.whenLabel("2026-11-02", now), "Mon");
  assert.equal(N.whenLabel("2026-11-20", now), "Nov 20");
});

test("version is MAJOR.MINOR.PATCH and matches the worker's cache and the page's core.js address", () => {
  assert.match(N.VERSION, /^\d+\.\d+\.\d+$/);
  const sw = read("sw.js"), m = sw.match(/const CACHE = "scales-v([^"]+)"/);
  assert.ok(m, "CACHE constant not found");
  assert.equal(m[1], N.VERSION);
  assert.match(sw, new RegExp('"core\\.js\\?v=' + N.VERSION.replace(/\./g, "\\.") + '"'));
  assert.match(read("index.html"), new RegExp('<script src="core\\.js\\?v=' + N.VERSION.replace(/\./g, "\\.") + '"></script>'));
  assert.match(sw, /ks\.filter\(k => k !== CACHE\)/, "every older copy is cleared, Scales 1's and the trial's included");
  assert.ok(!fs.existsSync(path.join(root, "next")), "the trial address is gone (2.34.0)");
});

test("the iPhone app paints pistachio (plum in Dark) while Scales loads, so nothing flashes", () => {
  const swift = read("ios/App/WebViewController.swift");
  assert.match(swift, /web\.backgroundColor = UIColor \{ traits in/);
  assert.match(swift, /\? UIColor\(red: 0x3B \/ 255, green: 0x22 \/ 255, blue: 0x40 \/ 255, alpha: 1\)/);
  assert.match(swift, /: UIColor\(red: 0xB9 \/ 255, green: 0xC9 \/ 255, blue: 0xA3 \/ 255, alpha: 1\)/);
});
test("the fixed icons keep their own colors in Dark (2.6.0)", () => {
  for (const n of ["Pistachio", "Plum", "Bone"]) {
    const j = JSON.parse(read("ios/App/AppIcon-" + n + ".icon/icon.json"));
    const bg = j["fill-specializations"], dark = bg.find((s) => s.appearance === "dark"), plain = bg.find((s) => !s.appearance);
    assert.ok(dark && dark.value.solid === plain.value.solid, n + " background");
    j.groups.forEach((g) => g.layers.forEach((l) => { const s = l["fill-specializations"]; assert.equal(s.find((x) => x.appearance === "dark").value.solid, s.find((x) => !x.appearance).value.solid, n + " " + g.name); }));
  }
});

test("the manifest points at icons that exist", () => {
  const m = JSON.parse(read("manifest.webmanifest"));
  assert.equal(m.scope, "./");
  for (const i of m.icons) assert.ok(fs.existsSync(path.join(root, i.src)), i.src);
  assert.equal(m.theme_color, "#B9C9A3");
});

test("Scales 1's data is no longer read, written or carried in backups (2.35.0)", () => {
  const nx = read("index.html"), core = read("core.js");
  assert.ok(!/scales\.thoughts\.v1|scales\.prefs\.v1|scales1:/.test(nx), "no Scales 1 keys in the app");
  assert.ok(!/importOld|mergeOld/.test(nx + core), "the Scales 1 import is gone");
  assert.equal(N.importOld, undefined); assert.equal(N.mergeOld, undefined);
  assert.match(nx, /scales\.next\.thoughts\.v1/);
});

test("Scales saves daily through the iPhone app", () => {
  const nx = read("index.html");
  assert.match(nx, /post\(\{ type: "save", json: JSON\.stringify\(backupData\(\)\), day: C\.dayKey\(now\(\)\) \}\)/);
  assert.match(nx, /post\(\{ type: "ready" \}\);/);
  assert.ok(!/scales\.apikey\.v1/.test(nx), "never copies the API key");
  const swift = read("ios/App/Haptics.swift");
  for (const s of ["thud", "letgo", "signature", "medium", "success", "putaway", "breathIn", "breathOut", "breathStop"]) assert.match(swift, new RegExp('case "' + s + '"'), s);
});

test("the visit log keeps raw times and the lines in force, newest 5000 (2.0.1)", () => {
  const log = [];
  N.logVisit(log, { at: "2026-10-29T12:00:00Z", id: "a", ms: 12345.6, worked: false, idle: false, kind: "thought", how: "next", len: 40 });
  assert.deepEqual(log[0], { at: "2026-10-29T12:00:00Z", id: "a", ms: 12346, worked: false, idle: false, kind: "thought", how: "next", len: 40, lines: [N.SKIP_MAX_MS / 1000, N.THOUGHT_MIN_MS / 1000] });
  for (let i = 0; i < N.LOG_MAX + 10; i++) N.logVisit(log, { at: "x", id: "b" + i, ms: 1, kind: "skipped", how: "next" });
  assert.equal(log.length, N.LOG_MAX);
  assert.equal(log[log.length - 1].id, "b" + (N.LOG_MAX + 9), "the newest stay");
  const nx = read("index.html");
  assert.match(nx, /visits: lsGet\(KEY_LOG, \[\]\)/, "the log travels in the daily backup");
  assert.match(nx, /lg\[lg\.length - 1\]\.undone = true/, "an undone visit is marked");
});

// ---------- Restore (2.1.0) ----------
const mk2 = (id, o) => Object.assign({ id, text: "Thought " + id, note: "", created: "2026-10-01T00:00:00.000Z", due: "2026-11-01", away: null, skips: 0, thinks: 0, works: 0, seen: null, visits: [] }, o);
const NOW = at(2026, 10, 29);
const scales2File = (thoughts, extra) => Object.assign({ app: "scales", version: "2.1.0", exported_at: "2026-10-28T00:00:00Z", thoughts, gone: [] }, extra);

test("restore: a Scales 2 backup adds only what is missing and never changes what is here", () => {
  const store = { a: mk2("a", { text: "Edited here", skips: 3 }) };
  const file = scales2File({ a: mk2("a", { text: "Old wording" }), b: mk2("b"), c: mk2("c", { away: "2026-10-02T00:00:00Z" }) });
  const before = JSON.stringify(store.a);
  const r = N.restoreFrom(store, file, NOW, []);
  assert.equal(r.ok, true); assert.equal(r.kind, "scales2"); assert.equal(r.added, 2);
  assert.equal(JSON.stringify(store.a), before, "an existing thought is untouched");
  assert.ok(store.b && store.c.away, "put away stays put away");
  assert.equal(Object.keys(store).length, 3);
});

test("restore: the same file twice adds nothing the second time", () => {
  const store = {}, file = scales2File({ a: mk2("a"), b: mk2("b") });
  assert.equal(N.restoreFrom(store, file, NOW, []).added, 2);
  const snap = JSON.stringify(store);
  assert.equal(N.restoreFrom(store, file, NOW, []).added, 0);
  assert.equal(JSON.stringify(store), snap);
});

test("restore (2.35.0): a Scales 1 backup, or one carrying Scales 1 data, adds no Scales 1 thoughts", () => {
  const store = { a: mk2("a") }, snap = JSON.stringify(store);
  const r = N.restoreFrom(store, { app: "scales", version: 1, thoughts: { k: { id: "k", text: "Old", status: "active" } }, activity: {}, prefs: {} }, NOW, []);
  assert.equal(r.ok, false); assert.equal(r.kind, "scales1"); assert.equal(JSON.stringify(store), snap, "nothing added");
  const s2 = {};
  assert.equal(N.restoreFrom(s2, scales2File({ b: mk2("b") }, { scales1: { "scales.thoughts.v1": { x: { id: "x", text: "From Scales 1", status: "active" } } } }), NOW, []).added, 1);
  assert.ok(s2.b && !s2.ox, "the Scales 2 thoughts come in, the Scales 1 copy inside the file does not");
});

test("restore: a trial (scales-next) backup is accepted; other files are refused and change nothing", () => {
  const store = { a: mk2("a") }, snap = JSON.stringify(store);
  assert.equal(N.restoreFrom(store, { app: "scales-next", version: "2.0.0-next.2", thoughts: { b: mk2("b") } }, NOW, []).added, 1);
  const s2 = { a: mk2("a") }, snap2 = JSON.stringify(s2);
  for (const bad of [null, [], "x", 5, {}, { app: "other", thoughts: {} }, { app: "scales", version: "2.1.0" }, { app: "scales", version: "2.1.0", thoughts: [] }, { thoughts: { a: mk2("a") } }]) {
    const r = N.restoreFrom(s2, bad, NOW, ["zz"]);
    assert.equal(r.ok, false, JSON.stringify(bad)); assert.equal(r.added, 0); assert.deepEqual(r.gone, ["zz"]);
  }
  assert.equal(JSON.stringify(s2), snap2);
  assert.ok(snap);
});

test("restore: damaged thoughts are skipped or cleaned, never trusted", () => {
  const store = {};
  const file = scales2File({
    ok: mk2("ok"), noText: mk2("noText", { text: "  " }), noId: { text: "x" }, num: mk2("num", { text: 5 }), nul: null,
    odd: mk2("odd", { due: "tomorrow", skips: -3, thinks: "many", works: 2.7, away: 5, note: 7, visits: "no" })
  });
  const r = N.restoreFrom(store, file, NOW, []);
  assert.equal(r.added, 2);
  assert.equal(store.odd.due, "2026-10-29", "a bad date becomes today");
  assert.equal(store.odd.skips, 0); assert.equal(store.odd.thinks, 0); assert.equal(store.odd.works, 2);
  assert.ok(store.odd.away, "a put-away mark in an odd form still means put away"); assert.equal(store.odd.note, ""); assert.deepEqual(store.odd.visits, []);
});

test("restore: deletions travel, but a thought in the file comes back even if it was deleted here", () => {
  const store = { keep: mk2("keep") };
  const file = scales2File({ back: mk2("back"), keep: mk2("keep") }, { gone: ["ogone", "keep"] });
  const r = N.restoreFrom(store, file, NOW, ["back", "other"]);
  assert.deepEqual(r.gone.sort(), ["ogone", "other"], "back leaves the list; keep is here so it is not listed; the file's ogone joins");
  assert.ok(store.back && store.keep);
  const s2 = {};
  N.restoreFrom(s2, scales2File({ a: mk2("a"), z: mk2("z") }, { gone: ["z"] }), NOW, []);
  assert.ok(s2.a && !s2.z, "a thought the file itself lists as deleted is not added");
});

test("restore: visit-log entries merge without duplicates and stay in time order", () => {
  const e = (at, id) => ({ at, id, ms: 1000, kind: "skipped" });
  const log = [e("2026-10-29T10:00:00Z", "a"), e("2026-10-29T12:00:00Z", "b")];
  const added = N.mergeLog(log, [e("2026-10-29T12:00:00Z", "b"), e("2026-10-29T11:00:00Z", "c")]);
  assert.equal(added, 1);
  assert.deepEqual(log.map((x) => x.id), ["a", "c", "b"]);
  const r = N.restoreFrom({}, scales2File({ a: mk2("a") }, { visits: [e("2026-10-28T00:00:00Z", "a"), { bad: true }] }), NOW, []);
  assert.equal(r.visits.length, 1);
});

test("restore review (2.1.0): a backup from a later Scales is refused, not read as Scales 1", () => {
  const store = { a: mk2("a") }, snap = JSON.stringify(store);
  for (const v of ["3.0.0", "10.1", 2, null, undefined]) {
    const r = N.restoreFrom(store, { app: "scales", version: v, thoughts: { b: mk2("b") } }, NOW, []);
    assert.equal(r.ok, false, String(v)); assert.equal(r.kind, "newer");
  }
  assert.equal(JSON.stringify(store), snap, "nothing added, and no o-prefixed copies");
  assert.equal(N.restoreFrom({}, { app: "scales", version: "1", thoughts: {} }, NOW, []).kind, "scales1");
});

test("restore review (2.1.0): ids that look like built-in names are handled like any other", () => {
  const store = {};
  const file = scales2File(JSON.parse('{"a":{"id":"constructor","text":"C"},"b":{"id":"toString","text":"T"},"c":{"id":"__proto__","text":"P"}}'));
  const r = N.restoreFrom(store, file, NOW, []);
  assert.deepEqual(Object.keys(store).sort(), ["constructor", "toString"]);
  assert.equal(r.added, 2); assert.deepEqual(r.ids.sort(), ["constructor", "toString"]);
  assert.equal(Object.getPrototypeOf(store), Object.prototype, "nothing reaches the object's prototype");
  assert.equal(N.restoreFrom(store, file, NOW, []).added, 0);
});

test("restore review (2.1.0): r.ids lists exactly what was added, so the page can take it back if saving fails", () => {
  const store = { a: mk2("a") };
  const r = N.restoreFrom(store, scales2File({ a: mk2("a"), b: mk2("b"), c: mk2("c") }), NOW, []);
  assert.deepEqual(r.ids.sort(), ["b", "c"]);
  r.ids.forEach((id) => delete store[id]);
  assert.deepEqual(Object.keys(store), ["a"]);
});

test("restore review (2.1.0): restored counts stay in range and missing dates become now", () => {
  const store = {};
  N.restoreFrom(store, scales2File({ x: mk2("x", { skips: 40, created: 7 }) }), NOW, []);
  assert.equal(store.x.skips, 4); assert.equal(store.x.created, NOW.toISOString());
});

// ---------- Bookmarks and Recently added (2.2.0) ----------
test("bookmarks: newest first, in rotation or put away, and a visit never changes one", () => {
  const store = { a: mk2("a", { bookmarked: "2026-10-20T10:00:00.000Z" }), b: mk2("b"), c: mk2("c", { bookmarked: "2026-10-25T10:00:00.000Z", away: "2026-10-26T00:00:00Z" }) };
  assert.deepEqual(N.bookmarked(store).map((t) => t.id), ["c", "a"]);
  assert.equal(N.make("x", NOW).bookmarked, null);
  const t = store.a, due = t.due;
  N.recordVisit(t, 2000, false, false, NOW);
  assert.equal(t.bookmarked, "2026-10-20T10:00:00.000Z", "a visit leaves the bookmark alone");
  assert.notEqual(N.weight(mk2("w", { bookmarked: "2026-10-20T10:00:00.000Z" })), 0);
  assert.equal(N.weight(mk2("w", { bookmarked: "2026-10-20T10:00:00.000Z" })), N.weight(mk2("w")), "weight ignores bookmarks");
  assert.ok(due);
});
test("recently added: made in the last 14 days, newest first; editing does not change the date", () => {
  const store = { old: mk2("old", { created: "2026-09-01T00:00:00.000Z" }), n1: mk2("n1", { created: "2026-10-20T00:00:00.000Z" }), n2: mk2("n2", { created: "2026-10-27T00:00:00.000Z" }),
    edge: mk2("edge", { created: new Date(NOW.getTime() - 14 * 86400000).toISOString() }), bad: mk2("bad", { created: "not a date" }) };
  assert.deepEqual(N.recentlyAdded(store, NOW).map((t) => t.id), ["n2", "n1", "edge"]);
  store.old.text = "Edited just now"; store.old.seen = NOW.toISOString();
  assert.ok(!N.recentlyAdded(store, NOW).some((t) => t.id === "old"), "an edit does not make a thought new");
});
test("restore (2.2.0): bookmarks come across, bad ones are cleaned, and an existing thought keeps its own", () => {
  const store = { a: mk2("a", { bookmarked: null }) };
  const file = scales2File({ a: mk2("a", { bookmarked: "2026-10-01T00:00:00Z" }), b: mk2("b", { bookmarked: "2026-10-02T00:00:00Z" }), c: mk2("c", { bookmarked: true }), d: mk2("d", { bookmarked: 5 }), e: mk2("e") });
  N.restoreFrom(store, file, NOW, []);
  assert.equal(store.a.bookmarked, null, "a thought already here is untouched");
  assert.equal(store.b.bookmarked, "2026-10-02T00:00:00Z");
  assert.ok(typeof store.c.bookmarked === "string", "true still means bookmarked");
  assert.ok(store.d.bookmarked, "any truthy mark still means bookmarked");
  assert.equal(store.e.bookmarked, null);
});

test("restore review (2.2.0): a bookmark in an odd form is kept as now", () => {
  const store = {};
  N.restoreFrom(store, scales2File({ a: mk2("a", { bookmarked: "yesterday" }), b: mk2("b", { bookmarked: "" }), c: mk2("c", { bookmarked: 0 }) }), NOW, []);
  assert.equal(store.a.bookmarked, NOW.toISOString());
  assert.equal(store.b.bookmarked, null); assert.equal(store.c.bookmarked, null);
  assert.deepEqual(N.bookmarked(store).map((t) => t.id), ["a"]);
});

// ---- 2.3.0: who said it, sets, starters ----
const SETS = require("../sets.js");
test("make keeps who said it; blank means your own; looksQuoted spots an opening quotation mark", () => {
  const now = at(2026, 10, 29);
  assert.equal(N.make("x", now).by, "");
  assert.equal(N.make("x", now, "  Seneca ").by, "Seneca");
  assert.equal(N.make("x", now, "a".repeat(300)).by.length, 200);
  assert.ok(N.looksQuoted('"Hello'));
  assert.ok(N.looksQuoted("“Hello"));
  assert.ok(N.looksQuoted("  'Hi"));
  assert.ok(!N.looksQuoted("Hello"));
});
test("addSet: two a day in order, never doubles, brings back a deleted line", () => {
  const now = at(2026, 10, 29), store = {};
  const set = SETS.sets.find((s) => s.id === "franklin");
  const r = N.addSet(store, set, now, ["s-fr-order", "other"]);
  assert.equal(r.added, 13);
  assert.deepEqual(r.gone, ["other"]);
  const ts = N.fromSet(store, "franklin");
  assert.equal(ts.length, 13);
  const day0 = N.dayKey(now);
  assert.equal(ts.filter((t) => t.due === day0).length, 2);
  assert.equal(store["s-fr-temperance"].due, day0);
  assert.equal(store["s-fr-order"].due, N.addDays(day0, 1));
  assert.equal(store["s-fr-pride"].due, N.addDays(day0, 6));
  assert.equal(store["s-fr-industry"].by, "Benjamin Franklin, Autobiography");
  assert.equal(store["s-fr-industry"].set, "franklin");
  assert.equal(N.addSet(store, set, now, []).added, 0);
});
test("removeSet: deletes unseen lines, puts away met ones, leaves the person's own work alone", () => {
  const now = at(2026, 10, 29), store = {};
  const set = SETS.sets.find((s) => s.id === "stoics");
  N.addSet(store, set, now, []);
  N.recordVisit(store["s-ep-power"], 40000, false, false, now);
  store["s-ep-views"].bookmarked = now.toISOString();
  store["s-ep-demand"].note = "mine";
  store["s-ep-lost"].away = "2026-10-01T00:00:00Z";
  store.mine = N.make("my own", now);
  const r = N.removeSet(store, "stoics", now, ["x"]);
  assert.equal(r.putAway, 1);
  assert.equal(r.deleted, 19 - 4);
  assert.ok(store["s-ep-power"].away);
  assert.ok(!store["s-ep-views"].away && !store["s-ep-demand"].away);
  assert.equal(store["s-ep-lost"].away, "2026-10-01T00:00:00Z");
  assert.ok(store.mine && !store["s-ma-happy"]);
  assert.ok(r.gone.includes("x") && r.gone.includes("s-ma-happy"));
});
test("addStarters: the five starter lines, all due today, from their sets", () => {
  const now = at(2026, 10, 29), store = {};
  assert.equal(N.addStarters(store, SETS.sets, SETS.starters, now), 5);
  assert.equal(N.dueToday(store, now).length, 5);
  assert.equal(store["s-q-busy"].by, "");
  assert.equal(store["s-ma-dyed"].set, "stoics");
  assert.equal(N.addStarters(store, SETS.sets, SETS.starters, now), 0);
});
test("restore keeps who said it and the set a thought came from; old files without them still load", () => {
  const now = at(2026, 10, 29), store = {};
  const t = N.make("q", now, "Pascal"); t.set = "know"; t.item = "pa-reed";
  const r = N.restoreFrom(store, { app: "scales", version: "2.3.0", thoughts: { [t.id]: t } }, now, []);
  assert.ok(r.ok);
  assert.equal(store[t.id].by, "Pascal");
  assert.equal(store[t.id].set, "know");
  assert.equal(store[t.id].item, "pa-reed");
  const s2 = {};
  N.restoreFrom(s2, { app: "scales", version: "2.2.0", thoughts: { a: { id: "a", text: "old" } } }, now, []);
  assert.equal(s2.a.by, "");
  assert.equal(s2.a.set, undefined);
});
test("every set line has text and a unique id; starters exist", () => {
  const ids = new Set();
  SETS.sets.forEach((s) => s.items.forEach((it) => { assert.ok(it.text && it.text.trim()); assert.ok(!ids.has(it.id)); ids.add(it.id); }));
  SETS.starters.forEach((s) => assert.ok(ids.has(s)));
});
test("sets.js is built from the current content/sets.json", () => {
  const fs = require("fs"), path = require("path");
  assert.equal(fs.readFileSync(path.join(__dirname, "..", "sets.js"), "utf8"), require("../scripts/build-sets.js")());
});

test("onTrial: a set line until it is met twice, noted, changed or bookmarked; never your own", () => {
  const now = at(2026, 10, 29), store = {};
  N.addSet(store, SETS.sets.find((s) => s.id === "stoics"), now, []);
  const t = store["s-ep-power"];
  assert.ok(N.onTrial(t));
  N.recordVisit(t, 5000, false, false, now); assert.ok(N.onTrial(t));
  N.recordVisit(t, 5000, false, false, now); assert.ok(!N.onTrial(t));
  const u = store["s-ep-views"]; u.note = "x"; assert.ok(!N.onTrial(u));
  const v = store["s-ep-demand"]; v.bookmarked = now.toISOString(); assert.ok(!N.onTrial(v));
  const w = store["s-ep-lost"]; w.works = 1; assert.ok(!N.onTrial(w));
  assert.ok(!N.onTrial(N.make("mine", now)));
});
test("clearPutAway deletes a set's put-away lines but keeps marked, noted or changed ones", () => {
  const now = at(2026, 10, 29), store = {};
  N.addSet(store, SETS.sets.find((s) => s.id === "franklin"), now, []);
  ["s-fr-order", "s-fr-silence", "s-fr-industry", "s-fr-justice"].forEach((id) => { store[id].away = now.toISOString(); });
  store["s-fr-silence"].bookmarked = now.toISOString();
  store["s-fr-industry"].note = "kept";
  assert.equal(N.clearable(store, "franklin"), 2);
  const r = N.clearPutAway(store, "franklin", ["x"]);
  assert.equal(r.deleted, 2);
  assert.ok(!store["s-fr-order"] && !store["s-fr-justice"] && store["s-fr-silence"] && store["s-fr-industry"] && store["s-fr-temperance"]);
  assert.deepEqual(r.gone.sort(), ["s-fr-justice", "s-fr-order", "x"]);
});

// ---- 2.6.0: Apple Intelligence test (the counting is ours; the model only writes words) ----
test("parseThemes cleans the model's list", () => {
  assert.deepEqual(N.parseThemes("1. Family\n- work \n* Faith and doubt\n\nfamily\nA very long theme name that goes on and on\nHealth."), ["Family", "Work", "Faith and doubt", "Health"]);
  assert.deepEqual(N.parseThemes("Family, Work, Money"), ["Family", "Work", "Money"]);
  assert.equal(N.parseThemes("a\nb\nc\nd\ne\nf\ng\nh\ni\nj").length, 8);
});
test("matchTheme takes an exact name, else the longest one mentioned, else none", () => {
  const th = ["Work", "Family", "Work life"];
  assert.equal(N.matchTheme("Family", th), "Family");
  assert.equal(N.matchTheme("  \"family.\" ", th), "Family");
  assert.equal(N.matchTheme("This is about Work life balance", th), "Work life");
  assert.equal(N.matchTheme("Something else", th), null);
});
test("themeSample: at most 50, spread across time, each cut short", () => {
  const now = at(2026, 10, 29), store = {};
  for (let i = 0; i < 120; i++) { const t = N.make("Thought " + i + " " + "x".repeat(200), new Date(now.getTime() - (120 - i) * 3600000)); store[t.id] = t; }
  const s = N.themeSample(store).split("\n");
  assert.equal(s.length, 50);
  assert.ok(s[0].startsWith("1. Thought 0 ") && s[49].includes("Thought 117"));
  assert.ok(s.every((l) => l.length < 160));
});
test("themeWeek and weekFacts count from the log, leave out reviews and undone visits, and only state what is true", () => {
  const now = at(2026, 10, 29), store = {}, tags = {};
  const a = N.make("a", now), b = N.make("b", now), c = N.make("c", now);
  store[a.id] = a; store[b.id] = b; store[c.id] = c; tags[a.id] = "Family"; tags[b.id] = "Work"; tags[c.id] = "Work";
  c.away = now.toISOString();
  const e = (id, kind, ms, x) => Object.assign({ at: new Date(now.getTime() - 3600000).toISOString(), id, kind, ms }, x || {});
  const log = [e(a.id, "thought", 40000), e(a.id, "thought", 50000), e(b.id, "skipped", 3000), e(b.id, "skipped", 5000), e(c.id, "skipped", 4000),
    e(a.id, "review", 90000), e(b.id, "thought", 60000, { undone: true }), { at: "2026-01-01T00:00:00Z", id: a.id, kind: "thought", ms: 1 }];
  const rows = N.themeWeek(store, log, tags, now, 7);
  const fam = rows.find((r) => r.theme === "Family"), work = rows.find((r) => r.theme === "Work");
  assert.deepEqual([fam.visits, fam.avgSec, fam.thought, fam.thoughts], [2, 45, 2, 1]);
  assert.deepEqual([work.visits, work.skipped, work.putAway, work.thoughts], [3, 3, 1, 2]);
  const f = N.weekFacts(rows, 7).join(" ");
  assert.ok(/met thoughts 5 times/.test(f) && /Work thoughts most often: 3 times/.test(f) && /longest with Family thoughts: about 45 seconds/.test(f));
  assert.ok(/moved past Work thoughts quickest: 3 of 3/.test(f) && /put away 1 Work thought\./.test(f));
  assert.deepEqual(N.weekFacts([], 7), []);
});

// ---- 2.7.0: Import ----
test("parseImport: lines, dashes and names under quotes become who said it", () => {
  const r = N.parseImport('Be kind.\nWork hard. — Ben Franklin\n"Stay hungry" - Steve Jobs\n“Know thyself.”\n– Socrates\n1. My own thought - with a hyphen\n- a bullet.');
  assert.deepEqual(r, [
    { text: "Be kind.", by: "" }, { text: "Work hard.", by: "Ben Franklin" }, { text: "Stay hungry", by: "Steve Jobs" },
    { text: "Know thyself.", by: "Socrates" }, { text: "My own thought - with a hyphen", by: "" }, { text: "a bullet.", by: "" }]);
});
test("parseImport: blank lines split into paragraphs, with a name on the last line", () => {
  const r = N.parseImport("“The obstacle is the way.”\n— Marcus Aurelius\n\nI should call my dad more.\nIt matters.\n\nSimplify, simplify. ~ Thoreau");
  assert.deepEqual(r, [{ text: "The obstacle is the way.", by: "Marcus Aurelius" }, { text: "I should call my dad more.\nIt matters.", by: "" }, { text: "Simplify, simplify.", by: "Thoreau" }]);
  assert.equal(N.parseImport("a\n\nb", "lines").length, 2);
  assert.equal(N.parseImport("a\nb", "paragraphs").length, 1);
});
test("parseImport: a CSV with a quote column, and a Kindle clippings file", () => {
  assert.deepEqual(N.parseImport('Highlight,Title,Author\n"Hello, ""world""",Book One,Jane Doe\nSecond,B2,\n'),
    [{ text: 'Hello, "world"', by: "Jane Doe, Book One" }, { text: "Second", by: "B2" }]);
  const k = "﻿Meditations (Marcus Aurelius)\r\n- Your Highlight on page 3 | Added on Monday\r\n\r\nWaste no time.\r\n==========\r\nWalden (Henry David Thoreau)\r\n- Your Note on page 9\r\n\r\nSimplify.\r\n==========\r\n";
  assert.deepEqual(N.parseImport(k), [{ text: "Waste no time.", by: "Marcus Aurelius, Meditations" }, { text: "Simplify.", by: "Henry David Thoreau, Walden" }]);
});
test("parseImport drops empty and repeated lines", () => {
  assert.deepEqual(N.parseImport("One\n\n\nOne\none \n  \nTwo", "lines").map((x) => x.text), ["One", "Two"]);
});
test("importThoughts: five a day from today, skips ones already here", () => {
  const now = at(2026, 10, 30), store = {};
  const mine = N.make("Already here", now); store[mine.id] = mine;
  const items = [{ text: "already HERE", by: "" }].concat(Array.from({ length: 12 }, (_, i) => ({ text: "Q" + i, by: i ? "" : "Seneca" })));
  const r = N.importThoughts(store, items, now);
  assert.deepEqual(r, { added: 12, skipped: 1 });
  const ts = Object.values(store).filter((t) => t.from === "import");
  const day = N.dayKey(now);
  assert.equal(ts.filter((t) => t.due === day).length, 5);
  assert.equal(ts.filter((t) => t.due === N.addDays(day, 2)).length, 2);
  assert.equal(ts.find((t) => t.text === "Q0").by, "Seneca");
  assert.equal(new Set(ts.map((t) => t.id)).size, 12);
});

// ---- 2.9.0: today's pile ----
function pileStore(due, fresh, later) {
  const now = new Date("2026-11-02T09:00:00"), st = {};
  for (let i = 0; i < due; i++) st["d" + i] = { id: "d" + i, text: "due " + i, created: "2026-10-01T00:00:00.000Z", due: "2026-11-01", away: null, skips: 0, seen: "2026-10-20T00:00:00.000Z", visits: [{ at: "x", kind: "seen", ms: 9 }] };
  for (let i = 0; i < fresh; i++) st["n" + i] = { id: "n" + i, text: "new " + i, created: "2026-10-30T00:00:00.000Z", due: "2026-11-02", away: null, skips: 0, seen: null, visits: [] };
  for (let i = 0; i < later; i++) st["l" + i] = { id: "l" + i, text: "later " + i, created: "2026-10-01T00:00:00.000Z", due: "2026-11-0" + (3 + (i % 6)), away: null, skips: 0, seen: "2026-10-20T00:00:00.000Z", visits: [{ at: "x", kind: "seen", ms: 9 }] };
  return { now, st };
}
// Walk a day: each card shown is logged and, unless a review, moved off today (as a visit would).
function walk(st, now, steps, more) {
  const log = [], order = [];
  for (let i = 0; i < steps; i++) {
    const r = N.nextCard(st, log, now, null, more);
    if (!r.card) { order.push(r.why); break; }
    order.push(r.pile + ":" + r.card.id);
    log.push({ at: now.toISOString(), id: r.card.id, pile: r.pile });
    if (!r.review) { st[r.card.id].due = "2026-11-05"; st[r.card.id].seen = now.toISOString(); st[r.card.id].visits = [{ at: "x" }]; }
  }
  return order;
}

test("the pile spreads new thoughts through the due ones, never two in a row (2.9.0)", () => {
  const { now, st } = pileStore(25, 5, 0);
  const o = walk(st, now, 30).filter((x) => /^(new|due)/.test(x));
  assert.equal(o.length, 30);
  const at = o.map((x, i) => (x.startsWith("new") ? i : -1)).filter((i) => i >= 0);
  assert.equal(at.length, 5);
  assert.ok(at[0] >= 3 && at[0] <= 7, "first new near the sixth card: " + at);
  assert.ok(at[4] <= 29 && at[4] >= 22, "last new near the end, not bunched: " + at);
  for (let i = 1; i < at.length; i++) assert.ok(at[i] - at[i - 1] >= 3, "spread out: " + at);
});

test("a light day tops up to 30 with the longest unseen, as real visits, then stops (2.12.0)", () => {
  const { now, st } = pileStore(4, 2, 40);
  st.l7.seen = "2026-09-01T00:00:00.000Z";
  const o = walk(st, now, 40);
  assert.equal(o.slice(0, 6).filter((x) => /^(due|new)/.test(x)).length, 6, "real cards first: " + o.slice(0, 6));
  assert.ok(o.slice(6, 30).every((x) => x.startsWith("extra:")), "then the top-up");
  assert.equal(o[6], "extra:l7", "the top-up starts with the one unseen longest");
  assert.equal(o[30], "limit");
  assert.equal(st.l7.due, "2026-11-05", "a top-up card is a real visit and moves its schedule");
});

test("Keep going: due cards first, then the rest as real visits, until everything is seen once today (2.12.0)", () => {
  const { now, st } = pileStore(35, 0, 3);
  const log = [];
  for (let i = 0; i < 30; i++) { const r = N.nextCard(st, log, now); log.push({ at: now.toISOString(), id: r.card.id, pile: r.pile }); st[r.card.id].due = "2026-11-05"; }
  assert.equal(N.nextCard(st, log, now).why, "limit");
  const order = [];
  for (let i = 0; i < 20; i++) {
    const r = N.nextCard(st, log, now, null, true);
    if (!r.card) { order.push(r.why); break; }
    assert.equal(r.review, false, "Keep going is never a review");
    order.push(r.pile); log.push({ at: now.toISOString(), id: r.card.id, pile: r.pile });
    st[r.card.id].due = "2026-11-05";
  }
  assert.deepEqual(order, ["due", "due", "due", "due", "due", "more", "more", "more", "done"]);
});

test("undone visits don't count toward the day (2.9.0)", () => {
  const { now, st } = pileStore(0, 0, 40);
  const log = Array.from({ length: 30 }, (_, i) => ({ at: now.toISOString(), id: "l" + i, pile: "extra", undone: i === 0 }));
  assert.ok(N.nextCard(st, log, now).card, "29 counted, so one more fits");
});

test("session position: a gap over 5 minutes starts a new session (2.9.0)", () => {
  const t0 = Date.parse("2026-11-02T09:00:00Z");
  const log = [{ at: new Date(t0).toISOString(), n: 7 }];
  assert.equal(N.sessionPos(log, t0 + 40000, 30000), 8);
  assert.equal(N.sessionPos(log, t0 + 6 * 60000 + 30000, 30000), 1);
  assert.equal(N.sessionPos([], t0, 0), 1);
});

test("waiting counts never-met thoughts not yet arrived (2.9.0)", () => {
  const { now, st } = pileStore(1, 2, 0);
  st.w = { id: "w", text: "w", created: "x", due: "2026-11-09", away: null, seen: null, visits: [] };
  assert.equal(N.waiting(st, now), 1);
});

test("the log keeps pile, position, size and class (2.9.0)", () => {
  const lg = N.logVisit([], { at: "2026-11-02T09:00:00Z", id: "a", ms: 4000, kind: "review", how: "next", pile: "extra", n: 3, size: 30, cls: "skipped" });
  assert.equal(lg[0].pile, "extra"); assert.equal(lg[0].n, 3); assert.equal(lg[0].size, 30); assert.equal(lg[0].cls, "skipped");
});

// ---- 2.10.0: telemetry ----
test("the event log keeps the newest EVENTS_MAX (2.10.0)", () => {
  const ev = [];
  for (let i = 0; i < N.EVENTS_MAX + 5; i++) N.track(ev, { t: String(i), e: "tap" });
  assert.equal(ev.length, N.EVENTS_MAX); assert.equal(ev[0].t, "5");
});
test("merging events adds only the ones not already there, in time order (2.10.0)", () => {
  const ev = [{ t: "2026-11-01T00:00:00Z", e: "tap", id: "a" }];
  const n = N.mergeEvents(ev, [{ t: "2026-11-01T00:00:00Z", e: "tap", id: "a" }, { t: "2026-10-31T00:00:00Z", e: "boot" }, { bad: 1 }]);
  assert.equal(n, 1); assert.equal(ev[0].e, "boot"); assert.equal(ev.length, 2);
});
test("the daily snapshot counts the collection without any thought text (2.10.0)", () => {
  const now = new Date("2026-11-02T09:00:00");
  const st = { a: { id: "a", text: "secret words", created: "2026-11-01T00:00:00.000Z", due: "2026-11-02", away: null, from: "import", by: "X", seen: null, visits: [] },
    b: { id: "b", text: "more", created: "2026-01-01T00:00:00.000Z", due: "2026-11-09", away: "2026-10-01", note: "n", seen: "x", visits: [{}] } };
  const s = N.snapshot(st, now);
  assert.equal(s.total, 2); assert.equal(s.away, 1); assert.equal(s.due, 1); assert.equal(s.src.import, 1); assert.equal(s.src.own, 1);
  assert.equal(s.withBy, 1); assert.equal(s.withNote, 1); assert.equal(s.added7, 1);
  assert.ok(!JSON.stringify(s).includes("secret"));
});
test("a backup's events come back on restore (2.10.0)", () => {
  const r = N.restoreFrom({}, { app: "scales", version: "2.10.0", thoughts: {}, events: [{ t: "2026-11-01T00:00:00Z", e: "boot" }, { nope: 1 }] }, new Date(), []);
  assert.ok(r.ok); assert.equal(r.events.length, 1);
});

// ---- 2.11.0: a "- Name" line names the line above, with or without quotation marks ----
test("import, each line: a dash-name line under an unquoted line becomes who said it (2.11.0)", () => {
  const r = N.parseImport("The obstacle is the way.\nWaste no more time arguing what a good man should be. Be one.\n- Marcus Aurelius\nWell done is better than well said.", "lines");
  assert.strictEqual(r.length, 3);
  assert.strictEqual(r[1].text, "Waste no more time arguing what a good man should be. Be one.");
  assert.strictEqual(r[1].by, "Marcus Aurelius");
  assert.strictEqual(r[0].by, ""); assert.strictEqual(r[2].by, "");
});
test("import, each line: a bulleted list of short thoughts stays a list (2.11.0)", () => {
  const r = N.parseImport("- Rest is part of the work.\n- Be kind\n- Say less", "lines");
  assert.deepStrictEqual(r.map((x) => x.text), ["Rest is part of the work.", "Be kind", "Say less"]);
  assert.ok(r.every((x) => !x.by));
});
test("import, each line: a quoted line with a dash-name under it still works (2.11.0)", () => {
  const r = N.parseImport("“Well done is better than well said.”\n- Benjamin Franklin", "lines");
  assert.strictEqual(r.length, 1); assert.strictEqual(r[0].text, "Well done is better than well said."); assert.strictEqual(r[0].by, "Benjamin Franklin");
});

// ---- 2.12.0: the pile comes round the whole collection ----
test("the pile goes longest-unseen first, not most skipped first (2.12.0)", () => {
  const { now, st } = pileStore(40, 0, 0);
  st.d39.seen = "2026-08-01T00:00:00.000Z"; st.d38.seen = "2026-09-01T00:00:00.000Z";
  const o = walk(st, now, 2);
  assert.deepEqual(o, ["due:d39", "due:d38"]);
});

test("at most 5 avoided cards a day, spread out, most skipped first (2.12.0)", () => {
  const { now, st } = pileStore(40, 0, 0);
  for (let i = 0; i < 12; i++) st["d" + i].skips = 1 + (i % 4);
  const o = walk(st, now, 30);
  const av = o.map((x, i) => (x.startsWith("avoid") ? i : -1)).filter((i) => i >= 0);
  assert.equal(av.length, 5, "five avoided: " + o);
  assert.equal(N.AVOID_PER_DAY, 5);
  for (let i = 1; i < av.length; i++) assert.ok(av[i] - av[i - 1] >= 3, "spread out: " + av);
  assert.equal(st[o[av[0]].split(":")[1]].skips, 4, "the first avoided is one of the most skipped");
  // the other skipped ones are not shut out: they wait their turn among the rest by how long since they were seen
  assert.ok(o.filter((x) => x.startsWith("due")).length === 25);
});

test("avoided and new share the day without crowding it (2.12.0)", () => {
  const { now, st } = pileStore(40, 5, 0);
  for (let i = 0; i < 10; i++) st["d" + i].skips = 2;
  const o = walk(st, now, 30);
  assert.equal(o.filter((x) => x.startsWith("new")).length, 5, "all five new land in today's 30: " + o);
  assert.equal(o.filter((x) => x.startsWith("avoid")).length, 5);
  assert.equal(o.filter((x) => x.startsWith("due")).length, 20);
  for (let i = 1; i < o.length; i++) assert.ok(!(o[i].startsWith("new") && o[i - 1].startsWith("new")) && !(o[i].startsWith("avoid") && o[i - 1].startsWith("avoid")), "never two of a kind in a row: " + o);
});

test("new thoughts land inside today's 30 even when far more is due (2.12.0)", () => {
  const { now, st } = pileStore(170, 5, 0);
  const o = walk(st, now, 30);
  assert.equal(o.filter((x) => x.startsWith("new")).length, 5, o.join(" "));
});

test("ties are shuffled by day: steady within a day, different the next (2.12.0)", () => {
  const { now, st } = pileStore(40, 0, 0);
  const a = walk(JSON.parse(JSON.stringify(st)), now, 10), b = walk(JSON.parse(JSON.stringify(st)), now, 10);
  assert.deepEqual(a, b, "same day, same order");
  const later = new Date(now.getTime() + 86400000);
  const c = walk(JSON.parse(JSON.stringify(st)), later, 10);
  assert.notDeepEqual(a, c, "a different day, a different order");
  assert.notDeepEqual(a.slice(0, 5), ["due:d0", "due:d1", "due:d2", "due:d3", "due:d4"], "not in the order they were added");
});

test("176 thoughts, mostly skipped: two weeks see all of them and no day repeats the last (2.12.0)", () => {
  const start = new Date("2026-11-02T12:00:00"), st = {};
  for (let i = 0; i < 176; i++) st["t" + i] = { id: "t" + i, text: "x" + i, created: new Date(start.getTime() - (176 - i) * 60000).toISOString(), due: N.dayKey(start), away: null, skips: i % 7 ? 0 : 3, thinks: 0, works: 0, seen: "2026-10-25T10:00:00.000Z", visits: [{}] };
  const log = [], ever = new Set(), days = [];
  let k = 0;
  for (let d = 0; d < 14; d++) {
    const now = new Date(start.getTime() + d * 86400000), ids = [];
    for (let i = 0; i < 30; i++) {
      const r = N.nextCard(st, log, now);
      if (!r.card) break;
      N.recordVisit(st[r.card.id], (k++ % 10) ? 8000 : 40000, false, false, now);
      log.push({ at: now.toISOString(), id: r.card.id, pile: r.pile }); ids.push(r.card.id); ever.add(r.card.id);
    }
    days.push(ids);
  }
  assert.equal(ever.size, 176);
  for (let d = 1; d < days.length; d++) assert.equal(days[d].filter((id) => days[d - 1].includes(id)).length, 0, "day " + d + " repeats yesterday");
});

// ---- 2.13.0: the library and the thought's history ----
test("ageLabel: Today, days, weeks, months, years (2.13.0)", () => {
  const n = new Date("2026-11-01T12:00:00"), ago = (d) => new Date(n.getTime() - d * 86400000).toISOString();
  assert.deepEqual([0, 1, 13, 14, 59, 60, 364, 365].map((d) => N.ageLabel(ago(d), n)), ["Today", "1d", "13d", "2w", "8w", "2mo", "12mo", "1y"]);
  assert.equal(N.ageLabel("not a date", n), "Today");
});

test("historyLine: age and how it has gone over the last 10 real visits (2.13.0)", () => {
  const n = new Date("2026-11-01T12:00:00"), ago = (d) => new Date(n.getTime() - d * 86400000).toISOString();
  const v = (k) => ({ kind: k });
  assert.equal(N.historyLine({ created: ago(0), visits: [] }, n), "Added today · not met yet");
  assert.equal(N.historyLine({ created: ago(1), visits: [v("seen")] }, n), "Added yesterday · met once, never skipped");
  assert.equal(N.historyLine({ created: ago(5), visits: [v("skipped")] }, n), "Added 5 days ago · skipped the last time");
  const many = Array.from({ length: 14 }, (_, i) => v(i < 6 ? "thought" : "skipped")).concat([v("review"), {}]);
  assert.equal(N.historyLine({ created: ago(41), visits: many }, n), "Added 41 days ago · skipped 8 of the last 10 times", "reviews and blanks don't count; only the last 10");
});

// ---- 2.14.0: the quiet line on the reading screen ----
test("nudgeLine: only when avoided or long untouched, otherwise nothing (2.14.0)", () => {
  const n = new Date("2026-11-01T12:00:00"), ago = (d) => new Date(n.getTime() - d * 86400000).toISOString(), v = (k) => ({ kind: k });
  assert.equal(N.nudgeLine({ created: ago(5), visits: [v("skipped"), v("skipped"), v("thought"), v("skipped"), v("skipped")] }, n), "Skipped 4 of the last 5 times");
  assert.equal(N.nudgeLine({ created: ago(5), visits: [v("skipped"), v("skipped"), v("skipped")] }, n), "Skipped 3 of the last 3 times");
  assert.equal(N.nudgeLine({ created: ago(5), visits: [v("skipped"), v("skipped"), v("thought")] }, n), "", "two skips is not enough");
  assert.equal(N.nudgeLine({ created: ago(5), visits: [v("skipped"), v("skipped"), v("skipped"), v("thought"), v("thought"), v("seen"), v("seen")] }, n), "", "old skips age out of the last 5");
  assert.equal(N.nudgeLine({ created: ago(90), visits: [v("seen"), v("skipped")] }, n), "Here 90 days, never sat with");
  assert.equal(N.nudgeLine({ created: ago(90), visits: [v("thought")], thinks: 1 }, n), "", "sat with it once: no line");
  assert.equal(N.nudgeLine({ created: ago(90), visits: [], works: 1 }, n), "", "worked on it: no line");
  assert.equal(N.nudgeLine({ created: ago(59), visits: [] }, n), "", "under 60 days: no line");
  assert.equal(N.nudgeLine({ created: ago(90), visits: [v("skipped"), v("skipped"), v("skipped")] }, n), "Skipped 3 of the last 3 times", "avoided wins over untouched");
  assert.equal(N.nudgeLine({ created: ago(1), visits: [v("review"), {}, {}] }, n), "", "reviews and blanks don't count");
});

// ---- 2.15.0: the library by where you stand ----
test("standing: avoiding, sitting with, seen, not met (2.15.0)", () => {
  const v = (k) => ({ kind: k, at: "2026-10-31T10:00:00.000Z" });
  assert.equal(N.standing({ seen: null, visits: [], skips: 0 }), "new");
  assert.equal(N.standing({ seen: "x", visits: [v("skipped"), v("skipped"), v("thought"), v("skipped")] }), "avoid");
  assert.equal(N.standing({ seen: "x", visits: [v("seen"), v("thought"), v("seen")] }), "sit");
  assert.equal(N.standing({ seen: "x", visits: [v("worked")] }), "sit");
  assert.equal(N.standing({ seen: "x", visits: [v("seen"), v("skipped")] }), "seen");
  assert.equal(N.standing({ seen: null, visits: [], skips: 2, thinks: 3, from: "scales-1" }), "sit", "carried in from Scales 1 with reflections");
  assert.equal(N.standing({ seen: null, visits: [], skips: 2 }), "seen", "carried in skipped only");
  assert.equal(N.standing({ seen: "x", visits: [v("thought"), v("seen"), v("seen"), v("seen"), v("seen"), v("seen")] }), "seen", "an old sitting ages out of the last 5");
});

test("libraryGroups: four groups in order, each sorted, with its fact on the right (2.15.0)", () => {
  const n = new Date("2026-11-01T12:00:00"), h = (x) => new Date(n.getTime() - x * 3600000).toISOString();
  const ts = [
    { id: "a", created: h(80), seen: h(2), visits: [{ kind: "skipped", at: h(5) }, { kind: "skipped", at: h(4) }, { kind: "skipped", at: h(2) }] },
    { id: "b", created: h(80), seen: h(2), visits: [{ kind: "skipped", at: h(9) }, { kind: "skipped", at: h(8) }, { kind: "skipped", at: h(7) }, { kind: "skipped", at: h(3) }, { kind: "seen", at: h(2) }] },
    { id: "c", created: h(80), seen: h(30), visits: [{ kind: "thought", at: h(30) }] },
    { id: "d", created: h(80), seen: h(1), visits: [{ kind: "worked", at: h(1) }] },
    { id: "e", created: h(80), seen: h(6), visits: [{ kind: "seen", at: h(6) }] },
    { id: "f", created: h(10), due: "2026-11-03", seen: null, visits: [], skips: 0 },
    { id: "g", created: h(20), due: "2026-11-01", seen: null, visits: [], skips: 0 }
  ];
  const g = N.libraryGroups(ts, n);
  assert.deepEqual(g.map((x) => x.key), ["avoid", "sit", "seen", "new"]);
  assert.deepEqual(g[0].items.map((x) => x.t.id + ":" + x.meta), ["b:4 of 5", "a:3 of 3"], "most skipped first");
  assert.deepEqual(g[1].items.map((x) => x.t.id + ":" + x.meta), ["d:1h", "c:1d"], "most recently sat with first");
  assert.deepEqual(g[2].items.map((x) => x.t.id + ":" + x.meta), ["e:6h"]);
  assert.deepEqual(g[3].items.map((x) => x.t.id + ":" + x.meta), ["g:Today", "f:Tue"], "next to arrive first");
  assert.equal(N.libraryGroups([], n).every((x) => x.items.length === 0), true, "empty groups are kept");
});

test("justSeen: the last five shown, newest first, each once, undone left out (2.15.0)", () => {
  const n = new Date("2026-11-01T12:00:00"), m = (x) => new Date(n.getTime() - x * 60000).toISOString();
  const store = {}; "abcdefg".split("").forEach((k) => { store[k] = { id: k, text: k }; });
  const log = [{ id: "a", at: m(90) }, { id: "b", at: m(50) }, { id: "c", at: m(40) }, { id: "zz", at: m(35) }, { id: "d", at: m(30) }, { id: "b", at: m(20) }, { id: "e", at: m(10), undone: true }, { id: "f", at: m(5) }, { id: "g", at: m(0.5) }];
  assert.deepEqual(N.justSeen(store, log, n, 5).map((x) => x.t.id + ":" + x.meta), ["g:now", "f:5m", "b:20m", "d:30m", "c:40m"]);
});

test("insights voices: 'After' is dropped from a name, and a voice needs a fifth of its visits (2.18.0)", () => {
  const n = new Date("2026-11-20T12:00:00"), st = { a: { id: "a", text: "A", by: "After Carl Jung" }, b: { id: "b", text: "B", by: "Benjamin Franklin" } };
  const lg = (id, k, i) => ({ id, kind: k, at: new Date(n.getTime() - i * 3600000).toISOString() });
  const log = [0, 1, 2, 3, 4].map((i) => lg("a", i < 2 ? "thought" : "seen", i)).concat([0, 1, 2, 3, 4].map((i) => lg("b", "skipped", i + 5)));
  assert.deepEqual(N.insights(st, log, n).voices, ["You stay with Carl Jung most: 40% of visits.", "You move fastest past Benjamin Franklin."]);
  const low = [0, 1, 2, 3, 4].map((i) => lg("a", i < 1 ? "thought" : "seen", i)).concat([0, 1, 2, 3, 4, 5].map((i) => lg("b", "skipped", i + 5)));
  low.push(lg("a", "seen", 20));
  assert.deepEqual(N.insights(st, low, n).voices, [], "under a fifth: not shown");
});

test("argue with it: thoughts that protect someone are never argued with (2.24.0)", () => {
  for (const t of ["I'm worth staying for.", "Stay sober, one day at a time.", "I relapsed but I keep going", "No self-harm tonight", "Call Sam before I hurt myself"])
    assert.equal(N.protectedThought(t), true, t);
  for (const t of ["Remember that you will die.", "End my day with a walk", "Decide to do what you should, then do it.", "People are not disturbed by things"])
    assert.equal(N.protectedThought(t), false, t);
  assert.match(N.argRequest("x").instructions, /SKIP/);
  assert.deepEqual(N.parseArg("SKIP"), { skip: true });
  assert.deepEqual(N.parseArg("**Skip**"), { skip: true });
  assert.equal(N.parseArg("AGAINST: Skipping rest wears people down over time. ASSUMES: Rest is optional").skip, undefined);
  assert.equal(N.argFor({ text: "a", arg: { skip: true, text: "a" } }), null);
});

test("the starter lines and sets are never caught by the protective check (2.24.0)", () => {
  const S = JSON.parse(read("content/sets.json"));
  const sets = S.sets || S;
  for (const s of Object.values(sets)) for (const l of (s.lines || s.items || [])) assert.equal(N.protectedThought(l.text), false, l.id);
});

test("Tensions 2.29.0: no questions, long thoughts or protective ones; batches of 12 that lean on themes; a second look", () => {
  const mk = (id, text) => ({ id, text, away: null });
  const pool = N.tensionPool([
    mk("q", "What would make today count?"), mk("q2", "Who am I when no one is watching?”"),
    mk("long", "x ".repeat(200)), mk("p", "I've stayed sober 90 days."), mk("ok", "Speak your mind."), { id: "aw", text: "Rest.", away: "2026-01-01" }]);
  assert.deepEqual(pool.map((t) => t.id), ["ok"]);
  const many = Array.from({ length: 60 }, (_, i) => mk("t" + i, "Thought number " + i + "."));
  const plain = N.tensionBatches(many, "2026-11-03");
  assert.equal(plain.length, 5); assert.ok(plain.every((b) => b.length <= 12 && b.length >= 4 && !b.themed));
  const tags = {}; many.forEach((t, i) => { tags[t.id] = i < 30 ? "Work" : "Family"; });
  const tb = N.tensionBatches(many, "2026-11-03", tags);
  assert.equal(tb.length, 6); assert.equal(tb.filter((b) => b.themed).length, 4);
  assert.ok(tb.filter((b) => b.themed).every((b) => new Set(b.map((t) => tags[t.id])).size === 1), "a themed batch stays inside one theme");
  assert.ok(tb.filter((b) => !b.themed).some((b) => new Set(b.map((t) => tags[t.id])).size > 1), "a mixed batch crosses themes");
  const r = N.tensionRequest(many.slice(0, 5), [["Avoid extremes.", "Be a man."]]);
  assert.match(r.instructions, /this person said so\): "Avoid extremes\." \/ "Be a man\."\nGive at most 1 pair/);
  assert.match(r.instructions, /A says \.\.\. but B says/); assert.match(r.prompt, /^1\. Thought number 0\./);
  assert.equal(N.parseTensions("1 | 2 | A says x but B says y\n3 | 4 | more", many.slice(0, 5)).length, 1, "one pair a batch");
  for (const yes of ["C", "C.", "Answer: C", "(C) they pull apart"]) assert.equal(N.checkSaysTension(yes), true, yes);
  for (const no of ["A", "B", "B: different", "", "Can't say", "NONE"]) assert.equal(N.checkSaysTension(no), false, no);
  assert.match(N.tensionCheck(mk("a", "Rest."), mk("b", "Work."))[ "prompt"], /^1\. Rest\.\n2\. Work\.$/);
});

test("The day's insight (2.29.0): a true sentence chosen by the day, or nothing", () => {
  assert.equal(N.insightLine({ turning: [], livedCount: 0, rewrites: [], avoiding: [], when: null, voiceTop: [] }, "2026-11-03"), null);
  const d = { turning: [], livedCount: 16, rewrites: [], avoiding: [1, 2], when: null, voiceTop: [{ who: "Benjamin Franklin", pct: 20 }] };
  const seen = new Set();
  for (let i = 1; i <= 28; i++) { const L = N.insightLine(d, "2026-11-" + String(i).padStart(2, "0")); seen.add(L.lead + (L.n == null ? "" : L.n) + L.tail); }
  assert.deepEqual([...seen].sort(), ["2 thoughts you've skipped often lately.", "Benjamin Franklin holds you longest.", "You put away 16 thoughts in the last 30 days."]);
  assert.equal(N.insightLine({ livedCount: 1 }, "x").tail, " thought in the last 30 days.");
  assert.equal(N.insightLine(d, "2026-11-03").lead, N.insightLine(d, "2026-11-03").lead, "the same all day");
});

test("Argue with it 2.31.0: what it would let you off, the case for, and both in the backup", () => {
  const a = N.parseArg("AGAINST: Discomfort today doesn't promise a better tomorrow at all.\nASSUMES: that pleasure is wasted.\nFREE: Keep the evening scroll and skip the early night.");
  assert.equal(a.free, "keep the evening scroll and skip the early night");
  assert.equal(N.parseArg("AGAINST: Discomfort today doesn't promise a better tomorrow at all.\nASSUMES: that pleasure is wasted.").free, undefined, "older answers have no FREE line");
  assert.deepEqual(N.parseFor("FOR: Small choices compound; an evening traded is cheap."), { pro: "Small choices compound; an evening traded is cheap." });
  assert.deepEqual(N.parseFor("SKIP"), { skip: true }); assert.doesNotMatch(N.argForRequest("x", "").instructions, /SKIP|argu/i, "2.31.1: no SKIP rule, no arguing words");
  assert.match(N.argForRequest("Rest is work.", "").instructions, /what the thought gets right/);
  const pro = { pro: "Small choices compound over time, quietly." };
  const t = { id: "x", text: "Rest is work.", arg: Object.assign({ text: "Rest is work.", at: "2026-11-03T00:00:00Z" }, a), pro: { text: "Rest is work.", pro: pro.pro, at: "2026-11-03T00:00:00Z" } };
  const r = N.restoreFrom({}, { app: "scales", version: "2.31.0", thoughts: { x: t } }, new Date("2026-11-03T12:00:00Z"), []);
  assert.equal(r.added, 1);
});

test("Every argument is kept: rewording moves the old one to argsWas (2.32.1)", () => {
  const t = { id: "x", text: "Two", arg: { text: "One", against: "Old case against, long enough.", assumes: "Old.", free: "rest", at: "a" }, pro: { text: "One", pro: "Old case for.", at: "a" } };
  N.keepArg(t, { text: "Two", against: "New case against, long enough.", assumes: "New.", at: "b" });
  assert.equal(t.arg.text, "Two"); assert.equal(t.argsWas.length, 1);
  assert.deepEqual(t.argsWas[0], { text: "One", against: "Old case against, long enough.", assumes: "Old.", at: "a", free: "rest", pro: "Old case for." });
  N.keepArg(t, { text: "Two", against: "Again, same words.", assumes: "Same.", at: "c" });
  assert.equal(t.argsWas.length, 1, "a new argument for the same words doesn't stack");
  assert.deepEqual(N.earlierArgs(t).map((x) => x.text), ["One"]);
  for (let i = 0; i < 12; i++) { t.text = "W" + i; N.keepArg(t, { text: "W" + i, against: "Case " + i + " long enough here.", assumes: "A.", at: "d" }); }
  assert.equal(t.argsWas.length, 8, "at most 8 kept");
  const r = {}; N.restoreFrom(r, { app: "scales", version: "2.32.1", thoughts: { x: t } }, new Date(), []);
  assert.equal(r.x.argsWas.length, 8, "backups keep them");
});

test("Keep going keeps the 5-day promise: thoughts skipped lately wait until nothing else is left (2.33.0)", () => {
  const now = at(2026, 11, 9, 9), today = N.dayKey(now), st = {};
  // One thought skipped yesterday (due in 4 days), two not due and not skipped.
  const mk = (id, kind, due) => { const t = N.make(id, at(2026, 10, 1)); t.id = id; t.due = due; t.seen = at(2026, 11, 8).toISOString(); t.visits = [{ at: t.seen, kind, ms: kind === "skipped" ? 4000 : 40000 }]; st[id] = t; };
  mk("skipped", "skipped", N.addDays(today, 4));
  mk("a", "thought", N.addDays(today, 3));
  mk("b", "thought", N.addDays(today, 6));
  const log = [], order = [];
  for (let i = 0; i < 3; i++) {
    const r = N.nextCard(st, log, now, null, true);
    order.push(r.card.id);
    log.push({ at: now.toISOString(), id: r.card.id, kind: "seen", pile: r.pile });
  }
  assert.deepEqual(order.slice(0, 2).sort(), ["a", "b"], "the two not skipped come first");
  assert.equal(order[2], "skipped", "the skipped one only once nothing else is left");
});

// ---------- Scales Full (2.36.0) ----------
test("Scales Full: 14 days from the first download, then locked; owned always open; a missing answer never locks", () => {
  const now = new Date("2026-12-10T12:00:00Z"), since = (d) => new Date(now.getTime() - d * 86400000).toISOString();
  assert.equal(N.FULL_TRIAL_DAYS, 14);
  assert.equal(N.FULL_PRICE, "$6.99");
  assert.deepEqual(N.fullState({ owned: true, since: since(90) }, now), { state: "owned", daysLeft: null });
  assert.deepEqual(N.fullState({ owned: false, since: since(0.1) }, now), { state: "trial", daysLeft: 14 });
  assert.deepEqual(N.fullState({ owned: false, since: since(13.5) }, now), { state: "trial", daysLeft: 1 });
  assert.deepEqual(N.fullState({ owned: false, since: since(14.1) }, now), { state: "locked", daysLeft: 0 });
  assert.equal(N.fullState({ owned: false, since: since(-3) }, now).state, "trial", "a clock set back is the trial, not locked");
  for (const bad of [null, undefined, {}, { owned: false }, { since: "not a date" }, "x"]) assert.equal(N.fullState(bad, now).state, "unknown");
  assert.equal(N.fullOpen(N.fullState(null, now)), true);
  assert.equal(N.fullOpen(N.fullState({ since: since(30) }, now)), false);
  assert.equal(N.fullOpen(N.fullState({ owned: true }, now)), true);
  assert.equal(N.fullLine({ state: "trial", daysLeft: 1 }), "Trial: last day");
  assert.equal(N.fullLine({ state: "trial", daysLeft: 9 }), "Trial: 9 days left");
  assert.equal(N.fullLine({ state: "locked" }), "Trial ended");
  assert.equal(N.fullLine({ state: "owned" }), "Yours for good");
  assert.equal(N.fullLine({ state: "unknown" }), "");
});

test("Scales Full: the page and the app speak the same messages and the same product", () => {
  const page = read("index.html"), shell = read("ios/App/WebViewController.swift"), store = read("ios/App/FullStore.swift");
  for (const m of ["full", "fullBuy", "fullRestore"]) {
    assert.ok(page.includes('type: "' + m + '"'), "the page sends " + m);
    assert.ok(shell.includes('case "' + m + '"'), "the app answers " + m);
  }
  assert.ok(page.includes("window.scalesFull") && shell.includes('"scalesFull"'), "the app calls scalesFull");
  assert.ok(/productID = "com\.grahamdeno\.scales\.full"/.test(store), "one product: com.grahamdeno.scales.full");
  assert.ok(/ios\/StoreKit|Scales\.storekit/.test(read("ios/project.yml")), "the simulator scheme uses the StoreKit file");
  assert.ok(fs.existsSync(path.join(root, "ios/Scales.storekit")), "the StoreKit test file exists");
  const sk = JSON.parse(read("ios/Scales.storekit")), p = sk.products[0];
  assert.equal(p.productID, "com.grahamdeno.scales.full"); assert.equal(p.type, "NonConsumable"); assert.equal(p.displayPrice, "6.99"); assert.equal(p.familyShareable, false);
});

test("Scales Full: only new work is gated; what is made stays readable", () => {
  const page = read("index.html");
  assert.ok(/function findTensions\(\) \{[^]*?!fullOk\(\)/.test(page), "Tensions are not found when locked");
  assert.ok(/async function aiRun\(\) \{[^]*?!fullOk\(\)/.test(page) && /async function aiWeek\(\) \{[^]*?!fullOk\(\)/.test(page), "themes and the week are gated");
  assert.ok(/!fullOk\(\) && !curArg\(\)/.test(page), "a kept argument opens even when locked");
  assert.ok(!/fullOk\(\)[^;]*renderLib|fullOk\(\)[^;]*delete store/.test(page), "the library and thoughts are never gated");
});

test("breatheMode: Breathing words reads old stored values safely (2.38.0)", () => {
  assert.equal(N.breatheMode(false), "off", "an old off stays Off");
  assert.equal(N.breatheMode(true), "gentle", "an old on becomes Gentle");
  assert.equal(N.breatheMode(undefined), "gentle", "nothing stored is Gentle, as before");
  assert.equal(N.breatheMode(null), "gentle");
  assert.equal(N.breatheMode("off"), "off");
  assert.equal(N.breatheMode("gentle"), "gentle");
  assert.equal(N.breatheMode("box"), "box");
  assert.equal(N.breatheMode("anything else"), "gentle", "an unknown value never turns the words off or on box");
});

test("the visit carries breath: 1 only when box breathing played a full in-breath (2.38.0)", () => {
  const now = at(2026, 11, 23), t = N.make("Rest is part of the work.", now);
  N.recordVisit(t, 31000, false, false, now);
  N.recordVisit(t, 31000, false, false, now, false);
  N.recordVisit(t, 31000, false, false, now, true);
  assert.equal(t.visits[0].breath, undefined, "no flag when the argument is missing");
  assert.equal(t.visits[1].breath, undefined, "no flag when it is false");
  assert.equal(t.visits[2].breath, 1, "breath: 1 when it is true");
  assert.deepEqual(Object.keys(t.visits[2]).sort(), ["at", "breath", "kind", "ms"]);
  const t2 = N.make("x", now), t3 = N.make("x", now);
  N.recordVisit(t2, 31000, false, false, now); N.recordVisit(t3, 31000, false, false, now, true);
  assert.equal(t2.due, t3.due, "breathing never changes the schedule");
  assert.equal(t2.thinks, t3.thinks);
  const log = [];
  N.logVisit(log, { at: "a", id: "a", ms: 1000, kind: "thought", how: "next", breath: true });
  N.logVisit(log, { at: "b", id: "b", ms: 1000, kind: "thought", how: "next" });
  assert.equal(log[0].breath, 1, "the log carries it for the evaluation");
  assert.equal(log[1].breath, undefined);
});

test("the page and the iPhone app agree on the breath styles and Reduce Motion (2.38.0)", () => {
  const nx = read("index.html"), swift = read("ios/App/Haptics.swift");
  assert.match(nx, /var BOX_SCALE = 0\.018/, "the size is one constant");
  assert.match(nx, /haptic\("breathIn"\)/); assert.match(nx, /haptic\("breathOut"\)/); assert.match(nx, /haptic\("breathStop"\)/);
  assert.match(nx, /if \(!reduceMotion\(\)\) w\.classList\.add\("big"\); haptic\("breathIn"\)/, "Reduce Motion drops the scale, not the haptic");
  assert.match(swift, /intensity|hapticIntensityControl/);
  assert.match(swift, /static let low = 0\.15/); assert.match(swift, /static let high = 0\.6/); assert.match(swift, /static let sharpness = 0\.15/);
  assert.match(swift, /static let seconds = 4\.0/);
  assert.match(swift, /breathPlayer/, "a reference to the player is kept, so breathStop can end it");
});

test("evaluate.js reports box breathing visits apart (2.38.0)", () => {
  const fs = require("fs"), os = require("os"), path = require("path"), { execFileSync } = require("child_process");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scales-eval-")), f = path.join(dir, "backup.json");
  const v = (i, ms, breath) => Object.assign({ at: "2026-11-24T1" + (i % 10) + ":00:00Z", id: "t" + i, ms: ms, worked: false, idle: false, kind: ms >= 30000 ? "thought" : ms <= 20000 ? "skipped" : "seen", how: "next", len: 40 }, breath ? { breath: 1 } : {});
  fs.writeFileSync(f, JSON.stringify({ app: "scales", version: "2.38.0", exported_at: "2026-11-26T00:00:00Z", thoughts: {}, events: [], visits: [v(1, 45000, true), v(2, 50000, true), v(3, 8000, false), v(4, 31000, false), v(5, 12000, false)] }));
  const out = execFileSync(process.execPath, [path.join(__dirname, "..", "scripts", "evaluate.js"), f], { encoding: "utf8" });
  assert.match(out, /1b\. Box breathing/);
  assert.match(out, /box breathing visits\s+2\b/);
  assert.match(out, /other real visits\s+3\b/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("put away plays one custom haptic and the other moments are unchanged (2.38.0)", () => {
  const nx = read("index.html"), swift = read("ios/App/Haptics.swift");
  assert.match(nx, /putAway: \[\[0, "putaway"\]\]/, "BUZZ.putAway is one putaway style");
  assert.match(nx, /keep: \[\[0, "signature"\]\]/); assert.match(nx, /bringBack: \[\[0, "medium"\], \[130, "success"\]\]/);
  assert.match(nx, /undo: \[\[0, "medium"\]\]/); assert.match(nx, /remove: \[\[0, "thud"\], \[150, "thud"\]\]/, "remove is untouched");
  assert.match(swift, /case "putaway":\s*\n\s*if !run\(putAway\(\)\) \{ UIImpactFeedbackGenerator\(style: \.heavy\)\.impactOccurred\(\) \}/, "heavy tap without Core Haptics");
  // every number in one place, the starting values from the handoff
  for (const [k, v] of [["liftEnd: TimeInterval", "0.18"], ["liftFrom: Float", "0.2"], ["liftTo: Float", "0.5"], ["liftSharpness: Float", "0.3"], ["landAt: TimeInterval", "0.26"],
    ["landIntensity: Float", "0.9"], ["landSharpness: Float", "0.15"], ["fadeStart: TimeInterval", "0.27"], ["fadeEnd: TimeInterval", "0.6"], ["fadeFrom: Float", "0.35"], ["fadeSharpness: Float", "0.1"]])
    assert.match(swift, new RegExp("static let " + k + " = " + v.replace(".", "\\.") + "\\b"), k + " = " + v);
  const body = swift.slice(swift.indexOf("private func putAway()"), swift.indexOf("/// Every number for box breathing"));
  assert.ok(!/value: 0\.\d/.test(body.replace(/value: 0\.0\)/, "")), "no tuning number is written inside the pattern");
});

test("Share Sheet import: addInbox adds, skips a duplicate id, and says what is done (2.38.0)", () => {
  const now = at(2026, 12, 2), store = {}, seen = [];
  const items = [
    { id: "a", text: "  Begin before you are ready.  ", source: "A book", at: "2026-12-01T10:00:00.000Z" },
    { id: "b", text: "Speak only what may be heard twice.", source: "", at: "2026-12-01T11:00:00.000Z" },
    { id: "c", text: "   ", source: "https://example.com/x", at: "2026-12-01T12:00:00.000Z" },
    { id: "a", text: "A repeat in the same delivery", source: "", at: "2026-12-01T13:00:00.000Z" },
    { text: "no id", source: "" }, null, 5,
  ];
  const r = N.addInbox(store, seen, items, now);
  assert.equal(r.added.length, 2, "two thoughts added: a and b");
  assert.deepEqual(r.done, ["a", "b", "c"], "every id handled is reported done, an empty-text one too, none twice");
  const ts = N.list(store);
  const a = ts.find((t) => t.text === "Begin before you are ready.");
  assert.ok(a, "the text is trimmed, like Write");
  assert.equal(a.by, "A book", "the source goes on the Who said it line");
  assert.equal(a.created, "2026-12-01T10:00:00.000Z", "it keeps the time it was shared");
  assert.equal(ts.length, 2, "nothing is added for an empty text or a repeated id");
  assert.deepEqual(r.seen, ["a", "b", "c"]);
  // the same delivery again (a crash before the app removed the entries): nothing twice
  const r2 = N.addInbox(store, r.seen, items.slice(0, 3), now);
  assert.equal(r2.added.length, 0, "an id already added is skipped");
  assert.deepEqual(r2.done, ["a", "b", "c"], "it still says done, so the app can remove them");
  assert.equal(N.list(store).length, 2);
  // a new id after a thought was deleted is a new item; the old id still is not added again
  delete store[a.id];
  assert.equal(N.addInbox(store, r2.seen, [items[0]], now).added.length, 0, "a deleted thought is not brought back by an old id");
  assert.equal(N.addInbox({}, [], "not a list", now).done.length, 0, "no list, no harm");
});

test("addInbox keeps Write's limits and makes the first thought due today (2.38.0)", () => {
  const now = at(2026, 12, 2), store = {};
  const long = "x".repeat(2000), src = "s".repeat(500);
  const r = N.addInbox(store, [], [{ id: "L", text: long, source: src, at: "2026-12-02T01:00:00.000Z" }], now);
  const t = store[r.added[0]];
  assert.equal(t.text.length, N.INBOX_TEXT_MAX, "text is cut to 1500, as Write");
  assert.equal(t.by.length, 200, "the source is cut to 200, as the byline");
  assert.equal(t.due, N.dayKey(now), "the very first thought is due today, as Write");
  const r2 = N.addInbox(store, [], [{ id: "M", text: "Second", source: "", at: "2026-12-02T02:00:00.000Z" }], now);
  assert.equal(store[r2.added[0]].due, N.addDays(N.dayKey(now), 1), "later ones come back tomorrow, as Write");
  const future = N.addInbox(store, [], [{ id: "F", text: "From the future", source: "", at: "2030-01-01T00:00:00.000Z" }], now);
  assert.equal(store[future.added[0]].created, now.toISOString(), "a time in the future is not trusted");
  const many = N.addInbox({}, Array.from({ length: 300 }, (_, i) => "old" + i), [{ id: "n", text: "x", at: "" }], now);
  assert.equal(many.seen.length, 200, "the list of added ids stays bounded");
  assert.equal(many.seen[many.seen.length - 1], "n");
});

test("the page answers inboxDone only after saving, and the app removes only those ids (2.38.0)", () => {
  const nx = read("index.html"), shell = read("ios/App/WebViewController.swift"), scene = read("ios/App/ScalesApp.swift");
  const f = nx.slice(nx.indexOf("window.scalesInbox = function"), nx.indexOf("if (NATIVE) {", nx.indexOf("window.scalesInbox = function")));
  const iStore = f.indexOf("lsSet(KEY, store)"), iSeen = f.indexOf("ui.inboxSeen = r.seen"), iDone = f.indexOf('post({ type: "inboxDone", ids: r.done })');
  assert.ok(iStore > 0 && iStore < iSeen && iSeen < iDone, "order: store saved, then seen ids, then inboxDone");
  assert.match(f, /if \(!lsSet\(KEY, store\)\) \{[\s\S]*delete store\[id\][\s\S]*saveWarn\(\); return;/, "a failed save takes the thoughts back out, warns, and sends nothing");
  assert.ok(!f.includes("scalesStoreFlush"), "the page does not call a flush; the app flushes the store itself");
  const kase = shell.slice(shell.indexOf('case "inboxDone":'), shell.indexOf('case "haptic":'));
  assert.ok(kase.indexOf("store.flush()") > 0 && kase.indexOf("store.flush()") < kase.indexOf("Inbox.remove(ids: ids)"), "the app writes the store to disk before it removes inbox entries");
  assert.ok(nx.indexOf("window.scalesInbox = function") < nx.indexOf('post({ type: "ready" })'), "the entry point exists before the page says ready");
  assert.match(shell, /case "inboxDone":[\s\S]*Inbox\.remove\(ids: ids\)/, "the app removes by id, after the message");
  assert.ok(!/Inbox\.remove\(/.test(shell.replace(/case "inboxDone":[\s\S]*?Inbox\.remove\(ids: ids\)/, "")), "removal happens nowhere else");
  assert.match(shell, /func deliverInbox\(\) \{\s*guard ready else \{ return \}/, "nothing is delivered before the page is up");
  assert.match(shell, /sendIcon\(\); sendA11y\(\)\s*\n\s*deliverInbox\(\)/, "ready delivers what is waiting (launch)");
  assert.match(scene, /func becameActive\(\)[\s\S]*controller\.deliverInbox\(\)/, "each return to the foreground delivers it");
});

test("Share Sheet extension: target, identifiers, entitlements and privacy (2.38.0)", () => {
  const y = read("ios/project.yml"), wf = read(".github/workflows/ios.yml");
  assert.match(y, /ScalesShare:\s*\n\s*type: app-extension/, "a second target, an app extension");
  assert.match(y, /PRODUCT_BUNDLE_IDENTIFIER: com\.grahamdeno\.scales\.share/, "the registered extension ID");
  assert.match(y, /dependencies:\s*\n[^\n]*\n?\s*- target: ScalesShare/, "embedded in Scales");
  assert.equal((y.match(/com\.apple\.security\.application-groups: \[group\.com\.grahamdeno\.scales\]/g) || []).length, 2, "the App Group is in both entitlements, full string");
  assert.match(y, /com\.apple\.developer\.icloud-container-identifiers: \[iCloud\.com\.grahamdeno\.scales\]/, "iCloud is unchanged");
  assert.match(y, /com\.apple\.developer\.ubiquity-container-identifiers: \[iCloud\.com\.grahamdeno\.scales\]/);
  assert.match(y, /NSExtensionPointIdentifier: com\.apple\.share-services/);
  assert.match(y, /NSExtensionActivationSupportsText: true/); assert.match(y, /NSExtensionActivationSupportsWebURLWithMaxCount: 1/);
  assert.ok(!/NSExtensionActivationSupports(Image|Movie|File|Attachments)/.test(y), "text and one link only: no images or files");
  assert.match(y, /CFBundleVersion: \$\(CURRENT_PROJECT_VERSION\)/);
  assert.ok(!/store\.kit|StoreKit|com\.apple\.developer\.in-app/i.test(read("ios/Share/ShareViewController.swift") + read("ios/Share/InboxFile.swift")), "the extension doesn't use StoreKit");
  // nothing leaves the phone
  const code = read("ios/Share/ShareViewController.swift") + read("ios/Share/InboxFile.swift");
  assert.ok(!/URLSession|NWConnection|NWPath|CFNetwork|WKWebView|http:\/\/|https:\/\/|URLRequest|sendMessage|analytics/i.test(code), "no network code in the extension");
  assert.match(code, /static let group = "group\.com\.grahamdeno\.scales"/);
  assert.match(code, /options: \.atomic/, "the inbox file is written atomically");
  const pm = read("ios/Share/PrivacyInfo.xcprivacy");
  assert.match(pm, /NSPrivacyTracking<\/key>\s*<false\/>/); assert.match(pm, /NSPrivacyCollectedDataTypes<\/key>\s*<array\/>/); assert.match(pm, /NSPrivacyAccessedAPITypes<\/key>\s*<array\/>/);
  const sheet = read("ios/Share/ShareViewController.swift");
  for (const w of ['"Cancel"', '"Keep"', '"Source (optional)"', "greaterThanOrEqualToConstant: 44", "adjustsFontForContentSizeCategory = true", "keepButton.isEnabled", "Inbox.textMax"]) assert.ok(sheet.includes(w), "sheet: " + w);
  // the workflow signs the extension with its own entitlements, then the app, and checks both in the signed export
  assert.ok(wf.indexOf("Share/ScalesShare.entitlements") > 0 && wf.indexOf("Share/ScalesShare.entitlements") < wf.indexOf("--entitlements App/Scales.entitlements"), "extension signed first");
  assert.match(wf, /PlugIns\/ScalesShare\.appex"; do/); assert.match(wf, /group\.com\.grahamdeno\.scales/);
  assert.match(wf, /Share extension target built and embedded/);
  assert.ok(!/on:\s*\n\s*push:\s*\n\s*branches: \[[^\]]*share-import/.test(wf), "the workflow's triggers are unchanged");
});

test("argue: questions argue their premise and SKIP is named narrowly (2.39.0)", () => {
  const r = N.argRequest("Which of my habits would I choose again if I were starting today?", "");
  assert.match(r.instructions, /If the thought is a question, argue against what the question takes for granted/);
  assert.match(r.instructions, /Only if the thought is plainly about staying alive or safe/);
  assert.match(r.instructions, /habits, work, ambition, discipline, success, failure, relationships, regret or hard feelings in general are not in that group/);
  assert.equal(N.protectedThought("Which of my habits would I choose again if I were starting today?"), false);
  assert.equal(N.protectedThought("I want to stay sober"), true);
  const html = read("index.html");
  assert.match(html, /if \(a && a\.skip\) \{\s*if \(apOpen\(\)\) \$\("argBack"\)\.click\(\); showSafe\(\);/, "only the model's SKIP shows the safety note");
  assert.match(html, /guardrail\|unsafe\|sensitive\/i\.test\(String\(res\.err\)\)\) \{\s*apSet\("apAgainst", "Couldn't argue with this one just now\.", true\)/, "a refusal is a plain miss");
});

test("thought card: layout fits the space, shrinks long thoughts and never runs past the footer (2.39.0)", () => {
  const m = (t, px) => t.length * px * 0.55;
  const short = N.cardLayout("Rest is part of the work.", "", "square", m);
  assert.equal(short.px, N.CARD_SIZES.square.max);
  const mid = N.cardLayout("People are not disturbed by things, but by the views they take of them.", "Epictetus", "square", m);
  assert.ok(mid.lines.join(" ") === "People are not disturbed by things, but by the views they take of them.");
  const S = N.CARD_SIZES.square, room = S.h - S.top - S.foot - 84 - 40;
  assert.ok(mid.lines.length * mid.lh <= room);
  const long = N.cardLayout("word ".repeat(400), "", "square", m);
  assert.equal(long.px, S.min);
  assert.ok(long.lines.length * long.lh <= S.h - S.top - S.foot - 40 && /\u2026$/.test(long.lines[long.lines.length - 1]), "cut with an ellipsis");
  assert.equal(N.cardLayout("x", "", "nonsense", m).size, "square");
  assert.equal(N.cardLook("stone"), "stone"); assert.equal(N.cardLook(null), "pistachio");
  assert.deepEqual(Object.keys(N.CARD_LOOKS), ["pistachio", "plum", "stone"]);
  assert.equal(N.CARD_SIZES.story.w, 1080); assert.equal(N.CARD_SIZES.story.h, 1920);
});

test("thought card: the iPhone app shares and saves the picture, with the Photos reason (2.39.0)", () => {
  const swift = read("ios/App/WebViewController.swift"), yml = read("ios/project.yml");
  assert.match(swift, /case "shareImage":\s*if let image = Self\.cardImage\(body\["png"\]\) \{ shareCard\(image\) \}/);
  assert.match(swift, /UIActivityViewController\(activityItems: \[image\]/);
  assert.match(swift, /UIImageWriteToSavedPhotosAlbum\(image, self, #selector\(cardSaved/);
  assert.match(swift, /window\.scalesImageSaved && window\.scalesImageSaved\(\{ ok: \\\(error == nil\) \}\)/);
  assert.match(yml, /NSPhotoLibraryAddUsageDescription: Scales saves the thought card you made to your photos\./);
  assert.ok(!/NSPhotoLibraryUsageDescription/.test(yml), "add-only: Scales never reads Photos");
});

test("keyboard: the app reports its height and keeps its own scroll at the top; the page makes room (2.39.0)", () => {
  const swift = read("ios/App/WebViewController.swift"), html = read("index.html");
  assert.match(swift, /keyboardWillChangeFrameNotification/);
  assert.match(swift, /keyboardWillHideNotification[^\n]*sendKeyboard\(0\)/);
  assert.match(swift, /window\.scalesKeyboard && window\.scalesKeyboard\(/);
  assert.match(swift, /web\.scrollView\.observe\(\\\.contentOffset/);
  assert.match(html, /window\.scalesKeyboard = setKeyboard;/);
  assert.match(html, /\.kb \.sheetform \{ bottom: calc\(var\(--kb\) \+ 72px\); \}/);
  assert.match(html, /\.kb \.formfoot \{ bottom: calc\(var\(--kb\) \+ 8px\);/);
  assert.match(html, /\.kb \.sheetform textarea\.big \{ max-height: calc\(100% - 16px\); overflow-y: auto; \}/);
  assert.match(html, /\.kb #libList \{ padding-bottom: calc\(var\(--kb\) \+ 24px\); \}/);
  assert.match(html, /\.kb #lib header:focus-within #libIns \{ display: none; \}/);
});

test("markdown export: thought, attribution, note, links and kept argument, human-readable", () => {
  const store = {
    a: { id: "a", text: "Rest is part of the work.", by: "", note: "Tried this on Monday.", created: "2026-01-01T00:00:00.000Z", grewFrom: "b", arg: { text: "Rest is part of the work.", against: "Rest can become avoidance.", assumes: "Rest is always earned.", at: "2026-01-02T00:00:00.000Z" }, pro: { text: "Rest is part of the work.", pro: "Without rest the work frays.", at: "2026-01-02T00:00:00.000Z" } },
    b: { id: "b", text: "Do the hardest thing first.", by: "A teacher", note: "", created: "2026-01-03T00:00:00.000Z", ledTo: "a", away: "2026-01-04T00:00:00.000Z" }
  };
  const md = N.markdownExport(store);
  assert.match(md, /^# Scales\n/);
  assert.match(md, /Rest is part of the work\./);
  assert.match(md, /Tried this on Monday\./);
  assert.match(md, /\*A teacher\*/);
  assert.match(md, /Grew from: Do the hardest thing first\./);
  assert.match(md, /Led to: Rest is part of the work\./);
  assert.match(md, /Against it: Rest can become avoidance\./);
  assert.match(md, /For it: Without rest the work frays\./);
  assert.match(md, /_Put away_/);
  // 2.39.1: each thought once (no repeating heading), thoughts apart by a rule, Markdown-looking lines escaped.
  assert.equal((md.match(/Rest is part of the work\./g) || []).length, 2, "the thought, and once as Led to");
  assert.doesNotMatch(md, /^## /m);
  assert.match(md, /\n\n---\n\n/);
  const esc = N.markdownExport({ x: { id: "x", text: "# not a heading\n- not a list\n3. not numbered\n#tag stays", created: "1" } });
  assert.match(esc, /\\# not a heading\n\\- not a list\n3\\\. not numbered\n#tag stays/);
  const html = read("index.html");
  assert.match(html, /id="setMarkdown"/); assert.match(html, /Copy Markdown/); assert.match(html, /Export Markdown/);
  assert.match(html, /data-open-theme/);
  assert.doesNotMatch(html, /font-style:\s*italic/);
  assert.match(html, /text-wrap:\s*pretty/);
  assert.match(html, /color-mix\(in srgb, var\(--plum-muted\) 70%, transparent\)/);
});

test("iPhone keyboard and Share Sheet follow plum sheets, hide the form bar, and keep the chosen theme", () => {
  const swift = read("ios/App/WebViewController.swift"), share = read("ios/Share/ShareViewController.swift"), yml = read("ios/project.yml");
  assert.match(swift, /class ScalesWebView: WKWebView/);
  assert.match(swift, /override var inputAccessoryView: UIView\? \{ nil \}/);
  assert.match(swift, /applyKeyboardLook/);
  assert.match(swift, /UserDefaults\(suiteName: Inbox\.group\)/);
  assert.match(share, /scales\.theme/);
  assert.match(share, /Geist-Regular/);
  assert.match(yml, /UIAppFonts: \[geist-latin\.ttf\]/);
  assert.ok(fs.existsSync(path.join(root, "ios/Share/geist-latin.ttf")), "Geist is bundled for the Share Sheet");
});

test("appearance: the iPhone app reports the real Light or Dark; the keyboard's dark web view can't flip the colors (2.39.1)", () => {
  const html = read("index.html"), swift = read("ios/App/WebViewController.swift");
  assert.match(html, /:root\[data-sys="dark"\]:not\(\[data-look="light"\]\) \{ --ground: #3B2240;/);
  assert.match(html, /@media \(prefers-color-scheme: dark\) \{\n  :root:not\(\[data-sys\]\):not\(\[data-look="light"\]\)/);
  assert.match(html, /:root\[data-theme="stone"\]\[data-sys="dark"\]:not\(\[data-look="light"\]\)/);
  assert.match(html, /:root\[data-theme="stone"\]:not\(\[data-sys\]\):not\(\[data-look="light"\]\)/);
  assert.match(html, /window\.scalesAppearance = function/);
  assert.match(swift, /w\.traitCollection\.userInterfaceStyle == \.dark/);
  assert.match(swift, /registerForTraitChanges\(\[UITraitUserInterfaceStyle\.self\]\)/);
  assert.match(html, /\.kb #editDelete \{ visibility: hidden; \}/);
  assert.match(html, /\.kb \.sheetform textarea\.big\.more \{/);
  assert.match(read("ios/Share/ShareViewController.swift"), /kCTFontVariationAttribute/);
});
