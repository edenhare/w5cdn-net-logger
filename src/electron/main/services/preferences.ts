/**
 * @file src/electron/main/services/preferences.ts — User preferences persistence and two-way synchronization with W5CDN/shared/config.txt.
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
  SUITE_PREFERENCE_GROUPS,
  normalizeArrlHx,
  readSharedSuitePreferences,
  writeSharedSuitePreferences,
  type NetRollCallSort,
  type NtsPrintLayout,
} from "w5cdn-suite-core";
import {
  DEFAULT_DIGITAL_ROUTING,
  DEFAULT_NCS_SCRIPT,
  DEFAULT_NET_TYPE_DEFAULTS,
  DEFAULT_NWS_CONTACT,
  DEFAULT_PANEL_LAYOUT,
  VALID_BPQ_MSG_TYPES,
  VALID_DIGITAL_TRANSPORTS,
  VALID_MONO_FONTS,
  VALID_SCRIPT_POSITIONS,
  VALID_STATION_MODES,
  VALID_THEMES,
  VALID_TNC_PROTOCOLS,
  VALID_UI_FONTS,
  VALID_WINLINK_MODES,
} from "../../shared/defaults";
import {
  CTRL_CHARS_TEST_RE,
  cleanSingleLine,
  inferBandFromFreq,
  normalizeCallsign,
  sanitizeFolderPath,
  sanitizeHost,
  sanitizeHttpUrl,
  utcNowIso,
} from "../../shared/sanitize";
import {
  ApiError,
  type DigitalRoutingConfig,
  type MonoFontName,
  type NetTypeDefaultEntry,
  type NwsContactConfig,
  type PanelLayoutEntry,
  type PreferencesResponse,
  type QrzVerificationStatus,
  type ScriptPanelOrientation,
  type ScriptPanelPosition,
  type ThemeName,
  type UiFontName,
} from "../../shared/types";
import type { NetLoggerDb } from "../db";

const WINDOWS_ABS_PATH_RE = /^[A-Za-z]:[\\/]|^\\\\/;

/**
 * Parses int setting.
 * @param raw — raw input parameter.
 * @param fallback — fallback input parameter.
 * @param low — low input parameter.
 * @param high — high input parameter.
 */
function parseIntSetting(raw: string | undefined, fallback: number, low: number, high: number): number {
  if (!raw) return fallback;
  const val = Number.parseInt(raw, 10);
  if (!Number.isFinite(val)) return fallback;
  return val >= low && val <= high ? val : fallback;
}

/**
 * Parses JSON object.
 * @param raw — raw input parameter.
 */
