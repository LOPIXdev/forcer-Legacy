<p align="center">
  <img src="https://github.com/user-attachments/assets/22123d94-4b97-4dfe-8895-3311bf726c16" width="120" alt="FORCER Logo" />
</p>

<h1 align="center">FORCER — From My First AI Agent to a Physical Study-Control System</h1>

<p align="center">
  <strong><em>"A button press is not a state transition until the system can prove it."</em></strong>
</p>

<p align="center">
  <sub>Historical AI &amp; ESP32 Prototype (March–May 2026) · Recovered Offline Engine (Nov–Dec 2026)</sub>
</p>

---

FORCER started as my first major personal AI-agent project: a low-friction academic study tracker designed so starting a subject, taking a break, returning, and closing a day required less effort than the work itself. Extending it from a prompt-driven Telegram bot to a **real ESP32 desk prototype** exposed a core systems lesson—**an AI-generated reply, a successful HTTP request, and a committed state transition are three different things.**

What began as mutable Markdown memory and LLM-chosen shell edits evolved through a hybrid V3 pre-dispatch router and was later recovered as a self-contained **Node.js** study-session engine with deterministic replay, guarded state transitions, and a confirmed-state ESP32 simulator.

<p align="center">
  <img src="https://github.com/user-attachments/assets/21840970-0fb1-48ed-9277-12ba2bd09f3e" width="420" alt="Historical FORCER breadboard with ESP32, LEDs, and NeoPixel ring" />
</p>

https://github.com/user-attachments/assets/c8b0a976-eaf7-4a68-b0ca-7b8ed51c92ca
<p align="center">
  <sub><em>Historical physical prototype (March 2026) — ESP32 breadboard with tactile buttons, discrete status LEDs, and an 8-pixel WS2812B NeoPixel ring.</em></sub>
</p>

---

## 1. The Early Lab: Why Prompts Failed at Time Accounting (V0.1 – V1.2)

Instead of a static to-do list, FORCER modeled the rhythm of a study day (`başladım → mola / hgb / ara → devam → bitir → günü bitirdim`) and fed daily records into a **Notion → Google Sheets → Looker Studio** reporting chain.

In early versions, the LLM owned both coaching and state mutations (`MEMORY.md`). Real daily use quickly exposed where probabilistic execution breaks down:

* **Lost Active Blocks:** Across multiple interruptions, ambiguous session boundaries caused active study blocks to be miscounted or dropped—proving that time tracking needed explicit transition accounting rather than prose memory.
* **Break Semantics:** Treating a quick mandatory interruption (`hgb`) or a long unavoidable pause (`ara`) the same as a discretionary break (`mola`) distorted the daily focus heuristic and made hardware status feedback ambiguous.
* **Schema Drift Across Consumers:** Text-formatted durations broke downstream numeric fields, and chat summaries diverged from Notion/dashboard values.

<p align="center">
  <img src="https://github.com/user-attachments/assets/832d2741-303e-40de-b088-dd6384c02a5f" width="360" alt="Historical FORCER Notion daily and weekly study database" />
  <img src="https://github.com/user-attachments/assets/262927fd-9290-4551-b279-2f0ee857774d" width="240" alt="Historical FORCER Looker Studio analytics dashboard" />
</p>
<p align="center">
  <sub><em>Historical V1 reporting pipeline (March 2026) — Notion study tables and Looker Studio KPI dashboard. Early schema/formula drift made the need for a single deterministic source of truth obvious.</em></sub>
</p>

---

## 2. Bringing the System to the Desk (ESP32 / MicroPython Prototype)

To avoid opening a phone during study blocks, I designed a physical desk controller—first laid out in **Wokwi**, then wired on a real breadboard with an **ESP32 (MicroPython)**, four tactile buttons (`mola`, `devam`, `bitir`, `hgb`), discrete status LEDs, an 8-LED **WS2812B NeoPixel ring**, a buzzer, and a **DFPlayer** audio module communicating with a VPS via a Flask/Telethon bridge. I also explored a parametric enclosure design in OpenSCAD.

<p align="center">
  <img src="https://github.com/user-attachments/assets/5502abc4-287c-45b5-99a5-0e9d447c1436" width="560" alt="Historical Wokwi ESP32 simulation layout and MicroPython draft" />
</p>
<p align="center">
  <sub><em>Early Wokwi simulation layout (March 2026) used before moving to the physical breadboard.</em></sub>
</p>

Working with real hardware turned abstract backend bugs into visible desk failures:

* **Physical vs. Software Isolation:** Debugging required separating breadboard power-rail errors, mechanical switch bounce, UART audio regressions, and network timeouts from application logic.
* **Transport ≠ Domain Acceptance:** In the historical firmware, an HTTP response without an exception triggered a success beep and optimistic LED update—even if the backend rejected or failed to persist the state change.
* **Academic Mentor Feedback:** Discussing the prototype with an academic mentor challenged the friction of repeated manual logging, highlighted the value of more concrete signals, and reinforced a practical priority: *building a study tool should not consume the study time it was meant to protect.*

---

## 3. The Architectural Turning Point (V2 → V3 → Offline Recovery)

Early attempts to fix V2 by adding a Bash helper (`forcer_state.sh`) or a Flask `/state` endpoint failed to solve the root problem because **the LLM still decided whether to call them**, and parallel edits created race conditions.

In **V3 (May 2026)**—applying the `before_dispatch` pattern learned from MINDER—I split the system into two explicit layers:

