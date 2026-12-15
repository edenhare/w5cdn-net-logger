/**
 * @file tests/electron/ui_integrity.test.ts — Automated test suite (ui_integrity.test.ts).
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
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "..", "..");
const STATIC_DIR = fs.existsSync(path.join(ROOT, "src", "static"))
  ? path.join(ROOT, "src", "static")
  : path.join(ROOT, "src", "net_logger", "static");

const INDEX_HTML = path.join(STATIC_DIR, "index.html");
const STYLES_CSS = path.join(STATIC_DIR, "styles.css");
const APP_JS = path.join(STATIC_DIR, "app.js");

describe("Static UI integrity, theme hygiene, and JS safety", () => {
  it("verifies all DOM IDs referenced in app.js exist in index.html without duplicates", () => {
    const html = fs.readFileSync(INDEX_HTML, "utf-8");
    const script = fs.readFileSync(APP_JS, "utf-8");

    const ids = new Set<string>();
    const dupes: string[] = [];
    for (const m of html.matchAll(/\bid="([A-Za-z0-9_-]+)"/g)) {
      if (ids.has(m[1])) dupes.push(m[1]);
      ids.add(m[1]);
    }
    expect(dupes).toEqual([]);

    const dynamicIds = new Set<string>();
    for (const m of script.matchAll(/\.id\s*=\s*["']([A-Za-z0-9_-]+)["']/g)) {
      dynamicIds.add(m[1]);
    }

    const missing: string[] = [];
    for (const m of script.matchAll(/(?:\$|getElementById)\(\s*["']([A-Za-z0-9_-]+)["']\s*\)/g)) {
      if (!ids.has(m[1]) && !dynamicIds.has(m[1])) missing.push(m[1]);
    }
    expect([...new Set(missing)]).toEqual([]);
  });

  it("enforces HTML safety, spellcheck on traffic fields, and right-edge row padding", () => {
    const html = fs.readFileSync(INDEX_HTML, "utf-8");
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
    expect(html).not.toMatch(/(?:href|src)\s*=\s*["']\s*javascript:/i);

    for (const id of [
      "inComments",
      "netFormNotes",
      "editComments",
      "quickNoteText",
      "rgMessageText",
      "rgNotes",
      "mrMessageText",
    ]) {
      const tagMatch = new RegExp(`<[^>]*id="${id}"[^>]*>`, "i").exec(html);
      expect(tagMatch, `Missing input #${id}`).not.toBeNull();
      expect(tagMatch![0]).toContain('spellcheck="true"');
    }

    for (const id of [
      "btnQuickNoteRadiogram",
      "quickNoteRgBadge",
      "btnSaveAndAddAnotherRg",
      "suiteAppSwitcher",
      "prefTabOperator",
      "prefTabNts",
      "prefTabQrz",
      "prefTabSkywarn",
      "prefTabBackup",
      "prefTabUpdates",
      "qrzStatusPill",
      "btnUpdateBanner",
      "btnDeleteNet",
      "btnNetFormDelete",
      "deleteNetBackdrop",
      "btnConfirmDeleteNet",
      "handoffNcsName",
      "btnShareHandoff",
      "btnSidebarImportHandoff",
      "btnEmptyImportHandoff",
      "handoffDeliveryPath",
      "handoffDeliveryDest",
      "shareHandoffBackdrop",
      "shareHandoffPath",
      "shareHandoffText",
      "importHandoffBackdrop",
      "importHandoffInput",
      "importHandoffMatchBox",
      "btnConfirmImportHandoff",
      "handoffNcsQth",
      "handoffNcsGrid",
      "netFormNcsName",
      "netFormNcsQth",
      "netFormNcsGrid",
      "panelNets",
      "editLookupStatus",
      "btnAddNetType",
      "btnResetNetTypes",
      "emptyPresetsRow",
      "netPresetRow",
    ]) {
      expect(html).toContain(`id="${id}"`);
    }
    expect(html).not.toContain('id="netsDrawerBackdrop"');
    expect(html).not.toContain('id="btnOpenNtsHistory"');
    expect(html).not.toContain('id="panelNtsHistory"');
    expect(html).toContain('id="panelNets" data-panel-id="nets"');

    const prefTabOpStart = html.indexOf('id="prefTabOperator"');
    const prefTabNtsStart = html.indexOf('id="prefTabNts"');
    const prefTabQrzStart = html.indexOf('id="prefTabQrz"');
    const prefTabSkywarnStart = html.indexOf('id="prefTabSkywarn"');
    const prefTabBackupStart = html.indexOf('id="prefTabBackup"');
    const prefTabUpdatesStart = html.indexOf('id="prefTabUpdates"');
    const prefTabNetDefStart = html.indexOf('id="prefTabNetDefaults"');
    const opSlice = html.slice(prefTabOpStart, prefTabNtsStart);
    const qrzSlice = html.slice(prefTabQrzStart, prefTabSkywarnStart);
    const skywarnSlice = html.slice(prefTabSkywarnStart, prefTabBackupStart);
    const backupSlice = html.slice(prefTabBackupStart, prefTabUpdatesStart);
    const updatesSlice = html.slice(prefTabUpdatesStart, prefTabNetDefStart);
    expect(opSlice).not.toContain("ALL 3 APPS");
    expect(opSlice).not.toContain("Synchronized across Net Logger");
    expect(opSlice).not.toContain('id="prefLookupCacheTtl"');
    expect(qrzSlice).not.toContain("ALL 3 APPS");
    expect(qrzSlice).toContain('id="qrzStatusPill"');
    expect(qrzSlice).toContain('id="prefLookupCacheTtl"');
    expect(skywarnSlice).toContain('id="prefNwsCounty"');
    expect(backupSlice).toContain('id="btnDownloadBackup"');
    expect(updatesSlice).toContain('id="updateSectionCard"');

    const topbarMatch = /<header class="topbar">([\s\S]*?)<\/header>/i.exec(html);
    expect(topbarMatch).not.toBeNull();
    expect(topbarMatch![1]).not.toContain("suiteAppSwitcher");
    expect(topbarMatch![1]).not.toContain("suite-switcher");

    const navRailMatch = /<nav class="nav-rail"[\s\S]*?<\/nav>/i.exec(html);
    expect(navRailMatch).not.toBeNull();
    const newNetIdx = navRailMatch![0].indexOf('id="btnNewNet"');
    const netsIdx = navRailMatch![0].indexOf('id="btnToggleSidebar"');
    expect(newNetIdx).toBeGreaterThan(-1);
    expect(netsIdx).toBeGreaterThan(newNetIdx);
    const switcherIdx = navRailMatch![0].indexOf('id="suiteAppSwitcher"');
    const helpIdx = navRailMatch![0].indexOf('id="btnShortcuts"');
    expect(switcherIdx).toBeGreaterThan(-1);
    expect(helpIdx).toBeGreaterThan(switcherIdx);

    const css = fs.readFileSync(STYLES_CSS, "utf-8");
    const colAct = /\.col-actions\s*\{([^}]+)\}/.exec(css);
    expect(colAct).not.toBeNull();
    const padMatch = /padding-right\s*:\s*(\d+)px/.exec(colAct![1]);
    expect(padMatch).not.toBeNull();
    expect(Number(padMatch![1])).toBeGreaterThanOrEqual(20);
  });

  it("forbids hardcoded colors outside theme blocks and dangerous JS sinks", () => {
    const css = fs.readFileSync(STYLES_CSS, "utf-8");
    const stripped = css
      .replace(/:root[^{]*\{[^}]*\}/g, "")
      .replace(/\.theme-swatch[^{]*\{[^}]*\}/g, "")
      .replace(/\/\*[\s\S]*?\*\//g, "");
    expect(stripped.match(/#[0-9a-fA-F]{3,8}\b/g)).toBeNull();
    expect(stripped.match(/rgba?\([^)]+\)/g)).toBeNull();

    const script = fs.readFileSync(APP_JS, "utf-8");
    expect(script).not.toMatch(/\beval\s*\(/);
    expect(script).not.toMatch(/\bnew\s+Function\s*\(/);
    expect(script).not.toMatch(/\bdocument\.write\s*\(/);
    execFileSync(process.execPath, ["--check", APP_JS]);
  });

  it("ensures Linux launcher scripts exist and use LF line endings", () => {
    for (const rel of ["start.sh", "scripts/install_linux_desktop.sh"]) {
      const p = path.join(ROOT, rel);
      expect(fs.existsSync(p), `Missing ${rel}`).toBe(true);
      const raw = fs.readFileSync(p, "utf-8");
      expect(raw.includes("\r\n"), `${rel} contains CRLF`).toBe(false);
    }
  });
});
