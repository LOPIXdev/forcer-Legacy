import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { withWorkspaceLock } from "./workspace-lock.js";

function asText(value) {
  if (typeof value === "string") {
    return value;
  }

  if (value === null || value === undefined) {
    return "";
  }

  return String(value);
}

function normalizeTurkishAscii(value) {
  return asText(value)
    .normalize("NFD")
    .toLocaleLowerCase("tr-TR")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\u0131/g, "i")
    .replace(/\u0130/g, "i")
    .replace(/\u00f6/g, "o")
    .replace(/\u015f/g, "s")
    .replace(/\u00fc/g, "u")
    .replace(/\u00e7/g, "c")
    .replace(/\u011f/g, "g")
    .replace(/[^a-z0-9:_./\-\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeCommandText(value) {
  const normalized = normalizeTurkishAscii(value);

  if (!normalized || normalized.startsWith("/")) {
    return "";
  }

  return normalized;
}

function parseExactCommand(text, acceptedCommands) {
  const normalized = normalizeCommandText(text);

  if (!normalized) {
    return null;
  }

  if (acceptedCommands.includes(normalized)) {
    return {
      matched: true,
    };
  }

  return null;
}

function parseStartCommand(text) {
  const normalized = normalizeCommandText(text);

  if (!normalized) {
    return null;
  }

  const match = normalized.match(/^(basladim|basla)\b\s*(.*)$/u);

  if (!match) {
    return null;
  }

  const rawCourse = asText(match[2]).trim();
  return {
    matched: true,
    rawCourse,
  };
}

function parseEndCommand(text) {
  return parseExactCommand(text, ["bitti", "bitir", "bitirdim"]);
}

function parseBreakCommand(text) {
  return parseExactCommand(text, ["mola"]);
}

function parseResumeCommand(text) {
  return parseExactCommand(text, ["devam", "dondum", "geldim"]);
}

function parseHgbCommand(text) {
  return parseExactCommand(text, ["hgb", "hemen geliyorum"]);
}

function parseAraCommand(text) {
  return parseExactCommand(text, ["ara"]);
}

function parseStatusCommand(text) {
  return parseExactCommand(text, ["durum", "akademik durum"]);
}

function parseShortReportCommand(text) {
  return parseExactCommand(text, ["kisa rapor"]);
}

function parseDayCloseCommand(text) {
  return parseExactCommand(text, [
    "gunu_bitir",
    "gunu bitir",
    "gunu bitirdim",
    "yatiyorum",
    "kapaniyorum",
  ]);
}

function extractCourseMap(memoryText) {
  const lines = asText(memoryText).split(/\r?\n/);
  const startIndex = lines.findIndex((line) => line.trim() === "# COURSES");

  if (startIndex < 0) {
    throw new Error("courses section missing");
  }

  const courseMap = new Map();

  for (let index = startIndex + 1; index < lines.length; index += 1) {
    const line = lines[index];
    const trimmed = line.trim();

    if (!trimmed) {
      continue;
    }

    if (trimmed.startsWith("# ")) {
      break;
    }

    const match = trimmed.match(/^- (.+?):\s+son_calisma=/);

    if (!match) {
      continue;
    }

    const canonical = asText(match[1]).trim();
    const normalized = normalizeTurkishAscii(canonical);

    if (!normalized || courseMap.has(normalized)) throw new Error("invalid or duplicate course");
    courseMap.set(normalized, canonical);
  }

  if (courseMap.size === 0) {
    throw new Error("no courses parsed");
  }

  return courseMap;
}

function resolveCourseName(rawCourse, courseMap) {
  const normalized = normalizeTurkishAscii(rawCourse);
  return courseMap.get(normalized) || "";
}

const ACADEMIC_DAY_CUTOFF_HOUR = 5;

function getClock(timezone, now) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const { year, month, day, hour, minute } = Object.fromEntries(
    parts.filter(({ type }) => type !== "literal").map(({ type, value }) => [type, value]),
  );
  const localDate = [year, month, day].join("-");
  return {
    academicDay: Number(hour) < ACADEMIC_DAY_CUTOFF_HOUR ? getPreviousDateIso(localDate) : localDate,
    time: [hour, minute].join(":"),
  };
}

function getPreviousDateIso(dateIso) {
  const match = dateIso.match(/^(\d{4})-(\d{2})-(\d{2})$/);

  if (!match) {
    throw new Error("iso date invalid");
  }

  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);
  const utcDate = new Date(Date.UTC(year, month - 1, day));
  utcDate.setUTCDate(utcDate.getUTCDate() - 1);
  const yesterdayYear = utcDate.getUTCFullYear();
  const yesterdayMonth = String(utcDate.getUTCMonth() + 1).padStart(2, "0");
  const yesterdayDay = String(utcDate.getUTCDate()).padStart(2, "0");

  return `${yesterdayYear}-${yesterdayMonth}-${yesterdayDay}`;
}

