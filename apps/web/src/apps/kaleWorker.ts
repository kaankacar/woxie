/// <reference lib="webworker" />
// Hashes for the KALE work step off the main thread, so the page stays smooth.
import { type WorkResult, searchWork } from "@agent-wallet/core/kale-hash";

let running = 0;

self.onmessage = (event: MessageEvent<{ type: "start"; input: Uint8Array; start: string } | { type: "stop" }>) => {
  const message = event.data;
  if (message.type === "stop") {
    running += 1;
    return;
  }
  const run = ++running;
  let best: WorkResult | null = null;
  let next = BigInt(message.start);
  const slice = () => {
    if (run !== running) return;
    const result = searchWork(message.input, next, 400, best);
    best = result.best;
    next = result.next;
    self.postMessage({
      type: "progress",
      tried: result.tried,
      best: { nonce: best.nonce.toString(), hash: best.hash, zeros: best.zeros },
    });
    setTimeout(slice, 0);
  };
  slice();
};
