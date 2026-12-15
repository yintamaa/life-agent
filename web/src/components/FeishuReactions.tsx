import { useCallback, useEffect, useState } from "react";
import { req } from "../api";
import { emotionSymbol } from "../lib/feishuEmoji";
import "./FeishuReactions.css";

type Emotions = { inline?: string[]; reactions?: Record<string, number> };
type Page = Record<string, Emotions>;

// Load separately from message history. Older plugins and offline accounts
// can still display a complete page without waiting for this optional tool.
export function useEmotions(id: string, latest: string | undefined, online: boolean) {
  const [values, set] = useState<Page>({});
  const load = useCallback(async (before?: string, signal?: AbortSignal) => {
    if (!online) return;
    const path = "/api/conversations/" + encodeURIComponent(id) + "/emotions";
    try {
      const result = await req<Page>(path + (before ? "?before_id=" + encodeURIComponent(before) : ""), { signal });
      if (!signal?.aborted) set(prev => ({ ...prev, ...result }));
    } catch { /* Keep the last successful rendering during a reconnect. */ }
  }, [id, online]);
  useEffect(() => {
    if (!latest || !online) return;
    const controller = new AbortController();
    const refresh = () => { if (!document.hidden) void load(undefined, controller.signal); };
    refresh();
    document.addEventListener("visibilitychange", refresh);
    const timer = setInterval(refresh, 60000);
    return () => {
      controller.abort();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [latest, online, load]);
  return { values, load };
}

export function FeishuReactions({ counts }: { counts?: Record<string, number> }) {
  if (!counts || !Object.keys(counts).length) return null;
  return <div className="feishu-reactions" aria-label="表情回应">
    {Object.entries(counts).map(([key, n]) =>
      <span key={key} title={key} aria-label={key + " " + n}>{emotionSymbol(key)} {n}</span>)}
  </div>;
}
