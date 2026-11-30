# W5CDN Amateur Radio Desktop Suite — Cross-App Data Contracts & DTO Specification

**Copyright (C) 2026 Eden Blackfoot-Hare (Eden Hare), W5CDN. All rights reserved.**  
**License:** `GPL-3.0-only`

This document defines the canonical data structures, file schemas, and Main-to-Renderer IPC/API Data Transfer Object (DTO) contracts enforced across the **W5CDN Amateur Radio Desktop Suite**:

- **[w5cdn-suite-core](https://github.com/edenhare/w5cdn-suite-core)** (`src/contracts.ts`, `src/suitePreferences.ts`, `src/arrl.ts`, `src/lookup.ts`, `src/suiteLauncher.ts`, `src/windowState.ts`)
- **[w5cdn-nts-traffic](https://github.com/edenhare/w5cdn-nts-traffic)** (`src/shared/types.ts`, `src/main/ipc.ts`)
- **[w5cdn-net-logger](https://github.com/edenhare/w5cdn-net-logger)** (`src/electron/shared/types.ts`, `src/electron/main/router.ts`)
- **[w5cdn-radio-planner](https://github.com/edenhare/w5cdn-radio-planner)** (`src/electron/shared/types.ts`, `src/electron/main/router.ts`)

---

## 1. Shared Cross-App File Contracts (`<AppData>/W5CDN/shared/`)

1. **`W5CDN/shared/config.txt`** (`SuiteSharedPreferences` — validated via `validateSharedSuitePreferencesContract`)
2. **`W5CDN/shared/operators-cache.json`** (`CallsignLookupResult` map — validated via `validateSharedOperatorCacheContract`)
3. **`W5CDN/shared/suite-apps.json`** (`SuiteAppRegistryEntry` map — validated via `validateSuiteAppRegistryContract`)
4. **`W5CDN/shared/radiograms/*.txt`** (`ArrlRadiogramData` — validated via `validateArrlRadiogramContract`)

---

## 2. Cross-App Repeater Preset Handoff (`RadioPlanner` ↔ `Net Logger`)

- **Contract Type**: `SuiteRepeaterPreset` (`w5cdn-suite-core/src/contracts.ts`)
- **Runtime Validators**: `validateSuiteRepeaterPresetContract(raw)` and `parseNetLoggerRepeaterPresetsJson(rawJson)`
- **Fields**: `schema_version: 1`, `source_app`, `net_type`, `name`, `callsign`, `frequency`, `band`, `mode`, `tone_offset`, `city`, `state`, `notes`.

---

## 3. Main-to-Renderer API DTO Contracts (`w5cdn-net-logger`)

All in-process `/api/*` routes in [src/electron/main/router.ts](file:///C:/Users/edenb/Development/w5cdn-net-logger/src/electron/main/router.ts) return strict TypeScript DTOs defined in [src/electron/shared/types.ts](file:///C:/Users/edenb/Development/w5cdn-net-logger/src/electron/shared/types.ts):

- **`NetRecord`, `NetDetailResponse`, `CheckinRecord`, `OperatorRecord`, `ScriptRecord`, `RadiogramRecord`**: Core SQLite domain entities.
- **`PreferencesResponse`**: Full station profile, appearance, net type frequency defaults, Skywarn WFO contact, and digital routing state.
- **`NtsHistoryResponse` & `NtsHistoryMonthBucket`**: Monthly grouped NTS traffic history (`GET /api/radiograms/history`).
- **`MonthlyNetReportPreviewResponse`**: Validated ARRL Monthly Net Report radiogram preview (`GET /api/radiograms/monthly-report/preview`), guaranteeing `month`, `month_label`, `current_month`, `month_completed`, `can_finalize`, `can_save_report`, `sessions_count`, `checkins_count`, `traffic_count`, `radiograms_count`, `cancelled_radiograms_count`, `operator_hours`, `existing_report`, `validation_warnings`, `suggested_msg_number`, `suggested_message_text`, `suggested_check_count`, `suggested_check_text`, and `operator_call`.
