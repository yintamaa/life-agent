// Exercise the actual panel at desktop and narrow sizes. Stub the controller
// inside this page only. No user clipboard, network service or grants required.
import assert from "node:assert/strict";

export async function checkPairingStates(context, origin, original) {
  const page = await context.newPage();
  const preset = "https://relay.example.org";
  const share = "life-agent:pair:3:MiXeD-fIXtuRe";
  const network = { ...original.Network, Interfaces: [], Host: "", Tailscale: "" };
  const state = { ...original, Network: network, DefaultRelay: "", Address: "", Managed: false };
  const posts = [];
  const wait = text => page.getByText(text, {exact: false}).first().waitFor();
  const click = id => page.locator("#" + id).click();
  function connection(online) {
    state.Status = online ? "中继在线" : "中继连接已断开，正在重试";
    state.Checks = [{Kind:"relay", State: online ? "online" : "offline"}];
  }
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {value: {
      async writeText(value) {
        if (!window.allowCopy) throw Error("denied");
        window.testCopy = value;
      },
    }});
  });
  await page.route("**/api/pairing", async route => {
    const request = route.request();
    if (request.method() === "POST") {
      const action = request.postDataJSON();
      if (action.Op === "browse") return route.fulfill({ json:state });
      posts.push(action);
      switch (action.Op) {
        case "relay":
          state.Managed = !!action.UseDefault;
          state.Address = action.Address || "";
          connection(false);
          break;
        case "check": connection(true); break;
        case "show-tail":
          if (!network.TailAvailable) return route.fulfill({status:400, body:"Tailscale unavailable"});
          Object.assign(network, {TailVisible:true, TailBeacon:"ABCDEF"});
          break;
        case "hide-tail":
          Object.assign(network, {TailVisible:false, TailBeacon:""});
          break;
        case "invite":
          Object.assign(network, {RelayOnly:true, Ready:false, Code:"012345678", Share:share,
            Until:new Date(Date.now() + 90000).toISOString()});
          break;
        case "cancel-invite":
          Object.assign(network, {Code:"", Share:"", Ready:false, RelayOnly:false});
          break;
        default: return route.abort();
      }
    }
    return route.fulfill({json:state});
  });
  try {
    await page.goto(origin + "/pairing");
    await wait("未找到直连网络");
    assert(await page.locator("#generate").isDisabled());
    await click("across");
    await wait("此版本暂未提供默认中继");
    assert(await page.locator("#useDefault").isHidden());
    await click("configure");
    assert(await page.locator("#server").evaluate(e => e === document.activeElement));
    assert(!(await page.locator("#alsoPrivate").isChecked()));
    state.DefaultRelay = preset;
    await page.reload();
    await wait("默认中继 · 未启用");
    await click("language");
    await wait("Default relay · Off");
    assert.equal(await page.locator("#origin").innerText(), "relay.example.org");
    assert.match(await page.locator("#crossHint").innerText(), /encrypted/);
    await click("language");
    assert.deepEqual(posts, []);
    await click("useDefault");
    await wait("默认中继 · 连接异常");
    assert.deepEqual(posts.pop(), {Op:"relay", Address:preset, UseDefault:true});
    assert(await page.locator("#generate").isHidden());
    await click("checkRelay");
    await wait("默认中继 · 可用");
    await click("generate");
    await wait("正在准备跨网邀请");
    assert.deepEqual(posts.pop(), {Op:"invite", Relay:true});
    assert(await page.locator("#phrase").isHidden());
    assert(await page.locator("#copyInvite").isHidden());
    network.Ready = true;
    await wait("012 345 678");
    for (const width of [320, 390, 768, 1280]) {
      await page.setViewportSize({width, height:800});
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    await click("copyInvite");
    await page.locator("#rawInvite").waitFor();
    assert.equal(await page.locator("#rawInvite").inputValue(), share);
    await page.setViewportSize({width:320, height:640});
    await click("language");
    await wait("Scan or paste the remote invitation");
    assert.equal(await page.locator("#phrase").innerText(), "012 345 678");
    assert.equal(await page.locator("#rawInvite").inputValue(), share);
    assert.match(await page.locator("#expires").innerText(), /Expires in \d+:\d\d/);
    assert.match(await page.locator("#notice").innerText(), /Clipboard access denied/);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await click("language");
    connection(false);
    await wait("中继暂不可用，正在重连");
    assert(await page.locator("#phrase").isHidden());
    assert(await page.locator("#copyInvite").isHidden());
    assert(await page.locator("#refreshCode").isDisabled());
    assert.equal(await page.locator("#rawInvite").inputValue(), "");
    connection(true);
    await wait("012 345 678");
    assert(await page.locator("#rawInvite").isHidden());
    assert.deepEqual(posts, [{Op:"check"}]);
    await page.evaluate(() => { window.allowCopy = true; });
    await click("copyInvite");
    await wait("邀请已复制");
    assert.equal(await page.evaluate(() => window.testCopy), share);
    assert(!page.url().includes(share));
    assert(!await page.evaluate(s => JSON.stringify(localStorage).includes(s), share));
    await click("cancelCode");
    await page.locator("#generate").waitFor();
    assert.deepEqual(posts.pop(), {Op:"cancel-invite"});
    assert.equal(await page.locator("#rawInvite").inputValue(), "");
    assert.equal(await page.locator("#qr").getAttribute("src"), null);
    page.once("dialog", dialog => dialog.accept());
    await click("stopRelay");
    await wait("已停用中继");
    assert.deepEqual(posts.pop(), {Op:"relay"});
    state.DefaultRelay = "";
    network.Interfaces = ["192.168.10.5", "100.64.33.5"];
    network.Tailscale = "";
    await page.reload();
    await click("across");
    await wait("改用同一网络");
    network.Tailscale = "100.64.33.5";
    await wait("改用 Tailscale 直连");
    await click("backLocal");
    await wait("已选 Tailscale");
    assert.equal(await page.locator("#network").inputValue(), network.Tailscale);
    await wait("这台 Hub 还没有配对手机");
    assert(await page.locator("#generate").evaluate(e => e === document.activeElement));
    assert.deepEqual(posts, [{Op:"check"}]);
    assert(await page.locator("#tailVisibility").isHidden());
    network.TailAvailable = true;
    await wait("在同账号 Tailscale 设备上持续显示");
    await click("keepTail");
    await wait("Tailscale · 小刺 ABCDEF");
    assert.deepEqual(posts.pop(), {Op:"show-tail", Address:network.Tailscale});
    assert(await page.locator("#keepTail").isChecked());
    assert(await page.locator("#tailOption").isHidden());
    assert(!network.Code);
    network.TailAvailable = false;
    network.TailBeacon = "";
    await wait("已暂停");
    await click("keepTail");
    await wait("已停止在 Tailscale 上显示");
    assert.deepEqual(posts.pop(), {Op:"hide-tail"});
    assert(!(await page.locator("#keepTail").isChecked()));
    assert(!network.Code);
    const phone = {ID:"phone", Mobile:true, Path:"lan", Name:"Phone", Verified:["lan"]};
    state.Peers = [phone];
    state.Auto = true;
    state.Checks = ["lan","tailscale"].map(Kind => ({Kind, State:"online"}));
    await wait("先在同一 Wi-Fi 下");
    await wait("本次优先用 Tailscale");
    await click("language");
    await wait("stay on the same Wi-Fi");
    await click("language");
    phone.Verified.push("tailscale");
    await wait("请用手机流量");
    state.Peers = [];
    state.Auto = false;
    state.Role = "node";
    state.Network = undefined;
    await page.reload();
    // The empty-state help follows a five-second search and a two-second poll.
    await page.locator("#findTailHelp").waitFor({timeout:10000});
    await page.locator("#digits").fill("012 345 678");
    await wait("请粘贴完整跨网邀请");
    await page.locator("#nearby button").click();
    assert.equal(await page.locator("#legacydigits").inputValue(), "012345678");
    assert(await page.locator("#address").evaluate(e => e === document.activeElement));
    assert.deepEqual(posts, [{Op:"check"}]);
  } finally {
    await page.close();
  }
}
