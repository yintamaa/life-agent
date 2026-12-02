# life-agent

## 协作入口

首次进入仓库或继续旧任务时，按以下顺序恢复上下文：

1. 读取 `AGENTS.md`，确认仓库级长期规则。
2. 读取 `tasks/TASKLIST.md`，定位与当前请求匹配的任务。
3. 读取对应 `tasks/context/<TASK_ID>.md`。
4. 按需读取 `docs/knowledge/README.md` 及相关知识文档。
5. 再进入代码、配置、测试文件。

用户提到“我们的任务”“上次那个”“继续”，或请求有歧义时，先看 `tasks/TASKLIST.md`
中 `in_progress` 的任务，再判断用户指的是什么。

开始一项跨会话的任务（设计讨论、多步实现、迁移）时，先在 `tasks/TASKLIST.md` 登记并建立
任务上下文；发生有意义的推进后，同一轮写回。长期稳定事实按 `docs/knowledge/README.md`
的维护规则提炼进知识库。

## 仓库规则

- 仓库公开：任务与知识文件不写账号 ID、手机号、真实姓名、令牌、内部地址和带本机用户名的路径（用 `~` 代替）。
- 技术选型与轻量约束见 `docs/knowledge/tech-stack.md`；新增外部服务、直接依赖或客户端前先对照。