function parseJsonObject(raw: unknown): Record<string, unknown> {
  if (typeof raw === "string" && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return {};
}

function cloneDefaultNetTypeDefaults(): Record<string, NetTypeDefaultEntry> {
  const out: Record<string, NetTypeDefaultEntry> = {};
  for (const [netType, defaults] of Object.entries(DEFAULT_NET_TYPE_DEFAULTS)) {
    out[netType] = { ...defaults };
  }
  return out;
}

/**
 * Sanitizes net type defaults, preserving user-added, renamed, and reordered net types.
 * @param raw — raw input parameter.
 */
export function sanitizeNetTypeDefaults(raw: unknown): Record<string, NetTypeDefaultEntry> {
  const data = parseJsonObject(raw);
  const entries = Object.entries(data);
  if (entries.length === 0) {
    return cloneDefaultNetTypeDefaults();
  }
  const out: Record<string, NetTypeDefaultEntry> = {};
  const seenLower = new Set<string>();
  for (const [rawKey, rawVal] of entries) {
    if (Object.keys(out).length >= 50) break;
    const netType = cleanSingleLine(rawKey, 60);
    if (!netType) continue;
    const lower = netType.toLowerCase();
    if (seenLower.has(lower)) continue;
    seenLower.add(lower);

    const defaults = DEFAULT_NET_TYPE_DEFAULTS[netType] || {
      name: "",
      frequency: "",
      band: "",
      mode: "FM",
      tone_offset: "",
    };
    const entry = parseJsonObject(rawVal);
    const freq = cleanSingleLine(entry.frequency ?? defaults.frequency, 60);
    let band = cleanSingleLine(entry.band ?? defaults.band, 20);
    if (freq && !band) band = inferBandFromFreq(freq);
    const mode = cleanSingleLine(entry.mode ?? defaults.mode, 20).toUpperCase() || "FM";
    const tone = cleanSingleLine(entry.tone_offset ?? defaults.tone_offset, 60);
    const name = cleanSingleLine(entry.name ?? defaults.name, 160);
    out[netType] = { name, frequency: freq, band, mode, tone_offset: tone };
  }
  return Object.keys(out).length > 0 ? out : cloneDefaultNetTypeDefaults();
}

/**
 * Sanitizes NWS contact.
 * @param raw — raw input parameter.
 */
export function sanitizeNwsContact(raw: unknown): NwsContactConfig {
  const data = parseJsonObject(raw);
  return {
    wfo_name: cleanSingleLine(data.wfo_name ?? "", 120),
    phone: cleanSingleLine(data.phone ?? "", 80),
    email: cleanSingleLine(data.email ?? "", 160),
    nwschat_url: sanitizeHttpUrl(data.nwschat_url ?? "", "https", 300),
    radio_liaison: cleanSingleLine(data.radio_liaison ?? "", 160),
    winlink_address: cleanSingleLine(data.winlink_address ?? "", 120),
    reporting_notes: String(data.reporting_notes ?? DEFAULT_NWS_CONTACT.reporting_notes)
      .replace(/\x00/g, "")
      .trim()
      .slice(0, 1500),
  };
}

/**
 * Computes digital target flags.
 * @param cfg — cfg input parameter.
 */
export function computeDigitalTargetFlags(cfg: DigitalRoutingConfig): {
  push_method: "bpq_telnet" | "outbox";
  winlink_target_configured: boolean;
  packet_target_configured: boolean;
} {
  const useBpq = (cfg.transport === "bpq_telnet" || cfg.tnc_protocol === "BPQ Telnet") && Boolean(cfg.tnc_host.trim());
  const push_method = useBpq ? "bpq_telnet" : "outbox";
  const winlink_target_configured = Boolean(
    cfg.winlink_enabled && (useBpq || cfg.outbox_dir.trim() || cfg.pat_url.trim() || cfg.winlink_callsign.trim())
  );
  const packet_target_configured = Boolean(
    cfg.packet_enabled && (useBpq || cfg.outbox_dir.trim() || cfg.packet_bbs_call.trim())
  );
  return { push_method, winlink_target_configured, packet_target_configured };
}

/**
 * Sanitizes digital routing.
 * @param raw — raw input parameter.
 */
export function sanitizeDigitalRouting(raw: unknown): DigitalRoutingConfig {
  const data = parseJsonObject(raw);
  let station_mode = String(data.station_mode ?? DEFAULT_DIGITAL_ROUTING.station_mode).trim().toLowerCase();
  if (!VALID_STATION_MODES.has(station_mode)) station_mode = DEFAULT_DIGITAL_ROUTING.station_mode;

  let transport = String(data.transport ?? DEFAULT_DIGITAL_ROUTING.transport).trim().toLowerCase();
  if (!VALID_DIGITAL_TRANSPORTS.has(transport)) transport = DEFAULT_DIGITAL_ROUTING.transport;

  let winlink_mode = String(data.winlink_mode ?? DEFAULT_DIGITAL_ROUTING.winlink_mode).trim();
  if (!VALID_WINLINK_MODES.has(winlink_mode)) winlink_mode = DEFAULT_DIGITAL_ROUTING.winlink_mode;

  let tnc_protocol = String(data.tnc_protocol ?? DEFAULT_DIGITAL_ROUTING.tnc_protocol).trim();
  if (!VALID_TNC_PROTOCOLS.has(tnc_protocol)) tnc_protocol = DEFAULT_DIGITAL_ROUTING.tnc_protocol;

  const tnc_host = sanitizeHost(data.tnc_host ?? DEFAULT_DIGITAL_ROUTING.tnc_host);
  const parsedPort = Number.parseInt(String(data.tnc_port ?? DEFAULT_DIGITAL_ROUTING.tnc_port).trim(), 10);
  const tnc_port = Number.isFinite(parsedPort) && parsedPort >= 1 && parsedPort <= 65535 ? parsedPort : 8080;

  let bpq_nts_msg_type = cleanSingleLine(data.bpq_nts_msg_type ?? DEFAULT_DIGITAL_ROUTING.bpq_nts_msg_type, 8).toUpperCase();
  if (!VALID_BPQ_MSG_TYPES.has(bpq_nts_msg_type)) bpq_nts_msg_type = "SP";

  return {
    winlink_enabled: Boolean(data.winlink_enabled ?? DEFAULT_DIGITAL_ROUTING.winlink_enabled),
    packet_enabled: Boolean(data.packet_enabled ?? DEFAULT_DIGITAL_ROUTING.packet_enabled),
    station_mode: station_mode as DigitalRoutingConfig["station_mode"],
    remote_system_name: cleanSingleLine(data.remote_system_name ?? "", 120),
    remote_contact_method: cleanSingleLine(data.remote_contact_method ?? "", 80),
    remote_operator_call: cleanSingleLine(data.remote_operator_call ?? "", 24).toUpperCase(),
    remote_contact_info: cleanSingleLine(data.remote_contact_info ?? "", 240),
    remote_access_url: sanitizeHttpUrl(data.remote_access_url ?? "", "http", 240),
    transport,
    bpq_user: cleanSingleLine(data.bpq_user ?? "", 40),
    bpq_bbs_cmd: cleanSingleLine(data.bpq_bbs_cmd ?? DEFAULT_DIGITAL_ROUTING.bpq_bbs_cmd, 40).toUpperCase(),
    bpq_nts_msg_type: bpq_nts_msg_type as "SP" | "ST",
    bpq_winlink_prefix: cleanSingleLine(data.bpq_winlink_prefix ?? DEFAULT_DIGITAL_ROUTING.bpq_winlink_prefix, 24).toUpperCase(),
    bpq_webmail_url: sanitizeHttpUrl(data.bpq_webmail_url ?? "", "http", 240),
    winlink_callsign: cleanSingleLine(data.winlink_callsign ?? "", 24).toUpperCase(),
    winlink_mode,
    winlink_frequency: cleanSingleLine(data.winlink_frequency ?? "", 40),
    winlink_digipeater: cleanSingleLine(data.winlink_digipeater ?? "", 60).toUpperCase(),
    winlink_to_default: cleanSingleLine(data.winlink_to_default ?? "", 120),
    packet_bbs_call: cleanSingleLine(data.packet_bbs_call ?? "", 24).toUpperCase(),
    packet_frequency: cleanSingleLine(data.packet_frequency ?? "", 40),
    packet_digipeater: cleanSingleLine(data.packet_digipeater ?? "", 60).toUpperCase(),
    tnc_protocol,
    tnc_host,
    tnc_port,
    serial_port: cleanSingleLine(data.serial_port ?? "", 80),
    pat_url: sanitizeHttpUrl(data.pat_url ?? DEFAULT_DIGITAL_ROUTING.pat_url, "http", 240),
    outbox_dir: sanitizeFolderPath(data.outbox_dir ?? "", 400),
    routing_notes: String(data.routing_notes ?? "").replace(/\x00/g, "").trim().slice(0, 1000),
  };
}

export function normalizeScriptPanelLayout(
  orientation?: string,
  position?: string
): [ScriptPanelOrientation, ScriptPanelPosition] {
  const pos = (position || "").trim().toLowerCase();
  const ori = (orientation || "").trim().toLowerCase();
  if (pos === "left" || pos === "right") {
    return ori === "horizontal" ? ["horizontal", "bottom"] : ["vertical", pos];
  }
  if (pos === "top" || pos === "bottom") {
    return ori === "vertical" ? ["vertical", "right"] : ["horizontal", pos];
  }
  return ori === "horizontal" ? ["horizontal", "bottom"] : ["vertical", "right"];
}

export function sanitizePanelLayout(
  raw: unknown,
  fallbackScriptPosition: ScriptPanelPosition = "right"
): Record<string, PanelLayoutEntry> {
  const data = parseJsonObject(raw);
  const layout: Record<string, PanelLayoutEntry> = {};
  for (const [key, defaults] of Object.entries(DEFAULT_PANEL_LAYOUT)) {
    const entry = parseJsonObject(data[key]);
    const visible = Boolean(entry.visible ?? defaults.visible);
    if (key === "nets") {
      layout[key] = { visible, position: "left" };
    } else if (defaults.position) {
      const defPos = key === "scripts" ? fallbackScriptPosition : defaults.position;
      const candidate = String(entry.position ?? defPos).trim().toLowerCase() as ScriptPanelPosition;
      layout[key] = { visible, position: VALID_SCRIPT_POSITIONS.has(candidate) ? candidate : defPos };
    } else {
      layout[key] = { visible };
    }
  }
  return layout;
}

/**
 * Gets operator call.
 * @param db — DB input parameter.
 * @param env — env input parameter.
 */
export function getOperatorCall(db: NetLoggerDb, env: Record<string, string | undefined> = process.env): string {
  const stored = (db.getStoredSettings().operator_call || "").trim().toUpperCase();
  if (stored) return stored;
  return (env.OPERATOR_CALL || "W5CDN").trim().toUpperCase() || "W5CDN";
}

interface SharedQrzCredentialsPayload {
  qrz_user: string;
  qrz_pass: string;
  qrz_status: QrzVerificationStatus;
  updated_at: string;
}

function normalizeQrzStatus(raw: unknown): QrzVerificationStatus {
  const s = String(raw || "").trim().toLowerCase();
  if (s === "verified") return "verified";
  if (s === "invalid" || s === "failed") return "invalid";
  return "unverified";
}

function getSharedQrzConfigPath(
  db: NetLoggerDb,
  env: Record<string, string | undefined> = process.env
): string {
  return path.join(path.dirname(getRadiogramsDir(db, env)), "qrz-credentials.json");
}

function readSharedQrzCredentials(filePath: string): SharedQrzCredentialsPayload | null {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf-8")) as Record<string, unknown>;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    return {
      qrz_user: cleanSingleLine(raw.qrz_user ?? "", 120),
      qrz_pass: typeof raw.qrz_pass === "string" ? raw.qrz_pass.replace(/[\x00\r\n]/g, "").slice(0, 200) : "",
      qrz_status: normalizeQrzStatus(raw.qrz_status),
      updated_at: typeof raw.updated_at === "string" ? raw.updated_at : "",
    };
  } catch {
    return null;
  }
}

