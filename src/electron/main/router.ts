/**
 * @file src/electron/main/router.ts — In-process REST-like API router dispatching /api/* requests to Net Logger domain services.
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
import fs from "node:fs";
import path from "node:path";
import {
  type SuiteAppId,
  type SuiteDiscoveryOptions,
  detectInstallMode,
  discoverInstalledSuiteApps,
  launchInstalledSuiteApp,
  registerInstalledSuiteApp,
} from "w5cdn-suite-core";
import { APP_TITLE, APP_VERSION } from "../shared/defaults";
import { cleanSingleLine, utcNowIso } from "../shared/sanitize";
import { ApiError } from "../shared/types";
import { NetLoggerDb } from "./db";
import { exportBackupZip, restoreBackupZip } from "./services/backup";
import { buildGitHubBugReport } from "./services/bugReport";
import {
  getRadiogramDigitalInfo,
  pushNetReport,
  pushRadiogram,
  testDigitalNode,
} from "./services/digital";
import {
  buildHandoffPackage,
  importHandoffPackage,
  previewHandoffImport,
  pushHandoffDigital,
} from "./services/handoff";
import { CallsignLookupService } from "./services/lookup";
import {
  cloneNet,
  closeNet,
  createCheckin,
  createNet,
  deleteCheckin,
  deleteNet,
  getNetDetail,
  handoffNet,
  listNets,
  markCheckinHeard,
  reopenNet,
  updateCheckin,
  updateNet,
} from "./services/nets";
import { NwsWeatherService } from "./services/nws";
import {
  deleteOperator,
  exportOperatorsCsv,
  importOperatorsCsv,
  listOperators,
  upsertOperator,
} from "./services/operators";
import {
  getEffectiveQrzCredentials,
  getOperatorCall,
  getPreferences,
  getRadiogramsDir,
  recordQrzVerificationResult,
  updatePreferences,
} from "./services/preferences";
import {
  buildMonthlyReportPreview,
  cancelRadiogram,
  createMonthlyNetReport,
  createRadiogram,
  deleteRadiogram,
  exportNetRadiogramsText,
  formatRadiogramText,
  getNtsHistory,
  getRadiogram,
  listRadiograms,
  updateRadiogram,
} from "./services/radiograms";
import {
  buildAdifExport,
  buildCsvExport,
  buildIcs214Html,
  buildIcs214Text,
  buildSummaryExport,
} from "./services/reports";
import { createScript, deleteScript, listScripts, updateScript } from "./services/scripts";

/**
 * Data contract and TypeScript shape for API dispatch request.
 */
export interface ApiDispatchRequest {
  method: string;
  path: string;
  body?: unknown;
  binaryBody?: Uint8Array | Buffer | number[];
}

/**
 * Data contract and TypeScript shape for API dispatch response.
 */
export interface ApiDispatchResponse {
  status: number;
  contentType: string;
  headers?: Record<string, string>;
  body: unknown;
  isBinary?: boolean;
}

/**
 * Handles JSON resp.
 * @param body — body input parameter.
 * @param status — status input parameter.
 */
function jsonResp(body: unknown, status = 200): ApiDispatchResponse {
  return { status, contentType: "application/json", body };
}

/**
 * Handles text resp.
 * @param body — body input parameter.
 * @param contentType — content type input parameter.
 * @param headers — headers input parameter.
 */
function textResp(body: string, contentType = "text/plain; charset=utf-8", headers?: Record<string, string>): ApiDispatchResponse {
  return { status: 200, contentType, headers, body };
}

/**
 * Parses JSON body.
 * @param raw — raw input parameter.
 */
function parseJsonBody(raw: unknown): Record<string, unknown> {
  if (raw === undefined || raw === null || raw === "") return {};
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
    } catch {
      throw new ApiError(400, "Invalid JSON request body");
    }
  }
  if (typeof raw === "object") return raw as Record<string, unknown>;
  return {};
}

/**
 * Encapsulates API router state, persistence, and domain operations.
 */
