// Minimal JSON-RPC over fetch with a timeout and retries for network errors / 5xx / 429.
// JSON-RPC errors (a node refusing a request) are thrown at once as RpcError: the caller decides.
export class RpcError extends Error { constructor(method, err) { super(`${method}: ${err.message ?? JSON.stringify(err)}`); this.code = err.code; this.data = err.data; } }

export function rpcClient(url, { timeoutMs = 20000, retries = 4 } = {}) {
  let id = 0;
  return async function call(method, params = []) {
    for (let attempt = 0; ; attempt++) {
      try {
        const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }), signal: AbortSignal.timeout(timeoutMs) });
        if (r.status === 429 || r.status >= 500) throw new Error(`HTTP ${r.status}`);
        const j = await r.json();
        if (j.error) throw new RpcError(method, j.error);
        return j.result;
      } catch (e) {
        if (e instanceof RpcError || attempt >= retries) throw e;
        await new Promise((res) => setTimeout(res, 500 * 2 ** attempt));
      }
    }
  };
}
