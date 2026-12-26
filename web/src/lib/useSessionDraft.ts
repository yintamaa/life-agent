import { useSyncExternalStore } from "react";
import { createDrafts } from "../packages/composer/drafts";
import { pairedPhone } from "../packages/phone";
import { draftStorage } from "../packages/phone/draftStorage";
import { workspacePreference } from "../packages/workspace-picker/choices";

// Browsers and old clients keep drafts in the current tab. Updated paired
// shells also survive WebView recreation. Their counter rotates on re-pairing.
const epoch = pairedPhone() ? /\bLifeAgentDraft\/(\d+)\b/.exec(navigator.userAgent)?.[1] : undefined;
const namespace = "life-agent.drafts.v1";
const storage = typeof window !== "undefined" ? draftStorage(namespace, epoch) : undefined;
export const drafts = createDrafts({ storage, namespace });
const transient = createDrafts();

// A preference survives an empty or sent draft. Keep the phone's pairing
// boundary, but let ordinary browser tabs share the choice for this origin.
const workspaceKey = "life-agent.last-workspace.v1";
export const lastWorkspace = workspacePreference(workspaceKey,
  pairedPhone() ? draftStorage(workspaceKey, epoch) : () => window.localStorage);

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
