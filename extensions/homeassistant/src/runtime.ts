import type { PluginRuntime } from "openclaw/plugin-sdk";

let runtime: PluginRuntime | null = null;

export function setHomeAssistantRuntime(next: PluginRuntime): void {
  runtime = next;
}

export function getHomeAssistantRuntime(): PluginRuntime {
  if (!runtime) {
    throw new Error("Home Assistant runtime not initialized");
  }
  return runtime;
}
