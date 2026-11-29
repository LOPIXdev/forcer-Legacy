import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createForcerEngine } from "../software/openclaw/extensions/forcer-router/engine.js";

const testDirectory = path.dirname(fileURLToPath(import.meta.url));
const memoryFixture = (await fs.readFile(new URL("./fixtures/MEMORY.md", import.meta.url), "utf8")).replace(/\r\n/g, "\n");
const engineUrl = new URL("../software/openclaw/extensions/forcer-router/engine.js", import.meta.url).href;
const runNode = promisify(execFile);
const bridgePath = "bridge/FORCER_DAILY_BRIDGE.md";
const journalPath = ".forcer-pending-close.json";
const reportPath = (day) => "reports/daily/" + day + ".md";

async function workspace(t, fixture = memoryFixture) {
  const dir = await fs.mkdtemp(path.join(testDirectory, ".forcer-"));
  assert.equal(path.dirname(await fs.realpath(dir)), await fs.realpath(testDirectory));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const read = (file = "MEMORY.md") => fs.readFile(path.join(dir, file), "utf8");
  await fs.writeFile(path.join(dir, "MEMORY.md"), fixture);

  let instant = new Date("2026-01-12T10:00:00+03:00");
  const at = (time, day = "2026-01-12") => {
    instant = new Date(day + "T" + time + ":00+03:00");
  };
  const engine = () => createForcerEngine({ workspaceDir: dir, now: () => instant });
  const session = engine();
  async function command(text, time, day) {
    if (time) at(time, day);
    const result = await session.dispatch(text);
    assert.equal(result.failed, undefined, result.text);
    return result.text;
  }
  return { dir, read, at, command, engine, session };
}

test("deterministic study replay reconciles all outputs and protects a closed day", async (t) => {
  const { command, read } = await workspace(t);
  assert.match(await command("BAŞLADIM Ornek Ders!", "10:00"), /oturumu acildi/);
  assert.match(await command("mola", "10:25"), /25 dk eklendi/);
  assert.match(await read(), /bugun_aktif_dersler: Ornek Ders \(25 dk\)/);
  assert.match(await command("döndüm", "10:30"), /Mola: 5 dk/);
  assert.match(await command("bitti", "10:50"), /20 dk eklendi\. Bugun toplam: 45 dk/);
  const short = await command("kısa rapor");
  assert.match(short, /Aktif sure: 45 dk\nOdak: %34/);
  assert.match(short, /Mola: 1 kez \/ 5 dk\nDersler: Ornek Ders \(45 dk\)/);
  assert.match(await command("günü bitirdim", "10:51"), /Gun kapandi\.[\s\S]*Odak: %34/);

  const files = ["MEMORY.md", reportPath("2026-01-12"), "WEEK_BUFFER", bridgePath];
  const snapshot = await Promise.all(files.map(read));
  const [memory, report, week, bridge] = snapshot;
  assert.match(memory, /session_durumu: day_closed/);
  assert.match(memory, /session_ozeti: 2026-01-12 aktif=45 dk odak=34 risk=orta/);
  assert.match(memory, /bu_hafta_sure: 45/);
  assert.match(memory, /mevcut_streak: 1\n- en_uzun_streak: 1/);
  assert.match(memory, /son_calisma_tarihi: 2026-01-12/);
  assert.match(memory, /bugun_aktif_sure: 0\n- bugun_mola_sayisi: 0\n- bugun_toplam_mola_sure: 0/);
  assert.match(memory, /bugun_odak_yuzdesi: 34/);
  for (const output of [report, bridge]) {
    assert.match(output, /Tarih: 2026-01-12/);
    assert.match(output, /Gun durumu: day_closed/);
    assert.match(output, /Aktif sure: 45 dk\n- Odak: %34\n- Mola: 1 kez \/ 5 dk\n- Dersler: Ornek Ders \(45 dk\)/);
  }
  assert.equal(week, "- 2026-01-12 | aktif=45 | odak=34 | dersler=Ornek Ders (45 dk)\n");
  assert.match(await command("durum"), /Session: day_closed/);
  assert.equal(await command("GUNU_BITIR"), "Gun zaten kapali.");
  assert.match(await command("başladım Ornek Ders"), /Yeni akademik gunu bekle/);
  assert.deepEqual(await Promise.all(files.map(read)), snapshot);
});

