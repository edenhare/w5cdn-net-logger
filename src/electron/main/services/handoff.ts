/**
 * @file src/electron/main/services/handoff.ts — Single-net NCS handoff package export, human-readable briefing, RF-safe compressed transfer block, and UUID-aware import/merge.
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
import crypto from "node:crypto";
import zlib from "node:zlib";
import { VALID_CHECKIN_STATUSES, VALID_RADIOGRAM_PRECEDENCES, VALID_RADIOGRAM_STATUSES } from "../../shared/defaults";
import { cleanSingleLine, inferBandFromFreq, normalizeCallsign, utcNowIso } from "../../shared/sanitize";
import {
  ApiError,
  type CheckinStatus,
  type HandoffBuildResult,
  type HandoffCheckinSnapshot,
  type HandoffImportPreview,
  type HandoffImportResult,
  type HandoffPackageV1,
  type HandoffRadiogramSnapshot,
  type HandoffRollCallState,
  type RadiogramPrecedence,
  type RadiogramStatus,
} from "../../shared/types";
import { NetLoggerDb } from "../db";
import { pushNetReport } from "./digital";
import { getNetDetail, touchOperatorFromCheckin } from "./nets";
import { getOperatorCall } from "./preferences";
import { createRadiogram, listRadiograms, updateRadiogram } from "./radiograms";

export const HANDOFF_SCHEMA = "w5cdn-net-handoff/1" as const;
export const HANDOFF_BEGIN = "-----BEGIN W5CDN NET HANDOFF v1-----";
export const HANDOFF_END = "-----END W5CDN NET HANDOFF-----";
export const MAX_HANDOFF_BYTES = 2 * 1024 * 1024;
const UUID_CLEAN_RE = /^[A-Za-z0-9-]{8,64}$/;

function wrapLines(raw: string, width = 72): string {
  const out: string[] = [];
  for (let i = 0; i < raw.length; i += width) {
    out.push(raw.slice(i, i + width));
  }
  return out.join("\n");
}

function safeCall(raw: unknown, fallback = ""): string {
  const cleaned = cleanSingleLine(raw ?? "", 24).toUpperCase();
  if (!cleaned) return fallback;
  try {
    return normalizeCallsign(cleaned);
  } catch {
    return cleaned.replace(/[^A-Z0-9/-]/g, "").slice(0, 20) || fallback;
  }
}

function buildBriefingText(pkg: HandoffPackageV1): string {
  const net = pkg.net;
  const checkins = pkg.checkins;
  const radiograms = pkg.radiograms;
  const active = checkins.filter((c) => c.status !== "CHECKED_OUT");
  const trafficStations = checkins.filter((c) => c.has_traffic);
  const calledSet = new Set(pkg.roll_call.called_callsigns.map((c) => c.toUpperCase()));
  const uncalledActive = active.filter((c) => !calledSet.has(c.callsign.toUpperCase()));

  const ncsExtra = [net.ncs_name, [net.ncs_qth, net.ncs_grid].filter(Boolean).join(" / ")].filter(Boolean).join(" | ");
  const lines: string[] = [
    "================================================================",
    `NCS HANDOFF BRIEFING — ${net.name}`,
    "================================================================",
    `Net Type:      ${net.net_type}`,
    `Frequency:     ${[net.frequency, net.band, net.mode].filter(Boolean).join(" ") || "Unspecified"}${net.tone_offset ? ` (${net.tone_offset})` : ""}`,
    `Active NCS:    ${net.ncs_call}${ncsExtra ? ` (${ncsExtra})` : ""}`,
    ...(net.secondary_ncs ? [`Secondary NCS: ${net.secondary_ncs}`] : []),
    `Started UTC:   ${net.started_at}`,
    `Handoff UTC:   ${pkg.exported_at} (prepared by ${pkg.exported_by})`,
    `Status:        ${net.ended_at ? `CLOSED (${net.ended_at})` : "OPEN"}`,
    `Stations:      ${checkins.length} total | ${active.length} active | ${trafficStations.length} holding traffic | ${radiograms.length} radiograms`,
    `Roll-Call:     Round ${pkg.roll_call.round} | ${calledSet.size} called | ${uncalledActive.length} uncalled active`,
  ];

  if (uncalledActive.length > 0 && calledSet.size > 0) {
    lines.push(`Next Uncalled: ${uncalledActive.map((c) => c.callsign).join(", ")}`);
  }

  if (net.notes.trim()) {
    lines.push("", "SESSION NOTES & HANDOFF LOG", "---------------------------", net.notes.trim());
  }

  if (trafficStations.length > 0) {
    lines.push("", "STATIONS HOLDING TRAFFIC", "------------------------");
    for (const c of trafficStations) {
      lines.push(
        `- ${c.callsign.padEnd(10)} ${[c.name, c.qth].filter(Boolean).join(" — ")}${c.comments ? ` | ${c.comments.replace(/\s*\r?\n\s*/g, " ; ")}` : ""}`
      );
    }
  }

  if (radiograms.length > 0) {
    lines.push("", "ARRL RADIOGRAMS", "---------------");
    for (const rg of radiograms) {
      lines.push(`- NR ${rg.msg_number} [${rg.precedence}] (${rg.status}) FROM ${rg.station_of_origin} TO ${rg.to_name || "TBD"} ${rg.to_city_state_zip}`.trim());
    }
  }

  lines.push("", "CHECK-IN LOG", "------------");
  checkins.forEach((c, idx) => {
    const t = c.checked_in_at.length >= 16 ? `${c.checked_in_at.slice(11, 16)}Z` : "--:--Z";
    const tfc = c.has_traffic ? " [TFC]" : "";
    const rolled = calledSet.has(c.callsign.toUpperCase()) ? " [✓]" : "";
    const note = c.comments ? ` — ${c.comments.replace(/\s*\r?\n\s*/g, " ; ")}` : "";
    lines.push(
      `${String(idx + 1).padStart(2)}. ${t} ${c.callsign.padEnd(10)} ${c.status.padEnd(11)} ${[c.name, c.qth].filter(Boolean).join(" | ")}${tfc}${rolled}${note}`.trimEnd()
    );
  });

  return lines.join("\n");
}

