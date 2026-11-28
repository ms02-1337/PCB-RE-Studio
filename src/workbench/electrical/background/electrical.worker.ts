import { createEngine } from "./engine";
import { createCodec } from "./codec";
import type { Request } from "./protocol";
const engine = createEngine(),
  codec = createCodec("worker");
self.onmessage = (event) => {
  const request = codec.decode<Request>(event.data);
  self.postMessage(codec.encode(engine(request)));
};
