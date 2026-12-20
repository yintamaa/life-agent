type LineEvent = { type: string; payload: { text?: string; tool?: string } };
const tools: Record<string, string> = {
  commandExecution: "正在执行命令", webSearch: "正在查阅网页", fileChange: "正在修改文件",
  mcpToolCall: "正在调用工具", Bash: "正在执行命令", Read: "正在读取文件",
};

// Only assistant output is displayable. Never echo raw tool arguments or
// reasoning, and never carry a previous turn across the running boundary.
export function turnProgress(events: readonly LineEvent[], preview = "") {
  let text = "", tool = "", count = 0;
  for (let i = events.length - 1; i >= 0; i--) {
    const { type, payload } = events[i];
    if (type === "state" || type === "result") break;
    if (type === "tool") {
      if (!tool && !text) tool = tools[payload.tool ?? ""] ?? "正在调用工具";
      count++;
    }
    if (type === "text" && !text) text = payload.text?.split("```xiaoci")[0].trim() ?? "";
  }
  return { text: preview || text, label: preview ? "正在回答" : tool || (text ? "正在处理" : "正在思考"), count };
}