function findUniqueLine(lines, fieldName) {
  const prefix = `- ${fieldName}:`;
  const matches = [];

  for (let index = 0; index < lines.length; index += 1) {
    if (lines[index].startsWith(prefix)) {
      matches.push(index);
    }
  }

  if (matches.length !== 1) {
    throw new Error(`field not unique: ${fieldName}`);
  }

  return matches[0];
}

function getFieldValue(line, fieldName) {
  const prefix = `- ${fieldName}:`;
  if (!line.startsWith(prefix)) {
    throw new Error(`field line mismatch: ${fieldName}`);
  }
  return line.slice(prefix.length).trim();
}

function setFieldValue(lines, fieldName, value) {
  const index = findUniqueLine(lines, fieldName);
  lines[index] = `- ${fieldName}: ${value}`;
}

function parseIntegerField(value, fieldName) {
  const parsed = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(parsed)) {
    throw new Error("invalid integer field: " + fieldName);
  }
  return parsed;
}

function computeFocusPercent(activeMinutes, breakCount, totalBreakMinutes) {
  if (activeMinutes <= 0) {
    return 0;
  }

  const averageBlock = activeMinutes / (breakCount + 1);
  const blockScore = Math.min(100, (averageBlock / 45) * 100);
  const volumeScore = Math.min(100, (activeMinutes / 150) * 100);
  const breakPenalty = Math.min(30, (totalBreakMinutes / activeMinutes) * 100);

  return Math.max(0, Math.round((blockScore * 0.75) + (volumeScore * 0.25) - breakPenalty));
}

function getFocusComment(focusPercent) {
  if (focusPercent < 35) {
    return "Odak dusuk.";
  }

  if (focusPercent < 70) {
    return "Odak orta.";
  }

  return "Odak iyi.";
}

function getVolumeComment(activeMinutes) {
  if (activeMinutes === 0) {
    return "Bugun henuz aktif calisma yok.";
  }

  if (activeMinutes < 30) {
    return "Bugun baslangic var ama hacim dusuk.";
  }

  if (activeMinutes < 120) {
    return "Bugun temel temas var.";
  }

  return "Bugun guclu calisma hacmi var.";
}

function classifyDailyRisk(activeMinutes) {
  if (activeMinutes === 0) {
    return "yuksek";
  }

  if (activeMinutes < 60) {
    return "orta";
  }

  if (activeMinutes >= 120) {
    return "dusuk";
  }

  return "orta";
}

function deriveNextMorningStep(todayLessons) {
  const normalizedLessons = normalizeTurkishAscii(todayLessons);

  if (normalizedLessons.includes("ornek ders")) {
    return "Ornek Ders ile 25 dk temiz bir blok ac.";
  }

  if (todayLessons && todayLessons !== "-") {
    return "Bugun temas edilen ilk dersle 25 dk temiz bir blok ac.";
  }

  return "Ornek Ders ile 25 dk temiz bir baslangic yap.";
}

function deriveAcademicStatus(activeMinutes) {
  if (activeMinutes === 0) {
    return "temas yok";
  }

  if (activeMinutes < 60) {
    return "sinirli temas";
  }

  if (activeMinutes < 120) {
    return "duzenli temas";
  }

  return "guclu temas";
}

function deriveCapacity(energyMode, focusPercent) {
  const normalizedEnergy = normalizeTurkishAscii(energyMode);

  if (normalizedEnergy === "dusuk") {
    return "dar";
  }

  if (focusPercent >= 70) {
    return "yuksek";
  }

  if (focusPercent >= 35) {
    return "orta";
  }

  return "dar";
}

function formatWeeklyLine(weekActive, weeklyGoal) {
  return weeklyGoal >= 0
    ? `${weekActive} / ${weeklyGoal} dk`
    : `${weekActive} dk`;
}

function buildSessionSummary(dateIso, activeMinutes, focusPercent, riskLevel) {
  return `${dateIso} aktif=${activeMinutes} dk odak=${focusPercent} risk=${riskLevel}`;
}

function updateStreakValues(activeMinutes, currentStreak, longestStreak, lastStudyDate, todayIso, yesterdayIso) {
  if (activeMinutes <= 0) {
    return {
      currentStreak: 0,
      longestStreak,
      lastStudyDate,
    };
  }

  let nextCurrentStreak = 1;

  if (lastStudyDate === todayIso) {
    nextCurrentStreak = currentStreak;
  } else if (lastStudyDate === yesterdayIso) {
    nextCurrentStreak = currentStreak + 1;
  }

  return {
    currentStreak: nextCurrentStreak,
    longestStreak: Math.max(longestStreak, nextCurrentStreak),
    lastStudyDate: todayIso,
  };
}

function hasOpenSession(state) {
  return ["in_session", "on_break", "hgb", "ara"].includes(state);
}

