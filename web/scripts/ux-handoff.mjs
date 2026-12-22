// Exercise actual entry points with the mock API only. Never resolve a real task.
export async function checkHandoff(page, width, entry, failures, record, measure) {
  const fresh = entry === "new";
  const root = fresh ? ".new-session" : "dialog.handoff[open]";
  const pending = root + "[aria-busy=true]";
  const dialog = page.locator(root);
  const goal = dialog.getByLabel(fresh ? "第一条消息" : "任务目标");
  const submit = dialog.locator(fresh ? ".first-tools .btn-primary" : ".handoff-foot .btn-primary");
  const mock = await page.evaluate(async () => {
    const { api } = await import("/src/api.ts");
    if (!window.uxFixtures) return false;
    const original = api.createTask;
    window.restoreCreate = () => { api.createTask = original; };
    window.submissions = [];
    api.createTask = (body, key) => new Promise((_, reject) => {
      window.submissions.push({ body, key });
      window.rejectCreate = () => reject(new Error("模拟派活中断"));
    });
    return true;
  });
  if (!mock) throw Error("派活验证要求隔离测试环境");
  const fail = message => failures.push(width + " " + entry + " " + message);
  try {
    if (entry === "new") {
      if (!await goal.evaluate(el => el === document.activeElement && !el.value)) fail("首条消息未直接就绪");
      await dialog.locator(".session-model-picker .model-trigger").click();
      await dialog.getByRole("button", { name: "自定义模型 ID" }).click();
      await dialog.locator(".session-model-picker input").fill("sample-a");
    } else {
      await dialog.locator(".preset[aria-checked=true]").waitFor();
      if (entry === "message") await dialog.locator("input[type=number]").fill("12");
    }
    if (entry === "todo") {
      const team = dialog.getByRole("checkbox", { name: /团队模式/ });
      await team.check();
      const review = dialog.getByRole("checkbox", { name: /先看计划/ });
      if (await review.isChecked() || await submit.innerText() !== "生成计划并执行") fail("直接派活没有默认执行");
      await review.check();
      if (await submit.innerText() !== "只生成计划") fail("先看计划仍会直接执行");
      await review.uncheck();
      const leads = dialog.locator(".preset:enabled");
      await leads.nth(1).click();
      const transferred = !await review.isChecked();
      measure("todo.transferredAutoStart", Number(transferred), 0);
      if (transferred) fail("切换主持人后误继承自动分派");
      await leads.first().click();
      if (await review.isChecked()) fail("切回主持人后未恢复原选择");
      await team.uncheck();
      await team.check();
      if (!await review.isChecked()) fail("退出团队模式后仍保留自动分派");
      await team.uncheck();
    }
    await goal.fill("模拟派活 " + entry);
    await submit.waitFor();
    if (width < 760) await submit.tap();
    else await goal.press("Enter");
    await page.locator(pending).waitFor();
    const editable = await dialog.locator("select:enabled, .model-trigger:enabled, input:enabled, [role=radio]:enabled, textarea:read-write").count();
    measure(entry + ".editableWhileSending", editable, 0);
    if (editable) fail("等待时仍有 " + editable + " 个可改控件");
    const lostDuring = !await dialog.evaluate(el => el.contains(document.activeElement));
    measure(entry + ".lostDuring", Number(lostDuring), 0);
    if (lostDuring) fail("等待期间焦点离开弹窗");
    await page.keyboard.press(width < 760 ? "Meta+k" : "Control+k");
    const search = page.locator("dialog.session-search[open]");
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))));
    const stacked = await search.count();
    measure(entry + ".stackedSearch", stacked, 0);
    if (stacked) {
      fail("等待期间快捷键叠开搜索");
      await page.keyboard.press("Escape");
      await search.waitFor({ state: "detached" });
    }
    await page.keyboard.press("Enter");
    if (await page.evaluate(() => window.submissions.length !== 1)) fail("重复回车产生多个请求");
    await page.keyboard.press("Escape");
    await record("handoff-" + entry + "-pending", pending);
    async function reject() {
      await page.evaluate(() => window.rejectCreate());
      await dialog.getByRole("alert").filter({ hasText: fresh ? "发送未确认，草稿已保留" : "模拟派活中断" }).waitFor();
    }
    await reject();
    const lost = !await dialog.evaluate(el => el.contains(document.activeElement));
    measure(entry + ".lostFocus", Number(lost), 0);
    if (lost) fail("失败后焦点离开弹窗");
    if (await goal.inputValue() !== "模拟派活 " + entry || !await goal.isEditable()) fail("失败后草稿不可恢复");
    await submit.click();
    await reject();
    if (entry === "new") await dialog.locator(".session-model-picker input").fill("sample-b");
    else if (entry === "message") await dialog.locator("input[type=number]").fill("20");
    else await dialog.locator(".preset[aria-checked=false]:enabled").first().click();
    await submit.click();
    await reject();
    const calls = await page.evaluate(() => window.submissions);
    measure(entry + ".requests", calls.length, 3);
    const [a, b, c] = calls;
    if (calls.length !== 3 || !a.key || a.key !== b.key || c.key === a.key ||
        JSON.stringify(a.body) !== JSON.stringify(b.body) || JSON.stringify(a.body) === JSON.stringify(c.body))
      fail("重试或变更目标时操作号错误");
    if (entry === "new" && (a.body.model !== "sample-a" || c.body.model !== "sample-b")) fail("模型不一致");
    if (entry === "message" && (!a.body.conversation_id || a.body.context_messages !== 12 || c.body.context_messages !== 20)) fail("消息范围不一致");
    if (entry === "todo" && (!a.body.personal_id || a.body.agent === c.body.agent)) fail("待办对象不一致");
  } finally {
    await page.evaluate(() => { window.rejectCreate?.(); window.restoreCreate(); });
    if (fresh) await dialog.getByLabel("返回").click();
    else await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
  }
}
