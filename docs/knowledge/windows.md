# Windows 与跨平台复用

[用户安装与回退](../windows.md) · [本机验证脚本](../../scripts/test-local-windows.py) · [TASK-175 验收记录](../../tasks/context/TASK-175.md)

## 结论

工作台、任务调度、审批和配对已经能支撑三个桌面系统共用一套实现。原先的拆分还缺少操作系统这一层。最初编译 Windows 时，Hub 和 Node 各自依赖 Unix 用户、文件锁、进程组和额外文件描述符。越过编译之后，又在原生环境复现了端口二次交接、临时目录权限和工具启动器差异。

保留同一份 Web 和 Hub 协议。让应用决定「谁有权操作、何时切换、失败后怎么恢复」，由小型 Go 包负责本机操作。只在一个调用点出现的 Windows 特有逻辑，例如把监听套接字交给新 Hub，留在负责该功能的包中。以后扩展平台时，先为下表接口增加对应系统的实现和原生测试。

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

Windows 上，Claude Code [命令钩子](https://code.claude.com/docs/en/hooks#exec-form-and-shell-form)使用 `agent.ClaudeHookSettings` 分开传递可执行文件和参数，避免依赖默认的 Bash 或 PowerShell。工作台任务的 PreToolUse 钩子使用 `onFailure=block`，外部会话的 PermissionRequest 保留原生提示。PowerShell 不套用 Bash 的免批前缀。

## 还缺哪些验证

- Windows Server 2025 x64 覆盖原生进程、真实解压包、工作台与手机接口。Windows 10 和 11 的桌面交互、不同用户权限、移动硬盘重插、企业策略和安全软件尚需在用户机器上验证。当前没有签名安装器，未宣称 ARM64 原生支持。
- 在官方 CLI 的新配置中检查安装和未登录状态。在回环模型上用 Codex 和 Claude Code 各执行两轮，核对第二轮仍包含首轮问题和回答。真实模型登录、原生审批、各工具外部原窗口和 T3 的提供商配置须另验。遇到未授权、忙碌或无法核实的窗口时保留阻断。
- Android 和 iOS 使用同一个项目列表和任务接口。手机不能新增电脑文件夹。配对协议的回环验证、模拟器验证、连接 Windows 实机的实体手机验收分别记录。手机真实发现、跨网、防火墙、通知和断线恢复仍需同网络设备。
- iMessage 需要 Mac 数据源。依赖外部 shell 的自定义脚本、第三方连接器和插件需各自提供兼容命令或 Windows 可执行文件。保留已有的 Mac 专属迁移入口，不自动迁移用户权限或数据。

## 如何回归

1. 在 macOS 外置工作树按[本机测试流程](task-latency.md#主线交付如何减少重复等待)验证 Mac、Web、移动端和节点。用 `make test-packages` 验证独立包、`make windows` 构建 Windows x64 包。交叉编译只能证明可构建。
2. 在本地 Windows x64 主机或本地虚拟机中选择外置 NTFS 卷，工作树和专用测试目录需在同一非系统卷上。先用 `Get-Volume` 核对外置盘，设置 `$env:MOKI_TEST_ROOT` 为已存在且较短的测试目录绝对路径。准备[构建工具](../windows.md#从源码构建)，在仓库根目录执行 `python scripts/test-local-windows.py`。脚本试写两处目录，核对文件、进程、配对、目录授权、离线历史与解压包。脚本还会下载指定版本的五种 CLI，用临时用户目录验证发现、未登录状态及回环对话。不要提供真实凭据。
3. 用 [解压测试](../../scripts/test-local-bundle.py) 检查端口冲突恢复、同源管理限制、项目名包含中文和特殊字符的 Git 仓库、重新加载、升级回退和完整重启。用 [节点集成测试](../../scripts/test-node-update.py) 检查临时安装中的排队、审批、取消、损坏候选和旧任务保留。
4. Windows 客户端上从取得 ZIP 开始，核对启动、文件夹选择和手填、工具登录、首轮、追问、原生审批与设备恢复。记录实际版本和失败恢复过程。不要把回环模型、测试替身或模拟器计为真实账号和实体设备通过。