test("duplicate start, break, resume and stop leave each completed transition intact", async (t) => {
  const { command, read } = await workspace(t);
  for (const [text, start, retry, guard] of [
    ["başladım Ornek Ders", "10:00", "10:02", /Zaten acik/],
    ["mola", "10:10", "10:12", /Zaten moladasin/],
    ["devam", "10:15", "10:16", /Zaten aktif/],
    ["bitir", "10:25", "10:26", /Acik oturum yok/],
  ]) {
    await command(text, start);
    const before = await read();
    assert.match(await command(text, retry), guard);
    assert.equal(await read(), before);
  }
  assert.match(await read(), /bugun_aktif_sure: 20\n- bugun_mola_sayisi: 1\n- bugun_toplam_mola_sure: 5/);
});

test("away modes stay distinct and preserve stop and close guards without charging breaks", async (t) => {
  const { command, read, session } = await workspace(t);
  assert.deepEqual(await session.dispatch("/start"), { handled: false });
  assert.deepEqual(await session.dispatch("Bana bir plan yap"), { handled: false });
  assert.match(await command("başla"), /Ders adini anlayamadim/);
  assert.match(await command("başla Bilinmeyen"), /Bu ders tanimli degil/);
  assert.match(await command("mola"), /Acik oturum yok/);
  assert.match(await command("devam"), /Acik mola yok/);
  assert.equal(await read(), memoryFixture);

  await command("başla Mantık", "10:00");
  for (const [name, state, pause, resume] of [
    ["hemen geliyorum", "hgb", "10:10", "10:20"],
    ["ara", "ara", "10:30", "10:45"],
  ]) {
    await command(name, pause);
    const before = await read();
    assert.match(before, new RegExp("session_durumu: " + state));
    assert.match(await command("bitir"), /Once devam yaz/);
    assert.match(await command("günü bitirdim"), /Once oturumu bitir veya devam et/);
    assert.match(await read(bridgePath), new RegExp("close_blocked[\\s\\S]*Session: " + state));
    assert.equal(await read(), before);
    assert.equal(await command("geldim", resume), "Devam. Oturum tekrar aktif.");
  }
  await command("bitirdim", "10:50");
  assert.match(await read(), /bugun_aktif_sure: 25\n- bugun_mola_sayisi: 0\n- bugun_toplam_mola_sure: 0/);
  assert.match(await read(), /bugun_aktif_dersler: Mantık \(25 dk\)/);
  await command("gunu_bitir");
  assert.match(await read(bridgePath), /Gun durumu: day_closed/);
});

test("lesson totals aggregate across sessions and separate courses", async (t) => {
  const { command, read } = await workspace(t);
  await command("başla Mantık", "10:00");
  await command("bitti", "10:10");
  await command("başla Ornek Ders", "10:15");
  await command("bitti", "10:30");
  await command("başla Mantık", "10:35");
  await command("bitti", "10:35");
  assert.match(await read(), /bugun_aktif_sure: 26/);
  assert.match(await read(), /bugun_aktif_dersler: Mantık \(11 dk\), Ornek Ders \(15 dk\)/);
});

test("midnight wraps elapsed time and 05:00 Istanbul permits a new academic day", async (t) => {
  const { command, read } = await workspace(t);
  await command("başla Mantık", "23:58");
  assert.match(await command("bitti", "00:02", "2026-01-13"), /4 dk eklendi/);
  assert.match(await read(), /Mantık: son_calisma=2026-01-12/);
  assert.match(await command("günü bitirdim", "04:59", "2026-01-13"), /Gun: 2026-01-12/);
  assert.match(await command("başla Mantık", "04:59", "2026-01-13"), /Gun zaten kapali/);
  assert.match(await command("başla Mantık", "05:00", "2026-01-13"), /oturumu acildi/);
  await command("bitti", "05:01", "2026-01-13");
  assert.match(await command("günü bitirdim"), /Gun: 2026-01-13/);
  assert.match(await read(), /mevcut_streak: 2\n- en_uzun_streak: 2/);
  assert.match(await read(reportPath("2026-01-12")), /Aktif sure: 4 dk/);
  assert.match(await read(reportPath("2026-01-13")), /Aktif sure: 1 dk/);
});

