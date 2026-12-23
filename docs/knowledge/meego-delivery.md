# 飞书项目与 GitHub 交付

在「研发自动化 → 飞书项目交付」或「Agent → 工作流 → 从需求开始」打开。Web、Android、iOS 共用 Hub 上的页面，管理操作受现有本机或配对管理权限限制。只想查标题可以单独启用[只读流程包](../workflow-plugins.md#接入只读插件)。

## 安装与登录

在运行 Hub 的电脑上，用同一个系统用户安装[官方 Meegle CLI](https://github.com/larksuite/meegle-cli/blob/main/README.zh-CN.md)。本项目按 1.0.30 验证。飞书文档用的 `lark-cli` 有独立的登录态。

```sh
npm install -g @lark-project/meegle@1.0.30 --ignore-scripts
meegle version
meegle auth login --host project.feishu.cn
meegle auth status
```

使用国际版时把登录站点换成 `meegle.com`。只对本人已授权的项目操作。Hub 不启动登录、不代填凭据，使用 CLI 的当前用户配置。子进程只接收 HOME、PATH 和关闭更新检查、诊断上报、AI 转交的开关。未登录时 CLI 会隐藏业务命令，登录失效时在电脑重新授权，网络异常时先恢复网络再查状态。重新验证原流程即可。

## 先在本地验证

需要 Git、可用的本机 Codex 预设、已提交的 Git 工作区和项目测试环境。把以下段落加入 `config.yaml`。按实际预设和编译命令替换。若 URL 的空间短名与项目键相同可省略 `project_slug`。

```yaml
deliveries:
  - agent: xiaoci
    adapter: meegle
    project: example_project_key
    project_slug: demo
    test: [go, test, ./...]
```

等在跑任务和待处理操作结束，再用原配置重启。粘贴本人可读的工作项详情链接，如 `https://project.feishu.cn/demo/story/detail/42`，或输入 `demo/42`。链接仅交由 `meegle url decode` 在本地解析，先去除查询参数和片段。核对已配置的空间后，用项目键和编号执行 `meegle workitem get`，要求编号一致且有标题。返回空间键必须一致，截断或过长的内容会被拒绝。请核对该工作项描述是否已给出验收所需信息。相同工作项、仓库的重复提交会回到原记录。

本地模式从已提交 HEAD 开始，测试与评审后结束，不推送、不创建 PR、不合入。测试使用 `codex sandbox` 的 workspace-write 模式，关闭网络，不传递 Hub 的令牌环境变量。先准备依赖缓存与 Git 提交身份。沙箱仍可读取本机可访问的文件，仅在可信仓库启用。

## 可选的 GitHub 发布

安装 [GitHub CLI](https://cli.github.com/)，在工作台电脑完成 `gh auth login --hostname github.com`，以 `gh auth status --hostname github.com --active` 核实。还需配置 Git 推送权限，工作区 origin 必须指向同一仓库。确认目标分支要求审批和 CI，支持 merge commit，交付身份独占 `life-agent/meego-*` 源分支，且允许把项目键和工作项编号写入提交、PR 标题与正文。确认后再给上述同一预设增加以下字段。

```yaml
    origin_host: github.com
    repo: owner/repo
    target: main
    exclusive_source: true
```

仅支持 GitHub.com 同仓库 PR。方案确认也授权测试与代码评审通过后推送并创建 PR。PR 正文保留单独一行 `Meegle: example_project_key/42` 用于关联，不向飞书项目写回，不代投赞成票。等待明确的 APPROVED、可合并、CLEAN、完整且成功的检查汇总，至少一条实际成功。超过 100 项、草稿、自动合并、缺少审批结论或需排队合并时无法自动放行。合入使用 [GitHub 合并接口](https://docs.github.com/en/rest/pulls/pulls#merge-a-pull-request)指定已确认的 head SHA。

已有 `adapter` 绝对路径继续使用原自定义协议。更改配置不会为旧流程自动切换程序，请恢复原配置或取消后重新开始。自定义程序须自行审核，原合入协议不传预期 SHA，仍须保证分支独占。未指定适配器的旧配置保持关闭，避免默认为现有仓库取得发布权限。

## 证据与人工确认

1. 核验需求后准备代码。发布模式从配置仓库的目标分支克隆。每个流程独占 `data_dir/deliveries/<run-id>`，删除副本的推送远端，保留原工作区未提交改动。
2. 原生 Codex 只读写出 Markdown 方案，两个独立只读任务分别核对实现及验收。结论必须有依据、明确通过、没有阻断项。方案保存在步骤中，可下载。**确认方案**后才允许编辑。填写意见退回后重新评审。此确认也允许测试和代码评审通过后推送交付分支并建 PR。
3. 开发和测试编写使用同一份隔离代码。检查测试阶段文件变化，记录提交和差异摘要，在干净副本执行配置的测试，保存退出结果、日志摘要和 SHA。再用只读任务评审基线至提交的差异。文件变化和退出码不能单独证明用例充分，需核对评审及 CI。方案评审阻断自动修订一次，测试失败或代码评审阻断共用一次自动修复机会。再次失败需人工处理。
4. 发布模式只推送交付分支，不强推。创建标注工作项的 PR，等待平台冲突、评审和所有检查通过，至少有一项实际成功的 CI。等待期间约 45 秒重查。缺失、截断、冲突的证据不会放行。需要同事评审时按仓库流程完成，系统不代投赞成票。
5. **确认合入**绑定运行修订号、MR 和已测试 SHA，授权十分钟有效。合入前重新读取工作项关联、分支、提交、CI 与仓库审批，采用 merge commit、不压缩。仅在平台返回 merged、目标包含合并提交且第二父提交等于测试 SHA 后完成。IM 和 Webhook 都不能替代工作台确认。

## 异常处理

- 通用调度器定期推进 SQLite 中的交付记录。任务先持久化编号，再派给本机节点。失败可重试或填写意见退回，退回开发会清除旧测试和授权。停止后不会回滚已经发出的操作，保留本地交付目录和既有 PR。
- 创建 PR 响应不明时先在平台按分支核对，再填写已有 PR 编号。若确认未创建，可在平台为同一分支建 PR 后关联。合入请求前先持久化只读核验步骤。响应丢失、重启或平台状态滞后时只查询结果，不自动重发合入。
- 流程针对单条需求和单仓库。方案、记录与证据落本机，未默认发布到 Wiki、回填飞书项目字段或群发通知。完整版本排期、跨仓测试、专用联调环境及外部发布仍遵守各项目流程。
- 对照 Collie 的 GitForge，沿用已有事件跟踪和去重思路。借鉴 Persona 的一次性、限时、精确对象授权。运行时复用 Life Agent 的工作流历史、任务与原生 Codex，不接入第二套服务。实现入口在 `internal/work/delivery.go`、`internal/delivery/`、`internal/api/delivery.go` 和 `web/src/components/Deliveries.tsx`。
