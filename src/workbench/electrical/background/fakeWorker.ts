// In-process stand-in for the electrical worker, shared by the test
// harnesses (background.test.ts, placement/panelLink.test.ts): it runs the
// real engine on the calling thread but queues requests like a real worker
// does, so a test decides when each one is answered and can leave a prompt
// or an error pending for as long as it likes.

import { createCodec } from "./codec";
import { createEngine } from "./engine";
import type { WorkerPort } from "./service";
import type { Request } from "./protocol";

export class FakeWorker implements WorkerPort {
  onmessage: WorkerPort["onmessage"] = null;
  onerror: WorkerPort["onerror"] = null;
  onmessageerror: WorkerPort["onmessageerror"] = null;
  stopped = false;
  messages: unknown[] = [];
  engine = createEngine();
  codec = createCodec();
  postMessage(value: unknown) {
    this.messages.push(structuredClone(value));
  }
  terminate() {
    this.stopped = true;
  }
  /** Answers the oldest request with the real engine's response. */
  deliver() {
    const request = this.codec.decode<Request>(
      this.messages.shift() as Parameters<ReturnType<typeof createCodec>["decode"]>[0],
    );
    const response = this.codec.encode(this.engine(request));
    this.onmessage?.({ data: structuredClone(response) } as MessageEvent);
  }
}

/** Every worker one service started, behind the `worker` factory it takes. */
export function fakeWorkerPool() {
  const workers: FakeWorker[] = [];
  const worker = (): WorkerPort => {
    const instance = new FakeWorker();
    workers.push(instance);
    return instance;
  };
  /** Answers every queued request, repeating until no worker has one left:
   * one response can make the service post the next request. A prompt or an
   * error leaves the queues empty with the operation still pending. */
  const drain = async () => {
    for (let turn = 0; turn < 40; turn++) {
      await Promise.resolve();
      let count = 0;
      for (const instance of workers)
        if (!instance.stopped)
          while (instance.messages.length) {
            instance.deliver();
            count++;
          }
      await Promise.resolve();
      if (!count && !workers.some((w) => !w.stopped && w.messages.length)) break;
    }
  };
  return { worker, workers, drain };
}
