import type { ChannelAccountSnapshot } from "openclaw/plugin-sdk";
import { describe, expect, it, vi } from "vitest";
import {
  monitorHomeAssistantProvider,
  type HomeAssistantRawData,
  type HomeAssistantWebSocketLike,
} from "./monitor.js";
import type { HomeAssistantCoreConfig, ResolvedHomeAssistantAccount } from "./types.js";

class FakeHomeAssistantSocket implements HomeAssistantWebSocketLike {
  public readonly sent: string[] = [];
  public closeCalls = 0;
  public terminateCalls = 0;

  private openListeners: Array<() => void> = [];
  private messageListeners: Array<(data: HomeAssistantRawData) => void> = [];
  private closeListeners: Array<(code: number, reason: Buffer) => void> = [];
  private errorListeners: Array<(error: unknown) => void> = [];

  on(event: "open", listener: () => void): void;
  on(event: "message", listener: (data: HomeAssistantRawData) => void): void;
  on(event: "close", listener: (code: number, reason: Buffer) => void): void;
  on(event: "error", listener: (error: unknown) => void): void;
  on(event: "open" | "message" | "close" | "error", listener: unknown): void {
    if (event === "open") {
      this.openListeners.push(listener as () => void);
      return;
    }
    if (event === "message") {
      this.messageListeners.push(listener as (data: HomeAssistantRawData) => void);
      return;
    }
    if (event === "close") {
      this.closeListeners.push(listener as (code: number, reason: Buffer) => void);
      return;
    }
    this.errorListeners.push(listener as (error: unknown) => void);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.closeCalls += 1;
  }

  terminate(): void {
    this.terminateCalls += 1;
  }

  emitOpen(): void {
    for (const listener of this.openListeners) {
      listener();
    }
  }

  emitMessage(payload: unknown): void {
    const raw = Buffer.from(JSON.stringify(payload));
    for (const listener of this.messageListeners) {
      listener(raw);
    }
  }

  emitClose(code: number, reason = ""): void {
    const buffer = Buffer.from(reason, "utf8");
    for (const listener of this.closeListeners) {
      listener(code, buffer);
    }
  }