test("open study stays on its original day until explicit close after the cutoff", async (t) => {
  const { command, read } = await workspace(t);
  await command("başla Mantık", "04:59", "2026-01-13");
  await command("bitti", "05:01", "2026-01-13");
  assert.match(await command("başla Mantık"), /Once onceki akademik gunu kapat/);
  assert.match(await command("günü bitirdim"), /Gun: 2026-01-12/);
  assert.match(await read(reportPath("2026-01-12")), /Aktif sure: 2 dk/);
  assert.match(await command("başla Mantık"), /oturumu acildi/);
});

test("streak gaps and empty closes use the original formula", async (t) => {
  const oldStreak = memoryFixture.replace("mevcut_streak: 0", "mevcut_streak: 3")
    .replace("en_uzun_streak: 0", "en_uzun_streak: 4")
    .replace("son_calisma_tarihi: -", "son_calisma_tarihi: 2026-01-09");
  const empty = await workspace(t, oldStreak);
  await empty.command("günü bitirdim");
  assert.match(await empty.read(), /mevcut_streak: 0\n- en_uzun_streak: 4\n- son_calisma_tarihi: 2026-01-09/);
  const studied = await workspace(t, oldStreak);
  await studied.command("başla Mantık");
  await studied.command("bitti");
  await studied.command("günü bitirdim");
  assert.match(await studied.read(), /mevcut_streak: 1\n- en_uzun_streak: 4\n- son_calisma_tarihi: 2026-01-12/);
});

test("required field validation prevents saving malformed inputs and projections", async (t) => {
  for (const fixture of [
    memoryFixture.replace("- tamamlanan_p1: -\n", ""),
    memoryFixture.replace("session_durumu: idle", "session_durumu: idle\n- session_durumu: idle"),
    memoryFixture.replace("session_durumu: idle", "session_durumu: unknown"),
    memoryFixture.replace("bugun_mola_sayisi: 0", "bugun_mola_sayisi: 7xyz"),
    memoryFixture.replace("bugun_aktif_sure: 0", "bugun_aktif_sure: 5"),
    memoryFixture.replace("bugun_baslangic_saati: -", "bugun_baslangic_saati: 25:00"),
    memoryFixture.replace("akademik_gun: -", "akademik_gun: 2026-02-31"),
    memoryFixture.replace("Mantık: son_calisma=-", "Örnek Ders: son_calisma=-"),
  ]) {
    const { dir, read, session } = await workspace(t, fixture);
    assert.equal((await session.dispatch("başla Ornek Ders")).failed, true);
    assert.equal((await session.dispatch("günü bitirdim")).failed, true);
    assert.equal(await read(), fixture);
    assert.deepEqual(await fs.readdir(dir), ["MEMORY.md"]);
  }
});

test("an already saved buffer row protects its totals even without a daily file", async (t) => {
  const { dir, command, read } = await workspace(t);
  const row = "- 2026-01-12 | aktif=7 | odak=12 | dersler=Mantık (7 dk)\n";
  await fs.writeFile(path.join(dir, "WEEK_BUFFER"), row);
  assert.match(await command("başla Mantık"), /Gun zaten kapali/);
  assert.equal(await command("günü bitirdim"), "Gun zaten kapali.");
  assert.equal(await read("WEEK_BUFFER"), row);
  assert.equal(await read(), memoryFixture);
  await assert.rejects(read(reportPath("2026-01-12")), { code: "ENOENT" });
});

