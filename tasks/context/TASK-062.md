# TASK-062 Discord 聊天预览与实连

接续 TASK-059。主预览未配置 Discord，当前环境没有 Bot 令牌。先在隔离的示例模式展示频道、话题和机器人私信，真实接入时默认关闭发送。

2026-12-16 用 `VITE_MOCK=1` 单独构建，入口 `/?c=discord:c4`、`/?c=discord:c5`、`/?c=discord:c6`。三个会话的 DOM 跳转和回车发送、前端 11 项测试、Discord 连接器离线测试通过。未更改主预览或向外发消息。实连按 `docs/connectors.md` 配置。
