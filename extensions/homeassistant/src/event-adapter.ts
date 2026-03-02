type HomeAssistantEventContext = {
  id?: string;
};

type HomeAssistantEventPayload = {
  event_type?: string;
  time_fired?: string;
  data?: Record<string, unknown>;
  context?: HomeAssistantEventContext;
};

export type HomeAssistantIncomingEventMessage = {
  id?: number;
  type?: string;
  event?: HomeAssistantEventPayload;
};

export type AdaptedHomeAssistantEvent = {
  eventType: string;
  eventId: string;
  dedupeKey: string;
  text: string;
  timestampMs: number;
  rawEventJson: string;
};

function stableStringify(value: unknown): string {
  if (value == null) {
    return "null";
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "string") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => stableStringify(entry)).join(",")}]`;
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort((a, b) => a.localeCompare(b));
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(String(value));
}

function truncate(value: string, max = 1_600): string {
  if (value.length <= max) {
    return value;
  }
  return `${value.slice(0, max)}…`;
}

function formatDataSummary(eventType: string, data?: Record<string, unknown>): string {
  const message = typeof data?.message === "string" ? data.message.trim() : "";
  if (message) {
    return message;
  }

  const title = typeof data?.title === "string" ? data.title.trim() : "";
  const summary = typeof data?.summary === "string" ? data.summary.trim() : "";
  if (title && summary) {
    return `${title}: ${summary}`;
  }
  if (title && message) {
    return `${title}: ${message}`;
  }
  if (title) {
    return title;
  }

  const service = typeof data?.service === "string" ? data.service.trim() : "";
  const entityId = typeof data?.entity_id === "string" ? data.entity_id.trim() : "";
  if (service && entityId) {
    return `Home Assistant event "${eventType}" for ${entityId} (${service})`;
  }

  const name = typeof data?.name === "string" ? data.name.trim() : "";
  const state = typeof data?.state === "string" ? data.state.trim() : "";
  if (name && state) {
    return `Home Assistant event "${eventType}": ${name} -> ${state}`;
  }

  const dataText = data ? truncate(stableStringify(data), 300) : "";
  if (dataText) {
    return `Home Assistant event "${eventType}" with data ${dataText}`;
  }
  return `Home Assistant event "${eventType}"`;
}

function normalizeTimestampMs(timeFired?: string): number {
  if (!timeFired) {
    return Date.now();
  }
  const parsed = Date.parse(timeFired);
  if (!Number.isFinite(parsed)) {
    return Date.now();
  }
  return parsed;
}

export function adaptHomeAssistantEvent(
  message: HomeAssistantIncomingEventMessage,
): AdaptedHomeAssistantEvent | null {
  if (message.type !== "event") {
    return null;
  }
  const event = message.event;
  if (!event) {
    return null;
  }
  const eventType = event.event_type?.trim();
  if (!eventType) {
    return null;
  }

  const timestampMs = normalizeTimestampMs(event.time_fired);
  const contextId = event.context?.id?.trim();
  const fallbackId = `${eventType}:${event.time_fired ?? "unknown"}:${stableStringify(event.data ?? {})}`;
  const eventId = contextId || fallbackId;
  const text = formatDataSummary(eventType, event.data);
  const rawEventJson = truncate(stableStringify(event), 2_500);

  return {
    eventType,
    eventId,
    dedupeKey: eventId,
    text,
    timestampMs,
    rawEventJson,
  };
}
