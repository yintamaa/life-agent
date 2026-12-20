# Android App

> 2026-12-03 第一版。在 Android 15 模拟器上做过端到端验证，还没在真机和国产系统上跑过，见文末“验证记录”。

## 1. 它做什么

界面就是 hub 的网页（WebView 打开 hub 地址）。App 只做网页做不到的三件事：

| 能力 | 怎么做 | 为什么要原生 |
| --- | --- | --- |
| 采集短信 | 读系统短信库（收件箱和已发送），新短信几秒内上报；首次补采最近 30 天（可调），之后按游标读取全部新增，不论短信日期 | 网页和 iOS 都读不到短信 |
| 采集其他 App 的通知 | 通知使用权（NotificationListenerService），只收白名单里的 App | 同上 |
| 接收审批和任务提醒 | 前台服务和 hub 保持长连接（SSE），通知上直接点「允许 / 拒绝」（Android 12 起有，且需先解锁；Android 8–11 点开通知在 App 里审批；锁屏上只显示标题） | 国产手机多数没有 Google 推送服务，PWA 的 Web Push 收不到 |

扫码使用 ZXing 和 AndroidX Core，其余界面使用系统控件和 WebView。代码在 `android/`。

## 2. hub 侧配置

```yaml
device:
  enabled: true        # 打开设备上报接口；状态栏会多出「短信」「手机通知」两个来源
  # keep_otp: false    # 默认不存验证码
push:
  disabled: false      # 关掉推送时 App 收不到审批提醒
```

App 访问 hub 的方式和网页相同：

- **推荐**：手机装 Tailscale，hub 前面挂 `tailscale serve`。手机的 Tailscale 账号要在 `auth.tailscale.allowed_logins` 里，App 里的“访问令牌”留空。
- **不走 Tailscale**：在 hub 的 `auth.tokens` 里加一个令牌，填进 App。App 的接口请求带 `Authorization: Bearer`；内嵌网页带 `lifeagent_token` Cookie，因为网页自己发的请求加不了请求头。此时请用 https：填了 http 地址时，除 `*.ts.net`（Tailscale 的 MagicDNS 域名）和本机外都会在保存前弹窗确认，确认后才发出第一个请求。`100.x` 的 Tailscale IP 也会提示，因为运营商的共享地址也在这个段里，App 无法区分；建议填 MagicDNS 域名。
- **换 hub**：改了 hub 地址后，App 清空待上传队列、重置短信游标和推送续传位置，新 hub 从头补采；hub 地址、令牌和版本号作为一份配置一次写入、一次读取；队列里每条记录、推送续传位置和通知上的审批按钮都绑定到采集或下发时的版本号，所以无论切换时机如何，旧 hub 的令牌、积压数据和审批都不会发给新 hub。

## 3. 安装和首次设置

