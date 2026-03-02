---
summary: "Home Assistant event ingress with delegated outbound replies"
read_when:
  - You want to trigger OpenClaw from Home Assistant events
  - You need replies to go to Telegram/Slack/Discord instead of Home Assistant
title: "Home Assistant"
---

# Home Assistant (plugin)

Home Assistant is supported via plugin. The plugin listens to Home Assistant WebSocket events and forwards them into OpenClaw as inbound messages.

Outbound behavior is **delegate-only**:

- OpenClaw does **not** send replies back to Home Assistant.
- Replies are routed to a configured chat channel target (`outbound.channel` + `outbound.to`).

## Plugin required

Install from npm:

```bash
openclaw plugins install @openclaw/homeassistant
```

Local checkout install:

```bash
openclaw plugins install ./extensions/homeassistant
```

Details: [Plugins](/tools/plugin)

## Quick setup

1. Install the plugin.
2. Create a Home Assistant long-lived access token.
3. Configure `channels.homeassistant`.
4. Restart the gateway.
5. Emit an event (default `openclaw_notify`) and verify reply appears in delegated chat channel.

Minimal config:

```json5
{
  channels: {
    homeassistant: {
      enabled: true,
      wsUrl: "wss://ha.example.com/api/websocket",
      wsToken: "ha-long-lived-token",
      eventTypes: ["openclaw_notify"],
      outbound: {
        mode: "delegate",
        channel: "telegram",
        to: "123456789",
      },
    },
  },
}
```

## Multi-account

`channels.homeassistant.accounts` follows the standard account pattern. Each Home Assistant account has a fixed delegated target.

```json5
{
  channels: {
    homeassistant: {
      accounts: {
        home: {
          wsUrl: "wss://ha-home.example.com/api/websocket",
          wsTokenFile: "/run/secrets/ha-home.token",
          outbound: {
            mode: "delegate",
            channel: "telegram",
            to: "123456789",
          },
        },
        office: {
          wsUrl: "wss://ha-office.example.com/api/websocket",
          wsTokenFile: "/run/secrets/ha-office.token",
          eventTypes: ["openclaw_notify", "office_alarm"],
          outbound: {
            mode: "delegate",
            channel: "slack",
            to: "channel:C123456",
            threadId: "1711111111.111111",
          },
        },
      },
    },
  },
}
```

## Behavior notes

- `startAccount` stays active until gateway abort; this prevents crash-restart loops.
- Default subscribed event types: `["openclaw_notify"]`.
- Default dedupe window: `30s`.
- Default reconnect backoff: `1s` base, `30s` max.
- Raw Home Assistant payload is placed in `UntrustedContext` for safety.

## Configuration reference

- `channels.homeassistant.enabled`
- `channels.homeassistant.wsUrl`
- `channels.homeassistant.wsToken`
- `channels.homeassistant.wsTokenFile`
- `channels.homeassistant.eventTypes`
- `channels.homeassistant.dedupeWindowSec`
- `channels.homeassistant.reconnectBaseMs`
- `channels.homeassistant.reconnectMaxMs`
- `channels.homeassistant.outbound.mode` (`"delegate"`)
- `channels.homeassistant.outbound.channel`
- `channels.homeassistant.outbound.to`
- `channels.homeassistant.outbound.threadId`
- `channels.homeassistant.accounts`

Full config: [Configuration](/gateway/configuration)
