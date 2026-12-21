# Life Agent 的商业模式与 Orca 源码对照

2026-12-21，来源为 [TASK-125](../../tasks/context/TASK-125.md)。对照 [Orca `fd496e6`](https://github.com/stablyai/orca/tree/fd496e64a2379bba808e2b28e904dcfed419b9b9) 的官方源码归档和 Life Agent `14ba6b6` 所在工作区。上游 `package.json` 标记 `1.4.214`。只读分析，未运行 Orca、访问私有服务或验证销售数据。

## 确认的方向

Life Agent 采用**个人免费自托管、可选付费托管服务、企业授权与支持**的模式。用户可以继续使用自己的设备和模型订阅。具体套餐、价格、服务承诺和开源许可证尚未确定。下表是建议，未上线或实测。

| 使用者 | 建议保留的能力或付费价值 | 如何验证 |
| --- | --- | --- |
| 自己有电脑、愿意部署的个人 | 本地 Hub、消息整理、派活、审批、工作流、私网配对与自建中继免费。基础权限和设备撤销对所有人开放 | 断开托管服务，仍可在私网查看原有数据、撤销设备和使用自己的节点 |
| 想在外面处理工作的人 | 首先试验按 Hub 订阅的跨网连接与审批提醒。数据默认留在个人 Hub，明确告知电脑需要在线 | 在外网收到一次有效提醒，打开原任务，审批后确认执行结果。观察跨网成功率、重复提醒率、次周复用和每个活跃 Hub 的带宽及支持成本 |
| 需要电脑关机后继续跑任务的人 | 另行验证常在线节点。先支持用户自有主机，再评估托管算力和存储成本 | 关机后仍有 Hub 和执行节点在线，任务能完成。检查停止计费、资源回收和数据迁回 |
| 管理多台设备的组织 | 按组织授权，提供统一策略、设备回收、审计导出、私有部署与升级支持 | 管理员撤销设备或收紧策略后，各入口的下一次执行都受限，记录能追到策略版本 |

**优先验证出门后能收到并处理一次审批。** 这一步能保留 Life Agent 从个人消息和待办出发的特点。仅开通中继无法让休眠中的电脑继续工作。先分别测量“连不上”和“机器离线”造成的失败，再决定是否承担托管执行成本。

## 源码中值得借鉴的做法

1. **把公开协议和托管运维分开。** Orca 的 [根许可](https://github.com/stablyai/orca/blob/fd496e64a2379bba808e2b28e904dcfed419b9b9/LICENSE) 为 MIT，[云端说明](https://github.com/stablyai/orca/blob/fd496e64a2379bba808e2b28e904dcfed419b9b9/cloud/README.md#L15-L35) 区分中继、推送和连接器。中继与推送运行代码公开，生产部署配置与运维工具单独维护，托管连接器公开协议。Life Agent 可继续保留[自建中继](../pairing.md#自建公网中继)和轻量 Hub。托管侧按租户管理凭据、额度和运维。仓库根目录、README 与项目清单未见覆盖整个 Life Agent 的许可，已有子目录的 MIT 声明只覆盖相应代码。对外承诺开源范围前要先确定根许可。
2. **先核清手机连接的边界。** Orca 的[手机与主机分别向中继发起连接](https://github.com/stablyai/orca/blob/fd496e64a2379bba808e2b28e904dcfed419b9b9/cloud/README.md#L1-L10)。Life Agent 的 [Relay](../../internal/pairlink/relay.go) 匹配 Hub 和电脑节点，用一个注册密钥和全局连接上限。[手机工作台](../../internal/pairlink/lan.go) 使用私网监听与设备授权。托管前需单独接通手机通道，保留设备身份验证、撤销和直连回退，禁止把本机管理页暴露出去。单进程共享密钥也不能直接分给多个客户。
3. **先解决提醒丢失和重复。** Orca 的 [DurablePushStore.accept](https://github.com/stablyai/orca/blob/fd496e64a2379bba808e2b28e904dcfed419b9b9/cloud/apps/push/src/delivery/durable-push-store.ts#L45-L115) 按主机、事件和接收设备去重，限制数量与有效期，按投递租约重试。Life Agent 的 [Web Push](../../internal/push/push.go) 已清理失效订阅，内存队列满时仍会丢通知。建议用现有 SQLite 持久化必要的事件标识、目标设备和到期时间，推送内容最小化。设备打开时重查审批状态，过期或已处理的请求直接展示结果。保留 [Android 前台服务](../android.md)、[iOS 前台事件流](../ios.md) 和 [Web Push](../guide.md#网页推送) 各自的送达边界。
4. **常驻 Agent 重启后，先判断哪些任务还应该继续。** Orca [先关闭已结束的对话，再筛选可唤醒的 Bot](https://github.com/stablyai/orca/blob/fd496e64a2379bba808e2b28e904dcfed419b9b9/src/main/bots/bot-chat-restart-wake.ts#L23-L68)，状态不明时不自动唤醒。[首次指令重试](https://github.com/stablyai/orca/blob/fd496e64a2379bba808e2b28e904dcfed419b9b9/src/main/bots/bot-kickoff-retry.ts#L21-L54) 还检查在途提交和是否已回答。我们已有[工作流预留任务 ID 和先保存后派发](../../internal/work/workflow.go)。可优先验证远端仍运行、本地重启和已暂停任务三种情况，避免同一次外部写入被重复执行。
5. **企业策略要约束真实执行入口。** Orca [管理配置](https://github.com/stablyai/orca/blob/fd496e64a2379bba808e2b28e904dcfed419b9b9/docs/site/content/docs/managed-configuration.mdx#L20-L39) 覆盖桌面、守护进程和命令行。[身份检查](https://github.com/stablyai/orca/blob/fd496e64a2379bba808e2b28e904dcfed419b9b9/src/shared/orca-profiles/orca-managed-auth-gate.ts#L69-L130) 区分未登录、组织不符和离线宽限已过。我们已有[工具审批策略](../../pkg/approval/policy.go)。组织策略应作为权限上限，在 Hub 派发和节点执行前核验，并按[运行时覆盖表](agent-coverage.md)检查全部入口。组织管理与个人使用分开，个人消息默认不进入组织审计。

## 如何理解上游的商业化

[Orca 企业页](https://orca.dev/enterprise) 展示面向组织的能力。[运行环境说明](https://github.com/stablyai/orca/blob/fd496e64a2379bba808e2b28e904dcfed419b9b9/docs/site/content/docs/ways-to-run.mdx#L12-L22) 明确云主机由用户自备，按工作区创建环境也走用户的云账户。[创建失败的清理逻辑](https://github.com/stablyai/orca/blob/fd496e64a2379bba808e2b28e904dcfed419b9b9/src/main/ephemeral-vm/failed-start-cleanup.ts#L27-L72) 展示了云资源生命周期的额外成本。可以从公开代码验证托管服务的技术边界，不能据此认定中继已经收费、云主机转售已上线或某项业务贡献了多少收入。
