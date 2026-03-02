import type {
  ChannelAccountSnapshot,
  OpenClawConfig,
  RuntimeEnv,
  ChannelLogSink,
} from "openclaw/plugin-sdk";
import { createReplyPrefixOptions } from "openclaw/plugin-sdk";
import WebSocket from "ws";
import { adaptHomeAssistantEvent, type AdaptedHomeAssistantEvent } from "./event-adapter.js";
import { getHomeAssistantRuntime } from "./runtime.js";
import type { HomeAssistantCoreConfig, ResolvedHomeAssistantAccount } from "./types.js";

type HomeAssistantAuthRequiredMessage = {
  type?: string;
};

type HomeAssistantAuthInvalidMessage = {
  type?: string;
  message?: string;
};

type HomeAssistantResultError = {
  code?: string;
  message?: string;
};

type HomeAssistantResultMessage = {
  id?: number;
  type?: string;
  success?: boolean;
  error?: HomeAssistantResultError;
};

export type HomeAssistantRawData = WebSocket.RawData;

export type HomeAssistantWebSocketLike = {
  on(event: "open", listener: () => void): void;
  on(event: "message", listener: (data: HomeAssistantRawData) => void): void;
  on(event: "close", listener: (code: number, reason: Buffer) => void): void;
  on(event: "error", listener: (error: unknown) => void): void;
  send(data: string): void;
  close(): void;
  terminate(): void;
};

export type HomeAssistantWebSocketFactory = (url: string) => HomeAssistantWebSocketLike;

export type HomeAssistantEventDispatchParams = {
  cfg: OpenClawConfig;
  runtime: RuntimeEnv;
  account: ResolvedHomeAssistantAccount;
  event: AdaptedHomeAssistantEvent;
};

export type HomeAssistantMonitorOptions = {
  cfg: HomeAssistantCoreConfig;
  account: ResolvedHomeAssistantAccount;
  runtime: RuntimeEnv;
  abortSignal: AbortSignal;
  log?: ChannelLogSink;
  statusSink?: (patch: Partial<ChannelAccountSnapshot>) => void;
  webSocketFactory?: HomeAssistantWebSocketFactory;
  dispatchInboundEvent?: (params: HomeAssistantEventDispatchParams) => Promise<void>;
  now?: () => number;
  sleepWithAbort?: (ms: number, abortSignal: AbortSignal) => Promise<void>;
};

type SubscriptionEntry = {
  eventType: string;
};

const DEFAULT_SLEEP_WITH_ABORT = async (ms: number, abortSignal: AbortSignal): Promise<void> => {
  if (ms <= 0 || abortSignal.aborted) {
    return;
  }
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      abortSignal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    abortSignal.addEventListener("abort", onAbort, { once: true });
  });
};

export const defaultHomeAssistantWebSocketFactory: HomeAssistantWebSocketFactory = (url) =>
  new WebSocket(url) as HomeAssistantWebSocketLike;

function formatUnknownError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

function parseRawData(data: HomeAssistantRawData): string {
  if (typeof data === "string") {
    return data;
  }
  if (data instanceof ArrayBuffer) {
    return Buffer.from(data).toString("utf8");
  }
  if (Array.isArray(data)) {
    return Buffer.concat(data).toString("utf8");
  }
  return data.toString("utf8");
}

