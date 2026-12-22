import { tr } from "@life-agent/language/locale";
import { createPortal } from "react-dom";
import { api } from "../api";
import { RUNTIME_LABEL } from "../lib/task";
import { UsageButton } from "../packages/usage";

export function UsageShortcut({ tab = false }: { tab?: boolean }) {
  return <UsageButton load={api.usage} quota={api.quota} names={RUNTIME_LABEL} className={tab ? "tabbar-item" : "icon-btn"}
    label={tab ? tr("用量") : undefined} renderDialog={panel => createPortal(panel, document.body)}/>;
}
