import { useLayoutEffect, useState } from "react";

// null takes the first available result. A lost selection requires user input,
// even if the same ID later reappears in a background refresh.
export function useStableCursor(items: readonly { id: string }[]) {
  const [cursor, setCursor] = useState<string | null | false>(null);
  const first = items[0]?.id;
  const index = cursor === null && first !== undefined ? 0 : items.findIndex(item => item.id === cursor);
  useLayoutEffect(() => {
    if (cursor === null && first !== undefined) setCursor(first);
    else if (typeof cursor === "string" && index < 0) setCursor(false);
  }, [cursor, first, index]);

  return {
    index,
    lost: cursor !== null && index < 0,
    select: (id: string) => setCursor(id),
    reset: () => setCursor(null),
  };
}
