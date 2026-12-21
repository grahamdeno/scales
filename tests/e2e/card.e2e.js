// Browser check for 1.3 (2.39.0): Share as a card, the keyboard, and Argue with it telling a refusal from a SKIP.
// Run: node tests/e2e/card.e2e.js   (a stand-in plays the iPhone app and records what the page asks of it)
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
const ago = (d) => new Date(Date.now() - d * 86400000).toISOString();
const day = new Date(Date.now() - 4 * 3600000).toISOString().slice(0, 10);
const LONG = "Genuine insight and mass approval are fundamentally incompatible. ".repeat(9).trim();
const mk = (id, text, by) => ({ id, text, by: by || "", note: "", created: ago(10), due: day, away: null, skips: 0, thinks: 0, works: 0, seen: ago(2), visits: [{ at: ago(2), kind: "seen", ms: 22000 }] });

async function open(browser, base, st, cur) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const page = await ctx.newPage(); const errs = []; page.on("pageerror", (e) => errs.push(String(e)));
  await page.addInitScript((o) => {
    window.__m = []; window.__ans = { text: "AGAINST: x is not always so. It can fail.\nASSUMES: that x holds.", err: "" };
    window.webkit = { messageHandlers: { scales: { postMessage: (m) => {
      window.__m.push(m);
      if (m.type === "aiStatus") setTimeout(() => window.scalesAI("available"), 10);
      if (m.type === "full") setTimeout(() => window.scalesFull && window.scalesFull({ owned: true }), 10);
      if (m.type === "ai") { window.__lastInstr = m.instructions; const a = /test a thought/.test(m.instructions) ? window.__ans : { text: "FOR: It holds often enough to keep, and dropping it costs something real.", err: "" };
        setTimeout(() => window.scalesAIResult(m.id, a.text, a.err), 30); }
    } } } };
    window.scalesNative = { build: "70" };
    if (!sessionStorage.getItem("s")) { localStorage.clear(); localStorage.setItem("scales.next.thoughts.v1", JSON.stringify(o.st)); localStorage.setItem("scales.next.ui.v1", JSON.stringify({ nudged: true, cur: o.cur })); sessionStorage.setItem("s", "1"); }
  }, { st, cur });
  await page.goto(base + "/?native=1"); await page.waitForFunction(() => typeof window.scalesKeyboard === "function");
  await page.waitForTimeout(600);
  return { page, errs, ctx };
}
const imgSize = (page) => page.evaluate(() => new Promise((r) => { const im = new Image(); im.onload = () => r([im.naturalWidth, im.naturalHeight]); im.onerror = () => r(null); im.src = document.querySelector("#cardImg").src; }));

