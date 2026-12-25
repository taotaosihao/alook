/** Below the 100 MB request body limit of the hosted Worker. */
export const DEVICE_FILE_MAX_BYTES = 100_000_000;
export const DEVICE_FILE_MAX_LABEL = "100 MB";

/** Sent only to Android machines, which show a notification for it. */
export type DeviceFileReceivedFrame = {
  type: "machine:device_file";
  machineId: string;
  ownerUserId: string;
  name: string;
  sourceName: string;
};