function parseClockToMinutes(value) {
  const match = asText(value).match(/^(\d{2}):(\d{2})$/);

  if (!match) {
    throw new Error("invalid clock format");
  }

  const hour = Number.parseInt(match[1], 10);
  const minute = Number.parseInt(match[2], 10);

  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    throw new Error("clock out of range");
  }

  return hour * 60 + minute;
}

function computeSessionMinutes(startTime, endTime) {
  let diff = parseClockToMinutes(endTime) - parseClockToMinutes(startTime);

  if (diff < 0) {
    diff += 1440;
  }

  return diff === 0 ? 1 : diff;
}

function findUniqueCourseLine(lines, courseName) {
  const prefix = `- ${courseName}: son_calisma=`;
  const matches = [];

  for (let index = 0; index < lines.length; index += 1) {
    if (lines[index].startsWith(prefix)) {
      matches.push(index);
    }
  }

  if (matches.length !== 1) {
    throw new Error(`course line not unique: ${courseName}`);
  }

  return matches[0];
}

function requireField(lines, name) {
  const value = getFieldValue(lines[findUniqueLine(lines, name)], name);
  if (!value) throw new Error("empty field: " + name);
  return value;
}

const countFields = [
  "bugun_aktif_sure", "bu_hafta_sure", "bugun_mola_sayisi", "bugun_toplam_mola_sure",
  "mevcut_streak", "en_uzun_streak",
];
const textFields = [
  "session_ozeti", "bugun_aktif_dersler", "bugun_pasif_aktiviteler", "tamamlanan_p1",
  "kalan_p1", "gorev_sirasi", "enerji_modu", "son_mikro_skor", "bugun_notu",
  "sebep_etiketi", "sebep_notu", "yarin_plan",
];

function isIsoDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value)
    && !Number.isNaN(Date.parse(value))
    && new Date(value).toISOString().slice(0, 10) === value;
}

function readAcademicDay(lines) {
  const exists = lines.some((line) => line.startsWith("- akademik_gun:"));
  if (exists) {
    const value = requireField(lines, "akademik_gun");
    if (value === "-" || isIsoDate(value)) return value;
    throw new Error("invalid akademik_gun");
  }

  // An older V3 close stored its date in the summary, before the explicit field existed.
  const summaryDate = requireField(lines, "session_ozeti").split(" ", 1)[0];
  return requireField(lines, "session_durumu") === "day_closed" && isIsoDate(summaryDate)
    ? summaryDate : "-";
}

function setAcademicDay(lines, value) {
  if (lines.some((line) => line.startsWith("- akademik_gun:"))) {
    setFieldValue(lines, "akademik_gun", value);
  } else {
    lines.splice(findUniqueLine(lines, "session_durumu") + 1, 0, "- akademik_gun: " + value);
  }
}

function parseLessonMinutes(value) {
  const lessons = new Map();
  if (value === "-") return lessons;
  for (const entry of value.split(/(?<= dk\)), /)) {
    const match = /^(.+) \((\d+) dk\)$/.exec(entry);
    if (!match) throw new Error("invalid bugun_aktif_dersler entry");
    const [, course, minutes] = match;
    lessons.set(course, (lessons.get(course) ?? 0) + parseIntegerField(minutes, "ders dakika"));
  }
  return lessons;
}

function readMemoryState(text) {
  const lines = text.split(/\r?\n/);
  const state = requireField(lines, "session_durumu");
  if (state !== "idle" && state !== "day_closed" && !hasOpenSession(state)) {
    throw new Error("invalid session_durumu");
  }
  for (const field of textFields) requireField(lines, field);
  for (const field of countFields) parseIntegerField(requireField(lines, field), field);
  readAcademicDay(lines);

  const goal = requireField(lines, "haftalik_hedef");
  if (goal !== "-") parseIntegerField(goal, "haftalik_hedef");
  const focus = requireField(lines, "bugun_odak_yuzdesi");
  if (focus !== "-" && parseIntegerField(focus, "bugun_odak_yuzdesi") > 100) {
    throw new Error("invalid bugun_odak_yuzdesi");
  }
  const lastStudyDate = requireField(lines, "son_calisma_tarihi");
  if (lastStudyDate !== "-" && !isIsoDate(lastStudyDate)) throw new Error("invalid son_calisma_tarihi");

  const course = requireField(lines, "aktif_oturum_ders");
  const activeStart = requireField(lines, "aktif_oturum_baslangic");
  const pauseStart = requireField(lines, "mola_baslangic");
  const dayStart = requireField(lines, "bugun_baslangic_saati");
  const courseMap = extractCourseMap(text);
  if (hasOpenSession(state)) {
    if (!courseMap.has(normalizeTurkishAscii(course))) throw new Error("invalid active course");
    findUniqueCourseLine(lines, course);
    parseClockToMinutes(state === "in_session" ? activeStart : pauseStart);
  } else if (course !== "-") {
    throw new Error("unexpected active course");
  }
  if ((state !== "in_session" && activeStart !== "-")
      || ((state === "in_session" || !hasOpenSession(state)) && pauseStart !== "-")) {
    throw new Error("unexpected session timer");
  }
  if (dayStart !== "-") parseClockToMinutes(dayStart);

  const total = [...parseLessonMinutes(requireField(lines, "bugun_aktif_dersler")).values()]
    .reduce((sum, minutes) => sum + minutes, 0);
  if (total !== Number(requireField(lines, "bugun_aktif_sure"))) {
    throw new Error("lesson minutes do not match daily active minutes");
  }
  return lines;
}

