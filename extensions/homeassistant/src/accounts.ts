import { readFileSync } from "node:fs";
import { DEFAULT_ACCOUNT_ID, normalizeAccountId } from "openclaw/plugin-sdk/account-id";
import {
  DEFAULT_DEDUPE_WINDOW_SEC,
  DEFAULT_EVENT_TYPES,
  DEFAULT_RECONNECT_BASE_MS,
  DEFAULT_RECONNECT_MAX_MS,
} from "./config-schema.js";
import type {
  HomeAssistantAccountConfig,
  HomeAssistantChannelConfig,
  HomeAssistantCoreConfig,
  ResolvedHomeAssistantAccount,
} from "./types.js";

function getChannelConfig(cfg: HomeAssistantCoreConfig): HomeAssistantChannelConfig {
  return (cfg.channels?.homeassistant ?? {}) as HomeAssistantChannelConfig;
}

function hasTopLevelAccountConfig(channel: HomeAssistantChannelConfig): boolean {
  return Boolean(
    channel.wsUrl ||
    channel.wsToken ||
    channel.wsTokenFile ||
    channel.outbound ||
    channel.eventTypes ||
    channel.dedupeWindowSec !== undefined ||
    channel.reconnectBaseMs !== undefined ||
    channel.reconnectMaxMs !== undefined ||
    channel.name,
  );
}

function resolveExplicitAccountConfig(
  cfg: HomeAssistantCoreConfig,
  accountId: string,
): HomeAssistantAccountConfig | undefined {
  const accounts = getChannelConfig(cfg).accounts;
  if (!accounts || typeof accounts !== "object") {
    return undefined;
  }
  const direct = accounts[accountId];
  if (direct) {
    return direct;
  }
  const normalized = normalizeAccountId(accountId);
  const matchKey = Object.keys(accounts).find((key) => normalizeAccountId(key) === normalized);
  return matchKey ? accounts[matchKey] : undefined;
}

function mergeAccountConfig(
  cfg: HomeAssistantCoreConfig,
  accountId: string,
): HomeAssistantAccountConfig {
  const channel = getChannelConfig(cfg);
  const { accounts: _ignored, ...base } = channel;
  const account = resolveExplicitAccountConfig(cfg, accountId) ?? {};
  return {
    ...base,
    ...account,
  };
}

function resolveToken(merged: HomeAssistantAccountConfig): {
  value: string;
  source: "config" | "file" | "none";
} {
  const configuredToken = merged.wsToken?.trim();
  if (configuredToken) {
    return {
      value: configuredToken,
      source: "config",
    };
  }
  const tokenFile = merged.wsTokenFile?.trim();
  if (tokenFile) {
    try {
      const token = readFileSync(tokenFile, "utf-8").trim();
      if (token) {
        return {
          value: token,
          source: "file",
        };
      }
    } catch {
      // Ignore read failures and report as unconfigured in account status.
    }
  }
  return {
    value: "",
    source: "none",
  };
}

function normalizeEventTypes(eventTypes?: string[]): string[] {
  const raw = eventTypes?.length ? eventTypes : [...DEFAULT_EVENT_TYPES];
  const unique = new Set<string>();
  for (const entry of raw) {
    const normalized = entry.trim();
    if (!normalized) {
      continue;
    }
    unique.add(normalized);
  }
  if (unique.size === 0) {
    return [...DEFAULT_EVENT_TYPES];
  }
  return [...unique];
}

function normalizeReconnectBaseMs(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return DEFAULT_RECONNECT_BASE_MS;
  }
  return Math.floor(value);
}

function normalizeReconnectMaxMs(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return DEFAULT_RECONNECT_MAX_MS;
  }
  return Math.floor(value);
}

function normalizeDedupeWindowSec(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return DEFAULT_DEDUPE_WINDOW_SEC;
  }
  return Math.floor(value);
}

export function listHomeAssistantAccountIds(cfg: HomeAssistantCoreConfig): string[] {
  const channel = getChannelConfig(cfg);
  const ids = new Set<string>();
  for (const key of Object.keys(channel.accounts ?? {})) {
    ids.add(normalizeAccountId(key));
  }
  if (ids.size === 0 || hasTopLevelAccountConfig(channel)) {
    ids.add(DEFAULT_ACCOUNT_ID);
  }
  return [...ids].sort((a, b) => a.localeCompare(b));
}

export function resolveDefaultHomeAssistantAccountId(cfg: HomeAssistantCoreConfig): string {
  const ids = listHomeAssistantAccountIds(cfg);
  if (ids.includes(DEFAULT_ACCOUNT_ID)) {
    return DEFAULT_ACCOUNT_ID;
  }
  return ids[0] ?? DEFAULT_ACCOUNT_ID;
}

export function resolveHomeAssistantAccount(params: {
  cfg: HomeAssistantCoreConfig;
  accountId?: string | null;
}): ResolvedHomeAssistantAccount {
  const cfg = params.cfg;
  const accountId = normalizeAccountId(params.accountId);
  const merged = mergeAccountConfig(cfg, accountId);
  const channel = getChannelConfig(cfg);
  const token = resolveToken(merged);
  const eventTypes = normalizeEventTypes(merged.eventTypes);
  const reconnectBaseMs = normalizeReconnectBaseMs(merged.reconnectBaseMs);
  const reconnectMaxMs = Math.max(reconnectBaseMs, normalizeReconnectMaxMs(merged.reconnectMaxMs));
  const dedupeWindowSec = normalizeDedupeWindowSec(merged.dedupeWindowSec);
  const baseEnabled = channel.enabled !== false;
  const accountEnabled = merged.enabled !== false;
  const outbound = merged.outbound ?? {};
  const threadId =
    typeof outbound.threadId === "number" || typeof outbound.threadId === "string"
      ? outbound.threadId
      : undefined;

  return {
    accountId,
    enabled: baseEnabled && accountEnabled,
    name: merged.name?.trim() || undefined,
    wsUrl: merged.wsUrl?.trim() ?? "",
    wsToken: token.value,
    wsTokenSource: token.source,
    eventTypes,
    dedupeWindowSec,
    reconnectBaseMs,
    reconnectMaxMs,
    outbound: {
      mode: "delegate",
      channel: outbound.channel?.trim() ?? "",
      to: outbound.to?.trim() ?? "",
      ...(threadId !== undefined ? { threadId } : {}),
    },
    config: merged,
  };
}

export function isResolvedHomeAssistantAccountConfigured(
  account: ResolvedHomeAssistantAccount,
): boolean {
  if (!account.wsUrl || !account.wsToken) {
    return false;
  }
  if (!account.outbound.channel || !account.outbound.to) {
    return false;
  }
  return account.eventTypes.length > 0;
}
