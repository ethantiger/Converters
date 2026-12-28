/** One request at a time to a worker. Aborting terminates it; the next call starts a new one. */
export class WorkerClient {
  private worker: Worker | null = null;
  constructor(private create: () => Worker) {}

  call<T>(message: unknown, signal: AbortSignal, transfer: Transferable[] = []): Promise<T> {
    signal.throwIfAborted();
    const worker = (this.worker ??= this.create());
    return new Promise<T>((resolve, reject) => {
      const done = (kill: boolean) => {
        signal.removeEventListener('abort', onAbort);
        worker.onmessage = worker.onerror = null;
        if (kill) { worker.terminate(); this.worker = null; }
      };
      const onAbort = () => { done(true); reject(signal.reason); };
      signal.addEventListener('abort', onAbort);
      worker.onmessage = ({ data }) => {
        // A failed wasm call can leave its heap in a bad state, so start clean next time.
        done(!data.ok);
        if (data.ok) resolve(data.result); else reject(new Error(data.error));
      };
      worker.onerror = (e) => { done(true); reject(new Error(e.message || 'The conversion worker crashed')); };
      worker.postMessage(message, transfer);
    });
  }
}

export function serve<In, Out>(handler: (input: In) => Promise<{ result: Out; transfer?: Transferable[] }>) {
  self.onmessage = async (e: MessageEvent<In>) => {
    try {
      const { result, transfer } = await handler(e.data);
      self.postMessage({ ok: true, result }, { transfer: transfer ?? [] });
    } catch (err) {
      self.postMessage({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  };
}
