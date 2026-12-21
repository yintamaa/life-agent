# 小刺 iOS 客户端

目标为 iOS 16 及以上的 iPhone 和 iPad。代码在 [ios/](../ios/)。与 Android 使用同一份欢迎插画、配对步骤和 Hub 工作台。此仓库提供 Xcode 源码，未提供 App Store、TestFlight 或企业签名安装包。

## 运行

更新 Hub 后，点底部「会话」，在日期上方选[项目标签](knowledge/session-finding.md#让项目和最近活动一起用)。打开会话再返回可继续浏览。没有结果时可点「查看全部项目」，来源和搜索词保留。

点底栏的柱状图「[用量](guide.md#用量统计)」查看已连接 Hub 的用量。会话预览中点顶栏的柱状图。点日期或分类展开明细，点关闭可继续写草稿。WKWebView 通过配对通道读取，无需管理授权。断线保留上次结果，重连后点「重试」。

「新会话 → 运行工具」「小刺」「今天」和「设置 → AI 工具与项目」共用[工具状态](guide.md#发现和启用运行工具)。已有管理授权的配对手机可以逐项目启用、停用或重新检测本机节点的工具。未授权时请回执行电脑操作，登录也在电脑完成。

配对后与 Android 共用工作台。「小刺」显示目标、候选与验收记录，「消息」可查看历史日程。业务流程包在手机查看运行记录，创建、确认和重试请回到运行 Hub 的电脑工作台操作。手机管理授权不扩大这一范围。

可以直接用完整仓库。若单独传给另一台 Mac，在完整仓库根目录运行 `make ios-source`，得到 `bin/life-agent-ios-source.zip`。该命令只取当前提交的源码和说明，不包含未提交改动、签名、个人配置或设备信息。解压后保留目录结构，工程会引用旁边 `android/` 下的两张共用插图。压缩包里没有可直接安装的 IPA。

1. 在 Mac 使用已完成首次设置的 Xcode 16 或更高版本，打开 `ios/LifeAgent.xcodeproj`，选择 `LifeAgent` 方案和 iPhone 模拟器。运行到自己的手机时，在 Signing & Capabilities 选择本人的开发团队，按需改为该团队可用的 Bundle ID。
2. 电脑更新到支持本版移动配对的 Hub。在电脑工作台的「设备配对」生成邀请。在手机点「扫码连接」，或「输入 Hub 配对码」输入 12 位码。拒绝相机权限也能手输。直连局域网时需允许本地网络访问。也可输入 9 位匹配码和中继 HTTPS 地址。
3. 核对电脑上的请求是自己刚发起的，输入手机显示的 8 位数字并批准。之后从「会话」或「消息」进入[共享工作台](guide.md#会话思考等级与消息)。点击「待我审批」检查任务、工具和完整输入，再确认单次决定。参数不明确时只可拒绝，请回电脑核对。
4. 「手机设置」可查看管理授权、测试当前连接提醒、重新配对或删除本机连接。网络临时中断时等待重连。所有已知线路都失效时请恢复一条线路，或核实身份后重新生成邀请。更新旧版 Hub 后要重启 Hub，使新证书生效。电脑端撤销设备会立即终止连接。本机删除仅移除本机凭据，撤销授权仍从电脑操作。

iOS 0.2.0 的「手机设置 → 连接状态」显示[局域网、Tailscale 和公网中继](pairing.md#查看状态和换网)。前台约每 20 秒并行检测，换网及恢复前台时复查。后台使用 [App 刷新任务](https://developer.apple.com/documentation/swiftui/backgroundtask)，[由系统决定执行时机](https://developer.apple.com/documentation/backgroundtasks/choosing-background-strategies-for-your-app)。锁屏时凭据不可读取，不保证定时在线。

## 平台差异

- App 在前台使用工作台事件流同步并展示提醒，不申请短信、联系人、其他 App 的通知访问或后台常驻权限。需要后台提醒时，可在具备独立 HTTPS 访问入口的部署使用 [Safari 主屏幕推送](guide.md#网页推送)。配对码中的地址只供原生 App 使用。
- 「消息 → 工作台」不需要手机数据权限。外部消息来自电脑接入的渠道。允许管理的手机可以查看和调整电脑的 Android 消息接收开关，仍需重启电脑工作台并在对应的 Android 设备授权。
- 选择图片和文件走系统选择器。工作台在 WKWebView 内运行，外部链接经用户点击交给系统浏览器。手机默认没有电脑本机管理权限，电脑可按设备单独授权。迁移手机时重新配对。
- Web 业务改动随 Hub 更新，手机重新加载后生效。原生壳改动要重新构建。Android、iOS、Web 逐项验证的规定见 [AGENTS.md](../AGENTS.md)。

## 实现与验证

`ios/Sources/LifeCore` 使用 Foundation、Network、Security 和 CryptoKit。宿主执行 `try Invite(text, qr: true)` 、`try Invite(code)` 或 `try Invite(code, relay: address)`，创建 `Enrollment(invite:deviceName:)`，调用 `begin()` 显示确认数字，定时调用 `poll()`。只有电脑批准且凭据验证通过后才能保存 Hub。取消时调用 `cancel()`。通过 `try HubClient(hub)` 发起工作台请求，通过 `await client.refresh()` 获取各条线路的状态。配对前只做身份探测和邀请交换。

原生宿主负责钥匙串、扫码、应用生命周期、网络失败与授权恢复。TLS 公钥指纹、私网地址和服务端身份一起核验，重定向不跟随。公钥摘要、设备凭据和配对数字不注入网页。每个 Hub 在 App 内使用独立的虚拟来源。网页只能使用受限的资源加载和主框架请求通道。设备凭据仅保存在本机解锁时可用的钥匙串项。不要在日志、截图或仓库保存真实邀请或设备数据。

在仓库根目录运行以下命令。

```sh
swift build --package-path ios
swift test --package-path ios
make ios-test
```

单独解压的源码包内可用 `sh scripts/ios-test.sh` 代替 `make ios-test`。仓库的交付检查还会从解压包用 iOS 设备 SDK 编译未签名的 Release 版本。

最后一条使用已安装的 iPhone 模拟器，执行 Swift 包测试和 App 界面测试。可通过 `IOS_SIMULATOR_ID` 指定模拟器。模拟器使用 Xcode 本地临时签名以访问钥匙串，不需要开发团队或发布证书，无法验证实体相机、局域网授权和设备签名。真机验收需逐项实测扫码、手输、取消、撤销、重连、原会话操作、审批冲突、消息详情返回和文件选择。
