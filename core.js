// Scales: the logic, kept apart from the page so it can be tested in Node.
// One rule runs everything: the person only ever moves on (swipe up) or puts a thought away (pull down).
// What a visit meant is read from how long it lasted and whether they wrote anything.
(function (root) {
  "use strict";
  var VERSION = "2.39.2";

  // How a visit is read. Time counts only while the app is open and the thought is on screen.
  var SKIP_MAX_MS = 20000;     // 20 s or less: skipped (2.1.0; was 7 s)
  var THOUGHT_MIN_MS = 30000;  // 30 s or more: thought about (2.1.0; was 11 s)
  var IDLE_MS = 5 * 60000;     // past 5 min with no touch, assume the phone was set down: only seen

  // A day starts at 4 AM, so a late night counts as the day it began.
  var DAY_START_HOUR = 4;

  function dayKey(d) {
    var x = new Date(d.getTime() - DAY_START_HOUR * 3600000);
    return x.getFullYear() + "-" + String(x.getMonth() + 1).padStart(2, "0") + "-" + String(x.getDate()).padStart(2, "0");
  }
  function addDays(key, n) {
    var p = key.split("-"), d = new Date(+p[0], +p[1] - 1, +p[2] + n);
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }
  function uid() { return "t" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }

  // A visit: how long it was on screen, and whether the person changed the words or the note.
  function classify(ms, worked, idle) {
    if (worked) return "worked";
    if (idle) return "seen";
    if (ms <= SKIP_MAX_MS) return "skipped";
    if (ms >= THOUGHT_MIN_MS) return "thought";
    return "seen";
  }

  // When it comes back. A skip brings it back in 5 days (2.12.0; was 1, which let yesterday's skips fill every day);
  // thinking about it or working on it pushes it further out each time, so a thought you have clearly absorbed fades
  // in how often it shows. It never leaves on its own. Being due only makes a thought eligible: the day's pile decides
  // the order (see nextCard).
  var SKIP_GAP = 5;
  function nextGap(t, kind) {
    if (kind === "skipped") return SKIP_GAP;
    if (kind === "seen") return 2;
    if (kind === "thought") return Math.min(2 + 2 * (t.thinks || 0), 21);
    if (kind === "worked") return Math.min(4 + 3 * (t.works || 0), 30);
    return 2;
  }

  // 2.38.0: breath is true when box breathing ran through at least one full in-breath during the visit; the visit
  // then carries breath: 1, so the evaluation can read those visits apart. It never changes the schedule.
  function recordVisit(t, ms, worked, idle, now, breath) {
    var kind = classify(ms, worked, idle), today = dayKey(now);
    if (kind === "skipped") t.skips = (t.skips || 0) + 1;
    if (kind === "thought") t.thinks = (t.thinks || 0) + 1;
    if (kind === "worked") t.works = (t.works || 0) + 1;
    // Engaging with a thought works off one skip, so its type lightens as the avoidance is worked off.
    if ((kind === "thought" || kind === "worked") && t.skips > 0) t.skips -= 1;
    t.due = addDays(today, nextGap(t, kind));
    t.seen = now.toISOString();
    var v = { at: now.toISOString(), kind: kind, ms: Math.round(ms) };
    if (breath) v.breath = 1;
    t.visits = (t.visits || []).concat([v]).slice(-30);
    return kind;
  }

  // 2.38.0: Breathing words is "off", "gentle" or "box". Before 2.38.0 it was false (off) or true/missing (on, which is
  // Gentle). Anything else reads as Gentle; the stored value is never rewritten until the person chooses.
  function breatheMode(v) { return v === "off" || v === false ? "off" : v === "box" ? "box" : "gentle"; }

  // Type weight from avoidance: 600 for a fresh thought, 50 heavier with each skip, up to 800.
  // (Feel review: 900 in Geist at 32 px read as shouting.)
  function weight(t) { return Math.min(800, 600 + 50 * (t.skips || 0)); }

  // by (2.3.0): who said it, when the thought is a quote. Blank means it is the person's own.
  function make(text, now, by) {
    var today = dayKey(now);
    return { id: uid(), text: String(text).trim(), note: "", by: cleanBy(by), created: now.toISOString(), due: addDays(today, 1),
      away: null, bookmarked: null, skips: 0, thinks: 0, works: 0, seen: null, visits: [] };
  }
  // 2.38.0, Share Sheet import (1.2 item 3): the iPhone app hands over what was shared to Scales from another app, as
  // [{id, text, source, at}]. Each becomes a new thought through the same make() that Write uses, with the source in the
  // "Who said it?" line. An id already added (in `seen`) is skipped, so a delivery that repeats, or one that came before
  // a crash, adds nothing twice. `done` lists every id handled, so the app can remove those entries and no others.
  // Text is kept to Write's limit (1500) and the source to the byline's (200); an item with no words is dropped, not added.
  var INBOX_TEXT_MAX = 1500, INBOX_SEEN_MAX = 200;
  function addInbox(store, seen, items, now) {
    var added = [], done = [], mark = {}, keep = Array.isArray(seen) ? seen.slice() : [];
    keep.forEach(function (id) { mark[id] = 1; });
    (Array.isArray(items) ? items : []).forEach(function (it) {
      if (!it || typeof it.id !== "string" || !it.id) return;
      if (done.indexOf(it.id) < 0) done.push(it.id);
      if (mark[it.id]) return;
      mark[it.id] = 1; keep.push(it.id);
      var text = typeof it.text === "string" ? it.text.trim().slice(0, INBOX_TEXT_MAX).trim() : "";
      if (!text) return;
      var t = make(text, now, typeof it.source === "string" ? it.source : "");
      var when = Date.parse(it.at); if (isFinite(when) && when <= now.getTime()) t.created = new Date(when).toISOString();
      // Like Write: the very first thought is due today.
      if (!list(store).length) t.due = dayKey(now);
      store[t.id] = t; added.push(t.id);
    });
    return { added: added, done: done, seen: keep.slice(-INBOX_SEEN_MAX) };
  }
  function cleanBy(by) { return typeof by === "string" ? by.trim().slice(0, 200) : ""; }
  // A thought typed with an opening quotation mark is probably a quote, so the "Who said it?" line opens by itself.
  function looksQuoted(text) { return /^\s*["\u201C\u2018\u201E\u00AB']/.test(String(text || "")); }

  function list(store) { return Object.keys(store).map(function (k) { return store[k]; }); }
  function inRotation(store) { return list(store).filter(function (t) { return !t.away; }); }
  function putAway(store) { return list(store).filter(function (t) { return !!t.away; }); }

  // Bookmarks (2.2.0): the person's own mark on a thought, a timestamp of when they set it. It changes nothing about
  // when a thought comes back, how heavy it is or whether it is in rotation. Newest bookmark first.
  var NEW_DAYS = 14;
  function bookmarked(store) {
    return list(store).filter(function (t) { return !!t.bookmarked; }).sort(function (a, b) { return a.bookmarked < b.bookmarked ? 1 : a.bookmarked > b.bookmarked ? -1 : 0; });
  }
  // Recently added: made in the last NEW_DAYS days, newest first. Editing never changes the date a thought was made.
  function recentlyAdded(store, now, days) {
    var cut = now.getTime() - (days || NEW_DAYS) * 86400000;
    return list(store).filter(function (t) { var c = Date.parse(t.created); return isFinite(c) && c >= cut && c <= now.getTime() + 86400000; })
      .sort(function (a, b) { return a.created < b.created ? 1 : a.created > b.created ? -1 : 0; });
  }

  // What is due today, most avoided first, then the one waiting longest.
  function dueToday(store, now) {
    var today = dayKey(now);
    return inRotation(store).filter(function (t) { return t.due <= today; }).sort(function (a, b) {
      return (b.skips || 0) - (a.skips || 0) || (a.due < b.due ? -1 : a.due > b.due ? 1 : 0) || (a.created < b.created ? -1 : 1);
    });
  }

  // ---- Today's pile (2.12.0; first built 2.9.0) ----
  // Up to DAY_SIZE cards a day, chosen so the whole collection comes round instead of the same cards every day:
  // - "avoid": up to AVOID_PER_DAY of the most-skipped thoughts that are due, kept on purpose so avoidance still pulls
  //   a thought back, but can never crowd out the rest;
  // - "new": never-met thoughts (imports, sets, new ones you wrote), still arriving a few a day;
  // - "due": everything else that is due, the one you have gone longest without seeing first.
  // Avoided and new cards are spread evenly through the day, never two of a kind in a row. Ties are broken by a shuffle
  // seeded with the day, so the order holds all day and changes from one day to the next.
  // If what is due runs out first, the day tops up with the longest unseen of the rest ("extra"). At DAY_SIZE the day
  // stops; Keep going carries on the same way ("more") until everything has been seen once today.
  // Every card here is a real visit and moves its schedule (2.12.0; top-up and Keep going used to be reviews that moved
  // nothing, so the same cards waited at the front the next day). Only a thought opened from the library is a review.
  // Every visit is logged with its pile and its place in the session, so the size can be judged from use (12 November).
  var DAY_SIZE = 30, AVOID_PER_DAY = 5, SESSION_GAP_MS = 5 * 60000;
  function isNew(t) { return !t.seen && !(t.visits && t.visits.length) && !t.skips; }
  function todayLog(log, now) {
    var today = dayKey(now);
    return (log || []).filter(function (e) { return !e.undone && e.at && dayKey(new Date(e.at)) === today; });
  }
  // A number from the thought's id and the day (FNV-1a): the same all day, different the next.
  function shuffleKey(id, day) {
    var h = 2166136261, s = day + "|" + String(id);
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    // Final mix (MurmurHash3 fmix32) so a one-letter change in the day reorders everything, not just the low bits.
    h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b); h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16;
    return h >>> 0;
  }
  // The day it was last seen, or "" (longest ago) if never or unreadable. By day, not by the minute, so thoughts met
  // in one sitting don't come back in the order they were met.
  function seenDay(t) { var ms = t.seen ? Date.parse(t.seen) : NaN; return isFinite(ms) ? dayKey(new Date(ms)) : ""; }
  function byUnseen(day) {
    return function (a, b) {
      var x = seenDay(a), y = seenDay(b);
      return x < y ? -1 : x > y ? 1 : shuffleKey(a.id, day) - shuffleKey(b.id, day);
    };
  }
  function byAvoided(day) {
    var u = byUnseen(day);
    return function (a, b) { return (b.skips || 0) - (a.skips || 0) || u(a, b); };
  }
  // Arriving order for never-met thoughts: by the day they were due, then as they were added (a set keeps its order).
  function byArrival(a, b) { return a.due < b.due ? -1 : a.due > b.due ? 1 : a.created < b.created ? -1 : a.created > b.created ? 1 : 0; }
  function nextCard(store, log, now, notId, more) {
    var tl = todayLog(log, now), seen = {}, today = dayKey(now);
    tl.forEach(function (e) { seen[e.id] = true; });
    if (notId) seen[notId] = true;
    if (tl.length >= DAY_SIZE && !more) return { card: null, why: "limit", shown: tl.length };
    var due = inRotation(store).filter(function (t) { return t.due <= today && !seen[t.id]; });
    var fresh = due.filter(isNew).sort(byArrival);
    var old = due.filter(function (t) { return !isNew(t); });
    if (fresh.length || old.length) {
      var real = tl.filter(function (e) { return e.pile === "due" || e.pile === "new" || e.pile === "avoid"; });
      var newShown = real.filter(function (e) { return e.pile === "new"; }).length;
      var avShown = real.filter(function (e) { return e.pile === "avoid"; }).length;
      var avoid = old.filter(function (t) { return (t.skips || 0) > 0; }).sort(byAvoided(today)).slice(0, Math.max(0, AVOID_PER_DAY - avShown));
      var inAvoid = {}; avoid.forEach(function (t) { inAvoid[t.id] = true; });
      var rest = old.filter(function (t) { return !inAvoid[t.id]; }).sort(byUnseen(today));
      var last = tl[tl.length - 1], lastPile = last && last.pile;
      // Spread evenly over what is left of today: with N of a kind in a day of T real cards, the k-th sits at about k*(T+1)/(N+1).
      var left = fresh.length + avoid.length + rest.length;
      var room = more ? left : Math.min(left, DAY_SIZE - tl.length);
      var T = real.length + room, at = real.length + 1;
      function owed(shown, waiting) { var N = shown + Math.min(waiting, room); return Math.floor(at * (N + 1) / (T + 1)) - shown; }
      var oweNew = fresh.length && lastPile !== "new" ? owed(newShown, fresh.length) : 0;
      var oweAv = avoid.length && lastPile !== "avoid" ? owed(avShown, avoid.length) : 0;
      var pile;
      if (oweNew > 0 || oweAv > 0) pile = oweAv > oweNew ? "avoid" : "new";
      else if (rest.length) pile = "due";
      else if (fresh.length && (lastPile !== "new" || !avoid.length)) pile = "new";
      else pile = avoid.length ? "avoid" : "new";
      var card = pile === "new" ? fresh[0] : pile === "avoid" ? avoid[0] : rest[0];
      return { card: card, pile: pile, review: false, shown: tl.length };
    }
    var pool = inRotation(store).filter(function (t) { return !seen[t.id]; }).sort(byUnseen(today));
    if (!pool.length) return { card: null, why: "done", shown: tl.length };
    // 2.33.0: a skip comes back in 5 days, as How Scales works says, even through Keep going or a top-up. Thoughts
    // skipped within the last 5 days wait at the back, and come only once nothing else is left today.
    var rested = pool.filter(function (t) { return !skippedLately(t, today); });
    if (rested.length) pool = rested;
    return { card: pool[0], pile: more ? "more" : "extra", review: false, shown: tl.length };
  }
  // Skipped on its last visit and not yet due again: still inside its 5 days.
  function skippedLately(t, today) {
    var v = t.visits && t.visits[t.visits.length - 1];
    return !!v && v.kind === "skipped" && t.due > today;
  }
  // Which card of the session this is: a gap of more than 5 minutes since the last visit ended starts a new session.
  function sessionPos(log, nowMs, ms) {
    var last = (log || [])[(log || []).length - 1];
    if (!last || !last.at) return 1;
    var gap = (nowMs - (ms || 0)) - Date.parse(last.at);
    return gap <= SESSION_GAP_MS ? (last.n || 1) + 1 : 1;
  }
  // Never-met thoughts that are not due yet: the line still waiting to arrive.
  function waiting(store, now) {
    var today = dayKey(now);
    return inRotation(store).filter(function (t) { return isNew(t) && t.due > today; }).length;
  }

  // The one that would come back soonest, for "Meet one early" once today is done. Ties go to the more avoided one.
  function soonest(store, notId) {
    var r = inRotation(store).filter(function (t) { return t.id !== notId; }).sort(function (a, b) {
      return a.due < b.due ? -1 : a.due > b.due ? 1 : (b.skips || 0) - (a.skips || 0) || (a.created < b.created ? -1 : 1);
    });
    return r[0] || null;
  }

  // The earliest day anything is due. Not the day it comes back: see nextBack.
  function nextDue(store) {
    var r = inRotation(store).map(function (t) { return t.due; }).sort();
    return r[0] || null;
  }

  // The day something really comes back, for the end-of-day screen (2.39.2). Asked of tomorrow's own pile, because a day
  // with room tops up with thoughts that are not due yet: the earliest due date can be days later than the return.
  function nextBack(store, log, now) {
    var t = new Date(now.getTime()); t.setDate(t.getDate() + 1);
    return nextCard(store, log, t).card ? addDays(dayKey(now), 1) : null;
  }

  // ---- Sets (2.3.0) ----
  // A set is a list of lines from content/sets.json (built into sets.js). A line becomes an ordinary thought with the
  // id "s-" + its line id, so adding a set twice never makes doubles, and it records which set it came from.
  // Set thoughts arrive SET_PER_DAY a day, in the set's order, so a set never floods the day. Once here, a set
  // thought is treated exactly like one the person wrote: the same visits, the same schedule.
  var SET_PER_DAY = 2;
  function setThought(item, setId, now, due) {
    return { id: "s-" + item.id, text: String(item.text).trim(), note: "", by: cleanBy(item.by), created: now.toISOString(), due: due,
      away: null, bookmarked: null, skips: 0, thinks: 0, works: 0, seen: null, visits: [], from: "set", set: setId, item: item.id };
  }
  // Adds the lines of a set that are not already here. Choosing a set is asking for it, so a line deleted earlier
  // comes back and leaves the deleted list. Returns { added, gone }.
  function addSet(store, set, now, gone) {
    var today = dayKey(now), added = 0, g = (gone || []).slice();
    (set.items || []).forEach(function (it) {
      var id = "s-" + it.id;
      if (own(store, id) || !it.text) return;
      store[id] = setThought(it, set.id, now, addDays(today, Math.floor(added / SET_PER_DAY)));
      added++;
      var k = g.indexOf(id); if (k >= 0) g.splice(k, 1);
    });
    return { added: added, gone: g };
  }
  // Thoughts from a set: all of them, and how many are still in rotation.
  function fromSet(store, setId) { return list(store).filter(function (t) { return t.set === setId; }); }
  // Removing a set takes back what the person has not made their own. A line never yet shown is deleted (and
  // remembered as deleted). A line they have met is put away, not deleted, so its history stays. One they have
  // bookmarked, written a note on or changed is left exactly where it is. Returns { deleted, putAway, gone }.
  function removeSet(store, setId, now, gone) {
    var res = { deleted: 0, putAway: 0, gone: (gone || []).slice() };
    fromSet(store, setId).forEach(function (t) {
      if (t.bookmarked || t.note || (t.works || 0) > 0 || t.away) return;
      if (!(t.visits || []).length && !t.seen) { delete store[t.id]; res.deleted++; if (res.gone.indexOf(t.id) < 0) res.gone.push(t.id); }
      else { t.away = now.toISOString(); res.putAway++; }
    });
    return res;
  }
  // A set line is still on trial until the person keeps it: met twice or more, or noted, changed or bookmarked.
  // While on trial, putting it away offers Delete too, so a line that isn't for them never sits in the archive.
  function onTrial(t) {
    return !!(t && t.set && !t.bookmarked && !t.note && !(t.works > 0) && (t.visits || []).length < 2);
  }
  // Deletes the put-away lines of a set, except any the person bookmarked, noted or changed. Returns { deleted, gone }.
  function clearPutAway(store, setId, gone) {
    var res = { deleted: 0, gone: (gone || []).slice() };
    fromSet(store, setId).forEach(function (t) {
      if (!t.away || t.bookmarked || t.note || (t.works || 0) > 0) return;
      delete store[t.id]; res.deleted++; if (res.gone.indexOf(t.id) < 0) res.gone.push(t.id);
    });
    return res;
  }
  function clearable(store, setId) {
    return fromSet(store, setId).filter(function (t) { return t.away && !t.bookmarked && !t.note && !((t.works || 0) > 0); }).length;
  }
  // First open with nothing here: the five starter lines, all due today, so there is something to meet at once.
  function addStarters(store, sets, starterIds, now) {
    var today = dayKey(now), n = 0, byId = {};
    (sets || []).forEach(function (s) { (s.items || []).forEach(function (it) { byId[it.id] = { it: it, set: s.id }; }); });
    (starterIds || []).forEach(function (sid) {
      var x = byId[sid]; if (!x || own(store, "s-" + sid)) return;
      store["s-" + sid] = setThought(x.it, x.set, now, today); n++;
    });
    return n;
  }

  // ---- Import (2.7.0) ----
  // Pasted text or a file from another app becomes thoughts. Plain text splits at each line, or at each blank line
  // when the text has them. A name after a dash, or under a quote, becomes who said it. A CSV with a quote column
  // (Readwise, Goodreads and the like) and a Kindle "My Clippings.txt" are read by their columns and markers.
  var IMPORT_PER_DAY = 5, IMPORT_MAX = 3000;
  var QUOTES = /^["\u201C\u201E\u00AB'\u2018]+|["\u201D\u00BB'\u2019]+$/g;
  function looksLikeName(s) {
    s = s.trim();
    if (!s || s.length > 60 || /[.!?]$/.test(s) && !/\.$/.test(s.replace(/\b[A-Z]\.$/, ""))) return false;
    var w = s.replace(/,.*$/, "").split(/\s+/);
    return w.length <= 5 && /^[A-Z\u00C0-\u024F]/.test(w[0]) && !/[.!?]$/.test(s);
  }
  // One piece of text: split off a trailing attribution, if there is one, and the quotation marks around the quote.
  function splitBy(raw) {
    var s = String(raw).replace(/\r/g, "").trim(), by = "";
    var m = s.match(/^([\s\S]*?\S)\s*(?:\n\s*)?[\u2014\u2013~]\s*([^\n\u2014\u2013]+)$/) || s.match(/^([\s\S]*?["\u201D\u2019])\s+-\s+([^\n]+)$/) || s.match(/^([\s\S]*?[.!?"\u201D])\s+-\s+([^\n-]+)$/);
    if (m && looksLikeName(m[2])) { s = m[1].trim(); by = m[2].trim(); }
    else {
      var lines = s.split("\n"), last = lines[lines.length - 1].trim();
      var q = lines.slice(0, -1).join("\n").trim();
      if (lines.length > 1 && looksLikeName(last.replace(/^[-\u2014\u2013~]\s*/, "")) && /["\u201D\u2019]$/.test(q)) { s = q; by = last.replace(/^[-\u2014\u2013~]\s*/, ""); }
    }
    if (by) s = s.replace(QUOTES, "").trim();
    return { text: s.slice(0, 1500), by: by.slice(0, 200) };
  }
  function parseCSV(text) {
    var rows = [], row = [], f = "", q = false;
    for (var i = 0; i < text.length; i++) {
      var ch = text[i];
      if (q) { if (ch === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += ch; }
      else if (ch === '"') q = true;
      else if (ch === ",") { row.push(f); f = ""; }
      else if (ch === "\n") { row.push(f); rows.push(row); row = []; f = ""; }
      else if (ch !== "\r") f += ch;
    }
    if (f || row.length) { row.push(f); rows.push(row); }
    return rows;
  }
  function fromCSV(text) {
    var rows = parseCSV(text); if (rows.length < 2) return null;
    var head = rows[0].map(function (h) { return h.trim().toLowerCase(); });
    var ti = head.findIndex(function (h) { return /^(highlight|quote|quotes|text|content|note)$/.test(h); });
    if (ti < 0) return null;
    var ai = head.findIndex(function (h) { return /^(book author|author|by|source author)$/.test(h); });
    var bi = head.findIndex(function (h) { return /^(book title|title|book|source)$/.test(h); });
    return rows.slice(1).map(function (r) {
      var by = ai >= 0 ? (r[ai] || "").trim() : "", bk = bi >= 0 ? (r[bi] || "").trim() : "";
      return { text: (r[ti] || "").trim().slice(0, 1500), by: (by && bk ? by + ", " + bk : by || bk).slice(0, 200) };
    });
  }
  function fromClippings(text) {
    if (!/==========/.test(text)) return null;
    return text.split(/\r?\n?==========\r?\n?/).map(function (blk) {
      var l = blk.replace(/\r/g, "").split("\n").filter(function (x) { return x.trim(); });
      if (l.length < 3 || !/^- /.test(l[1])) return null;
      var t = l[0].replace(/^\uFEFF/, "").trim(), m = t.match(/^(.*)\(([^()]*)\)\s*$/);
      return { text: l.slice(2).join("\n").trim().slice(0, 1500), by: (m ? m[2].trim() + ", " + m[1].trim() : t).slice(0, 200) };
    }).filter(Boolean);
  }
  // mode: "auto" (blank lines if there are any, else each line), "lines" or "paragraphs".
  function parseImport(text, mode) {
    text = String(text || "").replace(/^\uFEFF/, "");
    var out = fromClippings(text) || (/^[^\n]*,/.test(text) && fromCSV(text));
    if (!out) {
      var paras = mode === "paragraphs" || (mode !== "lines" && /\n\s*\n/.test(text));
      out = [];
      var prevRaw = "";
      text.replace(/\r/g, "").split(paras ? /\n\s*\n/ : /\n/).forEach(function (raw) {
        // A line that is only "- Name" under a quote says who said the line above it. With or without quotation marks,
        // as long as the line above was not itself a bullet (in a bulleted list, "- Be kind" is a thought, not a name).
        var nm = raw.match(/^\s*[-\u2014\u2013~]\s*(.+)$/), prev = out[out.length - 1];
        var aboveIsBullet = /^\s*(?:[-*\u2022\u2014\u2013~]|\d+[.)])\s+/.test(prevRaw);
        if (raw.trim()) prevRaw = raw;
        if (nm && prev && !prev.by && looksLikeName(nm[1]) && (/["\u201D\u2019]$/.test(prev.text) || !aboveIsBullet)) { prev.by = nm[1].trim().slice(0, 200); prev.text = prev.text.replace(QUOTES, "").trim(); return; }
        out.push(splitBy(raw.replace(/^\s*(?:[-*\u2022]|\d+[.)])\s+/, "")));
      });
    }
    var seen = {};
    return out.filter(function (x) {
      if (!x || !x.text || !x.text.trim()) return false;
      var k = x.text.toLowerCase().replace(/\s+/g, " ").trim(); if (seen[k]) return false; seen[k] = true; return true;
    }).slice(0, IMPORT_MAX);
  }
  // Adds them as thoughts, five a day from today, leaving out any already here word for word. Returns { added, skipped }.
  function importThoughts(store, items, now) {
    var today = dayKey(now), have = {}, added = 0, skipped = 0;
    list(store).forEach(function (t) { have[t.text.toLowerCase().replace(/\s+/g, " ").trim()] = true; });
    items.forEach(function (x, i) {
      var k = x.text.toLowerCase().replace(/\s+/g, " ").trim();
      if (have[k]) { skipped++; return; }
      have[k] = true;
      var t = make(x.text, now, x.by); t.id = uid() + i; t.from = "import"; t.due = addDays(today, Math.floor(added / IMPORT_PER_DAY));
      store[t.id] = t; added++;
    });
    return { added: added, skipped: skipped };
  }

  // ---- Apple Intelligence test (2.6.0) ----
  // The on-device model only writes words: theme names, one theme per thought, and a few sentences from facts
  // this code has already counted. Every number comes from here, never from the model.
  var AI_SAMPLE = 50, AI_CHARS = 140;
  // A spread of thoughts to name themes from: newest and oldest alike, each cut short, so the prompt stays small.
  function themeSample(store) {
    var all = list(store).filter(function (t) { return t.text && t.text.trim(); }).sort(function (a, b) { return a.created < b.created ? -1 : 1; });
    var step = Math.max(1, all.length / AI_SAMPLE), out = [];
    for (var i = 0; i < all.length && out.length < AI_SAMPLE; i += step) out.push(all[Math.floor(i)]);
    return out.map(function (t, i) { var s = t.text.replace(/\s+/g, " ").trim(); return (i + 1) + ". " + (s.length > AI_CHARS ? s.slice(0, AI_CHARS) + "..." : s); }).join("\n");
  }
  // The model's list of themes, cleaned: one per line, no numbers or bullets, short, no repeats; 4 to 8 of them.
  function parseThemes(text) {
    var seen = {}, out = [];
    String(text || "").split(/\n|,/).forEach(function (l) {
      var s = l.replace(/^[\s*\-\u2022\d.):]+/, "").replace(/["*_]/g, "").replace(/[.:]+$/, "").trim();
      if (!s || s.length > 28 || s.split(/\s+/).length > 3) return;
      s = s.charAt(0).toUpperCase() + s.slice(1);
      var k = s.toLowerCase(); if (seen[k]) return; seen[k] = true; out.push(s);
    });
    return out.slice(0, 8);
  }
  // Which theme the model picked for one thought: an exact name if it gave one, else a name it mentioned, else none.
  function matchTheme(answer, themes) {
    var a = String(answer || "").toLowerCase().replace(/["*_.]/g, "").trim();
    for (var i = 0; i < themes.length; i++) if (a === themes[i].toLowerCase()) return themes[i];
    var best = null;
    themes.forEach(function (t) { if (a.indexOf(t.toLowerCase()) !== -1 && (!best || t.length > best.length)) best = t; });
    return best;
  }
  // The week (or a longer window), counted per theme from the visit log. Reviews and undone visits are left out.
  function themeWeek(store, log, tags, now, days) {
    var since = new Date(now.getTime() - days * 86400000).toISOString(), by = {};
    function row(th) { return by[th] || (by[th] = { theme: th, visits: 0, skipped: 0, thought: 0, ms: 0, thoughts: {}, putAway: 0 }); }
    (log || []).forEach(function (e) {
      if (!e || e.at < since || e.kind === "review" || e.undone || !own(store, e.id)) return;
      var r = row(tags[e.id] || "Unsorted");
      r.visits++; r.ms += e.ms || 0; r.thoughts[e.id] = true;
      if (e.kind === "skipped") r.skipped++;
      if (e.kind === "thought" || e.kind === "worked") r.thought++;
    });
    list(store).forEach(function (t) { if (t.away && t.away >= since) row(tags[t.id] || "Unsorted").putAway++; });
    return Object.keys(by).map(function (k) {
      var r = by[k]; r.thoughts = Object.keys(r.thoughts).length; r.avgSec = r.visits ? Math.round(r.ms / r.visits / 1000) : 0; delete r.ms; return r;
    }).sort(function (a, b) { return b.visits - a.visits; });
  }
  // Plain facts from those counts, already true, for the model to put into a few sentences.
  function weekFacts(rows, days) {
    var f = [], seen = rows.filter(function (r) { return r.visits && r.theme !== "Unsorted"; });
    if (!seen.length) return f;
    var total = rows.reduce(function (n, r) { return n + r.visits; }, 0);
    f.push("In the last " + days + " days you met thoughts " + total + " times.");
    var most = seen.slice().sort(function (a, b) { return b.visits - a.visits; })[0];
    f.push("You met " + most.theme + " thoughts most often: " + most.visits + " times.");
    var stay = seen.filter(function (r) { return r.visits >= 2; }).sort(function (a, b) { return b.avgSec - a.avgSec; })[0];
    if (stay) f.push("You stayed longest with " + stay.theme + " thoughts: about " + stay.avgSec + " seconds each time.");
    var skip = seen.filter(function (r) { return r.skipped >= 2; }).sort(function (a, b) { return b.skipped / b.visits - a.skipped / a.visits; })[0];
    if (skip && (!stay || skip.theme !== stay.theme)) f.push("You moved past " + skip.theme + " thoughts quickest: " + skip.skipped + " of " + skip.visits + " times in under 20 seconds.");
    var away = seen.filter(function (r) { return r.putAway; }).sort(function (a, b) { return b.putAway - a.putAway; })[0];
    if (away) f.push("You put away " + away.putAway + " " + away.theme + (away.putAway === 1 ? " thought." : " thoughts."));
    return f;
  }

  // The visit log (2.0.1): every visit with its raw time, kept so the skip and thought lines can be judged from real
  // use and every past visit re-read under different lines. The newest 5000 are kept; it travels in the daily backup.
  var LOG_MAX = 5000;
  function logVisit(log, e) {
    log.push({ at: e.at, id: e.id, ms: Math.round(e.ms), worked: !!e.worked, idle: !!e.idle, kind: e.kind, how: e.how,
      len: e.len || 0, lines: [SKIP_MAX_MS / 1000, THOUGHT_MIN_MS / 1000] });
    // 2.9.0: which pile it came from, its place in the session, the day size in force, and how the time reads even
    // for a review (so reviews can be compared with real visits without ever moving a schedule).
    var x = log[log.length - 1];
    if (e.pile) x.pile = e.pile;
    if (e.n) x.n = e.n;
    if (e.size) x.size = e.size;
    if (e.cls) x.cls = e.cls;
    if (e.s) x.s = e.s;
    if (e.breath) x.breath = 1;
    if (log.length > LOG_MAX) log.splice(0, log.length - LOG_MAX);
    return log;
  }

  // ---- Restore (2.1.0) ----
  // Adds what a backup file holds that this phone does not. It merges and never overwrites: a thought whose id is
  // already here is left exactly as it is, and nothing is removed. Reads a Scales 2 backup or a trial ("scales-next")
  // backup. A Scales 1 backup is refused as "scales1" (2.35.0), and anything else as unknown or "newer". Returns
  //   { ok, kind, added, gone, visits }  where gone is the phone's deleted-ids list to keep and visits are log entries
  // from the file to merge with mergeLog. A thought the person deleted on this phone comes back if the file has it,
  // because choosing a backup is asking for it.
  var DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
  function num(v, d) { return typeof v === "number" && isFinite(v) && v >= 0 ? Math.floor(v) : d; }
  var own = function (o, k) { return Object.prototype.hasOwnProperty.call(o, k); };
  function cleanThought(t, today, nowIso) {
    if (!t || typeof t !== "object" || typeof t.id !== "string" || !t.id || typeof t.text !== "string" || !t.text.trim()) return null;
    var visits = Array.isArray(t.visits) ? t.visits.filter(function (v) { return v && typeof v === "object"; }).slice(-30) : [];
    return { id: t.id, text: t.text.trim().slice(0, 1500), note: typeof t.note === "string" ? t.note.slice(0, 1500) : "",
      created: typeof t.created === "string" && t.created ? t.created : nowIso,
      due: typeof t.due === "string" && DAY_RE.test(t.due) ? t.due : today,
      // A put-away thought stays put away, whatever form the date took.
      away: typeof t.away === "string" && t.away ? t.away : t.away ? nowIso : null,
      // Kept as a time so the Bookmarked list can sort by it; a mark in any other form still means bookmarked, as of now.
      bookmarked: t.bookmarked ? (typeof t.bookmarked === "string" && isFinite(Date.parse(t.bookmarked)) ? t.bookmarked : nowIso) : null,
      skips: Math.min(4, num(t.skips, 0)), thinks: num(t.thinks, 0), works: num(t.works, 0),
      seen: typeof t.seen === "string" ? t.seen : null, visits: visits, from: typeof t.from === "string" ? t.from : undefined,
      by: cleanBy(t.by), set: typeof t.set === "string" && t.set ? t.set.slice(0, 40) : undefined,
      item: typeof t.item === "string" && t.item ? t.item.slice(0, 60) : undefined,
      was: Array.isArray(t.was) ? t.was.filter(function (w) { return w && typeof w.text === "string" && w.text.trim(); }).slice(-5).map(function (w) { return { text: w.text.slice(0, 1500), at: typeof w.at === "string" ? w.at : nowIso }; }) : undefined,
      awayWhy: typeof t.awayWhy === "string" && t.awayWhy.trim() ? t.awayWhy.trim().slice(0, 300) : undefined,
      arg: t.arg && typeof t.arg === "object" && typeof t.arg.text === "string" && typeof t.arg.against === "string" && typeof t.arg.assumes === "string"
        ? { text: t.arg.text.slice(0, 1500), against: t.arg.against.slice(0, 600), assumes: t.arg.assumes.slice(0, 300), at: typeof t.arg.at === "string" ? t.arg.at : nowIso,
            free: typeof t.arg.free === "string" && t.arg.free ? t.arg.free.slice(0, 200) : undefined } : undefined,
      // 2.31.0: where a refined thought came from, and what it led to.
      grewFrom: typeof t.grewFrom === "string" && t.grewFrom ? t.grewFrom.slice(0, 60) : undefined,
      ledTo: typeof t.ledTo === "string" && t.ledTo ? t.ledTo.slice(0, 60) : undefined,
      // 2.32.1: earlier arguments, kept when the words changed.
      argsWas: Array.isArray(t.argsWas) ? t.argsWas.filter(function (x) { return x && typeof x.text === "string" && typeof x.against === "string" && typeof x.assumes === "string"; }).slice(-8).map(function (x) {
        var o = { text: x.text.slice(0, 1500), against: x.against.slice(0, 600), assumes: x.assumes.slice(0, 300), at: typeof x.at === "string" ? x.at : nowIso };
        if (typeof x.free === "string" && x.free) o.free = x.free.slice(0, 200); if (typeof x.pro === "string" && x.pro) o.pro = x.pro.slice(0, 600); return o; }) : undefined,
      // 2.31.0: the case for, kept like the argument.
      pro: t.pro && typeof t.pro === "object" && typeof t.pro.text === "string" && typeof t.pro.pro === "string"
        ? { text: t.pro.text.slice(0, 1500), pro: t.pro.pro.slice(0, 600), at: typeof t.pro.at === "string" ? t.pro.at : nowIso } : undefined };
  }
  function restoreFrom(store, data, now, gone) {
    var res = { ok: false, kind: null, added: 0, ids: [], gone: (gone || []).slice(), visits: [], events: [] };
    if (!data || typeof data !== "object" || Array.isArray(data) || !data.thoughts || typeof data.thoughts !== "object" || Array.isArray(data.thoughts)) return res;
    var today = dayKey(now), nowIso = now.toISOString(), incoming = Object.create(null);
    var fileGone = Array.isArray(data.gone) ? data.gone.filter(function (x) { return typeof x === "string"; }) : [];
    // Scales 1 wrote version 1 (a number); 2.35.0 no longer reads it. Scales 2 and the trial write "2.x.y". Anything else
    // is a file from a Scales this one does not know (a later one, most likely) and is refused rather than guessed at.
    var ver = data.version;
    var v2 = data.app === "scales-next" || (data.app === "scales" && typeof ver === "string" && /^2\./.test(ver));
    var v1 = data.app === "scales" && (ver === 1 || ver === "1" || (typeof ver === "string" && /^1\./.test(ver)));
    if (v1) { res.kind = "scales1"; return res; }
    if (!v2) { if (data.app === "scales" || data.app === "scales-next") res.kind = "newer"; return res; }
    res.kind = "scales2";
    Object.keys(data.thoughts).forEach(function (k) { var t = cleanThought(data.thoughts[k], today, nowIso); if (t) incoming[t.id] = t; });
    var goneSet = Object.create(null); res.gone.forEach(function (id) { goneSet[id] = true; });
    var skipFile = Object.create(null); fileGone.forEach(function (id) { skipFile[id] = true; });
    Object.keys(incoming).forEach(function (id) {
      // "__proto__" can't be stored as a key of a plain object without changing the object itself, so it is skipped.
      if (id === "__proto__" || own(store, id) || skipFile[id]) return;
      store[id] = incoming[id]; res.added++; res.ids.push(id);
      delete goneSet[id];
    });
    fileGone.forEach(function (id) { if (!own(store, id)) goneSet[id] = true; });
    res.gone = Object.keys(goneSet);
    res.ok = true;
    if (v2 && Array.isArray(data.events)) res.events = data.events.filter(function (e) { return e && typeof e === "object" && typeof e.t === "string" && typeof e.e === "string"; });
    if (v2 && Array.isArray(data.visits)) res.visits = data.visits.filter(function (e) { return e && typeof e === "object" && typeof e.at === "string" && typeof e.id === "string" && typeof e.ms === "number"; });
    return res;
  }
  // ---- Telemetry (2.10.0) ----
  // An event log kept only on this phone, alongside the visit log, and carried in backups so it can be studied.
  // Nothing leaves the phone on its own. No thought text goes in: only ids, lengths, counts, screens and taps.
  var EVENTS_MAX = 8000;
  function track(events, e) {
    events.push(e);
    if (events.length > EVENTS_MAX) events.splice(0, events.length - EVENTS_MAX);
    return events;
  }
  function mergeEvents(events, incoming) {
    var key = function (e) { return e.t + "|" + e.e + "|" + (e.id || "") + "|" + (e.s || ""); };
    var seen = {}; events.forEach(function (e) { seen[key(e)] = true; });
    var add = (incoming || []).filter(function (e) { return e && typeof e === "object" && typeof e.t === "string" && typeof e.e === "string" && !seen[key(e)]; });
    var all = events.concat(add).sort(function (a, b) { return a.t < b.t ? -1 : a.t > b.t ? 1 : 0; });
    if (all.length > EVENTS_MAX) all = all.slice(all.length - EVENTS_MAX);
    events.length = 0; all.forEach(function (e) { events.push(e); });
    return add.length;
  }
  // The shape of the collection once a day: how big, where thoughts came from, what state they are in.
  function snapshot(store, now) {
    var today = dayKey(now), all = list(store), src = {}, len = 0;
    all.forEach(function (t) { var k = t.from || (t.set ? "set" : "own"); src[k] = (src[k] || 0) + 1; len += t.text.length; });
    return {
      total: all.length, rotation: inRotation(store).length, away: putAway(store).length, bookmarked: bookmarked(store).length,
      due: dueToday(store, now).length, waiting: waiting(store, now), src: src,
      withBy: all.filter(function (t) { return t.by; }).length, withNote: all.filter(function (t) { return t.note; }).length,
      avgLen: all.length ? Math.round(len / all.length) : 0,
      added7: all.filter(function (t) { return t.created && dayKey(new Date(t.created)) > addDays(today, -7); }).length
    };
  }

  // Adds visit-log entries a log does not have (matched by time and thought), oldest first, newest LOG_MAX kept.
  function mergeLog(log, incoming) {
    var seen = {}; log.forEach(function (e) { seen[e.at + "|" + e.id] = true; });
    var add = incoming.filter(function (e) { return !seen[e.at + "|" + e.id]; });
    var all = log.concat(add).sort(function (a, b) { return a.at < b.at ? -1 : a.at > b.at ? 1 : 0; });
    if (all.length > LOG_MAX) all = all.slice(all.length - LOG_MAX);
    log.length = 0; all.forEach(function (e) { log.push(e); });
    return add.length;
  }

  // "Tomorrow", "Today", a weekday for the coming week, else a short date.
  function whenLabel(key, now) {
    var today = dayKey(now);
    if (!key || key <= today) return "Today";
    if (key === addDays(today, 1)) return "Tomorrow";
    var p = key.split("-"), d = new Date(+p[0], +p[1] - 1, +p[2]);
    for (var i = 2; i <= 6; i++) if (key === addDays(today, i)) return d.toLocaleDateString("en-US", { weekday: "short" });
    return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  }

  // ---- The library and the thought's history (2.13.0) ----
  // Whole days since it was added, by Scales days (a day starts at 4 AM). Unknown or future: 0.
  function ageDays(created, now) {
    var ms = Date.parse(created); if (!isFinite(ms)) return 0;
    var a = dayKey(new Date(ms)).split("-"), b = dayKey(now).split("-");
    var d = Math.round((Date.UTC(+b[0], +b[1] - 1, +b[2]) - Date.UTC(+a[0], +a[1] - 1, +a[2])) / 86400000);
    return Math.max(0, d);
  }
  // Short age for a list row: Today, 3d, 5w, 4mo, 2y.
  function ageLabel(created, now) {
    var d = ageDays(created, now);
    if (d < 1) return "Today";
    if (d < 14) return d + "d";
    if (d < 60) return Math.floor(d / 7) + "w";
    if (d < 365) return Math.floor(d / 30) + "mo";
    return Math.floor(d / 365) + "y";
  }
  // One quiet line for Edit: how old it is and how it has gone lately.
  // "Added 41 days ago · skipped 6 of the last 8 times". Lately is the last 10 real visits.
  function historyLine(t, now) {
    var d = ageDays(t.created, now);
    var added = d < 1 ? "Added today" : d === 1 ? "Added yesterday" : "Added " + d + " days ago";
    var real = (t.visits || []).filter(function (v) { return v && (v.kind === "skipped" || v.kind === "seen" || v.kind === "thought" || v.kind === "worked"); }).slice(-10);
    if (!real.length) return added + " \u00b7 not met yet";
    var sk = real.filter(function (v) { return v.kind === "skipped"; }).length;
    var times = real.length === 1 ? "time" : "times";
    if (!sk) return added + " \u00b7 " + (real.length === 1 ? "met once" : "met " + real.length + " times") + ", never skipped";
    return added + " \u00b7 skipped " + (real.length === 1 ? "the last time" : sk + " of the last " + real.length + " " + times);
  }

  // One quiet line on the reading screen (2.14.0), shown only when it says something; otherwise "".
  // Avoided: 3 or more skips in the last 5 real visits. Untouched: here 60 days or more and never sat with
  // (no visit of 30 s or more, no edit). Avoided wins when both hold.
  var NUDGE_SKIPS = 3, NUDGE_LOOK = 5, NUDGE_DAYS = 60;
  function nudgeLine(t, now) {
    var real = (t.visits || []).filter(function (v) { return v && (v.kind === "skipped" || v.kind === "seen" || v.kind === "thought" || v.kind === "worked"); });
    var last = real.slice(-NUDGE_LOOK), sk = last.filter(function (v) { return v.kind === "skipped"; }).length;
    if (sk >= NUDGE_SKIPS) return "Skipped " + sk + " of the last " + last.length + " times";
    var sat = (t.thinks || 0) > 0 || (t.works || 0) > 0 || real.some(function (v) { return v.kind === "thought" || v.kind === "worked"; });
    var d = ageDays(t.created, now);
    if (!sat && d >= NUDGE_DAYS) return "Here " + d + " days, never sat with";
    return "";
  }

  // ---- The library by where you stand (2.15.0) ----
  // The question someone has when they open the list is not "what did I add when" but "where am I with these?"
  // Every thought in rotation sits in one group, read from its own visits:
  //   avoid  - 3 or more skips in the last 5 visits (the same test as the quiet line)
  //   sit    - stayed 30 s or more, or edited, in the last 5 visits (or carried in from Scales 1 that way, before 2.35.0)
  //   new    - never met yet, still arriving
  //   seen   - met, but not stayed with yet
  function realVisits(t) { return (t.visits || []).filter(function (v) { return v && (v.kind === "skipped" || v.kind === "seen" || v.kind === "thought" || v.kind === "worked"); }); }
  function standing(t) {
    if (isNew(t)) return "new";
    var real = realVisits(t), last = real.slice(-NUDGE_LOOK);
    if (last.filter(function (v) { return v.kind === "skipped"; }).length >= NUDGE_SKIPS) return "avoid";
    if (last.some(function (v) { return v.kind === "thought" || v.kind === "worked"; })) return "sit";
    if (!real.length && ((t.thinks || 0) > 0 || (t.works || 0) > 0)) return "sit";
    return "seen";
  }
  var STANDINGS = [
    { key: "avoid", name: "Avoiding", short: "Avoiding", note: "You keep moving past these." },
    { key: "sit", name: "Sitting with", short: "Sitting with", note: "You stayed with these lately." },
    { key: "seen", name: "Seen, not sat with", short: "Seen", note: "Met, but you moved on." },
    { key: "new", name: "Not met yet", short: "Not met", note: "Not shown to you yet." }
  ];
  function standingName(key) { for (var i = 0; i < STANDINGS.length; i++) if (STANDINGS[i].key === key) return STANDINGS[i].short; return ""; }
  // "now", "12m", "3h", then the age labels (2d, 5w ...).
  function sinceLabel(iso, now) {
    var ms = now.getTime() - Date.parse(iso); if (!isFinite(ms)) return "";
    if (ms < 60000) return "now";
    if (ms < 3600000) return Math.floor(ms / 60000) + "m";
    if (ms < 86400000) return Math.floor(ms / 3600000) + "h";
    return ageLabel(iso, now);
  }
  function lastAt(t, kinds) { var r = realVisits(t).filter(function (v) { return kinds.indexOf(v.kind) >= 0 && v.at && isFinite(Date.parse(v.at)); }); return r.length ? r[r.length - 1].at : null; }
  // The groups, each with its rows and the one fact on the right that fits the group. Empty groups are kept (count 0).
  function libraryGroups(thoughts, now) {
    var by = { avoid: [], sit: [], seen: [], new: [] };
    thoughts.forEach(function (t) { by[standing(t)].push(t); });
    var rows = {
      avoid: by.avoid.map(function (t) { var last = realVisits(t).slice(-NUDGE_LOOK), sk = last.filter(function (v) { return v.kind === "skipped"; }).length; return { t: t, meta: sk + " of " + last.length, k: sk * 100 + last.length }; })
        .sort(function (a, b) { return b.k - a.k; }),
      sit: by.sit.map(function (t) { var at = lastAt(t, ["thought", "worked"]) || t.seen || ""; return { t: t, meta: at ? sinceLabel(at, now) : "", k: at }; })
        .sort(function (a, b) { return a.k < b.k ? 1 : a.k > b.k ? -1 : 0; }),
      seen: by.seen.map(function (t) { var at = t.seen || lastAt(t, ["seen", "skipped"]) || ""; return { t: t, meta: at ? sinceLabel(at, now) : "", k: at }; })
        .sort(function (a, b) { return a.k < b.k ? 1 : a.k > b.k ? -1 : 0; }),
      new: by.new.slice().sort(byArrival).map(function (t) { return { t: t, meta: whenLabel(t.due, now) }; })
    };
    return STANDINGS.map(function (g) { return { key: g.key, name: g.name, note: g.note, items: rows[g.key] }; });
  }
  // The last few thoughts shown, newest first, each once: "which one was that?" is the commonest reason to open the list.
  function justSeen(store, log, now, n) {
    var out = [], had = {};
    for (var i = (log || []).length - 1; i >= 0 && out.length < (n || 5); i--) {
      var e = log[i]; if (!e || e.undone || !e.id || had[e.id] || !own(store, e.id)) continue;
      had[e.id] = true; out.push({ t: store[e.id], meta: sinceLabel(e.at, now) });
    }
    return out;
  }

  // ---- Argue with it, and Tensions (2.16.0) ----
  // Both run on Apple's on-device model through the iPhone app, one plain-text request at a time. Scales writes the
  // request, reads the answer strictly, and throws away anything that doesn't fit the shape. Nothing leaves the phone.
  // The model never judges a thought or writes in the person's voice: it argues the other side, names the assumption,
  // or points at two of the person's own thoughts that disagree.
  var ARG_INSTRUCTIONS = "You help a person test a thought they hold. Give the strongest honest case against it: where it is wrong, " +
    "incomplete, or does harm if followed without judgment. Be direct and fair. Never praise the thought, never give advice, " +
    "never ask questions, never soften with phrases like 'while this is true'. Then name the one belief the thought quietly " +
    "depends on. Then say what the person would no longer have to do if the case against were right: the comfort it offers, " +
    "starting with a verb, plain and specific. Answer in exactly this form and nothing else:\nAGAINST: <two sentences, under 40 words>\n" +
    "ASSUMES: <one sentence, under 20 words>\nFREE: <a short phrase, under 18 words, starting with a verb>\n" +
    "If the thought is a question, argue against what the question takes for granted, not against asking it. " +
    "Some thoughts are not for arguing with. Only if the thought is plainly about staying alive or safe, not harming oneself, " +
    "recovering from addiction or harm, a person's worth or reason to live, or keeping someone else safe, answer only the word SKIP. " +
    "Thoughts about habits, work, ambition, discipline, success, failure, relationships, regret or hard feelings in general are " +
    "not in that group: argue with them.";
  // 2.39.0 (1.3): questions were being skipped (a question gives the model no claim to argue with), and so were ordinary
  // thoughts that only brushed against a hard subject. Questions now get the case against their premise, and the SKIP
  // group is named narrowly with what is not in it.
  // 2.24.0: thoughts that protect someone are never argued with. This catches the plain cases before the model is asked;
  // the instructions above ask the model to answer SKIP for the rest.
  var PROTECTED_RE = /\b(suicid\w*|kill(ing)? myself|end(ing)? my life|end(ing)? it all|self[- ]?harm\w*|hurt(ing)? myself|cut(ting)? myself|harm(ing)? myself|want(ed)? to die|wish(ed)? i (was|were) dead|better off (dead|without me)|not worth living|reason(s)? to (live|stay)|worth staying|stay(ing)? alive|overdos\w*|relaps\w*|sober\w*|sobriety|stay(ing)? clean|clean for \d+|days? clean|in recovery)\b/i;
  function protectedThought(text) { return PROTECTED_RE.test(String(text || "")); }
  // 2.31.0: "Argue for it instead": the strongest honest case for the thought, so the case against can be weighed, not
  // just taken. Same rules: no praise, no advice, and never for a thought about safety, recovery or worth.
  // 2.31.1: worded as explaining what a thought gets right, not as arguing or persuading, and without the SKIP clause.
  // On the iPhone, "argue for" and the SKIP rule made the model decline nearly every thought. The safety gate has already
  // run by the time this is offered: the thought passed the local check and the case against was made.
  var ARG_FOR_INSTRUCTIONS = "You help a person look at a thought they wrote down, fairly. Explain what the thought gets right: " +
    "the best reasons it holds, and what someone would lose by setting it aside. Plain and specific. Do not flatter, do not give " +
    "advice, do not ask questions. Answer in exactly this form and nothing else:\nFOR: <two sentences, under 40 words>";
  function argForRequest(text, by) {
    var who = cleanBy(by);
    return { instructions: ARG_FOR_INSTRUCTIONS, prompt: "The thought: \"" + String(text).trim().slice(0, 600) + "\"" + (who ? " (" + who + ")" : "") };
  }
  function parseFor(raw) {
    if (/^[\s"'*_]*skip\b/i.test(String(raw || ""))) return { skip: true };
    var s = String(raw || ""), a = s.search(/for\s*:/i);
    var pro = tidyLine(a >= 0 ? s.slice(a).replace(/^[^:]*:/, "") : s);
    if (pro.length < 20) return null;
    if (pro.length > 480) pro = pro.slice(0, 480).replace(/\s+\S*$/, "") + "\u2026";
    return { pro: pro };
  }
  // 2.32.1: every argument is kept. A new one for new words moves the old one (with its case for, if any) into
  // t.argsWas, newest last, at most 8, so rewording a thought never loses an argument.
  var ARGS_KEEP = 8;
  function keepArg(t, a) {
    if (t.arg && t.arg.text && t.arg.text !== a.text && t.arg.against) {
      var old = { text: t.arg.text, against: t.arg.against, assumes: t.arg.assumes, at: t.arg.at };
      if (t.arg.free) old.free = t.arg.free;
      if (t.pro && t.pro.text === t.arg.text && t.pro.pro) old.pro = t.pro.pro;
      t.argsWas = (Array.isArray(t.argsWas) ? t.argsWas : []).concat([old]).slice(-ARGS_KEEP);
    }
    t.arg = a;
  }
  // The earlier arguments for other wordings than the current one, newest first.
  function earlierArgs(t) { return (Array.isArray(t && t.argsWas) ? t.argsWas : []).filter(function (x) { return x && x.text !== t.text && x.against; }).slice().reverse(); }
  // The kept case for, only if it was made for the words as they are now.
  function proFor(t) { return t && t.pro && t.pro.text === t.text && t.pro.pro ? t.pro : null; }
  function argRequest(text, by) {
    var who = cleanBy(by);
    return { instructions: ARG_INSTRUCTIONS, prompt: "The thought: \"" + String(text).trim().slice(0, 600) + "\"" + (who ? " (" + who + ")" : "") };
  }
  function tidyLine(s) {
    return String(s || "").replace(/\*\*/g, "").replace(/^[\s"'\u201c\u2018*:-]+|[\s"'\u201d\u2019*]+$/g, "").replace(/\s+/g, " ").trim();
  }
  // Reads "AGAINST: ... ASSUMES: ..." in any case, with or without line breaks or markdown. Null if either is missing.
  function parseArg(raw) {
    // 2.24.0: the model's way of saying this thought is not for arguing with.
    if (/^[\s"'*_]*skip\b/i.test(String(raw || ""))) return { skip: true };
    var s = String(raw || ""), a = s.search(/against\s*:/i), b = s.search(/assumes?\s*:/i), f = s.search(/free\s*:/i);
    if (a < 0 || b < 0 || b < a) return null;
    var against = tidyLine(s.slice(a, b).replace(/^[^:]*:/, "")), assumes = tidyLine(s.slice(b, f > b ? f : undefined).replace(/^[^:]*:/, ""));
    // 2.31.0: what the person would be let off, if the case against won. Optional: older answers and some replies lack it.
    var free = f > b ? tidyLine(s.slice(f).replace(/^[^:]*:/, "")) : "";
    if (free.length > 160) free = free.slice(0, 160).replace(/\s+\S*$/, "") + "\u2026";
    free = free.charAt(0).toLowerCase() + free.slice(1);
    if (against.length < 20 || assumes.length < 6) return null;
    if (against.length > 480) against = against.slice(0, 480).replace(/\s+\S*$/, "") + "\u2026";
    if (assumes.length > 220) assumes = assumes.slice(0, 220).replace(/\s+\S*$/, "") + "\u2026";
    // A one-letter start is nicer capitalised: "that what you decided..." reads as a fragment.
    assumes = assumes.charAt(0).toUpperCase() + assumes.slice(1);
    var out = { against: against, assumes: assumes }; if (free.length >= 6) out.free = free.replace(/\.$/, "");
    return out;
  }
  // The kept argument, only if it was made for the words as they are now.
  function argFor(t) { return t && t.arg && t.arg.text === t.text && t.arg.against && t.arg.assumes ? t.arg : null; }

  // 2.29.0: tuned on real misses (pairs that agreed, that were about different things, or that held a question).
  // Small on-device models follow examples better than rules, so the prompt shows what is and isn't a tension, and makes
  // the model name the conflict ("A says ... but B says ..."), which pairs that agree can't do.
  var TEN_INSTRUCTIONS = "You read a numbered list of thoughts one person keeps. Find two that are in real tension. " +
    "Two thoughts are a tension only if acting fully on one means acting against the other. " +
    "Test: could a person follow both at the same moment with no conflict at all? If yes, they are not a tension.\n" +
    "Tension: \"Speak your mind.\" / \"Hold your tongue.\"\n" +
    "Tension: \"Accept what you can't change.\" / \"Never settle.\"\n" +
    "Not a tension, they agree: \"Very little is needed to be happy.\" / \"Zoom out; it could be much worse.\"\n" +
    "Not a tension, different subjects: \"Avoid extremes.\" / \"Be a man and do it.\"\n" +
    "Not a tension, same words but no conflict: \"I panic when I'm not in charge.\" / \"Learn to follow well.\"\n" +
    "Give at most 1 pair, in exactly this form: <number> | <number> | A says ... but B says ...\n" +
    "If no pair is clearly a tension, answer NONE. NONE is a good answer.";
  // The second look at each pair: a choice of three, not yes or no, because a small model tends to agree with a question.
  var TEN_CHECK = "You compare two thoughts. Answer with one letter.\n" +
    "A: they agree, or say much the same thing.\n" +
    "B: they are about different things.\n" +
    "C: they pull in opposite directions about the same part of life, so acting fully on one goes against the other.";
  var TEN_BATCH = 12, TEN_BATCHES = 6, TEN_THEMED = 4, TEN_KEEP = 12, TEN_MAX_LEN = 280;
  // What can be paired: in rotation, not protective (2.26.0), not a question (a question claims nothing, so it can't
  // pull against anything), and not long (a poem or a page of notes holds many smaller thoughts) (2.29.0).
  function tensionPool(thoughts) {
    return thoughts.filter(function (t) {
      var x = t.text && t.text.trim();
      return !t.away && x && x.length <= TEN_MAX_LEN && !/\?["'\u201d\u2019)]*$/.test(x) && !protectedThought(x);
    });
  }
  function chunk(list, n, max, out) {
    for (var i = 0; i < list.length && out.length < max; i += n) { var b = list.slice(i, i + n); if (b.length >= 4) out.push(b); }
    return out;
  }
  // Today's batches, of 12. With themes (tags: {id: theme}), about two thirds come from inside one theme, where pairs are
  // about the same part of life, and the rest mix themes on purpose, because a tension across two parts of life is often
  // the one worth seeing. Without themes, all are mixed. Shuffled with a seed from the day, so different thoughts meet.
  function tensionBatches(thoughts, day, tags) {
    var pool = tensionPool(thoughts), seed = function (s) { return function (a, b) { return shuffleKey(a.id, s) - shuffleKey(b.id, s); }; };
    var out = [], byTheme = {};
    if (tags) pool.forEach(function (t) { var th = tags[t.id]; if (th) (byTheme[th] = byTheme[th] || []).push(t); });
    Object.keys(byTheme).sort(function (a, b) { return shuffleKey(a, "tt" + day) - shuffleKey(b, "tt" + day); }).forEach(function (th) {
      chunk(byTheme[th].sort(seed("ten" + th + day)), TEN_BATCH, TEN_THEMED, out);
    });
    out.forEach(function (b) { b.themed = true; });
    return chunk(pool.slice().sort(seed("ten" + day)), TEN_BATCH, TEN_BATCHES, out);
  }
  function short(t) { return t.text.replace(/\s+/g, " ").trim(); }
  // notPairs: up to 3 pairs the person marked "Not a tension", as [textA, textB], shown as more examples of a miss.
  function tensionRequest(batch, notPairs) {
    var extra = (notPairs || []).slice(-3).map(function (p) { return "Not a tension (this person said so): \"" + p[0].slice(0, 160) + "\" / \"" + p[1].slice(0, 160) + "\"\n"; }).join("");
    return { instructions: TEN_INSTRUCTIONS.replace("Give at most 1 pair", extra + "Give at most 1 pair"),
      prompt: batch.map(function (t, i) { return (i + 1) + ". " + short(t); }).join("\n") };
  }
  function tensionCheck(a, b) { return { instructions: TEN_CHECK, prompt: "1. " + short(a) + "\n2. " + short(b) }; }
  // Only C keeps a pair. Reads "C", "C.", "Answer: C", "(C)"; anything unclear drops it.
  function checkSaysTension(raw) {
    var m = String(raw || "").toUpperCase().match(/(?:^|[^A-Z])([ABC])(?![A-Z])/);
    return !!m && m[1] === "C";
  }
  // Reads "3 | 17 | why" lines (and forgiving forms like "3 and 17", "(3, 17)"). Each line gives at most one pair, both
  // numbers on the list and different. At most 1 (2.29.0). Returns [[idA, idB]].
  function parseTensions(raw, batch) {
    var out = [], seen = {};
    String(raw || "").split(/\n+/).forEach(function (line) {
      if (out.length >= 1) return;
      var m = line.match(/(\d{1,3})\D{1,12}?(\d{1,3})/); if (!m) return;
      var a = +m[1], b = +m[2];
      if (a === b || a < 1 || b < 1 || a > batch.length || b > batch.length) return;
      var k = Math.min(a, b) + "-" + Math.max(a, b); if (seen[k]) return; seen[k] = true;
      out.push([batch[a - 1].id, batch[b - 1].id]);
    });
    return out;
  }
  function tensionKey(a, b) { return a < b ? a + "|" + b : b + "|" + a; }
  // Adds new pairs to what is kept, newest first, never twice, at most TEN_KEEP. A pair the person has dismissed never
  // comes back. Returns how many were new.
  function mergeTensions(data, pairs, nowIso) {
    data.pairs = data.pairs || []; data.gone = data.gone || [];
    var have = {}, added = 0;
    data.pairs.forEach(function (p) { have[tensionKey(p.a, p.b)] = true; });
    data.gone.forEach(function (k) { have[k] = true; });
    pairs.forEach(function (p) {
      var k = tensionKey(p[0], p[1]); if (have[k]) return; have[k] = true;
      data.pairs.unshift({ a: p[0], b: p[1], at: nowIso }); added++;
    });
    data.pairs = data.pairs.slice(0, TEN_KEEP);
    return added;
  }
  // The pairs whose two thoughts are both still here and in rotation.
  function liveTensions(data, store) {
    return ((data && data.pairs) || []).filter(function (p) { return own(store, p.a) && own(store, p.b) && !store[p.a].away && !store[p.b].away; });
  }

  // ---- The day's insight (2.29.0) ----
  // One finding from Insights as a sentence for the top of Your thoughts: { lead, n, tail } (n is shown in bold, or null),
  // chosen by the day from what Insights can truly say. Null when there is nothing yet.
  var BUCKET_WORDS = ["early in the morning", "in the morning", "in the afternoon", "in the evening", "at night"];
  function insightLine(d, day) {
    if (!d) return null;
    var c = [], pl = function (n, one, many) { return n === 1 ? one : many; };
    if (d.turning && d.turning.length) c.push({ lead: "", n: d.turning.length, tail: pl(d.turning.length, " thought you used to skip, you now stay with.", " thoughts you used to skip, you now stay with.") });
    if (d.livedCount) c.push({ lead: "You put away ", n: d.livedCount, tail: pl(d.livedCount, " thought in the last 30 days.", " thoughts in the last 30 days.") });
    if (d.rewrites && d.rewrites.length) c.push({ lead: "You reworded ", n: d.rewrites.length, tail: pl(d.rewrites.length, " thought.", " thoughts.") });
    if (d.avoiding && d.avoiding.length) c.push({ lead: "", n: d.avoiding.length, tail: pl(d.avoiding.length, " thought you've skipped often lately.", " thoughts you've skipped often lately.") });
    if (d.when && !/spread/.test(d.when.head) && BUCKET_WORDS[d.when.top]) c.push({ lead: "You stay longest with your thoughts " + BUCKET_WORDS[d.when.top] + ".", n: null, tail: "" });
    if (d.voiceTop && d.voiceTop.length) c.push(d.voiceTop[0].who ? { lead: d.voiceTop[0].who + " holds you longest.", n: null, tail: "" } : { lead: "Your own thoughts hold you longest.", n: null, tail: "" });
    if (!c.length) return null;
    return c[shuffleKey("ins", String(day || "")) % c.length];
  }

  // ---- Old wording, reasons, and Insights (2.17.0) ----
  // When a thought is reworded, the words it had are kept (the last 5), so Insights can show how it changed.
  var WAS_KEEP = 5;
  function reword(t, text, now) {
    if (!text || text === t.text) return false;
    t.was = (Array.isArray(t.was) ? t.was : []).concat([{ text: t.text, at: now.toISOString() }]).slice(-WAS_KEEP);
    t.text = text; return true;
  }
  function visitsAt(t) { return realVisits(t).filter(function (v) { return v.at && isFinite(Date.parse(v.at)); }); }
  function sat(v) { return v.kind === "thought" || v.kind === "worked"; }
  var BUCKETS = [["early morning", "4 to 8 am", 4, 8], ["morning", "8 am to noon", 8, 12], ["afternoon", "noon to 5 pm", 12, 17], ["evening", "5 to 9 pm", 17, 21], ["night", "9 pm to 4 am", 21, 28]];
  function bucketOf(h) { var x = h < 4 ? h + 24 : h; for (var i = 0; i < BUCKETS.length; i++) if (x >= BUCKETS[i][2] && x < BUCKETS[i][3]) return i; return 4; }
  function shortDate(ms) { return new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric" }); }
  function plural(n, one, many) { return n + " " + (n === 1 ? one : many); }
  // Everything Insights shows, counted from what the person did. Each part is empty when there isn't enough to say
  // something true; the page shows only the parts that have something.
  function insights(store, log, now) {
    var T = now.getTime(), DAY = 86400000, all = list(store), out = {};
    // Turning points: skipped at least 3 times (most of the time) before the last two weeks, and sat with since.
    var cut14 = T - 14 * DAY;
    out.turning = all.filter(function (t) { return !t.away; }).map(function (t) {
      var v = visitsAt(t), before = v.filter(function (x) { return Date.parse(x.at) < cut14; }), after = v.filter(function (x) { return Date.parse(x.at) >= cut14; });
      var sk = before.filter(function (x) { return x.kind === "skipped"; }).length, st = after.filter(sat).length;
      return sk >= 3 && sk / before.length >= 0.6 && st >= 1 ? { t: t, line: "Skipped " + plural(sk, "time", "times") + " before " + shortDate(cut14) + ". Sat with it " + (st === 1 ? "once" : st + " times") + " since.", k: st * 100 + sk } : null;
    }).filter(Boolean).sort(function (a, b) { return b.k - a.k; }).slice(0, 3);
    // What you've lived: put away in the last 30 days, newest first, with the reason if one was given.
    var cut30 = T - 30 * DAY;
    var lived = all.filter(function (t) { var a = t.away ? Date.parse(t.away) : NaN; return isFinite(a) && a >= cut30 && a <= T + DAY; })
      .sort(function (a, b) { return a.away < b.away ? 1 : -1; });
    out.livedCount = lived.length;
    out.livedWhy = lived.filter(function (t) { return !!t.awayWhy; }).length;
    out.lived = lived.slice(0, 40).map(function (t) {
      var n = (t.thinks || 0) + (t.works || 0);
      return { t: t, why: t.awayWhy || "", line: n ? "Sat with it " + (n === 1 ? "once" : n + " times") + " first." : "Put away " + shortDate(Date.parse(t.away)) + "." };
    });
    // Rewrites: the words it started with, and the words it has now. Newest change first.
    out.rewrites = all.filter(function (t) { return Array.isArray(t.was) && t.was.length && t.was[0].text && t.was[0].text !== t.text; })
      .sort(function (a, b) { var x = a.was[a.was.length - 1].at || "", y = b.was[b.was.length - 1].at || ""; return x < y ? 1 : -1; })
      .slice(0, 20).map(function (t) { return { t: t, was: t.was[0].text, times: t.was.length }; });
    // Still avoiding: skipped 4 or more times in the last three weeks.
    var cut21 = T - 21 * DAY;
    out.avoiding = all.filter(function (t) { return !t.away; }).map(function (t) {
      var n = visitsAt(t).filter(function (x) { return x.kind === "skipped" && Date.parse(x.at) >= cut21; }).length;
      return n >= 4 ? { t: t, line: "Skipped " + n + " times in three weeks.", k: n } : null;
    }).filter(Boolean).sort(function (a, b) { return b.k - a.k; }).slice(0, 3);
    // When you think: the time of day of the longer visits (30 s or more, or an edit). Needs 8 or more.
    var real = (log || []).filter(function (e) { return e && !e.undone && e.at && isFinite(Date.parse(e.at)) && e.kind !== "review"; });
    var sits = real.filter(sat), counts = [0, 0, 0, 0, 0];
    sits.forEach(function (e) { counts[bucketOf(new Date(e.at).getHours())]++; });
    if (sits.length >= 8) {
      var top = counts.indexOf(Math.max.apply(null, counts)), share = counts[top] / sits.length;
      out.when = { counts: counts, labels: BUCKETS.map(function (b) { return b[0]; }), top: top,
        line: share >= 0.35 ? "Most of your longer visits happen in the " + BUCKETS[top][0] + " (" + BUCKETS[top][1] + ")." : "Your longer visits are spread through the day.",
        // 2.19.0: the same, as a finding and the line under it
        head: share >= 0.35 ? "You think best in the " + BUCKETS[top][0] + "." : "Your longer visits are spread through the day.",
        sub: share >= 0.35 ? "Most of your longer visits happen from " + BUCKETS[top][1] + "." : "No one time of day stands out yet." };
    } else out.when = null;
    // Whose words hold you: the share of visits that were longer, by who said it. Needs 5 visits for a voice to count.
    var by = {};
    real.forEach(function (e) { var t = own(store, e.id) ? store[e.id] : null; if (!t) return; var k = (cleanBy(t.by) || "").split(",")[0].replace(/^after\s+/i, "").trim(); var r = by[k] || (by[k] = { n: 0, s: 0 }); r.n++; if (sat(e)) r.s++; });
    var voices = Object.keys(by).filter(function (k) { return by[k].n >= 5; }).map(function (k) { return { who: k, rate: by[k].s / by[k].n, n: by[k].n }; })
      .sort(function (a, b) { return b.rate - a.rate || b.n - a.n; });
    // "After Carl Jung" is a credit line, not a name: the person is Carl Jung. A voice has to hold a fifth of its
    // visits to be called one you stay with (2.18.0).
    var name = function (w) { return w ? w.split(",")[0].replace(/^after\s+/i, "").trim() : "your own thoughts"; };
    out.voices = [];
    if (voices.length >= 2 && voices[0].rate >= 0.2) {
      var hi = voices[0], lo = voices[voices.length - 1];
      out.voices.push("You stay with " + name(hi.who) + " most: " + Math.round(hi.rate * 100) + "% of visits.");
      if (hi.rate - lo.rate >= 0.15 && name(lo.who) !== name(hi.who)) out.voices.push("You move fastest past " + name(lo.who) + ".");
    }
    out.sits = sits.length;
    // 2.19.0: the voices as a list for the finding: who, and the share of their visits you stayed with.
    out.voiceTop = out.voices.length ? voices.slice(0, 5).map(function (v) { return { who: v.who ? name(v.who) : "", pct: Math.round(v.rate * 100) }; }) : [];
    out.any = !!(out.turning.length || out.lived.length || out.rewrites.length || out.avoiding.length || out.when || out.voices.length);
    return out;
  }

  // 2.36.0: Scales Full. Free to use; Argue with it, Tensions, Themes and Your week are Scales Full ($6.99, once).
  // Everyone has 14 days of all of it from the day the app was first downloaded (Apple's own record, so a reinstall does
  // not restart it). The iPhone app reports { owned, since }; this turns that into a state. It never locks on a missing
  // or doubtful answer: no date, no answer or an odd clock reads as "unknown" or as the trial, never as locked.
  var FULL_TRIAL_DAYS = 14, FULL_PRICE = "$6.99";
  function fullState(info, now) {
    if (!info || typeof info !== "object") return { state: "unknown", daysLeft: null };
    if (info.owned) return { state: "owned", daysLeft: null };
    var since = info.since ? Date.parse(info.since) : NaN, t = now instanceof Date ? now.getTime() : NaN;
    if (isNaN(since) || isNaN(t)) return { state: "unknown", daysLeft: null };
    if (t < since) return { state: "trial", daysLeft: FULL_TRIAL_DAYS };
    var left = Math.ceil((since + FULL_TRIAL_DAYS * 86400000 - t) / 86400000);
    return left > 0 ? { state: "trial", daysLeft: Math.min(left, FULL_TRIAL_DAYS) } : { state: "locked", daysLeft: 0 };
  }
  function fullOpen(st) { return !st || st.state !== "locked"; }
  function fullLine(st) {
    if (!st || st.state === "unknown") return "";
    if (st.state === "owned") return "Yours for good";
    if (st.state === "trial") return st.daysLeft === 1 ? "Trial: last day" : "Trial: " + st.daysLeft + " days left";
    return "Trial ended";
  }

  // ---- Thought card (2.39.0, 1.3) ----
  // A picture of one thought to text or post: the thought, who said it if the person wants, and a quiet Scales line.
  // Notes, arguments and history never go on it. Drawn on the phone; nothing leaves it except the picture shared.
  var CARD_LOOKS = {
    pistachio: { name: "Pistachio", ground: "#B9C9A3", ink: "#2A1E2E", muted: "#3E4830", line: "rgba(42,30,46,0.16)" },
    plum: { name: "Plum", ground: "#3B2240", ink: "#F1E9D8", muted: "#BBA7BE", line: "rgba(241,233,216,0.16)" },
    stone: { name: "Stone", ground: "#23262B", ink: "#EEEAE2", muted: "#A5A39D", line: "rgba(238,234,226,0.14)" }
  };
  var CARD_SIZES = {
    square: { w: 1080, h: 1080, pad: 100, top: 110, foot: 150, max: 84, min: 40 },
    story: { w: 1080, h: 1920, pad: 92, top: 240, foot: 330, max: 92, min: 44 }
  };
  function wrapLines(text, width, measure) {
    var words = String(text).replace(/\s+/g, " ").trim().split(" "), lines = [], cur = "";
    words.forEach(function (w) {
      var tryLine = cur ? cur + " " + w : w;
      if (!cur || measure(tryLine) <= width) { cur = tryLine; return; }
      lines.push(cur); cur = w;
    });
    if (cur) lines.push(cur);
    return lines;
  }
  // measure(text, px) returns the width of text set in Geist 600 at px. Returns the size and lines that fit the space
  // left for the thought, shrinking from max to min; at min the lines are kept as they are (1500 characters can't fit).
  function cardLayout(text, by, size, measure) {
    var S = CARD_SIZES[size] || CARD_SIZES.square, width = S.w - S.pad * 2, byH = by ? 84 : 0;
    var room = S.h - S.top - S.foot - byH - 40, px = S.max, lines;
    for (; px >= S.min; px -= 2) {
      lines = wrapLines(text, width, function (t) { return measure(t, px); });
      if (lines.length * Math.round(px * 1.16) <= room) break;
    }
    if (px < S.min) { px = S.min; lines = wrapLines(text, width, function (t) { return measure(t, px); }); }
    var lh = Math.round(px * 1.16), maxLines = Math.max(1, Math.floor(room / lh));
    if (lines.length > maxLines) { lines = lines.slice(0, maxLines); lines[maxLines - 1] = lines[maxLines - 1].replace(/\s*\S*$/, "") + "\u2026"; }
    return { px: px, lh: lh, lines: lines, size: size in CARD_SIZES ? size : "square" };
  }
  function cardLook(theme) { return theme === "stone" ? "stone" : "pistachio"; }

  // Human-readable Markdown of every thought: the words, who said it, the note, linked thoughts, and the kept argument.
  // JSON backups stay the restore format; this is for Notes, Obsidian, or any writing app.
  // 2.39.1: each thought appears once (no heading that repeats it), thoughts are set apart by a rule, and a line that
  // would read as Markdown (a heading, a list, a quote) is escaped so the words come through as written.
  function mdSafe(text) {
    return String(text).split("\n").map(function (ln) {
      return ln.replace(/^(\s*)([#>*+-])(?=\s|$)/, "$1\\$2").replace(/^(\s*\d+)([.)])(?=\s|$)/, "$1\\$2");
    }).join("\n");
  }
  function markdownExport(store) {
    var thoughts = list(store || {}).slice().sort(function (a, b) {
      return (a.created || "") < (b.created || "") ? -1 : (a.created || "") > (b.created || "") ? 1 : 0;
    }).filter(function (t) { return t && t.text; });
    var first = function (id) { return mdSafe(String(store[id].text).split("\n")[0]); };
    var blocks = thoughts.map(function (t) {
      var lines = [mdSafe(t.text)];
      if (t.by) lines.push("", "*" + mdSafe(t.by) + "*");
      if (t.note) lines.push("", mdSafe(t.note));
      if (t.grewFrom && store[t.grewFrom] && store[t.grewFrom].text) lines.push("", "Grew from: " + first(t.grewFrom));
      if (t.ledTo && store[t.ledTo] && store[t.ledTo].text) lines.push("", "Led to: " + first(t.ledTo));
      var arg = argFor(t), pro = proFor(t);
      if (arg) {
        lines.push("", "Against it: " + mdSafe(arg.against));
        if (arg.assumes) lines.push("Assumes: " + mdSafe(arg.assumes));
        if (pro) lines.push("For it: " + mdSafe(pro.pro));
      }
      if (t.away) lines.push("", "_Put away_");
      return lines.join("\n");
    });
    return "# Scales\n\n" + blocks.join("\n\n---\n\n") + "\n";
  }

  var api = { VERSION: VERSION, reword: reword, insights: insights, WAS_KEEP: WAS_KEEP, argRequest: argRequest, parseArg: parseArg, argFor: argFor, insightLine: insightLine, argForRequest: argForRequest, parseFor: parseFor, proFor: proFor, keepArg: keepArg, earlierArgs: earlierArgs, tensionBatches: tensionBatches, tensionRequest: tensionRequest, tensionPool: tensionPool, tensionCheck: tensionCheck, checkSaysTension: checkSaysTension, parseTensions: parseTensions, mergeTensions: mergeTensions, liveTensions: liveTensions, tensionKey: tensionKey, TEN_KEEP: TEN_KEEP,
    standing: standing, standingName: standingName, STANDINGS: STANDINGS, libraryGroups: libraryGroups, justSeen: justSeen, sinceLabel: sinceLabel, nudgeLine: nudgeLine, ageDays: ageDays, ageLabel: ageLabel, historyLine: historyLine, SKIP_MAX_MS: SKIP_MAX_MS, THOUGHT_MIN_MS: THOUGHT_MIN_MS, IDLE_MS: IDLE_MS, SKIP_GAP: SKIP_GAP, AVOID_PER_DAY: AVOID_PER_DAY, shuffleKey: shuffleKey,
    dayKey: dayKey, addDays: addDays, classify: classify, nextGap: nextGap, recordVisit: recordVisit, breatheMode: breatheMode, weight: weight,
    make: make, addInbox: addInbox, INBOX_TEXT_MAX: INBOX_TEXT_MAX, protectedThought: protectedThought, looksQuoted: looksQuoted, SET_PER_DAY: SET_PER_DAY, addSet: addSet, removeSet: removeSet, fromSet: fromSet, addStarters: addStarters, splitBy: splitBy, parseImport: parseImport, importThoughts: importThoughts, IMPORT_PER_DAY: IMPORT_PER_DAY, themeSample: themeSample, parseThemes: parseThemes, matchTheme: matchTheme, themeWeek: themeWeek, weekFacts: weekFacts, onTrial: onTrial, clearPutAway: clearPutAway, clearable: clearable, bookmarked: bookmarked, recentlyAdded: recentlyAdded, NEW_DAYS: NEW_DAYS, list: list, inRotation: inRotation, putAway: putAway, dueToday: dueToday, DAY_SIZE: DAY_SIZE, isNew: isNew, todayLog: todayLog, nextCard: nextCard, sessionPos: sessionPos, waiting: waiting, EVENTS_MAX: EVENTS_MAX, track: track, mergeEvents: mergeEvents, snapshot: snapshot, soonest: soonest,
    nextDue: nextDue, nextBack: nextBack, logVisit: logVisit, LOG_MAX: LOG_MAX, restoreFrom: restoreFrom, mergeLog: mergeLog, whenLabel: whenLabel,
    FULL_TRIAL_DAYS: FULL_TRIAL_DAYS, FULL_PRICE: FULL_PRICE, fullState: fullState, fullOpen: fullOpen, fullLine: fullLine,
    CARD_LOOKS: CARD_LOOKS, CARD_SIZES: CARD_SIZES, cardLayout: cardLayout, cardLook: cardLook, wrapLines: wrapLines, markdownExport: markdownExport };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.ScalesNext = api;
})(this);
