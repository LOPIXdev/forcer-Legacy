const nextAction = {
  idle: "Bir ders seç. “başladım <ders>” ile ilk bloğu aç.",
  in_session: "Önündeki tek alt başlığa devam et.",
  on_break: "Masaya dönünce “devam” yaz.",
  hgb: "Kısa ara bitince “devam” yaz.",
  ara: "Döndüğünde “devam” yaz.",
  day_closed: "Yeni akademik güne kadar dinlen.",
};

const help = [
  "başladım <ders> · mola · devam · hgb · ara · bitir",
  "durum · kısa rapor · rapor · plan · günü bitirdim",
  "Örnek dersler: Ornek Ders, Mantık.",
].join("\n");

export function createCoach(engine) {
  return async function respond(input) {
    const command = input.trim().toLocaleLowerCase("tr-TR");
    if (command === "yardım" || command === "yardim") return { text: help };
    if (command === "plan") {
      try {
        const state = await engine.getSessionState();
        return { text: "İlk hamle: " + nextAction[state] };
      } catch {
        return { text: "Durum okunamadı. Kısa bir süre sonra tekrar dene.", failed: true };
      }
    }
    const result = await engine.dispatch(command === "rapor" ? "kısa rapor" : input, { includeState: true });
    if (!result.handled) return { text: "Komut tanınmadı. “yardım” yaz." };
    if (command === "rapor" && !result.failed) {
      return { ...result, text: result.text + "\nİlk hamle: " + nextAction[result.state] };
    }
    return result;
  };
}
