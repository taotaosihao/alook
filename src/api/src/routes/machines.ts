import { Hono } from "hono"
import type { AppEnv } from "../types"
import { machineCloudEnvRoutes } from "./machines/cloud-env"
import { machineControlRoutes } from "./machines/control"
import { machineCoreRoutes } from "./machines/core"
import { machineRemoteClonesRoutes } from "./machines/remote-clones"

export const machinesRoutes = new Hono<AppEnv>()
  .route("/", machineCoreRoutes)
  .route("/", machineControlRoutes)
  .route("/", machineCloudEnvRoutes)
  .route("/", machineRemoteClonesRoutes)
