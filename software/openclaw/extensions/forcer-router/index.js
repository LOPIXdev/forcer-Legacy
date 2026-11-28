import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";

function asNonEmptyString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : "";
}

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
    memoryPath: path.join(workspaceDir, "MEMORY.md"),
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

    if (canonical && normalized && !courseMap.has(normalized)) {
      courseMap.set(normalized, canonical);
    }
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

function getTimeInTimezone(timezone) {
  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

  return formatter.format(new Date());
}

function getDateInTimezone(timezone) {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const parts = formatter.formatToParts(new Date());
  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  const day = parts.find((part) => part.type === "day")?.value;

  if (!year || !month || !day) {
    throw new Error("date resolve failed");
  }

  return `${year}-${month}-${day}`;
}

function getDateTimePartsInTimezone(timezone) {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const parts = formatter.formatToParts(new Date());
  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  const day = parts.find((part) => part.type === "day")?.value;
  const hour = parts.find((part) => part.type === "hour")?.value;
  const minute = parts.find((part) => part.type === "minute")?.value;

  if (!year || !month || !day || !hour || !minute) {
    throw new Error("date time resolve failed");
  }

  return {
    year,
    month,
    day,
    hour,
    minute,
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

function getYesterdayDateInTimezone(timezone) {
  return getPreviousDateIso(getDateInTimezone(timezone));
}

function getAcademicDayInTimezone(timezone) {
  const cutoffHour = 5;
  const { year, month, day, hour } = getDateTimePartsInTimezone(timezone);
  const localIso = `${year}-${month}-${day}`;

  if (Number.parseInt(hour, 10) >= cutoffHour) {
    return localIso;
  }

  return getPreviousDateIso(localIso);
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
  const parsed = Number.parseInt(asText(value), 10);

  if (!Number.isFinite(parsed)) {
    throw new Error(`invalid integer field: ${fieldName}`);
  }

  return parsed;
}

function getFieldValueOrFallback(lines, fieldName, fallbackValue = "-") {
  try {
    const index = findUniqueLine(lines, fieldName);
    return getFieldValue(lines[index], fieldName);
  } catch {
    return fallbackValue;
  }
}

function parseIntegerFieldOrFallback(value, fallbackValue = 0) {
  const parsed = Number.parseInt(asText(value), 10);
  return Number.isFinite(parsed) ? parsed : fallbackValue;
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

function hasOpenSession(sessionValue) {
  const normalized = normalizeTurkishAscii(sessionValue);
  return normalized === "in_session" || normalized === "on_break" || normalized === "hgb" || normalized === "ara";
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

function verifyFieldValue(lines, fieldName, expectedValue) {
  const index = findUniqueLine(lines, fieldName);
  return getFieldValue(lines[index], fieldName) === expectedValue;
}

async function writeMemoryAtomically(memoryPath, text) {
  const tempPath = `${memoryPath}.${randomUUID()}.tmp`;
  const handle = await fs.open(tempPath, "w");

  try {
    await handle.writeFile(text, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }

  await fs.rename(tempPath, memoryPath);
}

async function writeTextAtomically(targetPath, text) {
  const tempPath = `${targetPath}.${randomUUID()}.tmp`;
  await fs.mkdir(path.dirname(targetPath), { recursive: true });
  const handle = await fs.open(tempPath, "w");

  try {
    await handle.writeFile(text, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }

  await fs.rename(tempPath, targetPath);
}

async function upsertWeekBufferLine(filePath, academicDay, line) {
  const datePrefix = `- ${academicDay} |`;
  let existingText = "";

  try {
    existingText = await fs.readFile(filePath, "utf8");
  } catch (error) {
    if (error?.code !== "ENOENT") {
      throw error;
    }
  }

  const existingLines = existingText ? existingText.split(/\r?\n/) : [];
  const nextLines = [];
  let inserted = false;

  for (const existingLine of existingLines) {
    if (!existingLine) {
      continue;
    }

    if (existingLine.startsWith(datePrefix)) {
      if (!inserted) {
        nextLines.push(line);
        inserted = true;
      }
      continue;
    }

    nextLines.push(existingLine);
  }

  if (!inserted) {
    nextLines.push(line);
  }

  await writeTextAtomically(filePath, `${nextLines.join("\n")}\n`);
}

async function closeDay(config) {
  const memoryText = await fs.readFile(config.memoryPath, "utf8");
  const lines = memoryText.split(/\r?\n/);
  const sessionValue = normalizeTurkishAscii(getFieldValueOrFallback(lines, "session_durumu", "idle")) || "idle";
  const todayIso = getAcademicDayInTimezone(config.timezone);
  const nowTime = getTimeInTimezone(config.timezone);
  const bridgePath = path.join(config.workspaceDir, "bridge", "FORCER_DAILY_BRIDGE.md");

  if (sessionValue === "day_closed") {
    return {
      handled: true,
      text: "Gun zaten kapali.",
    };
  }

  if (sessionValue === "in_session" || sessionValue === "on_break" || sessionValue === "hgb" || sessionValue === "ara") {
    const activeCourse = getFieldValueOrFallback(lines, "aktif_oturum_ders", "-");
    const activeSessionStart = getFieldValueOrFallback(lines, "aktif_oturum_baslangic", "-");
    const breakStart = getFieldValueOrFallback(lines, "mola_baslangic", "-");
    const activeMinutes = parseIntegerFieldOrFallback(
      getFieldValueOrFallback(lines, "bugun_aktif_sure", "0"),
      0,
    );
    const todayLessons = getFieldValueOrFallback(lines, "bugun_aktif_dersler", "-");
    const weekActive = parseIntegerFieldOrFallback(
      getFieldValueOrFallback(lines, "bu_hafta_sure", "0"),
      0,
    );
    const weeklyGoal = parseIntegerFieldOrFallback(
      getFieldValueOrFallback(lines, "haftalik_hedef", "0"),
      0,
    );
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
      `- Haftalik: ${weekActive} / ${weeklyGoal} dk`,
      `- Guncelleme: ${nowTime}`,
      "- Not: C-LOPAI GUNU_BITIR denedi ama Forcer aktif oturum nedeniyle gunu kapatmadi.",
    ].join("\n");

    try {
      await writeTextAtomically(bridgePath, blockedBridgeText);
    } catch (error) {
      console.error("[forcer-router] close blocked bridge write failed", error);
      return {
        handled: true,
        text: "Gun kapatilamadi. Kisa bir sure sonra tekrar dene.",
      };
    }

    return {
      handled: true,
      text: "Once oturumu bitir veya devam et, sonra gunu kapat.",
    };
  }

  if (sessionValue !== "idle") {
    return {
      handled: true,
      text: "Gun kapatilamadi. Kisa bir sure sonra tekrar dene.",
    };
  }

  const todayStart = getFieldValueOrFallback(lines, "bugun_baslangic_saati", "-");
  const activeMinutes = parseIntegerFieldOrFallback(
    getFieldValueOrFallback(lines, "bugun_aktif_sure", "0"),
    0,
  );
  const breakCount = parseIntegerFieldOrFallback(
    getFieldValueOrFallback(lines, "bugun_mola_sayisi", "0"),
    0,
  );
  const totalBreakMinutes = parseIntegerFieldOrFallback(
    getFieldValueOrFallback(lines, "bugun_toplam_mola_sure", "0"),
    0,
  );
  const todayLessons = getFieldValueOrFallback(lines, "bugun_aktif_dersler", "-");
  const passiveActivities = getFieldValueOrFallback(lines, "bugun_pasif_aktiviteler", "-");
  const weekActive = parseIntegerFieldOrFallback(
    getFieldValueOrFallback(lines, "bu_hafta_sure", "0"),
    0,
  );
  const weeklyGoal = parseIntegerFieldOrFallback(
    getFieldValueOrFallback(lines, "haftalik_hedef", "-"),
    -1,
  );
  const energyMode = getFieldValueOrFallback(lines, "enerji_modu", "-");
  const currentStreak = parseIntegerFieldOrFallback(
    getFieldValueOrFallback(lines, "mevcut_streak", "0"),
    0,
  );
  const longestStreak = parseIntegerFieldOrFallback(
    getFieldValueOrFallback(lines, "en_uzun_streak", "0"),
    0,
  );
  const lastStudyDate = getFieldValueOrFallback(lines, "son_calisma_tarihi", "-");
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
  const dailyReportPath = path.join(config.workspaceDir, "reports", "daily", `${todayIso}.md`);
  const weekBufferPath = path.join(config.workspaceDir, "WEEK_BUFFER");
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

  void todayStart;

  await writeTextAtomically(dailyReportPath, dailyReportText);
  await writeTextAtomically(bridgePath, bridgeText);
  await upsertWeekBufferLine(weekBufferPath, todayIso, weekBufferLine);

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

  const updatedText = lines.join("\n");
  await writeMemoryAtomically(config.memoryPath, updatedText);

  const verifiedText = await fs.readFile(config.memoryPath, "utf8");
  const verifiedLines = verifiedText.split(/\r?\n/);

  if (
    !verifyFieldValue(verifiedLines, "session_durumu", "day_closed") ||
    !verifyFieldValue(verifiedLines, "aktif_oturum_ders", "-") ||
    !verifyFieldValue(verifiedLines, "aktif_oturum_baslangic", "-") ||
    !verifyFieldValue(verifiedLines, "mola_baslangic", "-") ||
    !verifyFieldValue(verifiedLines, "bugun_odak_yuzdesi", String(focusPercent)) ||
    !verifyFieldValue(verifiedLines, "session_ozeti", sessionSummary) ||
    !verifyFieldValue(verifiedLines, "mevcut_streak", String(streakValues.currentStreak)) ||
    !verifyFieldValue(verifiedLines, "en_uzun_streak", String(streakValues.longestStreak)) ||
    !verifyFieldValue(verifiedLines, "bugun_baslangic_saati", "-") ||
    !verifyFieldValue(verifiedLines, "bugun_aktif_sure", "0") ||
    !verifyFieldValue(verifiedLines, "bugun_mola_sayisi", "0") ||
    !verifyFieldValue(verifiedLines, "bugun_toplam_mola_sure", "0") ||
    !verifyFieldValue(verifiedLines, "bugun_aktif_dersler", "-") ||
    !verifyFieldValue(verifiedLines, "bugun_pasif_aktiviteler", "-") ||
    !verifyFieldValue(verifiedLines, "tamamlanan_p1", "-") ||
    !verifyFieldValue(verifiedLines, "kalan_p1", "-") ||
    !verifyFieldValue(verifiedLines, "gorev_sirasi", "-") ||
    !verifyFieldValue(verifiedLines, "enerji_modu", "normal") ||
    !verifyFieldValue(verifiedLines, "son_mikro_skor", "-") ||
    !verifyFieldValue(verifiedLines, "bugun_notu", "-") ||
    !verifyFieldValue(verifiedLines, "sebep_etiketi", "-") ||
    !verifyFieldValue(verifiedLines, "sebep_notu", "-") ||
    !verifyFieldValue(verifiedLines, "yarin_plan", "-")
  ) {
    throw new Error("memory verification failed");
  }

  if (activeMinutes > 0 && !verifyFieldValue(verifiedLines, "son_calisma_tarihi", streakValues.lastStudyDate)) {
    throw new Error("memory verification failed");
  }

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

async function startSession(config, rawCourse) {
  if (!rawCourse) {
    return {
      handled: true,
      text: "Ders adini anlayamadim. Ornek: basladim Ornek Ders.",
    };
  }

  const memoryText = await fs.readFile(config.memoryPath, "utf8");
  const courseMap = extractCourseMap(memoryText);
  const canonicalCourse = resolveCourseName(rawCourse, courseMap);

  if (!canonicalCourse) {
    return {
      handled: true,
      text: "Bu ders tanimli degil. Kisa ders adini tekrar yaz.",
    };
  }

  const lines = memoryText.split(/\r?\n/);
  const sessionIndex = findUniqueLine(lines, "session_durumu");
  const bugunBaslangicIndex = findUniqueLine(lines, "bugun_baslangic_saati");
  findUniqueLine(lines, "bugun_odak_yuzdesi");
  const currentSession = getFieldValue(lines[sessionIndex], "session_durumu");
  const normalizedCurrentSession = normalizeTurkishAscii(currentSession);

  if (hasOpenSession(currentSession)) {
    return {
      handled: true,
      text: "Zaten acik bir oturum var. Once bitir veya devam komutunu kullan.",
    };
  }

  const nowTime = getTimeInTimezone(config.timezone);
  const currentBugunBaslangic = getFieldValue(lines[bugunBaslangicIndex], "bugun_baslangic_saati");

  setFieldValue(lines, "session_durumu", "in_session");
  setFieldValue(lines, "aktif_oturum_ders", canonicalCourse);
  setFieldValue(lines, "aktif_oturum_baslangic", nowTime);

  if (normalizedCurrentSession === "day_closed") {
    setFieldValue(lines, "bugun_odak_yuzdesi", "-");
  }

  if (currentBugunBaslangic === "-") {
    setFieldValue(lines, "bugun_baslangic_saati", nowTime);
  }

  const updatedText = lines.join("\n");
  await writeMemoryAtomically(config.memoryPath, updatedText);

  const verifiedText = await fs.readFile(config.memoryPath, "utf8");
  const verifiedLines = verifiedText.split(/\r?\n/);
  const expectedBugunBaslangic = currentBugunBaslangic === "-" ? nowTime : currentBugunBaslangic;
  const expectedFocusSnapshot = normalizedCurrentSession === "day_closed" ? "-" : null;

  if (
    !verifyFieldValue(verifiedLines, "session_durumu", "in_session") ||
    !verifyFieldValue(verifiedLines, "aktif_oturum_ders", canonicalCourse) ||
    !verifyFieldValue(verifiedLines, "aktif_oturum_baslangic", nowTime) ||
    !verifyFieldValue(verifiedLines, "bugun_baslangic_saati", expectedBugunBaslangic)
  ) {
    throw new Error("memory verification failed");
  }

  if (
    expectedFocusSnapshot !== null &&
    !verifyFieldValue(verifiedLines, "bugun_odak_yuzdesi", expectedFocusSnapshot)
  ) {
    throw new Error("memory verification failed");
  }

  return {
    handled: true,
    text: `Basladik. ${canonicalCourse} oturumu acildi.`,
  };
}

async function endSession(config) {
  const memoryText = await fs.readFile(config.memoryPath, "utf8");
  const lines = memoryText.split(/\r?\n/);
  const sessionIndex = findUniqueLine(lines, "session_durumu");
  const dersIndex = findUniqueLine(lines, "aktif_oturum_ders");
  const baslangicIndex = findUniqueLine(lines, "aktif_oturum_baslangic");
  const bugunSureIndex = findUniqueLine(lines, "bugun_aktif_sure");
  const haftaSureIndex = findUniqueLine(lines, "bu_hafta_sure");
  const bugunDerslerIndex = findUniqueLine(lines, "bugun_aktif_dersler");
  findUniqueLine(lines, "mola_baslangic");

  const sessionValue = getFieldValue(lines[sessionIndex], "session_durumu");
  const normalizedSession = normalizeTurkishAscii(sessionValue);

  if (normalizedSession === "idle" || normalizedSession === "day_closed") {
    return {
      handled: true,
      text: "Acik oturum yok. Once basladim <ders> yaz.",
    };
  }

  if (normalizedSession !== "in_session") {
    return {
      handled: true,
      text: "Oturum ara/mola durumunda. Once devam yaz, sonra bitir.",
    };
  }

  const activeCourse = getFieldValue(lines[dersIndex], "aktif_oturum_ders");
  const activeStart = getFieldValue(lines[baslangicIndex], "aktif_oturum_baslangic");

  if (activeCourse === "-" || activeStart === "-") {
    return {
      handled: true,
      text: "Oturum kapatilamadi. Kisa bir sure sonra tekrar dene.",
    };
  }

  const nowTime = getTimeInTimezone(config.timezone);
  const todayIsoDate = getDateInTimezone(config.timezone);
  const blockMinutes = computeSessionMinutes(activeStart, nowTime);
  const currentTodayMinutes = parseIntegerField(
    getFieldValue(lines[bugunSureIndex], "bugun_aktif_sure"),
    "bugun_aktif_sure",
  );
  const currentWeekMinutes = parseIntegerField(
    getFieldValue(lines[haftaSureIndex], "bu_hafta_sure"),
    "bu_hafta_sure",
  );
  const currentTodayLessons = getFieldValue(lines[bugunDerslerIndex], "bugun_aktif_dersler");
  const updatedTodayMinutes = currentTodayMinutes + blockMinutes;
  const updatedWeekMinutes = currentWeekMinutes + blockMinutes;
  const lessonEntry = `${activeCourse} (${blockMinutes} dk)`;
  const updatedTodayLessons =
    currentTodayLessons === "-" ? lessonEntry : `${currentTodayLessons}, ${lessonEntry}`;
  const courseLineIndex = findUniqueCourseLine(lines, activeCourse);

  setFieldValue(lines, "session_durumu", "idle");
  setFieldValue(lines, "aktif_oturum_ders", "-");
  setFieldValue(lines, "aktif_oturum_baslangic", "-");
  setFieldValue(lines, "mola_baslangic", "-");
  setFieldValue(lines, "bugun_aktif_sure", String(updatedTodayMinutes));
  setFieldValue(lines, "bu_hafta_sure", String(updatedWeekMinutes));
  setFieldValue(lines, "bugun_aktif_dersler", updatedTodayLessons);
  lines[courseLineIndex] = `- ${activeCourse}: son_calisma=${todayIsoDate}`;

  const updatedText = lines.join("\n");
  await writeMemoryAtomically(config.memoryPath, updatedText);

  const verifiedText = await fs.readFile(config.memoryPath, "utf8");
  const verifiedLines = verifiedText.split(/\r?\n/);
  const verifiedCourseLineIndex = findUniqueCourseLine(verifiedLines, activeCourse);

  if (
    !verifyFieldValue(verifiedLines, "session_durumu", "idle") ||
    !verifyFieldValue(verifiedLines, "aktif_oturum_ders", "-") ||
    !verifyFieldValue(verifiedLines, "aktif_oturum_baslangic", "-") ||
    !verifyFieldValue(verifiedLines, "mola_baslangic", "-") ||
    !verifyFieldValue(verifiedLines, "bugun_aktif_sure", String(updatedTodayMinutes)) ||
    !verifyFieldValue(verifiedLines, "bu_hafta_sure", String(updatedWeekMinutes)) ||
    !verifyFieldValue(verifiedLines, "bugun_aktif_dersler", updatedTodayLessons) ||
    verifiedLines[verifiedCourseLineIndex] !== `- ${activeCourse}: son_calisma=${todayIsoDate}`
  ) {
    throw new Error("memory verification failed");
  }

  return {
    handled: true,
    text: `Bitirdik. ${activeCourse}: ${blockMinutes} dk eklendi. Bugun toplam: ${updatedTodayMinutes} dk.`,
  };
}

async function startBreak(config) {
  const memoryText = await fs.readFile(config.memoryPath, "utf8");
  const lines = memoryText.split(/\r?\n/);
  const sessionIndex = findUniqueLine(lines, "session_durumu");
  const dersIndex = findUniqueLine(lines, "aktif_oturum_ders");
  const baslangicIndex = findUniqueLine(lines, "aktif_oturum_baslangic");
  const bugunSureIndex = findUniqueLine(lines, "bugun_aktif_sure");
  const haftaSureIndex = findUniqueLine(lines, "bu_hafta_sure");
  const bugunMolaIndex = findUniqueLine(lines, "bugun_mola_sayisi");
  const molaIndex = findUniqueLine(lines, "mola_baslangic");
  const sessionValue = getFieldValue(lines[sessionIndex], "session_durumu");
  const normalizedSession = normalizeTurkishAscii(sessionValue);

  if (normalizedSession === "idle" || normalizedSession === "day_closed") {
    return {
      handled: true,
      text: "Acik oturum yok. Once basladim <ders> yaz.",
    };
  }

  if (normalizedSession === "on_break") {
    return {
      handled: true,
      text: "Zaten moladasin. Donunce devam yaz.",
    };
  }

  if (normalizedSession === "hgb" || normalizedSession === "ara") {
    return {
      handled: true,
      text: "Zaten ara durumundasin. Donunce devam yaz.",
    };
  }

  if (normalizedSession !== "in_session") {
    return {
      handled: true,
      text: "Mola baslatilamadi. Once aktif oturum gerekli.",
    };
  }

  const activeCourse = getFieldValue(lines[dersIndex], "aktif_oturum_ders");
  const activeStart = getFieldValue(lines[baslangicIndex], "aktif_oturum_baslangic");

  if (activeCourse === "-" || activeStart === "-") {
    return {
      handled: true,
      text: "Mola baslatilamadi. Kisa bir sure sonra tekrar dene.",
    };
  }

  const nowTime = getTimeInTimezone(config.timezone);
  const blockMinutes = computeSessionMinutes(activeStart, nowTime);
  const currentTodayMinutes = parseIntegerField(
    getFieldValue(lines[bugunSureIndex], "bugun_aktif_sure"),
    "bugun_aktif_sure",
  );
  const currentWeekMinutes = parseIntegerField(
    getFieldValue(lines[haftaSureIndex], "bu_hafta_sure"),
    "bu_hafta_sure",
  );
  const currentBreakCount = parseIntegerField(
    getFieldValue(lines[bugunMolaIndex], "bugun_mola_sayisi"),
    "bugun_mola_sayisi",
  );
  const updatedTodayMinutes = currentTodayMinutes + blockMinutes;
  const updatedWeekMinutes = currentWeekMinutes + blockMinutes;
  const updatedBreakCount = currentBreakCount + 1;

  setFieldValue(lines, "session_durumu", "on_break");
  setFieldValue(lines, "mola_baslangic", nowTime);
  setFieldValue(lines, "aktif_oturum_baslangic", "-");
  setFieldValue(lines, "bugun_aktif_sure", String(updatedTodayMinutes));
  setFieldValue(lines, "bu_hafta_sure", String(updatedWeekMinutes));
  setFieldValue(lines, "bugun_mola_sayisi", String(updatedBreakCount));

  const updatedText = lines.join("\n");
  await writeMemoryAtomically(config.memoryPath, updatedText);

  const verifiedText = await fs.readFile(config.memoryPath, "utf8");
  const verifiedLines = verifiedText.split(/\r?\n/);

  if (
    !verifyFieldValue(verifiedLines, "session_durumu", "on_break") ||
    !verifyFieldValue(verifiedLines, "mola_baslangic", nowTime) ||
    !verifyFieldValue(verifiedLines, "aktif_oturum_baslangic", "-") ||
    !verifyFieldValue(verifiedLines, "bugun_aktif_sure", String(updatedTodayMinutes)) ||
    !verifyFieldValue(verifiedLines, "bu_hafta_sure", String(updatedWeekMinutes)) ||
    !verifyFieldValue(verifiedLines, "bugun_mola_sayisi", String(updatedBreakCount)) ||
    !verifyFieldValue(verifiedLines, "aktif_oturum_ders", activeCourse)
  ) {
    throw new Error("memory verification failed");
  }

  return {
    handled: true,
    text: `Molaya gectik. ${activeCourse}: ${blockMinutes} dk eklendi.`,
  };
}

async function startAwayState(config, targetState) {
  const memoryText = await fs.readFile(config.memoryPath, "utf8");
  const lines = memoryText.split(/\r?\n/);
  const sessionIndex = findUniqueLine(lines, "session_durumu");
  const dersIndex = findUniqueLine(lines, "aktif_oturum_ders");
  const baslangicIndex = findUniqueLine(lines, "aktif_oturum_baslangic");
  const bugunSureIndex = findUniqueLine(lines, "bugun_aktif_sure");
  const haftaSureIndex = findUniqueLine(lines, "bu_hafta_sure");
  const molaIndex = findUniqueLine(lines, "mola_baslangic");
  const sessionValue = getFieldValue(lines[sessionIndex], "session_durumu");
  const normalizedSession = normalizeTurkishAscii(sessionValue);

  if (normalizedSession === "idle" || normalizedSession === "day_closed") {
    return {
      handled: true,
      text: "Acik oturum yok. Once basladim <ders> yaz.",
    };
  }

  if (normalizedSession === "on_break") {
    return {
      handled: true,
      text: "Zaten moladasin. Donunce devam yaz.",
    };
  }

  if (normalizedSession === "hgb") {
    return {
      handled: true,
      text: "Zaten hgb durumundasin. Donunce devam yaz.",
    };
  }

  if (normalizedSession === "ara") {
    return {
      handled: true,
      text: "Zaten ara durumundasin. Donunce devam yaz.",
    };
  }

  if (normalizedSession !== "in_session") {
    return {
      handled: true,
      text: "Ara baslatilamadi. Once aktif oturum gerekli.",
    };
  }

  const activeCourse = getFieldValue(lines[dersIndex], "aktif_oturum_ders");
  const activeStart = getFieldValue(lines[baslangicIndex], "aktif_oturum_baslangic");

  if (activeCourse === "-" || activeStart === "-") {
    return {
      handled: true,
      text: "Ara baslatilamadi. Kisa bir sure sonra tekrar dene.",
    };
  }

  const nowTime = getTimeInTimezone(config.timezone);
  const blockMinutes = computeSessionMinutes(activeStart, nowTime);
  const currentTodayMinutes = parseIntegerField(
    getFieldValue(lines[bugunSureIndex], "bugun_aktif_sure"),
    "bugun_aktif_sure",
  );
  const currentWeekMinutes = parseIntegerField(
    getFieldValue(lines[haftaSureIndex], "bu_hafta_sure"),
    "bu_hafta_sure",
  );
  const updatedTodayMinutes = currentTodayMinutes + blockMinutes;
  const updatedWeekMinutes = currentWeekMinutes + blockMinutes;

  setFieldValue(lines, "session_durumu", targetState);
  setFieldValue(lines, "mola_baslangic", nowTime);
  setFieldValue(lines, "aktif_oturum_baslangic", "-");
  setFieldValue(lines, "bugun_aktif_sure", String(updatedTodayMinutes));
  setFieldValue(lines, "bu_hafta_sure", String(updatedWeekMinutes));

  const updatedText = lines.join("\n");
  await writeMemoryAtomically(config.memoryPath, updatedText);

  const verifiedText = await fs.readFile(config.memoryPath, "utf8");
  const verifiedLines = verifiedText.split(/\r?\n/);

  if (
    !verifyFieldValue(verifiedLines, "session_durumu", targetState) ||
    !verifyFieldValue(verifiedLines, "mola_baslangic", nowTime) ||
    !verifyFieldValue(verifiedLines, "aktif_oturum_baslangic", "-") ||
    !verifyFieldValue(verifiedLines, "bugun_aktif_sure", String(updatedTodayMinutes)) ||
    !verifyFieldValue(verifiedLines, "bu_hafta_sure", String(updatedWeekMinutes)) ||
    !verifyFieldValue(verifiedLines, "aktif_oturum_ders", activeCourse)
  ) {
    throw new Error("memory verification failed");
  }

  if (targetState === "hgb") {
    return {
      handled: true,
      text: `HGB kaydedildi. ${activeCourse}: ${blockMinutes} dk eklendi. Donunce devam yaz.`,
    };
  }

  return {
    handled: true,
    text: `Ara kaydedildi. ${activeCourse}: ${blockMinutes} dk eklendi. Donunce devam yaz.`,
  };
}

async function resumeSession(config) {
  const memoryText = await fs.readFile(config.memoryPath, "utf8");
  const lines = memoryText.split(/\r?\n/);
  const sessionIndex = findUniqueLine(lines, "session_durumu");
  const molaIndex = findUniqueLine(lines, "mola_baslangic");
  const dersIndex = findUniqueLine(lines, "aktif_oturum_ders");
  const baslangicIndex = findUniqueLine(lines, "aktif_oturum_baslangic");
  const toplamMolaIndex = findUniqueLine(lines, "bugun_toplam_mola_sure");
  const sessionValue = getFieldValue(lines[sessionIndex], "session_durumu");
  const normalizedSession = normalizeTurkishAscii(sessionValue);

  if (normalizedSession === "idle" || normalizedSession === "day_closed") {
    return {
      handled: true,
      text: "Acik mola yok. Once basladim <ders> yaz.",
    };
  }

  if (normalizedSession === "in_session") {
    return {
      handled: true,
      text: "Zaten aktif oturumdasin.",
    };
  }

  const breakStart = getFieldValue(lines[molaIndex], "mola_baslangic");
  const activeCourse = getFieldValue(lines[dersIndex], "aktif_oturum_ders");

  if (breakStart === "-" || activeCourse === "-") {
    return {
      handled: true,
      text: "Devam baslatilamadi. Kisa bir sure sonra tekrar dene.",
    };
  }

  const nowTime = getTimeInTimezone(config.timezone);
  const breakMinutes = computeSessionMinutes(breakStart, nowTime);
  const currentBreakTotal = parseIntegerField(
    getFieldValue(lines[toplamMolaIndex], "bugun_toplam_mola_sure"),
    "bugun_toplam_mola_sure",
  );
  const shouldAddBreakMinutes = normalizedSession === "on_break";
  const updatedBreakTotal = shouldAddBreakMinutes
    ? currentBreakTotal + breakMinutes
    : currentBreakTotal;

  setFieldValue(lines, "session_durumu", "in_session");
  setFieldValue(lines, "aktif_oturum_baslangic", nowTime);
  setFieldValue(lines, "mola_baslangic", "-");

  if (shouldAddBreakMinutes) {
    setFieldValue(lines, "bugun_toplam_mola_sure", String(updatedBreakTotal));
  }

  const updatedText = lines.join("\n");
  await writeMemoryAtomically(config.memoryPath, updatedText);

  const verifiedText = await fs.readFile(config.memoryPath, "utf8");
  const verifiedLines = verifiedText.split(/\r?\n/);

  if (
    !verifyFieldValue(verifiedLines, "session_durumu", "in_session") ||
    !verifyFieldValue(verifiedLines, "aktif_oturum_baslangic", nowTime) ||
    !verifyFieldValue(verifiedLines, "mola_baslangic", "-") ||
    !verifyFieldValue(verifiedLines, "aktif_oturum_ders", activeCourse)
  ) {
    throw new Error("memory verification failed");
  }

  if (
    shouldAddBreakMinutes &&
    !verifyFieldValue(verifiedLines, "bugun_toplam_mola_sure", String(updatedBreakTotal))
  ) {
    throw new Error("memory verification failed");
  }

  if (shouldAddBreakMinutes) {
    return {
      handled: true,
      text: `Devam. Mola: ${breakMinutes} dk.`,
    };
  }

  return {
    handled: true,
    text: "Devam. Oturum tekrar aktif.",
  };
}

async function readStatus(config) {
  const memoryText = await fs.readFile(config.memoryPath, "utf8");
  const lines = memoryText.split(/\r?\n/);
  const sessionValue = normalizeTurkishAscii(getFieldValueOrFallback(lines, "session_durumu", "idle")) || "idle";
  const activeCourse = getFieldValueOrFallback(lines, "aktif_oturum_ders", "-");
  const activeStart = getFieldValueOrFallback(lines, "aktif_oturum_baslangic", "-");
  const breakStart = getFieldValueOrFallback(lines, "mola_baslangic", "-");
  const todayStart = getFieldValueOrFallback(lines, "bugun_baslangic_saati", "-");
  const todayActive = parseIntegerFieldOrFallback(
    getFieldValueOrFallback(lines, "bugun_aktif_sure", "0"),
    0,
  );
  const weekActive = parseIntegerFieldOrFallback(
    getFieldValueOrFallback(lines, "bu_hafta_sure", "0"),
    0,
  );
  const weeklyGoalRaw = getFieldValueOrFallback(lines, "haftalik_hedef", "-");
  const weeklyGoal = parseIntegerFieldOrFallback(weeklyGoalRaw, -1);
  const breakCount = parseIntegerFieldOrFallback(
    getFieldValueOrFallback(lines, "bugun_mola_sayisi", "0"),
    0,
  );
  const breakTotal = parseIntegerFieldOrFallback(
    getFieldValueOrFallback(lines, "bugun_toplam_mola_sure", "0"),
    0,
  );
  const todayLessonsRaw = getFieldValueOrFallback(lines, "bugun_aktif_dersler", "-");
  const todayLessons = todayLessonsRaw === "-" ? "henuz yok" : todayLessonsRaw;
  const passiveActivities = getFieldValueOrFallback(lines, "bugun_pasif_aktiviteler", "-");
  const energyMode = getFieldValueOrFallback(lines, "enerji_modu", "-");
  const weeklyLine =
    weeklyGoal >= 0
      ? `Haftalik: ${weekActive} / ${weeklyGoal} dk`
      : `Haftalik: ${weekActive} dk`;

  void todayStart;
  void passiveActivities;
  void energyMode;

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
      "Session: idle",
      `Bugun aktif: ${todayActive} dk`,
      `Mola: ${breakCount} kez / ${breakTotal} dk`,
      `Dersler: ${todayLessons}`,
      weeklyLine,
    ].join("\n"),
  };
}

async function readShortReport(config) {
  const memoryText = await fs.readFile(config.memoryPath, "utf8");
  const lines = memoryText.split(/\r?\n/);
  const activeMinutes = parseIntegerFieldOrFallback(
    getFieldValueOrFallback(lines, "bugun_aktif_sure", "0"),
    0,
  );
  const breakCount = parseIntegerFieldOrFallback(
    getFieldValueOrFallback(lines, "bugun_mola_sayisi", "0"),
    0,
  );
  const totalBreakMinutes = parseIntegerFieldOrFallback(
    getFieldValueOrFallback(lines, "bugun_toplam_mola_sure", "0"),
    0,
  );
  const todayLessonsRaw = getFieldValueOrFallback(lines, "bugun_aktif_dersler", "-");
  const todayLessons = todayLessonsRaw === "-" ? "henuz yok" : todayLessonsRaw;
  const passiveActivities = getFieldValueOrFallback(lines, "bugun_pasif_aktiviteler", "-");
  const weekActive = parseIntegerFieldOrFallback(
    getFieldValueOrFallback(lines, "bu_hafta_sure", "0"),
    0,
  );
  const weeklyGoalRaw = getFieldValueOrFallback(lines, "haftalik_hedef", "-");
  const weeklyGoal = parseIntegerFieldOrFallback(weeklyGoalRaw, -1);
  const energyMode = getFieldValueOrFallback(lines, "enerji_modu", "-");
  const sessionValue = getFieldValueOrFallback(lines, "session_durumu", "-");
  const todayStart = getFieldValueOrFallback(lines, "bugun_baslangic_saati", "-");
  const focusPercent = computeFocusPercent(activeMinutes, breakCount, totalBreakMinutes);
  const focusComment = getFocusComment(focusPercent);
  const volumeComment = getVolumeComment(activeMinutes);
  const weeklyLine =
    weeklyGoal >= 0
      ? `Haftalik: ${weekActive} / ${weeklyGoal} dk`
      : `Haftalik: ${weekActive} dk`;
  const linesOut = [
    "Kisa rapor:",
    `Aktif sure: ${activeMinutes} dk`,
    `Odak: %${focusPercent} - ${focusComment}`,
    `Mola: ${breakCount} kez / ${totalBreakMinutes} dk`,
    `Dersler: ${todayLessons}`,
    weeklyLine,
    `Yorum: ${volumeComment}`,
  ];

  void energyMode;
  void sessionValue;
  void todayStart;

  if (passiveActivities !== "-") {
    linesOut.splice(5, 0, `Pasif: ${passiveActivities}`);
  }

  return {
    handled: true,
    text: linesOut.join("\n"),
  };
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

    api.on(
      "before_dispatch",
      async (event, ctx) => {
        const routedEvent = buildRoutedEvent(event, ctx);

        if (!isForcerInbound(routedEvent, config)) {
          return { handled: false };
        }

        const original = asText(routedEvent.bodyForAgent).trim();

        if (!original) {
          return { handled: false };
        }

        const command = parseStartCommand(original);

        if (command) {
          try {
            return await startSession(config, command.rawCourse);
          } catch (error) {
            api.logger?.warn?.(`forcer-router: session start failed: ${String(error)}`);
            return {
              handled: true,
              text: "Oturum acilamadi. Kisa bir sure sonra tekrar dene.",
            };
          }
        }

        const endCommand = parseEndCommand(original);

        if (endCommand) {
          try {
            return await endSession(config);
          } catch (error) {
            console.error("forcer-router: session end failed", error);
            return {
              handled: true,
              text: "Oturum kapatilamadi. Kisa bir sure sonra tekrar dene.",
            };
          }
        }

        const breakCommand = parseBreakCommand(original);

        if (breakCommand) {
          try {
            return await startBreak(config);
          } catch (error) {
            console.error("forcer-router: break start failed", error);
            return {
              handled: true,
              text: "Mola baslatilamadi. Kisa bir sure sonra tekrar dene.",
            };
          }
        }

        const resumeCommand = parseResumeCommand(original);

        if (resumeCommand) {
          try {
            return await resumeSession(config);
          } catch (error) {
            console.error("forcer-router: session resume failed", error);
            return {
              handled: true,
              text: "Devam baslatilamadi. Kisa bir sure sonra tekrar dene.",
            };
          }
        }

        const hgbCommand = parseHgbCommand(original);

        if (hgbCommand) {
          try {
            return await startAwayState(config, "hgb");
          } catch (error) {
            console.error("forcer-router: hgb start failed", error);
            return {
              handled: true,
              text: "Ara baslatilamadi. Kisa bir sure sonra tekrar dene.",
            };
          }
        }

        const araCommand = parseAraCommand(original);

        if (araCommand) {
          try {
            return await startAwayState(config, "ara");
          } catch (error) {
            console.error("forcer-router: ara start failed", error);
            return {
              handled: true,
              text: "Ara baslatilamadi. Kisa bir sure sonra tekrar dene.",
            };
          }
        }

        const statusCommand = parseStatusCommand(original);

        if (statusCommand) {
          try {
            return await readStatus(config);
          } catch (error) {
            console.error("forcer-router: status read failed", error);
            return {
              handled: true,
              text: "Durum okunamadi. Kisa bir sure sonra tekrar dene.",
            };
          }
        }

        const shortReportCommand = parseShortReportCommand(original);

        if (shortReportCommand) {
          try {
            return await readShortReport(config);
          } catch (error) {
            console.error("forcer-router: short report read failed", error);
            return {
              handled: true,
              text: "Kisa rapor okunamadi. Kisa bir sure sonra tekrar dene.",
            };
          }
        }

        const dayCloseCommand = parseDayCloseCommand(original);

        if (dayCloseCommand) {
          try {
            return await closeDay(config);
          } catch (error) {
            console.error("forcer-router: day close failed", error);
            return {
              handled: true,
              text: "Gun kapatilamadi. Kisa bir sure sonra tekrar dene.",
            };
          }
        }

        return { handled: false };
      },
      { priority: 1000, timeoutMs: 15000 },
    );
  },
});