function creditStudyBlock(lines, course, minutes) {
  const lessons = parseLessonMinutes(requireField(lines, "bugun_aktif_dersler"));
  lessons.set(course, (lessons.get(course) ?? 0) + minutes);
  const todayMinutes = Number(requireField(lines, "bugun_aktif_sure")) + minutes;
  const weekMinutes = Number(requireField(lines, "bu_hafta_sure")) + minutes;
  setFieldValue(lines, "bugun_aktif_sure", String(todayMinutes));
  setFieldValue(lines, "bu_hafta_sure", String(weekMinutes));
  setFieldValue(lines, "bugun_aktif_dersler",
    [...lessons].map(([name, length]) => name + " (" + length + " dk)").join(", "));
  return todayMinutes;
}

async function readOptionalFile(file) {
  try {
    return await fs.readFile(file, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return null;
  }
}

async function writeTextAtomically(target, text) {
  const temp = target + "." + randomUUID() + ".tmp";
  await fs.mkdir(path.dirname(target), { recursive: true });
  try {
    const handle = await fs.open(temp, "wx");
    try {
      await handle.writeFile(text, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(temp, target);
  } finally {
    await fs.rm(temp, { force: true });
  }
}

function dailyReportPath(config, academicDay) {
  return path.join(config.workspaceDir, "reports", "daily", academicDay + ".md");
}

function hasWeekRow(buffer, academicDay) {
  const prefix = "- " + academicDay + " |";
  return (buffer ?? "").split(/\r?\n/).some((line) => line.startsWith(prefix));
}

async function hasSavedDay(config, academicDay, buffer) {
  return hasWeekRow(buffer, academicDay) || await readOptionalFile(dailyReportPath(config, academicDay)) !== null;
}

function makeWeekBuffer(existing, row) {
  const buffer = existing ?? "";
  const separator = buffer && !buffer.endsWith("\n") ? "\n" : "";
  return buffer + separator + row + "\n";
}

async function recoverClose(config) {
  const pending = await readOptionalFile(config.journalPath);
  if (pending === null) return;
  const plan = JSON.parse(pending);
  if (!isIsoDate(plan.academicDay)
      || !["before", "after", "report", "bridge", "weekBuffer"].every((key) => typeof plan[key] === "string")
      || (plan.weekBufferBefore !== null && typeof plan.weekBufferBefore !== "string")) {
    throw new Error("invalid pending close");
  }
  const currentMemory = await fs.readFile(config.memoryPath, "utf8");
  if (currentMemory !== plan.before && currentMemory !== plan.after) {
    throw new Error("MEMORY.md changed during pending close");
  }
  const reportPath = dailyReportPath(config, plan.academicDay);
  const existing = await readOptionalFile(reportPath);
  if (existing !== null && existing !== plan.report) throw new Error("existing daily report conflicts with pending close");
  const weekBuffer = await readOptionalFile(config.weekBufferPath);
  if (weekBuffer !== plan.weekBufferBefore && weekBuffer !== plan.weekBuffer) {
    throw new Error("WEEK_BUFFER changed during pending close");
  }

  // The saved plan is replayable at any clock time. MEMORY.md is the final commit marker.
  if (existing === null) await writeTextAtomically(reportPath, plan.report);
  await writeTextAtomically(config.bridgePath, plan.bridge);
  await writeTextAtomically(config.weekBufferPath, plan.weekBuffer);
  if (currentMemory !== plan.after) await writeTextAtomically(config.memoryPath, plan.after);
  await fs.unlink(config.journalPath);
}

function reply(text) {
  return { handled: true, text };
}

async function closeDay(config, lines) {
  const sessionValue = requireField(lines, "session_durumu");
  const anchoredDay = readAcademicDay(lines);
  const todayIso = anchoredDay === "-" ? config.academicDay : anchoredDay;
  const nowTime = config.time;
  if (sessionValue === "day_closed") return reply("Gun zaten kapali.");
  const existingBuffer = await readOptionalFile(config.weekBufferPath);
  if (await hasSavedDay(config, todayIso, existingBuffer)) {
    return reply("Gun zaten kapali.");
  }

  const activeMinutes = Number(requireField(lines, "bugun_aktif_sure"));
  const todayLessons = requireField(lines, "bugun_aktif_dersler");
  const weekActive = Number(requireField(lines, "bu_hafta_sure"));
  const weeklyGoal = parseWeeklyGoal(lines);
  if (hasOpenSession(sessionValue)) {
    const activeCourse = requireField(lines, "aktif_oturum_ders");
    const activeSessionStart = requireField(lines, "aktif_oturum_baslangic");
    const breakStart = requireField(lines, "mola_baslangic");
    const blockedBridgeText = [
      "# FORCER DAILY BRIDGE",
      "",
      `- Tarih: ${todayIso}`,
      "- Gun durumu: close_blocked",
      "- Sebep: active_session",
      `- Session: ${sessionValue || "-"}`,
      `- Aktif ders: ${activeCourse}`,
      `- Aktif oturum baslangic: ${activeSessionStart}`,
      `- Mola/Ara baslangic: ${breakStart}`,
      `- Bugun aktif sure: ${activeMinutes} dk`,
      `- Bugun dersler: ${todayLessons}`,
      `- Haftalik: ${formatWeeklyLine(weekActive, weeklyGoal)}`,
      `- Guncelleme: ${nowTime}`,
      "- Not: C-LOPAI GUNU_BITIR denedi ama Forcer aktif oturum nedeniyle gunu kapatmadi.",
    ].join("\n");

    await writeTextAtomically(config.bridgePath, blockedBridgeText);
    return reply("Once oturumu bitir veya devam et, sonra gunu kapat.");
  }

  const breakCount = Number(requireField(lines, "bugun_mola_sayisi"));
  const totalBreakMinutes = Number(requireField(lines, "bugun_toplam_mola_sure"));
  const passiveActivities = requireField(lines, "bugun_pasif_aktiviteler");
  const energyMode = requireField(lines, "enerji_modu");
  const currentStreak = Number(requireField(lines, "mevcut_streak"));
  const longestStreak = Number(requireField(lines, "en_uzun_streak"));
  const lastStudyDate = requireField(lines, "son_calisma_tarihi");
  const yesterdayIso = getPreviousDateIso(todayIso);
  const focusPercent = computeFocusPercent(activeMinutes, breakCount, totalBreakMinutes);
  const riskLevel = classifyDailyRisk(activeMinutes);
  const nextMorningStep = deriveNextMorningStep(todayLessons);
  const academicStatus = deriveAcademicStatus(activeMinutes);
  const capacity = deriveCapacity(energyMode, focusPercent);
  const weeklyLine = formatWeeklyLine(weekActive, weeklyGoal);
  const streakValues = updateStreakValues(
    activeMinutes,
    currentStreak,
    longestStreak,
    lastStudyDate,
    todayIso,
    yesterdayIso,
  );
  const sessionSummary = buildSessionSummary(todayIso, activeMinutes, focusPercent, riskLevel);
  const lessonsLine = todayLessons === "-" ? "henuz yok" : todayLessons;
  const passiveLine = passiveActivities === "-" ? "-" : passiveActivities;
  const dailyReportText = [
    `# Forcer Daily Report - ${todayIso}`,
    "",
    `- Tarih: ${todayIso}`,
    `- Kapanis saati: ${nowTime}`,
    "- Gun durumu: day_closed",
    `- Aktif sure: ${activeMinutes} dk`,
    `- Odak: %${focusPercent}`,
    `- Mola: ${breakCount} kez / ${totalBreakMinutes} dk`,
    `- Dersler: ${lessonsLine}`,
    `- Pasif: ${passiveLine}`,
    `- Enerji: ${energyMode}`,
    `- Haftalik: ${weeklyLine}`,
    `- Risk: ${riskLevel}`,
    `- Yarin ilk hamle: ${nextMorningStep}`,
    "",
    "## C-Lopai Sinyali",
    `- Akademik durum: ${academicStatus}`,
    `- Kapasite: ${capacity}`,
    "- Not: Deterministic Forcer V3 daily snapshot.",
  ].join("\n");
  const bridgeText = [
    "# FORCER DAILY BRIDGE",
    "",
    `- Tarih: ${todayIso}`,
    "- Gun durumu: day_closed",
    `- Aktif sure: ${activeMinutes} dk`,
    `- Odak: %${focusPercent}`,
    `- Mola: ${breakCount} kez / ${totalBreakMinutes} dk`,
    `- Dersler: ${lessonsLine}`,
    `- Pasif: ${passiveLine}`,
    `- Enerji: ${energyMode}`,
    `- Haftalik: ${weeklyLine}`,
    `- Risk: ${riskLevel}`,
    `- Sonraki sabah onceligi: ${nextMorningStep}`,
    `- Guncelleme: ${nowTime}`,
  ].join("\n");
  const weekBufferLine = `- ${todayIso} | aktif=${activeMinutes} | odak=${focusPercent} | dersler=${lessonsLine}`;

  setAcademicDay(lines, todayIso);
  setFieldValue(lines, "session_durumu", "day_closed");
  setFieldValue(lines, "aktif_oturum_ders", "-");
  setFieldValue(lines, "aktif_oturum_baslangic", "-");
  setFieldValue(lines, "mola_baslangic", "-");
  setFieldValue(lines, "bugun_odak_yuzdesi", String(focusPercent));
  setFieldValue(lines, "session_ozeti", sessionSummary);
  setFieldValue(lines, "mevcut_streak", String(streakValues.currentStreak));
  setFieldValue(lines, "en_uzun_streak", String(streakValues.longestStreak));

  if (activeMinutes > 0) {
    setFieldValue(lines, "son_calisma_tarihi", streakValues.lastStudyDate);
  }

  setFieldValue(lines, "bugun_baslangic_saati", "-");
  setFieldValue(lines, "bugun_aktif_sure", "0");
  setFieldValue(lines, "bugun_mola_sayisi", "0");
  setFieldValue(lines, "bugun_toplam_mola_sure", "0");
  setFieldValue(lines, "bugun_aktif_dersler", "-");
  setFieldValue(lines, "bugun_pasif_aktiviteler", "-");
  setFieldValue(lines, "tamamlanan_p1", "-");
  setFieldValue(lines, "kalan_p1", "-");
  setFieldValue(lines, "gorev_sirasi", "-");
  setFieldValue(lines, "enerji_modu", "normal");
  setFieldValue(lines, "son_mikro_skor", "-");
  setFieldValue(lines, "bugun_notu", "-");
  setFieldValue(lines, "sebep_etiketi", "-");
  setFieldValue(lines, "sebep_notu", "-");
  setFieldValue(lines, "yarin_plan", "-");

  const weekBuffer = makeWeekBuffer(existingBuffer, weekBufferLine);
  const plan = {
    academicDay: todayIso,
    before: config.memoryText,
    after: lines.join("\n"),
    report: dailyReportText,
    bridge: bridgeText,
    weekBuffer,
    weekBufferBefore: existingBuffer,
  };
  await writeTextAtomically(config.journalPath, JSON.stringify(plan));
  await recoverClose(config);

  return {
    handled: true,
    text: [
      "Gun kapandi.",
      `Gun: ${todayIso}`,
      `Bugun aktif: ${activeMinutes} dk`,
      `Odak: %${focusPercent}`,
      `Dersler: ${lessonsLine}`,
      `Haftalik: ${weeklyLine}`,
      `Yarin ilk hamle: ${nextMorningStep}`,
    ].join("\n"),
  };
}

function parseWeeklyGoal(lines) {
  const goal = requireField(lines, "haftalik_hedef");
  return goal === "-" ? -1 : Number(goal);
}

async function startSession(config, lines, command) {
  if (!command.rawCourse) return reply("Ders adini anlayamadim. Ornek: basladim Ornek Ders.");
  const canonicalCourse = resolveCourseName(command.rawCourse, extractCourseMap(config.memoryText));
  if (!canonicalCourse) return reply("Bu ders tanimli degil. Kisa ders adini tekrar yaz.");

  const state = requireField(lines, "session_durumu");
  if (hasOpenSession(state)) {
    return reply("Zaten acik bir oturum var. Once bitir veya devam komutunu kullan.");
  }

  const anchoredDay = readAcademicDay(lines);
  if ((state === "day_closed" && (anchoredDay === "-" || config.academicDay <= anchoredDay))
      || await hasSavedDay(config, config.academicDay, await readOptionalFile(config.weekBufferPath))) {
    return reply("Gun zaten kapali. Yeni akademik gunu bekle.");
  }
  if (state === "idle" && anchoredDay !== "-" && anchoredDay !== config.academicDay) {
    return reply("Once onceki akademik gunu kapat.");
  }

  setAcademicDay(lines, config.academicDay);
  setFieldValue(lines, "session_durumu", "in_session");
  setFieldValue(lines, "aktif_oturum_ders", canonicalCourse);
  setFieldValue(lines, "aktif_oturum_baslangic", config.time);
  if (state === "day_closed") setFieldValue(lines, "bugun_odak_yuzdesi", "-");
  if (requireField(lines, "bugun_baslangic_saati") === "-") {
    setFieldValue(lines, "bugun_baslangic_saati", config.time);
  }

  await writeTextAtomically(config.memoryPath, lines.join("\n"));
  return reply("Basladik. " + canonicalCourse + " oturumu acildi.");
}

async function endSession(config, lines) {
  const state = requireField(lines, "session_durumu");
  if (!hasOpenSession(state)) return reply("Acik oturum yok. Once basladim <ders> yaz.");
  if (state !== "in_session") return reply("Oturum ara/mola durumunda. Once devam yaz, sonra bitir.");

  const activeCourse = requireField(lines, "aktif_oturum_ders");
  const minutes = computeSessionMinutes(requireField(lines, "aktif_oturum_baslangic"), config.time);
  const todayMinutes = creditStudyBlock(lines, activeCourse, minutes);
  const anchoredDay = readAcademicDay(lines);
  const academicDay = anchoredDay === "-" ? config.academicDay : anchoredDay;
  setAcademicDay(lines, academicDay);
  setFieldValue(lines, "session_durumu", "idle");
  setFieldValue(lines, "aktif_oturum_ders", "-");
  setFieldValue(lines, "aktif_oturum_baslangic", "-");
  setFieldValue(lines, "mola_baslangic", "-");
  lines[findUniqueCourseLine(lines, activeCourse)] = "- " + activeCourse + ": son_calisma=" + academicDay;

  await writeTextAtomically(config.memoryPath, lines.join("\n"));
  return reply("Bitirdik. " + activeCourse + ": " + minutes + " dk eklendi. Bugun toplam: " + todayMinutes + " dk.");
}

async function pauseSession(config, lines, command) {
  const targetState = command.state;
  const state = requireField(lines, "session_durumu");
  if (!hasOpenSession(state)) return reply("Acik oturum yok. Once basladim <ders> yaz.");
  if (state === "on_break") return reply("Zaten moladasin. Donunce devam yaz.");
  if (state !== "in_session") {
    const label = targetState === "on_break" ? "ara" : state;
    return reply("Zaten " + label + " durumundasin. Donunce devam yaz.");
  }

  const course = requireField(lines, "aktif_oturum_ders");
  const minutes = computeSessionMinutes(requireField(lines, "aktif_oturum_baslangic"), config.time);
  creditStudyBlock(lines, course, minutes);
  if (readAcademicDay(lines) === "-") setAcademicDay(lines, config.academicDay);
  setFieldValue(lines, "session_durumu", targetState);
  setFieldValue(lines, "mola_baslangic", config.time);
  setFieldValue(lines, "aktif_oturum_baslangic", "-");

  const reportLine = course + ": " + minutes + " dk eklendi.";
  if (targetState === "on_break") {
    const breakCount = Number(requireField(lines, "bugun_mola_sayisi"));
    setFieldValue(lines, "bugun_mola_sayisi", String(breakCount + 1));
  }

  await writeTextAtomically(config.memoryPath, lines.join("\n"));
  if (targetState === "on_break") return reply("Molaya gectik. " + reportLine);
  const label = targetState === "hgb" ? "HGB" : "Ara";
  return reply(label + " kaydedildi. " + reportLine + " Donunce devam yaz.");
}

async function resumeSession(config, lines) {
  const state = requireField(lines, "session_durumu");
  if (!hasOpenSession(state)) return reply("Acik mola yok. Once basladim <ders> yaz.");
  if (state === "in_session") return reply("Zaten aktif oturumdasin.");

  setFieldValue(lines, "session_durumu", "in_session");
  setFieldValue(lines, "aktif_oturum_baslangic", config.time);
  let response = "Devam. Oturum tekrar aktif.";
  if (state === "on_break") {
    const minutes = computeSessionMinutes(requireField(lines, "mola_baslangic"), config.time);
    const breakTotal = Number(requireField(lines, "bugun_toplam_mola_sure")) + minutes;
    setFieldValue(lines, "bugun_toplam_mola_sure", String(breakTotal));
    response = "Devam. Mola: " + minutes + " dk.";
  }
  if (readAcademicDay(lines) === "-") setAcademicDay(lines, config.academicDay);
  setFieldValue(lines, "mola_baslangic", "-");

  await writeTextAtomically(config.memoryPath, lines.join("\n"));
  return reply(response);
}

function readStatus(_config, lines) {
  const sessionValue = requireField(lines, "session_durumu");
  const activeCourse = requireField(lines, "aktif_oturum_ders");
  const activeStart = requireField(lines, "aktif_oturum_baslangic");
  const breakStart = requireField(lines, "mola_baslangic");
  const todayActive = Number(requireField(lines, "bugun_aktif_sure"));
  const breakCount = Number(requireField(lines, "bugun_mola_sayisi"));
  const breakTotal = Number(requireField(lines, "bugun_toplam_mola_sure"));
  const weeklyLine = "Haftalik: " + formatWeeklyLine(Number(requireField(lines, "bu_hafta_sure")), parseWeeklyGoal(lines));
  const todayLessonsRaw = requireField(lines, "bugun_aktif_dersler");
  const todayLessons = todayLessonsRaw === "-" ? "henuz yok" : todayLessonsRaw;

  if (sessionValue === "in_session") {
    return {
      handled: true,
      text: [
        "Durum:",
        "Session: aktif",
        `Aktif ders: ${activeCourse}`,
        `Baslangic: ${activeStart}`,
        `Bugun aktif: ${todayActive} dk`,
        `Mola: ${breakCount} kez / ${breakTotal} dk`,
        weeklyLine,
      ].join("\n"),
    };
  }

  if (sessionValue === "on_break") {
    return {
      handled: true,
      text: [
        "Durum:",
        "Session: mola",
        `Aktif ders: ${activeCourse}`,
        `Mola baslangic: ${breakStart}`,
        `Bugun aktif: ${todayActive} dk`,
        `Mola: ${breakCount} kez / ${breakTotal} dk`,
        weeklyLine,
      ].join("\n"),
    };
  }

  if (sessionValue === "hgb" || sessionValue === "ara") {
    return {
      handled: true,
      text: [
        "Durum:",
        `Session: ${sessionValue}`,
        `Aktif ders: ${activeCourse}`,
        `Ara baslangic: ${breakStart}`,
        `Bugun aktif: ${todayActive} dk`,
        weeklyLine,
      ].join("\n"),
    };
  }

  return {
    handled: true,
    text: [
      "Durum:",
      "Session: " + sessionValue,
      `Bugun aktif: ${todayActive} dk`,
      `Mola: ${breakCount} kez / ${breakTotal} dk`,
      `Dersler: ${todayLessons}`,
      weeklyLine,
    ].join("\n"),
  };
}

function readShortReport(_config, lines) {
  const activeMinutes = Number(requireField(lines, "bugun_aktif_sure"));
  const breakCount = Number(requireField(lines, "bugun_mola_sayisi"));
  const totalBreakMinutes = Number(requireField(lines, "bugun_toplam_mola_sure"));
  const todayLessonsRaw = requireField(lines, "bugun_aktif_dersler");
  const todayLessons = todayLessonsRaw === "-" ? "henuz yok" : todayLessonsRaw;
  const passiveActivities = requireField(lines, "bugun_pasif_aktiviteler");
  const focusPercent = computeFocusPercent(activeMinutes, breakCount, totalBreakMinutes);
  const focusComment = getFocusComment(focusPercent);
  const volumeComment = getVolumeComment(activeMinutes);
  const weeklyLine = "Haftalik: " + formatWeeklyLine(Number(requireField(lines, "bu_hafta_sure")), parseWeeklyGoal(lines));
  const linesOut = [
    "Kisa rapor:",
    `Aktif sure: ${activeMinutes} dk`,
    `Odak: %${focusPercent} - ${focusComment}`,
    `Mola: ${breakCount} kez / ${totalBreakMinutes} dk`,
    `Dersler: ${todayLessons}`,
    weeklyLine,
    `Yorum: ${volumeComment}`,
  ];

  if (passiveActivities !== "-") {
    linesOut.splice(5, 0, `Pasif: ${passiveActivities}`);
  }

  return {
    handled: true,
    text: linesOut.join("\n"),
  };
}

const commands = [
  [parseStartCommand, startSession, "Oturum acilamadi."],
  [parseEndCommand, endSession, "Oturum kapatilamadi."],
  [parseBreakCommand, pauseSession, "Mola baslatilamadi.", "on_break"],
  [parseResumeCommand, resumeSession, "Devam baslatilamadi."],
  [parseHgbCommand, pauseSession, "Ara baslatilamadi.", "hgb"],
  [parseAraCommand, pauseSession, "Ara baslatilamadi.", "ara"],
  [parseStatusCommand, readStatus, "Durum okunamadi."],
  [parseShortReportCommand, readShortReport, "Kisa rapor okunamadi."],
  [parseDayCloseCommand, closeDay, "Gun kapatilamadi."],
];

export function createForcerEngine({
  workspaceDir,
  timezone = "Europe/Istanbul",
  now = () => new Date(),
  onError = () => {},
}) {
  const store = path.resolve(workspaceDir);
  const config = {
    workspaceDir: store,
    memoryPath: path.join(store, "MEMORY.md"),
    bridgePath: path.join(store, "bridge", "FORCER_DAILY_BRIDGE.md"),
    weekBufferPath: path.join(store, "WEEK_BUFFER"),
    journalPath: path.join(store, ".forcer-pending-close.json"),
  };
  let pending = Promise.resolve();

  function runInWorkspace(operation) {
    const next = pending.then(() => withWorkspaceLock(store, async () => {
      await recoverClose(config);
      const memoryText = await fs.readFile(config.memoryPath, "utf8");
      return operation(readMemoryState(memoryText), memoryText);
    }));
    pending = next.catch(() => {});
    return next;
  }

  async function dispatch(text, { includeState = false } = {}) {
    for (const [parse, run, errorText, state] of commands) {
      const command = parse(text);
      if (!command) continue;
      try {
        return await runInWorkspace(async (lines, memoryText) => {
          const beforeState = includeState ? requireField(lines, "session_durumu") : undefined;
          const clock = getClock(timezone, now());
          const result = await run({ ...config, ...clock, memoryText }, lines, { ...command, state });
          return includeState ? { ...result, beforeState, state: requireField(lines, "session_durumu") } : result;
        });
      } catch (error) {
        onError(error);
        return { ...reply(errorText + " Kisa bir sure sonra tekrar dene."), failed: true };
      }
    }
    return { handled: false };
  }

  function getSessionState() {
    return runInWorkspace((lines) => requireField(lines, "session_durumu"));
  }

  return { dispatch, getSessionState };
}

