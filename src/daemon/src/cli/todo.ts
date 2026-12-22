import type { Command } from "commander";
import type { ServerApi } from "../server/contract.js";
import { silentCommand } from "./command-helpers.js";
import type { TodoUpdateRequest } from "@alook/shared";

function date(raw: string): string {
  if (!/^\d{4}-\d{2}-\d{2}T/.test(raw) || !/(Z|[+-]\d{2}:\d{2})$/.test(raw) || !Number.isFinite(Date.parse(raw))) throw new Error("--due-at requires an ISO timestamp with timezone");
  return new Date(raw).toISOString();
}
export function registerTodoCommands(program: Command, getApi: () => ServerApi, output: (value: { success: unknown }) => void) {
  const todo = silentCommand(program, "todo", "manage personal todos and due reminders");
  silentCommand(todo, "list", "list open todos").option("--completed", "list completed todos").option("--cursor <cursor>", "continue a bounded list").action(async function (this: Command) {
    const api = getApi(); if (!api.todoList) throw new Error("Todo commands are unavailable");
    output({ success: await api.todoList({ completed: this.opts().completed === true, ...(this.opts().cursor ? { cursor: this.opts().cursor } : {}) }) });
  });
  silentCommand(todo, "add", "create a todo").requiredOption("--title <text>", "todo title").option("--due-at <iso>", "due time").action(async function (this: Command) {
    const api = getApi(); if (!api.todoAdd) throw new Error("Todo commands are unavailable");
    const opts = this.opts(); output({ success: await api.todoAdd({ title: opts.title, ...(opts.dueAt ? { dueAt: date(opts.dueAt) } : {}) }) });
  });
  silentCommand(todo, "update <id>", "rename or reschedule a todo").option("--title <text>", "todo title").option("--due-at <iso>", "new due time").option("--clear-due", "remove due time").action(async function (this: Command, id: string) {
    const opts = this.opts(); if (opts.dueAt && opts.clearDue) throw new Error("--due-at and --clear-due are exclusive");
    const patch: TodoUpdateRequest = { ...(opts.title !== undefined ? { title: opts.title } : {}), ...(opts.clearDue ? { dueAt: null } : opts.dueAt ? { dueAt: date(opts.dueAt) } : {}) };
    if (!Object.keys(patch).length) throw new Error("Supply --title, --due-at or --clear-due");
    const api = getApi(); if (!api.todoUpdate) throw new Error("Todo commands are unavailable"); output({ success: await api.todoUpdate({ id, patch }) });
  });
  for (const action of ["done", "reopen"] as const) {
    const command = silentCommand(todo, `${action} <id>`, action === "done" ? "complete a todo" : "reopen a todo");
    if (action === "reopen") command.option("--due-at <iso>", "new due time");
    command.action(async function (this: Command, id: string) {
      const api = getApi(); if (!api.todoUpdate) throw new Error("Todo commands are unavailable");
      const due = this.opts().dueAt;
      output({ success: await api.todoUpdate({ id, patch: { status: action === "done" ? "done" : "open", ...(due ? { dueAt: date(due) } : {}) } }) });
    });
  }
}
