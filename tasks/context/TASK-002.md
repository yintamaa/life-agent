# TASK-002 客户端方案：Android 原生采集端，iOS 继续 PWA

- 状态：in_progress
- 优先级：P1
- 最近更新：2026-12-03

## 目标与范围

确定 life-agent 的客户端形态，并落地 Android 原生采集端。主界面仍是现有 Web/PWA，原生 App 只做网页做不到的事。

## 已确认事实

- 现有 `web/` 已是 PWA：`web/public/manifest.webmanifest`、`web/public/sw.js`，hub 通过 Web Push 推送审批和完成提醒（`internal/push/push.go`）。
- 主要用户使用 Android 手机。
- Android 原生 App 获得授权后可读短信和其他 App 的通知；iOS 原生 App 也读不到短信和其他 App 的通知。
- Persona（`601daadc10`）的 Android 端没有申请 `READ_SMS`，也没有通知读取服务；它靠前台服务、忽略电池优化、开机自启和长连接保持在线，不依赖推送账号（`android/app/src/main/AndroidManifest.xml`、`android/platform/notify/`）。
- 2026-12-03 已实现：hub 新增 `device` 连接器（`internal/connector/device`）、`/api/device/{ingest,stream,info}`（`internal/api/device.go`）、提醒广播（`internal/push/feed.go`）、令牌 Cookie；App 在 `android/`。用法、规则、限制见 [android.md](../../docs/android.md)。
- Android 15 会对第三方 App 隐藏“像验证码”的通知内容，含“尾号 1234”的银行通知也被隐藏（模拟器实测），银行动账以短信为准。

## 决策

- 2026-12-03：上报用 HTTP 批量接口加本地队列，不复用 node 的 WS 协议。手机只上报、不执行任务；消息 ID 由 hub 按内容计算，重试天然幂等。
- 2026-12-03：推送用 SSE 长连接，不接 FCM；hub 的每条提醒同时发 Web Push 和长连接。
- 2026-12-03：验证码在 hub 侧过滤，默认不入库（`device.keep_otp` 可改）。
- 2026-12-03：App 不引入 AndroidX 等第三方库；release 签名密钥放在仓库外（`~/.gradle/gradle.properties` 指向的密钥库）。

- 2026-12-03 用户确认：**Android 做原生 App，iOS 继续用 PWA。** 理由：拿不到关键授权的原生 App 不值得做。iOS 原生拿不到短信和通知，Android 可以，而这正是“从短信和通知识别快递、动账、账单”的数据入口。
- Android App 只做四件事：短信采集、通知采集（按 App 白名单过滤）、保持在线（前台服务 + 与 hub 的长连接，本机弹通知）、内嵌现有网页作为界面。
- 自用分发直接装 APK，不上架应用商店。
- 长期结论写在 [tech-stack.md](../../docs/knowledge/tech-stack.md) 的“客户端”一节。

## 待确认与风险

- 手机品牌与系统：华为纯血鸿蒙（HarmonyOS NEXT）不能安装 Android App，方案需要调整。
- 手机是否有 Google 服务：Chrome 的 Web Push 依赖 FCM，没有时 PWA 推送大概率不可用（未实测），Android App 的保持在线要更早做。
- 国产系统后台管理（自启动、后台限制）需要在 App 内做引导页。
- 用户还没回答手机品牌和有没有 Google 服务；App 按“没有 Google 服务”设计（长连接推送），两种情况都能用。
- 真机未验证：国产系统后台存活、MIUI「通知类短信」权限、通知上的允许 / 拒绝按钮、经 Tailscale 访问。
- 若以后上架 Google Play，读短信权限受政策限制，上架前核实当时的政策。

## 验证记录

- 2026-12-03 Android 15 模拟器 + 本机 hub 端到端通过：补采、实时短信、验证码过滤、通知白名单、系统隐藏通知跳过、长连接推送、WebView 界面、正式签名包安装运行。详见 [android.md](../../docs/android.md) 第 8 节。
- Go：`internal/connector/device`、`internal/push`、`internal/api` 测试通过；Android：JVM 单元测试和 lint 无告警。

## 推进日志

- 2026-12-02 讨论后端语言（继续 Go，不改 Rust）和客户端形态，调研 Persona 各端客户端。
- 2026-12-03 用户确认客户端方案；初始化任务结构，更新 `docs/product-life.md` 中按 iPhone 写的数据源与优先级。
- 2026-12-03 实现 hub 侧接口和 Android App，模拟器端到端验证，分支 `feat/android-app`。
- 2026-12-03 Codex 评审 12 条，逐条核实后修复：补采窗口只用于首次扫描、413 与拆批、上报回执校验、入队失败不推进游标、待发短信不被游标越过、异常时间戳的稳定 ID、验证码与取件词混合文案、锁屏审批需解锁、切换 hub 时清空队列并重新补采、明文 HTTP 提示、App 内测试推送只看长连接。
- 2026-12-03 第二轮 Codex 评审 9 条，全部成立并修复：首次扫描以短信库最大 `_id` 为基线（上一轮引入的回归）、hub 版本号隔离切换前后的上传与扫描、明文 http 保存前确认、Android 8–11 不提供通知内审批、只在 hub 自身 JSON 错误时丢弃单条、单条超限跳过、回执条数校验、扫描异常不崩溃、测试推送文案。模拟器回归通过。
- 2026-12-03 第三轮 Codex 评审 8 条：7 条修复（队列按 hub 地址标记、短信库不可用时不提交基线、严格识别 Tailscale IP、授权后补注册短信监听、事件流类型与 hello 校验、审批回执校验、浏览器测试推送看 web_push）；Cookie 跨站请求伪造一条部分采纳，只加 `SameSite=Strict`（Cookie 只在只加载 hub 的 WebView 里；Tailscale 身份鉴权本来也有同样性质，属于原有问题）。模拟器覆盖升级回归通过。
- 2026-12-03 第四轮 Codex 评审 9 条，全部采纳：切换 hub 的竞态改为结构性解决（地址、令牌、版本号合成一份配置一次读写，队列、续传位置和审批按钮绑定版本号）；明文 http 只对 `*.ts.net` 和本机免确认；只在 hub 返回 `reject: true` 时丢弃单条；大陆手机号统一 `+86`；发送失败的短信也纳入待确认；修正令牌后重新加载网页。模拟器覆盖升级回归通过（含旧配置迁移）。到此停止评审循环：后几轮集中在切换 hub 这类单用户极少遇到的时序上，剩余风险主要在真机。
- 下一步：用户真机安装验证；之后做抽取器（快递取件码、动账）。

## 2026-12-18 Android 下载入口

- 原 README 仅链接编译说明。参考 Persona 首页客户端导航，增加 Android 下载入口，说明如何识别 Releases 附件、安装并连接 hub，保留网页版和本地编译路径。
- 增加手动 Android APK 工作流，复用 make android，只上传临时签名试用包，不自动发布 Release。正式升级仍需固定签名。
- 核对最低系统版本、构建路径、文档锚点和工作流 YAML。当前环境无法访问 GitHub，未确认线上附件；本地构建缺少 Java，云端执行、下载及真机验证待完成。