  emitError(error: unknown): void {
    for (const listener of this.errorListeners) {
      listener(error);
    }
  }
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

function createConfig(): HomeAssistantCoreConfig {
  return {
    channels: {
      homeassistant: {
        wsUrl: "ws://ha.example.com/api/websocket",
        wsToken: "token",
        outbound: {
          channel: "telegram",
          to: "123456",
        },
      },
    },
  } as HomeAssistantCoreConfig;
}

function createRuntime() {
  return {
    log: vi.fn(),
    error: vi.fn(),
    exit: vi.fn((code: number): never => {
      throw new Error(`exit ${code}`);
    }),
  };
}

describe("homeassistant monitor", () => {
  it("authenticates, subscribes to events, and dispatches matched events", async () => {
    const socket = new FakeHomeAssistantSocket();
    const abort = new AbortController();
    const dispatchInboundEvent = vi.fn(async () => {
      abort.abort();
    });
    const patches: Array<Partial<ChannelAccountSnapshot>> = [];

    const task = monitorHomeAssistantProvider({
      cfg: createConfig(),
      account: createAccount({ eventTypes: ["openclaw_notify", "doorbell_pressed"] }),
      runtime: createRuntime(),
      abortSignal: abort.signal,
      webSocketFactory: () => socket,
      dispatchInboundEvent,
      statusSink: (patch) => patches.push(patch),
      sleepWithAbort: async () => {},
    });

    socket.emitOpen();
    socket.emitMessage({ type: "auth_required" });
    socket.emitMessage({ type: "auth_ok" });

    const authPayload = JSON.parse(socket.sent[0] ?? "{}");
    expect(authPayload).toMatchObject({
      type: "auth",
      access_token: "token",
    });

    const firstSub = JSON.parse(socket.sent[1] ?? "{}");
    const secondSub = JSON.parse(socket.sent[2] ?? "{}");
    expect(firstSub).toMatchObject({ type: "subscribe_events", event_type: "openclaw_notify" });
    expect(secondSub).toMatchObject({ type: "subscribe_events", event_type: "doorbell_pressed" });

    socket.emitMessage({ id: firstSub.id, type: "result", success: true });
    socket.emitMessage({ id: secondSub.id, type: "result", success: true });
    socket.emitMessage({
      id: firstSub.id,
      type: "event",
      event: {
        event_type: "openclaw_notify",
        time_fired: "2026-03-02T11:00:00.000Z",
        context: { id: "evt-1" },
        data: { message: "notify from ha" },
      },
    });

    await task;

    expect(dispatchInboundEvent).toHaveBeenCalledTimes(1);
    expect(patches.some((patch) => patch.connected === true)).toBe(true);
    expect(patches.some((patch) => typeof patch.lastInboundAt === "number")).toBe(true);
  });

  it("surfaces auth_invalid as explicit error and records reconnect attempt", async () => {
    const socket = new FakeHomeAssistantSocket();
    const abort = new AbortController();
    const runtime = createRuntime();
    const patches: Array<Partial<ChannelAccountSnapshot>> = [];

    const task = monitorHomeAssistantProvider({
      cfg: createConfig(),
      account: createAccount(),
      runtime,
      abortSignal: abort.signal,
      webSocketFactory: () => socket,
      dispatchInboundEvent: vi.fn(async () => {}),
      statusSink: (patch) => patches.push(patch),
      sleepWithAbort: async () => {
        abort.abort();
      },
    });

    socket.emitOpen();
    socket.emitMessage({ type: "auth_required" });
    socket.emitMessage({ type: "auth_invalid", message: "bad token" });

    await task;

    const errors = patches
      .map((patch) => (typeof patch.lastError === "string" ? patch.lastError : ""))
      .filter(Boolean);
    expect(errors.some((line) => line.includes("authentication failed: bad token"))).toBe(true);
    expect(patches.some((patch) => patch.reconnectAttempts === 1)).toBe(true);
    expect(runtime.error).toHaveBeenCalled();
  });

  it("reconnects with backoff after disconnect", async () => {
    const abort = new AbortController();
    const first = new FakeHomeAssistantSocket();
    const second = new FakeHomeAssistantSocket();
    const sockets = [first, second];
    const sleepCalls: number[] = [];

    const task = monitorHomeAssistantProvider({
      cfg: createConfig(),
      account: createAccount({ reconnectBaseMs: 1000, reconnectMaxMs: 4000 }),
      runtime: createRuntime(),
      abortSignal: abort.signal,
      webSocketFactory: () => {
        const next = sockets.shift();
        if (!next) {
          throw new Error("no socket available");
        }
        return next;
      },
      dispatchInboundEvent: vi.fn(async () => {
        abort.abort();
      }),
      sleepWithAbort: async (ms) => {
        sleepCalls.push(ms);
      },
    });

    first.emitOpen();
    first.emitClose(1006, "connection lost");

    await new Promise((resolve) => setTimeout(resolve, 20));

    second.emitOpen();
    second.emitMessage({ type: "auth_required" });
    second.emitMessage({ type: "auth_ok" });
    const subPayload = JSON.parse(second.sent[1] ?? "{}");
    second.emitMessage({ id: subPayload.id, type: "result", success: true });
    second.emitMessage({
      id: subPayload.id,
      type: "event",
      event: {
        event_type: "openclaw_notify",
        time_fired: "2026-03-02T11:05:00.000Z",
        context: { id: "evt-2" },
        data: { message: "after reconnect" },
      },
    });

    await task;

    expect(sleepCalls).toEqual([1000]);
  });

  it("deduplicates repeated events in dedupe window", async () => {
    const socket = new FakeHomeAssistantSocket();
    const abort = new AbortController();
    const dispatchInboundEvent = vi.fn(async () => {});

    const task = monitorHomeAssistantProvider({
      cfg: createConfig(),
      account: createAccount({ dedupeWindowSec: 30 }),
      runtime: createRuntime(),
      abortSignal: abort.signal,
      webSocketFactory: () => socket,
      dispatchInboundEvent,
      sleepWithAbort: async () => {},
    });

    socket.emitOpen();
    socket.emitMessage({ type: "auth_required" });
    socket.emitMessage({ type: "auth_ok" });
    const subPayload = JSON.parse(socket.sent[1] ?? "{}");
    socket.emitMessage({ id: subPayload.id, type: "result", success: true });

    const duplicatePayload = {
      id: subPayload.id,
      type: "event",
      event: {
        event_type: "openclaw_notify",
        time_fired: "2026-03-02T11:10:00.000Z",
        context: { id: "evt-dup" },
        data: { message: "same event" },
      },
    };

    socket.emitMessage(duplicatePayload);
    socket.emitMessage(duplicatePayload);

    abort.abort();
    await task;

    expect(dispatchInboundEvent).toHaveBeenCalledTimes(1);
  });

  it("ignores events outside configured eventTypes", async () => {
    const socket = new FakeHomeAssistantSocket();
    const abort = new AbortController();
    const dispatchInboundEvent = vi.fn(async () => {});

    const task = monitorHomeAssistantProvider({
      cfg: createConfig(),
      account: createAccount({ eventTypes: ["openclaw_notify"] }),
      runtime: createRuntime(),
      abortSignal: abort.signal,
      webSocketFactory: () => socket,
      dispatchInboundEvent,
      sleepWithAbort: async () => {},
    });

    socket.emitOpen();
    socket.emitMessage({ type: "auth_required" });
    socket.emitMessage({ type: "auth_ok" });
    const subPayload = JSON.parse(socket.sent[1] ?? "{}");
    socket.emitMessage({ id: subPayload.id, type: "result", success: true });
    socket.emitMessage({
      id: subPayload.id,
      type: "event",
      event: {
        event_type: "other_event_type",
        time_fired: "2026-03-02T11:15:00.000Z",
        context: { id: "evt-ignore" },
        data: { message: "should be ignored" },
      },
    });

    abort.abort();
    await task;

    expect(dispatchInboundEvent).not.toHaveBeenCalled();
  });
});