function parseJsonObject(raw: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") {
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function parseReason(reason: Buffer | string | undefined): string {
  if (!reason) {
    return "";
  }
  if (typeof reason === "string") {
    return reason;
  }
  if (reason.length === 0) {
    return "";
  }
  return reason.toString("utf8");
}

function shouldDropDuplicateEvent(params: {
  dedupeCache: Map<string, number>;
  dedupeWindowSec: number;
  eventKey: string;
  timestampMs: number;
}): boolean {
  const { dedupeCache, dedupeWindowSec, eventKey, timestampMs } = params;
  if (dedupeWindowSec <= 0) {
    dedupeCache.set(eventKey, timestampMs);
    return false;
  }
  const windowMs = dedupeWindowSec * 1000;
  const cutoff = timestampMs - windowMs;
  for (const [key, seenAt] of dedupeCache.entries()) {
    if (seenAt < cutoff) {
      dedupeCache.delete(key);
    }
  }
  const lastSeenAt = dedupeCache.get(eventKey);
  dedupeCache.set(eventKey, timestampMs);
  if (typeof lastSeenAt !== "number") {
    return false;
  }
  return timestampMs - lastSeenAt <= windowMs;
}

export function resolveReconnectDelayMs(params: {
  reconnectBaseMs: number;
  reconnectMaxMs: number;
  attempt: number;
}): number {
  const { reconnectBaseMs, reconnectMaxMs } = params;
  const attempt = Math.max(1, Math.floor(params.attempt));
  const power = Math.max(0, attempt - 1);
  const next = reconnectBaseMs * 2 ** power;
  return Math.max(reconnectBaseMs, Math.min(reconnectMaxMs, Math.floor(next)));
}

async function runSingleConnection(params: {
  cfg: HomeAssistantCoreConfig;
  account: ResolvedHomeAssistantAccount;
  runtime: RuntimeEnv;
  abortSignal: AbortSignal;
  log?: ChannelLogSink;
  statusSink?: (patch: Partial<ChannelAccountSnapshot>) => void;
  webSocketFactory: HomeAssistantWebSocketFactory;
  dispatchInboundEvent: (params: HomeAssistantEventDispatchParams) => Promise<void>;
  now: () => number;
  dedupeCache: Map<string, number>;
}): Promise<void> {
  const {
    cfg,
    account,
    runtime,
    abortSignal,
    log,
    statusSink,
    webSocketFactory,
    dispatchInboundEvent,
    now,
    dedupeCache,
  } = params;

  if (abortSignal.aborted) {
    return;
  }

  const subscribedByRequestId = new Map<number, SubscriptionEntry>();
  const enabledEventTypes = new Set(account.eventTypes);
  let nextRequestId = 1;
  let authSent = false;
  let settled = false;

  const resolvePromise = (() => {
    let resolveFn: (() => void) | null = null;
    let rejectFn: ((error: Error) => void) | null = null;
    const pending = new Promise<void>((resolve, reject) => {
      resolveFn = resolve;
      rejectFn = reject;
    });
    const resolveOnce = () => {
      if (settled) {
        return;
      }
      settled = true;
      resolveFn?.();
    };
    const rejectOnce = (error: Error) => {
      if (settled) {
        return;
      }
      settled = true;
      rejectFn?.(error);
    };
    return {
      pending,
      resolveOnce,
      rejectOnce,
    };
  })();

  const ws = webSocketFactory(account.wsUrl);

  const onAbort = () => {
    statusSink?.({
      connected: false,
      lastDisconnect: {
        at: now(),
        status: 1000,
        error: "aborted",
      },
    });
    try {
      ws.terminate();
    } catch {
      // ignore close failures
    }
    resolvePromise.resolveOnce();
  };

  if (abortSignal.aborted) {
    onAbort();
    return resolvePromise.pending;
  }

  abortSignal.addEventListener("abort", onAbort, { once: true });

  let eventQueue = Promise.resolve();

  ws.on("open", () => {
    log?.debug?.(`[${account.accountId}] Home Assistant websocket connected`);
  });

  ws.on("message", (data) => {
    const parsed = parseJsonObject(parseRawData(data));
    if (!parsed) {
      return;
    }

    const type = typeof parsed.type === "string" ? parsed.type : "";
    if (!type) {
      return;
    }

    if (type === "auth_required") {
      if (authSent) {
        return;
      }
      authSent = true;
      ws.send(
        JSON.stringify({
          type: "auth",
          access_token: account.wsToken,
        }),
      );
      return;
    }

    if (type === "auth_ok") {
      statusSink?.({
        connected: true,
        lastConnectedAt: now(),
        reconnectAttempts: 0,
        lastError: null,
      });
      for (const eventType of account.eventTypes) {
        const requestId = nextRequestId++;
        subscribedByRequestId.set(requestId, { eventType });
        ws.send(
          JSON.stringify({
            id: requestId,
            type: "subscribe_events",
            event_type: eventType,
          }),
        );
      }
      return;
    }

    if (type === "auth_invalid") {
      const payload = parsed as HomeAssistantAuthInvalidMessage;
      const message = payload.message?.trim() || "auth_invalid";
      resolvePromise.rejectOnce(new Error(`Home Assistant authentication failed: ${message}`));
      try {
        ws.close();
      } catch {
        // ignore close failures
      }
      return;
    }

    if (type === "result") {
      const payload = parsed as HomeAssistantResultMessage;
      if (typeof payload.id !== "number") {
        return;
      }
      const pending = subscribedByRequestId.get(payload.id);
      if (!pending) {
        return;
      }
      subscribedByRequestId.delete(payload.id);
      if (payload.success === true) {
        return;
      }
      const reason =
        payload.error?.message?.trim() ||
        payload.error?.code?.trim() ||
        `subscribe_events failed for ${pending.eventType}`;
      resolvePromise.rejectOnce(new Error(`Home Assistant subscribe failed: ${reason}`));
      try {
        ws.close();
      } catch {
        // ignore close failures
      }
      return;
    }

    if (type !== "event") {
      return;
    }

    eventQueue = eventQueue
      .then(async () => {
        const adapted = adaptHomeAssistantEvent(parsed);
        if (!adapted) {
          return;
        }
        if (!enabledEventTypes.has(adapted.eventType)) {
          return;
        }
        const dropped = shouldDropDuplicateEvent({
          dedupeCache,
          dedupeWindowSec: account.dedupeWindowSec,
          eventKey: adapted.dedupeKey,
          timestampMs: adapted.timestampMs,
        });
        if (dropped) {
          log?.debug?.(
            `[${account.accountId}] drop duplicate Home Assistant event ${adapted.eventType} (${adapted.eventId})`,
          );
          return;
        }

        statusSink?.({
          lastInboundAt: now(),
          lastError: null,
        });

        await dispatchInboundEvent({
          cfg,
          runtime,
          account,
          event: adapted,
        });
      })
      .catch((error) => {
        const message = formatUnknownError(error);
        runtime.error?.(`[${account.accountId}] Home Assistant event dispatch failed: ${message}`);
        statusSink?.({
          lastError: message,
        });
      });
  });

  ws.on("close", (code, reasonBuffer) => {
    const reason = parseReason(reasonBuffer);
    statusSink?.({
      connected: false,
      lastDisconnect: {
        at: now(),
        status: code,
        error: reason || undefined,
      },
    });
    resolvePromise.resolveOnce();
  });

  ws.on("error", (error) => {
    const message = formatUnknownError(error);
    runtime.error?.(`[${account.accountId}] Home Assistant websocket error: ${message}`);
    statusSink?.({
      lastError: message,
    });
    resolvePromise.rejectOnce(new Error(message));
    try {
      ws.close();
    } catch {
      // ignore close failures
    }
  });

  try {
    await resolvePromise.pending;
    await eventQueue;
  } finally {
    abortSignal.removeEventListener("abort", onAbort);
    try {
      ws.terminate();
    } catch {
      // ignore close failures
    }
  }
}

export async function dispatchHomeAssistantInboundEvent(
  params: HomeAssistantEventDispatchParams,
): Promise<void> {
  const { cfg, runtime, account, event } = params;
  const core = getHomeAssistantRuntime();
  const route = core.channel.routing.resolveAgentRoute({
    cfg,
    channel: "homeassistant",
    accountId: account.accountId,
    peer: {
      kind: "direct",
      id: `${account.outbound.channel}:${account.outbound.to}`,
    },
  });

  const storePath = core.channel.session.resolveStorePath(cfg.session?.store, {
    agentId: route.agentId,
  });
  const previousTimestamp = core.channel.session.readSessionUpdatedAt({
    storePath,
    sessionKey: route.sessionKey,
  });
  const body = core.channel.reply.formatAgentEnvelope({
    channel: "Home Assistant",
    from: account.name?.trim() || account.accountId,
    timestamp: event.timestampMs,
    previousTimestamp,
    envelope: core.channel.reply.resolveEnvelopeFormatOptions(cfg),
    body: event.text,
  });

  const untrustedContext = `Home Assistant event payload (untrusted JSON): ${event.rawEventJson}`;

  const ctxPayload = core.channel.reply.finalizeInboundContext({
    Body: body,
    BodyForAgent: event.text,
    RawBody: event.text,
    CommandBody: event.text,
    BodyForCommands: event.text,
    From: `homeassistant:event:${event.eventType}`,
    To: `homeassistant:${account.accountId}`,
    SessionKey: route.sessionKey,
    AccountId: route.accountId,
    ChatType: "direct",
    ConversationLabel: account.name?.trim() || `homeassistant:${account.accountId}`,
    SenderName: "Home Assistant",
    SenderId: account.accountId,
    Provider: "homeassistant" as const,
    Surface: "homeassistant" as const,
    MessageSid: event.eventId,
    Timestamp: event.timestampMs,
    OriginatingChannel: account.outbound.channel,
    OriginatingTo: account.outbound.to,
    MessageThreadId: account.outbound.threadId,
    UntrustedContext: [untrustedContext],
  });

  await core.channel.session.recordInboundSession({
    storePath,
    sessionKey: ctxPayload.SessionKey ?? route.sessionKey,
    ctx: ctxPayload,
    onRecordError: (error) => {
      runtime.error?.(
        `[${account.accountId}] Home Assistant failed updating session meta: ${String(error)}`,
      );
    },
  });

  const { onModelSelected, ...prefixOptions } = createReplyPrefixOptions({
    cfg,
    agentId: route.agentId,
    channel: "homeassistant",
    accountId: route.accountId,
  });

  await core.channel.reply.dispatchReplyWithBufferedBlockDispatcher({
    ctx: ctxPayload,
    cfg,
    dispatcherOptions: {
      ...prefixOptions,
      deliver: async () => {
        throw new Error(
          "Home Assistant direct outbound is disabled. Check channels.homeassistant.outbound.delegate routing.",
        );
      },
      onError: (error, info) => {
        runtime.error?.(
          `[${account.accountId}] Home Assistant ${info.kind} reply failed: ${String(error)}`,
        );
      },
    },
    replyOptions: {
      onModelSelected,
    },
  });
}

export async function monitorHomeAssistantProvider(
  options: HomeAssistantMonitorOptions,
): Promise<void> {
  const {
    cfg,
    account,
    runtime,
    abortSignal,
    statusSink,
    log,
    now = () => Date.now(),
    webSocketFactory = defaultHomeAssistantWebSocketFactory,
    dispatchInboundEvent = dispatchHomeAssistantInboundEvent,
    sleepWithAbort = DEFAULT_SLEEP_WITH_ABORT,
  } = options;

  const dedupeCache = new Map<string, number>();
  let reconnectAttempts = 0;

  while (!abortSignal.aborted) {
    try {
      await runSingleConnection({
        cfg,
        account,
        runtime,
        abortSignal,
        log,
        statusSink,
        webSocketFactory,
        dispatchInboundEvent,
        now,
        dedupeCache,
      });
      if (abortSignal.aborted) {
        return;
      }
    } catch (error) {
      if (abortSignal.aborted) {
        return;
      }
      const message = formatUnknownError(error);
      runtime.error?.(`[${account.accountId}] Home Assistant monitor error: ${message}`);
      statusSink?.({
        lastError: message,
      });
    }

    if (abortSignal.aborted) {
      return;
    }

    reconnectAttempts += 1;
    const delayMs = resolveReconnectDelayMs({
      reconnectBaseMs: account.reconnectBaseMs,
      reconnectMaxMs: account.reconnectMaxMs,
      attempt: reconnectAttempts,
    });
    statusSink?.({
      reconnectAttempts,
    });
    await sleepWithAbort(delayMs, abortSignal);
  }
}
