import fs from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { createForcerEngine } from "./software/openclaw/extensions/forcer-router/engine.js";
import { withWorkspaceLock } from "./software/openclaw/extensions/forcer-router/workspace-lock.js";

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

async function show(engine, command) {
  const result = await engine.dispatch(command);
  if (result.failed) process.exitCode = 1;
  console.log(result.handled ? result.text : "Komut tanınmadı.");
  return !result.failed;
}

async function replay() {
  const store = await prepareStore("replay", true);
  let minute;
  const engine = createForcerEngine({
    workspaceDir: store,
    now: () => new Date(Date.UTC(2026, 0, 12, 7, minute)),
  });
  for (const [at, command] of [
    [0, "başladım Ornek Ders"], [25, "mola"], [30, "devam"], [50, "bitti"],
    [50, "kısa rapor"], [51, "günü bitirdim"],
  ]) {
    minute = at;
    console.log("> " + command);
    if (!await show(engine, command)) return;
  }
  console.log("Kayıtlar: " + store);
}

async function main([mode, ...extra]) {
  if (extra.length || ![undefined, "reset", "replay"].includes(mode)) {
    throw new Error("Kullanım: node local-forcer.mjs [reset|replay]");
  }
  if (mode === "replay") return replay();
  const store = await prepareStore("local", mode === "reset");
  if (mode === "reset") {
    console.log("Örnek çalışma alanı sıfırlandı: " + store);
    return;
  }

  const engine = createForcerEngine({ workspaceDir: store });
  const terminal = Boolean(process.stdin.isTTY);
  const input = createInterface({ input: process.stdin, output: process.stdout, terminal, prompt: "FORCER > " });
  if (terminal) input.prompt();
  for await (const command of input) {
    if (command.trim()) await show(engine, command);
    if (terminal) input.prompt();
  }
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