function writeSharedQrzCredentials(filePath: string, payload: SharedQrzCredentialsPayload): void {
  if (!filePath) return;
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmpPath = `${filePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2) + "\n", "utf-8");
    fs.renameSync(tmpPath, filePath);
    if (process.platform !== "win32") {
      try {
        fs.chmodSync(filePath, 0o600);
      } catch {
        // ignore on non-POSIX mounts
      }
    }
  } catch {
    // non-fatal if shared folder is read-only
  }
}

function shouldUseSharedQrz(shared: SharedQrzCredentialsPayload | null, localUpdatedAt: string): boolean {
  if (!shared || !shared.updated_at) return false;
  if (!localUpdatedAt) return true;
  return shared.updated_at > localUpdatedAt;
}

function resolveEffectiveQrzState(
  db: NetLoggerDb,
  env: Record<string, string | undefined> = process.env
): {
  prefUser: string;
  prefPass: string;
  envUser: string;
  envPass: string;
  effectiveUser: string;
  effectivePass: string;
  qrz_source: PreferencesResponse["qrz_source"];
  qrz_configured: boolean;
  qrz_status: QrzVerificationStatus;
  qrz_verified: boolean;
} {
  const stored = db.getStoredSettings();
  const shared = readSharedQrzCredentials(getSharedQrzConfigPath(db, env));
  const useShared = shouldUseSharedQrz(shared, stored.qrz_updated_at || "");

  const prefUser = useShared ? shared!.qrz_user : (stored.qrz_user || "").trim();
  const prefPass = useShared ? shared!.qrz_pass : (stored.qrz_pass || "").trim();
  const envUser = (env.QRZ_USER || "").trim();
  const envPass = (env.QRZ_PASS || "").trim();
  const effectiveUser = prefUser || envUser;
  const effectivePass = prefPass || envPass;
  const qrz_source: PreferencesResponse["qrz_source"] =
    prefUser && prefPass
      ? "preferences"
      : (prefUser || prefPass) && effectiveUser && effectivePass
        ? "mixed"
        : envUser && envPass
          ? "env"
          : "none";

  const rawStatus: QrzVerificationStatus = useShared
    ? shared!.qrz_status
    : stored.qrz_status
      ? normalizeQrzStatus(stored.qrz_status)
      : stored.qrz_verified === "1"
        ? "verified"
        : "unverified";

  const qrz_configured = Boolean(effectiveUser && effectivePass);
  const qrz_status: QrzVerificationStatus =
    rawStatus === "verified" && !qrz_configured ? "unverified" : rawStatus;
  const qrz_verified = Boolean(qrz_configured && qrz_status === "verified");

  return {
    prefUser,
    prefPass,
    envUser,
    envPass,
    effectiveUser,
    effectivePass,
    qrz_source,
    qrz_configured,
    qrz_status,
    qrz_verified,
  };
}

export function getEffectiveQrzCredentials(
  db: NetLoggerDb,
  env: Record<string, string | undefined> = process.env
): [string, string] {
  const qrz = resolveEffectiveQrzState(db, env);
  return [qrz.effectiveUser, qrz.effectivePass];
}

export function recordQrzVerificationResult(
  db: NetLoggerDb,
  ok: boolean,
  env: Record<string, string | undefined> = process.env
): QrzVerificationStatus {
  const now = utcNowIso();
  const qrz = resolveEffectiveQrzState(db, env);
  const nextStatus: QrzVerificationStatus = ok ? "verified" : "invalid";
  db.setSetting("qrz_user", qrz.prefUser, now);
  db.setSetting("qrz_pass", qrz.prefPass, now);
  db.setSetting("qrz_status", nextStatus, now);
  db.setSetting("qrz_verified", ok ? "1" : "0", now);
  db.setSetting("qrz_updated_at", now, now);
  db.persist();
  writeSharedQrzCredentials(getSharedQrzConfigPath(db, env), {
    qrz_user: qrz.effectiveUser,
    qrz_pass: qrz.effectivePass,
    qrz_status: nextStatus,
    updated_at: now,
  });
  return nextStatus;
}

export function syncRestoredSharedSettings(
  db: NetLoggerDb,
  env: Record<string, string | undefined> = process.env
): void {
  const now = utcNowIso();
  const stored = db.getStoredSettings();
  db.setSetting("qrz_updated_at", now, now);
  db.setSetting("digital_routing_updated_at", now, now);
  db.persist();

  const sharedQrzPath = getSharedQrzConfigPath(db, env);
  if (fs.existsSync(sharedQrzPath)) {
    const rawStatus = stored.qrz_status
      ? normalizeQrzStatus(stored.qrz_status)
      : stored.qrz_verified === "1"
        ? "verified"
        : "unverified";
    writeSharedQrzCredentials(sharedQrzPath, {
      qrz_user: (stored.qrz_user || "").trim(),
      qrz_pass: (stored.qrz_pass || "").trim(),
      qrz_status: rawStatus,
      updated_at: now,
    });
  }

  const sharedDigitalPath = getSharedDigitalConfigPath(db, env);
  if (fs.existsSync(sharedDigitalPath)) {
    const localDr = sanitizeDigitalRouting(stored.digital_routing);
    const localPass = (stored.bpq_pass || "").trim();
    writeSharedDigitalRouting(sharedDigitalPath, loggerDigitalToShared(localDr, localPass, now));
  }
}

export function getEffectiveBpqPassword(
  db: NetLoggerDb,
  env: Record<string, string | undefined> = process.env
): string {
  const stored = db.getStoredSettings();
  const shared = readSharedDigitalRouting(getSharedDigitalConfigPath(db, env));
  if (shouldUseSharedDigital(shared, stored.digital_routing_updated_at || "")) {
    return (shared?.bpq_pass || "").trim() || (env.BPQ_PASS || "").trim();
  }
  return (stored.bpq_pass || "").trim() || (env.BPQ_PASS || "").trim();
}

interface SharedDigitalRoutingPayload {
  packet_enabled: boolean;
  winlink_enabled: boolean;
  method: "bpq_telnet" | "pat" | "outbox";
  default_to: string;
  bpq_host: string;
  bpq_port: number;
  bpq_bbs_cmd: string;
  bpq_user: string;
  bpq_pass: string;
  bpq_nts_type: "SP" | "ST";
  bpq_wl_prefix: string;
  bpq_webmail_url: string;
  pat_url: string;
  outbox_dir: string;
  updated_at: string;
}

function getSharedDigitalConfigPath(
  db: NetLoggerDb,
  env: Record<string, string | undefined> = process.env
): string {
  return path.join(path.dirname(getRadiogramsDir(db, env)), "digital-routing.json");
}

function readSharedDigitalRouting(filePath: string): SharedDigitalRoutingPayload | null {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf-8")) as Record<string, unknown>;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const rawMethod = String(raw.method || "bpq_telnet").trim().toLowerCase();
    const method: "bpq_telnet" | "pat" | "outbox" =
      rawMethod === "pat" || rawMethod === "outbox" ? rawMethod : "bpq_telnet";
    const parsedPort = Number.parseInt(String(raw.bpq_port ?? 8010), 10);
    return {
      packet_enabled: Boolean(raw.packet_enabled),
      winlink_enabled: Boolean(raw.winlink_enabled),
      method,
      default_to: cleanSingleLine(raw.default_to ?? "", 120),
      bpq_host: sanitizeHost(raw.bpq_host ?? ""),
      bpq_port: Number.isFinite(parsedPort) && parsedPort >= 1 && parsedPort <= 65535 ? parsedPort : 8010,
      bpq_bbs_cmd: cleanSingleLine(raw.bpq_bbs_cmd ?? "BBS", 40).toUpperCase(),
      bpq_user: cleanSingleLine(raw.bpq_user ?? "", 40),
      bpq_pass: String(raw.bpq_pass ?? "").replace(/[\x00\r\n]/g, ""),
      bpq_nts_type: String(raw.bpq_nts_type ?? "SP").toUpperCase() === "ST" ? "ST" : "SP",
      bpq_wl_prefix: cleanSingleLine(raw.bpq_wl_prefix ?? "RMS:", 24).toUpperCase(),
      bpq_webmail_url: sanitizeHttpUrl(raw.bpq_webmail_url ?? "", "http", 240),
      pat_url: sanitizeHttpUrl(raw.pat_url ?? "", "http", 240),
      outbox_dir: sanitizeFolderPath(raw.outbox_dir ?? "", 400),
      updated_at: String(raw.updated_at ?? "").trim(),
    };
  } catch {
    return null;
  }
}

function writeSharedDigitalRouting(filePath: string, payload: SharedDigitalRoutingPayload): void {
  if (!filePath) return;
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2) + "\n", "utf-8");
    try {
      if (process.platform !== "win32") fs.chmodSync(tmp, 0o600);
    } catch {
      // ignore chmod errors on non-POSIX mounts
    }
    fs.renameSync(tmp, filePath);
  } catch {
    // non-fatal if shared dir is read-only
  }
}

function shouldUseSharedDigital(
  shared: SharedDigitalRoutingPayload | null,
  localUpdatedAt: string
): boolean {
  if (!shared) return false;
  if (!localUpdatedAt) return true;
  return Boolean(shared.updated_at && shared.updated_at > localUpdatedAt);
}

function loggerDigitalToShared(
  dr: DigitalRoutingConfig,
  bpqPass: string,
  updatedAt: string
): SharedDigitalRoutingPayload {
  const method: "bpq_telnet" | "pat" | "outbox" =
    dr.transport === "bpq_telnet" || dr.tnc_protocol === "BPQ Telnet"
      ? "bpq_telnet"
      : dr.transport === "pat" || dr.tnc_protocol === "Pat HTTP"
        ? "pat"
        : "outbox";
  return {
    packet_enabled: Boolean(dr.packet_enabled),
    winlink_enabled: Boolean(dr.winlink_enabled),
    method,
    default_to: dr.winlink_to_default || "",
    bpq_host: method === "bpq_telnet" ? dr.tnc_host || "" : "",
    bpq_port: method === "bpq_telnet" ? dr.tnc_port || 8010 : 8010,
    bpq_bbs_cmd: dr.bpq_bbs_cmd ?? "BBS",
    bpq_user: dr.bpq_user || "",
    bpq_pass: bpqPass || "",
    bpq_nts_type: dr.bpq_nts_msg_type === "ST" ? "ST" : "SP",
    bpq_wl_prefix: dr.bpq_winlink_prefix ?? "RMS:",
    bpq_webmail_url: dr.bpq_webmail_url || "",
    pat_url: dr.pat_url || "",
    outbox_dir: dr.outbox_dir || "",
    updated_at: updatedAt,
  };
}

function mergeSharedDigitalIntoLogger(
  localDr: DigitalRoutingConfig,
  shared: SharedDigitalRoutingPayload
): DigitalRoutingConfig {
  let transport = "bpq_telnet";
  let tnc_protocol = "BPQ Telnet";
  let station_mode: DigitalRoutingConfig["station_mode"] = "remote_lan";
  let tnc_host = localDr.tnc_host;
  let tnc_port = localDr.tnc_port;

  if (shared.method === "bpq_telnet") {
    transport = "bpq_telnet";
    tnc_protocol = "BPQ Telnet";
    tnc_host = shared.bpq_host || "127.0.0.1";
    tnc_port = shared.bpq_port || 8010;
    station_mode =
      tnc_host === "127.0.0.1" || tnc_host.toLowerCase() === "localhost" ? "local" : "remote_lan";
  } else if (shared.method === "pat") {
    transport = "pat";
    tnc_protocol = "Pat HTTP";
    station_mode = /127\.0\.0\.1|localhost/i.test(shared.pat_url || "127.0.0.1") ? "local" : "remote_lan";
  } else {
    transport = shared.winlink_enabled ? "winlink_express" : "packet_bbs";
    tnc_protocol = "None / Manual Relay";
    station_mode = /^\\\\|^\/mnt\/|^\/media\//i.test(shared.outbox_dir || "") ? "remote_lan" : "local";
  }

  return sanitizeDigitalRouting({
    ...localDr,
    packet_enabled: shared.packet_enabled,
    winlink_enabled: shared.winlink_enabled,
    station_mode,
    transport,
    tnc_protocol,
    tnc_host,
    tnc_port,
    bpq_user: shared.bpq_user,
    bpq_bbs_cmd: shared.bpq_bbs_cmd,
    bpq_nts_msg_type: shared.bpq_nts_type,
    bpq_winlink_prefix: shared.bpq_wl_prefix,
    bpq_webmail_url: shared.bpq_webmail_url,
    winlink_to_default: shared.default_to,
    pat_url: shared.pat_url || localDr.pat_url,
    outbox_dir: shared.outbox_dir,
  });
}

export function getRadiogramsDir(
  db: NetLoggerDb,
  env: Record<string, string | undefined> = process.env
): string {
  const stored = (db.getStoredSettings().radiograms_dir || "").trim();
  const configured = sanitizeFolderPath(stored || (env.RADIOGRAMS_DIR || "").trim());
  if (configured) {
    if (process.platform !== "win32" && WINDOWS_ABS_PATH_RE.test(configured)) {
      return path.join(db.baseDir, "radiograms");
    }
    return path.isAbsolute(configured) ? configured : path.join(db.baseDir, configured);
  }
  return path.join(db.baseDir, "radiograms");
}

/**
 * Gets digital outbox dir.
 * @param db — DB input parameter.
 * @param routing — routing input parameter.
 */
export function getDigitalOutboxDir(db: NetLoggerDb, routing?: DigitalRoutingConfig): string {
  const cfg = routing || sanitizeDigitalRouting(db.getStoredSettings().digital_routing);
  const configured = sanitizeFolderPath(cfg.outbox_dir || "");
  if (configured) {
    if (process.platform !== "win32" && WINDOWS_ABS_PATH_RE.test(configured)) {
      return path.join(db.baseDir, "outbox");
    }
    return path.isAbsolute(configured) ? configured : path.join(db.baseDir, configured);
  }
  return path.join(db.baseDir, "outbox");
}

export function getPreferences(
  db: NetLoggerDb,
  env: Record<string, string | undefined> = process.env
): PreferencesResponse {
  const stored = db.getStoredSettings();
  const rawTheme = stored.theme as ThemeName;
  const theme: ThemeName = VALID_THEMES.has(rawTheme) ? rawTheme : "shack-dark";

  const rawUiFont = stored.ui_font as UiFontName;
  const ui_font: UiFontName = VALID_UI_FONTS.has(rawUiFont) ? rawUiFont : "system";

  const rawMonoFont = stored.mono_font as MonoFontName;
  const mono_font: MonoFontName = VALID_MONO_FONTS.has(rawMonoFont) ? rawMonoFont : "cascadia";

  const font_size = parseIntSetting(stored.font_size, 14, 11, 22);
  const callsign_font_size = parseIntSetting(stored.callsign_font_size, 15, 12, 26);

  let [script_panel_orientation, script_panel_position] = normalizeScriptPanelLayout(
    stored.script_panel_orientation,
    stored.script_panel_position
  );
  const panel_layout = sanitizePanelLayout(stored.panel_layout, script_panel_position);
  if (stored.panel_layout && panel_layout.scripts?.position) {
    script_panel_position = panel_layout.scripts.position;
    script_panel_orientation =
      script_panel_position === "top" || script_panel_position === "bottom" ? "horizontal" : "vertical";
  }

  const qrzState = resolveEffectiveQrzState(db, env);

  const rgDir = getRadiogramsDir(db, env);
  const sharedDir = path.dirname(rgDir);
  const sharedCfgPath = path.join(sharedDir, "config.txt");
  const sharedSuite = readSharedSuitePreferences(sharedCfgPath);

  const localDr = sanitizeDigitalRouting(stored.digital_routing);
  const sharedDigital = readSharedDigitalRouting(path.join(sharedDir, "digital-routing.json"));
  const dr = shouldUseSharedDigital(sharedDigital, stored.digital_routing_updated_at || "")
    ? mergeSharedDigitalIntoLogger(localDr, sharedDigital!)
    : localDr;

  const ttlDays = parseIntSetting(stored.lookup_cache_ttl_days || env.LOOKUP_CACHE_TTL_DAYS, sharedSuite.lookup_cache_ttl_days || 30, 1, 365);
  const startMsgNum = parseIntSetting(stored.nts_start_msg_number || env.NTS_START_MSG_NUMBER, sharedSuite.nts_start_msg_number || 1, 1, 999999);
  const rawRollSort = (stored.net_roll_call_sort || env.NET_ROLL_CALL_SORT || sharedSuite.net_roll_call_sort || "checkin_order").trim() as NetRollCallSort;
  const net_roll_call_sort: NetRollCallSort =
    rawRollSort === "callsign_alpha" || rawRollSort === "status_priority" ? rawRollSort : "checkin_order";
  const rawPrintLayout = (stored.nts_default_print_layout || env.NTS_DEFAULT_PRINT_LAYOUT || sharedSuite.nts_default_print_layout || "1up").trim() as NtsPrintLayout;
  const nts_default_print_layout: NtsPrintLayout = rawPrintLayout === "2up" ? "2up" : "1up";
  const rawDefPrec = (stored.nts_default_precedence || env.NTS_DEFAULT_PRECEDENCE || sharedSuite.nts_default_precedence || "R").trim().toUpperCase();
  const nts_default_precedence = (["R", "W", "P", "EMERGENCY"].includes(rawDefPrec) ? rawDefPrec : "R") as PreferencesResponse["nts_default_precedence"];
  const nts_auto_sync_interval_sec = parseIntSetting(
    stored.nts_auto_sync_interval_sec ?? env.NTS_AUTO_SYNC_INTERVAL_SEC,
    sharedSuite.nts_auto_sync_interval_sec ?? 30,
    0,
    3600
  );

  return {
    theme,
    ui_font,
    mono_font,
    font_size,
    callsign_font_size,
    script_panel_orientation,
    script_panel_position,
    panel_layout,
    operator_call: getOperatorCall(db, env),
    operator_name: (stored.operator_name || env.OPERATOR_NAME || sharedSuite.operator_name || "").trim(),
    operator_qth: (stored.operator_qth || env.OPERATOR_QTH || sharedSuite.operator_qth || "").trim(),
    home_grid: (stored.home_grid || env.HOME_GRID || sharedSuite.home_grid || "EM22").trim().toUpperCase(),
    lookup_cache_ttl_days: ttlDays,
    default_secondary_ncs: (stored.default_secondary_ncs || env.DEFAULT_SECONDARY_NCS || "").trim().toUpperCase(),
    net_default_signal_report: (stored.net_default_signal_report || env.NET_DEFAULT_SIGNAL_REPORT || sharedSuite.net_default_signal_report || "59").trim() || "59",
    net_roll_call_sort,
    nts_start_msg_number: startMsgNum,
    nts_default_precedence,
    nts_default_hx: normalizeArrlHx(stored.nts_default_hx || env.NTS_DEFAULT_HX || sharedSuite.nts_default_hx || ""),
    nts_default_print_layout,
    nts_auto_sync_interval_sec,
    qrz_user: qrzState.effectiveUser,
    qrz_pass_set: Boolean(qrzState.effectivePass),
    qrz_source: qrzState.qrz_source,
    qrz_configured: qrzState.qrz_configured,
    qrz_status: qrzState.qrz_status,
    qrz_verified: qrzState.qrz_verified,
    radiograms_dir: rgDir,
    nws_county: (stored.nws_county || env.HOME_COUNTY || "").trim(),
    nws_state: (stored.nws_state || env.HOME_STATE || "").trim().toUpperCase(),
    nws_contact: sanitizeNwsContact(stored.nws_contact),
    net_type_defaults: sanitizeNetTypeDefaults(stored.net_type_defaults),
    digital_routing: {
      ...dr,
      ...computeDigitalTargetFlags(dr),
      bpq_pass_set: Boolean(getEffectiveBpqPassword(db, env)),
    },
    ncs_script: stored.ncs_script !== undefined ? stored.ncs_script : DEFAULT_NCS_SCRIPT,
    preference_groups: SUITE_PREFERENCE_GROUPS,
  };
}

export function updatePreferences(
  db: NetLoggerDb,
  payload: Record<string, unknown>,
  env: Record<string, string | undefined> = process.env
): PreferencesResponse {
  const now = utcNowIso();
  const stored = db.getStoredSettings();

  if (payload.theme !== undefined) {
    if (!VALID_THEMES.has(payload.theme as ThemeName)) throw new ApiError(422, "Invalid theme");
    db.setSetting("theme", String(payload.theme), now);
  }
  if (payload.ui_font !== undefined) {
    if (!VALID_UI_FONTS.has(payload.ui_font as UiFontName)) throw new ApiError(422, "Invalid UI font");
    db.setSetting("ui_font", String(payload.ui_font), now);
  }
  if (payload.mono_font !== undefined) {
    if (!VALID_MONO_FONTS.has(payload.mono_font as MonoFontName)) throw new ApiError(422, "Invalid monospace font");
    db.setSetting("mono_font", String(payload.mono_font), now);
  }
  if (payload.font_size !== undefined) {
    const fs = Number(payload.font_size);
    if (!Number.isInteger(fs) || fs < 11 || fs > 22) throw new ApiError(422, "font_size must be between 11 and 22");
    db.setSetting("font_size", String(fs), now);
  }
  if (payload.callsign_font_size !== undefined) {
    const cs = Number(payload.callsign_font_size);
    if (!Number.isInteger(cs) || cs < 12 || cs > 26) {
      throw new ApiError(422, "callsign_font_size must be between 12 and 26");
    }
    db.setSetting("callsign_font_size", String(cs), now);
  }

  if (payload.panel_layout !== undefined) {
    const sanitized = sanitizePanelLayout(payload.panel_layout);
    db.setSetting("panel_layout", JSON.stringify(sanitized), now);
    if (sanitized.scripts?.position) {
      const pos = sanitized.scripts.position;
      db.setSetting("script_panel_position", pos, now);
      db.setSetting("script_panel_orientation", pos === "top" || pos === "bottom" ? "horizontal" : "vertical", now);
    }
  } else if (payload.script_panel_orientation !== undefined || payload.script_panel_position !== undefined) {
    const [ori, pos] = normalizeScriptPanelLayout(
      payload.script_panel_orientation as string | undefined,
      payload.script_panel_position as string | undefined
    );
    db.setSetting("script_panel_orientation", ori, now);
    db.setSetting("script_panel_position", pos, now);
    const curLayout = sanitizePanelLayout(stored.panel_layout, pos);
    curLayout.scripts = { ...curLayout.scripts, position: pos };
    db.setSetting("panel_layout", JSON.stringify(curLayout), now);
  }

  if (payload.operator_call !== undefined) {
    const raw = String(payload.operator_call || "").trim();
    db.setSetting("operator_call", raw ? normalizeCallsign(raw) : "", now);
  }
  if (payload.operator_name !== undefined) {
    db.setSetting("operator_name", cleanSingleLine(payload.operator_name, 80), now);
  }
  if (payload.operator_qth !== undefined) {
    db.setSetting("operator_qth", cleanSingleLine(payload.operator_qth, 120), now);
  }
  if (payload.home_grid !== undefined) {
    db.setSetting("home_grid", cleanSingleLine(payload.home_grid, 8).toUpperCase(), now);
  }
  if (payload.lookup_cache_ttl_days !== undefined) {
    const ttl = Number(payload.lookup_cache_ttl_days);
    if (Number.isFinite(ttl) && ttl >= 1 && ttl <= 365) {
      db.setSetting("lookup_cache_ttl_days", String(Math.floor(ttl)), now);
    }
  }
  if (payload.default_secondary_ncs !== undefined) {
    const raw = String(payload.default_secondary_ncs || "").trim();
    db.setSetting("default_secondary_ncs", raw ? normalizeCallsign(raw) : "", now);
  }
  if (payload.net_default_signal_report !== undefined) {
    db.setSetting("net_default_signal_report", cleanSingleLine(payload.net_default_signal_report, 20) || "59", now);
  }
  if (payload.net_roll_call_sort !== undefined) {
    const sortVal = String(payload.net_roll_call_sort || "").trim();
    if (["checkin_order", "callsign_alpha", "status_priority"].includes(sortVal)) {
      db.setSetting("net_roll_call_sort", sortVal, now);
    }
  }
  if (payload.nts_start_msg_number !== undefined) {
    const startNum = Number(payload.nts_start_msg_number);
    if (Number.isFinite(startNum) && startNum >= 1 && startNum <= 999999) {
      db.setSetting("nts_start_msg_number", String(Math.floor(startNum)), now);
    }
  }
  if (payload.nts_default_precedence !== undefined) {
    const prec = String(payload.nts_default_precedence || "R").trim().toUpperCase();
    if (["R", "W", "P", "EMERGENCY"].includes(prec)) {
      db.setSetting("nts_default_precedence", prec, now);
    }
  }
  if (payload.nts_default_hx !== undefined) {
    db.setSetting("nts_default_hx", normalizeArrlHx(cleanSingleLine(payload.nts_default_hx, 20)), now);
  }
  if (payload.nts_default_print_layout !== undefined) {
    db.setSetting("nts_default_print_layout", payload.nts_default_print_layout === "2up" ? "2up" : "1up", now);
  }
  if (payload.nts_auto_sync_interval_sec !== undefined) {
    const syncSec = Number(payload.nts_auto_sync_interval_sec);
    if (Number.isFinite(syncSec) && syncSec >= 0 && syncSec <= 3600) {
      db.setSetting("nts_auto_sync_interval_sec", String(Math.floor(syncSec)), now);
    }
  }
  const prevQrzState = resolveEffectiveQrzState(db, env);
  const prevQrzUser = prevQrzState.prefUser;
  const prevQrzPass = prevQrzState.prefPass;
  let nextQrzUser = prevQrzUser;
  let nextQrzPass = prevQrzPass;
  let qrzTouched = false;
  let qrzCredsChanged = false;
  if (payload.qrz_user !== undefined) {
    nextQrzUser = cleanSingleLine(payload.qrz_user, 120);
    if (nextQrzUser !== prevQrzUser) qrzCredsChanged = true;
    db.setSetting("qrz_user", nextQrzUser, now);
    qrzTouched = true;
  }
  if (payload.clear_qrz_pass === true) {
    if (prevQrzPass) qrzCredsChanged = true;
    nextQrzPass = "";
    db.setSetting("qrz_pass", "", now);
    qrzTouched = true;
  } else if (payload.qrz_pass !== undefined) {
    const pass = String(payload.qrz_pass);
    if (/[\x00\r\n]/.test(pass)) throw new ApiError(422, "Password cannot contain newline or NUL characters");
    if (pass) {
      if (pass !== prevQrzPass) qrzCredsChanged = true;
      nextQrzPass = pass;
      db.setSetting("qrz_pass", pass, now);
      qrzTouched = true;
    }
  }
  if (qrzCredsChanged) {
    db.setSetting("qrz_user", nextQrzUser, now);
    db.setSetting("qrz_pass", nextQrzPass, now);
    db.setSetting("qrz_status", "unverified", now);
    db.setSetting("qrz_verified", "0", now);
    db.setSetting("qrz_updated_at", now, now);
    writeSharedQrzCredentials(getSharedQrzConfigPath(db, env), {
      qrz_user: nextQrzUser,
      qrz_pass: nextQrzPass,
      qrz_status: "unverified",
      updated_at: now,
    });
  } else if (qrzTouched && !fs.existsSync(getSharedQrzConfigPath(db, env)) && (nextQrzUser || nextQrzPass)) {
    db.setSetting("qrz_updated_at", now, now);
    writeSharedQrzCredentials(getSharedQrzConfigPath(db, env), {
      qrz_user: nextQrzUser,
      qrz_pass: nextQrzPass,
      qrz_status: prevQrzState.qrz_status,
      updated_at: now,
    });
  }

  if (payload.radiograms_dir !== undefined) {
    const raw = String(payload.radiograms_dir || "").trim();
    if (raw) {
      if (CTRL_CHARS_TEST_RE.test(raw) || raw.split(/[\\/]+/).includes("..")) {
        throw new ApiError(422, "Radiograms folder path cannot contain control characters or '..'");
      }
      db.setSetting("radiograms_dir", raw.slice(0, 400), now);
    } else {
      db.setSetting("radiograms_dir", "", now);
    }
  }

  if (payload.nws_county !== undefined) {
    db.setSetting("nws_county", cleanSingleLine(payload.nws_county, 240), now);
  }
  if (payload.nws_state !== undefined) {
    const st = String(payload.nws_state || "").trim().toUpperCase();
    if (st && !/^[A-Z]{2}$/.test(st)) {
      throw new ApiError(422, "NWS state must be a 2-letter US state code (e.g. TX)");
    }
    db.setSetting("nws_state", st, now);
  }
  if (payload.nws_contact !== undefined) {
    const merged = { ...sanitizeNwsContact(stored.nws_contact), ...parseJsonObject(payload.nws_contact) };
    db.setSetting("nws_contact", JSON.stringify(sanitizeNwsContact(merged)), now);
  }
  if (payload.net_type_defaults !== undefined) {
    const incoming = parseJsonObject(payload.net_type_defaults);
    const validKeys = Object.keys(incoming)
      .map((k) => cleanSingleLine(k, 60))
      .filter(Boolean);
    if (validKeys.length === 0) {
      throw new ApiError(422, "At least one net type is required");
    }
    const lowerSet = new Set<string>();
    for (const key of validKeys) {
      const lower = key.toLowerCase();
      if (lowerSet.has(lower)) {
        throw new ApiError(422, `Duplicate net type: "${key}"`);
      }
      lowerSet.add(lower);
    }
    db.setSetting("net_type_defaults", JSON.stringify(sanitizeNetTypeDefaults(incoming)), now);
  }
  const prevEffectiveDr = (() => {
    const localDr = sanitizeDigitalRouting(stored.digital_routing);
    const sharedDigital = readSharedDigitalRouting(getSharedDigitalConfigPath(db, env));
    return shouldUseSharedDigital(sharedDigital, stored.digital_routing_updated_at || "")
      ? mergeSharedDigitalIntoLogger(localDr, sharedDigital!)
      : localDr;
  })();
  const prevEffectiveBpqPass = getEffectiveBpqPassword(db, env);
  const prevSharedSnapshot = loggerDigitalToShared(prevEffectiveDr, prevEffectiveBpqPass, "");

  let digitalTouched = false;
  let nextDr = prevEffectiveDr;
  let nextBpqPass = prevEffectiveBpqPass;
  if (payload.digital_routing !== undefined) {
    const merged = { ...prevEffectiveDr, ...parseJsonObject(payload.digital_routing) };
    nextDr = sanitizeDigitalRouting(merged);
    db.setSetting("digital_routing", JSON.stringify(nextDr), now);
    digitalTouched = true;
  }
  if (payload.clear_bpq_pass === true) {
    nextBpqPass = "";
    db.setSetting("bpq_pass", "", now);
    digitalTouched = true;
  } else if (payload.bpq_pass !== undefined) {
    const pass = String(payload.bpq_pass);
    if (/[\x00\r\n]/.test(pass)) throw new ApiError(422, "Password cannot contain newline or NUL characters");
    if (pass) {
      nextBpqPass = pass;
      db.setSetting("bpq_pass", pass, now);
      digitalTouched = true;
    }
  }
  if (digitalTouched) {
    const nextSharedSnapshot = loggerDigitalToShared(nextDr, nextBpqPass, "");
    const sharedDigitalPath = getSharedDigitalConfigPath(db, env);
    const changed = JSON.stringify(prevSharedSnapshot) !== JSON.stringify(nextSharedSnapshot);
    if (changed || !fs.existsSync(sharedDigitalPath)) {
      db.setSetting("digital_routing_updated_at", now, now);
      db.setSetting("bpq_pass", nextBpqPass, now);
      writeSharedDigitalRouting(sharedDigitalPath, { ...nextSharedSnapshot, updated_at: now });
    }
  }
  if (payload.ncs_script !== undefined) {
    db.setSetting("ncs_script", String(payload.ncs_script).slice(0, 20000), now);
  }

  db.persist();
  const updated = getPreferences(db, env);
  const sharedCfgPath = path.join(path.dirname(updated.radiograms_dir), "config.txt");
  writeSharedSuitePreferences(sharedCfgPath, {
    operator_call: updated.operator_call,
    operator_name: updated.operator_name || "",
    operator_qth: updated.operator_qth || "",
    home_grid: updated.home_grid || "EM22",
    home_county: updated.nws_county || "Smith",
    home_state: updated.nws_state || "TX",
    lookup_cache_ttl_days: updated.lookup_cache_ttl_days || 30,
    qrz_user: updated.qrz_user || "",
    default_secondary_ncs: updated.default_secondary_ncs || "",
    net_default_signal_report: updated.net_default_signal_report || "59",
    net_roll_call_sort: updated.net_roll_call_sort || "checkin_order",
    nts_start_msg_number: updated.nts_start_msg_number || 1,
    nts_default_precedence: updated.nts_default_precedence || "R",
    nts_default_hx: updated.nts_default_hx || "",
    nts_default_print_layout: updated.nts_default_print_layout || "1up",
    nts_auto_sync_interval_sec: updated.nts_auto_sync_interval_sec ?? 30,
  });
  return updated;
}
