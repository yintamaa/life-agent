# TASK-175 Windows 原生工作台与平台复用核查

用户要求「支持一下 windows」「我们的代码抽象得够不够好？不同平台的拆分复用是否完备？」。本轮以 Windows x64 原生运行为主。保留已有配置、授权、配对及任务，不发 IM 或邮件。

## 用户路径

- Windows 工作台 | 用户拿到包，在自己的可写目录解压 | 能启动、打开工作台、重启并保留数据，遇到错误知道如何重试
- 项目与执行 | 用户有本机 Git 项目和已授权工具 | 能选择项目、派发和继续工作，未授权或工具缺失时有恢复路径
- 手机与节点 | 用户在电脑工作台发起连接 | Android、iOS 和其他工作台能按原协议发现、配对和使用
- 升级与恢复 | 有运行中的 Windows 实例和新版程序 | 能检查版本、更新和回退，保留任务与审批
- 平台复用核查 | 维护者需要知道新增系统的成本 | 能定位公共规则、平台实现、剩余限制和复验方法

## 基线

从远端 main 的 f364844b 起步。macOS 上 Go 1.27.3 交叉构建 Linux amd64 成功。Windows amd64 首批失败集中于 pkg/hubupdate 与 pkg/nodeupdate 的文件所有者、锁、进程组和句柄。现有脚本只生成 Mac 与 Linux 包。对照本项目 macOS 与 Linux 的解压、首次启动、接入项目、更新和回退流程。共享资产未检出 Windows 主机，本机为 macOS，计划使用仓库 Windows CI 核实原生行为，分开记录自动化与登录真机结果。

## 平台边界

Hub 与 Node 重复管理程序快照、目录所有者、单实例和子进程管道。将这些能力放进 pkg/localproc，公共状态机保留在各自更新包。Windows 将已有间接依赖 golang.org/x/sys 提升为直接依赖，使用受维护的 Windows 文件锁、Windows 访问控制和 Winsock API，避免自建系统调用或常驻服务。保留单程序与 SQLite，不引入运行时服务或新网络端口。

## 实施

