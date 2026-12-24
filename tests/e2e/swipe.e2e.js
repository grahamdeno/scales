// Browser check for the swipe (2.39.2): the next thought fades in once and never moves or fades again when it takes over.
// Run: node tests/e2e/swipe.e2e.js
const http = require("http"), fs = require("fs"), path = require("path");
const { chromium } = require("playwright");
const root = path.join(__dirname, "..", "..");
const types = { ".html": "text/html", ".js": "text/javascript", ".webmanifest": "application/manifest+json", ".png": "image/png", ".woff2": "font/woff2" };
const server = http.createServer((q, s) => {
  let p = decodeURIComponent(q.url.split("?")[0]); if (p.endsWith("/")) p += "index.html";
  const f = path.join(root, p);
  if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { s.writeHead(404); return s.end(); }
  s.writeHead(200, { "content-type": types[path.extname(f)] || "application/octet-stream" }); s.end(fs.readFileSync(f));
});
let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.log("FAIL", m); } else console.log("ok  ", m); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  await new Promise((r) => server.listen(0, r));
  const base = "http://127.0.0.1:" + server.address().port;
  const browser = await chromium.launch();
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true })).newPage();
  const errs = []; page.on("pageerror", (e) => errs.push(String(e)));
  await page.goto(base + "/"); await wait(500);
  // Four thoughts, each with a different shape: plain, a quote, a long one with a note, and one skipped often (bolder).
  await page.evaluate(() => {
    const store = {}, day = new Date(Date.now() - 3 * 864e5).toISOString();
    const add = (id, o) => { store[id] = Object.assign({ id, text: id, note: "", by: "", created: day, due: "2026-01-01", away: null, skips: 0, thinks: 0, works: 0, seen: null, visits: [] }, o); };
    add("a", { text: "Patience over speed." });
    add("b", { text: "Most problems are smaller than the dread before them.", by: "Someone, A Book" });
    add("c", { text: "A longer thought that runs past ninety characters, so it is set in the smaller size and wraps on to several lines.", note: "A note under it.\nOn two lines." });
    add("d", { text: "Skipped often.", skips: 4, visits: [1, 2, 3, 4].map((n) => ({ at: day, ms: 2000, kind: "skipped" })) });
    localStorage.setItem("scales.next.thoughts.v1", JSON.stringify(store));
    localStorage.setItem("scales.next.log.v1", "[]"); localStorage.setItem("scales.next.ui.v1", JSON.stringify({ nudged: true, learnedUp: true, learnedDown: true }));
  });
  await page.reload(); await wait(900);
  // One move, watched frame by frame: how visible the next thought is, and where its words sit.
  const move = (dy) => page.evaluate((dy) => new Promise((done) => {
    const $ = (id) => document.getElementById(id), stage = $("stage"), before = $("words").textContent, frames = [];
    const ev = (t, y) => stage.dispatchEvent(new PointerEvent(t, { clientX: 190, clientY: y, pointerId: 1, bubbles: true }));
    ev("pointerdown", 400); for (let i = 1; i <= 6; i++) ev("pointermove", 400 + dy * i / 6); ev("pointerup", 400 + dy);
    const t0 = performance.now();
    (function look() {
      const real = !$("carry").hidden && $("words").textContent !== before, box = real ? $("carry") : $("peek"), w = real ? $("words") : $("peekWords");
      const r = w.getBoundingClientRect(), all = [...box.children].filter((c) => !c.hidden).map((c) => c.textContent + "|" + Math.round(c.getBoundingClientRect().top));
      frames.push({ t: performance.now() - t0, real, o: box.hidden ? 0 : +getComputedStyle(box).opacity, top: r.top, left: r.left, w: getComputedStyle(w).fontWeight, all: all.join("/") });
      if (performance.now() - t0 < 1100) requestAnimationFrame(look); else done(frames);
    })();
  }), dy);
  for (const [name, dy] of [["swipe up", -200], ["pull down", 260], ["swipe up again", -200]]) {
    const f = await move(dy), seen = f.findIndex((x) => x.o >= 0.9), took = f.findIndex((x) => x.real), last = f[f.length - 1];
    ok(took > 0 && f.length > 20, name + ": the next thought takes over (" + f.length + " frames)");
    const low = Math.min(...f.slice(seen).map((x) => x.o));
    ok(seen >= 0 && low >= 0.9, name + ": once it shows, it never fades again (lowest " + low.toFixed(2) + ")");
    const moved = Math.max(...f.slice(took).map((x) => Math.hypot(x.top - last.top, x.left - last.left)));
    ok(moved < 1, name + ": it does not move after taking over (" + moved.toFixed(1) + " px)");
    const pre = f[took - 1];
    ok(Math.abs(pre.top - last.top) < 2 && pre.all.split("/").length === last.all.split("/").length && pre.w === last.w, name + ": it waits in the same place, with the same lines and weight (" + pre.all + " / " + last.all + ")");
    await wait(300);
  }
  // The day ends at 30: with exactly 30 thoughts nothing is left to keep going with, so it names the day; with 31 it offers more.
  for (const n of [30, 31]) {
    await page.evaluate((n) => {
      const C = window.ScalesNext, now = new Date(), store = {}, log = [];
      for (let i = 0; i < n; i++) { const t = C.make("Thought " + i, now); store[t.id] = t; if (i < 30) C.logVisit(log, { id: t.id, at: now.toISOString(), ms: 3000, kind: "skipped", how: "next", pile: "due" }); }
      localStorage.setItem("scales.next.thoughts.v1", JSON.stringify(store)); localStorage.setItem("scales.next.log.v1", JSON.stringify(log));
      localStorage.setItem("scales.next.ui.v1", JSON.stringify({ nudged: true, learnedUp: true, learnedDown: true }));
    }, n);
    await page.reload(); await wait(700);
    const sub = await page.textContent("#emptySub"), keep = await page.isVisible("#earlyBtn");
    ok(n === 30 ? sub === "Next one back tomorrow." && !keep : /Keep going/.test(sub) && keep, n + " thoughts, 30 met: " + sub + " Keep going " + (keep ? "shown" : "not shown"));
  }
  ok(errs.length === 0, "no page errors " + errs.join(" | "));
  await browser.close(); server.close();
  console.log(fails ? fails + " FAILED" : "ALL PASSED"); process.exit(fails ? 1 : 0);
})();
