import { once } from "node:events";
import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";
import { PhoneChannel } from "./phone-channel";

it("relays complete phone frames and closes without terminating on local stop", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const disconnect = vi.fn();
  const channel = new PhoneChannel(disconnect, input, output);
  const messages = vi.fn();
  channel.on("message", messages);
  await once(channel, "open");
  input.write('{"type":"machine:');
  expect(messages).not.toHaveBeenCalled();
  input.write('heartbeat"}\n');
  expect(messages).toHaveBeenCalledWith('{"type":"machine:heartbeat"}');
  channel.send('{"type":"ready"}');
  expect(output.read().toString()).toBe('@alook {"type":"ready"}\n');
  const closed = once(channel, "close");
  channel.close();
  await closed;
  input.end();
  expect(disconnect).not.toHaveBeenCalled();
});

it("requests daemon shutdown when the phone closes its pipe", async () => {
  const input = new PassThrough();
  const disconnect = vi.fn();
  const channel = new PhoneChannel(disconnect, input);
  await once(channel, "open");
  input.end();
  await once(input, "end");
  expect(disconnect).toHaveBeenCalledTimes(1);
});
