export function brief(head, out, previous) {
  return [
    "TASK-089 工作台 UX 自动改进，基准 main " + head + "。按 workbench-ux 走查。先读 " + out + " 下 checks.json、两份 *-inventory.json 及相关桌面与手机截图。上轮结果 " + previous,
    "你与 ux-agy 必须实际讨论。先按影响判断最值得修的一处，给出页面、证据和反例，通过 team-plan 交给 ux-agy 独立反驳。转述数据，不能假定对方能访问截图。收到回复再决策。",
    "自动执行器可修复这三类低于24px的目标：wall（小刺管理角色和已完成按钮），ask（首页任务链接），search（知识搜索输入）。仅在确有问题、扩大到32px不会挤压相邻内容时同意。请 agy 和你分别在最终文本单独一行写 UX_FIX=wall 或 UX_FIX=ask 或 UX_FIX=search 或 UX_FIX=none，只写一个。双方一致后执行器自行改样式并复测，你们不用编辑这类文件。",
    "若有更高优先级的新交互问题，选择 none。授权 Codex 仅在自己的隔离工作树 web/src 中实现一处可逆修复，转述补丁交给 agy 复核，留下候选。禁止修改权限、外发、依赖、真实数据和执行器，禁止提交推送或发布。无可靠证据不改。输出复现、异议、取舍、验证与一条下轮可复用用例。限400字。",
  ].join("\n");
}
