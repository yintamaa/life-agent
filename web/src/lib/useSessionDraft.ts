import { useSyncExternalStore } from "react";
import { createDrafts } from "../packages/composer/drafts";
import { pairedPhone } from "../packages/phone";
import { draftStorage } from "../packages/phone/draftStorage";

// Browsers and old clients keep drafts in the current tab. Updated paired
// shells also survive WebView recreation. Their counter rotates on re-pairing.
const epoch = pairedPhone() ? /\bLifeAgentDraft\/(\d+)\b/.exec(navigator.userAgent)?.[1] : undefined;
const namespace = (import.meta.env.MODE === "test" ? "demo." : "") + "life-agent.drafts.v1";
const storage = typeof window !== "undefined" ? draftStorage(namespace, epoch) : undefined;
export const drafts = createDrafts({ storage, namespace });
const transient = createDrafts();

export function useDraft(key: string, memoryOnly = false) {
  const book = memoryOnly ? transient : drafts;
  return useSyncExternalStore(book.subscribe, () => book.read(key), () => book.read(key));
}

export function useSessionDraft(key: string, memoryOnly = false) {
  const book = memoryOnly ? transient : drafts;
  const value = useDraft(key, memoryOnly);
  const setValue = (text: string) => book.replace(key, value, { text, fields: {} });
  return [value.text, setValue] as const;
}

export function useHasDraft(...keys: string[]) {
  return useSyncExternalStore(drafts.subscribe, () => keys.some(key => !!drafts.read(key).text.trim()), () => false);
}

export function useDraftWarning() {
  return useSyncExternalStore(drafts.subscribe, drafts.limited, () => false);
}
