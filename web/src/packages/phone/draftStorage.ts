// WebKit and Android isolate device storage by the pinned Hub origin. An
// enrollment revision also separates two pairings with the same Hub.
export function draftStorage(namespace: string, revision?: string) {
  let attached = false;
  return () => {
    if (!revision) return window.sessionStorage;
    const db = window.localStorage;
    if (db.getItem(namespace + ".epoch") !== revision) {
      // A late callback from the previous page must not replace newer drafts.
      if (attached) throw Error("配对已变化");
      db.removeItem(namespace);
      db.setItem(namespace + ".epoch", revision);
    }
    attached = true;
    return db;
  };
}
