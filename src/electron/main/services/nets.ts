/**
 * @file src/electron/main/services/nets.ts — Net session lifecycle service: start, clone, NCS handoff, close/reopen, and station check-in CRUD.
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
import path from "node:path";
import { readSharedOperatorCache } from "w5cdn-suite-core";
import { VALID_CHECKIN_STATUSES } from "../../shared/defaults";
import {
  baseCallsign,
  cleanSingleLine,
  inferBandFromFreq,
  normalizeCallsign,
  utcNowIso,
} from "../../shared/sanitize";
import {
  ApiError,
  type CheckinRecord,
  type CheckinStatus,
  type NetRecord,
} from "../../shared/types";
import { NetLoggerDb } from "../db";
import { getOperatorCall, getPreferences } from "./preferences";

interface NcsProfile {
  name: string;
  qth: string;
  grid: string;
  county: string;
  state: string;
  spotter_id: string;
  races_id: string;
}

function readLocalNcsFallback(
  db: NetLoggerDb,
  callsign: string,
  netId?: number,
  env: Record<string, string | undefined> = process.env
): NcsProfile {
  const norm = callsign.trim().toUpperCase();
  const base = baseCallsign(norm);
  const existingCiRow =
    netId !== undefined
      ? db.queryOne(
          "SELECT * FROM checkins WHERE net_id = ? AND UPPER(callsign) = UPPER(?) ORDER BY id ASC LIMIT 1",
          [netId, norm]
        )
      : null;
  const existingCi = existingCiRow ? NetLoggerDb.mapCheckin(existingCiRow) : null;

  const opRow = db.queryOne("SELECT * FROM operators WHERE callsign IN (?, ?) LIMIT 1", [norm, base]);
  const op = opRow ? NetLoggerDb.mapOperator(opRow) : null;

  const prefs = getPreferences(db, env);
  const sharedDir = path.dirname(prefs.radiograms_dir || db.baseDir);
  const shared = readSharedOperatorCache(sharedDir, base, prefs.lookup_cache_ttl_days || 30);

  const isLocalOp = norm === getOperatorCall(db, env).toUpperCase();
  const prefName = isLocalOp ? cleanSingleLine(prefs.operator_name ?? "", 120) : "";
  const prefQth = isLocalOp ? cleanSingleLine(prefs.operator_qth ?? "", 160) : "";
  const prefGrid = isLocalOp ? cleanSingleLine(prefs.home_grid ?? "", 12).toUpperCase() : "";
  const prefCounty = isLocalOp ? cleanSingleLine(prefs.nws_county ?? "", 80) : "";
  const prefState = isLocalOp ? cleanSingleLine(prefs.nws_state ?? "", 40).toUpperCase() : "";

  return {
    name: existingCi?.name || op?.preferred_name || op?.name || shared?.name || prefName || "",
    qth: existingCi?.qth || op?.qth || shared?.qth || shared?.city_state_zip || prefQth || "",
    grid: (existingCi?.grid || op?.grid || shared?.grid || prefGrid || "").toUpperCase(),
    county: existingCi?.county || op?.county || shared?.county || prefCounty || "",
    state: (existingCi?.state || op?.state || shared?.state || prefState || "").toUpperCase(),
    spotter_id: existingCi?.spotter_id || op?.spotter_id || "",
    races_id: existingCi?.races_id || op?.races_id || "",
  };
}

function resolveNcsProfile(
  db: NetLoggerDb,
  callsign: string,
  payload: Record<string, unknown>,
  opts?: {
    netId?: number;
    env?: Record<string, string | undefined>;
    existingSameCallNet?: NetRecord | null;
    allowShortAliases?: boolean;
  }
): NcsProfile {
  const fallback = readLocalNcsFallback(db, callsign, opts?.netId, opts?.env);
  const sameNet = opts?.existingSameCallNet || null;
  const pickField = (
    primaryKey: string,
    aliasKey: string,
    maxLen: number,
    fallbackVal: string,
    existingNetVal: string,
    upper = false
  ): string => {
    const hasPrimary = payload[primaryKey] !== undefined;
    const hasAlias = Boolean(opts?.allowShortAliases && payload[aliasKey] !== undefined);
    if (hasPrimary || hasAlias) {
      const raw = hasPrimary ? payload[primaryKey] : payload[aliasKey];
      const cleaned = cleanSingleLine(raw ?? "", maxLen);
      const val = upper ? cleaned.toUpperCase() : cleaned;
      if (val) return val;
      // When editing the SAME NCS, allow explicit clearing; when changing NCS, fall back to resolved profile
      if (sameNet) return "";
      return fallbackVal;
    }
    if (sameNet) {
      return existingNetVal || fallbackVal;
    }
    return fallbackVal;
  };

  return {
    name: pickField("ncs_name", "name", 120, fallback.name, sameNet?.ncs_name || ""),
    qth: pickField("ncs_qth", "qth", 160, fallback.qth, sameNet?.ncs_qth || ""),
    grid: pickField("ncs_grid", "grid", 12, fallback.grid, sameNet?.ncs_grid || "", true),
    county: pickField("ncs_county", "county", 80, fallback.county, sameNet?.ncs_county || ""),
    state: pickField("ncs_state", "state", 40, fallback.state, sameNet?.ncs_state || "", true),
    spotter_id: fallback.spotter_id,
    races_id: fallback.races_id,
  };
}

function syncNcsCheckin(
  db: NetLoggerDb,
  netId: number,
  callsign: string,
  profile: NcsProfile,
  roleComment: string,
  opts?: { reactivate?: boolean; overwriteBlank?: boolean; appendComment?: string; now?: string }
): void {
  const now = opts?.now || utcNowIso();
  const existingRow = db.queryOne(
    "SELECT * FROM checkins WHERE net_id = ? AND UPPER(callsign) = UPPER(?) ORDER BY id ASC LIMIT 1",
    [netId, callsign]
  );
  if (existingRow) {
    const cur = NetLoggerDb.mapCheckin(existingRow);
    const nextName = opts?.overwriteBlank ? profile.name : profile.name || cur.name;
    const nextQth = opts?.overwriteBlank ? profile.qth : profile.qth || cur.qth;
    const nextGrid = opts?.overwriteBlank ? profile.grid : profile.grid || cur.grid;
    const nextCounty = opts?.overwriteBlank ? profile.county : profile.county || cur.county;
    const nextState = opts?.overwriteBlank ? profile.state : profile.state || cur.state;
    const nextStatus = opts?.reactivate && cur.status === "CHECKED_OUT" ? "ACTIVE" : cur.status;
    const nextCheckedOut = opts?.reactivate && cur.status === "CHECKED_OUT" ? null : cur.checked_out_at;
    let nextComments = cur.comments;
    if (opts?.appendComment) {
      const noteLine = opts.appendComment.trim();
      if (noteLine && !cur.comments.includes(noteLine)) {
        nextComments = cur.comments.trim() ? `${cur.comments.trim()}\n${noteLine}` : noteLine;
      }
    }
    db.run(
      `UPDATE checkins
       SET name = ?, qth = ?, grid = ?, county = ?, state = ?,
           status = ?, comments = ?, checked_out_at = ?, last_heard_at = ?, updated_at = ?
       WHERE id = ?`,
      [
        nextName,
        nextQth,
        nextGrid,
        nextCounty,
        nextState,
        nextStatus,
        nextComments,
        nextCheckedOut,
        now,
        now,
        cur.id,
      ]
    );
    touchOperatorFromCheckin(
      db,
      {
        callsign,
        name: nextName,
        qth: nextQth,
        grid: nextGrid,
        county: nextCounty,
        state: nextState,
        spotter_id: cur.spotter_id || profile.spotter_id,
        races_id: cur.races_id || profile.races_id,
      },
      false
    );
    return;
  }

  const initialComment = (opts?.appendComment || "").trim() || roleComment;
  db.run(
    `INSERT INTO checkins (
       net_id, callsign, name, qth, grid, county, state, status, has_traffic,
       signal_report, comments, spotter_id, races_id, checked_in_at, checked_out_at, last_heard_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, 'ACTIVE', 0, '', ?, ?, ?, ?, NULL, ?, ?)`,
    [
      netId,
      callsign,
      profile.name,
      profile.qth,
      profile.grid,
      profile.county,
      profile.state,
      initialComment,
      profile.spotter_id,
      profile.races_id,
      now,
      now,
      now,
    ]
  );
  touchOperatorFromCheckin(
    db,
    {
      callsign,
      name: profile.name,
      qth: profile.qth,
      grid: profile.grid,
      county: profile.county,
      state: profile.state,
      spotter_id: profile.spotter_id,
      races_id: profile.races_id,
    },
    true
  );
}

function updateOutgoingNcsComment(
  db: NetLoggerDb,
  netId: number,
  outgoingCall: string,
  nextSecondaryCall: string,
  now: string
): void {
  const outRow = db.queryOne(
    "SELECT id, comments FROM checkins WHERE net_id = ? AND UPPER(callsign) = UPPER(?) ORDER BY id ASC LIMIT 1",
    [netId, outgoingCall]
  );
  if (!outRow) return;
  const curComment = String(outRow.comments || "").trim();
  if (curComment === "Net Control Station (NCS)" || curComment === "Relief Net Control Station (NCS)") {
    const nextComment =
      nextSecondaryCall && outgoingCall.toUpperCase() === nextSecondaryCall.toUpperCase()
        ? "Secondary NCS / Logger"
        : "Former Net Control Station (NCS)";
    db.run("UPDATE checkins SET comments = ?, updated_at = ? WHERE id = ?", [
      nextComment,
      now,
      Number(outRow.id),
    ]);
  }
}

/**
 * Parses ISO UTC.
 * @param raw — raw input parameter.
 */