function encodeHandoffBlock(pkg: HandoffPackageV1): string {
  const jsonBytes = Buffer.from(JSON.stringify(pkg), "utf-8");
  const compressed = zlib.gzipSync(jsonBytes, { level: 9 });
  const digest = crypto.createHash("sha256").update(compressed).digest("hex").slice(0, 16);
  const b64 = wrapLines(compressed.toString("base64"), 72);
  return `${HANDOFF_BEGIN}\nSHA256:${digest}\n${b64}\n${HANDOFF_END}`;
}

/**
 * Builds a complete single-net NCS Handoff package (JSON, human-readable briefing, and RF-safe compressed transfer block).
 */
export function buildHandoffPackage(
  db: NetLoggerDb,
  netId: number,
  opts?: {
    rollRound?: number;
    rollCalledCalls?: string[];
    env?: Record<string, string | undefined>;
  }
): HandoffBuildResult {
  const net = getNetDetail(db, netId);
  let netUuid = (net.net_uuid || "").trim();
  if (!netUuid) {
    netUuid = crypto.randomUUID();
    db.run("UPDATE nets SET net_uuid = ? WHERE id = ?", [netUuid, net.id]);
    db.persist();
  }
  const rgs = listRadiograms(db, netId);
  const roundNum = Number.isFinite(Number(opts?.rollRound)) && Number(opts?.rollRound) >= 1
    ? Math.floor(Number(opts?.rollRound))
    : 1;
  const calledCalls = Array.isArray(opts?.rollCalledCalls)
    ? [...new Set(opts.rollCalledCalls.map((c) => safeCall(c)).filter(Boolean))]
    : [];

  const pkg: HandoffPackageV1 = {
    schema: HANDOFF_SCHEMA,
    exported_at: utcNowIso(),
    exported_by: getOperatorCall(db, opts?.env),
    net: {
      net_uuid: netUuid,
      name: net.name,
      net_type: net.net_type,
      frequency: net.frequency,
      band: net.band,
      mode: net.mode,
      tone_offset: net.tone_offset,
      ncs_call: net.ncs_call,
      ncs_name: net.ncs_name,
      ncs_qth: net.ncs_qth,
      ncs_grid: net.ncs_grid,
      ncs_county: net.ncs_county,
      ncs_state: net.ncs_state,
      secondary_ncs: net.secondary_ncs,
      started_at: net.started_at,
      ended_at: net.ended_at,
      notes: net.notes,
    },
    checkins: (net.checkins || []).map((c) => ({
      callsign: c.callsign,
      name: c.name,
      qth: c.qth,
      grid: c.grid,
      county: c.county,
      state: c.state,
      status: c.status,
      has_traffic: Boolean(c.has_traffic),
      signal_report: c.signal_report,
      comments: c.comments,
      spotter_id: c.spotter_id,
      races_id: c.races_id,
      checked_in_at: c.checked_in_at,
      checked_out_at: c.checked_out_at,
      last_heard_at: c.last_heard_at,
    })),
    radiograms: rgs.map((rg) => ({
      msg_number: rg.msg_number,
      precedence: rg.precedence,
      hx: rg.hx,
      station_of_origin: rg.station_of_origin,
      place_of_origin: rg.place_of_origin,
      time_filed: rg.time_filed,
      date_filed: rg.date_filed,
      to_name: rg.to_name,
      to_address: rg.to_address,
      to_city_state_zip: rg.to_city_state_zip,
      to_phone: rg.to_phone,
      to_email: rg.to_email,
      message_text: rg.message_text,
      signature: rg.signature,
      status: rg.status,
      received_from: rg.received_from,
      received_at: rg.received_at,
      sent_to: rg.sent_to,
      sent_at: rg.sent_at,
      notes: rg.notes,
      created_at: rg.created_at,
    })),
    roll_call: {
      round: roundNum,
      called_callsigns: calledCalls,
    },
  };

  const briefing_text = buildBriefingText(pkg);
  const encoded_block = encodeHandoffBlock(pkg);
  const combined_text = `${briefing_text}\n\n${encoded_block}`;
  const json_text = JSON.stringify(pkg, null, 2);

  const slug = (net.name || "net").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 44) || "net";
  const datePart = (net.started_at || utcNowIso()).slice(0, 10);
  const filename = `handoff_${slug}_${datePart}.w5net.json`;

  return {
    package: pkg,
    briefing_text,
    encoded_block,
    combined_text,
    json_text,
    briefing_bytes: Buffer.byteLength(briefing_text, "utf-8"),
    block_bytes: Buffer.byteLength(encoded_block, "utf-8"),
    combined_bytes: Buffer.byteLength(combined_text, "utf-8"),
    filename,
  };
}

