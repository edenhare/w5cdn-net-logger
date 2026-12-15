/**
 * @file tests/e2e/ui_e2e.mjs — End-to-end Playwright browser test suite verifying all manual test plan actions and 100% of UI DOM elements.
 * @project W5CDN Net Logger (w5cdn-net-logger)
 * @author Eden Blackfoot-Hare (Eden Hare), W5CDN
 * @copyright Copyright (C) 2026 Eden Blackfoot-Hare (Eden Hare), W5CDN. All rights reserved.
 * @license GPL-3.0-only
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, version 3 of the License.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { chromium } from "playwright";

const require = createRequire(import.meta.url);
const { NetLoggerDb } = require("../../dist/main/db.js");
const { ApiRouter } = require("../../dist/main/router.js");
const { startTestHttpServer } = require("../../dist/main/testServer.js");

/**
 * Handles run asynchronously.
 */
async function run() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "w5cdn-nl-e2e-"));
  const appDataDir = path.join(tmpDir, "W5CDN", "Net-Logger");
  const outboxDir = path.join(tmpDir, "outbox");
  process.env.RADIOGRAMS_DIR = path.join(tmpDir, "W5CDN", "shared", "radiograms");
  fs.mkdirSync(appDataDir, { recursive: true });
  fs.mkdirSync(outboxDir, { recursive: true });

  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    let parsedUrl = null;
    try {
      parsedUrl = new URL(u);
    } catch {
      parsedUrl = null;
    }
    if (parsedUrl && parsedUrl.hostname === "xmldata.qrz.com") {
      const pass = parsedUrl.searchParams.get("password") || "";
      if (pass === "badpass") {
        return new Response(
          "<QRZDatabase><Session><Error>Username/password incorrect</Error></Session></QRZDatabase>",
          { status: 200, headers: { "Content-Type": "application/xml" } }
        );
      }
      return new Response(
        "<QRZDatabase><Session><Key>E2EKEY</Key><SubExp>2027-01-01</SubExp></Session></QRZDatabase>",
        { status: 200, headers: { "Content-Type": "application/xml" } }
      );
    }
    if (parsedUrl && parsedUrl.hostname === "callook.info") {
      const m = parsedUrl.pathname.match(/^\/([A-Z0-9]+)\/json/i);
      const call = m ? m[1].toUpperCase() : "W5CDN";
      return new Response(
        JSON.stringify({
          status: "VALID",
          name: `${call} OPERATOR`,
          address: { line1: "100 MAIN ST", line2: "TYLER, TX 75701" },
          otherInfo: { gridsquare: "EM22", county: "Smith" },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    if (parsedUrl && parsedUrl.hostname === "api.github.com" && parsedUrl.pathname.startsWith("/repos/")) {
      return new Response(
        JSON.stringify({
          tag_name: "v0.5.3",
          html_url: "https://github.com/edenhare/w5cdn-net-logger/releases/tag/v0.5.3",
          body: "Automated E2E update check",
          assets: [],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    if (parsedUrl && parsedUrl.hostname === "api.weather.gov") {
      return new Response(
        JSON.stringify({
          features: [
            {
              properties: {
                id: "NWS-TEST-1",
                areaDesc: "Smith, TX",
                geocode: { SAME: ["048423"], UGC: ["TXC423"] },
                event: "Severe Thunderstorm Watch",
                severity: "Severe",
                headline: "Severe Thunderstorm Watch for Smith County",
                description: "Hail up to 1.5 inches and 65 mph winds possible.",
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    return origFetch(url, init);
  };

  const db = await NetLoggerDb.open(path.join(appDataDir, "net_logger.db"), appDataDir);
  const router = new ApiRouter(db, {
    env: {
      ...process.env,
      RADIOGRAMS_DIR: path.join(tmpDir, "W5CDN", "shared", "radiograms"),
    },
    updateCheckFn: async () => ({
      ok: true,
      current_version: "0.5.2",
      latest_version: "0.5.3",
      update_available: true,
      install_mode: "source",
      can_self_update: false,
      release_url: "https://github.com/edenhare/w5cdn-net-logger/releases/tag/v0.5.3",
      release_name: "v0.5.3",
      published_at: "2026-12-14T00:00:00Z",
      release_notes: "Test release notes for 0.5.3",
      asset_name: null,
      asset_size: 0,
      sha256_verified: false,
      message: "W5CDN Net Logger v0.5.3 is available.",
    }),
  });
  const srv = await startTestHttpServer(router, path.resolve("dist", "static"));
  const baseUrl = srv.url;

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

  const consoleErrors = [];
  page.on("pageerror", (err) => consoleErrors.push(err.message));

  try {
    console.log(`Opening W5CDN Net Logger at ${baseUrl} ...`);
    await page.goto(baseUrl, { waitUntil: "networkidle" });

    // 1. Verify initial UI & 5-zone dockable layout
    await page.waitForSelector(".brand-call");
    const brand = await page.textContent(".brand-call");
    assert.equal(brand?.trim(), "W5CDN");

    // 2. Start a new RACES Net + verify "I'm Secondary / Logger" helper & RACES ID field (NET-01..NET-03)
    await page.click("#btnNewNet");
    await page.waitForSelector("#netModalBackdrop:not(.hidden)");
    await page.click('[data-preset="races"]');
    await page.fill("#netFormNcs", "W5CDN");
    await page.click("#btnImSecondaryNcs");
    const secVal = await page.inputValue("#netFormSecondaryNcs");
    assert.equal(secVal, "W5CDN", "I'm Secondary button should move callsign to Secondary NCS");
    await page.fill("#netFormNcs", "K5PRI");
    await page.fill("#netFormName", "E2E Smith County RACES Net");
    await page.click("#netFormSubmitBtn");
    await page.waitForSelector("#netModalBackdrop", { state: "hidden" });

    const racesFieldHidden = await page.$eval("#inRacesIdField", (el) => el.classList.contains("hidden"));
    assert.equal(racesFieldHidden, false, "RACES ID field should be visible on RACES nets");

    // 3. FCC 10-Minute Station ID Timer reset & NCS Handoff modal (NET-04, NET-05)
    await page.click("#btnIdTimer");
    assert.ok((await page.textContent("#btnIdTimer")).includes("10:"), "Clicking ID timer should reset 10-minute countdown");

    await page.click("#btnNcsHandoff");
    await page.waitForSelector("#ncsHandoffBackdrop:not(.hidden)");
    await page.fill("#handoffNewNcs", "W5REL");
    await page.fill("#handoffNcsName", "Riley Relief");
    await page.fill("#handoffNcsQth", "Mineola, TX");
    await page.fill("#handoffNcsGrid", "EM22fp");
    await page.fill("#handoffNotes", "Relief operator taking over Net Control");
    await page.click('#ncsHandoffForm button[type="submit"]');
    await page.waitForSelector("#ncsHandoffBackdrop", { state: "hidden" });
    const specsAfterHandoff = await page.textContent("#netSpecs");
    assert.ok(specsAfterHandoff.includes("W5REL"), "Net specs should show relief NCS callsign W5REL");
    assert.ok(specsAfterHandoff.includes("Riley Relief"), "Net specs should show relief NCS name");
    assert.ok(specsAfterHandoff.includes("Mineola, TX"), "Net specs should show relief NCS QTH");
    const tbodyAfterHandoff = await page.textContent("#checkinsTbody");
    assert.ok(
      tbodyAfterHandoff.includes("W5REL") &&
        tbodyAfterHandoff.includes("Riley Relief") &&
        tbodyAfterHandoff.includes("Mineola, TX") &&
        tbodyAfterHandoff.includes("Assumed Net Control Station (NCS)"),
      "Check-in list should reflect relief NCS name, location, and NCS takeover comment"
    );

    // 3b. Edit Net NCS change updates both net specs and check-in list
    await page.click("#btnEditNet");
    await page.waitForSelector("#netModalBackdrop:not(.hidden)");
    assert.equal(await page.isVisible("#btnNetFormDelete"), true, "Edit Net modal should expose Delete Net button");
    await page.fill("#netFormNcsName", "Riley Updated");
    await page.fill("#netFormNcsQth", "Canton, TX");
    await page.click("#netFormSubmitBtn");
    await page.waitForSelector("#netModalBackdrop", { state: "hidden" });
    await page.waitForFunction(() => document.getElementById("netSpecs")?.textContent?.includes("Riley Updated"));
    const specsAfterEdit = await page.textContent("#netSpecs");
    assert.ok(specsAfterEdit.includes("Riley Updated") && specsAfterEdit.includes("Canton, TX"), "Net specs should show updated NCS name and QTH");
    const tbodyAfterEdit = await page.textContent("#checkinsTbody");
    assert.ok(tbodyAfterEdit.includes("Riley Updated") && tbodyAfterEdit.includes("Canton, TX"), "Check-in list should reflect edited NCS name and QTH");

    // 3c. Delete an aborted net session via active net header Delete Net confirmation modal
    await page.click("#btnNewNet");
    await page.waitForSelector("#openNetWarnBackdrop:not(.hidden)");
    await page.click("#btnWarnKeepAndNew");
    await page.waitForSelector("#netModalBackdrop:not(.hidden)");
    await page.fill("#netFormName", "Aborted E2E Net");
    await page.click("#netFormSubmitBtn");
    await page.waitForSelector("#netModalBackdrop", { state: "hidden" });
    await page.waitForFunction(() => document.getElementById("netTitle")?.textContent === "Aborted E2E Net");
    await page.click("#btnDeleteNet");
    await page.waitForSelector("#deleteNetBackdrop:not(.hidden)");
    assert.ok((await page.textContent("#deleteNetSummary")).includes("Aborted E2E Net"), "Delete confirmation should name the aborted net");
    await page.click("#btnConfirmDeleteNet");
    await page.waitForSelector("#deleteNetBackdrop", { state: "hidden" });
    await page.waitForSelector("#emptyWorkspace:not(.hidden)");
    await page.click("#btnToggleSidebar");
    await page.waitForSelector("#panelNets:not(.hidden)");
    assert.ok(
      await page.$eval("#panelNets", (el) => el.classList.contains("dock-panel") && Boolean(el.closest("#dockLeft"))),
      "Net Sessions should open as a dockable panel in #dockLeft, not a backdrop drawer"
    );
    assert.ok(!(await page.textContent("#netsList")).includes("Aborted E2E Net"), "Deleted aborted net should be removed from Net Sessions list");
    await page.locator("#netsList .net-card").first().click();
    await page.waitForSelector("#activeNetWorkspace:not(.hidden)");
    // Verify docking Net Sessions to right and hiding via panel close button
    await page.click('[data-panel-dock="nets:right"]');
    assert.ok(await page.$eval("#panelNets", (el) => Boolean(el.closest("#dockRight"))), "Net Sessions panel should dock to right zone");
    await page.click('[data-panel-dock="nets:left"]');
    await page.click('[data-panel-hide="nets"]');
    await page.waitForSelector("#panelNets", { state: "hidden" });

    // 3d. NCS Handoff with delivery path configured at handoff time -> Share Handoff -> Import Handoff (UUID match choice)
    await page.click("#btnNcsHandoff");
    await page.waitForSelector("#ncsHandoffBackdrop:not(.hidden)");
    await page.fill("#handoffNewNcs", "K5SHF");
    await page.fill("#handoffNcsName", "Jordan Shift");
    await page.fill("#handoffNcsQth", "Tyler, TX");
    await page.selectOption("#handoffDeliveryPath", "winlink");
    assert.equal(await page.isVisible("#handoffDeliveryDestWrap"), true, "Selecting Winlink path should show Relief NCS destination input");
    assert.equal(await page.inputValue("#handoffDeliveryDest"), "K5SHF@winlink.org", "Winlink destination should auto-suggest relief callsign");
    await page.selectOption("#handoffDeliveryPath", "copy");
    await page.click('#ncsHandoffForm button[type="submit"]');
    await page.waitForSelector("#ncsHandoffBackdrop", { state: "hidden" });
    await page.waitForSelector("#shareHandoffBackdrop:not(.hidden)");
    const combinedHandoffText = await page.inputValue("#shareHandoffText");
    assert.ok(combinedHandoffText.includes("NCS HANDOFF BRIEFING"), "Share Handoff modal should include human-readable briefing");
    assert.ok(combinedHandoffText.includes("-----BEGIN W5CDN NET HANDOFF v1-----"), "Share Handoff modal should include compressed transfer block");
    // Unchecking Include Block switches cleanly to plain-text briefing only
    await page.uncheck("#shareHandoffIncludeBlock");
    const briefingOnlyText = await page.inputValue("#shareHandoffText");
    assert.ok(!briefingOnlyText.includes("-----BEGIN W5CDN NET HANDOFF v1-----"), "Unchecking import block should produce briefing-only text");
    await page.check("#shareHandoffIncludeBlock");
    await page.click('[data-close-modal="shareHandoffBackdrop"]');
    await page.waitForSelector("#shareHandoffBackdrop", { state: "hidden" });

    // Open Import Handoff from Net Sessions panel, paste message, validate UUID match, and import as new copy + update in place
    await page.click("#btnToggleSidebar");
    await page.waitForSelector("#panelNets:not(.hidden)");
    await page.click("#btnSidebarImportHandoff");
    await page.waitForSelector("#importHandoffBackdrop:not(.hidden)");
    await page.fill("#importHandoffInput", combinedHandoffText);
    await page.click("#btnPreviewHandoff");
    await page.waitForSelector("#importHandoffPreview:not(.hidden)");
    assert.equal(await page.isVisible("#importHandoffMatchBox"), true, "Previewing same-UUID handoff should prompt Update vs New Copy");
    assert.equal(await page.isChecked("#importModeUpdate"), true, "Update existing net should be selected by default on UUID match");
    await page.click("#btnConfirmImportHandoff");
    await page.waitForSelector("#importHandoffBackdrop", { state: "hidden" });
    await page.click('[data-panel-hide="nets"]');
    await page.waitForSelector("#panelNets", { state: "hidden" });

    // 4. Open-Net Warning modal when attempting to start another net while one is open (NET-06)
    await page.click("#btnNewNet");
    await page.waitForSelector("#openNetWarnBackdrop:not(.hidden)");
    await page.click("#btnWarnCancelNewNet");
    await page.waitForSelector("#openNetWarnBackdrop", { state: "hidden" });

    // 5. Log check-ins, alphanumeric-only callsign guard, focus-out lookup, duplicate warning, and XSS escaping
    await page.focus("#inCallsign");
    await page.fill("#inCallsign", "k5-tst/!");
    assert.equal(await page.inputValue("#inCallsign"), "K5TST", "Check-in callsign input must strip special characters and keep only alphanumeric");
    // While #inCallsign still has focus, lookup must NOT have fired yet
    await page.waitForTimeout(150);
    assert.equal(await page.inputValue("#inName"), "", "Lookup should not populate until callsign field loses focus");
    // Blurring #inCallsign triggers lookup automatically
    await page.focus("#inName");
    await page.waitForFunction(() => document.getElementById("inName").value.includes("K5TST OPERATOR"));
    await page.fill("#inRacesId", "TX-404");
    await page.click("#btnTrafficToggle");
    await page.fill("#inComments", "Holding traffic for Tyler EOC <img src=x onerror=alert(1)>");
    await page.click("#btnLogCheckin");

    await page.waitForFunction(
      () =>
        document.getElementById("checkinsTbody")?.textContent?.includes("K5TST") &&
        document.getElementById("inCallsign")?.value === ""
    );

    await page.fill("#inCallsign", "K5TST");
    await page.waitForSelector("#dupBanner:not(.hidden)");
    assert.ok((await page.textContent("#dupBannerText")).includes("K5TST"), "Duplicate warning banner should identify K5TST");

    await page.fill("#inCallsign", "W5ABC/M");
    assert.equal(await page.inputValue("#inCallsign"), "W5ABCM", "Special characters like '/' must be stripped from check-in callsign");
    await page.fill("#inName", "Bob Mobile");
    await page.fill("#inQth", "Lindale, TX");
    await page.fill("#inComments", "Mobile on I-20");
    await page.click("#btnLogCheckin");
    await page.waitForFunction(
      () =>
        document.getElementById("checkinsTbody")?.textContent?.includes("W5ABCM") &&
        document.getElementById("inCallsign")?.value === ""
    );

    // 6. Roll-Call Next Uncalled, New Round, Inline Row Actions, Edit Modal & Filter Chips (CHK-05..CHK-09)
    await page.click("#btnRollNext");
    await page.click("#btnResetRoll");
    assert.equal((await page.textContent("#rollRoundLabel")).trim(), "Rd 2", "New Round button should advance roll-call round to Rd 2");

    await page.click('.filter-btn[data-filter="TRAFFIC"]');
    await page.waitForTimeout(100);
    assert.equal(await page.locator("#checkinsTbody tr").count(), 1, "TRAFFIC filter chip should filter to K5TST");
    await page.click('.filter-btn[data-filter="ALL"]');
    await page.waitForTimeout(100);

    await page.fill("#searchLog", "Lindale");
    await page.waitForTimeout(100);
    assert.equal(await page.locator("#checkinsTbody tr").count(), 1, "Search log should filter to Lindale station");
    await page.fill("#searchLog", "");
    await page.waitForTimeout(100);

    await page.click("#btnWrapNotes");

    await page.click('#checkinsTbody tr >> nth=0 >> [data-action="edit"]');
    await page.waitForSelector("#editCheckinBackdrop:not(.hidden)");
    await page.fill("#editSignal", "59+20");
    await page.click('#editCheckinForm button[type="submit"]');
    await page.waitForSelector("#editCheckinBackdrop", { state: "hidden" });

    // Editing a check-in callsign enforces alphanumeric-only and re-runs callsign lookup on focus-out
    const lastEditBtn = page.locator('#checkinsTbody tr').last().locator('[data-action="edit"]');
    await lastEditBtn.click();
    await page.waitForSelector("#editCheckinBackdrop:not(.hidden)");
    await page.focus("#editCallsign");
    await page.fill("#editCallsign", "N5-FIX/!");
    assert.equal(await page.inputValue("#editCallsign"), "N5FIX", "Edit check-in callsign must strip special characters");
    await page.focus("#editName");
    await page.waitForFunction(() => document.getElementById("editName").value.includes("N5FIX OPERATOR"));
    await page.click('#editCheckinForm button[type="submit"]');
    await page.waitForSelector("#editCheckinBackdrop", { state: "hidden" });
    const tbodyAfterCallEdit = await page.textContent("#checkinsTbody");
    assert.ok(
      tbodyAfterCallEdit.includes("N5FIX") && tbodyAfterCallEdit.includes("N5FIX OPERATOR"),
      "Edited check-in should save re-looked-up operator info for N5FIX"
    );

    // 7. Quick Note modal: auto-UTC timestamp + [WX] tag + New Radiogram with Save & Add Another (WX-01, NTS-01)
    const commentCells = await page.$$("#checkinsTbody td.col-comments");
    await commentCells[commentCells.length - 1].click();
    await page.waitForSelector("#quickNoteBackdrop:not(.hidden)");
    const noteVal1 = await page.inputValue("#quickNoteText");
    assert.match(noteVal1, /\[\d{2}:\d{2}Z\] $/, "Quick Note should auto-stamp current UTC time on new line");

    await page.click('#quickNoteChips [data-note-stamp="[WX] "]');
    const noteVal2 = await page.inputValue("#quickNoteText");
    assert.ok(noteVal2.endsWith("[WX] "), "Clicking + [WX] should append [WX] after existing UTC stamp");
    await page.type("#quickNoteText", "Spotter reports 1 inch hail in Lindale");

    await page.click("#btnQuickNoteRadiogram");
    await page.waitForSelector("#radiogramEditorBackdrop:not(.hidden)");
    await page.fill("#rgNumber", "101");
    await page.fill("#rgToName", "SMITH COUNTY EOC");
    await page.fill("#rgToCity", "TYLER TX 75701");
    await page.fill("#rgMessageText", "ARL FIFTY TEST MESSAGE ONE FROM RACES NET X 73");
    await page.fill("#rgSignature", "K5TST");

    await page.click("#btnSaveAndAddAnotherRg");
    await page.waitForFunction(() => document.getElementById("rgNumber").value === "102");
    await page.fill("#rgToName", "TEXAS STATE EOC");
    await page.fill("#rgToCity", "AUSTIN TX 78701");
    await page.fill("#rgMessageText", "SECOND RADIOGRAM IN BATCH ENTRY X 73");
    await page.click('#radiogramForm button[type="submit"]');
    await page.waitForSelector("#radiogramEditorBackdrop", { state: "hidden" });

    // 8. Radiograms Dock Panel & Monthly Net Report Modal (NTS-02..NTS-04; NTS History belongs in NTS Traffic Manager)
    await page.click("#btnOpenRadiograms");
    await page.waitForSelector("#panelRadiograms:not(.hidden)");
    assert.ok((await page.textContent("#radiogramsList")).includes("NR 101"), "Radiograms panel should list NR 101");
    assert.equal(await page.locator("#btnOpenNtsHistory").count(), 0, "Left rail must not include redundant NTS History button");
    assert.equal(await page.locator("#panelNtsHistory").count(), 0, "Redundant NTS History panel must be removed from Net Logger");

    await page.click("#btnMonthlyRgReport");
    await page.waitForSelector("#monthlyReportBackdrop:not(.hidden)");
    await page.waitForFunction(() => document.getElementById("mrMessageText")?.value.includes("NET REPORT"));
    await page.fill("#mrToName", "NTX STM W5STM");
    await page.fill("#mrToCity", "DALLAS TX 75201");
    await page.check("#mrValidated");
    await page.click("#btnMrSave");
    await page.waitForFunction(() => document.getElementById("mrKpiGrid")?.textContent?.includes("Saved (NR "));
    await page.click('[data-close-modal="monthlyReportBackdrop"]');
    await page.waitForSelector("#monthlyReportBackdrop", { state: "hidden" });

    // 9. On-Air Scripts Panel & Operator Roster Panel CRUD (SCR-01, ROS-01, ROS-02)
    await page.click("#btnToggleScript");
    await page.waitForSelector("#panelScripts:not(.hidden)");
    assert.ok((await page.textContent("#scriptReaderBody")).length > 20, "Script reader body should render interpolated script");

    await page.click("#btnOpenRoster");
    await page.waitForSelector("#panelRoster:not(.hidden)");
    await page.click("#btnRosterNew");
    await page.waitForSelector("#rosterEditForm:not(.hidden)");
    await page.fill("#ropCall", "N5ROS");
    await page.fill("#ropPrefName", "Roster Tester");
    await page.fill("#ropQth", "Tyler, TX");
    await page.fill("#ropSpotterId", "TX-SMI-999");
    await page.click('#rosterEditForm button[type="submit"]');
    await page.waitForSelector("#rosterEditForm", { state: "hidden" });
    assert.ok((await page.textContent("#rosterTbody")).includes("N5ROS"), "Operator Roster table should list newly added N5ROS");

    // 10. 5-Zone Panels & Layout modal (DOCK-01)
    await page.click("#btnOpenPanels");
    await page.waitForSelector("#panelsModalBackdrop:not(.hidden)");
    await page.click('[data-layout-preset="skywarn"]');
    assert.equal(await page.$eval("#dockTop", (el) => el.classList.contains("hidden")), false, "Skywarn layout preset should dock Scripts to Top zone");
    await page.click('[data-layout-preset="standard"]');
    await page.click('[data-close-modal="panelsModalBackdrop"]');
    await page.waitForSelector("#panelsModalBackdrop", { state: "hidden" });

    // 11. Chronological Net Report + FEMA ICS-214 / CSV / ADIF / Backup ZIP Exports (RC-01, RC-02, EXP-01, BAK-01)
    await page.click("#btnCopySummary");
    await page.waitForSelector("#netReportBackdrop:not(.hidden)");
    await page.waitForFunction(() => document.getElementById("netReportText")?.value.includes("CHECK-IN LOG"));
    const reportText = await page.inputValue("#netReportText");
    assert.ok(reportText.includes("CHECK-IN LOG"), "Net report should contain chronological check-in log");
    assert.ok(reportText.includes("Spotter reports 1 inch hail in Lindale"), "Chronological log should include station weather report");
    await page.click('[data-close-modal="netReportBackdrop"]');
    await page.waitForSelector("#netReportBackdrop", { state: "hidden" });

    const netsResp = await origFetch(`${baseUrl}/api/nets`);
    const netsData = await netsResp.json();
    const activeNetId = (Array.isArray(netsData) ? netsData[0] : netsData.nets[0]).id;

    const csvResp = await origFetch(`${baseUrl}/api/nets/${activeNetId}/export/csv`);
    assert.equal(csvResp.status, 200);
    assert.ok((await csvResp.text()).includes("K5TST"), "CSV export should include K5TST");

    const adifResp = await origFetch(`${baseUrl}/api/nets/${activeNetId}/export/adif`);
    assert.equal(adifResp.status, 200);
    assert.ok((await adifResp.text()).includes("<CALL:5>K5TST"), "ADIF export should include <CALL:5>K5TST");

    const icsResp = await origFetch(`${baseUrl}/api/nets/${activeNetId}/export/ics214`);
    assert.equal(icsResp.status, 200);
    assert.ok((await icsResp.text()).includes("ICS 214"), "ICS-214 export should render FEMA ICS-214 Activity Log");

    const backupResp = await origFetch(`${baseUrl}/api/backup/export`);
    assert.equal(backupResp.status, 200);
    const backupBuf = await backupResp.arrayBuffer();
    assert.ok(backupBuf.byteLength > 100, "Backup ZIP export should return non-empty archive");

    // 12. Preferences modal: Startup update pill, QRZ Configuration Required pill, QRZ verification pill lifecycle, left-nav views, themes, Shared Suite Config, Digital Outbox & Self-Updater (STE-03, STE-04, DIG-01, THM-01, UPD-01)
    await page.waitForSelector("#btnUpdateBanner:not(.hidden)");
    assert.equal(
      (await page.textContent("#btnUpdateBanner"))?.trim(),
      "Update 0.5.3 is available",
      "Startup update check should render topbar update pill with version"
    );
    await page.click("#btnUpdateBanner");
    await page.waitForSelector("#prefsModalBackdrop:not(.hidden)");
    assert.equal(
      await page.isVisible("#prefTabUpdates"),
      true,
      "Clicking update pill should open Preferences directly on the Updates view"
    );
    await page.click("#btnCheckUpdate");
    await page.waitForFunction(() => {
      const txt = document.getElementById("updateStatusText")?.textContent || "";
      return txt.includes("0.5.3");
    });
    await page.click("#btnCancelPrefsTop");
    await page.waitForSelector("#prefsModalBackdrop", { state: "hidden" });

    assert.equal(await page.isVisible("#lookupSourcePill"), true, "Unconfigured QRZ pill should be visible");
    assert.equal((await page.textContent("#lookupSourcePill"))?.trim(), "Configuration Required");
    assert.equal(
      await page.evaluate(() => document.getElementById("lookupSourcePill")?.classList.contains("config-required")),
      true,
      "Unconfigured QRZ pill should use red config-required styling"
    );
    await page.click("#lookupSourcePill");
    await page.waitForSelector("#prefsModalBackdrop:not(.hidden)");
    assert.equal(
      await page.evaluate(() => !document.getElementById("prefTabQrz")?.classList.contains("hidden")),
      true,
      "Clicking Configuration Required pill should open Preferences on the dedicated QRZ tab"
    );
    assert.equal(await page.isVisible("#prefLookupCacheTtl"), true, "Lookup Cache TTL should be in the QRZ view");
    assert.equal((await page.textContent("#qrzStatusPill"))?.trim(), "Unverified");
    assert.equal(
      await page.evaluate(() => document.getElementById("qrzStatusPill")?.classList.contains("unverified")),
      true,
      "QRZ status pill must start Unverified before any test"
    );

    // Test failed QRZ login updates pill to Invalid and keeps Configuration Required visible
    await page.fill("#prefQrzUser", "W5CDN");
    await page.fill("#prefQrzPass", "badpass");
    await page.click("#btnTestQrz");
    await page.waitForFunction(() => document.getElementById("qrzStatusPill")?.textContent?.trim() === "Invalid");
    assert.equal(
      await page.evaluate(() => document.getElementById("qrzStatusPill")?.classList.contains("failed")),
      true,
      "Failed QRZ test should mark status pill as invalid/failed"
    );
    assert.equal(
      await page.evaluate(() => !document.getElementById("lookupSourcePill")?.classList.contains("hidden")),
      true,
      "Invalid QRZ login must keep Configuration Required pill active"
    );

    // Editing password resets status pill to Unverified immediately
    await page.fill("#prefQrzPass", "test-secret");
    assert.equal((await page.textContent("#qrzStatusPill"))?.trim(), "Unverified");
    assert.equal(
      await page.evaluate(() => document.getElementById("qrzStatusPill")?.classList.contains("unverified")),
      true,
      "Changing QRZ password must reset status pill to Unverified"
    );

    // Successful QRZ test updates status pill to green Verified and hides Configuration Required
    await page.click("#btnTestQrz");
    await page.waitForFunction(() => document.getElementById("qrzStatusPill")?.textContent?.trim() === "Verified");
    assert.equal(
      await page.evaluate(() => document.getElementById("qrzStatusPill")?.classList.contains("verified")),
      true,
      "Successful QRZ test must mark status pill as green Verified"
    );
    assert.equal(
      await page.evaluate(() => document.getElementById("lookupSourcePill")?.classList.contains("hidden")),
      true,
      "Verified QRZ login must hide Configuration Required pill"
    );

    // Editing username resets status pill to Unverified, then re-verify
    await page.fill("#prefQrzUser", "W5CDN2");
    assert.equal((await page.textContent("#qrzStatusPill"))?.trim(), "Unverified");
    await page.fill("#prefQrzUser", "W5CDN");
    await page.fill("#prefQrzPass", "test-secret");
    await page.click("#btnTestQrz");
    await page.waitForFunction(() => document.getElementById("qrzStatusPill")?.textContent?.trim() === "Verified");

    const qrzModalRect = await page.$eval("#prefsModalBackdrop .modal", (el) => {
      const r = el.getBoundingClientRect();
      return { width: Math.round(r.width), height: Math.round(r.height) };
    });
    await page.click('[data-pref-tab="appearance"]');
    const modalRect = await page.$eval("#prefsModalBackdrop .modal", (el) => {
      const r = el.getBoundingClientRect();
      return { width: Math.round(r.width), height: Math.round(r.height), winH: window.innerHeight };
    });
    assert.ok(modalRect.height <= modalRect.winH, "Preferences modal should fit inside viewport");
    assert.equal(modalRect.width, qrzModalRect.width, "Preferences modal width must stay constant across views");
    assert.equal(modalRect.height, qrzModalRect.height, "Preferences modal height must stay constant across views");

    const themes = [
      "daylight",
      "paper-warm",
      "eoc-light",
      "sky-breeze",
      "high-contrast",
      "shack-dark",
      "night-red",
      "amber-crt",
      "forest-eoc",
    ];
    for (const t of themes) {
      await page.click(`[data-theme-pick="${t}"]`);
      const activeTheme = await page.getAttribute("html", "data-theme");
      assert.equal(activeTheme, t, `Live theme preview should apply ${t}`);
    }

    await page.click('[data-pref-tab="operator"]');
    await page.fill("#prefOperatorCall", "W5CDN");
    await page.fill("#prefOperatorName", "Eden Hare");
    await page.fill("#prefOperatorQth", "TYLER, TX");
    await page.fill("#prefHomeGrid", "EM22");
    await page.fill("#prefNwsState", "TX");
    await page.fill("#prefNetDefaultSignal", "59");
    await page.selectOption("#prefNetRollSort", "status_priority");

    await page.click('[data-pref-tab="skywarn"]');
    assert.equal(await page.isVisible("#prefTabSkywarn"), true, "Skywarn view should be visible");
    await page.fill("#prefNwsCounty", "Smith");

    await page.click('[data-pref-tab="nts"]');
    await page.selectOption("#prefNtsDefPrec", "P");
    await page.fill("#prefNtsDefHx", "HXG");
    await page.fill("#prefNtsAutoSyncSec", "15");

    await page.click('[data-pref-tab="backup"]');
    assert.equal(await page.isVisible("#btnDownloadBackup"), true, "Backup view should show backup buttons");

    await page.click('[data-pref-tab="digital"]');
    await page.check("#prefDigPacketEnabled");
    await page.check("#prefDigWinlinkEnabled");
    await page.selectOption("#prefDigMethod", "outbox");
    await page.fill("#prefDigOutboxDir", outboxDir);
    await page.click("#btnTestDigitalNode");
    await page.waitForSelector("#digitalTestBanner:not(.hidden)");

    await page.click('#prefsForm button[type="submit"]');
    await page.waitForSelector("#prefsModalBackdrop", { state: "hidden" });
    assert.equal(
      await page.isVisible("#lookupSourcePill"),
      false,
      "Configuration Required pill must be hidden once QRZ preferences are configured"
    );

    // Reopen QRZ tab and verify persisted green Verified pill
    await page.click("#btnOpenPrefs");
    await page.waitForSelector("#prefsModalBackdrop:not(.hidden)");
    await page.click('[data-pref-tab="qrz"]');
    assert.equal((await page.textContent("#qrzStatusPill"))?.trim(), "Verified");
    assert.equal(
      await page.evaluate(() => document.getElementById("qrzStatusPill")?.classList.contains("verified")),
      true,
      "Persisted QRZ verified state should survive saving other preferences and reopening"
    );
    await page.click("#btnCancelPrefsTop");
    await page.waitForSelector("#prefsModalBackdrop", { state: "hidden" });

    const sharedConfigPath = path.join(tmpDir, "W5CDN", "shared", "config.txt");
    const sharedCachePath = path.join(tmpDir, "W5CDN", "shared", "operators-cache.json");
    assert.equal(fs.existsSync(sharedConfigPath), true, "Shared config.txt should be written");
    assert.equal(fs.existsSync(sharedCachePath), true, "Shared operators-cache.json should be written");

    // 13. Keyboard Shortcuts Modal (?), Close Net, Nets Drawer & Reopen Net (A11Y-01, NET-07, NET-08)
    await page.click("#btnShortcuts");
    await page.waitForSelector("#shortcutsBackdrop:not(.hidden)");
    await page.keyboard.press("Escape");
    await page.waitForSelector("#shortcutsBackdrop", { state: "hidden" });

    await page.click("#btnCloseReopenNet");
    await page.waitForSelector("#emptyWorkspace:not(.hidden)");

    await page.click("#btnToggleSidebar");
    await page.waitForSelector("#panelNets:not(.hidden)");
    await page.fill("#netsSearch", "RACES");
    assert.ok((await page.textContent("#netsList")).includes("E2E Smith County RACES Net"), "Net Sessions panel search should match closed net");
    await page.click("#netsList .net-card");
    await page.waitForFunction(() => document.getElementById("netClosedPill")?.textContent?.trim() === "CLOSED");
    await page.click("#btnToggleSidebar");
    await page.waitForSelector("#panelNets", { state: "hidden" });

    await page.click("#btnCloseReopenNet");
    await page.waitForFunction(() => document.getElementById("netClosedPill")?.textContent?.trim() === "OPEN");

    // 14. Left-rail sibling tools launcher visibility & ordering (0, 1, and 2 installed sibling apps) (STE-01, STE-02)
    assert.equal(
      await page.evaluate(() => Boolean(document.querySelector(".topbar #suiteAppSwitcher, .topbar .suite-switcher"))),
      false,
      "Topbar must not contain any suite switcher"
    );
    assert.equal(
      await page.evaluate(() => {
        const sw = document.getElementById("suiteAppSwitcher");
        const nav = document.querySelector(".nav-rail");
        const helpBtn = document.getElementById("btnShortcuts");
        return Boolean(
          sw &&
          nav &&
          helpBtn &&
          nav.contains(sw) &&
          (sw.compareDocumentPosition(helpBtn) & Node.DOCUMENT_POSITION_FOLLOWING)
        );
      }),
      true,
      "Sibling tools launcher must live in the left rail just above Help/Prefs"
    );
    const emptySuiteRoot = path.join(tmpDir, "empty-suite");
    fs.mkdirSync(emptySuiteRoot, { recursive: true });
    router.setSuiteDiscoveryOptions({
      sharedDir: path.join(tmpDir, "empty-shared"),
      installRoots: [emptySuiteRoot],
      workspaceParentDir: emptySuiteRoot,
      includeDefaultInstallRoots: false,
    });
    await page.evaluate(() => window.refreshSuiteAppSwitcher());
    assert.equal(await page.isVisible("#suiteAppSwitcher"), false, "Suite App Switcher should be hidden when no sibling apps are installed");

    const ntsExe = path.join(emptySuiteRoot, "NTS", "W5CDN NTS Traffic Manager.exe");
    fs.mkdirSync(path.dirname(ntsExe), { recursive: true });
    fs.writeFileSync(ntsExe, "binary");
    await page.evaluate(() => window.refreshSuiteAppSwitcher());
    assert.equal(await page.isVisible("#suiteAppSwitcher"), true, "Suite App Switcher should appear when 1 sibling app is installed");
    const oneAppIds = await page.locator("#suiteAppSwitcher [data-suite-launch]").evaluateAll((els) =>
      els.map((e) => e.getAttribute("data-suite-launch"))
    );
    assert.deepEqual(oneAppIds, ["NTS"], "Suite switcher must only show installed app (NTS)");

    const rpExe = path.join(emptySuiteRoot, "RadioPlanner", "W5CDN RadioPlanner.exe");
    fs.mkdirSync(path.dirname(rpExe), { recursive: true });
    fs.writeFileSync(rpExe, "binary");
    await page.evaluate(() => window.refreshSuiteAppSwitcher());
    const twoAppIds = await page.locator("#suiteAppSwitcher [data-suite-launch]").evaluateAll((els) =>
      els.map((e) => e.getAttribute("data-suite-launch"))
    );
    const twoAppLabels = await page.locator("#suiteAppSwitcher [data-suite-launch] .rail-label").evaluateAll((els) =>
      els.map((e) => (e.textContent || "").trim())
    );
    assert.deepEqual(twoAppIds, ["RadioPlanner", "NTS"], "Logger left rail must order sibling apps as Planner, NTS");
    assert.deepEqual(twoAppLabels, ["Planner", "NTS"], "Logger left rail labels must be Planner, NTS");

    // 15. Exhaustive UI Element & Interactive Control Audit (every [id] in index.html & every $(...) in app.js)
    const htmlSource = fs.readFileSync(path.resolve("src", "static", "index.html"), "utf8");
    const appJsSource = fs.readFileSync(path.resolve("src", "static", "app.js"), "utf8");
    const htmlIds = [...htmlSource.matchAll(/\s+id="([^"]+)"/g)].map((m) => m[1]);
    const jsIds = [...appJsSource.matchAll(/\$\("([^"]+)"\)/g)]
      .map((m) => m[1])
      .filter((id) => id !== "hiddenPrintFrame");
    const allExpectedIds = [...new Set([...htmlIds, ...jsIds])];

    const uiAudit = await page.evaluate((expectedIds) => {
      const missingIds = expectedIds.filter((id) => !document.getElementById(id));
      const interactiveEls = Array.from(
        document.querySelectorAll("button, input, select, textarea, details, [role='tab'], [role='dialog']")
      );
      const unlabeledButtons = Array.from(document.querySelectorAll("button")).filter((btn) => {
        const txt = (btn.textContent || "").trim();
        const title = (btn.getAttribute("title") || "").trim();
        const aria = (btn.getAttribute("aria-label") || "").trim();
        return !txt && !title && !aria;
      });
      return {
        checkedIds: expectedIds.length,
        missingIds,
        interactiveCount: interactiveEls.length,
        unlabeledButtons: unlabeledButtons.map((b) => b.id || b.className || b.outerHTML.slice(0, 60)),
      };
    }, allExpectedIds);

    assert.ok(uiAudit.checkedIds >= 200, `Expected >= 200 unique UI element IDs, checked ${uiAudit.checkedIds}`);
    assert.deepEqual(uiAudit.missingIds, [], `Missing DOM element IDs: ${uiAudit.missingIds.join(", ")}`);
    assert.ok(uiAudit.interactiveCount >= 240, `Expected >= 240 interactive UI controls, found ${uiAudit.interactiveCount}`);
    assert.deepEqual(uiAudit.unlabeledButtons, [], `Unlabeled buttons found: ${uiAudit.unlabeledButtons.join(", ")}`);

    // Exercise secret show/hide toggles, typography sliders, Net Defaults tab, and NCS Scripts tab
    await page.click("#btnOpenPrefs");
    await page.waitForSelector("#prefsModalBackdrop:not(.hidden)");
    await page.selectOption("#prefUiFont", "humanist");
    await page.selectOption("#prefMonoFont", "consolas");
    await page.fill("#prefFontSize", "15");
    await page.dispatchEvent("#prefFontSize", "input");
    await page.fill("#prefCallsignSize", "16");
    await page.dispatchEvent("#prefCallsignSize", "input");
    await page.click('[data-pref-tab="qrz"]');
    await page.click('[data-toggle-secret="prefQrzPass"]');
    assert.equal(await page.getAttribute("#prefQrzPass", "type"), "text", "Secret toggle should reveal QRZ password input");
    await page.click('[data-toggle-secret="prefQrzPass"]');
    assert.equal(await page.getAttribute("#prefQrzPass", "type"), "password", "Secret toggle should hide QRZ password input");
    await page.click('[data-pref-tab="netdefaults"]');
    assert.equal(await page.isVisible("#prefTabNetDefaults"), true, "Net Defaults tab should be visible");
    // Edit an existing net type ("ARES" -> "ARES Net") and add a custom net type ("CERT Net")
    await page.locator('#prefNetDefaultsBody tr[data-nt-row="ARES"] [data-nt-field="type"]').fill("ARES Net");
    await page.click("#btnAddNetType");
    const newRow = page.locator("#prefNetDefaultsBody tr[data-nt-row]").last();
    await newRow.locator('[data-nt-field="type"]').fill("CERT Net");
    await newRow.locator('[data-nt-field="name"]').fill("Smith County CERT Net");
    await newRow.locator('[data-nt-field="frequency"]').fill("444.500");
    await newRow.locator('[data-nt-field="band"]').fill("70cm");
    await newRow.locator('[data-nt-field="mode"]').selectOption("FM");
    await newRow.locator('[data-nt-field="tone_offset"]').fill("PL 123.0 Hz, +5.000");

    await page.click('[data-pref-tab="script"]');
    assert.equal(await page.isVisible("#prefTabScript"), true, "NCS Scripts tab should be visible");
    for (const tag of ["{{LOCAL_TIME}}", "{{LOCAL_DATE}}", "{{LOCAL_TZ}}", "{{LOCAL_UTC_TIME}}"]) {
      assert.equal(
        await page.isVisible(`#scriptPlaceholderChips [data-insert-tag="${tag}"]`),
        true,
        `NCS Scripts placeholder chip ${tag} should be visible`
      );
    }
    await page.fill(
      "#prefNcsScript",
      "Time check: {{LOCAL_TIME}} on {{LOCAL_DATE}} ({{LOCAL_TZ}}) | Dual: {{LOCAL_UTC_TIME}}"
    );
    await page.click("#btnSaveCurrentScript");
    await page.waitForTimeout(150);
    await page.click('#prefsForm button[type="submit"]');
    await page.waitForSelector("#prefsModalBackdrop", { state: "hidden" });

    // Verify renamed & custom net types appear in Start New Net modal dropdown & quick presets
    await page.click("#btnNewNet");
    await page.waitForSelector("#openNetWarnBackdrop:not(.hidden)");
    await page.click("#btnWarnKeepAndNew");
    await page.waitForSelector("#netModalBackdrop:not(.hidden)");
    const netTypeOptions = await page.locator("#netFormType option").allTextContents();
    assert.ok(netTypeOptions.includes("ARES Net"), "Renamed net type 'ARES Net' should appear in Net Type dropdown");
    assert.ok(netTypeOptions.includes("CERT Net"), "Added custom net type 'CERT Net' should appear in Net Type dropdown");
    await page.click('#netPresetRow [data-net-type-preset="CERT Net"]');
    assert.equal(await page.inputValue("#netFormType"), "CERT Net", "Clicking custom CERT Net preset should select CERT Net");
    assert.equal(await page.inputValue("#netFormName"), "Smith County CERT Net", "Clicking custom CERT Net preset should fill default net name");
    assert.equal(await page.inputValue("#netFormFreq"), "444.500", "Clicking custom CERT Net preset should fill default frequency");
    assert.equal(await page.inputValue("#netFormBand"), "70cm", "Clicking custom CERT Net preset should fill default band");
    assert.equal(await page.inputValue("#netFormTone"), "PL 123.0 Hz, +5.000", "Clicking custom CERT Net preset should fill default tone/offset");
    await page.click('[data-close-modal="netModalBackdrop"]');
    await page.waitForSelector("#netModalBackdrop", { state: "hidden" });

    const renderedScript = (await page.textContent("#scriptReaderBody")) || "";
    assert.ok(
      /Time check: \d{2}:\d{2} on \d{4}-\d{2}-\d{2} \([^)]+\) \| Dual: \d{2}:\d{2} .+ \/ \d{2}:\d{2} UTC/.test(renderedScript),
      `Script reader should interpolate LOCAL_TIME, LOCAL_DATE, LOCAL_TZ, and LOCAL_UTC_TIME, got: ${renderedScript}`
    );

    // Verify persistent error acknowledgement dialog & Help modal Bug Report button
    await page.click("#btnShortcuts");
    await page.waitForSelector("#shortcutsBackdrop:not(.hidden)");
    assert.equal(await page.isVisible("#btnHelpReportBug"), true, "Help modal should include Report Bug on GitHub button");
    await page.click('[data-close-modal="shortcutsBackdrop"]');
    await page.waitForSelector("#shortcutsBackdrop", { state: "hidden" });

    await page.evaluate(() => window.showErrorDialog("Restore Failed", "Sample error detail for E2E copy test", "Backup & Restore"));
    await page.waitForSelector("#errorAlertBackdrop:not(.hidden)");
    assert.equal((await page.textContent("#errorAlertMessage"))?.trim(), "Sample error detail for E2E copy test");
    assert.equal(await page.isVisible("#btnErrorCopy"), true, "Error dialog should show Copy Error button");
    assert.equal(await page.isVisible("#btnErrorReportBug"), true, "Error dialog should show Report Bug on GitHub button");
    await page.click("#btnErrorDismiss");
    await page.waitForSelector("#errorAlertBackdrop", { state: "hidden" });

    assert.equal(consoleErrors.length, 0, `Unexpected page errors: ${consoleErrors.join("; ")}`);
    console.log(
      `✅ All W5CDN Net Logger E2E UI tests passed (${uiAudit.checkedIds} element IDs & ${uiAudit.interactiveCount} interactive controls verified)!`
    );
  } finally {
    await browser.close();
    await srv.close();
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
