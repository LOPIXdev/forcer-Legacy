import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";
import { createForcerEngine } from "./engine.js";

function asNonEmptyString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : "";
}

function resolvePluginConfig(api) {
  const config = api?.pluginConfig;

  if (!config || typeof config !== "object") {
    return null;
  }

  const workspaceDir = asNonEmptyString(config.workspaceDir);
  const telegramAccountId = asNonEmptyString(config.telegramAccountId);
  const timezone = asNonEmptyString(config.timezone);

  if (!workspaceDir || !telegramAccountId || !timezone) {
    return null;
  }

  return {
    workspaceDir,
    telegramAccountId,
    timezone,
  };
}

function buildRoutedEvent(event, ctx) {
  return {
    ...event,
    channel: event?.channel || event?.provider || event?.surface || ctx?.channel || ctx?.channelId || "",
    accountId: event?.accountId || ctx?.accountId || "",
    isGroup: event?.isGroup === true,
    bodyForAgent:
      event?.bodyForAgent ||
      event?.body ||
      event?.text ||
      event?.content ||
      event?.message ||
      event?.transcript ||
      "",
  };
}

function isForcerInbound(event, config) {
  return (
    event?.channel === "telegram" &&
    event?.accountId === config.telegramAccountId &&
    event?.isGroup === false
  );
}

export default definePluginEntry({
  id: "forcer-router",
  name: "Forcer Router",
  description: "Deterministic inbound router for FORCER start-session commands.",
  register(api) {
    const config = resolvePluginConfig(api);
    if (!config) {
      api.logger?.warn?.("forcer-router: missing required plugin config");
      return;
    }

    const engine = createForcerEngine({
      ...config,
      onError: (error) => api.logger?.warn?.("forcer-router: " + String(error)),
    });
    api.on(
      "before_dispatch",
      async (event, ctx) => {
        const routed = buildRoutedEvent(event, ctx);
        if (!isForcerInbound(routed, config)) {
          return { handled: false };
        }
        const { handled, text } = await engine.dispatch(routed.bodyForAgent);
        return handled ? { handled, text } : { handled };
      },
      { priority: 1000, timeoutMs: 15000 },
    );
  },
});
