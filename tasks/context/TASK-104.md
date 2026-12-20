# TASK-104 Android 安装包与下载入口

2026-12-20 用户希望像 Persona 一样直接获取 App。已有 Android 客户端，缺少分发渠道。先核对签名和可复现构建，再验证下载入口。

- 以远端 main 为基线隔离构建。Android 0.1.0，最低 Android 8，11 项单测通过，lint 无错误，图标目录版本限定有一项冗余警告。默认调试签名包仅供本机测试，未做实体机验证。
- 新增按 android-v 标签执行的 GitHub Actions 发布流程，构建、签名和发布权限分开。独立校验入口和宿主配置见 Android 文档。临时测试证书重签通过，错误证书和版本均被拒绝。原签名未定位，未设置正式密钥、发布标签或公开 APK，未在 GitHub 运行工作流。

## Android Goal

用户要求按 Persona 的方案用 Goal 模式正式落地，允许新签名，暂缓 Apple。验收包括公开下载和升级、手机扫码连接与失败恢复、离线演示、原生操作、GitHub Actions 发版和首页链接。团队 Goal 负责原生审批页与独立复核，宿主负责集成、发布和最终验收。扫码依赖在相机读取后仅解析 QR 内容，不上传图像，配对沿用已有授权边界。

- 新签名保存在仓库外，CI 使用 Actions 机密与公开证书指纹，核验包名、证书、版本和 zipalign 后上传 APK、SHA-256 与 android.json。旧调试或自签包仍有换签卸载风险，未卸载用户设备上的任何包。
- 复用 pkg/mobilelink.Encode(origin) 验证纯 HTTPS 地址，标准库，无凭据，宿主用现有 go-qrcode 生成 PNG。GET/POST /api/device/connect 受原 Hub 鉴权约束。Android mobile.Mobile.origin 与 newer 仅依赖 JVM，宿主负责扫码、探测、确认切换与查询 GitHub。Android approvals.ApprovalInbox(client, worker, ui) 注入绑定 Hub 版本的请求和执行器，依赖 org.json 和 java.time。旧手动连接、WebView 保留。设置页主动检查更新，按正式语义版本比较后交给系统安装。
- 隔离 Android 15 模拟器从同签 0.1.0 升级，手动连接本机隔离 Hub 并打开原生待审批，离线派活与退回草稿通过。相机初次测试发现 Activity 注册和 AndroidX Core 缺失，补齐后通过取景、取消和对 Hub 输出二维码的虚拟相机扫描。不可达地址显示失败且保留原配置。无获授权的实体手机、双端 Tailscale 成功扫码或真实任务审批证据。

- Goal 首次复核要求返工。对不明确的标识、截断内容或路径摘要限制批准。Bash 需明确核对完整命令。pkg/agent 的 Codex 交互入口不再以 ItemID 代替缺失命令或授权范围，缺失时拒绝，原有完整请求不变。增加协议回归。410 提示送达不明，时钟校正可恢复未发送项。隔离 Hub 中的离线节点样本验证批准取消、拒绝确认与未送达提示，非用户真实审批。单包 agent 和 mobilelink、内部 API 和节点测试、前端与 Hub 构建通过。

- 第二次复核以只有路径的 NotebookEdit、Go 包通配符及 Shell 条件发现新反例。取消 0.2.0 发布，未公开该包。0.2.1 将结构化参数按已知工具检查，未知工具与缺参只允许拒绝。完整条件命令与 Go 包模式可进入核对。主机侧自行落实并补回归，团队后续候选需分别比对。模拟器验证勾选前批准不可用、勾选后可用、退出不提交。

- GitHub Actions [50608422876](https://github.com/yintamaa/life-agent/actions/runs/50608422876) 成功，正式发布 [Android 0.2.1](https://github.com/yintamaa/life-agent/releases/tag/android-v0.2.1)（versionCode 3，4790d41）。从首页目标地址匿名下载 APK、校验文件和 android.json，证书、包名、版本、对齐和摘要通过。36 项 Android 单测通过，含独立 JVM 运行的 25 项测试，lint 0 错误，2 项依赖版本和资源限定警告。
- Android 15 模拟器里旧版检查更新一次重试后识别 0.2.1，点击下载进入浏览器。使用 ADB 覆盖安装从 GitHub 下载的正式包，检查更新显示最新。未验证系统浏览器完整安装流程。0.2.1 隔离连接验证只有路径的 NotebookEdit 禁用批准，Go 包通配符可核对。团队分支后续候选和实际发布版本独立记录，不等同于公开包验收。

- 第 9 轮团队 Goal 结束，独立复核通过第二次返工的隔离审批页。整合该版本到 0.2.2，明确限制无法辨明的命令和结构化参数。复核还发现先前不确定回执可能被另一条成功审批覆盖，已保留风险标志并补跨审批回归。45 项 Android 测试和 lint 构建通过，待公开包复验。已验证本机运行 Hub 的手机连接页返回 200。

- 真实 Chrome 走本机设置发现连接表单返回 403。原 no-referrer 会令同源 POST 的 Origin 成为 null。改为 same-origin 保留同源来源，继续拒绝跨站表单并禁止跨站发送地址。已补 Header 与跨站测试，内部 API 测试通过。