test("a failed projection is replayed from the journal after restart and the date cannot drift", async (t) => {
  const { dir, at, command, read, engine, session } = await workspace(t);
  await command("başla Mantık", "10:00");
  await command("bitti", "10:40");
  const before = await read();
  const blocked = path.join(dir, bridgePath);
  await fs.mkdir(blocked, { recursive: true });
  assert.equal((await session.dispatch("günü bitirdim")).failed, true);
  assert.equal(await read(), before);
  const journal = await read(journalPath);
  const report = await read(reportPath("2026-01-12"));
  assert.match(report, /Aktif sure: 40 dk/);

  await fs.rmdir(blocked);
  at("08:10", "2026-01-13");
  const restarted = engine();
  assert.equal((await restarted.dispatch("günü bitirdim")).text, "Gun zaten kapali.");
  assert.match(await read(), /session_durumu: day_closed/);
  assert.equal(await read(reportPath("2026-01-12")), report);
  await assert.rejects(read(reportPath("2026-01-13")), { code: "ENOENT" });
  await assert.rejects(read(journalPath), { code: "ENOENT" });
  const week = await read("WEEK_BUFFER");
  assert.equal(week.split("\n").filter(Boolean).length, 1);
  assert.match(await read(bridgePath), /Tarih: 2026-01-12\n- Gun durumu: day_closed/);

  // A process can also exit after replacing MEMORY.md and before removing the journal.
  const committed = await read();
  await fs.writeFile(path.join(dir, journalPath), journal);
  assert.match((await engine().dispatch("durum")).text, /Session: day_closed/);
  assert.equal(await read(), committed);
  assert.equal(await read("WEEK_BUFFER"), week);
  await assert.rejects(read(journalPath), { code: "ENOENT" });
});

test("a conflicting saved buffer is left intact during close recovery", async (t) => {
  const { dir, read, session } = await workspace(t);
  const blocked = path.join(dir, bridgePath);
  await fs.mkdir(blocked, { recursive: true });
  assert.equal((await session.dispatch("günü bitirdim")).failed, true);
  const journal = await read(journalPath);
  const conflicting = "- 2026-01-11 | aktif=12 | odak=27 | dersler=Mantık (12 dk)\n";
  await fs.writeFile(path.join(dir, "WEEK_BUFFER"), conflicting);
  await fs.rmdir(blocked);
  assert.equal((await session.dispatch("günü bitirdim")).failed, true);
  assert.equal(await read(), memoryFixture);
  assert.equal(await read(journalPath), journal);
  assert.equal(await read("WEEK_BUFFER"), conflicting);
});

test("separate processes serialize on the same workspace and a dead owner is recoverable", async (t) => {
  const { dir, read, command } = await workspace(t);
  const lockUrl = new URL("./workspace-lock.js", engineUrl).href;
  await runNode(process.execPath, ["--input-type=module", "-e",
    "const {withWorkspaceLock} = await import(process.argv[1]); await withWorkspaceLock(process.argv[2], () => process.exit(0));",
    lockUrl, dir]);
  assert.ok((await fs.readdir(path.join(dir, ".forcer-lock"))).length);

  const script = "const {createForcerEngine} = await import(process.argv[1]); "
    + "const e = createForcerEngine({workspaceDir: process.argv[2], now: () => new Date('2026-01-12T07:00:00Z')}); "
    + "const reply = await e.dispatch('başla Mantık'); if (reply.failed) process.exitCode = 1; console.log(reply.text);";
  const replies = await Promise.all([1, 2].map(() => runNode(process.execPath,
    ["--input-type=module", "-e", script, engineUrl, dir])));
  assert.equal(replies.filter(({ stdout }) => /oturumu acildi/.test(stdout)).length, 1);
  assert.equal(replies.filter(({ stdout }) => /Zaten acik/.test(stdout)).length, 1);
  assert.match(await command("bitti", "10:10"), /10 dk eklendi/);

  const closers = await Promise.all([1, 2].map(() => runNode(process.execPath,
    ["--input-type=module", "-e", script.replace("başla Mantık", "günü bitirdim"), engineUrl, dir])));
  assert.equal(closers.filter(({ stdout }) => /Gun kapandi/.test(stdout)).length, 1);
  assert.equal(closers.filter(({ stdout }) => /Gun zaten kapali/.test(stdout)).length, 1);
  assert.equal((await read("WEEK_BUFFER")).split("\n").filter(Boolean).length, 1);
});
