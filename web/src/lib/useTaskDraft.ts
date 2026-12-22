import { tr } from "@life-agent/language/locale";
import { useSyncExternalStore } from "react";
import { createSubmissionGroup } from "../packages/composer/submission";
import { ApiError, newOpKey } from "../api";
import { drafts, useDraft } from "./useSessionDraft";
import { RUNTIME_LABEL } from "./task";

export const newDraftKey = (tool?: string | null) => "new:" + (tool || "");

// A "new conversation with this tool" link has its own draft. It must also
// be reachable from the ordinary home button and the session picker.
export function useNewDrafts() {
  const keys = useSyncExternalStore(drafts.subscribe, drafts.keys, drafts.keys);
  return keys.filter(key => key.startsWith("new:")).map(key => {
    const tool = key.slice(4);
    const { runtime, target } = drafts.read(key).fields;
    const label = [RUNTIME_LABEL[runtime || tool], target?.split("\0")[1]].filter(Boolean).join(" · ");
    return { href: tool ? "#/new?tool=" + encodeURIComponent(tool) : "#/new", label: label || tr("新会话") };
  });
}

// One lock per composer, independent of its current route or React mount.
const operation = () => createSubmissionGroup()();
const operations = new Map<string, ReturnType<typeof operation>>();
export function useSubmission(key: string) {
  const submit = operations.get(key) ?? operation();
  operations.set(key, submit);
  const busy = useSyncExternalStore(submit.subscribe, submit.pending, submit.pending);
  const { error } = useSyncExternalStore(submit.subscribe, submit.snapshot, submit.snapshot);
  return { ...submit, busy, error };
}

export function sendFailure(e: unknown) {
  if (e instanceof ApiError && e.message && e.message !== String(e.status)) return e;
  if (e instanceof ApiError && e.status === 403) return Error(tr("当前连接没有发送权限，草稿已保留。请检查设备授权。"));
  if (e instanceof ApiError && e.status === 401) return Error(tr("连接已失效，请重新连接工作台。"));
  if (e instanceof ApiError) return Error(tr("发送失败（{0}），草稿已保留。", e.status));
  return Error(tr("发送未确认，草稿已保留。请先核对会话再重试。"));
}

export function useTaskDraft(key: string) {
  const value = useDraft(key);
  const submit = useSubmission(key);
  function edit(text: string, fields: Record<string, string> = {}) {
    if (submit.pending()) return;
    submit.dismiss();
    drafts.replace(key, value, { text, fields });
  }
  function send<T>(request: (id: string) => Promise<T>, accepted: (result: T) => void) {
    if (!value.text.trim() || submit.pending() || drafts.read(key) !== value) return;
    const id = value.retryKey || newOpKey();
    drafts.replace(key, value, { ...value, retryKey: id });
    const submitted = drafts.read(key);
    return submit.run(async () => {
      try { return await request(id); }
      catch (e) {
        if (e instanceof ApiError && e.status === 409) throw Error(tr("任务正在创建中，请稍候"));
        // A gateway can fail after the Hub has accepted the request. Only a
        // definitive rejection should get a fresh key on an unchanged retry.
        if (e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 408) {
          drafts.replace(key, submitted, { text: value.text, fields: value.fields });
        }
        if (e instanceof ApiError && e.status === 502) {
          const reason = e.message === "502" ? "" : e.message + "。";
          throw Error(reason + tr("会话可能已创建。草稿已保留，请先查看会话列表。"));
        }
        throw sendFailure(e);
      }
    }, result => {
      drafts.clear(key, submitted);
      accepted(result);
    });
  }
  return { ...value, edit, send, busy: submit.busy, error: submit.error || (!submit.busy && value.retryKey ? tr("上次发送未确认，请先核对会话再重试。") : "") };
}
