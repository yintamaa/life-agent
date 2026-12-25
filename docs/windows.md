# 小刺 Moki · Windows x64

小刺在 Windows 上原生运行。已有解压包时无需 WSL、Go 或 Make。当前提供本地构建方式，产物未签名。早期版本在 Windows Server 2025 x64 上完成过启动和升级测试。最新版本仍需 Windows 10、11 桌面实测。

## 第一次使用

1. 准备同一次本地构建的 moki-windows-x64.zip 和 moki-windows-x64.zip.sha256。如果只有源码，先按下方[从源码构建](#从源码构建)生成这两个文件。
2. 在这两个文件所在的目录打开 PowerShell，运行下方校验命令。结果应为 True。核对仓库、来源提交和校验结果，发现不一致就停止，重新从可信来源取得文件。保留系统的安全检查。

```powershell
$expected = (Get-Content .\moki-windows-x64.zip.sha256 -First 1).Split(' ')[0]
(Get-FileHash .\moki-windows-x64.zip -Algorithm SHA256).Hash -eq $expected
```

3. 在 PowerShell 用 `Get-Volume | Format-Table DriveLetter, FileSystemLabel, FileSystem, SizeRemaining` 核对实际可用卷。优先在已授权的外置 NTFS 卷选本人专用的可写目录，确认能创建文件。右键 moki-windows-x64.zip →「全部解压」。不要在压缩包、共享目录或网络盘里启动。程序、配置、数据库和独立工作树默认在解压目录内。缺盘时请先重新挂载，确认盘符和原数据目录。
4. 双击 Start.cmd，保留命令窗口。首次运行会创建 config.yaml，以后沿用。浏览器未自动打开时，在本机访问 http://127.0.0.1:7788/#/today 。端口改过时看 listening 行的地址。
5. 在「新建会话 → 选择工作区」选一台在线电脑，点「添加工作区」。选已有文件夹或点「新建项目」。用本机地址打开时还可点「另选本机文件夹 → 选择文件夹…」，或粘贴本机完整路径。「独立副本」需要 [Git for Windows](https://git-scm.com/downloads/win) 和已有提交的仓库根目录。「原目录」会直接修改所选文件夹。
6. 在同一个 Windows 用户下安装并登录所需的[命令行工具](https://github.com/yintamaa/moki-xiaoci/blob/main/docs/knowledge/public-dependencies.md#按功能选装)。回到工作台点「重新检查」，核对项目路径后启用。进入「新建会话」，选项目和工具，试着问“怎样运行这个项目？请只读说明”，看到回复后再追问。需要新 PATH 时，先等任务结束再重新打开 Start.cmd。
7. 连接手机时在电脑点「设备配对」，按两端提示扫码或输入配对码并确认。工作台默认只监听本机，跨设备连接走单独的配对通道。小刺不会代改防火墙或开放公网。发现失败时核对网络、可见性、系统网络权限，参见[配对与恢复](https://github.com/yintamaa/moki-xiaoci/blob/main/docs/pairing.md)。
8. 退出前确认任务、待发、配对和审批均已结束，在命令窗口按 Ctrl+C。下次仍双击原目录的 Start.cmd。用过的文件夹包含历史和配对信息，请勿分享。

## 常用操作

- **看另一个工作台**。点左上角的工作台名称，选择目标。第一次点「添加工作台」，填写可访问的 HTTPS 网址或本机网址。浏览器只在当前站点保存名称和网址。目标在新标签页打开，按目标工作台的要求登录。关掉新标签页即可回到原来的草稿。
- **让这台电脑接另一台电脑的任务**。在原工作台打开「设备配对 → 本机接任务」，选择已保存的电脑，核对共享范围后确认。列表里没有时，展开「添加其他电脑」配对。只打开别的工作台或添加配对都不会改变本机接收任务的工作台。
- 在工作台按 `Ctrl+K` 搜索会话和消息。输入时 `Shift+Enter` 换行，已有任务在运行时 `Ctrl+Enter` 把内容排到下一轮。
- 想在 PowerShell 直接运行 `agy` 时默认连接原终端，可在小刺安装目录运行 `.\bin\lifeagent.exe agy-shell --help`。核对自己的配置文件和授权范围，见[终端设置](https://github.com/yintamaa/moki-xiaoci/blob/main/docs/guide.md#终端直接运行-agy)。
- 在「设置 → 使用帮助 → 查看历史对话」展开 Windows · PowerShell，可查看 T3 和 TRAE 的只读命令。请在保存数据的电脑上运行，把示例路径改成自己的项目或离线副本目录。

## 排查与更新

- 地址已被占用时先检查已有工作台。不要停止来源不明的程序。文件夹选择器被策略禁用时直接粘贴路径。程序拒绝文件权限时，核对目录是否本人独用，检查系统设置中的 TEMP 是否过长。不要放宽权限。
- 支持原生 .exe、标准 npm 产生的 Node.js 或原生程序启动器，以及公网 TRAE CLI 的固定入口。不会将对话内容交给 cmd.exe 解释。工具、入口或项目变化后重新检查授权。Claude Code 审批直接运行小刺的 .exe。请使用支持 [args 和 onFailure](https://code.claude.com/docs/en/hooks#exec-form-and-shell-form) 的 2.1.295 或更新版本。PowerShell 命令默认逐条确认，只读任务不允许执行命令。T3 还需启动自己的服务并配置模型。
- 外部会话沿用用户的发现和控制设置。窗口缺少原生控制通道或无法核实身份时不能接管。仅查看可设 node.outside.control 为 false，关闭发现可设 node.outside.disabled 为 true。文件被多个进程占用时请回原工具确认。
- 在安装目录打开 PowerShell。运行 `.\bin\lifeagent.exe hub status` 核对版本、地址和进程号。运行 `.\bin\lifeagent.exe hub status-node` 查看执行器与尚在完成旧任务的进程。保存配置后如需立即重读，运行 `.\bin\lifeagent.exe hub reload`。
- 首次升级建议空闲后正常退出，备份原目录，替换 bin\lifeagent.exe、Start.cmd 和随包说明。**保留原 config.yaml 和 data**。再次启动后核对项目、设备和历史。失败时退出并恢复原程序。更换磁盘后检查项目和工具的绝对路径。
- 支持热更新的实例可让原任务留在旧执行器。先将核验过的新版程序放在同一 bin 目录，命名 lifeagent.next.exe。确认 lifeagent.previous.exe 不存在，先把 lifeagent.exe 改名为 lifeagent.previous.exe，再把新文件改名为 lifeagent.exe。第二步未成功时立即恢复原名。保持工作台窗口开启，在原安装目录执行下列命令，逐条检查结果。

```powershell
.\bin\lifeagent.exe hub upgrade-node
.\bin\lifeagent.exe hub upgrade
.\bin\lifeagent.exe hub status
```

- 配对、提交或其他操作占用时，按错误提示处理后再试。需要撤回时，分别用已核实的旧程序执行 `hub rollback` 和 `hub rollback-node`，只撤回刚才成功切换的部分。查看状态并在空闲退出后恢复原安装文件。热切换只影响当前运行进程，启动器与常驻节点本身要完整重启后才换版。不要删除运行中或尚需回退的程序。

## 从源码构建

需要 Git、Go 1.26+（默认工具链 1.27.2）、Node.js 22、pnpm 9 和 Python 3.11+。在仓库根目录运行以下命令。构建目录按当前工作树确定，使用已提交的公开配置模板和说明。已有开发者工具的 macOS 或 Linux 也可以执行 make windows。

源码目录名包含井号时，前端会在同一磁盘临时构建。如果提示找不到可写位置，请为本次终端选择同一磁盘上不含井号的可写临时目录，或把源码放到不含井号的目录再试。已解压的程序和登记的项目无需移动。

```powershell
python scripts/windows/bundle.py
Get-FileHash .\bin\moki-windows-x64.zip -Algorithm SHA256
```

产物为 bin\moki-windows-x64.zip 与 bin\moki-windows-x64.zip.sha256。更多操作见[完整指南](https://github.com/yintamaa/moki-xiaoci/blob/main/docs/guide.md)。
