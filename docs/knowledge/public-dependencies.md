# 公开依赖与安装入口

小刺 Moki 的默认安装从公开源码和发行源构建。选用哪个功能，才需要为它准备命令、服务账号或设备授权。安装程序不替用户登录、开通服务或授权仓库。不要把本机路径、账号或凭据写入公开示例。

## 从空环境构建

| 范围 | 公开来源 | 核对方法 |
| --- | --- | --- |
| 桌面与 Hub | [Go](https://go.dev/dl/)、[Git](https://git-scm.com/downloads)、Make、[Node.js 22](https://nodejs.org/)、[pnpm 9](https://pnpm.io/installation) | [go.mod](../../go.mod) 与 [go.sum](../../go.sum) 锁定 Go 模块。运行 `go mod download && go mod verify`，再运行 `make build`。打包还需 zip |
| [Windows x64 包](../windows.md) | Git、Go、Node.js 22、pnpm 9、[Python 3.11+](https://www.python.org/downloads/windows/) | 构建用 `python scripts/windows/bundle.py`，无需 Make。解压包的运行环境只需 Windows 及用户选装的工具。工作树模式需 Git，TRAE 离线历史需 Python。 |
| Web | [npm 公共仓库](https://registry.npmjs.org/)、[依赖声明](../../web/package.json)、[锁文件](../../web/pnpm-lock.yaml) | 在 web 下运行 `pnpm install --frozen-lockfile && pnpm build`。语言包的 link 指向仓库自带源码 |
| Android | [JDK 17](https://adoptium.net/)、[Android SDK](https://developer.android.com/studio)、[Gradle](https://gradle.org/)、Google Maven 与 Maven Central | [仓库配置](../../android/settings.gradle.kts)和[构建说明](../android.md)。调试构建无需正式签名 |
| iOS | [Xcode](https://developer.apple.com/xcode/)、Apple SDK 与 [LifeCore 源码](../../ios/Package.swift) | [源码安装](../ios.md)。模拟器需要可用运行时，设备签名由安装者本人处理 |
| 维护与测试 | [Python 3](https://www.python.org/downloads/)、[Playwright Core](https://www.npmjs.com/package/playwright-core)、[GitHub Actions](../../.github/workflows) | 按脚本选择。常规 Go 与 Web 构建无需浏览器。部分界面走查另需已授权的浏览器环境 |

公开来源复验可在新检出中使用临时缓存，避免本机已安装的包掩盖缺项。下列命令不修改全局配置。

```sh
cache=$(mktemp -d)
(
  export GOPROXY=https://proxy.golang.org GOSUMDB=sum.golang.org GOMODCACHE="$cache/mod" GOWORK=off
  go mod download && go mod verify
)
(cd web && pnpm install --frozen-lockfile --registry=https://registry.npmjs.org --store-dir="$cache/store")
```

如果 Gradle 在解析依赖时遇到公共 Maven 仓库的 HTTP 429，请等限流解除后用原仓库重试，保留已下载的依赖缓存。核对报错中完整的坐标与源地址。切勿把个人镜像或凭据写进项目。

## 按功能选装

| 入口 | 公开工具或协议 | 授权与恢复 |
| --- | --- | --- |
| AI 工具与项目 | [Codex](https://developers.openai.com/codex/cli/)、[Claude Code](https://code.claude.com/docs/en/overview)、[Antigravity](https://antigravity.google/docs/cli/headless/)、[T3 Code](https://github.com/pingdotgg/t3code)、[TRAE CLI](https://docs.trae.cn/cli_get-started-with-trae-cli?lang=zh) | 按需选用，命令分别为 codex、claude、agy、t3、traecli。在节点电脑登录并在[设置](../guide.md)重新检查。部分运行时仍需上游账户、配额或指定系统 |
| 飞书项目交付 | [Meegle CLI](https://github.com/larksuite/meegle-cli) 与 Git，代码实现和沙箱验证复用 Codex | [本地验证与恢复](meego-delivery.md)。仅发布到 GitHub 时还需 [gh](https://cli.github.com/) 与明确的发布配置 |
| 工作流查询标题 | 同一官方 Meegle CLI | [只读授权](../workflow-plugins.md#接入只读插件)单独绑定项目、二进制和摘要。模拟模式不调用外部工具 |
| 知识库 | [飞书 CLI](https://github.com/larksuite/cli)、Git、[Poppler](https://poppler.freedesktop.org/) 的 pdftotext | [飞书单篇与目录](memory-dev.md#挂链接与全库整理)使用 lark-cli 的用户授权。既有 Git 和 PDF 来源用相应工具 |
| 消息 | [Persona 扩展](https://github.com/nwverse/persona/tree/main/extensions)、[NapCatQQ](https://github.com/NapNeko/NapCatQQ)、IMAP 及各平台公开机器人接口 | [渠道说明](../connectors.md)与[扩展核验](../extensions.md)。飞书消息插件与两个官方 CLI 的授权互相独立。微信与 iMessage 仅用本人已有且获准读取的本机数据。第三方插件另有许可、账号和版本限制 |
| 设备与联网 | 局域网发现、[Tailscale](https://tailscale.com/download)、[仓库自带中继](../../deploy/relay/README.md) | [配对说明](../pairing.md)。跨网功能按需启用，默认不预设私人中继 |
| 本机能力 | macOS 的 osascript、dns-sd、钥匙串与系统权限，常用系统命令 ps、lsof、sh | 由操作系统或发行版提供。无此能力时保留原有平台限制 |

本地自定义程序、插件、网关和镜像均由使用者自行选择。上游插件源码公开不代表所有构建产物可自由再分发。新增依赖时一并记录公开来源、适用功能、权限和失败恢复，并从空环境核验。
