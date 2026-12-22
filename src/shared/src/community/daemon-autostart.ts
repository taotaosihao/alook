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