export function parseIsoUtc(raw: string | null | undefined): Date | null {
  if (!raw) return null;
  const ms = Date.parse(raw);
  return Number.isNaN(ms) ? null : new Date(ms);
}

export function computeOperatorHours(
  net: Pick<NetRecord, "ended_at">,
  checkins: Array<Pick<CheckinRecord, "checked_in_at" | "checked_out_at">>,
  nowDt: Date = new Date()
): number {
  const refEnd = parseIsoUtc(net.ended_at) || nowDt;
  let totalSec = 0;
  for (const c of checkins) {
    const dtIn = parseIsoUtc(c.checked_in_at);
    if (!dtIn) continue;
    const dtOut = parseIsoUtc(c.checked_out_at) || refEnd;
    if (dtOut.getTime() > dtIn.getTime()) {
      totalSec += (dtOut.getTime() - dtIn.getTime()) / 1000;
    }
  }
  return Math.round((totalSec / 3600) * 100) / 100;
}

/**
 * Lists nets.
 * @param db — DB input parameter.
 */
export function listNets(db: NetLoggerDb): NetRecord[] {
  const rows = db.queryAll(
    `SELECT n.*,
       COUNT(c.id) AS checkin_count,
       SUM(CASE WHEN c.status != 'CHECKED_OUT' THEN 1 ELSE 0 END) AS active_count,
       SUM(CASE WHEN c.has_traffic = 1 THEN 1 ELSE 0 END) AS traffic_count,
       (SELECT COUNT(*) FROM radiograms r WHERE r.net_id = n.id) AS radiogram_count
     FROM nets n
     LEFT JOIN checkins c ON c.net_id = n.id
     GROUP BY n.id
     ORDER BY (n.ended_at IS NULL) DESC, n.started_at DESC, n.id DESC`
  );
  return rows.map((r) => ({
    ...NetLoggerDb.mapNet(r),
    checkin_count: Number(r.checkin_count || 0),
    active_count: Number(r.active_count || 0),
    traffic_count: Number(r.traffic_count || 0),
    radiogram_count: Number(r.radiogram_count || 0),
  }));
}

