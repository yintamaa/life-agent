// Interval counts dispatches, not hours. Fresh reviews and regressions take priority.
export const policy = {
  interval: 3,
  journeys: [
    { kind: "structure", focus: "新版工作台 · 找回正在处理的事",
      task: "从 ?ui=2 今天页认出待处理对象，进入正确会话，返回并继续。比较以会话为中心和以待决事项为中心的组织方式。记录打开前可辨认的线索、误入风险和返回后上下文。Android App WebView 默认从根路径加载。同步优化默认入口与新版的手机实际操作，检查 360 和 390 宽触控下找会话、点按范围、返回和底栏遮挡，不改原生权限。" },
    { kind: "local", focus: "小刺 · 分清新话题和继续聊",
      task: "从小刺入口开始新话题，再找回旧对话。检查空输入、历史边界、草稿和动作命名，避免把后台角色当成联系人。" },
    { kind: "structure", focus: "任务 · 看懂等待原因并恢复",
      task: "从任务列表找到需要自己处理的项，查看原因和后果，再取消返回。比较就地展开和独立详情对连续处理与误操作的影响。" },
    { kind: "local", focus: "失败后 · 知道下一步",
      task: "沿实际请求失败路径检查错误、重试与草稿保留。区分服务故障和空列表，禁止用示例记录兜底。后端根因单列。" },
  ],
};