export class ApiRouter {
  readonly db: NetLoggerDb;
  readonly lookup: CallsignLookupService;
  readonly nws: NwsWeatherService;
  readonly env: Record<string, string | undefined>;
  readonly updateCheckFn?: () => Promise<Record<string, unknown>>;
  readonly updateApplyFn?: () => Promise<Record<string, unknown>>;
  readonly updateProgressFn?: () => Record<string, unknown>;
  private suiteDiscoveryOpts: SuiteDiscoveryOptions;

  constructor(
    db: NetLoggerDb,
    opts?: {
      lookup?: CallsignLookupService;
      nws?: NwsWeatherService;
      env?: Record<string, string | undefined>;
      updateCheckFn?: () => Promise<Record<string, unknown>>;
      updateApplyFn?: () => Promise<Record<string, unknown>>;
      updateProgressFn?: () => Record<string, unknown>;
      suiteDiscoveryOptions?: Partial<SuiteDiscoveryOptions>;
    }
  ) {
    this.db = db;
    this.lookup = opts?.lookup || new CallsignLookupService();
    this.nws = opts?.nws || new NwsWeatherService();
    this.env = opts?.env || process.env;
    this.updateCheckFn = opts?.updateCheckFn;
    this.updateApplyFn = opts?.updateApplyFn;
    this.updateProgressFn = opts?.updateProgressFn;
    const distRoot = path.resolve(__dirname, "..", "..");
    const srcRoot = path.resolve(__dirname, "..", "..", "..");
    const projectRoot = fs.existsSync(path.join(distRoot, "package.json")) ? distRoot : srcRoot;
    const sharedDir = path.dirname(getRadiogramsDir(db, this.env));
    this.suiteDiscoveryOpts = {
      currentAppId: "Net-Logger",
      sharedDir,
      workspaceParentDir: path.dirname(projectRoot),
      env: this.env,
      ...opts?.suiteDiscoveryOptions,
    };
    registerInstalledSuiteApp({
      sharedDir,
      appId: "Net-Logger",
      mode: detectInstallMode() === "standalone" ? "packaged" : "source",
      launchPath: detectInstallMode() === "standalone" ? process.execPath : projectRoot,
      version: APP_VERSION,
    });
  }

  /**
   * Sets suite discovery options.
   * @param patch — patch input parameter.
   */
  setSuiteDiscoveryOptions(patch: Partial<SuiteDiscoveryOptions>): void {
    this.suiteDiscoveryOpts = { ...this.suiteDiscoveryOpts, ...patch, currentAppId: "Net-Logger" };
  }

  /**
   * Handles maybe append skywarn NWS alert asynchronously.
   * @param netId — net ID input parameter.
   * @param netType — net type input parameter.
   * @param netName — net name input parameter.
   */
  private async maybeAppendSkywarnNwsAlert(netId: number, netType: string, netName: string): Promise<void> {
    if (!`${netType} ${netName}`.toLowerCase().includes("skywarn")) return;
    const prefs = getPreferences(this.db, this.env);
    if (!prefs.nws_county || !prefs.nws_state) return;
    try {
      const report = await this.nws.getCountyReport(prefs.nws_county, prefs.nws_state);
      const entry = String(report.ncs_comment_entry || "").trim();
      if (!entry) return;
      const ncsCi = this.db.queryOne("SELECT id, comments FROM checkins WHERE net_id = ? ORDER BY id ASC LIMIT 1", [netId]);
      if (ncsCi) {
        const cur = String(ncsCi.comments || "").trim();
        const nextComments = cur ? `${cur}\n${entry}` : entry;
        this.db.run("UPDATE checkins SET comments = ?, updated_at = ? WHERE id = ?", [
          nextComments,
          utcNowIso(),
          Number(ncsCi.id),
        ]);
        this.db.persist();
      }
    } catch {
      // Non-fatal when offline
    }
  }

