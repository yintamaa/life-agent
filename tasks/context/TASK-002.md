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
- hub 目前没有供手机上报短信、通知的接口（`internal/api/` 下的路由，2026-12-03 核对）。

## 决策

- 2026-12-03 用户确认：**Android 做原生 App，iOS 继续用 PWA。** 理由：拿不到关键授权的原生 App 不值得做。iOS 原生拿不到短信和通知，Android 可以，而这正是“从短信和通知识别快递、动账、账单”的数据入口。
- Android App 只做四件事：短信采集、通知采集（按 App 白名单过滤）、保持在线（前台服务 + 与 hub 的长连接，本机弹通知）、内嵌现有网页作为界面。
- 自用分发直接装 APK，不上架应用商店。
- 长期结论写在 [tech-stack.md](../../docs/knowledge/tech-stack.md) 的“客户端”一节。

## 待确认与风险

- 手机品牌与系统：华为纯血鸿蒙（HarmonyOS NEXT）不能安装 Android App，方案需要调整。
- 手机是否有 Google 服务：Chrome 的 Web Push 依赖 FCM，没有时 PWA 推送大概率不可用（未实测），Android App 的保持在线要更早做。
- 国产系统后台管理（自启动、后台限制）需要在 App 内做引导页。
- 上报协议待定：可复用 node 协议（WS + Bearer token + seq/ack + 本地 outbox，见 [design-agents.md](../../docs/design-agents.md) 3.1 节）只实现上报部分，也可以给 hub 新增 HTTP 上报接口。
- 若以后上架 Google Play，读短信权限受政策限制，上架前核实当时的政策。

## 验证记录

暂无。

## 推进日志

- 2026-12-02 讨论后端语言（继续 Go，不改 Rust）和客户端形态，调研 Persona 各端客户端。
- 2026-12-03 用户确认客户端方案；初始化任务结构，更新 `docs/product-life.md` 中按 iPhone 写的数据源与优先级。
- 下一步：确认手机品牌与 Google 服务，定上报协议，再开始 Android 工程。