* **Deterministic Core (`forcer-router`):** Intercepts recognized Turkish commands before model dispatch, normalizes casing/diacritics, enforces state guards, computes durations and the focus heuristic, and writes daily reports, `WEEK_BUFFER` (date-keyed upsert), and the `FORCER_DAILY_BRIDGE.md` signal for C-LOPAI.
* **Coaching Layer:** Reserved strictly for interpretation, commentary, and proposing a single realistic next step without mutating state.

### Core Command Contract

| Command | Behavior |
| :--- | :--- |
| `başladım <course>` | Starts a study session (rejects if another session is already open) |
| `mola` | Closes the active block and starts a counted break |
| `hgb` / `ara` | Pauses active time for short/long mandatory interruptions without incrementing counted breaks |
| `devam` / `döndüm` | Closes the break/pause and starts a new active block |
| `bitir` / `bitti` | Ends the active session and reconciles course, daily, and weekly totals |
| `durum` / `kısa rapor` | Read-only state summary and deterministic daily stats |
| `GUNU_BITIR` | Closes the `05:00 Europe/Istanbul` academic day, writes reports/bridge, and sets `day_closed` |

> **`close_blocked` Safety Signal:** If a day-close request arrives while a session is still active, FORCER refuses to drop in-progress work and writes `close_blocked` (`active_session`) to the bridge artifact so the coordinator knows why closure did not occur.

### Architecture Comparison

```mermaid
flowchart TD
  subgraph Historical["Historical V3 Hybrid Track (May 2026)"]
    T1[Telegram] --> H1[before_dispatch Router]
    H1 -->|Recognized command| D1[Deterministic State & Reports]
    H1 -->|Open-ended query| L1[LLM Coaching Layer]
    E1[ESP32 V2] -.-> B1[Legacy Flask / Telethon Bridge]
  end

  subgraph Recovered["Recovered Offline Engine (Nov–Dec 2026)"]
    CLI[Turkish CLI] --> ENG[Shared V3-Derived Engine + Workspace Lock]
    SIM[Simulated ESP32 Events] --> ENG
    ENG --> ART[Consistent Memory + Daily Report + WEEK_BUFFER + Bridge]
    ENG --> CUE[Confirmed-State LED / NeoPixel / Audio Labels]
  end
```

A later static source audit of the May V3 checkpoint uncovered remaining debt: per-course totals could diverge from daily totals, `day_closed` allowed same-day reopening, and multi-file closures lacked interruption recovery. In **November–December 2026**, I recovered the V3 domain logic as a single locked local engine (`engine.js` + `workspace-lock.js`) with same-day reopen guards, resumable close plans, and a confirmed-state ESP32 simulator.

---

## 4. Try the Offline Demonstrator

Requires **Node.js 24+**. No external LLM API, Notion account, or physical ESP32 is required for the default local workflow.

```bash
cd portfolio-release
node local-forcer.mjs replay
node local-forcer.mjs reset
node local-forcer.mjs
```

### Synthetic Replay Scenario

The built-in replay runs **25 min active → 5 min counted break → 20 min active → `bitir` → `GUNU_BITIR`**, producing:

* **45 active minutes**, **1 counted break (5 min)**, and a **34% heuristic focus score** (`75%` block score + `25%` volume score − capped break penalty).
* Identical reconciled totals across course state, daily report, `WEEK_BUFFER`, and `FORCER_DAILY_BRIDGE.md`.

### Confirmed-State ESP32 Simulation

Inside the interactive CLI (`node local-forcer.mjs`), test duplicate event suppression and state-driven hardware cues:

```text
yardım
başladım Mantık
esp32 hgb away-1
esp32 hgb away-1
```

The first `away-1` event transitions the engine to `hgb` and outputs the confirmed discrete LED, blinking yellow NeoPixel, and DFPlayer/buzzer cue labels; repeating the same event ID within the process is ignored with no duplicate cue.

Run the automated test suite:

```bash
node --test test/engine.test.mjs test/interaction.test.mjs
```

*(Final recovery acceptance recorded **18 passing automated tests** and **two byte-identical clean replays**, alongside manual acceptance of session transitions, same-day reopen rejection, and duplicate device-event suppression.)*

---

## 5. Repository Map

```text
portfolio-release/
├── local-forcer.mjs                            # Local CLI, replay, reset, opt-in Telegram stub
├── software/openclaw/extensions/forcer-router/
│   ├── engine.js                               # Shared V3-derived state machine & arithmetic
│   ├── workspace-lock.js                       # Local state mutation serialization
│   └── index.js                                # Historical OpenClaw adapter reference
├── local/
│   ├── coach.mjs                               # Deterministic Turkish local coach
│   ├── esp32-simulator.mjs                     # Confirmed-state hardware cue simulator
│   └── telegram.mjs                            # Optional allowlisted adapter (stub-tested)
├── optional-iot/                               # Sanitized historical MicroPython firmware & Flask refs
└── test/                                       # Engine & interaction regression suites
```

---

## 6. Scope, Limitations & My Role

* **Historical hardware vs. offline demo:** The physical ESP32 breadboard, Notion/Looker reporting, and live Telegram runs belong to the March–May 2026 development history. The current repository runs an **offline demonstrator** with simulated device cue labels and a stub-tested optional Telegram adapter.
* **Heuristic metric:** The focus percentage is a transparent, project-specific heuristic—not a validated cognitive or academic-performance measurement.
* **AI-assisted engineering:** FORCER was developed with substantial AI assistance across planning, code generation, and debugging. I defined the behavioral contracts, assembled and iterated on the physical breadboard prototype, diagnosed real-world failures, and directed the V3 redesign and offline recovery.
