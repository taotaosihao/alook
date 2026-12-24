import { z } from "zod";

export const DaemonAutostartActionSchema = z.enum(["install", "enable", "disable", "uninstall"]);
export type DaemonAutostartAction = z.infer<typeof DaemonAutostartActionSchema>;

export const DaemonAutostartStatusSchema = z.strictObject({
  machineId: z.string(),
  supported: z.boolean(),
  provider: z.enum(["launchd", "systemd", "xdg"]).nullable(),
  installed: z.boolean(),
  enabled: z.boolean(),
  running: z.boolean(),
  issue: z.string().nullable(),
});
export type DaemonAutostartStatus = z.infer<typeof DaemonAutostartStatusSchema>;

export const REMOTE_STARTUP_MIN_VERSION = "0.1.129";
export const StartupRequestSchema = z.strictObject({
  action: DaemonAutostartActionSchema.or(z.literal("status")),
  ownerUserId: z.string().min(1).max(128),
});
export const StartupCommandSchema = StartupRequestSchema.extend({
  type: z.literal("machine:autostart"),
  requestId: z.uuid(),
  machineId: z.string().min(1).max(128),
});
export type StartupCommand = z.infer<typeof StartupCommandSchema>;
