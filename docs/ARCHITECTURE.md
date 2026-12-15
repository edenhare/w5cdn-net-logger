# W5CDN Net Logger (`v0.3.0`) — Architecture & Operator Guide

![W5CDN Net Logger Architecture Diagram](architecture.png)

> **Editable draw.io Diagram:** Both [`docs/architecture.drawio`](architecture.drawio) and [`docs/architecture.png`](architecture.png) contain embedded draw.io (`<mxfile>`) vector graph models. Open either file directly in [**draw.io**](https://app.diagrams.net/) or the VS Code Draw.io Integration extension to view, rearrange, or edit any node, swimlane, or data flow.

---

## 1. Application Overview

**W5CDN Net Logger** (`v0.3.0`) is a fast, offline-first **Amateur Radio Net Control Station (NCS) Logger, Skywarn Severe Weather Desk, RACES Activity Tracker, and ARRL Radiogram Cockpit** for Windows and Linux built with **Electron + TypeScript + SQLite** and powered by [`w5cdn-suite-core`](https://github.com/edenhare/w5cdn-suite-core) (`v0.6.0`).

It is engineered for high-tempo directed nets (ARES, RACES, Skywarn, ARRL NTS traffic nets, and club VHF/UHF/HF nets) where the Net Control Station needs:
- **Zero-Mouse Rapid Check-In Entry** with instant QRZ.com XML / Callook.info / shared offline cache callsign lookup, local roster autocomplete, portable/mobile suffix handling (`/M`, `/P`), and duplicate check-in detection.
- **Live Roll-Call Round Management** with configurable **Next Uncalled** ordering (`Check-In Order`, `Callsign Alphabetical`, or `Traffic / Priority First`) and a high-visibility **FCC 10-Minute ID Timer** (`Alt+I`).
- **Live Skywarn / NWS Integration** with single- or multi-county National Weather Service alerts, Hazardous Weather Outlooks (HWO), Local Storm Reports (LSR), background alert polling while a Skywarn net is open, and Spotter ID tracking.
- **Integrated ARRL Radiogram Panel & Monthly Net Reports** that synchronize bidirectionally with **W5CDN NTS Traffic Manager** via `W5CDN/shared/radiograms/*.txt`.
- **FEMA ICS-214 Activity Logs**, ADIF 3.1.4 (`.adi`), CSV, and chronological Net Summary exports.

---

## 2. System Architecture & Process Model

1. **In-Process `app://local/` Custom Protocol (`src/electron/main/main.ts`)**:
   - Registers `app://` as a privileged, standard, secure scheme before `app.whenReady()`.
   - Intercepts all static asset requests (`/index.html`, `/styles.css`, `/app.js`) and all `/api/*` REST calls directly in-process via `protocol.handle("app", ...)`—opening **zero localhost TCP ports** and eliminating Windows Firewall prompts or backend disconnect issues.
   - Enforces a single-instance lock (`app.requestSingleInstanceLock()`), persists window size/position/maximized state in `window-state.json`, and routes external HTTP/HTTPS links safely through `sanitizeHttpUrl()` + `shell.openExternal()`.
2. **In-Process REST Router & Domain Services (`src/electron/main/router.ts`, `services/*`)**:
   - Dispatches `/api/nets`, `/api/checkins`, `/api/operators`, `/api/scripts`, `/api/radiograms`, `/api/nws`, `/api/preferences`, `/api/backup`, `/api/update`, and `/api/suite/*` to modular TypeScript domain services.
3. **SQLite Database (`src/electron/main/db.ts` — `NetLoggerDb`)**:
   - Persists `nets`, `checkins`, `operators`, `scripts`, `radiograms`, and `settings` in `%APPDATA%\W5CDN\Net-Logger\net_logger.db` using atomic `.tmp` → `.db` rename writes.

---

## 3. Inter-Relationships Across the W5CDN Suite

| Sibling Application | Shared Mechanism | How They Work Together |
| :--- | :--- | :--- |
| **[W5CDN NTS Traffic Manager](https://github.com/edenhare/w5cdn-nts-traffic)** (`v0.2.0+`) | **Bidirectional Shared Radiogram Folder (`W5CDN/shared/radiograms/*.txt`)** | Any ARRL Radiogram created in **Net Logger** (either from the **Radiograms** dock panel or via **Log ARRL Radiogram** inside a station's Quick Note modal) is saved as an official `.txt` file in `W5CDN/shared/radiograms/`. **NTS Traffic Manager** automatically imports it for relay, booking, 1-Up/2-Up printing, or `SVC` handling—and **Net Logger**'s background auto-sync timer (`nts_auto_sync_interval_sec`) automatically refreshes the Radiograms panel when visible. |
| **[W5CDN RadioPlanner](https://github.com/edenhare/w5cdn-radio-planner)** (`v0.4.0+`) | **Repeater Preset JSON Interop** | In **RadioPlanner**, clicking **Net Logger** on any repeater row copies a Net Logger preset JSON (`frequency`, `band`, `mode`, `tone_offset`) that can be used for net defaults; conversely, **RadioPlanner** can import Net Logger `net_type_defaults` JSON into a codeplug channel template. |
| **NTS Traffic & RadioPlanner** | **Left-Rail Tool Launcher (`#suiteAppSwitcher`)** | The left rail (just above Help/Prefs) automatically detects whether **RadioPlanner** and/or **NTS Traffic Manager** are installed on your PC and renders **Planner** and **NTS** rail buttons to launch or focus them immediately. If no sibling apps are installed, `#suiteAppSwitcher` is hidden. |
| **NTS Traffic & RadioPlanner** | **4-Group Shared Suite Preferences (`W5CDN/shared/config.txt`)** | Saving Preferences in **Net Logger** atomically updates `W5CDN/shared/config.txt` across Group 1 (**All 3 Apps**: Operator Callsign, Name, QTH, Grid, County/State, Lookup Cache TTL, QRZ User), Group 2 (**Net Logger Only**: Default Secondary NCS, Signal Report Placeholder, Roll-Call Sort Order), and Group 3 (**NTS Traffic & Net Logger Radiograms**: Starting Auto NR, Precedence, HX, Print Layout, Auto-Sync Poll). |
| **NTS Traffic & RadioPlanner** | **Shared Offline Callsign Cache (`W5CDN/shared/operators-cache.json`)** | Every callsign looked up during net check-in is written atomically to `W5CDN/shared/operators-cache.json` (with TTL and max-entry pruning) so **NTS Traffic Manager** and **RadioPlanner** can resolve that operator offline immediately. |

---

## 4. "How Do I ..." — Operator Workflow Guide

### How do I start a new net session from a preset or previous net?
- **Outcome:** An active net session opens with the Digital VFO bar displaying your frequency, inferred band, mode, PL tone/offset, and `● ON AIR` status, and the FCC 10-minute ID timer begins counting down.
- **How to Achieve It:**
  1. Press **`Alt+N`** (or click **+ New** in the left rail, or click a quick-start card such as **Club VHF/UHF**, **ARES**, **RACES**, **Skywarn**, or **ARRL NTS** from the empty workspace).
  2. Review the pre-filled **Net Name**, **Net Type**, **Frequency**, **Band**, **Mode**, **PL Tone / Offset**, **Primary NCS**, and **Secondary / Logger NCS** (populated from your Group 1 & Group 2 preferences).
  3. Click **Start Net** (or click **Start Next** on any closed net in the **Nets** drawer `Alt+S` to clone its settings into a fresh session).

### How do I log check-ins rapidly using only the keyboard?
- **Outcome:** Stations are looked up, auto-filled, and logged into the active net in seconds without touching the mouse.
- **How to Achieve It:**
  1. Press **`F2`** (or **`/`** or **`Alt+C`**) to focus the **Callsign** input.
  2. Type the station's callsign (e.g., `WM5Q` or `WM5Q/M`). If they are in your local roster, use `↓`/`↑` and `Tab` to pick from autocomplete; otherwise press **`Tab`** or **`Space`** to trigger an instant lookup (QRZ XML → Callook.info → shared offline cache) and jump directly to the **Status** field once Name, QTH, and Grid auto-fill.
  3. Press **`Alt+T`** if the station has traffic, type any initial comment, and press **`Ctrl+Enter`** (or **`Enter`**) to log the check-in and return focus to the Callsign box for the next station.

### How do I run a roll-call round and step through uncalled stations?
- **Outcome:** Every active station is called in your preferred order (`Check-In Order`, `Callsign Alphabetical`, or `Traffic / Priority First`), their `Last Heard` timestamp updates, and you can advance to subsequent rounds cleanly.
- **How to Achieve It:**
  1. Set your preferred order in **Preferences → Operator, QRZ, Skywarn & Folders → Group 2: Roll-Call Next-Uncalled Order**.
  2. During the net, click **Next Uncalled** in the log toolbar to highlight and scroll to the next uncalled active station.
  3. Press **`r`** (or click the **Roll** checkbox on the row) to mark the station called for the current round and update their `Last Heard` timestamp.
  4. When all stations have been called, click **Reset Round** to start `Rd 2`, `Rd 3`, etc.

### How do I pull live Skywarn NWS weather alerts and Local Storm Reports during a weather net?
- **Outcome:** Active National Weather Service warnings/watches, Hazardous Weather Outlooks (HWO), and Local Storm Reports (LSRs) for one or more counties are displayed, polled automatically in the background, and can be appended to Net Notes.
- **How to Achieve It:**
  1. While a **Skywarn** net is open, click **🌩 NWS Weather** in the net header (or configure default comma-separated counties such as `Smith, Cherokee` and state `TX` in Preferences).
  2. Click **Pull Latest NWS** to fetch active alerts, HWO, and LSRs from `api.weather.gov`.
  3. Click **Copy Briefing** to copy a plain-text on-air reading summary, or click **Append to Net Notes** to log the active watches/warnings directly into the net record.

### How do I log an ARRL Radiogram directly from a station's check-in note and share it with NTS Traffic Manager?
- **Outcome:** A formal ARRL Radiogram is created, linked to the active net, and written to `W5CDN/shared/radiograms/*.txt` where **W5CDN NTS Traffic Manager** automatically picks it up.
- **How to Achieve It:**
  1. Click **Note** on a checked-in station's row (or select the row and press **`m`**).
  2. Click **Log ARRL Radiogram** inside the Quick Note modal (or open the **Radiograms** dock panel via **`Alt+G`** and click **+ New**).
  3. Fill in the addressee and message text (using the **ARL Numbered Text** picker if needed) and click **Save** (or **Save & Add Another**).
  4. Open **W5CDN NTS Traffic Manager** (via **NTS Traffic ↗** in the top-bar App Switcher) to see the radiogram automatically synced in your traffic queue.

### How do I generate a FEMA ICS-214 Activity Log, ADIF log, or Monthly NTS Net Report?
- **Outcome:** Produces official emergency management and amateur radio logs ready for printing, email, or upload.
- **How to Achieve It:**
  - **FEMA ICS-214:** Click **ICS-214** in the net header (or inside **Net Report**) to print or download a complete FEMA ICS-214 Activity Log including operator-hours, Spotter IDs, RACES IDs, and chronological check-in/traffic events.
  - **CSV / ADIF / Net Summary:** Click **Report & Share** in the net header to copy, print, email, or save the unified chronological Net Report, or click **CSV** / **ADIF** to export spreadsheet or ADIF 3.1.4 (`.adi`) files.
  - **Monthly NTS Net Report:** Open the **ARRL Radiograms** panel (`Alt+G`) and click **Monthly Report** to auto-tally the month's net sessions, check-ins, operator-hours, and traffic count into an official ARRL Radiogram report to your Section Traffic Manager.
