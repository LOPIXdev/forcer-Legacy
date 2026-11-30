const userId = (value) => Number.isSafeInteger(value) && value > 0;
const updateId = (value) => Number.isSafeInteger(value) && value >= 0 && value < Number.MAX_SAFE_INTEGER;

export function readTelegramConfig(env) {
  const token = env.FORCER_TELEGRAM_BOT_TOKEN?.trim();
  if (!token || !/^\d+:[A-Za-z0-9_-]{20,}$/.test(token)) {
    throw new Error("FORCER_TELEGRAM_BOT_TOKEN eksik veya geçersiz.");
  }
  const rawIds = (env.FORCER_TELEGRAM_USER_IDS ?? "").split(",").map((part) => part.trim());
  if (!rawIds.every((id) => /^\d+$/.test(id) && userId(Number(id)))) {
    throw new Error("FORCER_TELEGRAM_USER_IDS virgülle ayrılmış sayısal kullanıcı kimlikleri olmalı.");
  }
  return { token, allowedUsers: new Set(rawIds.map(Number)) };
}

function isAuthorized(message, allowedUsers) {
  const from = message?.from;
  const chat = message?.chat;
  return from?.is_bot === false && userId(from.id) && allowedUsers.has(from.id)
    && chat?.type === "private" && chat.id === from.id
    && !message.sender_chat && !message.forward_origin && !message.forward_from && !message.via_bot
    && message.is_automatic_forward !== true
    && typeof message.text === "string" && Boolean(message.text.trim());
}

export async function pollTelegram({ config, respond, signal, fetchImpl = fetch }) {
  async function call(method, payload) {
    try {
      const timeout = AbortSignal.timeout(35_000);
      const response = await fetchImpl("https://api.telegram.org/bot" + config.token + "/" + method, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        redirect: "error",
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (response.ok) {
        const body = await response.json();
        if (body.ok === true) return body.result;
      }
    } catch {
      // Network errors and API payloads can contain sensitive URLs or chat data.
    }
    throw new Error("Telegram Bot API isteği başarısız: " + method);
  }

  async function updates(offset, timeout) {
    const batch = await call("getUpdates", { offset, timeout, allowed_updates: ["message"] });
    if (!Array.isArray(batch) || !batch.every((item) => updateId(item?.update_id))) {
      throw new Error("Telegram Bot API geçersiz olay dizisi döndürdü.");
    }
    return batch;
  }

  if (signal?.aborted) return;
  try {
    // Drop updates queued before this explicit launch so an old command cannot mutate the workspace.
    const backlog = await updates(-1, 0);
    let offset = backlog.reduce((next, event) => Math.max(next, event.update_id + 1), 0);
    while (!signal?.aborted) {
      const batch = await updates(offset, 25);
      for (const update of [...batch].sort((a, b) => a.update_id - b.update_id)) {
        if (signal?.aborted) return;
        if (update.update_id < offset) continue;
        offset = update.update_id + 1;
        if (!isAuthorized(update.message, config.allowedUsers)) continue;
        // The private sender and chat are matched before parsing any command or sending any reply.
        let result;
        try {
          result = await respond(update.message.text);
        } catch {
          throw new Error("Telegram komut işleme durduruldu.");
        }
        if (signal?.aborted) return;
        await call("sendMessage", { chat_id: update.message.chat.id, text: result.text });
      }
    }
  } catch (error) {
    if (signal?.aborted) return;
    throw error;
  }
}
