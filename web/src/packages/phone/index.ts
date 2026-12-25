// Both native clients expose an origin-restricted port. WKWebView also
// carries JSON reads and change notifications over the native connection.
// Ordinary browsers and legacy HTTPS installations continue to use fetch.
interface Port {
  readonly ios?: boolean;
  postMessage(value: string): void;
  onmessage: ((event: { data: string }) => void) | null;
}
declare global { interface Window { LifeAgentPair?: Port } }
export const pairedPhone = () => typeof window !== "undefined" && !!window.LifeAgentPair;

// Re-pairing with the same Hub can reload its URL with the previous More
// entry, even though the native shell cleared the rest of the back stack.
// Start the new document on its route. Normal Settings returns and Back
// inside the current document keep their history.
export function resetPhoneMenuOnLoad() {
  if (pairedPhone() && window.history.state?.morePages) {
    window.history.replaceState(null, "");
  }
}

export const phoneMenu = () => pairedPhone() && /\bLifeAgentMenu\/1\b/.test(navigator.userAgent);
export const phoneWorkspaces = () => phoneMenu() && /\bLifeAgentSwitch\/1\b/.test(navigator.userAgent)
  ? "life-agent://phone/workspaces" : undefined;
export const phoneSettings = () => typeof navigator !== "undefined" && /\bLifeAgentSettings\/1\b/.test(navigator.userAgent)
  ? "life-agent://phone/settings" : undefined;

// A hint for showing local recovery actions only. Never request navigation,
// change a preferred path, or grant permission over the message channel.
export function syncPhoneConnection(offline: boolean) {
  if (!phoneMenu() || !/\bLifeAgentRecovery\/1\b/.test(navigator.userAgent)) return false;
  try {
    window.LifeAgentPair!.postMessage(JSON.stringify({ workspace: offline ? "offline" : "online" }));
    return true;
  } catch { return false; }
}

// Only announce the menu after its React host has mounted. Older Hubs or a
// broken bundle must leave the shell's fallback actions in place.
export function syncPhoneAppearance() {
  const port = window.LifeAgentPair;
  if (!port || !phoneMenu()) return;
  const root = document.documentElement;
  const send = () => {
    // iOS needs to release its preferred color scheme in system mode.
    const appearance = port.ios && root.dataset.appearance === "auto" ? "auto"
      : root.dataset.mode === "dark" ? "dark" : "light";
    try { port.postMessage(JSON.stringify({ appearance })); } catch { /* Keep native fallback. */ }
  };
  send();
  const observer = new MutationObserver(send);
  observer.observe(root, { attributes: true, attributeFilter: ["data-mode", "data-appearance"] });
  return () => observer.disconnect();
}

export const nativeEvents = () => pairedPhone() && !!window.LifeAgentPair?.ios;
export function phoneTransport(port: Port) {
  let sequence = 0;
  const pending = new Map<number, (value: {status?: number; body?: string; error?: string}) => void>();
  port.onmessage = ({data}) => {
    const reply = JSON.parse(data);
    pending.get(reply.id)?.(reply);
  };
  return async (path: string, init: RequestInit) => {
    const method = init.method?.toUpperCase();
    if (!path.startsWith("/api/") || /[\\#]/.test(path) || !method ||
        !(["POST","PUT","DELETE"].includes(method) || (port.ios && method === "GET" && !init.body))) {
      throw Error("无效的工作台操作");
    }
    let body = init.body;
    const binary = body instanceof Blob;
    if (body instanceof Blob) {
      const bytes = new Uint8Array(await body.arrayBuffer());
      let s = "";
      for (let i = 0; i < bytes.length; i += 16384) s += String.fromCharCode(...bytes.subarray(i, i + 16384));
      body = btoa(s);
    }
    const headers: Record<string,string> = {};
    new Headers(init.headers).forEach((v,k) => { headers[k] = v; });
    const id = ++sequence;
    const signal = init.signal;
    return new Promise<Response>((resolve,reject) => {
      function done() {
        pending.delete(id);
        signal?.removeEventListener("abort", abort);
        clearTimeout(timer);
      }
      function abort() { done(); reject(new DOMException("Aborted", "AbortError")); }
      const timer = setTimeout(() => { done(); reject(Error("响应超时，请先确认操作是否生效。")); }, 45000);
      if (signal?.aborted) return abort();
      signal?.addEventListener("abort", abort);
      pending.set(id, ({error,status,body}) => {
        done();
        if (error || !status) reject(Error(error || "工作台连接中断"));
        else resolve(new Response(status === 204 ? null : body, {status}));
      });
      try { port.postMessage(JSON.stringify({id,path,method,headers,body,binary})); }
      catch (e) { done(); reject(e); }
    });
  };
}

let send: ReturnType<typeof phoneTransport> | undefined;
export function request(path: string, init?: RequestInit) {
  if (pairedPhone() && (nativeEvents() || (init?.method && init.method !== "GET"))) {
    send ??= phoneTransport(window.LifeAgentPair!);
    return send(path, { method: "GET", ...init });
  }
  return fetch(path, init);
}
