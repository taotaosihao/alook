import { z } from "zod"
import { CommunityMachineCloudEnvSchema, CommunityMachineSummarySchema } from "../schemas"

export const CommunityMachineIdentityCacheSchema = CommunityMachineSummarySchema.pick({ id: true, hostname: true, displayName: true,
  platform: true, arch: true, osRelease: true, daemonVersion: true, createdAt: true, updatedAt: true })
const CommunityMachineListItemSchema = CommunityMachineSummarySchema.extend({
  cloudEnv: CommunityMachineCloudEnvSchema.nullable().optional(),
})
export const CommunityMachineListReadSchema = z.strictObject({ machines: z.array(CommunityMachineListItemSchema), complete: z.literal(true) })
export type CommunityMachineIdentityCache = z.infer<typeof CommunityMachineIdentityCacheSchema>