1. 打开[下载页](https://yintamaa.github.io/life-agent/)，用手机直接下载 `life-agent.apk`。在电脑上可以用手机系统相机扫描下载页的二维码。安装包由 [GitHub Releases](https://github.com/yintamaa/life-agent/releases) 提供。旧测试包签名不同时无法覆盖安装，先确认待上报数据已保存并记下连接设置，再自行决定是否卸载。正式包的[证书指纹](../android/release-cert.sha256)固定。
   - 首次打开会看到小刺。没有 Hub 时可点「离线体验」，用本地示例派活、退回草稿和模拟发送，无需授权。
   - 有 Hub 时，在电脑的「设置」里打开手机连接页（`/api/device/connect`），使用手机能访问的 HTTPS 地址生成二维码。App 点「扫码连接」，核对地址，验证后点「保存并连接」。扫码只传地址，手机须已通过 Tailscale 等网络授权。使用独立令牌请手动连接。
   - 连接后在顶部「待我审批」查看申请详情并确认批准或拒绝。设置里点「检查更新」访问 GitHub，发现新版后可用浏览器下载，安装由 Android 确认。
2. 在欢迎页点「手动连接」，填工作台地址和可选令牌，点「保存并连接」。首次验证通过后直接进入工作台，失败可修改重试。以后打开直达工作台。如需采集或提醒，再从工作台菜单打开「设置」，按需选择以下项目。
3. **短信**：点「授权读取短信和联系人」。联系人只用来把号码显示成名字，可以拒绝。
4. **通知**：点「打开通知使用权」，在系统页面里允许 life-agent；再点「选择采集哪些 App」调整白名单。
5. **保持在线**：允许显示通知、关闭电池优化、打开自启动。三项缺一项，国产系统都可能在锁屏后杀掉后台。
6. 点「发送测试通知」，手机弹出通知即说明长连接正常。

### 在本机预览上使用 USB

只监听本机的 hub 可以通过 USB 连接，无需开放局域网端口。先启用设备接口和推送。以下示例沿用新版预览的 7789 端口，其他端口可作为脚本的第一个参数传入。

1. 安装 Android SDK Platform-Tools，使用 USB 连接自己的 Android 设备，开启 USB 调试并在手机上确认电脑授权。
2. 在项目根目录运行 `./scripts/android-usb.sh`。脚本读取 `/api/device/info`，检查设备上报与提醒，随后建立同端口的 ADB 反向转发。多台设备需要先设置 `ANDROID_SERIAL`，已有冲突映射会保留。
3. 在已安装的 App 里将 hub 地址设为 `http://127.0.0.1:7789`，保存并连接。这里的本机地址依赖 USB 转发。**切换地址前先确认旧队列已上传**，换地址会清空旧队列并重新补采。若地址相同，直接从右上角菜单刷新。
4. 拔线后要重新建立转发。需要提前停止时运行 `adb reverse --remove tcp:7789`。同一手机上的应用也可能访问转发端口，请只在可信设备上临时使用。长期无线连接使用上面的受认证入口。

### 小刺的移动界面

Android 的 WebView 加载所连 hub 的网页。更新 hub 再刷新即可同步模型选择、追加到本轮、交给后台、审批和待回答问题。当前对话有原生追加通道时才显示「追加到本轮」。设备上报与通知长连接独立于网页，手机菜单中的「设置」会显示连接状态。详见[小刺的执行与调度](design-agents.md#36-小刺常驻主会话)。

### 各品牌的额外设置

| 品牌 | 要做的事 |
| --- | --- |
| 小米 / 红米（MIUI、HyperOS） | 应用权限里把「通知类短信」也设为允许，否则读不到银行、快递等服务号短信；自启动在「安全中心 → 应用管理 → 权限 → 自启动」 |
| 华为 / 荣耀（EMUI、MagicOS） | 「应用启动管理」里改为手动管理，三个开关都打开。**纯血鸿蒙（HarmonyOS NEXT）不能装 Android App** |
| OPPO / 一加 / realme（ColorOS） | 「自启动」和「允许后台运行」都打开 |
| vivo / iQOO（OriginOS） | 「后台高耗电」里允许 |

App 里「打开自启动 / 后台运行设置」会尝试直接跳到上面这些页面，找不到时打开应用详情页。

## 4. 采集规则

- **短信**：收件箱和已发送都采。大陆手机号统一写成 `+86…`，所以收到的 `+86138…` 和回复时的 `138…` 在同一个会话里。号码是 11 位手机号或已存为联系人的，算“人”，会进「需要看」；95588、106 开头这类服务号算“机器人”，只计未读。服务号短信开头或结尾的【签名】会作为会话名，例如“招商银行（95555）”。
- **验证码**：短信和通知里识别为验证码的（“验证码”“校验码”“verification code”等加 4～8 位数字）**不存进 hub**。取件码不算验证码，会保留。判断在 hub 侧（`internal/connector/device`），`device.keep_otp: true` 可关闭。
- **通知**：默认白名单是支付、银行、快递和出行类 App（`NotifyFilter.DEFAULT_PACKAGES`）。0.2.3 版本排除了微信、QQ、飞书及系统短信应用的通知。电脑安装聊天客户端不会让工作台自动获得消息。常驻通知（音乐、下载、导航）和分组汇总通知不采。同一 App、同标题、同正文、同一分钟内的通知只存一条。
- **IM 通知分流**可选。在 hub 的 `device.im_apps` 下填包名到显示名称的映射，例如 `com.whatsapp: WhatsApp`。手机端仍需手动把该 App 加入白名单。hub 将该来源单独显示为「WhatsApp · 通知」，按通知标题分会话。同名可能合并，摘要可能截断。不会回填历史、发送回复或绕过验证码过滤，原生连接器和通知来源彼此独立。
- **去重**：消息 ID 由 hub 按内容计算，同一条短信或通知重复上报不会重复入库。所以 App 可以放心重试，也可以清空数据后重新补采。

## 5. 已知限制

- **Android 15 会对第三方 App 隐藏“像验证码”的通知内容。** 模拟器实测：正文含“尾号 1234”这类 4 位数字的银行通知，交给 App 时标题变成 App 名，正文变成“Sensitive notification content hidden”。App 会跳过这类通知（按系统资源 `redacted_notification_message` 的当前语言文本比对）。**银行动账以短信为准**：读短信不受这个限制。国产系统是否同样处理，未验证。
- 读不到 RCS / 5G 消息里不落入系统短信库的内容。
- 被系统强杀后，长连接要等下次开机、收到新短信或打开 App 才恢复。关闭电池优化和打开自启动可以大幅减少这种情况。
- hub 只保留最近 6 小时、最多 200 条提醒用于断线补发，而且只存在内存里；hub 重启后不补发重启前的提醒。

## 6. 编译

需要 JDK 17 和 Android SDK（platform 35、build-tools 35）。`android/local.properties` 写 `sdk.dir=`，或设置 `ANDROID_HOME`。

```bash
make android        # → android/app/build/outputs/apk/release/app-release.apk
make android-test   # JVM 单元测试 + lint
```

**签名**：release 包的签名配置从 `~/.gradle/gradle.properties` 读取（`LIFEAGENT_STORE_FILE`、`LIFEAGENT_STORE_PASSWORD`、`LIFEAGENT_KEY_ALIAS`、`LIFEAGENT_KEY_PASSWORD`），密钥库不进仓库。没配置时退回 debug 签名。**升级必须用同一把密钥签名**，密钥丢了只能卸载重装，本地补采和白名单设置会丢失，hub 上的数据不受影响。

## 7. 和 hub 的接口

| 接口 | 用途 |
| --- | --- |
| `POST /api/device/ingest` | 批量上报：`{device, items:[{kind:"sms", at, address, contact?, body, sent?} \| {kind:"notification", at, package, app, title, text}]}`，一次最多 500 条，返回 `{stored, skipped}` |
| `GET /api/device/stream` | SSE。`hello` 事件告知续传位置；`notify` 事件的 data 是 `push.Notification` JSON；事件 id 为 `<epoch>-<seq>`，断线后带 `Last-Event-ID` 补发；每 25 秒一次心跳 |
| `GET /api/device/info` | 设置页检测 hub 是否开启了设备接入和推送 |
| `POST /api/approvals/{id}` | 通知上的允许 / 拒绝，和网页相同 |

App 侧的可靠性：

- 上报先写本地 SQLite 队列（`Outbox`），hub 返回 2xx **且**回执 `stored + skipped` 等于本批条数时才删除（地址填错、前面挡着登录页时数据保留）；
- 返回 413 或 400 时对半拆批重试；拆到单条后，仍超限（413）或被 hub 本身判为格式错误（400 且响应带 `"reject": true`）才跳过那一条，代理返回的其他 400 不删数据；
- 短信按系统短信库的 `_id` 游标增量读取，入队成功后才推进游标；首次扫描结束时游标至少推进到当时短信库的最大 `_id`，补采窗口之外的旧短信以后也不会上传；还在发送中的短信（1 天内）会让游标停在它之前，变成“已发送”后再采；扫描出错只记录、不让 App 崩溃；
- 长连接要求响应类型是 `text/event-stream` 并收到 `hello` 才算连上（防止代理的登录页冒充）；断开后指数退避重连（1 秒到 60 秒），网络切换时立即重连；
- 通知上的允许 / 拒绝只在 hub 返回同一审批 ID 和最终状态时才显示“已允许 / 已拒绝”。

## 8. 验证记录

2026-12-15 在全新的 Android 15 模拟器上安装原有签名 APK。隔离 hub 与模拟运行时验证三种运行时入口、轮中追加、原生审批通知、主会话等待时后台便签完成、拒绝权限和稍后回复问题。另在 ADB 转发下只读核对新版预览的设备能力及运行时列表。未接入实体手机。

2026-12-03，Android 15（API 35）arm64 模拟器 + 本机 hub（`device.enabled: true`），正式签名包：

- 首次补采：30 天内的银行短信、私人短信、自己发出的回复都入库；验证码短信被过滤；40 天前的短信未补采。
- 新短信：写入系统短信库后约 5 秒内出现在 hub；首次扫描之后，日期在 40 天前的新增短信也能采到。
- 补采天数设为 0 的全新安装：已有的 8 条短信一条都没上传，之后新到的短信正常上传。
- 填局域网 http 地址时，保存前弹出“未加密的连接”确认框。
- 通知：白名单内的“收款到账”通知入库；含 4 位数字的通知被系统隐藏内容，App 正确跳过。
- 推送：`POST /api/push/test` 在手机上弹出通知，hub 返回 `stream: 1`。
- 界面：WebView 正常打开 hub 网页，状态栏显示「短信」「手机通知」两个来源为正常。

未验证：

- 真机和国产系统（后台存活、MIUI「通知类短信」权限）；
- 通知上的「允许 / 拒绝」按钮（需要真实的 Agent 审批）；
- 经 Tailscale 和令牌 Cookie 访问（令牌 Cookie 有 Go 单元测试）。

## 发布 Android 安装包

维护者使用 JDK 17 和 Android SDK 35。先确认原签名证书，换签后无法直接覆盖安装。正式密钥和密码只保存在仓库外，另做加密备份。

1. 在 GitHub Actions 配置 Secrets `ANDROID_KEYSTORE_BASE64`（单个签名条目的密钥库经 Base64 编码）、`ANDROID_KEYSTORE_PASSWORD`（库与条目共用密码）。在 Variables 设置 `ANDROID_CERT_SHA256`，用既有可信证书的 SHA-256，64 位小写十六进制，不带冒号。
2. 更新 `android/app/build.gradle.kts` 的 versionName，每次升级递增 versionCode。先运行 `make android-test android`。本地未配置签名时产物仅供测试。
3. 在审核过的提交上推送 `android-v<versionName>` 标签会触发公开发布。工作流运行测试和 lint，重新签名，验证对齐、证书、包名、版本和调试标志，再上传 `life-agent.apk`、`life-agent.apk.sha256` 和 `android.json`。缺少签名配置时发布失败。
4. 下载两个文件并运行 `shasum -a 256 -c life-agent.apk.sha256`。可用 `scripts/android-verify.sh life-agent.apk 0.1.0 "$ANDROID_CERT_SHA256"` 独立复核，版本按实际替换。指定 `ANDROID_HOME`，Build Tools 默认 35.0.0，可用 `BUILD_TOOLS_VERSION` 覆盖。

### 原生审批的限制

「待我审批」会先展示工具、输入、申请原因和到期时间。对可辨认的 Bash 命令，需要核对完整命令再勾选确认。只有路径、调用标识、截断摘要或 App 无法核对的工具时，手机端仍可拒绝，请回到任务检查原始操作。送达结果不明时请核对原任务，App 不会自动重发。

## 聊天通知的验证边界

Android 0.2.3 公开包未开放微信、QQ 和飞书的通知采集。源码中的调试构建只在 HTTPS 或本机回环连接显示已安装应用的测试选项。测试入口为「设置 → 选择采集哪些 App」。每个聊天应用须单独确认，默认关闭，旧白名单不授予此权限。只接收用户授权后系统提供的新通知标题和正文，可能截断或合并。原 App 中的会话、历史和发送均不受控制。含常见验证码关键词的摘要在手机入队前过滤，无法保证识别所有敏感内容。取消选择会停止后续采集，已入队的记录仍按原工作台投递。更换工作台地址后重新选择。未做真机验收。

工作台用每个来源实际接收的有效数据更新同步状态。推送长连接、空批次、其他应用的消息和被过滤的验证码不会使其变为正常。服务重启后在首次有效上报前显示等待，原历史仍可查看。

独立策略位于 `android/app/src/main/java/io/github/yintamaa/lifeagent/mobile/ChatNotifications.kt`，依赖 Kotlin 标准库和 JDK。宿主调用 `canTest(url, BuildConfig.DEBUG)`、`selection(allowed, approved, testing)` 和 `sensitive(pkg, title, body)`，负责系统授权、每个工作台的选择、过滤系统隐藏内容、排队与上报。JVM 测试见 `ChatNotificationsTest.kt`。
