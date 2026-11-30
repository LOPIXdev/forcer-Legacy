import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createCoach } from "../local/coach.mjs";
import { createEsp32Simulator, esp32Status } from "../local/esp32-simulator.mjs";
import { pollTelegram, readTelegramConfig } from "../local/telegram.mjs";
import { createForcerEngine } from "../software/openclaw/extensions/forcer-router/engine.js";

const testDirectory = fileURLToPath(new URL(".", import.meta.url));
const fixture = fileURLToPath(new URL("./fixtures/MEMORY.md", import.meta.url));
const reportPath = "reports/daily/2026-01-12.md";
const bridgePath = "bridge/FORCER_DAILY_BRIDGE.md";

async function setup(t) {
  const dir = await fs.mkdtemp(path.join(testDirectory, ".forcer-l2-"));
  assert.equal(path.dirname(await fs.realpath(dir)), await fs.realpath(testDirectory));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.copyFile(fixture, path.join(dir, "MEMORY.md"));
  let minute = 0;
  const engine = createForcerEngine({
    workspaceDir: dir,
    now: () => new Date(Date.UTC(2026, 0, 12, 7, minute)),
  });
  return {
    coach: createCoach(engine),
    device: createEsp32Simulator(engine),
    at: (value) => { minute = value; },
    read: (file = "MEMORY.md") => fs.readFile(path.join(dir, file), "utf8"),
    writeMemory: (text) => fs.writeFile(path.join(dir, "MEMORY.md"), text),
  };
}

test("local coach keeps V3 responses and adds one deterministic next action", async (t) => {
  const { coach, read } = await setup(t);
  const original = await read();
  assert.match((await coach("YARDIM")).text, /başladım <ders>.*mola.*hgb.*ara/);
  assert.match((await coach("durum")).text, /Session: idle/);
  assert.match((await coach("plan")).text, /İlk hamle: .*ilk bloğu aç/);
  assert.match((await coach("kısa rapor")).text, /Aktif sure: 0 dk\nOdak: %0/);
  assert.match((await coach("rapor")).text, /Odak: %0[\s\S]*\nİlk hamle: /);
  assert.match((await coach("serbest sohbet")).text, /Komut tanınmadı/);
  assert.equal(await read(), original);
});

test("mixed text and ESP32 replay writes one consistent closed day", async (t) => {
  const { coach, device, at, read } = await setup(t);
  assert.match(esp32Status(await device.status()), /SİMÜLASYON.*idle.*LED kırmızı.*yanıp söner.*ses yok/);
  const start = await coach("başladım Ornek Ders");
  assert.deepEqual([start.beforeState, start.state], ["idle", "in_session"]);
  assert.match(esp32Status(start.state), /LED yeşil.*NeoPixel yeşil, sabit.*ses yok/);
  assert.match((await coach("başladım Ornek Ders")).text, /Zaten acik/);

  at(25);
  const pause = await device.press("mola", "break-1");
  assert.equal(pause.accepted, true);
  assert.match(esp32Status(pause.state, pause.tracks), /on_break.*LED sarı.*NeoPixel sarı, sabit.*DFPlayer 1–5.*iki kısa onay/);
  const stoppedWhilePaused = await device.press("bitir", "stop-early");
  assert.equal(stoppedWhilePaused.accepted, false);
  assert.equal(stoppedWhilePaused.state, "on_break");
  assert.match(esp32Status(stoppedWhilePaused.state, stoppedWhilePaused.tracks), /ses yok/);
  assert.match(stoppedWhilePaused.text, /Once devam yaz/);
  assert.match((await coach("plan")).text, /Masaya dönünce “devam”/);

  at(30);
  const resume = await device.press("devam", "resume-1");
  assert.equal(resume.accepted, true);
  assert.match(esp32Status(resume.state, resume.tracks), /in_session.*DFPlayer 11–15/);
  at(31);
  const duplicate = await device.press("mola", "break-1");
  assert.deepEqual([duplicate.accepted, duplicate.state, duplicate.tracks], [false, "in_session", undefined]);
  assert.match(duplicate.text, /tekrarlandı/);

  at(50);
  const endSession = await device.press("bitir", "stop-1");
  assert.equal(endSession.accepted, true);
  assert.match(esp32Status(endSession.state, endSession.tracks), /idle.*DFPlayer 16–20/);
  assert.match((await coach("rapor")).text, /Aktif sure: 45 dk\nOdak: %34[^\n]*\nMola: 1 kez \/ 5 dk/);
  at(51);
  const close = await coach("günü bitirdim");
  assert.match(close.text, /Yarin ilk hamle/);
  assert.match(esp32Status(close.state), /day_closed.*uyku öncesi.*kırmızı, sabit.*ses yok/);

  const files = ["MEMORY.md", reportPath, "WEEK_BUFFER", bridgePath];
  const snapshot = await Promise.all(files.map(read));
  assert.match(snapshot[0], /session_ozeti: 2026-01-12 aktif=45 dk odak=34/);
  for (const text of [snapshot[1], snapshot[3]]) {
    assert.match(text, /Tarih: 2026-01-12[\s\S]*Aktif sure: 45 dk\n- Odak: %34\n- Mola: 1 kez \/ 5 dk\n- Dersler: Ornek Ders \(45 dk\)/);
  }
  assert.equal(snapshot[2], "- 2026-01-12 | aktif=45 | odak=34 | dersler=Ornek Ders (45 dk)\n");
  const closedPress = await device.press("hgb", "closed-1");
  assert.deepEqual([closedPress.accepted, closedPress.state, closedPress.tracks], [false, "day_closed", undefined]);
  assert.equal((await coach("günü bitirdim")).text, "Gun zaten kapali.");
  assert.deepEqual(await Promise.all(files.map(read)), snapshot);
});

