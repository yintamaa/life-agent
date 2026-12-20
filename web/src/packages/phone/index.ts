// Only paired Android WebViews expose this origin-restricted message port.
// Ordinary browsers and legacy HTTPS installations continue to use fetch.
interface Port {
  postMessage(value: string): void;
  onmessage: ((event: { data: string }) => void) | null;
}
declare global { interface Window { LifeAgentPair?: Port } }
export const pairedPhone = () => typeof window !== "undefined" && !!window.LifeAgentPair;

export function phoneTransport(port: Port) {
  let sequence = 0;
  const pending = new Map<number, (value: {status?: number; body?: string; error?: string}) => void>();
  port.onmessage = ({data}) => {
    const reply = JSON.parse(data);
    pending.get(reply.id)?.(reply);
  };
  return async (path: string, init: RequestInit) => {
    const method = init.method?.toUpperCase();
    if (!path.startsWith("/api/") || !method || !["POST","PUT","DELETE"].includes(method)) {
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
  if (pairedPhone() && init?.method && init.method !== "GET") {
    send ??= phoneTransport(window.LifeAgentPair!);
    return send(path, init);
  }
  return fetch(path, init);
}
