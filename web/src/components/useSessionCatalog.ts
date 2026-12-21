import { useEffect, useState } from "react";
import { isMock, req } from "../api";
import type { ModelCatalog } from "../packages/model-picker";

export const reasoningSettings = "#/settings?section=reasoning";

export function useReasoningRevision() {
  const [revision, refresh] = useState(0);
  useEffect(() => {
    const invalidate = () => { if (!document.hidden) refresh(n => n + 1); };
    window.addEventListener("lifeagent:reasoning", invalidate);
    document.addEventListener("visibilitychange", invalidate);
    return () => {
      window.removeEventListener("lifeagent:reasoning", invalidate);
      document.removeEventListener("visibilitychange", invalidate);
    };
  }, []);
  return revision;
}

export function useSessionCatalog(node?: string, workspace?: string, runtime?: string) {
  const key = node && workspace && runtime && !isMock() ? new URLSearchParams({ node, workspace, runtime }).toString() : "";
  const defaults = useReasoningRevision();
  const [entry, setEntry] = useState<{ key: string; data: ModelCatalog }>();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    req<ModelCatalog>("/api/session/models?" + key, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setEntry({ key, data }); })
      .catch(() => { if (!controller.signal.aborted) setEntry({ key, data: runtime === "traecli"
        ? { verification_required: true, warning: "暂时无法核对 TRAE CLI 登录状态" }
        : { warning: "无法读取模型和思考等级" } }); });
    return () => controller.abort();
  }, [key, revision, runtime, defaults]);
  return { catalog: entry?.key === key ? entry.data : undefined, enabled: !!key,
    retry: () => { setEntry(undefined); setRevision(n => n + 1); } };
}