/**
 * Gets net detail.
 * @param db — DB input parameter.
 * @param netId — net ID input parameter.
 */
export function getNetDetail(db: NetLoggerDb, netId: number): NetRecord {
  const row = db.queryOne("SELECT * FROM nets WHERE id = ?", [netId]);
  if (!row) throw new ApiError(404, "Net not found");
  const net = NetLoggerDb.mapNet(row);
  const checkins = db
    .queryAll("SELECT * FROM checkins WHERE net_id = ? ORDER BY checked_in_at ASC, id ASC", [netId])
    .map(NetLoggerDb.mapCheckin);
  const rgCountRow = db.queryOne<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM radiograms WHERE net_id = ?", [netId]);
  const activeCount = checkins.filter((c) => c.status !== "CHECKED_OUT").length;
  const trafficCount = checkins.filter((c) => c.has_traffic).length;
  return {
    ...net,
    checkin_count: checkins.length,
    active_count: activeCount,
    traffic_count: trafficCount,
    radiogram_count: Number(rgCountRow?.cnt || 0),
    operator_hours: computeOperatorHours(net, checkins),
    checkins,
  };
}

export function touchOperatorFromCheckin(
  db: NetLoggerDb,
  ci: {
    callsign: string;
    name: string;
    qth: string;
    grid: string;
    county: string;
    state: string;
    spotter_id: string;
    races_id: string;
  },
  incrementCount: boolean
): void {
  const now = utcNowIso();
  const inc = incrementCount ? 1 : 0;
  db.run(
    `INSERT INTO operators (
       callsign, name, qth, county, state, grid, spotter_id, races_id,
       source, checkin_count, last_seen_at, cached_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'checkin', ?, ?, ?)
     ON CONFLICT(callsign) DO UPDATE SET
       name = CASE WHEN excluded.name != '' THEN excluded.name ELSE operators.name END,
       qth = CASE WHEN excluded.qth != '' THEN excluded.qth ELSE operators.qth END,
       county = CASE WHEN excluded.county != '' THEN excluded.county ELSE operators.county END,
       state = CASE WHEN excluded.state != '' THEN excluded.state ELSE operators.state END,
       grid = CASE WHEN excluded.grid != '' THEN excluded.grid ELSE operators.grid END,
       spotter_id = CASE WHEN excluded.spotter_id != '' THEN excluded.spotter_id ELSE operators.spotter_id END,
       races_id = CASE WHEN excluded.races_id != '' THEN excluded.races_id ELSE operators.races_id END,
       checkin_count = operators.checkin_count + ?,
       last_seen_at = excluded.last_seen_at`,
    [
      ci.callsign,
      ci.name,
      ci.qth,
      ci.county,
      ci.state,
      ci.grid,
      ci.spotter_id,
      ci.races_id,
      inc,
      now,
      now,
      inc,
    ]
  );
}

