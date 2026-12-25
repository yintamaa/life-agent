# Windows 与跨平台复用

[用户安装与回退](../windows.md) · [本机验证脚本](../../scripts/test-local-windows.py) · [TASK-175 验收记录](../../tasks/context/TASK-175.md)

## 结论

工作台、任务调度、审批和配对已经能支撑三个桌面系统共用一套实现。原先的拆分还缺少操作系统这一层。最初编译 Windows 时，Hub 和 Node 各自依赖 Unix 用户、文件锁、进程组和额外文件描述符。越过编译之后，又在原生环境复现了端口二次交接、临时目录权限和工具启动器差异。

保留同一份 Web 和 Hub 协议。让应用决定「谁有权操作、何时切换、失败后怎么恢复」，由小型 Go 包负责本机操作。只在一个调用点出现的 Windows 特有逻辑，例如把监听套接字交给新 Hub，留在负责该功能的包中。以后扩展平台时，先为下表接口增加对应系统的实现和原生测试。

2026-12-26 核对 [TASK-180](../../tasks/context/TASK-180.md)。Windows 用 [Start.cmd](../../scripts/windows/Start.cmd) 启动本机程序，在默认浏览器打开[同一份工作台](../../web/embed.go)。浏览器访问另一台已更新的 Hub 时，刷新就能使用它提供的名称菜单。Windows 自己运行旧版 Hub 时，页面随程序打包，需要[更新本地程序](../windows.md#排查与更新)才有新入口。只改本机接收任务的工作台时，在本机工作台单独确认。区分这两个动作见[使用说明](../windows.md#常用操作)。

在 2a996d88 上固定 amd64、关闭 cgo，分别对 darwin、linux、windows 执行 `go list -f '{{.ImportPath}} {{join .Imports " "}}' ./pkg/...`。三个系统的 30 个能力包都有相同的 6 条仓内直接依赖。agent、firststart、meegle、traediag 引用 toolcmd，hubupdate 和 nodeupdate 引用 localproc。没有包反向引用 internal、cmd 或 web。这个核对能说明依赖方向。每个平台的权限、窗口控制和安装体验仍要分别验证。

## 三个电脑系统各做什么

下表描述代码路径。每次验证的系统、版本与未通过项目见[任务记录](../../tasks/context/TASK-175.md)。

| 场景 | macOS | Linux | Windows x64 |
| --- | --- | --- | --- |
| 打开本机工作台 | Start.command 和系统 open | start.sh 和 xdg-open，缺桌面时手动访问 | Start.cmd 和 ShellExecute，浏览器未打开时看启动窗口 |
| 登记可信项目 | 系统对话框或手填 | 手填 | Windows 文件夹选择器或手填盘符路径 |
| 启动执行器 | Unix 可执行文件、管道和进程组 | 同 macOS 的 Unix 实现 | .exe 或受支持的启动器，按句柄交接管道 |
| 识别原窗口 | 进程与文件持有者、套接字对端 | 共享 Unix 逻辑，使用 Linux 的对端查询 | 按已登记的 PID、文件与本机套接字核对，不可确认时保留限制 |
| 手机接入 | 共享配对服务与工作台 | 共享配对服务与工作台 | 相同协议，需在真实网络核对系统防火墙及设备发现 |
| 本机专有能力 | iMessage 数据、旧版本机迁移 | 不提供 Mac 本地数据入口 | 不提供 Mac 本地数据入口 |

浏览器按使用者的键盘显示快捷键，访问的电脑可以是另一个系统。文件夹选择权由运行 Hub 的电脑确认。历史查看说明同时提供 PowerShell 和 Unix 命令，切换说明不会更改运行位置、工具或权限。

## 代码入口

| 入口和最短调用 | 共用逻辑 | 平台差异及宿主职责 |
| --- | --- | --- |
| [localproc](../../pkg/localproc) · `localproc.PrivateDir(dir, true)`、`localproc.Lock(path)`、`localproc.Snapshot(dir, exe, prefix)` | 只复制已经打开并核对的文件，计算摘要，锁随文件关闭释放 | Unix 查所有者和权限位，Windows 查 ACL、文件句柄和重解析点，使用 [LockFileEx](https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-lockfileex)。宿主选择数据目录，保留在用快照并处理回退。 |
| [hubupdate](../../pkg/hubupdate) 和 [nodeupdate](../../pkg/nodeupdate) · `Command(ctx, dir, "status")` | 两者都复用 localproc 的快照、目录、锁、管道与短路径。Hub 保持地址，Node 负责执行器版本、队列与退役。 | Unix 使用 ExtraFiles。Windows 只继承指定的管道句柄，在新 Hub 启动后用 [WSADuplicateSocketW](https://learn.microsoft.com/en-us/windows/win32/api/winsock2/nf-winsock2-wsaduplicatesocketw) 交接监听端口。应用负责预检、配置、待审批任务与配对状态。 |
| [toolcmd](../../pkg/toolcmd) · `toolcmd.CommandContext(ctx, path, args...)` | 五个运行时共用参数传递，项目授权用 `toolcmd.Inputs(path)` 识别实际入口。 | Unix 直接执行。Windows 支持 .exe、[npm 固定入口](https://github.com/npm/cmd-shim/blob/main/lib/index.js)和同目录原生启动器，直接传递参数。发行渠道、登录与版本由运行时核对，宿主决定授权。未知批处理拒绝启动。 |
| [desktop](../../pkg/desktop) · `desktop.PickFolder(ctx)`、`desktop.OpenWorkbench(ctx, url)` | 只打开本机回环工作台。选择目录不等于授予访问权。 | macOS 使用系统对话框，Windows 调用固定的 PowerShell 文件夹选择器。不可用时手填路径。宿主先验证同源和本机管理权限，再由 [workspace](../../pkg/workspace) 核对目录、Git 根目录和提交。 |
| [localpath](../../pkg/localpath) · `localpath.URI(path, "mode=ro")` | 文件 URI 统一处理井号、百分号和空格。逆向读取只接受绝对本地路径。 | Windows 保留盘符，避免把它当成主机名。应用负责限定文件来源、打开模式和事务。显示项目名不能改写会话标识或授权路径。 |
| [会话归属](../../internal/node/owner_windows.go) · `localproc.FileOwners(ctx, locks, pid)` | 目录和进程信息只用于核实已有候选。持有者不唯一时不选取任意进程写入。 | Unix 使用 ps 和 lsof，Windows 查询登记的进程、[指定文件的持有者](https://learn.microsoft.com/en-us/windows-hardware/drivers/ddi/wdm/ne-wdm-_file_information_class)和本机套接字对端。原窗口是否能控制仍取决于各工具提供的通道。 |
| [TRAE 离线历史](../../pkg/traediag) · `traediag.Read(ctx, python, args, out, diag)` | Python 解析同一份 JSONL 或一致的非 WAL SQLite 离线副本。以只读方式打开，数据库只在内存反序列化。 | Unix 逐层使用目录描述符。Windows 使用 [CreateFileW](https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-createfilew) 保持祖先目录句柄，检查重解析点、硬链接和读取期间变化。宿主只在用户主动调用本机命令时提供解释器与截止时间。 |

Windows 系统接口使用 go.mod 中原有的 `golang.org/x/sys` 模块。桌面包无需额外数据库、服务或 WSL。官方工具按需安装，验证用的工具、样本和辅助脚本不进入压缩包。

Windows 上，Claude Code [命令钩子](https://code.claude.com/docs/en/hooks#exec-form-and-shell-form)使用 `agent.ClaudeHookSettings` 分开传递可执行文件和参数，避免依赖默认的 Bash 或 PowerShell。工作台任务的 PreToolUse 钩子使用 `onFailure=block`，外部会话的 PermissionRequest 保留原生提示。PowerShell 不套用 Bash 的免批前缀。独立执行器和内置节点均在 `Node.ListenHooks` 确认监听与权限后接入。启动失败就停止接入，退出时撤销地址并清理私有目录。

## 哪些地方仍然分开

- 两套更新器共享快照、锁和管道。Hub 要维持监听端口，Node 要保留排队任务和审批，切换条件与退役时间不同。两个状态机各自保留，回归时同时跑真实进程交接。
- ZIP 的模板与工作流样本都从 Git 读取，解压验收共用一个脚本。Unix 和 Windows 仍各自组装启动器，Windows 还要处理 CRLF、UTF-8 文件与摘要。新增打包文件时，同步核对 [Unix 打包](../../scripts/local-bundle.sh)、[Windows 打包](../../scripts/windows/bundle.py) 和[解压白名单](../../scripts/test-local-bundle.py)。
- 操作系统提供的能力不代表第三方工具也提供对应接口。插件按 `windows-amd64` 等平台标识选择可执行文件。仅提供 Unix 命令的插件、依赖 `sh` 的自定义命令仍需单独适配。新增 CLI 应沿用启动、授权和验证入口，逐项补[工具接入表](agent-coverage.md)。
- 部分历史测试仍依赖 Unix shell、符号链接和固定路径。Windows 验证脚本选择可在该平台运行的测试，不能据此宣称整库测试原生通过。优先把仍需跨端复用的子进程样例改为真实测试二进制或 CLI 专项测试。
- 三个系统的生产构建都使用 [web/scripts/build.mjs](../../web/scripts/build.mjs)。源码路径带 `#` 或 `?` 时，Vite 会把路径的一部分当作网址参数。此时在同一卷的临时目录构建，离线复用 pnpm 已安装的依赖，输出仍放在原来的 web/dist。前端还需要 pkg/pairpanel 的资源。新增跨目录资源时同步核对这条构建路径。

## 还缺哪些验证

- Windows Server 2025 x64 覆盖原生进程、真实解压包、工作台与手机接口。Windows 10 和 11 的桌面交互、不同用户权限、移动硬盘重插、企业策略和安全软件尚需在用户机器上验证。当前没有签名安装器，未宣称 ARM64 原生支持。
- 在官方 CLI 的新配置中检查安装和未登录状态。在回环模型上用 Codex 和 Claude Code 各执行两轮，核对第二轮仍包含首轮问题和回答。真实模型登录、原生审批、各工具外部原窗口和 T3 的提供商配置须另验。遇到未授权、忙碌或无法核实的窗口时保留阻断。
- Android 和 iOS 使用同一个项目列表和任务接口。手机不能新增电脑文件夹。配对协议的回环验证、模拟器验证、连接 Windows 实机的实体手机验收分别记录。手机真实发现、跨网、防火墙、通知和断线恢复仍需同网络设备。
- iMessage 需要 Mac 数据源。依赖外部 shell 的自定义脚本、第三方连接器和插件需各自提供兼容命令或 Windows 可执行文件。保留已有的 Mac 专属迁移入口，不自动迁移用户权限或数据。

## 如何回归

1. 在 macOS 外置工作树按[本机测试流程](task-latency.md#主线交付如何减少重复等待)验证 Mac、Web、移动端和节点。用 `make test-packages` 验证独立包，另跑 `make test-windows-cross` 检查 Windows x64 的整库静态分析、测试程序和独立包编译。后者只做交叉编译。运行 `make windows` 构建 Windows x64 包。
2. 在本地 Windows x64 主机或本地虚拟机中选择外置 NTFS 卷，工作树和专用测试目录需在同一非系统卷上。先用 `Get-Volume` 核对外置盘，设置 `$env:MOKI_TEST_ROOT` 为已存在且较短的测试目录绝对路径。准备[构建工具](../windows.md#从源码构建)，在仓库根目录执行 `python scripts/test-local-windows.py`。脚本试写两处目录，核对文件、进程、配对、目录授权、离线历史与解压包。脚本还会下载指定版本的五种 CLI，用临时用户目录验证发现、未登录状态及回环对话。不要提供真实凭据。
3. 用 [解压测试](../../scripts/test-local-bundle.py) 检查端口冲突恢复、同源管理限制、项目名包含中文和特殊字符的 Git 仓库、重新加载、升级回退和完整重启。用 [节点集成测试](../../scripts/test-node-update.py) 检查临时安装中的排队、审批、取消、损坏候选和旧任务保留。
4. Windows 客户端上从取得 ZIP 开始，核对启动、文件夹选择和手填、工具登录、首轮、追问、原生审批与设备恢复。记录实际版本和失败恢复过程。不要把回环模型、测试替身或模拟器计为真实账号和实体设备通过。