test("ESP32 labels distinguish HGB from ara and suppress unconfirmed cues", async (t) => {
  const { coach, device, at, read, writeMemory } = await setup(t);
  assert.equal((await device.press("başla")).accepted, false);
  assert.equal((await device.press("günü bitirdim")).accepted, false);
  await coach("başladım Mantık");
  at(5);
  assert.match((await device.press("mola", "geçersiz")).text, /kimliği geçersiz/);
  assert.equal(await device.status(), "in_session");

  const away = await device.press("hgb", "away-1");
  assert.equal(away.accepted, true);
  assert.match(esp32Status(away.state, away.tracks), /hgb.*LED kırmızı.*NeoPixel sarı, yanıp söner.*DFPlayer 6–10/);
  assert.match((await coach("plan")).text, /Kısa ara bitince/);
  assert.equal((await device.press("hgb")).accepted, false);
  at(10);
  await coach("devam");
  at(15);
  const longAway = await coach("ara");
  assert.match(esp32Status(longAway.state), /ara.*LED kırmızı.*NeoPixel sönük.*ses yok/);
  assert.match(await read(), /bugun_mola_sayisi: 0\n- bugun_toplam_mola_sure: 0/);

  await writeMemory((await read()).replace("session_durumu: ara", "session_durumu: bozuk"));
  const failed = await device.press("devam");
  assert.equal(failed.accepted, false);
  assert.equal(failed.failed, true);
  assert.match(esp32Status(failed.state, failed.tracks), /durum doğrulanamadı.*LED —.*ses yok/);
});

const fakeToken = [120, "x".repeat(28)].join(":");
const ownerId = 2 ** 40 + 4;
const env = { FORCER_TELEGRAM_BOT_TOKEN: fakeToken, FORCER_TELEGRAM_USER_IDS: String(ownerId) };

test("Telegram requires a token and a positive, safe numeric allowlist", () => {
  assert.throws(() => readTelegramConfig({}), /BOT_TOKEN eksik/);
  assert.throws(() => readTelegramConfig({ ...env, FORCER_TELEGRAM_BOT_TOKEN: "placeholder" }), /BOT_TOKEN/);
  for (const invalid of ["", "-42", "0", "10,abc", "10,", String(Number.MAX_SAFE_INTEGER + 1)]) {
    assert.throws(() => readTelegramConfig({ ...env, FORCER_TELEGRAM_USER_IDS: invalid }), /USER_IDS/);
  }
  assert.deepEqual([...readTelegramConfig({ ...env, FORCER_TELEGRAM_USER_IDS: ownerId + ", 42" }).allowedUsers], [ownerId, 42]);
});

