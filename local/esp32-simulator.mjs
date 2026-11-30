// Pin names and the stable LED/ring mapping follow pins, update_leds, and update_ring in V2.
const buttons = new Map([
  ["mola", { state: "on_break", tracks: "1–5" }],
  ["devam", { state: "in_session", tracks: "11–15" }],
  ["bitir", { state: "idle", tracks: "16–20" }],
  ["hgb", { state: "hgb", tracks: "6–10" }],
]);

const lights = {
  idle: { label: "beklemede", led: "kırmızı", ring: "kırmızı, yanıp söner" },
  in_session: { label: "çalışıyor", led: "yeşil", ring: "yeşil, sabit" },
  on_break: { label: "mola", led: "sarı", ring: "sarı, sabit" },
  hgb: { label: "kısa mecburi ara (hgb)", led: "kırmızı", ring: "sarı, yanıp söner" },
  ara: { label: "uzun mecburi ara", led: "kırmızı", ring: "sönük" },
  day_closed: { label: "gün kapalı, uyku öncesi", led: "kırmızı", ring: "kırmızı, sabit" },
};

export function esp32Status(state, tracks) {
  const cue = lights[state];
  return [
    "ESP32 [SİMÜLASYON]",
    cue ? state + " (" + cue.label + ")" : "durum doğrulanamadı",
    cue ? "LED " + cue.led : "LED —",
    cue ? "NeoPixel " + cue.ring : "NeoPixel —",
    tracks ? "DFPlayer " + tracks + " / buzzer iki kısa onay" : "ses yok",
  ].join(" | ");
}

export function createEsp32Simulator(engine) {
  const seen = new Set();

  function status() {
    return engine.getSessionState().catch(() => undefined);
  }

  async function reject(text) {
    return { text, state: await status(), accepted: false };
  }

  async function press(button, eventId) {
    const action = buttons.get(button);
    if (!action) return reject("ESP32 düğmesi tanınmadı. mola, devam, bitir veya hgb.");
    if (eventId !== undefined) {
      if (typeof eventId !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(eventId)) {
        return reject("ESP32 olay kimliği geçersiz.");
      }
      if (seen.has(eventId)) return reject("ESP32 olayı tekrarlandı. İşlenmedi.");
      seen.add(eventId);
    }

    const result = await engine.dispatch(button, { includeState: true });
    const accepted = !result.failed && result.state === action.state && result.beforeState !== result.state;
    return {
      text: "ESP32 düğmesi " + (accepted ? "kabul edildi" : "reddedildi") + " — " + result.text,
      state: result.state,
      failed: result.failed,
      accepted,
      tracks: accepted ? action.tracks : undefined,
    };
  }

  return { press, status };
}