  /**
   * Dispatchs asynchronously.
   * @param req — req input parameter.
   */
  async dispatch(req: ApiDispatchRequest): Promise<ApiDispatchResponse> {
    const method = (req.method || "GET").toUpperCase();
    const url = new URL(req.path.startsWith("http") ? req.path : `http://local${req.path.startsWith("/") ? req.path : `/${req.path}`}`);
    const pathname = url.pathname;
    const params = url.searchParams;

    try {
      // Health, Client Unload, Config
      if (method === "POST" && pathname === "/api/client/unload") {
        return jsonResp({ ok: true });
      }
      if (method === "GET" && pathname === "/api/health") {
        return jsonResp({ ok: true, version: APP_VERSION });
      }
      if (method === "GET" && pathname === "/api/suite/apps") {
        return jsonResp(discoverInstalledSuiteApps(this.suiteDiscoveryOpts));
      }
      if (method === "POST" && pathname === "/api/suite/launch") {
        const b = parseJsonBody(req.body);
        const targetId = cleanSingleLine(b.app_id, 40) as SuiteAppId;
        const res = launchInstalledSuiteApp(targetId, this.suiteDiscoveryOpts);
        return jsonResp(res, res.ok ? 200 : 400);
      }
      if (method === "GET" && pathname === "/api/config") {
        const prefs = getPreferences(this.db, this.env);
        return jsonResp({
          app_title: APP_TITLE,
          app_version: APP_VERSION,
          operator_call: getOperatorCall(this.db, this.env),
          qrz_configured: prefs.qrz_configured,
          qrz_status: prefs.qrz_status,
          qrz_verified: prefs.qrz_verified,
          qrz_source: prefs.qrz_source,
          radiograms_dir: prefs.radiograms_dir,
          runtime: "electron",
        });
      }

      // Preferences
      if (method === "GET" && pathname === "/api/preferences") {
        return jsonResp(getPreferences(this.db, this.env));
      }
      if (method === "PUT" && pathname === "/api/preferences") {
        const body = parseJsonBody(req.body);
        if (body.qrz_user !== undefined || body.qrz_pass !== undefined || body.clear_qrz_pass) {
          this.lookup.resetQrzSession();
        }
        return jsonResp(updatePreferences(this.db, body, this.env));
      }
      if (method === "POST" && pathname === "/api/preferences/test-qrz") {
        const body = parseJsonBody(req.body);
        const [effUser, effPass] = getEffectiveQrzCredentials(this.db, this.env);
        const user = String(body.qrz_user || effUser || "").trim();
        const pass = String(body.qrz_pass || effPass || "");
        const result = await this.lookup.testQrzCredentials(user, pass);
        const usingEffective = user === effUser && pass === effPass && Boolean(effUser && effPass);
        let qrzStatus = result.ok ? "verified" : "invalid";
        if (usingEffective || (!body.qrz_user && !body.qrz_pass)) {
          qrzStatus = recordQrzVerificationResult(this.db, result.ok, this.env);
        }
        return jsonResp({ ...result, qrz_verified: result.ok, qrz_status: qrzStatus });
      }
      if (method === "POST" && pathname === "/api/preferences/test-digital-node") {
        return jsonResp(await testDigitalNode(this.db, parseJsonBody(req.body)));
      }

      // NWS Skywarn County Weather Report
      if (method === "GET" && pathname === "/api/nws/county-report") {
        const prefs = getPreferences(this.db, this.env);
        let county = cleanSingleLine(params.get("county") || "", 240);
        let state = cleanSingleLine(params.get("state") || "", 8).toUpperCase();
        const saveDefault = params.get("save_default") === "true" || params.get("save_default") === "1";
        if (county && state && saveDefault) {
          updatePreferences(this.db, { nws_county: county, nws_state: state }, this.env);
        }
        if (!county) county = prefs.nws_county;
        if (!state) state = prefs.nws_state;
        const netIdParam = params.get("net_id");
        if ((!county || !state) && netIdParam) {
          const ci = this.db.queryOne<{ county: string; state: string }>(
            "SELECT county, state FROM checkins WHERE net_id = ? AND county != '' AND state != '' ORDER BY id ASC LIMIT 1",
            [Number(netIdParam)]
          );
          if (ci) {
            county = county || ci.county;
            state = state || ci.state.toUpperCase();
          }
        }
        if (!county || !state) {
          return jsonResp({
            needs_location: true,
            county,
            state,
            alert_count: 0,
            alerts: [],
            plain_text: "",
            message: "Enter your County and 2-letter State to fetch NWS Skywarn alerts.",
          });
        }
        return jsonResp(await this.nws.getCountyReport(county, state));
      }

      // Nets CRUD & lifecycle
      if (method === "GET" && pathname === "/api/nets") {
        return jsonResp(listNets(this.db));
      }
      if (method === "POST" && pathname === "/api/nets/handoff-import/preview") {
        const body = parseJsonBody(req.body);
        const raw = body.payload !== undefined ? body.payload : (body.text !== undefined ? body.text : body);
        return jsonResp(previewHandoffImport(this.db, raw));
      }
      if (method === "POST" && pathname === "/api/nets/handoff-import") {
        const body = parseJsonBody(req.body);
        const raw = body.payload !== undefined ? body.payload : (body.text !== undefined ? body.text : body);
        const mode = String(body.mode || "update").toLowerCase() === "new" ? "new" : "update";
        const result = importHandoffPackage(this.db, raw, mode);
        return jsonResp(result, result.action === "created" ? 201 : 200);
      }
      if (method === "POST" && pathname === "/api/nets") {
        const body = parseJsonBody(req.body);
        const created = createNet(this.db, body, this.env);
        await this.maybeAppendSkywarnNwsAlert(created.id, created.net_type, created.name);
        return jsonResp(getNetDetail(this.db, created.id), 201);
      }

      let m = /^\/api\/nets\/(\d+)$/.exec(pathname);
      if (m) {
        const netId = Number(m[1]);
        if (method === "GET") return jsonResp(getNetDetail(this.db, netId));
        if (method === "PATCH") return jsonResp(updateNet(this.db, netId, parseJsonBody(req.body), this.env));
        if (method === "DELETE") {
          deleteNet(this.db, netId);
          return { status: 204, contentType: "application/json", body: null };
        }
      }

      m = /^\/api\/nets\/(\d+)\/(close|reopen|handoff|handoff-package|push-handoff|clone|checkins|push-report)$/.exec(pathname);
      if (m && method === "POST") {
        const netId = Number(m[1]);
        const action = m[2];
        if (action === "close") return jsonResp(closeNet(this.db, netId));
        if (action === "reopen") return jsonResp(reopenNet(this.db, netId));
        if (action === "handoff") return jsonResp(handoffNet(this.db, netId, parseJsonBody(req.body), this.env));
        if (action === "handoff-package") {
          const body = parseJsonBody(req.body);
          return jsonResp(
            buildHandoffPackage(this.db, netId, {
              rollRound: body.roll_round !== undefined ? Number(body.roll_round) : undefined,
              rollCalledCalls: Array.isArray(body.roll_called_calls) ? (body.roll_called_calls as string[]) : undefined,
              env: this.env,
            })
          );
        }
        if (action === "push-handoff") {
          return jsonResp(await pushHandoffDigital(this.db, netId, parseJsonBody(req.body), this.env));
        }
        if (action === "clone") return jsonResp(cloneNet(this.db, netId, parseJsonBody(req.body), this.env), 201);
        if (action === "checkins") return jsonResp(createCheckin(this.db, netId, parseJsonBody(req.body)), 201);
        if (action === "push-report") {
          const netRec = getNetDetail(this.db, netId);
          return jsonResp(await pushNetReport(this.db, netRec, parseJsonBody(req.body)));
        }
      }

      // Check-ins
      m = /^\/api\/checkins\/(\d+)\/heard$/.exec(pathname);
      if (m && method === "POST") {
        return jsonResp(markCheckinHeard(this.db, Number(m[1])));
      }
      m = /^\/api\/checkins\/(\d+)$/.exec(pathname);
      if (m) {
        const ciId = Number(m[1]);
        if (method === "PATCH") return jsonResp(updateCheckin(this.db, ciId, parseJsonBody(req.body)));
        if (method === "DELETE") {
          deleteCheckin(this.db, ciId);
          return { status: 204, contentType: "application/json", body: null };
        }
      }

      // Lookup & Operators Roster
      if (method === "GET" && pathname.startsWith("/api/lookup/")) {
        const call = decodeURIComponent(pathname.slice("/api/lookup/".length));
        const refresh = params.get("refresh") === "true" || params.get("refresh") === "1";
        return jsonResp(await this.lookup.lookup(this.db, call, refresh));
      }
      if (method === "GET" && pathname === "/api/operators") {
        return jsonResp(listOperators(this.db, params.get("q") || "", Number(params.get("limit") || 100)));
      }
      if (method === "GET" && pathname === "/api/operators/export/csv") {
        return textResp(exportOperatorsCsv(this.db), "text/csv; charset=utf-8", {
          "Content-Disposition": 'attachment; filename="w5cdn_operator_roster.csv"',
        });
      }
      if (method === "POST" && pathname === "/api/operators/import/csv") {
        const body = parseJsonBody(req.body);
        return jsonResp(importOperatorsCsv(this.db, String(body.csv_text || "")));
      }
      if (pathname.startsWith("/api/operators/")) {
        const call = decodeURIComponent(pathname.slice("/api/operators/".length));
        if (method === "PUT") return jsonResp(upsertOperator(this.db, call, parseJsonBody(req.body)));
        if (method === "DELETE") {
          deleteOperator(this.db, call);
          return { status: 204, contentType: "application/json", body: null };
        }
      }

      // Scripts
      if (method === "GET" && pathname === "/api/scripts") return jsonResp(listScripts(this.db));
      if (method === "POST" && pathname === "/api/scripts") return jsonResp(createScript(this.db, parseJsonBody(req.body)), 201);
      m = /^\/api\/scripts\/(\d+)$/.exec(pathname);
      if (m) {
        const id = Number(m[1]);
        if (method === "PUT") return jsonResp(updateScript(this.db, id, parseJsonBody(req.body)));
        if (method === "DELETE") {
          deleteScript(this.db, id);
          return { status: 204, contentType: "application/json", body: null };
        }
      }

      // Radiograms & NTS History & Monthly Report
      if (method === "GET" && pathname === "/api/radiograms") {
        const netIdRaw = params.get("net_id");
        const netId = netIdRaw ? Number(netIdRaw) : undefined;
        return jsonResp(listRadiograms(this.db, netId, params.get("status") || ""));
      }
      if (method === "POST" && pathname === "/api/radiograms") {
        return jsonResp(createRadiogram(this.db, parseJsonBody(req.body)), 201);
      }
      if (method === "GET" && pathname === "/api/radiograms/history") {
        return jsonResp(getNtsHistory(this.db, params.get("status") || "", params.get("q") || ""));
      }
      if (method === "GET" && pathname === "/api/radiograms/monthly-report/preview") {
        return jsonResp(buildMonthlyReportPreview(this.db, params.get("month") || ""));
      }
      if (method === "POST" && pathname === "/api/radiograms/monthly-report") {
        return jsonResp(createMonthlyNetReport(this.db, parseJsonBody(req.body)), 201);
      }

      m = /^\/api\/radiograms\/(\d+)\/(cancel|digital|send-bpq-telnet|stage-digital|push|text)$/.exec(pathname);
      if (m) {
        const rgId = Number(m[1]);
        const sub = m[2];
        const rg = getRadiogram(this.db, rgId);
        if (sub === "cancel" && method === "POST") return jsonResp(cancelRadiogram(this.db, rgId));
        if (sub === "digital" && method === "GET") return jsonResp(getRadiogramDigitalInfo(this.db, rg));
        if (sub === "text" && method === "GET") {
          return textResp(formatRadiogramText(rg, getOperatorCall(this.db, this.env)));
        }
        if ((sub === "push" || sub === "send-bpq-telnet" || sub === "stage-digital") && method === "POST") {
          return jsonResp(await pushRadiogram(this.db, rg, parseJsonBody(req.body)));
        }
      }

      m = /^\/api\/radiograms\/(\d+)$/.exec(pathname);
      if (m) {
        const rgId = Number(m[1]);
        if (method === "GET") return jsonResp(getRadiogram(this.db, rgId));
        if (method === "PATCH") return jsonResp(updateRadiogram(this.db, rgId, parseJsonBody(req.body)));
        if (method === "DELETE") {
          deleteRadiogram(this.db, rgId);
          return { status: 204, contentType: "application/json", body: null };
        }
      }

      // Net Exports (CSV, ADIF, Summary, Radiograms, ICS-214)
      m = /^\/api\/nets\/(\d+)\/export\/(csv|adif|summary|radiograms|ics214)$/.exec(pathname);
      if (m && method === "GET") {
        const netId = Number(m[1]);
        const kind = m[2];
        const net = getNetDetail(this.db, netId);
        const checkins = net.checkins || [];
        if (kind === "csv") return textResp(buildCsvExport(net, checkins), "text/csv; charset=utf-8");
        if (kind === "adif") return textResp(buildAdifExport(net, checkins), "text/plain; charset=utf-8");
        if (kind === "summary") {
          const rgs = listRadiograms(this.db, netId);
          return textResp(buildSummaryExport(net, checkins, rgs));
        }
        if (kind === "radiograms") return textResp(exportNetRadiogramsText(this.db, netId));
        if (kind === "ics214") {
          const fmt = (params.get("format") || "text").toLowerCase();
          if (fmt === "html") return textResp(buildIcs214Html(net, checkins), "text/html; charset=utf-8");
          return textResp(buildIcs214Text(net, checkins));
        }
      }

      // Backup & Restore ZIP
      if (method === "GET" && pathname === "/api/backup/export") {
        const zipBuf = await exportBackupZip(this.db, this.env);
        return {
          status: 200,
          contentType: "application/zip",
          headers: { "Content-Disposition": `attachment; filename="w5cdn_net_logger_backup_${utcNowIso().slice(0, 10)}.zip"` },
          body: Array.from(zipBuf),
          isBinary: true,
        };
      }
      if (method === "POST" && pathname === "/api/backup/restore") {
        const rawBytes = req.binaryBody
          ? Buffer.from(req.binaryBody)
          : Buffer.isBuffer(req.body)
            ? req.body
            : req.body instanceof Uint8Array
              ? Buffer.from(req.body)
              : Buffer.alloc(0);
        const res = await restoreBackupZip(this.db, rawBytes, this.env);
        this.lookup.resetQrzSession();
        return jsonResp(res);
      }

      if (method === "POST" && pathname === "/api/diagnostics/bug-report") {
        const body = parseJsonBody(req.body);
        const report = buildGitHubBugReport({
          appName: APP_TITLE,
          appVersion: APP_VERSION,
          title: typeof body.title === "string" ? body.title : undefined,
          errorMessage: typeof body.error === "string" ? body.error : undefined,
          context: typeof body.context === "string" ? body.context : undefined,
          logDirs: [this.db.baseDir],
        });
        return jsonResp(report);
      }

      // Updates
      if (method === "GET" && pathname === "/api/update/check") {
        if (this.updateCheckFn) return jsonResp(await this.updateCheckFn());
        return jsonResp({
          online: true,
          repo: "edenhare/w5cdn-net-logger",
          install_mode: "electron",
          current_version: APP_VERSION,
          latest_version: APP_VERSION,
          update_available: false,
          can_self_update: false,
          release_url: "https://github.com/edenhare/w5cdn-net-logger/releases",
          message: `W5CDN Net Logger v${APP_VERSION} is up to date.`,
        });
      }
      if (method === "GET" && pathname === "/api/update/progress") {
        if (this.updateProgressFn) return jsonResp(this.updateProgressFn());
        return jsonResp({ stage: "idle", percent: null, downloaded_bytes: 0, total_bytes: 0, message: "" });
      }
      if (method === "POST" && pathname === "/api/update/apply") {
        if (this.updateApplyFn) return jsonResp(await this.updateApplyFn());
        return jsonResp({
          ok: false,
          message: "Use GitHub Releases or Electron auto-updater to install updates.",
        });
      }

      throw new ApiError(404, `Route not found: ${method} ${pathname}`);
    } catch (err) {
      if (err instanceof ApiError) {
        return jsonResp({ detail: err.message }, err.status);
      }
      return jsonResp({ detail: err instanceof Error ? err.message : String(err) }, 500);
    }
  }
}
