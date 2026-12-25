<div align="center">

# Moki · 小刺

把消息交给电脑上的 **Codex** 或 **Claude&nbsp;Code**，用手机看进度、审批和追问。

[项目主页](https://yintamaa.github.io/moki-xiaoci/)&nbsp;·&nbsp;[交互演示](https://yintamaa.github.io/moki-xiaoci/#demo)&nbsp;·&nbsp;[快速开始](#快速开始)　　[Android&nbsp;下载](https://github.com/yintamaa/moki-xiaoci/releases/latest/download/life-agent.apk)&nbsp;·&nbsp;[iOS&nbsp;源码](docs/ios.md)&nbsp;·&nbsp;[English](README.en.md)

<a href="https://yintamaa.github.io/moki-xiaoci/#demo">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="site/preview.png">
    <img src="docs/assets/moki-tour.gif" width="100%" alt="小刺工作台演示。把群里反馈的相册下载问题交给 Codex，在手机上核对测试命令，查看结果，追问同名文件怎么处理。">
  </picture>
</a>

<sub>截图使用示例数据。<a href="https://yintamaa.github.io/moki-xiaoci/moki-tour.mp4">26 秒视频</a> · <a href="https://yintamaa.github.io/moki-xiaoci/#demo">分步演示</a></sub>

</div>

小刺是一个轻量、自托管的 AI 协同平台。直接打开项目，或从一条消息开始，把任务交给电脑上已有的工具。你可以随时看进度、决定是否授权，在手机上接着问。小刺独立运行，无需安装另一套协同平台。

- **从消息派活**　群里有人问“下载的照片怎么都叫 `photo.jpg`？”点「交给 Agent」，选项目和工具，决定带上最近几条消息。[接入渠道与验证范围](docs/guide.md#渠道)
- **离开电脑后继续**　工具请求审批时，在手机上核对命令，允许或拒绝。打开「会话 → 会话动态」看回复、失败提醒和待审批项。[手机连接与换网](docs/pairing.md#查看状态和换网)
- **找回终端里的对话**　电脑按 ⌘K 或 Ctrl+K，手机点「会话」。支持直连的在线窗口可以继续输入，只读窗口需回到原工具操作。[外部会话](docs/guide.md#外部会话)

## 快速开始

**Windows x64** 支持[本机构建原生解压包](docs/windows.md#从源码构建)。在仓库根目录运行 `python scripts/windows/bundle.py`。已有包时直接核对 SHA-256，解压到专用 NTFS 文件夹，双击 `Start.cmd`。首次到「设置 → AI 工具与项目」添加文件夹。当前为未签名测试包，详见[使用与回退](docs/windows.md)。

**macOS 和 Linux 从源码启动。** 准备 [Git、Make、Go 1.26+、Node.js 22 和 pnpm 9](https://github.com/yintamaa/moki-xiaoci/blob/main/docs/knowledge/public-dependencies.md#从空环境构建)。构建默认使用 Go 1.27.2。确认至少一个 [AI 工具](https://github.com/yintamaa/moki-xiaoci/blob/main/docs/knowledge/public-dependencies.md#按功能选装) 已安装、登录，能在终端里对话。试用无需接入消息渠道或手机。

```sh
git clone https://github.com/yintamaa/moki-xiaoci.git
cd moki-xiaoci
make start
```

看到 `listening` 后，在这台电脑打开[新建会话](http://127.0.0.1:7788/#/new)。首次默认选中刚克隆的仓库，在独立 Git 工作树里运行。选好工具，发一句“概括这个项目的启动步骤，不要改文件”。

在同一工作台给别的电脑派任务，点「新建会话 → 选择工作区」，选执行电脑。没有项目也可以点「添加工作区」，选用已开放的文件夹或新建项目，再选工具发送。已配对且有权限的设备不用回执行电脑逐次审批。[操作与目录范围](docs/guide.md#新建会话选择工作区)

没看到工具？点「管理工具」，或打开[设置 → AI 工具与项目](http://127.0.0.1:7788/#/settings?setup=agent)，核对安装和登录状态，点「重新检查」。显示「可启用」时，核对目录后点「在此项目启用」。[工具检查](docs/guide.md#发现和启用运行工具) · [添加自己的项目](docs/guide.md#新建会话选择工作区) · [端口占用与首次配置](docs/guide.md#源码首次启动) · [已有测试包](docs/guide.md#本机测试包)

**再连接手机。** 保持电脑在线。如果两端用同一 Tailscale 账号，在 App 选自己的电脑，点「确认连接」即可。用局域网配对时，在电脑点「设备配对 → 生成配对码」，用 App 扫码或输入 12 位码，再在电脑输入手机显示的 8 位数字。[配对与恢复](docs/pairing.md)

[Android 8.0+ 正式版与下载二维码](https://yintamaa.github.io/moki-xiaoci/#download) · [iOS 16+ 源码安装](docs/ios.md) · [iPhone 网页版](docs/guide.md#网页推送)

<details>
<summary>扫码下载与旧版升级</summary>

<a href="https://yintamaa.github.io/moki-xiaoci/"><img src="docs/assets/android-download-qr.png" width="185" alt="用手机系统相机扫码打开官网"></a>

用系统相机扫码打开官网。安装后，在 App 里扫电脑生成的配对码。

仓库已从 `life-agent` 更名为 `moki-xiaoci`，命令仍为 `lifeagent`，已有设备无需重新配对。Android 0.6.3 及更早版本若查不到更新，请[下载新版 APK](https://yintamaa.github.io/moki-xiaoci/#download)，打开后选择「更新」，不要先卸载。iOS 用原签名和应用标识覆盖安装。

[电脑更新与回退](docs/guide.md#更新工作台) · [Android 检查更新](docs/android.md#检查更新) · [iOS 检查更新](docs/ios.md#检查更新) · [签名与历史版本](https://yintamaa.github.io/moki-xiaoci/#verify)
</details>

## 隐私与权限

消息保存在自托管的工作台上。从聊天派活时，选中的上下文会发给模型服务商。工具沿用电脑上的权限，可能访问项目外的文件，审批范围取决于工具和配置。新工作台默认向已授权的客户端显示本机其他目录的会话和历史，支持直连的窗口可以操作。配对前请核对[发现与控制范围](docs/guide.md#外部会话)和[审批设置](docs/guide.md#审批与沙箱)。

## 更多用法

| 想做什么 | 从这里开始 |
| --- | --- |
| 换一个工具或另一台电脑 | [节点与预设](docs/guide.md#agent-协同) · [切换工作台](docs/pairing.md#我想加入另一台-hub) · [各工具支持范围](docs/knowledge/agent-coverage.md) |
| 用 Antigravity、T3 Code 或 TRAE CLI | [工具初检](docs/guide.md#发现和启用运行工具) · [T3 与 TRAE 的限制](docs/guide.md#t3-code-和-trae-cli)（TRAE 仍需登录验证） · [只读历史](docs/pd/history.md) |
| 让小刺分工、复核和跟进 | [小刺主会话](docs/design-agents.md#36-小刺常驻主会话) · [团队与工作流](docs/design-agents.md#39-常驻-agent团队与工作流) · [记忆与知识库](docs/knowledge/memory-dev.md) |
| 接入消息和通知 | [找回飞书](docs/extensions.md#找回飞书) · [消息规则](docs/design-agents.md#310-消息规则与确认回复) · [网页推送](docs/guide.md#网页推送) · [Android](docs/android.md) · [iOS](docs/ios.md) |
| 了解项目或参与开发 | [完整指南](docs/guide.md) · [产品规划](docs/product-life.md) · [同类项目对比](docs/competitive-analysis.md) · [飞书项目与 GitHub 交付](docs/knowledge/meego-delivery.md) · [开发](docs/guide.md#开发) |
