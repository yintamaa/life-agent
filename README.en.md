<div align="center">

# Moki · 小刺

Turn messages into tasks for **Codex** or **Claude Code** on your computer. Track progress, approve commands, and pick up the same conversation on your phone.

[简体中文](README.md)&nbsp;·&nbsp;[Interactive demo](https://yintamaa.github.io/moki-xiaoci/#demo)&nbsp;·&nbsp;[Quick start](#quick-start)　　[Android&nbsp;APK](https://github.com/yintamaa/moki-xiaoci/releases/latest/download/life-agent.apk)&nbsp;·&nbsp;[iOS&nbsp;source](docs/ios.md)

<a href="https://yintamaa.github.io/moki-xiaoci/#demo">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="site/preview.png">
    <img src="docs/assets/moki-tour.gif" width="100%" alt="Moki on desktop and phone. A chat about lost photo filenames becomes a Codex task. A reviewer checks the test command, reads the result and asks about duplicate names.">
  </picture>
</a>

<sub>Real interface with fictional messages and project data. <a href="https://yintamaa.github.io/moki-xiaoci/moki-tour.mp4">Watch the 26-second tour</a> · <a href="https://yintamaa.github.io/moki-xiaoci/#demo">Step through the screenshots</a> (Chinese)</sub>

</div>

Moki is a self-hosted workspace for your AI tools. Start from a chat, open a project, or return to a terminal session. Your computer runs the tools. Your paired phone shows the same tasks.

- **Hand off a message.** Someone reports that every downloaded photo is called `photo.jpg`. In a connected chat, choose **Assign to agent**, pick a project, and decide how much of the conversation to include.
- **Review a command on your phone.** When the tool asks to run a test, check the command and allow or deny it. Read the result and ask what happens when two photos have the same name.
- **Resume an existing session.** Press ⌘K or Ctrl+K on desktop, or open **Sessions** on mobile. You can type into supported live sessions. To continue a read-only session, return to the original tool.

## Quick start

**Windows x64** users can sign in to GitHub and download the artifact from a successful [main branch Windows build](https://github.com/yintamaa/moki-xiaoci/actions/workflows/windows.yml?query=branch%3Amain). Extract the outer archive, verify the SHA-256 checksum, extract the inner zip to a private NTFS folder and double-click `Start.cmd`. Choose **EN** and add a folder under **Settings → AI tools and projects**. The portable test build is unsigned. See the [Windows guide](docs/windows.md).

**On macOS and Linux**, install Git, Make, Go 1.26+ (the build uses Go 1.27.2 by default), Node.js 22 and pnpm 9. Make sure you can already use at least one [AI tool](https://github.com/yintamaa/moki-xiaoci/blob/main/docs/knowledge/public-dependencies.md#按功能选装) in your terminal. You can try Moki without a chat integration or a phone.

```sh
git clone https://github.com/yintamaa/moki-xiaoci.git
cd moki-xiaoci
make start
```

When you see `listening`, open [New session](http://127.0.0.1:7788/#/new) on that computer. Select **EN** at the top. The first workspace uses the cloned repository and runs tasks in a separate Git worktree. Pick a tool and ask “How do I start this project? Leave the files unchanged.”

If the tool is missing, open [Settings → AI tools and projects](http://127.0.0.1:7788/#/settings?setup=agent). Install or sign in to the tool on that computer, then choose **Check again**. Review the project path before choosing **Enable for project**. If the port is busy, check for an existing Moki instance before starting another one.

## Connect your phone

Keep your computer online. Connect both devices to the same local network. On the computer, open **Pair device** and generate a pairing code. Scan it from the app, then confirm the eight digits shown on your phone back on the computer.

- [Android 8.0+](https://yintamaa.github.io/moki-xiaoci/#download) · [APK checksum and signing certificate](https://yintamaa.github.io/moki-xiaoci/#verify) · [Older releases](https://yintamaa.github.io/moki-xiaoci/#versions)
- [iOS 16+](docs/ios.md) requires a Mac and Xcode to build from source. You can also [use the web app](docs/guide.md#网页推送).
- [Pairing and network changes](docs/pairing.md) · [Tool support](docs/knowledge/agent-coverage.md) · [Chat integrations](docs/guide.md#渠道) · [Full guide](docs/guide.md) (Chinese)

**Upgrading from Life Agent?** The repository moved to `moki-xiaoci`. The command is still `lifeagent`. If Android 0.6.3 or earlier cannot find updates, install the latest APK over the existing app to keep your pairing. On iOS, keep the same signing team and bundle ID. See [upgrade and recovery](docs/guide.md#更新工作台).

## Privacy and permissions

Moki stores messages on your computer. When you assign a chat to an agent, the selected context goes to your model provider. Tools run with their existing permissions, which may extend beyond the project folder. Approval prompts depend on the tool and its settings.

By default, authorized clients can see local session history across directories and interact with supported live sessions. Review [session discovery and control](docs/guide.md#外部会话) and [approval settings](docs/guide.md#审批与沙箱) before pairing a device.
