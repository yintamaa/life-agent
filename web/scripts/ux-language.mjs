// Runs inside ux-pairing's disposable Hub. Its request guard rejects every write.
import assert from "node:assert/strict";

const toggle = page => page.locator(".language-toggle:visible");
const label = (page, name) => page.getByRole("button", { name, exact: true });

export async function checkLanguagePosition(page, description) {
  const button = toggle(page);
  assert.equal(await button.count(), 1, description);
  const brand = page.locator(".rail-top .brand");
  if (await brand.isVisible()) {
    const en = await page.locator("html").getAttribute("lang") === "en";
    assert.equal(await brand.innerText(), en ? "Moki" : "小刺 Moki", description);
    assert.equal(await brand.getAttribute("aria-label"), en ? "Moki home" : "小刺 Moki 首页", description);
    assert(await brand.locator(".brand-name").evaluate(node => node.scrollWidth <= node.clientWidth), description);
  }
  const box = await button.evaluate(node => {
    const { x, y, width, height, right } = node.getBoundingClientRect();
    const edge = node.closest(".desk-bar") ? document.querySelector(".desk-landscape").getBoundingClientRect().right : innerWidth;
    return { y, edge: edge - right, width, height, mobile: innerWidth <= 760,
      clear: [4, width / 2, width - 4].every(dx => node.contains(document.elementFromPoint(x + dx, y + height / 2))) };
  });
  assert(box.y >= 0 && box.y < 55 && box.edge >= 0 && box.edge <= 60 && box.clear &&
    box.width >= 44 && box.height >= (box.mobile ? 44 : 36), description + " " + JSON.stringify(box));
}

export async function checkLanguage(context, origin) {
  const page = await context.newPage();
  const other = await context.newPage();
  await page.goto(origin + "/#/new");
  await other.goto(origin + "/#/today");
  await label(other, "Switch to English").waitFor();
  const text = "今天\n发送\n{0} · English";
  const input = await page.getByLabel("第一条消息").elementHandle();
  await input.fill(text);
  const before = page.url();
  await label(page, "Switch to English").focus();
  await page.keyboard.press("Enter");
  await label(other, "切换到中文").waitFor();
  assert.equal(page.url(), before);
  assert.equal(await page.title(), "Moki");
  assert.equal(await page.locator("html").getAttribute("lang"), "en");
  assert.equal(await input.inputValue(), text);
  assert(await input.evaluate(el => el.isConnected), "editor must not remount");
  assert.equal(await page.getByLabel("First message").inputValue(), text);
  assert.equal(await toggle(page).innerText(), "中");
  assert.equal(await page.locator(".desk-pair").innerText(), "Pair device");
  await page.reload();
  assert.equal(await page.getByLabel("First message").inputValue(), text);
  await page.goto(origin + "/#/messages");
  await label(page, "Manage channels").waitFor();
  await label(other, "切换到中文").click();
  await label(page, "渠道管理").waitFor();
  assert.equal(await page.title(), "小刺 Moki");
  // A modal stays open while a second tab changes the language. Localize the
  // visible category, leaving both the API value and authored title intact.
  await page.goto(origin + "/#/memory");
  await label(page, "贡献知识").click();
  const editor = page.locator(".studio-dialog[open]");
  const kind = editor.locator("select");
  await kind.selectOption("偏好");
  await editor.getByLabel("标题").fill("今天");
  await label(other, "Switch to English").click();
  await editor.getByLabel("Category").waitFor();
  assert.equal(await kind.inputValue(), "偏好");
  assert.equal(await kind.locator("option:checked").innerText(), "Preferences");
  assert.equal(await editor.getByLabel("Title", { exact: true }).inputValue(), "今天");
  await label(other, "切换到中文").click();
  assert.equal(await editor.getByLabel("标题").inputValue(), "今天");
  await editor.getByRole("button", {name:"取消",exact:true}).click();
  await other.close();
  await page.goto(origin + "/#/settings");
  await page.getByRole("textbox", { name: "搜索设置" }).fill("静音");
  await page.locator(".pref-index a").filter({ hasText: "静音会话" }).click();
  await page.getByLabel("重要联系人", { exact: true }).fill("发送");
  await label(page, "Switch to English").click();
  assert.equal(await page.getByLabel("Priority contacts", { exact: true }).inputValue(), "发送");
  await label(page, "切换到中文").click();
  assert.equal(await page.getByLabel("重要联系人", { exact: true }).inputValue(), "发送");
  await page.close();

  const blocked = await context.newPage();
  await blocked.goto(origin + "/#/today");
  await blocked.evaluate(() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === "life-agent.language.v1") {
        Storage.prototype.setItem = set;
        throw new DOMException("Quota exceeded", "QuotaExceededError");
      }
      return set.call(this, key, value);
    };
  });
  await label(blocked, "Switch to English").click();
  await label(blocked, "Retry saving").click();
  await blocked.locator(".language-notice").waitFor({ state: "detached" });
  await blocked.reload();
  await label(blocked, "切换到中文").click();
  await blocked.close();
}
