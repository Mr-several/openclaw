import type { OpenClawPluginApi } from "openclaw/plugin-sdk";
import { emptyPluginConfigSchema } from "openclaw/plugin-sdk";
import { homeassistantPlugin } from "./src/channel.js";
import { setHomeAssistantRuntime } from "./src/runtime.js";

const plugin = {
  id: "homeassistant",
  name: "Home Assistant",
  description: "Home Assistant channel plugin with delegated outbound routing",
  configSchema: emptyPluginConfigSchema(),
  register(api: OpenClawPluginApi) {
    setHomeAssistantRuntime(api.runtime);
    api.registerChannel({ plugin: homeassistantPlugin });
  },
};

export default plugin;