export function createNet(
  db: NetLoggerDb,
  payload: Record<string, unknown>,
  env: Record<string, string | undefined> = process.env
): NetRecord {
  const name = cleanSingleLine(payload.name ?? "", 160);
  if (!name) throw new ApiError(422, "Net name is required");
  const net_type = cleanSingleLine(payload.net_type ?? "Club VHF/UHF", 60) || "Club VHF/UHF";
  const frequency = cleanSingleLine(payload.frequency ?? "", 60);
  let band = cleanSingleLine(payload.band ?? "", 20);
  if (frequency && !band) band = inferBandFromFreq(frequency);
  const mode = cleanSingleLine(payload.mode ?? "FM", 20).toUpperCase() || "FM";
  const tone_offset = cleanSingleLine(payload.tone_offset ?? "", 60);
  const rawNcs = cleanSingleLine(payload.ncs_call ?? "", 24).toUpperCase();
  const ncs_call = rawNcs ? normalizeCallsign(rawNcs) : getOperatorCall(db, env);
  const rawSecondary = cleanSingleLine(payload.secondary_ncs ?? "", 24).toUpperCase();
  let secondary_ncs = rawSecondary ? normalizeCallsign(rawSecondary) : "";
  if (secondary_ncs === ncs_call) secondary_ncs = "";
  const notes = String(payload.notes ?? "").replace(/\x00/g, "").trim().slice(0, 4000);
  const now = utcNowIso();
  const net_uuid = crypto.randomUUID();
  const ncsProfile = resolveNcsProfile(db, ncs_call, payload, { env });

  db.run(
    `INSERT INTO nets (
       net_uuid, name, net_type, frequency, band, mode, tone_offset,
       ncs_call, ncs_name, ncs_qth, ncs_grid, ncs_county, ncs_state,
       secondary_ncs, started_at, ended_at, notes
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
    [
      net_uuid,
      name,
      net_type,
      frequency,
      band,
      mode,
      tone_offset,
      ncs_call,
      ncsProfile.name,
      ncsProfile.qth,
      ncsProfile.grid,
      ncsProfile.county,
      ncsProfile.state,
      secondary_ncs,
      now,
      notes,
    ]
  );
  const netId = db.lastInsertRowId();

  // Auto-check-in NCS (and optional Secondary NCS / Logger) using resolved profile info
  syncNcsCheckin(db, netId, ncs_call, ncsProfile, "Net Control Station (NCS)", { now });
  if (secondary_ncs) {
    const secProfile = readLocalNcsFallback(db, secondary_ncs, undefined, env);
    syncNcsCheckin(db, netId, secondary_ncs, secProfile, "Secondary NCS / Logger", { now });
  }
  db.persist();
  return getNetDetail(db, netId);
}

/**
 * Updates net.
 * @param db — DB input parameter.
 * @param netId — net ID input parameter.
 * @param payload — payload input parameter.
 */
export function updateNet(
  db: NetLoggerDb,
  netId: number,
  payload: Record<string, unknown>,
  env: Record<string, string | undefined> = process.env
): NetRecord {
  const existingRow = db.queryOne("SELECT * FROM nets WHERE id = ?", [netId]);
  if (!existingRow) throw new ApiError(404, "Net not found");
  const existing = NetLoggerDb.mapNet(existingRow);

  const name = payload.name !== undefined ? cleanSingleLine(payload.name, 160) : existing.name;
  if (!name) throw new ApiError(422, "Net name is required");
  const net_type = payload.net_type !== undefined ? cleanSingleLine(payload.net_type, 60) : existing.net_type;
  const frequency = payload.frequency !== undefined ? cleanSingleLine(payload.frequency, 60) : existing.frequency;
  let band = payload.band !== undefined ? cleanSingleLine(payload.band, 20) : existing.band;
  if (payload.frequency !== undefined && payload.band === undefined && frequency) {
    band = inferBandFromFreq(frequency) || band;
  }
  const mode = payload.mode !== undefined ? cleanSingleLine(payload.mode, 20).toUpperCase() : existing.mode;
  const tone_offset = payload.tone_offset !== undefined ? cleanSingleLine(payload.tone_offset, 60) : existing.tone_offset;
  let ncs_call = existing.ncs_call;
  if (payload.ncs_call !== undefined) {
    const raw = cleanSingleLine(payload.ncs_call, 24).toUpperCase();
    ncs_call = raw ? normalizeCallsign(raw) : existing.ncs_call;
  }
  let secondary_ncs = existing.secondary_ncs;
  if (payload.secondary_ncs !== undefined) {
    const raw = cleanSingleLine(payload.secondary_ncs, 24).toUpperCase();
    secondary_ncs = raw ? normalizeCallsign(raw) : "";
  }
  if (secondary_ncs === ncs_call) secondary_ncs = "";
  const notes =
    payload.notes !== undefined
      ? String(payload.notes ?? "").replace(/\x00/g, "").trim().slice(0, 4000)
      : existing.notes;

  const ncsChanged = ncs_call.toUpperCase() !== existing.ncs_call.toUpperCase();
  const ncsFieldsProvided =
    payload.ncs_name !== undefined ||
    payload.ncs_qth !== undefined ||
    payload.ncs_grid !== undefined ||
    payload.ncs_county !== undefined ||
    payload.ncs_state !== undefined;
  const ncsProfile = resolveNcsProfile(db, ncs_call, payload, {
    netId,
    env,
    existingSameCallNet: ncsChanged ? null : existing,
  });

  db.run(
    `UPDATE nets
     SET name = ?, net_type = ?, frequency = ?, band = ?, mode = ?, tone_offset = ?,
         ncs_call = ?, ncs_name = ?, ncs_qth = ?, ncs_grid = ?, ncs_county = ?, ncs_state = ?,
         secondary_ncs = ?, notes = ?
     WHERE id = ?`,
    [
      name,
      net_type,
      frequency,
      band,
      mode,
      tone_offset,
      ncs_call,
      ncsProfile.name,
      ncsProfile.qth,
      ncsProfile.grid,
      ncsProfile.county,
      ncsProfile.state,
      secondary_ncs,
      notes,
      netId,
    ]
  );

  const now = utcNowIso();
  if (ncsChanged) {
    const stamp = `${now.slice(11, 16)}Z`;
    const takeoverComment = `[${stamp}] Assumed Net Control Station (NCS) from ${existing.ncs_call}`;
    updateOutgoingNcsComment(db, netId, existing.ncs_call, secondary_ncs, now);
    syncNcsCheckin(db, netId, ncs_call, ncsProfile, takeoverComment, {
      reactivate: true,
      appendComment: takeoverComment,
      now,
    });
  } else if (ncsFieldsProvided) {
    const existingNcsCi = db.queryOne(
      "SELECT id FROM checkins WHERE net_id = ? AND UPPER(callsign) = UPPER(?) LIMIT 1",
      [netId, ncs_call]
    );
    if (existingNcsCi) {
      syncNcsCheckin(db, netId, ncs_call, ncsProfile, "Net Control Station (NCS)", {
        overwriteBlank: true,
        now,
      });
    }
  }

  db.persist();
  return getNetDetail(db, netId);
}

/**
 * Closes net.
 * @param db — DB input parameter.
 * @param netId — net ID input parameter.
 */
export function closeNet(db: NetLoggerDb, netId: number): NetRecord {
  const row = db.queryOne("SELECT id, ended_at FROM nets WHERE id = ?", [netId]);
  if (!row) throw new ApiError(404, "Net not found");
  if (!row.ended_at) {
    db.run("UPDATE nets SET ended_at = ? WHERE id = ?", [utcNowIso(), netId]);
    db.persist();
  }
  return getNetDetail(db, netId);
}

/**
 * Reopens net.
 * @param db — DB input parameter.
 * @param netId — net ID input parameter.
 */
export function reopenNet(db: NetLoggerDb, netId: number): NetRecord {
  const row = db.queryOne("SELECT id FROM nets WHERE id = ?", [netId]);
  if (!row) throw new ApiError(404, "Net not found");
  db.run("UPDATE nets SET ended_at = NULL WHERE id = ?", [netId]);
  db.persist();
  return getNetDetail(db, netId);
}

/**
 * Handoffs net.
 * @param db — DB input parameter.
 * @param netId — net ID input parameter.
 * @param payload — payload input parameter.
 */
export function handoffNet(
  db: NetLoggerDb,
  netId: number,
  payload: Record<string, unknown>,
  env: Record<string, string | undefined> = process.env
): NetRecord {
  const row = db.queryOne("SELECT * FROM nets WHERE id = ?", [netId]);
  if (!row) throw new ApiError(404, "Net not found");
  const existing = NetLoggerDb.mapNet(row);
  const newNcs = normalizeCallsign(String(payload.new_ncs_call ?? ""));
  const noteExtra = cleanSingleLine(payload.notes ?? "", 500);
  const now = utcNowIso();
  const stamp = `${now.slice(11, 16)}Z`;
  let nextSecondary = existing.secondary_ncs;
  if (payload.secondary_ncs !== undefined) {
    const rawSec = cleanSingleLine(payload.secondary_ncs, 24).toUpperCase();
    nextSecondary = rawSec ? normalizeCallsign(rawSec) : "";
  } else if (existing.secondary_ncs && newNcs === existing.secondary_ncs && existing.ncs_call !== newNcs) {
    // Swapping primary control to the Secondary NCS moves outgoing Primary into Secondary NCS
    nextSecondary = existing.ncs_call;
  }
  if (nextSecondary === newNcs) nextSecondary = "";

  const ncsProfile = resolveNcsProfile(db, newNcs, payload, {
    netId,
    env,
    allowShortAliases: true,
  });

  const entry = `[${stamp}] NCS handoff: ${existing.ncs_call} -> ${newNcs}${noteExtra ? ` (${noteExtra})` : ""}`;
  const updatedNotes = existing.notes ? `${existing.notes}\n${entry}` : entry;

  db.run(
    `UPDATE nets
     SET ncs_call = ?, ncs_name = ?, ncs_qth = ?, ncs_grid = ?, ncs_county = ?, ncs_state = ?,
         secondary_ncs = ?, notes = ?
     WHERE id = ?`,
    [
      newNcs,
      ncsProfile.name,
      ncsProfile.qth,
      ncsProfile.grid,
      ncsProfile.county,
      ncsProfile.state,
      nextSecondary,
      updatedNotes,
      netId,
    ]
  );

  const ncsChanged = existing.ncs_call.toUpperCase() !== newNcs.toUpperCase();
  const takeoverComment = ncsChanged
    ? `[${stamp}] Assumed Net Control Station (NCS) from ${existing.ncs_call}${noteExtra ? ` (${noteExtra})` : ""}`
    : undefined;
  if (ncsChanged) {
    updateOutgoingNcsComment(db, netId, existing.ncs_call, nextSecondary, now);
  }
  syncNcsCheckin(db, netId, newNcs, ncsProfile, takeoverComment || "Relief Net Control Station (NCS)", {
    reactivate: true,
    appendComment: takeoverComment,
    now,
  });

  db.persist();
  return getNetDetail(db, netId);
}

export function cloneNet(
  db: NetLoggerDb,
  netId: number,
  payload: Record<string, unknown>,
  env: Record<string, string | undefined> = process.env
): NetRecord {
  const row = db.queryOne("SELECT * FROM nets WHERE id = ?", [netId]);
  if (!row) throw new ApiError(404, "Net not found");
  const src = NetLoggerDb.mapNet(row);
  const customName = cleanSingleLine(payload.name ?? "", 160);
  const customNcs = cleanSingleLine(payload.ncs_call ?? "", 24).toUpperCase();
  const sameNcs = !customNcs || normalizeCallsign(customNcs) === src.ncs_call;
  const customSecondary =
    payload.secondary_ncs !== undefined
      ? cleanSingleLine(payload.secondary_ncs ?? "", 24).toUpperCase()
      : src.secondary_ncs;
  const customNotes = payload.notes !== undefined ? String(payload.notes ?? "").trim() : src.notes;
  return createNet(
    db,
    {
      name: customName || src.name,
      net_type: src.net_type,
      frequency: src.frequency,
      band: src.band,
      mode: src.mode,
      tone_offset: src.tone_offset,
      ncs_call: customNcs || src.ncs_call,
      ...(sameNcs
        ? {
            ncs_name: payload.ncs_name !== undefined ? payload.ncs_name : src.ncs_name,
            ncs_qth: payload.ncs_qth !== undefined ? payload.ncs_qth : src.ncs_qth,
            ncs_grid: payload.ncs_grid !== undefined ? payload.ncs_grid : src.ncs_grid,
            ncs_county: payload.ncs_county !== undefined ? payload.ncs_county : src.ncs_county,
            ncs_state: payload.ncs_state !== undefined ? payload.ncs_state : src.ncs_state,
          }
        : {}),
      secondary_ncs: customSecondary,
      notes: customNotes,
    },
    env
  );
}

/**
 * Deletes net.
 * @param db — DB input parameter.
 * @param netId — net ID input parameter.
 */
export function deleteNet(db: NetLoggerDb, netId: number): void {
  db.run("DELETE FROM nets WHERE id = ?", [netId]);
  if (db.changes() === 0) throw new ApiError(404, "Net not found");
  db.persist();
}

const CHECKIN_ALNUM_RE = /^[A-Z0-9]+$/;

function normalizeCheckinCallsign(raw: string): string {
  const normalized = normalizeCallsign(raw);
  if (!CHECKIN_ALNUM_RE.test(normalized)) {
    throw new ApiError(422, "Check-in callsign must contain only letters and numbers (no special characters)");
  }
  return normalized;
}

export function createCheckin(
  db: NetLoggerDb,
  netId: number,
  payload: Record<string, unknown>
): CheckinRecord {
  const netRow = db.queryOne("SELECT id FROM nets WHERE id = ?", [netId]);
  if (!netRow) throw new ApiError(404, "Net not found");

  const callsign = normalizeCheckinCallsign(String(payload.callsign ?? ""));
  const opRow = db.queryOne("SELECT * FROM operators WHERE callsign = ?", [callsign]);
  const op = opRow ? NetLoggerDb.mapOperator(opRow) : null;

  const status = String(payload.status ?? "ACTIVE").toUpperCase() as CheckinStatus;
  if (!VALID_CHECKIN_STATUSES.has(status)) throw new ApiError(422, "Invalid check-in status");

  const name = cleanSingleLine(payload.name ?? "", 120) || op?.preferred_name || op?.name || "";
  const qth = cleanSingleLine(payload.qth ?? "", 160) || op?.qth || "";
  const grid = cleanSingleLine(payload.grid ?? "", 12).toUpperCase() || op?.grid || "";
  const county = cleanSingleLine(payload.county ?? "", 80) || op?.county || "";
  const state = cleanSingleLine(payload.state ?? "", 40).toUpperCase() || op?.state || "";
  const spotter_id = cleanSingleLine(payload.spotter_id ?? "", 40) || op?.spotter_id || "";
  const races_id = cleanSingleLine(payload.races_id ?? "", 40) || op?.races_id || "";
  const signal_report = cleanSingleLine(payload.signal_report ?? "", 40);
  const comments = String(payload.comments ?? "").replace(/\x00/g, "").trim().slice(0, 4000);
  const has_traffic = Boolean(payload.has_traffic) || status === "TRAFFIC";
  const now = utcNowIso();
  const checkedOutAt = status === "CHECKED_OUT" ? now : null;

  db.run(
    `INSERT INTO checkins (
       net_id, callsign, name, qth, grid, county, state, status, has_traffic,
       signal_report, comments, spotter_id, races_id, checked_in_at, checked_out_at, last_heard_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      netId,
      callsign,
      name,
      qth,
      grid,
      county,
      state,
      status,
      has_traffic ? 1 : 0,
      signal_report,
      comments,
      spotter_id,
      races_id,
      now,
      checkedOutAt,
      now,
      now,
    ]
  );
  const ciId = db.lastInsertRowId();
  touchOperatorFromCheckin(db, { callsign, name, qth, grid, county, state, spotter_id, races_id }, true);
  db.persist();
  return NetLoggerDb.mapCheckin(db.queryOne("SELECT * FROM checkins WHERE id = ?", [ciId])!);
}

