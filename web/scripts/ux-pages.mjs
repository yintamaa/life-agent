import { checkHandoff } from "./ux-handoff.mjs";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";

// Enumerate the application's real views and tabs against synthetic data only.
// Leave all approvals, deliveries, external sends and account actions untouched.
export async function auditPages(page, origin, out, width, failures) {
  const report = [];
  const thumbnails = [];
  const flows = [];
  const measures = [];
  const measure = (id, value, expected) => measures.push({ id, value, expected });
  const main = page.locator("main.main");
  const go = async route => {
    await page.goto(origin + "/#/" + route);
    await page.waitForFunction(key => location.hash.startsWith("#/" + key), route);
  };
  const record = async (name, selector, screenshot = true) => {
    const root = page.locator(selector).first();
    await root.waitFor({ state: "visible", timeout: 3500 });
    if (name === "today") await page.locator(".home-headline").filter({ hasNotText: "正在看一圈" }).waitFor();
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    const summary = await root.evaluate(el => {
      el = el.closest("dialog") || el.closest(".desk-v2") || el.closest("main, .session-page") || el;
      const controls = [...el.querySelectorAll("button, input, select, textarea, a, summary")].filter(e => e.getClientRects().length);
      const label = e => (e.getAttribute("aria-label") || e.innerText || e.title || e.placeholder || "").trim().slice(0, 45);
      return {
        controls: controls.length,
        compact: controls.filter(e => e.matches("button, a, summary, select") && !e.disabled &&
          Math.min(e.offsetWidth, e.offsetHeight) < (innerWidth < 761 ? 40 : 34))
          .map(e => ({ name: label(e), class: e.className, size: Math.min(e.offsetWidth, e.offsetHeight) })),
        unnamed: controls.filter(e => !label(e) && !e.labels?.length && !e.querySelector("title")).length,
        small: controls.filter(e => Math.min(e.offsetWidth, e.offsetHeight) < 24).map(label).slice(0, 10),
        overflow: Math.max(0, document.documentElement.scrollWidth - innerWidth, el.scrollWidth - el.clientWidth),
        alerts: [...el.querySelectorAll("[role=alert]")].map(label),
      };
    });
    if (summary.alerts.length && name !== "knowledge-error") failures.push(width + " " + name + " 出现异常提示");
    if (summary.overflow > 2) failures.push(width + " " + name + " 横向溢出 " + summary.overflow);
    report.push({ name, ...summary });
    if (screenshot) {
      const png = await page.screenshot({ path: resolve(out, width + "-" + name + ".png"), animations: "disabled" });
      if (["desk-today", "desk-chat", "desk-team", "today", "search", "xiaoci", "personal", "messages", "agents", "memory", "dev", "settings", "session", "native", "codex"].includes(name))
        thumbnails.push({ name, png: png.toString("base64") });
    }
  };
  const startCounting = () => page.evaluate(() => {
    if (window.actionCount === undefined) {
      window.actionCount = 0;
      for (const event of ["click", "keydown"]) document.addEventListener(event, e => {
        if (e.type === "click" ? e.detail > 0 : ["Enter", "Escape", "Tab", " "].includes(e.key)) window.actionCount++;
      }, true);
    }
    window.actionCount = 0;
  });
  async function visit(route, selector, action, name = route.split("?")[0]) {
    const start = failures.length;
    let count = 0;
    try {
      await go(route);
      await startCounting();
      await record(name, selector);
      await action?.();
      count = await page.evaluate(() => window.actionCount || 0);
    } catch (error) {
      failures.push(width + " " + name + " " + error.message.slice(0, 180));
      if (await page.locator("dialog[open]").count()) await page.keyboard.press("Escape");
    }
    flows.push({ name, actions: count, passed: failures.length === start, failures: failures.slice(start) });
  }
  async function tabs(name) {
    const list = main.locator(".page-head .tabs button.tab:visible");
    const count = await list.count();
    if (!count) throw Error("未渲染标签");
    for (let i = 0; i < count; i++) {
      const tab = list.nth(i);
      await tab.click({ timeout: 2500 });
      await page.waitForFunction(index => document.querySelectorAll("main .page-head .tabs button.tab")[index]?.classList.contains("is-active"), i, { timeout: 2000 });
      await record(name + "-" + i, "main.main", true);
    }
  }
  await visit("today", ".home", async () => {
    await page.evaluate(async () => {
      const { api, isMock } = await import("/src/api.ts");
      if (!isMock()) throw Error("新会话只允许模拟测试");
      const original = api.createTask;
      window.restoreFirst = () => { api.createTask = original; };
      window.firstMessages = [];
      api.createTask = async body => {
        window.firstMessages.push(body.instruction);
        return { id: "t261119-d4e5f6" };
      };
    });
    if (width < 761) {
      await page.getByRole("button", { name: "更多页面" }).tap();
      await record("more", "dialog.more-pages");
      await page.locator("dialog.more-pages").getByText("新建会话").tap();
    } else {
      await page.locator(".rail-fold").click();
      if (await page.locator(".rail-primary").isVisible()) throw Error("工作台未收起");
      await page.locator(".rail-fold").click();
      await page.locator(".rail-create").click();
    }
    await record("new-session", ".new-session");
    try {
      const first = page.getByLabel("第一条消息");
      if (await page.evaluate(() => window.firstMessages.length)) throw Error("打开空白页时提前创建任务");
      await first.fill("第一行");
      await first.press("Shift+Enter");
      await first.pressSequentially("ok");
      await first.press("Enter");
      await page.locator(".session-page .composer").waitFor({ timeout: 3500 });
      if (await page.evaluate(() => location.hash !== "#/session?id=t261119-d4e5f6" ||
          window.firstMessages.length !== 1 || window.firstMessages[0] !== "第一行\nok")) throw Error("首条消息未正确进入会话");
      await page.goBack();
      await page.locator(".home").waitFor();
    } finally {
      await page.evaluate(() => window.restoreFirst());
    }
    await go("new");
    await checkHandoff(page, width, "new", failures, record, measure);
    await page.keyboard.press("Control+k");
    await record("search", "dialog.session-search[open]");
    const sources = page.getByRole("group", { name: "搜索来源" });
    const labels = await sources.locator("button").allTextContents();
    if (labels.length !== 3) throw Error("来源筛选项缺失");
    for (const name of [labels[1], labels[2], labels[0]]) {
      await sources.getByRole("button", { name, exact: true }).click();
      if (await sources.locator('[aria-pressed=true]').innerText() !== name) throw Error("来源切换失败");
      if (width > 760 && await page.locator('.rail-agents select[aria-label="会话来源"] option:checked').textContent() !== name)
        throw Error("侧栏与搜索来源不同步");
    }
    await page.keyboard.press("Escape");
  });
  await visit("today", ".home", async () => {
    await page.evaluate(async () => {
      const { mock } = await import("/src/mock.ts");
      const { api } = await import("/src/api.ts");
      const original = mock.outside();
      const items = ["A", "B"].map((id, i) => ({ ...original[0], id: "cursor-" + id,
        title: "定位样本" + id, state: "idle", updated_at: new Date(Date.now() - i * 1000).toISOString() }));
      window.replaceRows = n => {
        api.outside = async () => structuredClone([...original, ...items.slice(0, n)]);
        window.dispatchEvent(new Event("audit-refresh"));
      };
      window.replaceRows(2);
    });
    await page.keyboard.press("Control+k");
    const search = page.getByLabel("查找会话", { exact: true });
    await search.fill("定位样本");
    const rows = page.locator(".session-results .agent-row");
    await rows.nth(1).waitFor();
    await search.press("ArrowDown");
    await page.locator(".is-cursor .agent-row").filter({ hasText: "定位样本B" }).waitFor();
    await page.evaluate(() => window.replaceRows(1));
    await rows.nth(1).waitFor({ state: "detached" });
    await search.press("Enter");
    if (page.url().includes("session?") || !await search.isVisible()) throw Error("目标移除后回车误开其他会话");
    await record("search-removed", ".session-target");
    await search.press("ArrowDown");
    await search.press("Enter");
    await page.waitForURL(/cursor-A/);
  }, "search-refresh");
  await page.evaluate(async () => {
    const { api } = await import("/src/api.ts");
    const { mock } = await import("/src/mock.ts");
    api.outside = async () => structuredClone(mock.outside());
    window.dispatchEvent(new Event("audit-refresh"));
  });
  await visit("xiaoci", ".assistant", async () => {
    if (await main.locator(".assistant-tabs:visible").count()) await tabs("assistant");
    const progress = main.getByRole("tab", { name: /任务进度/ });
    if (await progress.count()) await progress.click();
    const toggle = main.locator("button.wall-title");
    const edge = async target => {
      const position = { x: 3, y: 3 };
      if (width < 761) await target.tap({ position });
      else await target.click({ position });
    };
    const expanded = await toggle.getAttribute("aria-expanded");
    await edge(toggle);
    await main.locator('button.wall-title[aria-expanded=' + (expanded !== "true") + ']').waitFor();
    const size = await toggle.boundingBox();
    const position = { x: size.width - 3, y: size.height / 2 };
    if (width < 761) await toggle.tap({ position });
    else await toggle.click({ position });
    await main.locator('button.wall-title[aria-expanded=' + expanded + ']').waitFor();
    await toggle.press("Shift+Tab");
    await toggle.focus();
    if (!await toggle.evaluate(e => e.matches(":focus-visible") && getComputedStyle(e).outlineStyle !== "none"))
      throw Error("已完成缺少键盘焦点");
    const team = main.getByRole("tab", { name: "团队分工" });
    if (await team.count()) await team.click();
    await edge(main.locator(".role-board a"));
    await page.waitForURL("**/#/agents?tab=resident");
  });
  await visit("personal", ".pt-list", async () => {
    const list = main.locator(".pt-list");
    await list.getByLabel("新待办").fill("模拟待办");
    await list.getByLabel("新待办").press("Enter");
    await list.getByText("编辑", { exact: true }).click();
    await list.getByLabel("编辑标题").fill("修改后");
    await list.getByLabel("编辑标题").press("Enter");
    const item = list.getByRole("checkbox", { name: "修改后" });
    await item.click();
    await item.waitFor({ state: "detached" });
    await list.getByRole("button", { name: /已完成/ }).click();
    await item.waitFor();
    if (!await item.isChecked()) throw Error("待办完成状态丢失");
    await item.click();
    await item.waitFor({ state: "detached" });
    await list.getByRole("button", { name: /待处理/ }).click();
    await item.waitFor();
    await list.getByText("交给 Agent", { exact: true }).click();
    await checkHandoff(page, width, "todo", failures, record, measure);
  });
  await visit("messages", ".inbox-sources", async () => {
    await main.locator(".conv-row").first().click();
    await record("message-thread", ".thread-head");
    await main.locator(".thread-head .btn-agent").click();
    await checkHandoff(page, width, "message", failures, record, measure);
    if (width < 761) {
      await go("today");
      await main.locator(".home").waitFor();
      await go("messages");
      await main.locator(".inbox-sources").waitFor();
    }
    const filters = main.locator(".inbox-filters");
    const more = filters.locator(".inbox-toggle");
    const choices = filters.locator("button[aria-pressed]");
    if (await choices.count() !== 9) throw Error("会话筛选缺项");
    for (let i = 0; i < 9; i++) {
      const choice = choices.nth(i);
      if (!await choice.isVisible()) await more.click();
      await choice.click();
      if (await choice.getAttribute("aria-pressed") !== "true") throw Error("会话筛选未生效");
      await record("messages-" + i, "main.main", true);
    }
  });
  await visit("messages?channels=1", "dialog[open], .modal-scrim", async () => {
    if (await main.locator(".channel-catalog").count() || await main.getByText("可接入渠道").count())
      failures.push(width + " 未验收渠道被推荐");
    await page.keyboard.press("Escape");
    await page.locator(".channel-guide-button:focus").waitFor().catch(() => failures.push(width + " 渠道关闭焦点丢失"));
    if (page.url().includes("channels=")) failures.push(width + " 渠道关闭后刷新会重开");
  }, "channels");
  await visit("agents?tab=resident", ".agent-library", () => tabs("agents"));
  await visit("memory", ".memory-page", async () => {
    const query = main.getByLabel("搜索知识");
    await query.fill("恢复");
    await record("knowledge-error", ".memory-retry");
    await main.getByRole("button", { name: "重试", exact: true }).click();
    await main.getByRole("heading", { name: "会话恢复" }).waitFor();
    if (await query.inputValue() !== "恢复" || await main.locator(".memory-retry").count()) throw Error("重试丢失关键词或旧错误残留");
    await record("knowledge-recovered", ".memory-list");
    await main.getByRole("button", { name: "编辑", exact: true }).click();
    await record("knowledge-editor", "dialog[open]");
    await page.keyboard.press("Escape");
    await query.fill("");
    await tabs("memory");
  });
  await visit("memory?tab=library", ".memory-page", async () => {
    await main.locator(".page-head .tabs button.tab").filter({ hasText: "知识库" }).click();
    const input = main.getByLabel("搜索全库");
    await input.fill("重试样本");
    const retry = main.getByRole("button", { name: "重试", exact: true });
    await retry.click({ timeout: 2500 });
    await main.getByText(/第2次失败/).waitFor();
    await retry.click();
    await main.locator(".memory-retry, .query-wait").waitFor({ state: "detached" });
    if (await input.inputValue() !== "重试样本" || !await input.evaluate(e => e === document.activeElement))
      throw Error("知识库重试丢失条件或焦点 ");
    await record("library-recovered", ".library-find");
    const clear = main.getByRole("button", { name: "清除搜索", exact: true });
    if (await clear.count()) {
      await clear.click();
      if (await input.inputValue() || !await input.evaluate(e => e === document.activeElement))
        throw Error("清除搜索后未回到输入框");
    }
  }, "library-retry");
  await visit("dev", ".studio", async () => {
    await main.getByText("查看事件内容").first().click();
    await record("dev-detail", ".studio-card details[open]");
    await main.getByText("接入仓库", { exact: true }).first().click();
    await record("dev-connect", "dialog[open]");
    await page.keyboard.press("Escape");
    await tabs("dev");
  });
  await visit("settings", ".pref-browser, .settings-page", async () => {
    if (await main.locator(".pref-index").count()) {
      await main.locator(".pref-index a[href$='=general']").click();
      await record("settings-browser", ".settings-page .pref-fields");
      await main.getByRole("button", { name: "返回设置" }).click();
      await main.locator(".pref-index").waitFor();
    } else if (await main.locator(".pref-browser").count()) {
      for (const id of ["general", "assistant", "messages", "notifications"]) {
        await go("settings?section=" + id);
        await record("settings-" + id, ".pref-browser[data-detail=true] .pref-detail");
      }
    } else if (await main.locator(".settings-page summary").count()) {
      await main.locator(".settings-page summary").first().click();
      await record("settings-browser", ".settings-page details[open]");
    }
  });
  await visit("session?id=t261119-d4e5f6", ".session-page .composer", async () => {
    await page.evaluate(async () => {
      const { api } = await import("/src/api.ts");
      window.inputs = [];
      api.taskInput = async (id, text) => window.inputs.push({ id, text });
    });
    const draft = page.getByLabel("继续会话", { exact: true });
    await draft.fill("任务继续");
    await draft.press("Enter");
    if (!await page.evaluate(() => window.inputs.length === 1 && window.inputs[0].text === "任务继续"))
      throw Error("任务回车未提交");
  }, "session");
  const outside = await page.evaluate(async () => {
    const { mock } = await import("/src/mock.ts");
    const { api } = await import("/src/api.ts");
    const o = mock.outside()[0];
    o.control = { channel: "peer", lease: "mock", owner_input: true };
    window.sends = [];
    api.outsideControl = async (_, __, body) => { window.sends.push(body); };
    window.dispatchEvent(new Event("audit-refresh"));
    return "x:" + encodeURIComponent(o.node) + ":" + o.id;
  });
  await visit("session?id=" + encodeURIComponent(outside), ".native-composer", async () => {
    const input = page.getByLabel("发给原会话");
    await input.press("Enter");
    await input.fill("第一行");
    await input.press("Shift+Enter");
    await input.pressSequentially("abc");
    await input.dispatchEvent("keydown", { key: "Enter", isComposing: true });
    if (await page.evaluate(() => window.sends.length)) throw Error("空值或选词误发");
    await input.press("Enter");
    if (!await page.evaluate(() => window.sends.length === 1 && window.sends[0].action === "owner" &&
        window.sends[0].text === "第一行\nabc")) throw Error("原会话回车与主按钮行为不一致");
    await page.evaluate(async () => {
      const { mock } = await import("/src/mock.ts");
      const { api } = await import("/src/api.ts");
      const o = mock.outside()[0];
      api.outside = async () => structuredClone(mock.outside());
      window.connection = async (lease, reconnect, change = {}) => {
        o.control = { channel: "peer", lease, reconnect, owner_input: true, ...change };
        window.dispatchEvent(new Event("online"));
      };
      window.connection(undefined, "recover");
    });
    const status = page.locator(".outside-controls");
    await page.locator('[data-connection="waiting"]').waitFor();
    await input.fill("等待发送");
    await input.press("Enter");
    await input.press("Enter");
    await record("reconnecting", ".delivery-wait");
    await page.evaluate(() => window.connection("restored"));
    await page.waitForFunction(() => window.sends.length === 2);
    if (!await page.evaluate(() => window.sends[1].text === "等待发送" && window.sends[1].lease === "restored"))
      throw Error("恢复后提交错误");
    for (const action of ["取消", "换身份"]) {
      await page.evaluate(() => window.connection(undefined, "recover"));
      await page.locator('[data-connection="waiting"]').waitFor();
      await input.fill(action);
      await input.press("Enter");
      await status.getByText("取消发送", { exact: true }).waitFor();
      if (action === "取消") await input.press("Escape");
      await page.evaluate(owner_input => window.connection("new", undefined, { owner_input }), action === "取消");
      await page.locator('[data-connection="ready"]').waitFor();
      await page.locator(".delivery-wait").waitFor({ state: "detached" });
      if ((await input.inputValue()) !== action || await page.evaluate(() => window.sends.length !== 2))
        throw Error("取消或身份变化后误发");
    }
    await page.evaluate(() => window.connection(undefined, "recover"));
    await page.locator('[data-connection="waiting"]').waitFor();
    await input.fill("超时保留");
    await input.press("Enter");
    await status.getByText(/连接超时/).waitFor({ timeout: 5000 });
    await page.evaluate(() => window.connection("late"));
    await page.locator('[data-connection="ready"]').waitFor();
    if (await input.inputValue() !== "超时保留") throw Error("超时丢失草稿");
    await page.evaluate(() => window.connection());
    await page.waitForFunction(() => window.sends.some(s => s.action === "attach"), null, { timeout: 3000 });
    await page.evaluate(() => window.connection("final"));
    await page.locator('[data-connection="ready"]').waitFor();
    await status.getByText("断开连接", { exact: true }).click();
    await page.evaluate(() => window.connection());
    await status.getByText("重新连接", { exact: true }).waitFor();
    await input.press("Enter");
    await status.getByText(/已手动断开/).waitFor();
    if (await page.evaluate(() => window.sends.map(s => s.action).join() !== "owner,owner,attach,detach"))
      throw Error("主动断开后重连或重复发送");
  }, "native");
  const codex = await page.evaluate(async () => {
    const { mock } = await import("/src/mock.ts");
    const { api } = await import("/src/api.ts");
    const source = mock.outside()[0];
    const o = { ...source, runtime: "codex", state: "idle", title: "模拟代码会话",
      id: "codex:mock-session", control: { channel: "app-server", lease: "sample" } };
    mock.outside().push(o);
    window.postKeys = [];
    api.outsideNative = async () => ({ revision: 1 });
    api.outsideControl = async (_, __, body, key) => {
      window.postKeys.push({ key, action: body.action });
      if (window.postKeys.length === 1) throw Error("回执丢失");
    };
    window.dispatchEvent(new Event("audit-refresh"));
    return "x:" + encodeURIComponent(o.node) + ":" + o.id;
  });
  await visit("session?id=" + encodeURIComponent(codex), ".native-composer [aria-label=添加图片]", async () => {
    const input = page.getByLabel("发给原会话");
    await input.fill("确认单次发送");
    await input.press("Enter");
    await record("lost-receipt", ".outside-controls .tl-error");
    if (await input.inputValue() !== "确认单次发送" || await page.evaluate(() => window.postKeys.length !== 1))
      throw Error("回执丢失后重发或丢稿");
    const reopen = async () => {
      await go("today");
      await main.locator(".home").waitFor();
      await go("session?id=" + encodeURIComponent(codex));
      await input.waitFor();
    };
    await reopen();
    if (await input.inputValue() !== "确认单次发送") throw Error("切页后未找回草稿");
    await input.press("Enter");
    await page.waitForFunction(() => window.postKeys.length === 2);
    if (!await page.evaluate(() => window.postKeys.every(p => p.action === "send" && p.key === window.postKeys[0].key)))
      failures.push(width + " 切页后重试没有复用请求编号");
    await page.evaluate(async () => {
      const { api } = await import("/src/api.ts");
      api.outsideControl = () => {
        window.sendCount = (window.sendCount || 0) + 1;
        return new Promise(done => { window.ack = done; });
      };
    });
    await input.fill("同文新意图");
    await input.press("Enter");
    await page.waitForFunction(() => !!window.ack);
    await reopen();
    await input.fill("新草稿");
    await input.press("Enter");
    if (await page.evaluate(() => window.sendCount !== 1)) failures.push(width + " 切页丢失发送锁");
    await input.fill("同文新意图");
    await page.evaluate(() => window.ack());
    await page.waitForFunction(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))));
    if (await input.inputValue() !== "同文新意图") throw Error("迟到回执误清新草稿");
    await record("draft-after-ack", ".native-composer");
    await page.evaluate(async () => {
      const { api } = await import("/src/api.ts");
      const { mock } = await import("/src/mock.ts");
      window.lostPosts = 0;
      api.outsideControl = async () => { window.lostPosts++; throw Error("模拟回执丢失"); };
      window.changeTurn = () => {
        mock.outside().find(o => o.id === "codex:mock-session").state = "working";
        window.dispatchEvent(new Event("online"));
      };
    });
    await input.press("Enter");
    await page.locator(".receipt-note").waitFor();
    await page.evaluate(() => window.changeTurn());
    await page.getByRole("button", { name: "排到下一轮", exact: true }).waitFor();
    await input.press("Enter");
    if (await page.evaluate(() => window.lostPosts !== 1)) throw Error("轮次变化后误重试");
    await record("receipt-changed", ".receipt-note");
  }, "codex");
  // The opt-in workspace has different navigation, layout and copy. Measure the
  // whole shell instead of counting only controls inside main.
  const baseline = failures.length;
  try {
    await page.goto(origin + "/?ui=2#/today");
    await startCounting();
    await record("desk-today", ".desk-v2 .desk-switch");
    await page.locator(".desk-trigger").click();
    await record("desk-overview", ".desk-drawer[open]");
    await page.keyboard.press("Escape");
    const rail = page.locator('.rail-agents select[aria-label="会话来源"]');
    if (width > 760) {
      const labels = await rail.locator("option").allTextContents();
      if (labels.length !== 3) throw Error("侧栏缺少会话来源");
      measure("desk.legacyOriginLabels", labels.filter(v => ["人工触发", "平台派生"].includes(v)).length, 0);
    }
    await page.locator(width > 760 ? ".rail-primary" : ".tabbar").getByRole("button", { name: /小刺/ }).click();
    await record("desk-chat", ".assistant-chat");
    measure("desk.teamVisibleInChat", Number(await page.locator(".role-board").isVisible()), 0);
    const draft = page.locator(".assistant-composer textarea");
    await draft.fill("保留这条草稿");
    const team = main.getByRole("tab", { name: "团队分工" });
    if (await team.count()) {
      await team.click();
      await record("desk-team", ".role-board");
      await main.getByRole("tab", { name: /任务进度/ }).click();
      await record("desk-progress", ".assistant-wall:visible");
      await main.getByRole("tab", { name: "对话", exact: true }).click();
    }
    if (await draft.inputValue() !== "保留这条草稿") throw Error("切换分工或任务进度后丢失草稿");
  } catch (error) {
    failures.push(width + " desk " + error.message.slice(0, 180));
  }
  flows.push({ name: "desk", actions: await page.evaluate(() => window.actionCount || 0), passed: failures.length === baseline, failures: failures.slice(baseline) });
  // Use this capture's PNGs, never stale files from a retried directory.
  if (thumbnails.length) {
    const jpeg = await page.evaluate(async ({ thumbnails, width }) => {
      const canvas = document.createElement("canvas");
      const columns = width < 760 ? 4 : 3;
      const w = width < 760 ? 252 : 496;
      const h = Math.round(w * innerHeight / width);
      canvas.width = columns * w;
      canvas.height = Math.ceil(thumbnails.length / columns) * (h + 28);
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#232528";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.font = "15px sans-serif";
      ctx.fillStyle = "#fff";
      for (const [index, { name, png }] of thumbnails.entries()) {
        const image = new Image();
        image.src = "data:image/png;base64," + png;
        await image.decode();
        const x = index % columns * w;
        const y = Math.floor(index / columns) * (h + 28);
        ctx.fillText(name, x + 8, y + 19);
        ctx.drawImage(image, x, y + 28, w, h);
      }
      return canvas.toDataURL("image/jpeg", 0.84).split(",")[1];
    }, { thumbnails, width });
    await writeFile(resolve(out, width + "-overview.jpg"), Buffer.from(jpeg, "base64"));
  }
  await writeFile(resolve(out, width + "-measures.json"), JSON.stringify(measures, null, 2));
  await writeFile(resolve(out, width + "-flows.json"), JSON.stringify(flows, null, 2));
  await writeFile(resolve(out, width + "-inventory.json"), JSON.stringify(report, null, 2));
}
