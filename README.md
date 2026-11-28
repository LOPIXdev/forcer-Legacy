# FORCER portfolio source

The V3 OpenClaw router is the selected software baseline. It preserves FORCER’s Turkish study commands, session timing, focus scoring, and Markdown reports. The accompanying identity template keeps the brief study-coach voice and the habit of giving one concrete next step.

| Directory | Contents |
| --- | --- |
| `software/openclaw/` | V3 router, original plugin manifests, and sanitized identity template |
| `optional-iot/firmware/` | V2 ESP32 MicroPython firmware for buttons, LEDs, NeoPixel, buzzer, and DFPlayer |
| `optional-iot/legacy-bridge-reference/` | Two historical Flask variants, the V2 shell state writer, and a recovered Telegram relay draft |
| `historical-reference/v1/` | Reviewed V1 identity excerpts on coaching and reflection |

This is an R1 source snapshot. The router expects a compatible OpenClaw host, explicit plugin configuration, and a fresh `MEMORY.md` that matches its schema. The hardware source has placeholder network settings. The legacy bridges are inspection references with separate deployment assumptions and state semantics.

The [FORCER R1 audit](../R1_FORCER_TECHNICAL_AUDIT.md) records source provenance, compatibility limits, validation, and the path to a local demonstration.
