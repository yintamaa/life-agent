import { useEffect, useState } from "react";
import { isMock, req } from "../api";
import type { ModelCatalog } from "../packages/model-picker";

export function useSessionCatalog(node?: string, workspace?: string, runtime?: string) {
  const key = node && workspace && runtime && !isMock() ? new URLSearchParams({ node, workspace, runtime }).toString() : "";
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
  }, [key, revision, runtime]);
  return { catalog: entry?.key === key ? entry.data : undefined, enabled: !!key,
    retry: () => { setEntry(undefined); setRevision(n => n + 1); } };
}
