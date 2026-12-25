import { DEVICE_FILE_MAX_LABEL } from "@alook/shared"
import { enMessages, type MessageKey } from "@/lib/i18n/messages/en"

export const DEVICE_FILE_LIMIT = DEVICE_FILE_MAX_LABEL

export type DeviceFileErrorKey = Extract<MessageKey, `files.error.${string}`>

/** A problem the person can act on. `key` names the translated message. */
export class DeviceFileError extends Error {
  constructor(readonly key: DeviceFileErrorKey, readonly params: Record<string, string | number> = { size: DEVICE_FILE_LIMIT }) {
    super(enMessages[key])
  }
}
