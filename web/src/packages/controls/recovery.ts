export type FailureKind =
  | "initial"
  | "refresh"
  | "pagination"
  | "action"
  | "send"
  | "uncertain"
  | "unsupported";

export interface FailureInput {
  error: string;
  kind: FailureKind;
  subject: string;
  hasCached?: boolean;
  draftKept?: boolean;
  status?: number;
}

export interface FailureCopy {
  title: string;
  detail: string;
  hint: string;
}

export function formatFailureReason(error: string, status?: number): string {
  const raw = (error || "").replace(/\s+/g, " ").trim();
  const network =
    !status &&
    (!raw ||
      /failed to fetch|networkerror|load failed|fetch failed|network request failed|abort/i.test(raw));
  if (network) return "无法连接服务";
  const clean = raw.length > 140 ? raw.slice(0, 140) + "…" : raw;
  if (status && (!clean || clean === String(status))) return `HTTP ${status}`;
  if (status && !clean.includes(String(status))) return `HTTP ${status} · ${clean}`;
  return clean || "服务暂时不可用";
}

export function describeFailure(input: FailureInput): FailureCopy {
  const reason = formatFailureReason(input.error, input.status);
  const { subject, kind, hasCached, draftKept } = input;

  if (kind === "initial") {
    return {
      title: `未能读取${subject}`,
      detail: reason,
      hint: "当前是服务或网络故障，不是空列表。恢复后可继续操作。",
    };
  }
  if (kind === "refresh") {
    return {
      title: hasCached ? `${subject}刷新失败，当前显示上次结果` : `未能读取${subject}`,
      detail: reason,
      hint: hasCached ? "你可以继续浏览已加载内容，或重试刷新。" : "请检查服务状态后重试。",
    };
  }
  if (kind === "pagination") {
    return {
      title: `未能加载更多${subject}`,
      detail: reason,
      hint: "已加载内容已保留，可重试继续加载。",
    };
  }
  if (kind === "uncertain") {
    return {
      title: `${subject}结果未确认，请先到原渠道核对`,
      detail: reason,
      hint: draftKept
        ? "草稿已保留。为避免重复发送，请先确认原渠道是否已收到。"
        : "为避免重复发送，请先确认原渠道是否已收到。",
    };
  }
  if (kind === "unsupported") {
    return {
      title: `${subject}暂不支持发送`,
      detail: reason,
      hint: draftKept ? "草稿已保留，可复制后在原客户端回复。" : "请在原客户端操作。",
    };
  }
  if (kind === "send") {
    return {
      title: `${subject}发送失败`,
      detail: reason,
      hint: draftKept ? "草稿已保留，可直接重试或复制。" : "请稍后重试。",
    };
  }
  return {
    title: `${subject}失败`,
    detail: reason,
    hint: "请检查状态后重试。",
  };
}