function sanitizePackageObject(raw: unknown): HandoffPackageV1 {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ApiError(422, "Invalid handoff package format.");
  }
  const obj = raw as Record<string, unknown>;
  if (obj.schema !== HANDOFF_SCHEMA) {
    throw new ApiError(422, `Unsupported handoff schema: expected "${HANDOFF_SCHEMA}".`);
  }
  if (!obj.net || typeof obj.net !== "object" || Array.isArray(obj.net)) {
    throw new ApiError(422, "Handoff package is missing net details.");
  }
  const n = obj.net as Record<string, unknown>;
  const name = cleanSingleLine(n.name ?? "", 160);
  if (!name) throw new ApiError(422, "Handoff net name is required.");

  const rawUuid = cleanSingleLine(n.net_uuid ?? "", 64);
  const net_uuid = UUID_CLEAN_RE.test(rawUuid) ? rawUuid : crypto.randomUUID();
  const frequency = cleanSingleLine(n.frequency ?? "", 60);
  let band = cleanSingleLine(n.band ?? "", 20);
  if (frequency && !band) band = inferBandFromFreq(frequency);
  const ncs_call = safeCall(n.ncs_call, "W5CDN");
  const secondary_ncs = safeCall(n.secondary_ncs, "");
  const started_at = cleanSingleLine(n.started_at ?? "", 40) || utcNowIso();
  const ended_at = n.ended_at ? cleanSingleLine(n.ended_at, 40) || null : null;

  const rawCheckins = Array.isArray(obj.checkins) ? obj.checkins : [];
  if (rawCheckins.length > 5000) {
    throw new ApiError(422, "Handoff package exceeds maximum supported check-in count.");
  }
  const checkins: HandoffCheckinSnapshot[] = [];
  for (const item of rawCheckins) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const c = item as Record<string, unknown>;
    const callsign = safeCall(c.callsign);
    if (!callsign) continue;
    const rawStatus = cleanSingleLine(c.status ?? "ACTIVE", 24).toUpperCase() as CheckinStatus;
    const status: CheckinStatus = VALID_CHECKIN_STATUSES.has(rawStatus) ? rawStatus : "ACTIVE";
    const checked_in_at = cleanSingleLine(c.checked_in_at ?? "", 40) || started_at;
    checkins.push({
      callsign,
      name: cleanSingleLine(c.name ?? "", 120),
      qth: cleanSingleLine(c.qth ?? "", 160),
      grid: cleanSingleLine(c.grid ?? "", 12).toUpperCase(),
      county: cleanSingleLine(c.county ?? "", 80),
      state: cleanSingleLine(c.state ?? "", 40).toUpperCase(),
      status,
      has_traffic: Boolean(c.has_traffic),
      signal_report: cleanSingleLine(c.signal_report ?? "", 32),
      comments: String(c.comments ?? "").replace(/\x00/g, "").trim().slice(0, 4000),
      spotter_id: cleanSingleLine(c.spotter_id ?? "", 40).toUpperCase(),
      races_id: cleanSingleLine(c.races_id ?? "", 40).toUpperCase(),
      checked_in_at,
      checked_out_at: c.checked_out_at ? cleanSingleLine(c.checked_out_at, 40) || null : null,
      last_heard_at: cleanSingleLine(c.last_heard_at ?? "", 40) || checked_in_at,
    });
  }

  const rawRgs = Array.isArray(obj.radiograms) ? obj.radiograms : [];
  if (rawRgs.length > 1000) {
    throw new ApiError(422, "Handoff package exceeds maximum supported radiogram count.");
  }
  const radiograms: HandoffRadiogramSnapshot[] = [];
  for (const item of rawRgs) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const r = item as Record<string, unknown>;
    const rawPrec = cleanSingleLine(r.precedence ?? "R", 20).toUpperCase() as RadiogramPrecedence;
    const precedence: RadiogramPrecedence = VALID_RADIOGRAM_PRECEDENCES.has(rawPrec) ? rawPrec : "R";
    const rawSt = cleanSingleLine(r.status ?? "LISTED", 20).toUpperCase() as RadiogramStatus;
    const status: RadiogramStatus = VALID_RADIOGRAM_STATUSES.has(rawSt) ? rawSt : "LISTED";
    radiograms.push({
      msg_number: cleanSingleLine(r.msg_number ?? "", 24).toUpperCase(),
      precedence,
      hx: cleanSingleLine(r.hx ?? "", 24).toUpperCase(),
      station_of_origin: safeCall(r.station_of_origin, ncs_call),
      place_of_origin: cleanSingleLine(r.place_of_origin ?? "", 120).toUpperCase(),
      time_filed: cleanSingleLine(r.time_filed ?? "", 20).toUpperCase(),
      date_filed: cleanSingleLine(r.date_filed ?? "", 24).toUpperCase(),
      to_name: cleanSingleLine(r.to_name ?? "", 160).toUpperCase(),
      to_address: cleanSingleLine(r.to_address ?? "", 200).toUpperCase(),
      to_city_state_zip: cleanSingleLine(r.to_city_state_zip ?? "", 160).toUpperCase(),
      to_phone: cleanSingleLine(r.to_phone ?? "", 60).toUpperCase(),
      to_email: cleanSingleLine(r.to_email ?? "", 160),
      message_text: String(r.message_text ?? "").replace(/\x00/g, "").trim().slice(0, 4000),
      signature: cleanSingleLine(r.signature ?? "", 120).toUpperCase(),
      status,
      received_from: safeCall(r.received_from, ""),
      received_at: cleanSingleLine(r.received_at ?? "", 24).toUpperCase(),
      sent_to: cleanSingleLine(r.sent_to ?? "", 60).toUpperCase(),
      sent_at: cleanSingleLine(r.sent_at ?? "", 24).toUpperCase(),
      notes: String(r.notes ?? "").replace(/\x00/g, "").trim().slice(0, 2000),
      created_at: cleanSingleLine(r.created_at ?? "", 40) || started_at,
    });
  }

  const rawRoll = (obj.roll_call && typeof obj.roll_call === "object" && !Array.isArray(obj.roll_call)
    ? obj.roll_call
    : {}) as Record<string, unknown>;
  const rollRound = Number.isFinite(Number(rawRoll.round)) && Number(rawRoll.round) >= 1
    ? Math.floor(Number(rawRoll.round))
    : 1;
  const rollCalls = Array.isArray(rawRoll.called_callsigns)
    ? [...new Set(rawRoll.called_callsigns.map((c) => safeCall(c)).filter(Boolean))]
    : [];

  return {
    schema: HANDOFF_SCHEMA,
    exported_at: cleanSingleLine(obj.exported_at ?? "", 40) || utcNowIso(),
    exported_by: safeCall(obj.exported_by, ncs_call),
    net: {
      net_uuid,
      name,
      net_type: cleanSingleLine(n.net_type ?? "Club VHF/UHF", 60) || "Club VHF/UHF",
      frequency,
      band,
      mode: cleanSingleLine(n.mode ?? "FM", 20).toUpperCase() || "FM",
      tone_offset: cleanSingleLine(n.tone_offset ?? "", 60),
      ncs_call,
      ncs_name: cleanSingleLine(n.ncs_name ?? "", 120),
      ncs_qth: cleanSingleLine(n.ncs_qth ?? "", 160),
      ncs_grid: cleanSingleLine(n.ncs_grid ?? "", 12).toUpperCase(),
      ncs_county: cleanSingleLine(n.ncs_county ?? "", 80),
      ncs_state: cleanSingleLine(n.ncs_state ?? "", 40).toUpperCase(),
      secondary_ncs: secondary_ncs === ncs_call ? "" : secondary_ncs,
      started_at,
      ended_at,
      notes: String(n.notes ?? "").replace(/\x00/g, "").trim().slice(0, 4000),
    },
    checkins,
    radiograms,
    roll_call: {
      round: rollRound,
      called_callsigns: rollCalls,
    },
  };
}

