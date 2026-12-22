import { createPortal } from "react-dom";
import { api } from "../api";
import { RUNTIME_LABEL } from "../lib/task";
import { UsageButton } from "../packages/usage";

export function UsageShortcut() {
  return <UsageButton load={api.usage} quota={api.quota} names={RUNTIME_LABEL} className="icon-btn"
    renderDialog={panel => createPortal(panel, document.body)}/>;
}
