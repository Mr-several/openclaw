import type {
  ChannelAccountSnapshot,
  ChannelGatewayContext,
  OpenClawConfig,
} from "openclaw/plugin-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRuntimeEnv } from "../../test-utils/runtime-env.js";
import type { ResolvedHomeAssistantAccount } from "./types.js";

const hoisted = vi.hoisted(() => ({
  monitorHomeAssistantProvider: vi.fn(),
  normalizeAnyChannelId: vi.fn<(value: string) => string | null>((value: string) => value),
}));

vi.mock("openclaw/plugin-sdk", async () => {
  const actual = await vi.importActual<typeof import("openclaw/plugin-sdk")>("openclaw/plugin-sdk");
  return {
    ...actual,
    normalizeAnyChannelId: hoisted.normalizeAnyChannelId,
  };
});

vi.mock("./monitor.js", async () => {
  const actual = await vi.importActual<typeof import("./monitor.js")>("./monitor.js");
  return {
    ...actual,
    monitorHomeAssistantProvider: hoisted.monitorHomeAssistantProvider,
  };
});

import { homeassistantPlugin } from "./channel.js";

function createStartAccountCtx(params: {
  account: ResolvedHomeAssistantAccount;
  abortSignal: AbortSignal;
  statusPatchSink?: (next: ChannelAccountSnapshot) => void;
}): ChannelGatewayContext<ResolvedHomeAssistantAccount> {
  const snapshot: ChannelAccountSnapshot = {
    accountId: params.account.accountId,
    configured: true,
    enabled: true,
    running: false,
  };
  return {
    accountId: params.account.accountId,
    account: params.account,
    cfg: {} as OpenClawConfig,
    runtime: createRuntimeEnv(),
    abortSignal: params.abortSignal,
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    getStatus: () => snapshot,
    setStatus: (next) => {
      Object.assign(snapshot, next);
      params.statusPatchSink?.(snapshot);
    },
  };
}

function createAccount(
  overrides: Partial<ResolvedHomeAssistantAccount> = {},
): ResolvedHomeAssistantAccount {
  return {
    accountId: "default",
    enabled: true,
    name: "Home",
    wsUrl: "ws://ha.example.com/api/websocket",
    wsToken: "token",
    wsTokenSource: "config",
    eventTypes: ["openclaw_notify"],
    dedupeWindowSec: 30,
    reconnectBaseMs: 1000,
    reconnectMaxMs: 30000,
    outbound: {
      mode: "delegate",
      channel: "telegram",
      to: "123456",
    },
    config: {
      wsUrl: "ws://ha.example.com/api/websocket",
      wsToken: "token",
      eventTypes: ["openclaw_notify"],
      outbound: {
        channel: "telegram",
        to: "123456",
      },
    },
    ...overrides,
  };
}

describe("homeassistantPlugin gateway.startAccount", () => {
  afterEach(() => {
    vi.clearAllMocks();
    hoisted.normalizeAnyChannelId.mockImplementation((value: string) => value);
  });

  it("keeps startAccount pending until abort", async () => {
    hoisted.monitorHomeAssistantProvider.mockImplementation(
      async (params: { abortSignal: AbortSignal }) => {
        await new Promise<void>((resolve) => {
          if (params.abortSignal.aborted) {
            resolve();
            return;
          }
          params.abortSignal.addEventListener("abort", () => resolve(), { once: true });
        });
      },
    );

    const abort = new AbortController();
    const task = homeassistantPlugin.gateway!.startAccount!(
      createStartAccountCtx({
        account: createAccount(),
        abortSignal: abort.signal,
      }),
    );

    await new Promise((resolve) => setTimeout(resolve, 20));

    let settled = false;
    void task.then(() => {
      settled = true;
    });

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(settled).toBe(false);
    expect(hoisted.monitorHomeAssistantProvider).toHaveBeenCalledOnce();

    abort.abort();
    await task;
  });

  it("throws explicit error when delegate channel is not routable", async () => {
    hoisted.normalizeAnyChannelId.mockReturnValue(null);

    const abort = new AbortController();

    await expect(
      homeassistantPlugin.gateway!.startAccount!(
        createStartAccountCtx({
          account: createAccount({
            outbound: {
              mode: "delegate",
              channel: "unknown-channel",
              to: "123456",
            },
          }),
          abortSignal: abort.signal,
        }),
      ),
    ).rejects.toThrow('Home Assistant outbound.channel "unknown-channel" is not routable');
  });
});
