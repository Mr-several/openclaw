import {
  buildBaseChannelStatusSummary,
  collectStatusIssuesFromLastError,
  createDefaultChannelRuntimeState,
  normalizeAnyChannelId,
  type ChannelAccountSnapshot,
  type ChannelPlugin,
} from "openclaw/plugin-sdk";
import { DEFAULT_ACCOUNT_ID } from "openclaw/plugin-sdk/account-id";
import {
  isResolvedHomeAssistantAccountConfigured,
  listHomeAssistantAccountIds,
  resolveDefaultHomeAssistantAccountId,
  resolveHomeAssistantAccount,
} from "./accounts.js";
import { HomeAssistantChannelConfigSchema } from "./config-schema.js";
import { monitorHomeAssistantProvider } from "./monitor.js";
import type { HomeAssistantCoreConfig, ResolvedHomeAssistantAccount } from "./types.js";

const CHANNEL_ID = "homeassistant" as const;

function describeConfigurationIssue(account: ResolvedHomeAssistantAccount): string {
  if (!account.wsUrl?.trim()) {
    return `Home Assistant account "${account.accountId}" is missing wsUrl.`;
  }
  if (!account.wsToken?.trim()) {
    return `Home Assistant account "${account.accountId}" is missing wsToken (or wsTokenFile).`;
  }
  if (!account.outbound.channel?.trim() || !account.outbound.to?.trim()) {
    return `Home Assistant account "${account.accountId}" is missing outbound.channel/outbound.to delegate target.`;
  }
  if (!account.eventTypes.length) {
    return `Home Assistant account "${account.accountId}" has no eventTypes configured.`;
  }
  return `Home Assistant account "${account.accountId}" is not configured.`;
}

function resolveDelegatedChannelOrThrow(account: ResolvedHomeAssistantAccount): string {
  const routed = normalizeAnyChannelId(account.outbound.channel);
  if (!routed) {
    throw new Error(
      `Home Assistant outbound.channel "${account.outbound.channel}" is not routable. Install/enable the target channel plugin first.`,
    );
  }
  if (routed === CHANNEL_ID) {
    throw new Error(
      'Home Assistant outbound.channel cannot be "homeassistant". Use a chat channel (telegram/slack/discord/...).',
    );
  }
  return routed;
}