(async () => {
  await new Promise((r) => server.listen(0, r));
  const base = "http://127.0.0.1:" + server.address().port;
  const browser = await chromium.launch();

  // 1. Share as a card: drawn from Edit, three looks, two sizes, who said it, Share and Save image go to the app.
  {
    const st = { a: mk("a", "People are not disturbed by things, but by the views they take of them.", "Epictetus, The Enchiridion") };
    const { page, errs, ctx } = await open(browser, base, st, "a");
    await page.click("#words"); await page.waitForTimeout(600);
    ok(await page.locator("#cardBtn").isVisible() && (await page.textContent("#cardBtn")).trim() === "Share", "card: Edit offers Share");
    await page.click("#cardBtn"); await page.waitForTimeout(900);
    ok(await page.locator("#cardPage.open").count() === 1, "card: Share as a card opens as its own page");
    ok(/^data:image\/png/.test(await page.getAttribute("#cardImg", "src") || ""), "card: the preview is a drawn PNG");
    ok(JSON.stringify(await imgSize(page)) === "[1080,1080]", "card: square is 1080 by 1080");
    ok((await page.getAttribute('[data-card-look="pistachio"]', "aria-checked")) === "true", "card: the look starts from the app's colors (Pistachio)");
    const sq = await page.getAttribute("#cardImg", "src");
    await page.click('[data-card-look="plum"]'); await page.waitForTimeout(600);
    ok((await page.getAttribute("#cardImg", "src")) !== sq && (await page.getAttribute('[data-card-look="plum"]', "aria-checked")) === "true", "card: Plum redraws the card");
    await page.click('[data-card-size="story"]'); await page.waitForTimeout(600);
    ok(JSON.stringify(await imgSize(page)) === "[1080,1920]", "card: story is 1080 by 1920");
    ok(await page.locator("#cardBySec").isVisible(), "card: Who said it shows when the thought has one");
    const withBy = await page.getAttribute("#cardImg", "src");
    await page.click('[data-card-by="0"]'); await page.waitForTimeout(600);
    ok((await page.getAttribute("#cardImg", "src")) !== withBy, "card: Hide takes who said it off the card");
    await page.evaluate(() => { window.__m.length = 0; });
    await page.click("#cardShare"); await page.waitForTimeout(200);
    const sh = await page.evaluate(() => window.__m.filter((m) => m.type === "shareImage"));
    ok(sh.length === 1 && sh[0].png.length > 1000 && !/^data:/.test(sh[0].png), "card: Share hands the iPhone app the picture (base64 PNG)");
    await page.click("#cardSave"); await page.waitForTimeout(200);
    ok((await page.evaluate(() => window.__m.filter((m) => m.type === "saveImage").length)) === 1, "card: Save image asks the iPhone app to add it to Photos");
    await page.evaluate(() => window.scalesImageSaved({ ok: true })); await page.waitForTimeout(50);
    ok((await page.textContent("#cardNote")).trim() === "Saved to Photos.", "card: the app's answer shows on the page");
    await page.evaluate(() => window.scalesImageSaved({ ok: false })); await page.waitForTimeout(50);
    ok(/Couldn't save to Photos/.test(await page.textContent("#cardNote")), "card: a refused save says so and points to Share");
    await page.click("#cardBack"); await page.waitForTimeout(500);
    ok(await page.locator("#cardPage.open").count() === 0 && await page.locator("#vEdit").isVisible(), "card: back returns to Edit");
    ok(errs.length === 0, "card: no page errors " + errs.join(" | "));
    await ctx.close();
  }

  // 2. A thought with no byline: Who said it is not offered.
  {
    const { page, errs, ctx } = await open(browser, base, { b: mk("b", "Rest is part of the work.") }, "b");
    await page.click("#words"); await page.waitForTimeout(600); await page.click("#cardBtn"); await page.waitForTimeout(700);
    ok(!(await page.locator("#cardBySec").isVisible()), "card: no Who said it choice without a byline");
    ok(errs.length === 0, "card (no byline): no page errors " + errs.join(" | "));
    await ctx.close();
  }

  // 3. The keyboard: Edit stops above it and a long thought scrolls inside its own field; the library makes room.
  {
    const { page, errs, ctx } = await open(browser, base, { c: mk("c", LONG), d: mk("d", "Rest is part of the work.") }, "c");
    await page.click("#words"); await page.waitForTimeout(600);
    await page.evaluate(() => window.scalesKeyboard(330)); await page.waitForTimeout(150);
    const k = await page.evaluate(() => {
      const f = document.querySelector("#vEdit .sheetform"), t = document.querySelector("#editText"), r = f.getBoundingClientRect(), v = document.querySelector("#vEdit").getBoundingClientRect();
      return { kb: document.documentElement.classList.contains("kb"), bottom: Math.round(v.bottom - r.bottom), fieldH: t.clientHeight, fieldScroll: t.scrollHeight, formH: f.clientHeight, ov: getComputedStyle(t).overflowY };
    });
    ok(k.kb && k.bottom === 402, "keyboard: Edit stops above Keep/Done, which sit just above the keyboard (" + k.bottom + ")");
    const done = await page.evaluate(() => {
      const b = document.querySelector("#editDone").getBoundingClientRect();
      return { bottom: Math.round(window.innerHeight - b.bottom), visible: b.bottom < window.innerHeight - 330 };
    });
    ok(done.visible && done.bottom >= 330, "keyboard: Done stays above the keyboard (" + done.bottom + ")");
    ok(k.fieldH <= k.formH && k.fieldScroll > k.fieldH && k.ov === "auto", "keyboard: a long thought fits above it and scrolls inside its field (" + k.fieldH + "/" + k.fieldScroll + ")");
    await page.evaluate(() => { const t = document.querySelector("#editText"); t.scrollTop = 0; });
    ok((await page.evaluate(() => { const t = document.querySelector("#editText"); t.scrollTop = 0; return t.getBoundingClientRect().top; })) > 0, "keyboard: the first line can be brought into view, below the top of the screen");
    await page.click("#noteBtn"); await page.waitForTimeout(200);
    const noteKb = await page.evaluate(() => {
      const form = document.querySelector("#vEdit .sheetform"), thought = document.querySelector("#editText"), note = document.querySelector("#editNote");
      const fr = form.getBoundingClientRect(), tr = thought.getBoundingClientRect(), nr = note.getBoundingClientRect();
      return {
        pad: parseFloat(getComputedStyle(form).paddingTop) || 0,
        thoughtTop: Math.round(tr.top), formTop: Math.round(fr.top),
        noteVisible: nr.bottom <= fr.bottom + 1 && nr.top >= fr.top - 1,
        clip: getComputedStyle(form).webkitMaskImage || getComputedStyle(form).maskImage,
        scrolled: form.classList.contains("scrolled")
      };
    });
    ok(noteKb.pad >= 12, "keyboard: Edit keeps a top inset while the note is being typed (" + noteKb.pad + ")");
    ok(!noteKb.scrolled || /linear-gradient/.test(noteKb.clip || ""), "keyboard: Edit fades the top scroll edge so ascenders are not sliced");
    await page.evaluate(() => window.scalesKeyboard(0)); await page.waitForTimeout(150);
    ok(!(await page.evaluate(() => document.documentElement.classList.contains("kb"))), "keyboard: gone when it hides");
    await page.click("#editDone"); await page.waitForTimeout(600);
    await page.click("#strip"); await page.waitForTimeout(600);
    ok(await page.locator("#lib.open").count() === 1, "keyboard: the library is open");
    await page.evaluate(() => window.scalesKeyboard(330)); await page.waitForTimeout(100);
    const pad = await page.evaluate(() => getComputedStyle(document.querySelector("#libList")).paddingBottom);
    ok(pad === "354px", "keyboard: the list gets room to scroll its last rows above it (" + pad + ")");
    ok(errs.length === 0, "keyboard: no page errors " + errs.join(" | "));
    await ctx.close();
  }

  // 4. Argue with it: questions argue the premise; Apple refusing is a plain miss; only SKIP shows the safety note.
  {
    const q = "Which of my habits would I choose again if I were starting today?";
    const { page, errs, ctx } = await open(browser, base, { e: mk("e", q) }, "e");
    await page.evaluate(() => { window.__ans = { text: "", err: "guardrailViolation" }; });
    await page.click("#words"); await page.waitForTimeout(600); await page.click("#argBtn"); await page.waitForTimeout(500);
    ok(/question takes for granted/.test(await page.evaluate(() => window.__lastInstr || "")), "argue: the instructions argue a question's premise");
    ok(await page.locator("#argPage.open").count() === 1 && /Couldn't argue with this one just now/.test(await page.textContent("#apAgainst")) && await page.locator("#apRetry").isVisible(), "argue: Apple refusing is a plain miss with Try again");
    ok(!(await page.locator("#argSafe").isVisible()) && !/988/.test(await page.textContent("#argPage")), "argue: no safety note for a refusal");
    await page.evaluate(() => { window.__ans = { text: "SKIP", err: "" }; }); await page.click("#apRetry"); await page.waitForTimeout(500);
    ok(await page.locator("#argPage.open").count() === 0 && await page.locator("#argSafe").isVisible(), "argue: the model's SKIP still shows the safety note");
    ok(errs.length === 0, "argue: no page errors " + errs.join(" | "));
    await ctx.close();
  }

  // 5. (2.39.1) The phone's real appearance wins over a darkened web view; Edit offers only Done while typing; a long
  //    field fades at its bottom edge while there is more below.
  {
    const { page, errs, ctx } = await open(browser, base, { c: mk("c", LONG) }, "c");
    await page.evaluate(() => window.scalesAppearance("light"));
    await page.emulateMedia({ colorScheme: "dark" }); await page.waitForTimeout(100);
    const g1 = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--ground").trim());
    ok(/^#b9c9a3$/i.test(g1) || g1 === "var(--pist)", "appearance: the web view going dark keeps the reading ground pistachio when the phone is Light (" + g1 + ")");
    await page.evaluate(() => window.scalesAppearance("dark")); await page.waitForTimeout(50);
    ok((await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--ground").trim())) === "#3B2240", "appearance: the phone in Dark makes it plum");
    await page.emulateMedia({ colorScheme: "light" }); await page.evaluate(() => window.scalesAppearance("light"));
    await page.click("#words"); await page.waitForTimeout(600);
    ok(await page.locator("#editDelete").isVisible(), "edit: Delete shows with the keyboard down");
    await page.evaluate(() => window.scalesKeyboard(330)); await page.waitForTimeout(200);
    ok(!(await page.locator("#editDelete").isVisible()) && await page.locator("#editDone").isVisible(), "edit: only Done while typing");
    ok(await page.evaluate(() => document.querySelector("#editText").classList.contains("more")), "edit: a long thought fades at the bottom while there is more below");
    await page.evaluate(() => { const t = document.querySelector("#editText"); t.scrollTop = t.scrollHeight; t.dispatchEvent(new Event("scroll")); }); await page.waitForTimeout(100);
    ok(!(await page.evaluate(() => document.querySelector("#editText").classList.contains("more"))), "edit: no fade once scrolled to the end");
    await page.evaluate(() => window.scalesKeyboard(0)); await page.waitForTimeout(150);
    ok(await page.locator("#editDelete").isVisible(), "edit: Delete returns when the keyboard goes");
    ok(errs.length === 0, "2.39.1: no page errors " + errs.join(" | "));
    await ctx.close();
  }

  await browser.close(); server.close();
  console.log(fails ? fails + " FAILED" : "ALL PASSED"); process.exit(fails ? 1 : 0);
})();
