import { EventEmitter } from "node:events";
import { createInterface } from "node:readline";

export class PhoneChannel extends EventEmitter {
  private readonly lines;

  constructor(
    onDisconnect: () => void,
    private readonly input: NodeJS.ReadableStream = process.stdin,
    private readonly output: NodeJS.WritableStream = process.stdout,
  ) {
    super();
    this.lines = createInterface({ input });
    this.lines.on("line", (line) => this.emit("message", line));
    this.lines.once("close", onDisconnect);
    queueMicrotask(() => this.emit("open"));
  }

  send(data: string) {
    this.output.write("@alook " + data + "\n");
  }

  ping() {
    this.emit("pong");
  }

  close() {
    this.lines.removeAllListeners();
    this.lines.close();
    this.input.pause();
    this.emit("close");
  }
}