export const homeassistantPlugin: ChannelPlugin<ResolvedHomeAssistantAccount> = {
  id: CHANNEL_ID,
  meta: {
    id: CHANNEL_ID,
    label: "Home Assistant",
    selectionLabel: "Home Assistant (WebSocket)",
    detailLabel: "Home Assistant",
    docsPath: "/channels/homeassistant",
    docsLabel: "homeassistant",
    blurb: "Inbound Home Assistant events with delegated replies to another channel.",
    order: 88,
  },
  capabilities: {
    chatTypes: ["direct"],
    media: false,
    nativeCommands: false,
    blockStreaming: true,
  },
  reload: { configPrefixes: ["channels.homeassistant"] },
  configSchema: HomeAssistantChannelConfigSchema,
  config: {
    listAccountIds: (cfg) => listHomeAssistantAccountIds(cfg as HomeAssistantCoreConfig),
    resolveAccount: (cfg, accountId) =>
      resolveHomeAssistantAccount({ cfg: cfg as HomeAssistantCoreConfig, accountId }),
    defaultAccountId: (cfg) => resolveDefaultHomeAssistantAccountId(cfg as HomeAssistantCoreConfig),
    isConfigured: (account) => isResolvedHomeAssistantAccountConfigured(account),
    unconfiguredReason: (account) => describeConfigurationIssue(account),
    describeAccount: (account) => ({
      accountId: account.accountId,
      name: account.name,
      enabled: account.enabled,
      configured: isResolvedHomeAssistantAccountConfigured(account),
      wsUrl: account.wsUrl || null,
      wsTokenSource: account.wsTokenSource,
      eventTypes: account.eventTypes,
      dedupeWindowSec: account.dedupeWindowSec,
      reconnectBaseMs: account.reconnectBaseMs,
      reconnectMaxMs: account.reconnectMaxMs,
      delegateChannel: account.outbound.channel || null,
      delegateTo: account.outbound.to || null,
      delegateThreadId: account.outbound.threadId ?? null,
    }),
  },
  outbound: {
    deliveryMode: "direct",
    sendText: async () => {
      throw new Error(
        'Home Assistant channel is inbound-only. Configure channels.homeassistant.outbound.mode="delegate" and delegate to a chat channel.',
      );
    },
    sendMedia: async () => {
      throw new Error(
        'Home Assistant channel is inbound-only. Configure channels.homeassistant.outbound.mode="delegate" and delegate to a chat channel.',
      );
    },
    sendPoll: async () => {
      throw new Error(
        'Home Assistant channel is inbound-only. Configure channels.homeassistant.outbound.mode="delegate" and delegate to a chat channel.',
      );
    },
  },
  status: {
    defaultRuntime: createDefaultChannelRuntimeState(DEFAULT_ACCOUNT_ID, {
      connected: false,
      reconnectAttempts: 0,
      lastConnectedAt: null,
      lastDisconnect: null,
      lastInboundAt: null,
      lastOutboundAt: null,
      delegateChannel: null,
      delegateTo: null,
    }),
    collectStatusIssues: (accounts) => collectStatusIssuesFromLastError(CHANNEL_ID, accounts),
    buildChannelSummary: ({ snapshot }) => ({
      ...buildBaseChannelStatusSummary(snapshot),
      connected: snapshot.connected ?? false,
      reconnectAttempts: snapshot.reconnectAttempts ?? 0,
      lastConnectedAt: snapshot.lastConnectedAt ?? null,
      lastDisconnect: snapshot.lastDisconnect ?? null,
      delegateChannel: (snapshot as { delegateChannel?: string | null }).delegateChannel ?? null,
      delegateTo: (snapshot as { delegateTo?: string | null }).delegateTo ?? null,
    }),
    buildAccountSnapshot: ({ account, runtime }) => ({
      accountId: account.accountId,
      name: account.name,
      enabled: account.enabled,
      configured: isResolvedHomeAssistantAccountConfigured(account),
      wsUrl: account.wsUrl || null,
      wsTokenSource: account.wsTokenSource,
      eventTypes: account.eventTypes,
      dedupeWindowSec: account.dedupeWindowSec,
      reconnectBaseMs: account.reconnectBaseMs,
      reconnectMaxMs: account.reconnectMaxMs,
      delegateChannel: account.outbound.channel || null,
      delegateTo: account.outbound.to || null,
      delegateThreadId: account.outbound.threadId ?? null,
      running: runtime?.running ?? false,
      connected: runtime?.connected ?? false,
      reconnectAttempts: runtime?.reconnectAttempts ?? 0,
      lastStartAt: runtime?.lastStartAt ?? null,
      lastStopAt: runtime?.lastStopAt ?? null,
      lastError: runtime?.lastError ?? null,
      lastInboundAt: runtime?.lastInboundAt ?? null,
      lastOutboundAt: runtime?.lastOutboundAt ?? null,
      lastConnectedAt: runtime?.lastConnectedAt ?? null,
      lastDisconnect: runtime?.lastDisconnect ?? null,
    }),
  },
  gateway: {
    startAccount: async (ctx) => {
      const account = ctx.account;
      if (!isResolvedHomeAssistantAccountConfigured(account)) {
        const message = describeConfigurationIssue(account);
        ctx.setStatus({
          accountId: account.accountId,
          configured: false,
          connected: false,
          lastError: message,
        });
        throw new Error(message);
      }

      const delegateChannel = resolveDelegatedChannelOrThrow(account);
      const normalizedAccount: ResolvedHomeAssistantAccount = {
        ...account,
        outbound: {
          ...account.outbound,
          channel: delegateChannel,
        },
      };

      ctx.log?.info(
        `[${account.accountId}] starting Home Assistant websocket listener (delegate=${delegateChannel}:${normalizedAccount.outbound.to})`,
      );

      ctx.setStatus({
        accountId: account.accountId,
        configured: true,
        connected: false,
        reconnectAttempts: 0,
        delegateChannel,
        delegateTo: normalizedAccount.outbound.to,
        lastError: null,
      } as ChannelAccountSnapshot);

      await monitorHomeAssistantProvider({
        cfg: ctx.cfg as HomeAssistantCoreConfig,
        account: normalizedAccount,
        runtime: ctx.runtime,
        abortSignal: ctx.abortSignal,
        log: ctx.log,
        statusSink: (patch) => ctx.setStatus({ accountId: account.accountId, ...patch }),
      });
    },
  },
};
