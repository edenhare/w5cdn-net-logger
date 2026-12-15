# W5CDN Net Logger (`v0.3.0`) — User Guide & How-To Reference

See also: [**System Architecture & Editable draw.io Diagram (`docs/ARCHITECTURE.md`)**](ARCHITECTURE.md) • [**Manual UI & Release QA Test Plan (`docs/MANUAL_UI_TEST_PLAN.md`)**](MANUAL_UI_TEST_PLAN.md)

![W5CDN Net Logger Architecture Diagram](architecture.png)

---

## 1. Application Overview & Suite Inter-Relationships

**W5CDN Net Logger** is a keyboard-first **Amateur Radio Net Control Station (NCS) Cockpit** for logging check-ins, running roll-call rounds, monitoring live Skywarn NWS alerts, tracking RACES operator-hours, reading dynamic on-air NCS scripts, handling ARRL Radiograms, and exporting FEMA ICS-214 / ADIF / CSV reports.

### How It Connects With Other W5CDN Applications
- **Bidirectional Radiogram Sync with [W5CDN NTS Traffic Manager](https://github.com/edenhare/w5cdn-nts-traffic)**: Every ARRL Radiogram logged in **Net Logger** is saved to `%APPDATA%\W5CDN\shared\radiograms\` and automatically imported by **NTS Traffic Manager**; conversely, **Net Logger**'s background auto-sync poll (`Shared Folder Auto-Sync Poll` in Group 3 preferences) automatically refreshes the **Radiograms** panel when visible.
- **Repeater Preset Interop with [W5CDN RadioPlanner](https://github.com/edenhare/w5cdn-radio-planner)**: **RadioPlanner** can export any repeater channel as a Net Logger preset JSON, and can import Net Logger's `net_type_defaults` JSON into reusable codeplug templates.
- **4-Group Shared Preferences (`W5CDN/shared/config.txt`)**: Preferences in **Net Logger** are grouped into **Group 1 (`ALL 3 APPS`)**, **Group 2 (`Net Logger Only`)**, **Group 3 (`NTS Traffic Manager • Net Logger Radiograms`)**, and **Group 4 (`ALL 3 APPS — QRZ Credentials`)** so you always know which settings are shared across the suite.
- **Shared Offline Callsign Cache (`W5CDN/shared/operators-cache.json`)**: Callsigns looked up in any W5CDN app are cached in `W5CDN/shared/operators-cache.json` for immediate offline lookup across all three apps.
- **Left-Rail Tool Launcher (`#suiteAppSwitcher`)**: Click **`Planner`** or **`NTS`** in the left rail (just above Help/Prefs) to launch or focus installed sibling apps.

---

## 2. "How Do I ..." — Step-by-Step Operator Guide

### How do I start a new net session (or clone last week's net)?
- **Outcome:** Opens an active net session with the Digital VFO bar showing your frequency, band, mode, PL tone/offset, and `● ON AIR` beacon, selects the matching NCS script, and starts the 10-minute FCC ID countdown timer.
- **How to Achieve It:**
  1. Press **`Alt+N`** (or click **+ New** in the left rail, or click a quick-start card such as **Club VHF/UHF**, **ARES**, **RACES**, **Skywarn**, or **ARRL NTS**).
  2. Confirm the pre-filled frequency, band, mode, PL tone, Primary NCS (callsign, name, QTH/grid), and Secondary NCS, then click **Start Net**.
  3. To clone a previous net's exact settings, press **`Alt+S`** (or click **Nets**) to toggle the dockable **Net Sessions** panel and click **Start Next** on any closed net card.
  4. **Changing NCS (Handoff or Edit Net):** Click **Handoff** (or **Edit Net**) and enter or look up (`🔍`) the new NCS callsign, name, QTH/location, and grid—Net Logger updates both the net header/reports and the station's check-in row automatically and adds a timestamped `[HH:MMZ] Assumed Net Control Station (NCS)` comment to their check-in.
  5. **Deleting an Aborted Net:** Click **Delete Net** in the active net header (or inside **Edit Net**, or **Delete** on any card in the **Net Sessions** panel) and confirm in the dialog. Check-ins for that net are removed while any ARRL Radiograms stay archived in your shared radiograms folder (and **W5CDN NTS Traffic Manager**).

### How do I share and import net data with a relief NCS during an NCS Handoff?
- **Outcome:** Transfers the full live net state—check-in log, station comments, session notes, ARRL Radiograms, and current roll-call round/progress—to a relief NCS over whatever path fits the moment (file, clipboard, email, Winlink, or Packet BBS), and safely merges updates back when a shift returns.
- **How to Achieve It:**
  1. **Configure Delivery at Handoff Time:** Click **Handoff** in the active net header, enter the relief NCS details, and choose how to send the data under **Send Net Data to Relief NCS** (`Save .w5net.json File`, `Copy Briefing + Import Block`, `Copy Briefing Only`, `Email`, `Winlink`, or `Packet BBS`) along with the relief NCS destination address (or click **Share Handoff** anytime in the net header).
  2. **Works for Any Relief Operator:** Every message starts with a plain-text **NCS Handoff Briefing** (readable by operators on paper or other loggers) followed by an optional compact `-----BEGIN W5CDN NET HANDOFF v1-----` transfer block for 1-click import into W5CDN Net Logger.
  3. **Import on the Relief NCS Computer:** Click **Import Handoff** on the welcome screen or inside the **Net Sessions** panel, then choose a `.w5net.json` file or paste any email/Winlink/Packet/chat message containing the handoff block and click **Validate & Preview**.
  4. **Shift Hand-Back Merge:** Every net carries a stable Net ID (`net_uuid`). When the relief NCS hands the net back, **Import Handoff** detects the matching local net and lets you choose **Update existing net in place** (merging new check-ins, comments, radiograms, and roll-call progress without duplicates) or **Import as a separate new net copy**.

### How do I check in stations rapidly without taking my hands off the keyboard?
- **Outcome:** Looks up the operator's callsign (via local roster, shared offline cache, QRZ.com XML, or Callook.info), auto-fills Name, QTH, County/State, Grid, Spotter ID, and RACES ID, logs the check-in, and returns focus to the Callsign box.
- **How to Achieve It:**
  1. Press **`F2`** (or **`/`** or **`Alt+C`**) to focus the **Callsign** field.
  2. Type the callsign (e.g., `K5ABC` or `K5ABC/M`) and press **`Tab`** or **`Space`**.
  3. Once Name/QTH/Grid auto-populate, focus jumps automatically to **Status** (`ACTIVE`, `SHORT_TIME`, `TRAFFIC`, `MOBILE`, `PORTABLE`, `RELAY`, `LIAISON`).
  4. Press **`Alt+T`** to toggle the **Traffic** flag if needed, type any initial note, and press **`Ctrl+Enter`** (or **`Enter`**) to log the station.

### How do I run roll-call rounds and step through uncalled stations?
- **Outcome:** Highlights the next uncalled active station according to your configured roll-call sort order (`Check-In Order`, `Callsign Alphabetical`, or `Traffic / Priority First`), marks them heard, and tracks multi-round roll calls (`Rd 1`, `Rd 2`, ...).
- **How to Achieve It:**
  1. Click **Next Uncalled** in the check-in table toolbar to jump to and highlight the next uncalled station.
  2. Press **`r`** (or click the **Roll** checkmark on that row) to mark the station called in the current round and update their `Last Heard` timestamp.
  3. When all active stations have been called, click **Reset Round** to advance to the next roll-call round.

### How do I monitor live Skywarn NWS weather alerts and log spotter reports?
- **Outcome:** Pulls live National Weather Service watches/warnings, Hazardous Weather Outlooks (HWO), and Local Storm Reports (LSRs) for your county or multi-county warning area, polls every 3 minutes in the background while a Skywarn net is open, and stamps `[WX]` reports onto station logs.
- **How to Achieve It:**
  1. Start a **Skywarn** net and click **🌩 NWS Weather** in the net header.
  2. Enter one or more comma-separated counties (e.g., `Smith, Cherokee`) and 2-letter state (`TX`) and click **Pull Latest NWS**.
  3. Click **Copy Briefing** to read on air or **Append to Net Notes** to record active alerts in the net log.
  4. When a spotter reports severe weather, select their row, press **`m`** to open **Quick Note**, click the **`[WX]`** stamp, type their report, and press **Save**.

### How do I log an ARRL Radiogram during a net and hand it off to W5CDN NTS Traffic Manager?
- **Outcome:** Saves a formal ARRL Radiogram linked to the current net and writes it to `W5CDN/shared/radiograms/*.txt` so **W5CDN NTS Traffic Manager** imports it automatically.
- **How to Achieve It:**
  1. Press **`Alt+G`** to open the **Radiograms** dock panel and click **+ New** (or press **`m`** on a station's row and click **Log ARRL Radiogram**).
  2. Enter the preamble, addressee, message text (with automatic `ARL` check counting), and signature, then click **Save** (or **Save & Add Another**).
  3. Click **`NTS Traffic ↗`** in the top-bar App Switcher to open **W5CDN NTS Traffic Manager**—your radiogram is already waiting in the traffic queue.

### How do I customize the 5-zone dockable cockpit, on-air scripts, and themes?
- **Outcome:** Lets you dock **Net Sessions**, **On-Air Scripts**, **ARRL Radiograms**, and **Operator Roster** on the Left, Right, Top, or Bottom of the main check-in log and customize themes/fonts.
- **How to Achieve It:**
  - **Dock & Resize Panels:** Press **`Alt+L`** (or click **Panels**) to toggle visibility or move any panel to the **Left**, **Right**, **Top**, or **Bottom** dock, and drag the splitter bars between zones to resize.
  - **Edit On-Air NCS Scripts:** Press **`Alt+P`** to toggle the **Scripts** reader (which live-substitutes `{{NCS_CALL}}`, `{{NCS_NAME}}`, `{{NCS_QTH}}`, `{{NCS_GRID}}`, `{{NET_NAME}}`, `{{FREQUENCY}}`, `{{UTC_TIME}}`, `{{UTC_DATE}}`, `{{LOCAL_TIME}}`, `{{LOCAL_DATE}}`, `{{LOCAL_TZ}}`, `{{LOCAL_UTC_TIME}}`, `{{CHECKIN_COUNT}}`, and `{{TRAFFIC_COUNT}}`), or open **Preferences → On-Air Scripts** to create custom scripts.
  - **Change Themes & Scroll Preferences:** Press **`Alt+,`** to open the scrollable **Preferences** dialog and pick from **9 cockpit themes** (`Shack Dark`, `Night Red`, `Amber CRT`, `Forest EOC`, `Daylight`, `Paper Warm`, `EOC Light`, `Sky Breeze`, `High Contrast`).

### How do I export a FEMA ICS-214 Activity Log, ADIF log, or Monthly NTS Net Report?
- **Outcome:** Generates official emergency management and amateur radio documentation from your net log.
- **How to Achieve It:**
  - **FEMA ICS-214:** Click **ICS-214** in the net header to print or save `.txt` with automatic operator-hours, Spotter IDs, RACES IDs, and chronological activity log.
  - **CSV / ADIF / Net Report:** Click **Report & Share** to copy, print, email, or save the Net Summary, or click **CSV** / **ADIF** in the net header.
  - **Monthly NTS Net Report:** Press **`Alt+G`** to open **ARRL Radiograms** and click **Monthly Report** to generate a monthly traffic summary radiogram for your Section Traffic Manager. (Use **W5CDN NTS Traffic Manager** for full historical NTS traffic archive browsing.)
