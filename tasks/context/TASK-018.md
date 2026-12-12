# TASK-018 跨 IM 和 Agent 联合长时验证

2026-12-13 接续 TASK-013。真实时间运行隔离 hub、模拟 IM 与 CLI，覆盖定时、消息、重启、去重、权限和回归。

## 进展

隔离 hub 长测已开始。每分钟模拟同一通知重复上传，检查消息去重、确认、执行次数和 SQLite 完整性。每五分钟检查常驻会话复用与工作流定时，每十五分钟在待确认时强制重启。仅用临时目录和模拟 CLI。

## 复现方式

在仓库根目录用独立构建的二进制运行下列脚本。仅依赖 Python 标准库和本地回环连接。远程节点脚本使用独立进程组，适用于 macOS 或 Linux。三小时联合测试另含临时脚本覆盖定时并行、截断、等待、重试与取消。

```sh
go build -o /tmp/lifeagent-probe ./cmd/lifeagent
python3 -B scripts/soak_automation.py /tmp/lifeagent-probe --minutes 20
python3 -B scripts/soak_remote.py /tmp/lifeagent-probe --rounds 3 --offline 5
```

远程测试的 `lost` 场景预期工作流状态为 `failed`，脚本验证失去节点执行现场后不会自动重派，也不会把残缺团队成果当成成功。

组合 API 验收增加同名会话、同时间同正文、多次上报、来源规则隔离、验证码过滤、搜索命中、已读与禁止外发，30 轮 race 通过。定时工作流继续在真实时钟下跑审批跨周期、部分失败重试、条件跳过、截断、取消和手动恢复。
