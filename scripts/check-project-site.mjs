// Run against the deployed site or a locally served Pages build.
// node scripts/check-project-site.mjs [site URL] [chromium|webkit]
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const base = new URL(process.argv[2] || "https://yintamaa.github.io/moki-xiaoci/");
const engine = process.argv[3] || "chromium";
assert(["chromium", "webkit"].includes(engine));
const playwright = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE || "playwright-core");
const browser = await playwright[engine].launch(engine === "chromium" ? { channel: "chrome" } : {});

async function check(width, scripts) {
  const page = await browser.newPage({
    viewport: { width, height: width < 600 ? 720 : 850 }, isMobile: width < 600,
    hasTouch: width < 600, javaScriptEnabled: scripts, reducedMotion: "reduce",
    colorScheme: width < 600 ? "dark" : "light",
  });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const locator = selector => page.locator(selector);
  const current = () => locator(".steps [aria-current=step]").getAttribute("href");
  const checkWidth = async () => assert(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
  try {
    // Drop the first request for a step. WebKit caches a failed request for the same URL.
    if (scripts) {
      await page.route("**/tour/result.webp", route => route.abort(), { times: 1 });
      await page.addInitScript(() => {
        Object.defineProperty(navigator, "clipboard", {
          value: { writeText: () => Promise.reject(new Error("Clipboard unavailable")) },
        });
      });
    }
    await page.goto(base.href);
    await checkWidth();
    assert.equal(await locator(".app").getAttribute("href"), await locator("a.download").getAttribute("href"));
    await locator(".watch").click();
    assert.equal(new URL(page.url()).hash, "#demo");
    const steps = locator(".steps a");
    assert.equal(await steps.count(), 5);
    if (scripts) {
      const toggle = locator(".toggle");
      assert.equal(await toggle.innerText(), "暂停演示");
      assert(await toggle.evaluate(el => el.getBoundingClientRect().bottom <= innerHeight));
      await toggle.click();
      for (const [index, name] of ["message", "dispatch", "approve", "result", "follow"].entries()) {
        await steps.nth(index).click();
        assert.equal(await current(), `tour/${name}.webp`);
        if (name === "result") await locator(".retry").click();
        await locator(".screen img").scrollIntoViewIfNeeded();
        await locator(".screen img").evaluate(image => image.decode());
        assert(await locator(".retry").isHidden());
        await checkWidth();
      }
      assert.equal(await toggle.innerText(), "重新播放");
      await locator(".next").click();
      assert.equal(await current(), "tour/message.webp");
      await locator(".previous").click();
      assert.equal(await current(), "tour/follow.webp");
      await locator(".actions .primary").click();
      await locator(".copy").click();
      assert.equal(await page.evaluate(() => getSelection().toString()), await locator(".command code").textContent());
      for (const id of ["update", "verify", "versions"]) {
        await page.goto(new URL("#" + id, base).href);
        await page.waitForFunction(id => document.getElementById(id).open, id);
        await checkWidth();
      }
    } else {
      assert(await locator(".transport").isHidden());
      assert(await locator(".copy").isHidden());
      await steps.last().click();
      assert.equal(page.url(), new URL("tour/follow.webp", base).href);
      await page.goBack();
      await locator("#update summary").click();
      assert(await locator("#update p").first().isVisible());
    }
    assert.deepEqual(errors, []);
    console.log(`${engine} ${width}px ${scripts ? "interactive" : "without JS"} OK`);
  } finally {
    await page.close();
  }
}

try {
  await Promise.all([check(1366, true), check(390, true), check(320, true), check(360, false)]);
} finally {
  await browser.close();
}
