import { expect, test } from "bun:test";
import { Outbound, type ByteSocket } from "../src/server/outbound";

test("holds a frame pair across backpressure", () => {
  const sent: Array<string | Uint8Array> = [];
  let blocked = true;
  const socket: ByteSocket = {
    send(data) {
      sent.push(data);
      if (blocked) return -1;
      return typeof data === "string" ? data.length : data.byteLength;
    },
    close() {},
  };
  const outbound = new Outbound(socket);
  const bytes = new Uint8Array([1, 2, 3, 4]);
  outbound.pair("FRAME 0 png 1 1 4\n", bytes);
  expect(sent).toEqual(["FRAME 0 png 1 1 4\n"]);
  blocked = false;
  outbound.onDrain();
  expect(sent[1]).toEqual(bytes);
  expect(sent).toHaveLength(2);
});

test("closes when a send is dropped", () => {
  let code = 0;
  const socket: ByteSocket = {
    send() {
      return 0;
    },
    close(next) {
      code = next ?? 0;
    },
  };
  const outbound = new Outbound(socket);
  outbound.send("PING\n");
  expect(code).toBe(1011);
});
