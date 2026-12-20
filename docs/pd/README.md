# 产品负责人 · PD RSI

从第一次看到产品、安装、接入到完成第一件事找断点。UX 团队改进已有交互，产品负责人还要问哪一步根本做不了。按真实阻断、影响和证据选择下一项。每次只推进一个可验收目标。

1. 复现现状并与同类产品做同任务比较，记录版本、入口、失败表现和恢复成本。竞品只提供线索，不能作为能力证明。
2. 写清目标用户、最短路径、不可扩大权限的边界和完成标准。优先直接解决阻断，拒绝装饰性的占位入口。
3. 在隔离工作区交付实现与可重复检查。区分探测到命令、可读取、可新建、可续聊、可中断。安装包需注明来源、签名和升级限制。
4. 由另一角色只读核验同一版结果。未复现就标为未验证，返工后重新核验。把下一处缺口和推翻旧判断的证据带回目标记录。不得把候选称为已上线。

[角色定义](roles.json) 使用工作台已有常驻角色协议。宿主提供可写的隔离执行预设和同一节点工作区的只读复核能力，按本机预设映射 agent。用小刺的团队复核目标调度，轮次和复核版本由 pkg/goal 管理。目标不更改业务权限，不自动公开发布或替用户登录。任务上下文记录实际运行情况。

## 首次接入组件

- Go 标准库包 `pkg/firststart` 提供 `firststart.Select("codex")` 和 `firststart.Config("codex", root, executable)`。宿主 `lifeagent init` 检查可信 Git 根目录、命令路径、配置解析和排他创建。使用 `make start AGENT=codex`，既有配置改用 `make run`。
- React 和 lucide-react 组件从 `web/src/packages/onboarding` 导入。首页渲染 `<StartHere links={links}/>`，设置页渲染 `<Setup probes={probes} links={links} selected="agent"/>`。宿主传入导航目标、step 路由和 toolName 显示名称、可选手机访问地址及节点、渠道、设备状态的异步读取函数。可单独使用 checks.ts 中的 inspectAgent 和 inspectChannels。就绪只表明同一在线节点有项目和可用工具，不推断登录或手机在线。

## 再跑一轮

本机 Hub 运行在默认端口时，使用 Node 22 执行以下命令。已有预设需要分别支持隔离写入与只读复核，名字可在首次注册前按宿主调整。不要把命令用于他人的 Hub。

```sh
node scripts/pd-goal.mjs install
node scripts/pd-goal.mjs status
node scripts/pd-goal.mjs start
```

install 只补缺失的角色，遇到同名不同配置会停止。status 显示当前目标、进度和复核状态，busy 仅代表主会话。start 一次提交一个最多 24 轮的团队目标。角色对照现状找三个缺口，选择一个，隔离交付，独立复核，按需返工。已有目标、待处理便签或复核未就绪时不会抢占。实现候选保存在任务工作树，宿主负责整合、回归与发布。没有设置周期扣费任务。

宿主适配器导出 `run(action, request)`，request 接收相对于 Hub API 的路径和可选 POST 请求体，返回解析后的 JSON。独立测试执行 `node --test scripts/pd-goal.test.mjs`。

## 第一轮差距与下一次验收

依据 [Persona 上手路径](https://github.com/nwverse/persona/blob/main/README.zh-CN.md#开始使用)、[本项目的原生会话能力](../knowledge/native-harness.md) 和本轮空白安装实测排序。优先级按是否阻断首次完成任务判断，目前没有用户人数统计。

| 顺序 | 用户在哪里停下 | 本轮进展 | 下一次如何验收 |
| --- | --- | --- | --- |
| 1 | 新人拿不到可直接运行的程序，手机还要自行编译 | Mac 本机包、Android 测试包、新手入口 | 干净设备从可信下载入口安装、配对、升级，已有数据保留 |
| 2 | 先开空工作台后，用户不知道怎么授权项目 | 首次可指定工具和项目，已配置用户可以重新检查 | 新版 Mac 包已支持双击选择工具和项目，下一步验证第一条真实回复，失败能恢复，其他权限不变 |
| 3 | 在手机上无法继续 T3 或 TRAE 原会话 | [本机只读历史](history.md) | 在获准的真实项目按节点列出原线程，核对归属、消息与在线能力，只有确认协议和回执后才开放发送 |

一次接续使用 `node scripts/pd-goal.mjs follow`。进程最多等待 30 分钟，绑定调用时的 PD 团队目标。仅在同一目标成功收尾并能开启新话题时再跑一轮。暂停、取消或切换话题会退出。不会自动确认权限、合并工作树或再次递归接续。

已有默认配置时，宿主可调用 `firststart.Profile("codex", root, executable)` 生成独立目录与配置。用 `CheckBlank(current, template)` 验证默认配置未被修改，宿主检查工具、项目、链接与文件冲突。独立项目仅监听本机 7791，同一时间只能运行一个。

## 候选与正式交付

PD 启动时显式传 require_integration，也兼容旧版脚本的 PD 目标前缀。团队 finish 通过后进入 candidate。工作树的复核只证明候选，不能推动下一轮。执行角色无权通过 finish 填写正式验收记录。宿主负责逐项对照用户原始目标，整合后从正式入口实测，保留失败恢复证据。缺登录、回执或其他必需条件时保留待落地状态，不提交验收。

pkg/goal 的 Goal.Integrate(id, winner, receipt) 只接受当前目标和已复核候选。宿主验收程序在本机向 POST /api/assistant/goals/{id}/integrate 提交 winner 和 receipt 对象，使用 X-Lifeagent-Admin 请求头值 1。receipt 必须包含 version、entry、result、recovery 四个字段。仅适用于受信任的本机进程。它检查身份、状态和字段完整性，实际证据的真实性由验收程序核实。follow 要求 done 及宿主验收记录，旧目标无记录不会被当作已落地。