- 第一阶段在 macOS 上构建 Windows amd64 主程序和全部测试二进制。macOS 上两套更新器、进程切换、回退和钩子定向测试通过。初次 Windows CI 使用无业务凭据的 Windows Server 2025，检查本机端口、管道、目录、进程恢复及手机回环协议。未使用真实账号，未修改手机代码。
- [首轮 Windows 实测](https://github.com/yintamaa/moki-xiaoci/actions/runs/51614568173) 已成功启动工作台、私有本机连接、SQLite 和执行器，Node 更新、回退及手机配对回环通过。Hub 第二次接管端口时系统报参数无效，另有 AF_UNIX 文件权限查询失败。调整重复接管前的完成端口解绑和重解析点访问，新增 Windows 文件夹 Git 根目录核对。
- [第二轮 Windows](https://github.com/yintamaa/moki-xiaoci/actions/runs/51615095197) 验证同一目录的 Git 根路径、空提交、嵌套目录和链接变化。初次监听尚未关联完成端口，调整为保留该状态并交给 Go 绑定。提权环境套接字可能由管理员组所有，仍校验私有 ACL，只有父目录也由本人私有时才允许该所有者。
- 新增 pkg/desktop 处理本机浏览器和文件夹选择，沿用本机授权和手工输入。新增 pkg/toolcmd，五种 Agent 的版本、登录、用量、执行和其他调用共享直接 argv。仅识别静态 npm 入口，不经批处理解释用户内容。初次项目授权同时绑定启动器、实际入口及 Node.js 路径，原生直启指纹保持兼容。补充无登录的官方工具检查和五运行时测试程序。macOS 定向测试及 Windows 测试包交叉编译通过。
- [第三轮 Windows](https://github.com/yintamaa/moki-xiaoci/actions/runs/51615746606) 原生进程交接、崩溃恢复、两个私有更新器与执行器、配对回环、项目授权、含特殊字符的多行参数和入口一致性全部通过。实际安装 Codex 0.179.0、Claude Code 2.1.322，均能检测版本并在未登录时要求恢复登录。五工具检测正例为测试替身，未以此认定真实回复通过。
- 增加无 WSL 的 Windows x64 解压包、Start.cmd、来源清单与 SHA-256。复用 Mac/Linux 的空目录启动脚本验收，补测端口冲突。存储、消息只读库、私有事件队列、工作区及 agy 元数据共享 pkg/localpath，避免盘符变主机名或路径中的井号、百分号改变数据库位置。macOS 已复测路径、启动与升级。
- [解压包首测](https://github.com/yintamaa/moki-xiaoci/actions/runs/51616452343) 实际发现 Windows 初始化后程序被权限校验拦截。Python 3.13 临时目录继承的 Windows OWNER RIGHTS 表示文件当前所有者。先严格核实所有者，再接受该权限项，仍拒绝普通用户组写入。增加对应 ACL 测试。
- 外部会话改为按系统查询登记的 PID、启动时间、指定会话文件持有者和原窗口本机连接。Windows 不调用 ps 或 lsof。多进程同时占用按忙碌处理，不选择任意进程重接。在短临时目录复测 Mac 的 agy ACP、终端、Codex 发现、只读与原窗口控制。首测同时占用时会丢连接，改为标注多持有者后旧连接保留且阻断写入。Windows 另测子进程持有、关闭、PID 过滤及套接字对端。
- [第五轮 Windows](https://github.com/yintamaa/moki-xiaoci/actions/runs/51617389369) 文件持有者、同用户子进程监听、进程退出与目录权限通过，套接字对端进程未识别。增加系统返回值诊断和相互独立的打包检查。将已有任务排队、审批、配置、更新与故障恢复脚本接入 Windows，使用同一套测试 CLI 代替模型。macOS 下重新运行该脚本通过。
- [第六轮 Windows](https://github.com/yintamaa/moki-xiaoci/actions/runs/51618126793) 全部通过。系统成功返回非零 PID 即可确认套接字对端，字节计数不是该查询的可靠依据。实测已解压程序的端口冲突、重试、设备入口、审批跨代保留、队列取消、配置错误恢复、更新回退和独立节点空闲进程退出。回读构建包确认 Go 1.27.2 windows/amd64、da7976f1、vcs.modified=false。摘要一致，改用 LF 使 macOS shasum 也能直接读校验文件。
- 复查官方 Windows 工具位置。支持 [TRAE CLI 公网安装器](https://trae.cn/trae-cli/install_v2.ps1) 的固定两行入口及公开渠道校验，直接指定冲突程序仍拒绝。离线诊断只看元数据。官方工具检查增加 T3 和按摘要固定的 [agy](https://antigravity.google/cli/install.ps1)、TRAE，后两项只在 Windows 专项分支或手动验证，第三方程序不进入桌面包。复用首次授权时的完整入口检查，扩展解压包测试至同源检查、中文路径、无提交、子目录、正确根目录、重复确认与重名冲突。Mac 实测重复确认同一项目可重试且只保留一项，全量 Go 检查和隔离包测试通过。
- [第七轮原生测试](https://github.com/yintamaa/moki-xiaoci/actions/runs/51619175071) 通过。官方 Codex 0.179.0、Claude Code 2.1.322、T3 v0.1.17、agy 1.6.4、TRAE CLI 0.226.0 在 Windows Server 2025 x64 均可检测。T3 支持 thread start 所需参数，其余四项在空账户下给出登录恢复提示。桌面包通过工作区同源、提交、子目录、中文路径、重复添加和升级保留验证。
- 2026-12-25 增加正式 CLI 在回环模型下的两轮对话，断言第二次请求含首轮问题与回答。Mac 的 Codex 0.179.0 与 Claude Code 2.1.332 通过，仅验证官方 CLI 和会话存储。增加解压安装重启后可见原项目、完整配对模块和手机接口检查，统一 Tailscale 的隔离状态测试。修复匿名管道超时后重试可能抢读旧回复的情形，复测延迟拒绝和再次请求，Mac 更新器、本机进程、配对定向竞态测试与 Windows 全量 go vet 通过。
- 合入主线选卷约定 b4c01a4f。Mac 工作树、产物和 Go 编译缓存在同一外置卷的不同目录，剩余空间超过 800 GiB，编译与测试写入成功。Windows 托管临时机没有用户外置盘，增加工作区和测试卷的实际盘符、文件系统、可用空间与试写检查。未更改任何机器的系统盘配置或挂载点。
- [第八轮 Windows](https://github.com/yintamaa/moki-xiaoci/actions/runs/51620328659) 已用官方 Codex、Claude Code 在中文项目路径通过两轮本地模型测试。扩大配对测试后，手机工作区断言直接搜索 JSON 文本，反斜杠被转义导致误报。改为 Android、iOS 和只读手机分别解码比对，保留未激活不能看到的反向检查。测试结束时 taskkill 误杀已退出的旧 PID 失败，改由匿名 Windows Job Object 只回收隔离进程树并核对退出。Mac 接口、安装脚本、审批与重启复测通过。
- 补充 TRAE 离线历史的 Windows 文件层。只对本机明确指定的离线副本逐层打开，保持祖先目录句柄，不共享写入和删除，拒绝设备、网络路径、重解析点及多硬链接。三平台共用 JSONL、内存 SQLite、大小限制和一致性校验。Mac 20 项通过，Windows 独有地址测试在 Mac 跳过，命令行读取合成记录和 Windows go vet 通过。加入原生 T3 历史、TRAE 离线样本和实际解压包验收。
- [第九轮 Windows](https://github.com/yintamaa/moki-xiaoci/actions/runs/51621491015) 手机接口、T3 六项、官方五种 CLI 和两轮对话通过。实际安装包可读 TRAE 离线样本，21 项中只有打开目录时阻止改名的检查失败。Windows 只请求 FILE_READ_ATTRIBUTES 时未拦截改名，加入 FILE_LIST_DIRECTORY，保留原断言。进程树退出后原端口短暂重置；只在限时等待读取就绪状态时重试连接失败，继续检查进程存活、原项目、配置和新节点身份。
- 更新中英文首页、官网快速开始和 [Windows 指南](../../docs/windows.md)，明确测试包来源、两层解压、校验、选盘、初次授权和回退。工作区输入框沿用电脑与手机相同的能力判断。统一会话行与分组的目录名展示，Windows 盘符和网络路径只缩短标签，保留完整标识及权限检查。提供 PowerShell 的历史查看命令说明。Web 构建及全部 196 项测试、官网 11 项测试、任务规则 5 项和 Agent 入口一致性均通过。
- [跨平台拆分复核](../../docs/knowledge/windows.md) 对照共用状态机和系统接口。核心业务共用，窗口控制与工具自身支持、平台独占的渠道、可选依赖并不自动跨端。同步更新接入表、协同设计、技术选型和依赖说明。Android 和 iOS 使用 Hub 的共享页面，本次未变更移动原生包。当前 Android 正式版 0.6.6 到主线无 android 目录差异。

- 合入主线 61e625df 的同账号 Tailscale 自动发现。保留未配对不生成邀请码的断言，检查同账号发现的可见性。外置盘路径较长时 Codex 模拟套接字超过系统长度上限，缩短临时目录名，定向连续两次与 Mac 全量 Go 检查通过。实际 Mac 解压包用中文、空格和井号安装路径通过首次启动、端口冲突恢复、项目登记、热切换和完整重启。测试节点的待审、取消、回退和独立模式通过。
- 核对 [Claude Code 命令钩子](https://code.claude.com/docs/en/hooks#exec-form-and-shell-form)。Windows 任务及原窗口使用直接参数，工作台审批要求支持失败阻断的版本。保留原窗口审批。PowerShell 传递完整命令，需要用户批准，禁止规则和只读模式仍生效，拒绝不带盘符的根路径自动授权。Mac 上官方 Codex 0.179.0 和 Claude Code 2.1.332 用回环服务连续两轮通过，Claude 额外触发直接参数钩子并返回拒绝，私有测试内容未出现在请求中。此检查不代表 Windows 桌面登录验收。
- TASK-177 已停用托管测试。移除本分支早期 Windows 工作流，安装入口改为本地构建的 ZIP 与独立摘要，本轮不创建正式 Windows 发布。早期的 Windows Server 运行仅证明对应修订。后续重新使用主线本机测试入口。当前未找到授权的 Windows 实机或虚拟机，最新包、TRAE 目录保护和重启连接修正仍需在本地 Windows 复测。
- 整合 55e710bb 的本机测试规则。沿用唯一入口 `python scripts/test-local-windows.py`，补充外置盘试写、独立用户目录与环境、摘要核对、失败后继续各独立阶段，以及工作台直接审批参数和 PowerShell 路径复测。Mac 的脚本只在非 Windows 系统核对拒绝执行及测试编排，不冒充 Windows 结果。
