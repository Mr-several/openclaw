import type { OpenClawConfig, PluginRuntime } from "openclaw/plugin-sdk";
import { describe, expect, it, vi } from "vitest";
import type { AdaptedHomeAssistantEvent } from "./event-adapter.js";
import { dispatchHomeAssistantInboundEvent } from "./monitor.js";
import { setHomeAssistantRuntime } from "./runtime.js";
import type { ResolvedHomeAssistantAccount } from "./types.js";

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
      threadId: "thread-1",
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

function createEvent(): AdaptedHomeAssistantEvent {
  return {
    eventType: "openclaw_notify",
    eventId: "evt-1",
    dedupeKey: "evt-1",
    text: "home assistant alert",
    timestampMs: Date.parse("2026-03-02T11:20:00.000Z"),
    rawEventJson: '{"event_type":"openclaw_notify","data":{"message":"home assistant alert"}}',
  };
}

describe("dispatchHomeAssistantInboundEvent", () => {
  it("keeps Provider/Surface as homeassistant and delegates via OriginatingChannel/OriginatingTo", async () => {
    const resolveAgentRoute = vi.fn(() => ({
      agentId: "main",
      accountId: "default",
      sessionKey: "sess-homeassistant",
    }));
    const resolveStorePath = vi.fn(() => "/tmp/session.json");
    const readSessionUpdatedAt = vi.fn(() => Date.parse("2026-03-02T10:00:00.000Z"));
    const formatAgentEnvelope = vi.fn((params: { body: string }) => params.body);
    const finalizeInboundContext = vi.fn((ctx: Record<string, unknown>) => ctx);
    const recordInboundSession = vi.fn(async () => {});
    const dispatchReplyWithBufferedBlockDispatcher = vi.fn(
      async (_params: { ctx: Record<string, unknown> }) => {},
    );

    const fakeRuntime = {
      channel: {
        routing: {
          resolveAgentRoute,
        },
        session: {
          resolveStorePath,
          readSessionUpdatedAt,
          recordInboundSession,
        },
        reply: {
          resolveEnvelopeFormatOptions: vi.fn(() => ({ mode: "none" })),
          formatAgentEnvelope,
          finalizeInboundContext,
          dispatchReplyWithBufferedBlockDispatcher,
        },
      },
    } as unknown as PluginRuntime;

    setHomeAssistantRuntime(fakeRuntime);

    await dispatchHomeAssistantInboundEvent({
      cfg: {} as OpenClawConfig,
      runtime: {
        log: vi.fn(),
        error: vi.fn(),
        exit: vi.fn((code: number): never => {
          throw new Error(`exit ${code}`);
        }),
      },
      account: createAccount(),
      event: createEvent(),
    });

    expect(resolveAgentRoute).toHaveBeenCalledWith({
      cfg: {},
      channel: "homeassistant",
      accountId: "default",
      peer: {
        kind: "direct",
        id: "telegram:123456",
      },
    });

    const firstDispatchCall = dispatchReplyWithBufferedBlockDispatcher.mock.calls[0];
    const ctx = firstDispatchCall?.[0]?.ctx;
    expect(ctx).toBeTruthy();
    expect(ctx?.Provider).toBe("homeassistant");
    expect(ctx?.Surface).toBe("homeassistant");
    expect(ctx?.OriginatingChannel).toBe("telegram");
    expect(ctx?.OriginatingTo).toBe("123456");
    expect(ctx?.MessageThreadId).toBe("thread-1");
    expect(Array.isArray(ctx?.UntrustedContext)).toBe(true);

    expect(recordInboundSession).toHaveBeenCalledTimes(1);
    expect(dispatchReplyWithBufferedBlockDispatcher).toHaveBeenCalledTimes(1);
  });
});