/**
 * Parses either a `.w5net.json` object/string OR any plain-text message containing a `BEGIN W5CDN NET HANDOFF v1` block.
 */
export function parseHandoffInput(rawInput: unknown): {
  source_format: "json" | "block";
  pkg: HandoffPackageV1;
} {
  if (rawInput && typeof rawInput === "object" && !Array.isArray(rawInput)) {
    return { source_format: "json", pkg: sanitizePackageObject(rawInput) };
  }
  const text = String(rawInput ?? "").trim();
  if (!text) {
    throw new ApiError(422, "Paste a handoff message/block or choose a .w5net.json file.");
  }
  if (Buffer.byteLength(text, "utf-8") > MAX_HANDOFF_BYTES) {
    throw new ApiError(422, "Handoff payload exceeds the 2 MB size limit.");
  }

  // 1. Check for framed compressed block anywhere inside pasted email / Winlink / Packet text
  const beginIdx = text.indexOf(HANDOFF_BEGIN);
  if (beginIdx !== -1) {
    const afterBegin = text.slice(beginIdx + HANDOFF_BEGIN.length);
    const endIdx = afterBegin.indexOf(HANDOFF_END);
    if (endIdx === -1) {
      throw new ApiError(422, "Incomplete handoff block: missing -----END W5CDN NET HANDOFF----- marker.");
    }
    const innerLines = afterBegin
      .slice(0, endIdx)
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    let expectedHash = "";
    const b64Parts: string[] = [];
    for (const line of innerLines) {
      if (line.startsWith("SHA256:")) {
        expectedHash = line.slice("SHA256:".length).trim().toLowerCase();
      } else {
        b64Parts.push(line);
      }
    }
    const b64 = b64Parts.join("").replace(/\s+/g, "");
    if (!b64 || !/^[A-Za-z0-9+/=]+$/.test(b64)) {
      throw new ApiError(422, "Corrupted base64 data inside handoff block.");
    }
    let compressed: Buffer;
    try {
      compressed = Buffer.from(b64, "base64");
    } catch {
      throw new ApiError(422, "Could not decode handoff block.");
    }
    if (expectedHash) {
      const actualHash = crypto.createHash("sha256").update(compressed).digest("hex").slice(0, expectedHash.length);
      if (actualHash !== expectedHash) {
        throw new ApiError(422, "Handoff block failed checksum verification — the message may have been truncated.");
      }
    }
    let jsonBuf: Buffer;
    try {
      jsonBuf = zlib.gunzipSync(compressed, { maxOutputLength: MAX_HANDOFF_BYTES });
    } catch {
      throw new ApiError(422, "Could not decompress handoff block — data may be corrupted or truncated.");
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonBuf.toString("utf-8"));
    } catch {
      throw new ApiError(422, "Decompressed handoff payload is not valid JSON.");
    }
    return { source_format: "block", pkg: sanitizePackageObject(parsed) };
  }

  // 2. Otherwise parse as raw .w5net.json file content
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ApiError(
      422,
      "Could not find a valid W5CDN Net Handoff block or .w5net.json payload in the provided input."
    );
  }
  return { source_format: "json", pkg: sanitizePackageObject(parsed) };
}