/**
 * Marks checkin heard.
 * @param db — DB input parameter.
 * @param checkinId — checkin ID input parameter.
 */
export function markCheckinHeard(db: NetLoggerDb, checkinId: number): CheckinRecord {
  const row = db.queryOne("SELECT id FROM checkins WHERE id = ?", [checkinId]);
  if (!row) throw new ApiError(404, "Check-in not found");
  const now = utcNowIso();
  db.run("UPDATE checkins SET last_heard_at = ?, updated_at = ? WHERE id = ?", [now, now, checkinId]);
  db.persist();
  return NetLoggerDb.mapCheckin(db.queryOne("SELECT * FROM checkins WHERE id = ?", [checkinId])!);
}

export function updateCheckin(
  db: NetLoggerDb,
  checkinId: number,
  payload: Record<string, unknown>
): CheckinRecord {
  const row = db.queryOne("SELECT * FROM checkins WHERE id = ?", [checkinId]);
  if (!row) throw new ApiError(404, "Check-in not found");
  const existing = NetLoggerDb.mapCheckin(row);
  const now = utcNowIso();

  const callsign =
    payload.callsign !== undefined ? normalizeCheckinCallsign(String(payload.callsign)) : existing.callsign;
  const callsignChanged = callsign.toUpperCase() !== existing.callsign.toUpperCase();
  const opFallback = callsignChanged ? readLocalNcsFallback(db, callsign) : null;
  const name =
    payload.name !== undefined
      ? cleanSingleLine(payload.name, 120)
      : callsignChanged
        ? opFallback?.name || ""
        : existing.name;
  const qth =
    payload.qth !== undefined
      ? cleanSingleLine(payload.qth, 160)
      : callsignChanged
        ? opFallback?.qth || ""
        : existing.qth;
  const grid =
    payload.grid !== undefined
      ? cleanSingleLine(payload.grid, 12).toUpperCase()
      : callsignChanged
        ? opFallback?.grid || ""
        : existing.grid;
  const county =
    payload.county !== undefined
      ? cleanSingleLine(payload.county, 80)
      : callsignChanged
        ? opFallback?.county || ""
        : existing.county;
  const state =
    payload.state !== undefined
      ? cleanSingleLine(payload.state, 40).toUpperCase()
      : callsignChanged
        ? opFallback?.state || ""
        : existing.state;
  const spotter_id =
    payload.spotter_id !== undefined
      ? cleanSingleLine(payload.spotter_id, 40)
      : callsignChanged
        ? opFallback?.spotter_id || ""
        : existing.spotter_id;
  const races_id =
    payload.races_id !== undefined
      ? cleanSingleLine(payload.races_id, 40)
      : callsignChanged
        ? opFallback?.races_id || ""
        : existing.races_id;
  const signal_report = payload.signal_report !== undefined ? cleanSingleLine(payload.signal_report, 40) : existing.signal_report;
  const comments =
    payload.comments !== undefined
      ? String(payload.comments ?? "").replace(/\x00/g, "").trim().slice(0, 4000)
      : existing.comments;

  let status: CheckinStatus = existing.status;
  if (payload.status !== undefined) {
    const cand = String(payload.status).toUpperCase() as CheckinStatus;
    if (!VALID_CHECKIN_STATUSES.has(cand)) throw new ApiError(422, "Invalid check-in status");
    status = cand;
  }

  let checked_out_at = existing.checked_out_at;
  if (payload.checked_out === true) {
    status = "CHECKED_OUT";
    checked_out_at = checked_out_at || now;
  } else if (payload.checked_out === false) {
    if (status === "CHECKED_OUT") status = "ACTIVE";
    checked_out_at = null;
  } else if (payload.status !== undefined) {
    checked_out_at = status === "CHECKED_OUT" ? checked_out_at || now : null;
  }

  const has_traffic = payload.has_traffic !== undefined ? Boolean(payload.has_traffic) : existing.has_traffic;
  const last_heard_at = payload.mark_heard === true ? now : existing.last_heard_at;

  db.run(
    `UPDATE checkins SET
       callsign = ?, name = ?, qth = ?, grid = ?, county = ?, state = ?,
       status = ?, has_traffic = ?, signal_report = ?, comments = ?,
       spotter_id = ?, races_id = ?, checked_out_at = ?, last_heard_at = ?, updated_at = ?
     WHERE id = ?`,
    [
      callsign,
      name,
      qth,
      grid,
      county,
      state,
      status,
      has_traffic ? 1 : 0,
      signal_report,
      comments,
      spotter_id,
      races_id,
      checked_out_at,
      last_heard_at,
      now,
      checkinId,
    ]
  );
  touchOperatorFromCheckin(db, { callsign, name, qth, grid, county, state, spotter_id, races_id }, false);
  // Keep net's NCS name & location synchronized when the current NCS's check-in row is edited
  const parentNet = db.queryOne<{ ncs_call: string }>("SELECT ncs_call FROM nets WHERE id = ?", [existing.net_id]);
  if (parentNet && String(parentNet.ncs_call || "").toUpperCase() === callsign.toUpperCase()) {
    db.run(
      "UPDATE nets SET ncs_name = ?, ncs_qth = ?, ncs_grid = ?, ncs_county = ?, ncs_state = ? WHERE id = ?",
      [name, qth, grid, county, state, existing.net_id]
    );
  }
  db.persist();
  return NetLoggerDb.mapCheckin(db.queryOne("SELECT * FROM checkins WHERE id = ?", [checkinId])!);
}

/**
 * Deletes checkin.
 * @param db — DB input parameter.
 * @param checkinId — checkin ID input parameter.
 */
export function deleteCheckin(db: NetLoggerDb, checkinId: number): void {
  db.run("DELETE FROM checkins WHERE id = ?", [checkinId]);
  if (db.changes() === 0) throw new ApiError(404, "Check-in not found");
  db.persist();
}
