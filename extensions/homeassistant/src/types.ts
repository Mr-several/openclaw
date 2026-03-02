import type { OpenClawConfig } from "openclaw/plugin-sdk";

export type HomeAssistantOutboundMode = "delegate";

export type HomeAssistantOutboundConfig = {
  mode?: HomeAssistantOutboundMode;
  channel?: string;
  to?: string;
  threadId?: string | number;
};

export type HomeAssistantAccountConfig = {
  name?: string;
  enabled?: boolean;
  wsUrl?: string;
  wsToken?: string;
  wsTokenFile?: string;
  eventTypes?: string[];
  dedupeWindowSec?: number;
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
  outbound?: HomeAssistantOutboundConfig;
};

export type HomeAssistantChannelConfig = HomeAssistantAccountConfig & {
  accounts?: Record<string, HomeAssistantAccountConfig | undefined>;
};

export type HomeAssistantCoreConfig = OpenClawConfig & {
  channels?: OpenClawConfig["channels"] & {
    homeassistant?: HomeAssistantChannelConfig;
  };
};

export type ResolvedHomeAssistantAccount = {
  accountId: string;
  enabled: boolean;
  name?: string;
  wsUrl: string;
  wsToken: string;
  wsTokenSource: "config" | "file" | "none";
  eventTypes: string[];
  dedupeWindowSec: number;
  reconnectBaseMs: number;
  reconnectMaxMs: number;
  outbound: {
    mode: "delegate";
    channel: string;
    to: string;
    threadId?: string | number;
  };
  config: HomeAssistantAccountConfig;
};
