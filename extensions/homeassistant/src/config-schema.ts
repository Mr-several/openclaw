import { buildChannelConfigSchema } from "openclaw/plugin-sdk";
import { z } from "zod";

export const DEFAULT_EVENT_TYPES = ["openclaw_notify"] as const;
export const DEFAULT_DEDUPE_WINDOW_SEC = 30;
export const DEFAULT_RECONNECT_BASE_MS = 1_000;
export const DEFAULT_RECONNECT_MAX_MS = 30_000;

const NonEmptyString = z.string().trim().min(1);
const ThreadIdSchema = z.union([z.string().trim().min(1), z.number().int()]);

const HomeAssistantOutboundSchema = z
  .object({
    mode: z.literal("delegate").optional(),
    channel: NonEmptyString,
    to: NonEmptyString,
    threadId: ThreadIdSchema.optional(),
  })
  .strict();

export const HomeAssistantAccountSchemaBase = z
  .object({
    name: z.string().trim().min(1).optional(),
    enabled: z.boolean().optional(),
    wsUrl: z.string().trim().url().optional(),
    wsToken: z.string().optional(),
    wsTokenFile: z.string().trim().min(1).optional(),
    eventTypes: z.array(NonEmptyString).optional(),
    dedupeWindowSec: z.number().int().min(0).optional(),
    reconnectBaseMs: z.number().int().positive().optional(),
    reconnectMaxMs: z.number().int().positive().optional(),
    outbound: HomeAssistantOutboundSchema.optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (
      value.reconnectBaseMs !== undefined &&
      value.reconnectMaxMs !== undefined &&
      value.reconnectMaxMs < value.reconnectBaseMs
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["reconnectMaxMs"],
        message: "reconnectMaxMs must be greater than or equal to reconnectBaseMs",
      });
    }
  });

export const HomeAssistantAccountSchema = HomeAssistantAccountSchemaBase;

export const HomeAssistantConfigSchema = HomeAssistantAccountSchemaBase.extend({
  accounts: z.record(z.string(), HomeAssistantAccountSchema.optional()).optional(),
});

export const HomeAssistantChannelConfigSchema = buildChannelConfigSchema(HomeAssistantConfigSchema);
