import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { CliError } from "./cli-runtime.js";
import { ensurePrivateDir, writePrivateJsonAtomic, writePrivateJsonExclusive } from "./private-json-file.js";
import type { ScreenTaskStatus } from "./screen-task.js";

const KEEP_MS = 30 * 24 * 60 * 60_000;
/** Longer than any run can take. */
const HOLD_MS = 60 * 60_000;
const ID = /^[a-f0-9]{8}$/;

export interface StoredScreenTask {
  id: string;
  machineId: string;
  unattended: boolean;
  /** The part being worked on. */
  goal: string;
  app: string | null;
  maxSteps: number;
  steps: string[];
  acting: string | null;
  status: ScreenTaskStatus | "running";
  summary: string;
  /** Earlier parts with their results. */
  progress: string[];
  updatedAt: number;
}

const isMissing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

function remove(path: string) {
  try {
    unlinkSync(path);
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
}

function alive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Screen tasks of one bot, kept on the computer the bot runs on. */
export class ScreenTaskStore {
  private readonly root: string;
  private readonly dir: string;

  constructor(agentId: string, env: NodeJS.ProcessEnv = process.env) {
    this.root = join(resolve(env.ALOOK_HOME?.trim() || env.ALOOK_DATA_DIR?.trim() || join(homedir(), ".alook")), "screen-tasks");
    this.dir = join(this.root, encodeURIComponent(agentId).replaceAll(".", "%2E"));
    ensurePrivateDir(this.root);
    ensurePrivateDir(this.dir);
  }

  create(task: Pick<StoredScreenTask, "machineId" | "unattended" | "goal" | "app" | "maxSteps">): StoredScreenTask {
    for (const old of this.list()) if (Date.now() - old.updatedAt > KEEP_MS) this.forget(old.id);
    const created: StoredScreenTask = {
      ...task, id: randomBytes(4).toString("hex"), steps: [], acting: null, status: "running", summary: "", progress: [], updatedAt: 0,
    };
    this.save(created);
    return created;
  }

  save(task: StoredScreenTask): void {
    task.updatedAt = Date.now();
    writePrivateJsonAtomic(this.file(task.id), task);
  }

  get(id: string): StoredScreenTask {
    try {
      return JSON.parse(readFileSync(this.file(id), "utf8")) as StoredScreenTask;
    } catch (error) {
      if (isMissing(error)) throw new CliError("No such screen task. See alook screen tasks.");
      throw error;
    }
  }

  list(): StoredScreenTask[] {
    return readdirSync(this.dir)
      .filter((name) => name.endsWith(".json") && ID.test(name.slice(0, -5)))
      .map((name) => this.get(name.slice(0, -5)))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  requestStop(id: string): void {
    writeFileSync(this.stopFile(id), "", { mode: 0o600 });
  }

  isStopRequested(id: string): boolean { return existsSync(this.stopFile(id)); }

  clearStop(id: string): void { remove(this.stopFile(id)); }

  /** One task at a time per device, for all bots on this computer. Returns what gives the device back. */
  hold(machineId: string): () => void {
    const path = join(this.root, `${encodeURIComponent(machineId).replaceAll(".", "%2E")}.lock`);
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        writePrivateJsonExclusive(path, { pid: process.pid, since: Date.now() });
        return () => remove(path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
      const holder = this.holder(path);
      if (holder && Date.now() - holder.since < HOLD_MS && alive(holder.pid)) break;
      remove(path);
    }
    throw new CliError("Another screen task is using this device.", "Wait for it, or stop it with alook screen stop <id>.");
  }

  private holder(path: string): { pid: number; since: number } | null {
    try {
      return JSON.parse(readFileSync(path, "utf8")) as { pid: number; since: number };
    } catch {
      return null;
    }
  }

  private file(id: string): string {
    if (!ID.test(id)) throw new CliError("Invalid screen task id.");
    return join(this.dir, `${id}.json`);
  }

  private stopFile(id: string): string { return this.file(id).replace(/\.json$/, ".stop"); }

  private forget(id: string) {
    remove(this.file(id));
    this.clearStop(id);
  }
}
