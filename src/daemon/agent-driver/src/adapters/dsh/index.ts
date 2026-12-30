import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import type { DshConfig } from "../../contract.js";
import type { AdapterLaunchContext, BackendAdapter, ProbeResult } from "../../internal/adapter.js";
import { prepareCliTransport } from "../../internal/cli-transport.js";
import { resolveLaunchFieldsOrDefault } from "../../internal/config.js";
import { probeCliRuntime, scrubbedProbeEnv } from "../../internal/probe.js";
import type { SdkWorkerInit } from "../../internal/sdk-worker-api.js";
import { SdkWorkerLane } from "../../internal/sdk-worker-lane.js";
import { acquireDshStart, createDshHost, type DshSpawn } from "./launch.js";

const PROBE_TIMEOUT_MS = 20_000;

export class DshDriver implements BackendAdapter<"dsh", DshConfig> {
  readonly id = "dsh";
  readonly modelCatalogOrigin = "native_report" as const;
  readonly instructionDelivery = { kind: "workspace_file", canonical: "AGENTS.md", aliases: [] } as const;
  readonly execution = {
    lifetime: "session",
    transport: { kind: "stdio_rpc", protocol: "dsh.bridge.v1" },
    wakeStart: "immediate",
    terminalOwnership: "prompt_invocation",
  } as const;

  readonly planAccess = true;

  constructor(private readonly spawnProcess?: DshSpawn, private readonly probeCli = probeCliRuntime) {}

  beginTurn(): string { return `dsh:${randomUUID()}`; }

  async probe(command?: string, includeModels = true): Promise<ProbeResult> {
    const installed = this.probeCli("dsh", {}, command);
    if (installed.status !== "healthy") return installed;
    const cwd = tmpdir();
    let lane: SdkWorkerLane | undefined;
    try {
      lane = await this.launch({ cwd, config: { command }, probe: { includeModels } }, scrubbedProbeEnv());
      const result = await lane.probe(PROBE_TIMEOUT_MS) as ProbeResult;
      return { ...result, version: installed.version };
    } catch {
      return { status: "unhealthy", lastError: "dsh_bridge_failed" };
    } finally {
      await lane?.stop({ reason: "probe_complete", forceAfterMs: 1_000 });
    }
  }

  async openLane(ctx: AdapterLaunchContext<"dsh", DshConfig>): Promise<SdkWorkerLane> {
    const { spawnEnv } = await prepareCliTransport(ctx as unknown as AdapterLaunchContext);
    const fields = resolveLaunchFieldsOrDefault(ctx.config.runtimeConfig);
    return this.launch({
      cwd: ctx.workingDirectory,
      sessionId: ctx.config.sessionId,
      ...(ctx.access ? { access: ctx.access } : {}),
      config: { model: fields.model, command: fields.command, reasoningEffort: fields.reasoningEffort },
    }, { ...spawnEnv, DSH_PERMISSION_MODE: ctx.access === "plan" ? "read-only" : spawnEnv.DSH_PERMISSION_MODE || "danger-full-access" });
  }

  private async launch(init: Omit<SdkWorkerInit, "moduleUrl">, env: NodeJS.ProcessEnv): Promise<SdkWorkerLane> {
    const release = await acquireDshStart();
    try {
      return new SdkWorkerLane(
        createDshHost({ command: init.config.command, cwd: init.cwd, env, onSettled: release }, this.spawnProcess),
        init,
        env,
      );
    } catch (error) {
      release();
      throw error;
    }
  }
}
