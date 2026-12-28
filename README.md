# Pulse Health Analytics

A personal biometric data pipeline built to bypass locked-down smartwatch companion software. The Android app connects directly to a **USMECBL** smartwatch over Bluetooth Low Energy (BLE), decodes proprietary binary packets on the fly, and syncs live telemetry and sleep stages to a self-hosted **Node.js + PostgreSQL** backend.

## Architecture (v1.0.0 — Shipped)

```text
[USMECBL Watch] ──(Direct Raw BLE Stream)──> [Kotlin Android App] ──(REST/JSON)──> [Node.js Backend] ──> [PostgreSQL]
```

> **Why direct BLE?** The stock companion app (GloryFit) suffered from sync failures and data gaps when writing to Android Health Connect. Reverse-engineering the watch's vendor GATT characteristics eliminated third-party dependencies and restored reliable metric capture.

## Tech Stack
* **Mobile Client:** Native Android (**Kotlin**, XML layouts) with direct BLE GATT subscriptions and binary byte decoding.
* **Backend API:** **Node.js (Express)** handling authentication, validation, and idempotent metric ingestion.
* **Database:** **PostgreSQL** with two-tier raw time-series and daily rollup storage.
* **Infrastructure:** **Docker Compose** orchestrating the backend and database containers.

## Project Structure
```text
pulse-health-analytics/
├── android/              # Native Kotlin Android BLE client
├── backend/              # Node.js Express REST API
├── ai-service/           # [v2.0] Planned Python (Scikit-Learn) trend analysis container
└── docker-compose.yml    # Container orchestration
```

---

## BLE Protocol & Packet Decoding

The watch does not expose the standard Heart Rate Service (`0x180D`). The Android client connects directly via MAC address (`WATCH_MAC` in `local.properties`) and subscribes to vendor-specific GATT characteristics:

### 1. Live Telemetry (`0x55FF` & `0xFEE7`)
| Metrics | Service | Characteristic | Binary Layout |
|---|---|---|---|
| **Heart Rate, SpO2** | `0x55FF` | `0x33F2` | First byte identifies type (`0xE5` = HR, `0x34` = SpO2); last byte holds the integer reading. |
| **Steps, Distance, Calories** | `0xFEE7` | `0xFEA1` | 1-byte header followed by three little-endian 3-byte integers (steps, distance in metres, calories in kcal). |

### 2. Sleep Stage Telemetry (`0x56FF`)
| Service | Characteristic | Properties |
|---|---|---|
| `0x56FF` | `0x34F2` | `NOTIFY` (paired write characteristic: `0x34F1`) |

* **Packet structure:** 1-byte header (`0x32`) followed by contiguous 6-byte records:
  ```text
  [hour] [minute] [stage] [0x01] [0x00] [duration_minutes]
  ```
  Hour and minute are plain binary values (not BCD), and records are contiguous.
* **Stage codes:** `1` = Deep, `2` = Light, `3` = Awake.
* **Validation:** Verified byte-for-byte against vendor app totals across a 374-minute (6h 14m) session (186m Deep, 168m Light, 20m Awake).

---

## Database Schema & Ingestion (`POST /api/watch-metrics`)

Data is stored in two tiers to preserve raw granularity while preventing out-of-order mobile retries from corrupting daily totals:

### Tier 1: Raw Time-Series Samples
| Table | Columns | Integrity Rules |
|---|---|---|
| `heart_rate` | `user_id`, `time`, `bpm` | Composite PK `(user_id, time)`; duplicate retries are safely ignored (`ON CONFLICT DO NOTHING`). |
| `spo2_samples` | `user_id`, `time`, `spo2` | Composite PK `(user_id, time)`; uses phone-side UTC capture timestamp. |

### Tier 2: Daily Rollups (`daily_metrics`)
* Keyed by `(user_id, day)` using the device's local date.
* Upserts `steps`, `distance_metres`, and `calories_kcal` using `GREATEST(existing, incoming)` so delayed packets never move daily totals backward.

### Example Payload
```json
{
  "captured_at": "2026-11-03T19:30:00.123Z",
  "date": "2026-11-03",
  "heart_rate": 72,
  "spo2": 97,
  "steps": 4330,
  "distance_metres": 3210,
  "calories_kcal": 148
}
```
*(All metric fields are optional, though at least one is required. Validated ranges: HR `20–250` bpm, SpO2 `1–100`%.)*

---

## v2.0 Roadmap (Tracked in GitHub Issues)
Core biometric ingestion and sleep decoding are complete in **v1.0.0**. Planned enhancements tracked under the `v2.0` milestone include:
* **Offline Resilience:** Local Android Room queue with batched background uploads (`#24`, `#25`).
* **Background Reliability:** Continuous BLE foreground service, exponential-backoff auto-reconnect, and battery optimization prompts (`#21`, `#22`, `#23`).
* **Analytics & OTA Updates:** Python Scikit-Learn rolling trend service (`ai-service/`) and self-hosted in-app updates (`#3`, `#26`).