function findMatchingNet(db: NetLoggerDb, netUuid: string): HandoffImportPreview["existing_match"] {
  if (!netUuid) return null;
  const row = db.queryOne(
    `SELECT n.*,
       (SELECT COUNT(*) FROM checkins c WHERE c.net_id = n.id) AS checkin_count,
       (SELECT COUNT(*) FROM radiograms r WHERE r.net_id = n.id) AS radiogram_count
     FROM nets n
     WHERE n.net_uuid = ?
     LIMIT 1`,
    [netUuid]
  );
  if (!row) return null;
  const net = NetLoggerDb.mapNet(row);
  return {
    id: net.id,
    net_uuid: net.net_uuid || netUuid,
    name: net.name,
    net_type: net.net_type,
    ncs_call: net.ncs_call,
    started_at: net.started_at,
    ended_at: net.ended_at,
    checkin_count: Number(row.checkin_count || 0),
    radiogram_count: Number(row.radiogram_count || 0),
  };
}

/**
 * Validates and previews a handoff package before import, checking for an existing matching net by `net_uuid`.
 */
export function previewHandoffImport(db: NetLoggerDb, rawInput: unknown): HandoffImportPreview {
  const { source_format, pkg } = parseHandoffInput(rawInput);
  return {
    valid: true,
    source_format,
    package: pkg,
    existing_match: findMatchingNet(db, pkg.net.net_uuid),
  };
}

