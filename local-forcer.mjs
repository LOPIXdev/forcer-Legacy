import fs from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { createForcerEngine } from "./software/openclaw/extensions/forcer-router/engine.js";
import { withWorkspaceLock } from "./software/openclaw/extensions/forcer-router/workspace-lock.js";
import { createCoach } from "./local/coach.mjs";
import { createEsp32Simulator, esp32Status } from "./local/esp32-simulator.mjs";
import { pollTelegram, readTelegramConfig } from "./local/telegram.mjs";

const runtime = fileURLToPath(new URL("./.forcer-runtime", import.meta.url));
const fixture = fileURLToPath(new URL("./test/fixtures/MEMORY.md", import.meta.url));

async function ensureDirectory(directory) {
  try {
    await fs.mkdir(directory);
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  if (!(await fs.lstat(directory)).isDirectory() || path.relative(directory, await fs.realpath(directory)) !== "") {
    throw new Error("FORCER çalışma dizini bağlantı üzerinden açılamaz.");
  }
}

async function prepareStore(name, reset) {
  const store = path.join(runtime, name);
  await ensureDirectory(runtime);
  await ensureDirectory(store);
  await withWorkspaceLock(store, async () => {
    const memory = path.join(store, "MEMORY.md");
    if (reset) {
      for (const name of ["reports", "bridge"]) {
        const target = path.join(store, name);
        const existing = await fs.realpath(target).catch((error) => {
          if (error.code !== "ENOENT") throw error;
          return null;
        });
        if (existing === null) continue;
        if (path.relative(target, existing) !== "") throw new Error("FORCER çıktı dizini bağlantı içeriyor.");
        await fs.rm(target, { recursive: true, force: true });
      }
      for (const name of ["WEEK_BUFFER", ".forcer-pending-close.json", "MEMORY.md"]) {
        await fs.rm(path.join(store, name), { force: true });
      }
    }
    try {
      await fs.copyFile(fixture, memory, constants.COPYFILE_EXCL);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  });
  return store;
}

async function show(coach, device, command) {
  const [prefix, button, eventId, ...extra] = command.trim().split(/\s+/);
  if (prefix === "esp32") {
    if (!button) console.log(esp32Status(await device.status()));
    else if (extra.length) console.log("Kullanım: esp32 <mola|devam|bitir|hgb> [olay-kimliği]");
    else {
      const result = await device.press(button, eventId);
      console.log(result.text);
      console.log(esp32Status(result.state, result.tracks));
      if (result.failed) process.exitCode = 1;
    }
    return !process.exitCode;
  }

  const result = await coach(command);
  if (result.failed) process.exitCode = 1;
  console.log(result.text);
  if (result.state && result.beforeState !== result.state) console.log(esp32Status(result.state));
  return !result.failed;
}

async function replay() {
  const store = await prepareStore("replay", true);
  let minute;
  const engine = createForcerEngine({
    workspaceDir: store,
    now: () => new Date(Date.UTC(2026, 0, 12, 7, minute)),
  });
  const coach = createCoach(engine);
  const device = createEsp32Simulator(engine);
  for (const [at, command] of [
    [0, "esp32"], [0, "başladım Ornek Ders"], [0, "başladım Ornek Ders"],
    [25, "esp32 mola b1"], [26, "esp32 bitir b2"], [30, "esp32 devam b3"],
    [31, "esp32 mola b1"], [50, "bitti"], [50, "rapor"],
    [51, "günü bitirdim"], [52, "günü bitirdim"], [53, "esp32 hgb b4"],
  ]) {
    minute = at;
    console.log("> " + command);
    if (!await show(coach, device, command)) return;
  }
  console.log("Kayıtlar: " + store);
}

async function main([mode, ...extra]) {
  if (extra.length || ![undefined, "reset", "replay", "telegram"].includes(mode)) {
    throw new Error("Kullanım: node local-forcer.mjs [reset|replay|telegram]");
  }
  if (mode === "replay") return replay();
  const telegramConfig = mode === "telegram" ? readTelegramConfig(process.env) : null;
  const store = await prepareStore("local", mode === "reset");
  if (mode === "reset") {
    console.log("Örnek çalışma alanı sıfırlandı: " + store);
    return;
  }

  const engine = createForcerEngine({ workspaceDir: store });
  const coach = createCoach(engine);
  if (telegramConfig) {
    const stop = new AbortController();
    const cancel = () => stop.abort();
    process.once("SIGINT", cancel);
    try {
      console.log("FORCER Telegram Bot API modu. Yerel, deterministik koç.");
      await pollTelegram({ config: telegramConfig, respond: coach, signal: stop.signal });
    } finally {
      process.off("SIGINT", cancel);
    }
    return;
  }

  const device = createEsp32Simulator(engine);
  const terminal = Boolean(process.stdin.isTTY);
  const input = createInterface({ input: process.stdin, output: process.stdout, terminal, prompt: "FORCER > " });
  if (terminal) {
    console.log("FORCER — yerel, deterministik koç. “yardım” veya “esp32” yaz.");
    input.prompt();
  }
  for await (const command of input) {
    if (command.trim()) await show(coach, device, command);
    if (terminal) input.prompt();
  }
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
