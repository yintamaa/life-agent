# TASK-095 UI 2.0 可交互工作台对照版

沿用 TASK-093 原型评审与 TASK-094 验收方式。保留原版，提供可切换的首页、会话与按需详情，统一设计变量与组件。

## 2026-12-19 交互对照版

- 默认入口保持原样，使用 `?ui=2#/today` 查看新版。在 web 下运行 `VITE_MOCK=1 pnpm dev` 后用同一端口对照。沿用现有主题变量，提取组件与局部样式，不做全量 Tailwind 迁移，避免全局重置影响基线。
- 桌面分开主导航和会话，进行中项目显示工具与项目。首页把待处理与消息分开，今日角标排除消息并计入失败和待确认计划。运行概览按需打开，审批与失败项能在右侧核对详情。新会话首发前提示创建时机。
- 包入口 `web/src/packages/desk/index.tsx`，依赖 React、lucide-react 和局部 CSS。最短调用 `<Overview title="今天" meta="周一" mascot={null}>摘要</Overview>` 与 `<ActivityDrawer label="概览">{close => <button onClick={close}>完成</button>}</ActivityDrawer>`。宿主负责数据、路由、权限、角色图、主题和抽屉内操作后的关闭。
- 包独立严格类型检查通过。初次测试发现非浏览器环境无 location，增加保护后 42 项前端测试和生产构建通过，主 JS 仍有超过 500 kB 提示。原版 ux-check 示例回归通过。设置 PLAYWRIGHT_CORE 后执行 `node web/scripts/ux-desk.mjs <端口>`，1366、1024、390（深色）、320 宽度检查通过。覆盖抽屉关闭、消息切换、审批预览与返回、首页草稿、新建聚焦及桌面已有会话返回。未验证真机、实际发送或审批，未替换默认入口。
