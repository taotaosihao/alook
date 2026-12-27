import { beforeEach, describe, expect, it, vi } from "vitest";
import { BUILTIN_BACKEND_IDS, getBuiltinBackendCapabilities } from "@alook/agent-driver";
import { probeSshTuiHost } from "@alook/agent-driver/host";
import { loadSshTuiBotBindings } from "../ssh-tui/config-store";
import { getDriver } from "./index";

const probe = vi.hoisted(() => vi.fn());
vi.mock("@alook/agent-driver", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@alook/agent-driver")>();
  return { ...actual, createAgentDriverSdk: () => ({ probe }) };
});
vi.mock("../ssh-tui/config-store", () => ({ loadSshTuiBotBindings: vi.fn() }));
vi.mock("@alook/agent-driver/host", () => ({ probeSshTuiHost: vi.fn() }));
beforeEach(() => vi.resetAllMocks());

describe("daemon runtime probe intent", () => {
  it("probes the bound SSH host for installation and preserves its catalog metadata", async () => {
    const binding = { sshTarget: "remote", remoteCwd: "/work" };
    vi.mocked(loadSshTuiBotBindings).mockReturnValue(new Map([["bot", binding]]));
    const capabilities = getBuiltinBackendCapabilities("claude-ssh-tui");
    const installed = { status: "healthy" as const, version: "remote" };
    const reasoning = { updateMode: "unsupported" as const, defaultModelId: "native", models: [{ id: "native" }] };
    vi.mocked(probeSshTuiHost).mockResolvedValueOnce(installed).mockResolvedValueOnce({ ...installed, reasoning });
    const driver = getDriver("claude-ssh-tui");
    expect(await driver.probe()).toEqual({ ...installed, capabilities });
    expect(await driver.discoverModels()).toEqual({ ...installed, capabilities, reasoning });
    expect(probeSshTuiHost).toHaveBeenNthCalledWith(1, binding);
    expect(probeSshTuiHost).toHaveBeenNthCalledWith(2, binding);
    expect(driver.capabilities).toEqual(capabilities);
    expect(probe).not.toHaveBeenCalled();
  });

  it("reports an unconfigured SSH host without falling back to the local SDK", async () => {
    vi.mocked(loadSshTuiBotBindings).mockReturnValue(new Map());
    vi.mocked(probeSshTuiHost).mockResolvedValueOnce({ status: "unhealthy", lastError: "ssh_tui_not_configured" });
    expect(await getDriver("claude-ssh-tui").probe()).toMatchObject({
      status: "unhealthy",
      error: { category: "configuration", code: "ssh_tui_not_configured", retryable: false },
    });
    expect(probeSshTuiHost).toHaveBeenCalledWith(undefined);
    expect(probe).not.toHaveBeenCalled();
  });

  it.each(BUILTIN_BACKEND_IDS.filter((id) => id !== "claude-ssh-tui"))("separates %s installation from its native catalog without altering metadata", async (id) => {
    const catalog = { updateMode: "unsupported" as const, defaultModelId: "native", models: [{ id: "native", supportedReasoningEfforts: [{ value: "high", label: "High" }] }] };
    const installed = { status: "healthy", version: "native", capabilities: getBuiltinBackendCapabilities(id) };
    const discovered = { ...installed, reasoning: catalog };
    probe.mockResolvedValueOnce(installed).mockResolvedValueOnce(discovered);
    const driver = getDriver(id);
    expect(await driver.probe()).toBe(installed);
    expect(probe).toHaveBeenNthCalledWith(1, { backend: id, includeModels: false });
    expect(await driver.discoverModels()).toBe(discovered);
    expect(probe).toHaveBeenNthCalledWith(2, { backend: id });
    expect(driver.capabilities).toEqual(installed.capabilities);
  });
});
