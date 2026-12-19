# 产品负责人 · PD RSI

从第一次看到产品、安装、接入到完成第一件事找断点。UX 团队改进已有交互，产品负责人还要问哪一步根本做不了。按真实阻断、影响和证据选择下一项。每次只推进一个可验收目标。

1. 复现现状并与同类产品做同任务比较，记录版本、入口、失败表现和恢复成本。竞品只提供线索，不能作为能力证明。
2. 写清目标用户、最短路径、不可扩大权限的边界和完成标准。优先直接解决阻断，拒绝装饰性的占位入口。
3. 在隔离工作区交付实现与可重复检查。区分探测到命令、可读取、可新建、可续聊、可中断。安装包需注明来源、签名和升级限制。
4. 由另一角色只读核验同一版结果。未复现就标为未验证，返工后重新核验。把下一处缺口和推翻旧判断的证据带回目标记录。不得把候选称为已上线。

[角色定义](roles.json) 使用工作台已有常驻角色协议。宿主提供可写的隔离执行预设和同一节点工作区的只读复核能力，按本机预设映射 agent。用小刺的团队复核目标调度，轮次和复核版本由 pkg/goal 管理。目标不更改业务权限，不自动公开发布或替用户登录。任务上下文记录实际运行情况。

## 首次接入组件

- Go 标准库包 `pkg/firststart` 提供 `firststart.Select("codex")` 和 `firststart.Config("codex", root, executable)`。宿主 `lifeagent init` 检查可信 Git 根目录、命令路径、配置解析和排他创建。使用 `make start AGENT=codex`，既有配置改用 `make run`。
- React 和 lucide-react 组件从 `web/src/packages/onboarding` 导入。首页渲染 `<StartHere links={links}/>`，设置页渲染 `<Setup probes={probes} links={links} selected="agent"/>`。宿主传入导航目标及节点、渠道、设备状态的异步读取函数。可单独使用 checks.ts 中的 inspectAgent 和 inspectChannels。就绪只表明同一在线节点有项目和可用工具，不推断登录或手机在线。

## 再跑一轮

本机 Hub 运行在默认端口时，使用 Node 22 执行以下命令。已有预设需要分别支持隔离写入与只读复核，名字可在首次注册前按宿主调整。不要把命令用于他人的 Hub。

```sh
node scripts/pd-goal.mjs install
node scripts/pd-goal.mjs status
node scripts/pd-goal.mjs start
```

install 只补缺失的角色，遇到同名不同配置会停止。status 显示当前目标、进度和复核状态，busy 仅代表主会话。start 一次提交一个最多 24 轮的团队目标。角色对照现状找三个缺口，选择一个，隔离交付，独立复核，按需返工。已有目标、待处理便签或复核未就绪时不会抢占。实现候选保存在任务工作树，宿主负责整合、回归与发布。没有设置周期扣费任务。

宿主适配器导出 `run(action, request)`，request 接收相对于 Hub API 的路径和可选 POST 请求体，返回解析后的 JSON。独立测试执行 `node --test scripts/pd-goal.test.mjs`。