function privateText(id, text, overrides = {}) {
  return {
    update_id: id,
    message: {
      from: { id: ownerId, is_bot: false },
      chat: { id: ownerId, type: "private" },
      text,
      ...overrides,
    },
  };
}

const ok = (result) => ({ ok: true, json: async () => ({ ok: true, result }) });

test("stubbed Telegram authorizes private text and shares the local V3 engine", async (t) => {
  const { at, coach, device, read } = await setup(t);
  await coach("başladım Mantık");
  const controller = new AbortController();
  const fetched = [];
  const sent = [];
  const commands = [];
  const fetchImpl = async (url, options) => {
    const endpoint = url.split("/").at(-1);
    assert.equal(new URL(url).hostname, "api.telegram.org");
    assert.equal(options.method, "POST");
    assert.equal(options.redirect, "error");
    const payload = JSON.parse(options.body);
    if (endpoint === "sendMessage") {
      assert.equal(payload.chat_id, ownerId);
      sent.push(payload.text);
      return ok({});
    }

    assert.equal(endpoint, "getUpdates");
    assert.deepEqual(payload.allowed_updates, ["message"]);
    fetched.push([payload.offset, payload.timeout]);
    switch (payload.offset) {
      case -1: return ok([privateText(10, "bitti")]); // Startup queue is deliberately skipped.
      case 11: return ok([
        privateText(19, "devam"), // Out of order within this batch.
        privateText(11, "bitti", { from: { id: 22, is_bot: false }, chat: { id: 22, type: "private" } }),
        privateText(12, "bitti", { chat: { id: ownerId, type: "group" } }),
        privateText(13, "bitti", { chat: { id: ownerId } }),
        privateText(14, "bitti", { chat: { id: ownerId + 1, type: "private" } }),
        privateText(15, "bitti", { from: { id: ownerId, is_bot: true } }),
        privateText(16, "bitti", { forward_origin: { type: "user" } }),
        { update_id: 17, edited_message: privateText(17, "bitti").message },
        privateText(18, "mola"),
      ]);
      case 20: return ok([
        privateText(18, "mola"), // Stale duplicate after the resumed transition.
        privateText(20, "bitti", { from: undefined }),
        privateText(21, "bitti", { chat: { id: String(ownerId), type: "private" } }),
      ]);
      case 22:
        controller.abort();
        return ok([]);
      default: throw new Error("Unexpected poll offset");
    }
  };

  await pollTelegram({
    config: readTelegramConfig(env),
    signal: controller.signal,
    fetchImpl,
    respond: async (command) => {
      commands.push(command);
      at(command === "mola" ? 25 : 30);
      return coach(command);
    },
  });
  assert.deepEqual(commands, ["mola", "devam"]);
  assert.deepEqual(fetched, [[-1, 0], [11, 25], [20, 25], [22, 25]]);
  assert.equal(sent.length, 2);
  assert.match(sent[0], /25 dk eklendi/);
  assert.match(sent[1], /Mola: 5 dk/);
  assert.equal(await device.status(), "in_session");
  at(50);
  assert.equal((await device.press("bitir")).accepted, true);
  await coach("günü bitirdim");
  assert.match(await read(reportPath), /Aktif sure: 45 dk\n- Odak: %34/);
});

test("Telegram diagnostics omit token-bearing URLs and remote error bodies", async () => {
  const config = readTelegramConfig(env);
  const denied = new Error("detail for " + fakeToken);
  let dispatched = false;
  for (const fetchImpl of [
    async () => { throw denied; },
    async () => ({ ok: true, json: async () => ({ ok: false, description: denied.message }) }),
  ]) {
    await assert.rejects(pollTelegram({
      config,
      fetchImpl,
      respond: async () => { dispatched = true; },
    }), (error) => {
      assert.match(error.message, /^Telegram Bot API isteği başarısız: getUpdates$/);
      assert.equal(error.message.includes(fakeToken), false);
      return true;
    });
  }
  assert.equal(dispatched, false);
});
