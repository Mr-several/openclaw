import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  isResolvedHomeAssistantAccountConfigured,
  listHomeAssistantAccountIds,
  resolveDefaultHomeAssistantAccountId,
  resolveHomeAssistantAccount,
} from "./accounts.js";
import type { HomeAssistantCoreConfig } from "./types.js";

describe("homeassistant account resolution", () => {
  it("merges top-level defaults with account override", () => {
    const cfg = {
      channels: {
        homeassistant: {
          enabled: true,
          wsUrl: "wss://ha.example.com/api/websocket",
          wsToken: "base-token",
          eventTypes: ["openclaw_notify"],
          outbound: {
            channel: "telegram",
            to: "1234",
          },
          accounts: {
            alerts: {
              wsToken: "alerts-token",
              outbound: {
                channel: "slack",
                to: "channel:C1",
                threadId: "1711111111.111111",
              },
            },
          },
        },
      },
    } as HomeAssistantCoreConfig;

    const account = resolveHomeAssistantAccount({
      cfg,
      accountId: "alerts",
    });

    expect(account.accountId).toBe("alerts");
    expect(account.wsUrl).toBe("wss://ha.example.com/api/websocket");
    expect(account.wsToken).toBe("alerts-token");
    expect(account.outbound.channel).toBe("slack");
    expect(account.outbound.to).toBe("channel:C1");
    expect(account.outbound.threadId).toBe("1711111111.111111");
    expect(account.eventTypes).toEqual(["openclaw_notify"]);
  });

  it("prefers wsToken over wsTokenFile", () => {
    const dir = mkdtempSync(join(tmpdir(), "openclaw-ha-account-test-"));
    const tokenPath = join(dir, "ha.token");
    writeFileSync(tokenPath, "token-from-file\n");

    try {
      const cfg = {
        channels: {
          homeassistant: {
            wsUrl: "wss://ha.example.com/api/websocket",
            wsToken: "token-from-config",
            wsTokenFile: tokenPath,
            outbound: {
              channel: "telegram",
              to: "1234",
            },
          },
        },
      } as HomeAssistantCoreConfig;

      const account = resolveHomeAssistantAccount({ cfg });
      expect(account.wsToken).toBe("token-from-config");
      expect(account.wsTokenSource).toBe("config");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("loads token from wsTokenFile when wsToken is absent", () => {
    const dir = mkdtempSync(join(tmpdir(), "openclaw-ha-account-test-"));
    const tokenPath = join(dir, "ha.token");
    writeFileSync(tokenPath, "token-from-file\n");

    try {
      const cfg = {
        channels: {
          homeassistant: {
            wsUrl: "wss://ha.example.com/api/websocket",
            wsTokenFile: tokenPath,
            outbound: {
              channel: "telegram",
              to: "1234",
            },
          },
        },
      } as HomeAssistantCoreConfig;

      const account = resolveHomeAssistantAccount({ cfg });
      expect(account.wsToken).toBe("token-from-file");
      expect(account.wsTokenSource).toBe("file");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("uses defaults for eventTypes and reconnect settings", () => {
    const cfg = {
      channels: {
        homeassistant: {
          wsUrl: "wss://ha.example.com/api/websocket",
          wsToken: "token",
          outbound: {
            channel: "telegram",
            to: "1234",
          },
        },
      },
    } as HomeAssistantCoreConfig;

    const account = resolveHomeAssistantAccount({ cfg });
    expect(account.eventTypes).toEqual(["openclaw_notify"]);
    expect(account.dedupeWindowSec).toBe(30);
    expect(account.reconnectBaseMs).toBe(1000);
    expect(account.reconnectMaxMs).toBe(30000);
  });

  it("marks account unconfigured when delegate target is missing", () => {
    const cfg = {
      channels: {
        homeassistant: {
          wsUrl: "wss://ha.example.com/api/websocket",
          wsToken: "token",
        },
      },
    } as HomeAssistantCoreConfig;

    const account = resolveHomeAssistantAccount({ cfg });
    expect(isResolvedHomeAssistantAccountConfigured(account)).toBe(false);
  });

  it("resolves account ids and default account", () => {
    const cfg = {
      channels: {
        homeassistant: {
          wsUrl: "wss://ha.example.com/api/websocket",
          wsToken: "token",
          outbound: {
            channel: "telegram",
            to: "1234",
          },
          accounts: {
            Alerts: {
              wsToken: "alerts",
              outbound: {
                channel: "slack",
                to: "channel:C1",
              },
            },
          },
        },
      },
    } as HomeAssistantCoreConfig;

    expect(listHomeAssistantAccountIds(cfg)).toEqual(["alerts", "default"]);
    expect(resolveDefaultHomeAssistantAccountId(cfg)).toBe("default");
  });
});