function mergeComments(existing: string, incoming: string): string {
  const a = existing.trim();
  const b = incoming.trim();
  if (!a) return b;
  if (!b) return a;
  if (b.includes(a)) return b;
  if (a.includes(b)) return a;
  const existingLines = new Set(a.split(/\r?\n/).map((l) => l.trim()).filter(Boolean));
  const extraLines = b.split(/\r?\n/).filter((l) => l.trim() && !existingLines.has(l.trim()));
  return extraLines.length > 0 ? `${a}\n${extraLines.join("\n")}` : a;
}

/**
 * Imports a validated NCS handoff package either by updating a UUID-matched net in place or creating a new net session.
 */
export function importHandoffPackage(
  db: NetLoggerDb,
  rawInput: unknown,
  mode: "update" | "new" = "update"
): HandoffImportResult {
  const { pkg } = parseHandoffInput(rawInput);
  const existingMatch = findMatchingNet(db, pkg.net.net_uuid);
  const now = utcNowIso();
  const n = pkg.net;

  if (mode === "update" && existingMatch) {
    let importedCheckins = 0;
    let updatedCheckins = 0;
    let importedRadiograms = 0;

    db.runInPersistBatch(() => {
      const existingNetRow = db.queryOne("SELECT * FROM nets WHERE id = ?", [existingMatch.id]);
      const existingNet = existingNetRow ? NetLoggerDb.mapNet(existingNetRow) : null;
      const mergedNotes = mergeComments(existingNet?.notes || "", n.notes);

      db.run(
        `UPDATE nets
         SET name = ?, net_type = ?, frequency = ?, band = ?, mode = ?, tone_offset = ?,
             ncs_call = ?, ncs_name = ?, ncs_qth = ?, ncs_grid = ?, ncs_county = ?, ncs_state = ?,
             secondary_ncs = ?, ended_at = ?, notes = ?
         WHERE id = ?`,
        [
          n.name,
          n.net_type,
          n.frequency,
          n.band,
          n.mode,
          n.tone_offset,
          n.ncs_call,
          n.ncs_name,
          n.ncs_qth,
          n.ncs_grid,
          n.ncs_county,
          n.ncs_state,
          n.secondary_ncs,
          n.ended_at,
          mergedNotes,
          existingMatch.id,
        ]
      );

      const curCheckins = db
        .queryAll("SELECT * FROM checkins WHERE net_id = ? ORDER BY id ASC", [existingMatch.id])
        .map(NetLoggerDb.mapCheckin);

      const byExactKey = new Map<string, (typeof curCheckins)[number]>();
      const byCallOnly = new Map<string, Array<(typeof curCheckins)[number]>>();
      for (const ci of curCheckins) {
        const callKey = ci.callsign.toUpperCase();
        byExactKey.set(`${callKey}|${ci.checked_in_at}`, ci);
        const list = byCallOnly.get(callKey) || [];
        list.push(ci);
        byCallOnly.set(callKey, list);
      }

      const incomingCallCounts = new Map<string, number>();
      for (const inc of pkg.checkins) {
        const k = inc.callsign.toUpperCase();
        incomingCallCounts.set(k, (incomingCallCounts.get(k) || 0) + 1);
      }

      for (const inc of pkg.checkins) {
        const callKey = inc.callsign.toUpperCase();
        let target = byExactKey.get(`${callKey}|${inc.checked_in_at}`);
        if (!target && incomingCallCounts.get(callKey) === 1) {
          const matches = byCallOnly.get(callKey) || [];
          if (matches.length === 1) target = matches[0];
        }

        if (target) {
          const mergedCiComments = mergeComments(target.comments, inc.comments);
          db.run(
            `UPDATE checkins
             SET name = ?, qth = ?, grid = ?, county = ?, state = ?, status = ?, has_traffic = ?,
                 signal_report = ?, comments = ?, spotter_id = ?, races_id = ?,
                 checked_out_at = ?, last_heard_at = ?, updated_at = ?
             WHERE id = ?`,
            [
              inc.name || target.name,
              inc.qth || target.qth,
              inc.grid || target.grid,
              inc.county || target.county,
              inc.state || target.state,
              inc.status,
              inc.has_traffic ? 1 : 0,
              inc.signal_report || target.signal_report,
              mergedCiComments,
              inc.spotter_id || target.spotter_id,
              inc.races_id || target.races_id,
              inc.checked_out_at,
              inc.last_heard_at > target.last_heard_at ? inc.last_heard_at : target.last_heard_at,
              now,
              target.id,
            ]
          );
          touchOperatorFromCheckin(
            db,
            {
              callsign: inc.callsign,
              name: inc.name || target.name,
              qth: inc.qth || target.qth,
              grid: inc.grid || target.grid,
              county: inc.county || target.county,
              state: inc.state || target.state,
              spotter_id: inc.spotter_id || target.spotter_id,
              races_id: inc.races_id || target.races_id,
            },
            false
          );
          updatedCheckins += 1;
        } else {
          db.run(
            `INSERT INTO checkins (
               net_id, callsign, name, qth, grid, county, state, status, has_traffic,
               signal_report, comments, spotter_id, races_id, checked_in_at, checked_out_at, last_heard_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              existingMatch.id,
              inc.callsign,
              inc.name,
              inc.qth,
              inc.grid,
              inc.county,
              inc.state,
              inc.status,
              inc.has_traffic ? 1 : 0,
              inc.signal_report,
              inc.comments,
              inc.spotter_id,
              inc.races_id,
              inc.checked_in_at,
              inc.checked_out_at,
              inc.last_heard_at,
              now,
            ]
          );
          touchOperatorFromCheckin(db, inc, true);
          importedCheckins += 1;
        }
      }

      const existingRgs = listRadiograms(db, existingMatch.id);
      const rgKey = (r: { msg_number: string; station_of_origin: string; message_text: string }) =>
        `${r.msg_number.toUpperCase()}|${r.station_of_origin.toUpperCase()}|${r.message_text.trim().toUpperCase()}`;
      const existingRgMap = new Map(existingRgs.map((r) => [rgKey(r), r]));

      for (const rg of pkg.radiograms) {
        const matchRg = existingRgMap.get(rgKey(rg));
        if (matchRg) {
          updateRadiogram(db, matchRg.id, {
            status: rg.status,
            received_from: rg.received_from || matchRg.received_from,
            received_at: rg.received_at || matchRg.received_at,
            sent_to: rg.sent_to || matchRg.sent_to,
            sent_at: rg.sent_at || matchRg.sent_at,
            notes: mergeComments(matchRg.notes, rg.notes),
          });
        } else {
          createRadiogram(db, { ...rg, net_id: existingMatch.id });
          importedRadiograms += 1;
        }
      }
    });

    return {
      action: "updated",
      net: getNetDetail(db, existingMatch.id),
      roll_call: pkg.roll_call,
      imported_checkins: importedCheckins,
      updated_checkins: updatedCheckins,
      imported_radiograms: importedRadiograms,
    };
  }

  // Create a brand-new net session (preserving original net_uuid when first imported on relief NCS,
  // or assigning a new UUID when explicitly duplicating an already-present local net).
  const targetUuid = existingMatch ? crypto.randomUUID() : n.net_uuid;
  let newNetId = 0;

  db.runInPersistBatch(() => {
    db.run(
      `INSERT INTO nets (
         net_uuid, name, net_type, frequency, band, mode, tone_offset,
         ncs_call, ncs_name, ncs_qth, ncs_grid, ncs_county, ncs_state,
         secondary_ncs, started_at, ended_at, notes
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        targetUuid,
        n.name,
        n.net_type,
        n.frequency,
        n.band,
        n.mode,
        n.tone_offset,
        n.ncs_call,
        n.ncs_name,
        n.ncs_qth,
        n.ncs_grid,
        n.ncs_county,
        n.ncs_state,
        n.secondary_ncs,
        n.started_at,
        n.ended_at,
        n.notes,
      ]
    );
    newNetId = db.lastInsertRowId();

    for (const inc of pkg.checkins) {
      db.run(
        `INSERT INTO checkins (
           net_id, callsign, name, qth, grid, county, state, status, has_traffic,
           signal_report, comments, spotter_id, races_id, checked_in_at, checked_out_at, last_heard_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          newNetId,
          inc.callsign,
          inc.name,
          inc.qth,
          inc.grid,
          inc.county,
          inc.state,
          inc.status,
          inc.has_traffic ? 1 : 0,
          inc.signal_report,
          inc.comments,
          inc.spotter_id,
          inc.races_id,
          inc.checked_in_at,
          inc.checked_out_at,
          inc.last_heard_at,
          now,
        ]
      );
      touchOperatorFromCheckin(db, inc, true);
    }

    for (const rg of pkg.radiograms) {
      createRadiogram(db, { ...rg, net_id: newNetId });
    }
  });

  return {
    action: "created",
    net: getNetDetail(db, newNetId),
    roll_call: pkg.roll_call,
    imported_checkins: pkg.checkins.length,
    updated_checkins: 0,
    imported_radiograms: pkg.radiograms.length,
  };
}

/**
 * Pushes a net handoff briefing (and optional compact transfer block) via Winlink or Packet BBS
 * to the relief NCS destination chosen at handoff time.
 */
export async function pushHandoffDigital(
  db: NetLoggerDb,
  netId: number,
  payload: Record<string, unknown>,
  env?: Record<string, string | undefined>
): Promise<Record<string, unknown>> {
  const net = getNetDetail(db, netId);
  const mode = String(payload.mode || "winlink").toLowerCase() === "packet" ? "packet" : "winlink";
  const toAddress = cleanSingleLine(payload.to_address ?? "", 120);
  if (!toAddress) {
    return {
      ok: false,
      message: mode === "packet"
        ? "Enter the Relief NCS Packet BBS callsign or address first."
        : "Enter the Relief NCS Winlink address first.",
    };
  }
  const includeBlock = payload.include_block !== false;
  const built = buildHandoffPackage(db, netId, {
    rollRound: Number(payload.roll_round || 1),
    rollCalledCalls: Array.isArray(payload.roll_called_calls) ? (payload.roll_called_calls as string[]) : [],
    env,
  });
  const body = typeof payload.body === "string" && payload.body.trim()
    ? payload.body
    : (includeBlock ? built.combined_text : built.briefing_text);
  const subject = cleanSingleLine(
    payload.subject || `NCS HANDOFF: ${net.name} (${(net.started_at || utcNowIso()).slice(0, 10)})`,
    80
  );
  return pushNetReport(db, net, {
    mode,
    to_address: toAddress,
    subject,
    body,
  });
}
