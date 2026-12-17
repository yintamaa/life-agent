import type { OutsideSession } from "../types";

type Control = NonNullable<OutsideSession["control"]>;

// Older nodes only publish a channel. A capability list, including an empty
// one, always takes precedence over the compatibility defaults.
const legacy: Record<Control["channel"], string[]> = {
  "app-server": ["images", "skills", "stream", "queue"],
  peer: ["relay"],
  "agy-acp": ["images", "stream", "resume"],
  "agy-terminal": ["terminal"],
};

export function supports(control: Control | undefined, feature: string) {
  return !!control && (control.features ?? legacy[control.channel] ?? []).includes(feature);
}
