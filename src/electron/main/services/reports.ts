/**
 * @file src/electron/main/services/reports.ts — Chronological Net Report, CSV, ADIF 3.1.4 (.adi), and FEMA ICS-214 Activity Log generator.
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
import { csvSafeCell, inferBandFromFreq, parseFrequencyMhz, utcNowIso } from "../../shared/sanitize";
import type { CheckinRecord, NetRecord, RadiogramRecord } from "../../shared/types";
import { computeOperatorHours } from "./nets";

const EVENT_TIME_RE = /^\s*\[?(\d{2}):?(\d{2})Z\]?\s*/i;
const EVENT_LOC_RE = /\[LOC(?::|\s)+([^\]]*)\]/gi;
const EVENT_CALL_RE = /^([A-Z]{1,2}\d[A-Z]{1,4}(?:\/[A-Z0-9]{1,4})?)(?:\s+|$)/i;
const NWS_BODY_RE = /^(?:\[WX\]\s*)?NWS\s*:/i;
const COMPACT_UTC_RE = /^(\d{2}):?(\d{2})Z?$/i;

/**
 * Escapes special HTML characters (`&`, `<`, `>`, `"`) for safe DOM interpolation.
 * @param raw — raw input parameter.
 */
function escHtml(raw: string): string {
  return (raw || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Handles escape CSV cell.
 * @param val — val input parameter.
 */
function escapeCsvCell(val: unknown): string {
  const safe = csvSafeCell(val);
  if (/[",\r\n]/.test(safe)) return `"${safe.replace(/"/g, '""')}"`;
  return safe;
}

/**
 * Builds CSV export.
 * @param net — net input parameter.
 * @param checkins — checkins input parameter.
 */
export function buildCsvExport(net: NetRecord, checkins: CheckinRecord[]): string {
  const headers = [
    "Net Name",
    "Net Type",
    "Frequency",
    "Band",
    "Mode",
    "NCS",
    "Secondary NCS",
    "Check-In #",
    "UTC Time",
    "Callsign",
    "Name",
    "QTH",
    "Grid",
    "County",
    "State",
    "Spotter ID",
    "RACES ID",
    "Status",
    "Traffic",
    "Signal",
    "Comments",
    "Checked Out UTC",
  ];
  const lines = [headers.join(",")];
  checkins.forEach((c, idx) => {
    lines.push(
      [
        net.name,
        net.net_type,
        net.frequency,
        net.band,
        net.mode,
        net.ncs_call,
        net.secondary_ncs || "",
        idx + 1,
        c.checked_in_at,
        c.callsign,
        c.name,
        c.qth,
        c.grid,
        c.county,
        c.state,
        c.spotter_id,
        c.races_id,
        c.status,
        c.has_traffic ? "YES" : "NO",
        c.signal_report,
        c.comments,
        c.checked_out_at || "",
      ]
        .map(escapeCsvCell)
        .join(",")
    );
  });
  return lines.join("\r\n") + "\r\n";
}

/**
 * Handles ADIF field.
 * @param tag — tag input parameter.
 * @param value — value input parameter.
 */
function adifField(tag: string, value: string): string {
  const val = (value || "").trim();
  if (!val) return "";
  const byteLen = Buffer.byteLength(val, "utf-8");
  return `<${tag}:${byteLen}>${val}`;
}

/**
 * Handles map ADIF mode.
 * @param rawMode — raw mode input parameter.
 */
function mapAdifMode(rawMode: string): [string, string] {
  const m = (rawMode || "FM").trim().toUpperCase();
  if (m === "LSB" || m === "USB") return ["SSB", m];
  if (m === "DMR" || m === "YSF" || m === "D-STAR" || m === "DSTAR") return ["DIGITALVOICE", m];
  if (m === "FT8" || m === "FT4" || m === "JS8") return ["MFSK", m];
  return [m || "FM", ""];
}

/**
 * Parses ISO for ADIF.
 * @param raw — raw input parameter.
 */
function parseIsoForAdif(raw: string | null | undefined): [string, string] {
  if (!raw) return ["", ""];
  const ms = Date.parse(raw);
  if (Number.isNaN(ms)) return ["", ""];
  const d = new Date(ms);
  const yyyy = String(d.getUTCFullYear());
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mi = String(d.getUTCMinutes()).padStart(2, "0");
  const ss = String(d.getUTCSeconds()).padStart(2, "0");
  return [`${yyyy}${mm}${dd}`, `${hh}${mi}${ss}`];
}

/**
 * Builds ADIF export.
 * @param net — net input parameter.
 * @param checkins — checkins input parameter.
 */
export function buildAdifExport(net: NetRecord, checkins: CheckinRecord[]): string {
  const nowStr = utcNowIso().replace(/[-:T]/g, "").slice(0, 15).replace("Z", "");
  const lines = [
    `Generated by W5CDN Net Logger for ${net.name}`,
    `<ADIF_VER:5>3.1.4`,
    `<PROGRAMID:16>W5CDN Net Logger`,
    `<CREATED_TIMESTAMP:15>${nowStr.slice(0, 8)} ${nowStr.slice(8, 14)}`,
    `<EOH>`,
  ];
  const band = net.band || inferBandFromFreq(net.frequency);
  const freqMhz = parseFrequencyMhz(net.frequency);
  const freqStr = freqMhz ? freqMhz.toFixed(6).replace(/0+$/, "").replace(/\.$/, "") : "";
  const [mode, submode] = mapAdifMode(net.mode);

  for (const c of checkins) {
    const [qsoDate, timeOn] = parseIsoForAdif(c.checked_in_at);
    const [, timeOff] = parseIsoForAdif(c.checked_out_at);
    const commentParts = [`Net: ${net.name}`];
    if (c.status && c.status !== "ACTIVE") commentParts.push(`Status: ${c.status}`);
    if (c.has_traffic) commentParts.push("Traffic: YES");
    if (c.comments) commentParts.push(c.comments);
    const cnty = c.state && c.county ? `${c.state},${c.county}` : "";

    const fields = [
      adifField("CALL", c.callsign),
      adifField("QSO_DATE", qsoDate),
      adifField("TIME_ON", timeOn),
      adifField("TIME_OFF", timeOff),
      adifField("BAND", band),
      adifField("FREQ", freqStr),
      adifField("MODE", mode),
      adifField("SUBMODE", submode),
      adifField("STATION_CALLSIGN", net.ncs_call),
      adifField("OPERATOR", net.ncs_call),
      adifField("NAME", c.name),
      adifField("QTH", c.qth),
      adifField("GRIDSQUARE", c.grid),
      adifField("STATE", c.state),
      adifField("CNTY", cnty),
      adifField("RST_RCVD", c.signal_report),
      adifField("COMMENT", commentParts.join(" | ")),
    ].filter(Boolean);
    lines.push(`${fields.join(" ")} <EOR>`);
  }
  return lines.join("\n") + "\n";
}

/**
 * Formats duration.
 * @param startedAt — started at input parameter.
 * @param endedAt — ended at input parameter.
 */
export function formatDuration(startedAt: string, endedAt: string | null): string {
  if (!startedAt) return "";
  const startMs = Date.parse(startedAt);
  if (Number.isNaN(startMs)) return "";
  const endMs = endedAt ? Date.parse(endedAt) : Date.now();
  if (Number.isNaN(endMs)) return "";
  const diffSec = Math.max(0, Math.floor((endMs - startMs) / 1000));
  const hrs = Math.floor(diffSec / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);
  const secs = diffSec % 60;
  if (hrs > 0) return `${hrs}h ${mins}m`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

/**
 * Handles ISO to hhmm.
 * @param isoStr — ISO str input parameter.
 */
export function isoToHhmm(isoStr: string | null | undefined): [string, number | null] {
  const s = isoStr || "";
  if (s.length >= 16) {
    const hhS = s.slice(11, 13);
    const mmS = s.slice(14, 16);
    if (/^\d{2}$/.test(hhS) && /^\d{2}$/.test(mmS)) {
      const hh = Number.parseInt(hhS, 10);
      const mm = Number.parseInt(mmS, 10);
      if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
        return [`${hhS}:${mmS}Z`, hh * 60 + mm];
      }
    }
  }
  return ["--:--Z", null];
}

/**
 * Handles radiogram time hhmm.
 * @param rg — rg input parameter.
 */
export function radiogramTimeHhmm(rg: Partial<RadiogramRecord>): [string, number | null] {
  for (const field of [rg.received_at, rg.time_filed, rg.created_at]) {
    const raw = (field || "").trim();
    if (!raw) continue;
    const m = COMPACT_UTC_RE.exec(raw);
    if (m) {
      const hh = Number.parseInt(m[1], 10);
      const mm = Number.parseInt(m[2], 10);
      if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
        return [`${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}Z`, hh * 60 + mm];
      }
    }
    const [hhmm, mins] = isoToHhmm(raw);
    if (mins !== null) return [hhmm, mins];
  }
  return ["--:--Z", null];
}

/**
 * Handles default station location.
 * @param c — c input parameter.
 */
function defaultStationLocation(c: CheckinRecord): string {
  if (c.qth.trim()) return c.qth.trim();
  if (c.county.trim() && c.state.trim()) return `${c.county.trim()}, ${c.state.trim()}`;
  return c.county.trim() || c.state.trim() || "Location N/A";
}

/**
 * Handles extract event location.
 * @param linesList — lines list input parameter.
 * @param fallbackLocation — fallback location input parameter.
 */
function extractEventLocation(linesList: string[], fallbackLocation: string): [string, string[]] {
  let foundLoc = "";
  const cleaned: string[] = [];
  for (const rawLine of linesList) {
    let line = rawLine;
    EVENT_LOC_RE.lastIndex = 0;
    const match = EVENT_LOC_RE.exec(line);
    if (match) {
      const candidate = (match[1] || "").trim();
      if (candidate && !foundLoc) foundLoc = candidate;
      line = line.replace(EVENT_LOC_RE, "").replace(/\s{2,}/g, " ").trim();
    }
    if (line) cleaned.push(line);
  }
  return [foundLoc || fallbackLocation, cleaned];
}

/**
 * Handles wrap text.
 * @param text — text input parameter.
 * @param width — width input parameter.
 */
export function wrapText(text: string, width: number): string[] {
  const words = (text || "").trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [""];
  const lines: string[] = [];
  let cur = words[0];
  for (let i = 1; i < words.length; i += 1) {
    const w = words[i];
    if (cur.length + 1 + w.length <= width) {
      cur = `${cur} ${w}`;
    } else {
      lines.push(cur);
      cur = w;
    }
  }
  lines.push(cur);
  return lines;
}

/**
 * Data contract and TypeScript shape for station report event.
 */
export interface StationReportEvent {
  sort_key: [number, number];
  sort_mins: number;
  time_label: string;
  location: string;
  custom_location: string;
  callsign: string;
  has_traffic: boolean;
  is_first_for_checkin: boolean;
  body_lines: string[];
}

export function extractStationReportEvents(
  net: Pick<NetRecord, "started_at">,
  checkins: CheckinRecord[]
): StationReportEvent[] {
  const [, netStartMins] = isoToHhmm(net.started_at);
  const events: StationReportEvent[] = [];
  let seq = 0;

  const sortMinutes = (mins: number | null): number => {
    if (mins === null) return 99999;
    if (netStartMins !== null && mins + 360 < netStartMins) return mins + 1440;
    return mins;
  };

  for (const c of checkins) {
    const rawLines = (c.comments || "")
      .split(/\r?\n/)
      .filter((ln) => ln.trim() !== "Net Control Station (NCS)");
    const effective = rawLines.join("\n").trim();
    if (!c.has_traffic && !effective) continue;

    const callsign = (c.callsign || "").trim().toUpperCase();
    const [fallbackTime, fallbackMins] = isoToHhmm(c.checked_in_at);
    const fallbackLoc = defaultStationLocation(c);

    if (!effective) {
      seq += 1;
      const sm = sortMinutes(fallbackMins);
      events.push({
        sort_key: [sm, seq],
        sort_mins: sm,
        time_label: fallbackTime,
        location: fallbackLoc,
        custom_location: "",
        callsign,
        has_traffic: Boolean(c.has_traffic),
        is_first_for_checkin: true,
        body_lines: ["(Traffic flagged — no comment text recorded)"],
      });
      continue;
    }

    const grouped: Array<[string, number | null, string[]]> = [];
    for (const rawLine of effective.split(/\r?\n/)) {
      const stripped = rawLine.trim();
      if (!stripped) continue;
      const m = EVENT_TIME_RE.exec(stripped);
      if (m) {
        const hh = Number.parseInt(m[1], 10);
        const mm = Number.parseInt(m[2], 10);
        if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
          const evTime = `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}Z`;
          const rest = stripped.slice(m[0].length).trim();
          grouped.push([evTime, hh * 60 + mm, rest ? [rest] : []]);
          continue;
        }
      }
      if (grouped.length) {
        grouped[grouped.length - 1][2].push(stripped);
      } else {
        grouped.push([fallbackTime, fallbackMins, [stripped]]);
      }
    }

    let firstForStation = true;
    for (const [evTime, evMins, bodyRawOrig] of grouped) {
      seq += 1;
      let evCall = callsign;
      let bodyRaw = [...bodyRawOrig];
      if (bodyRaw.length) {
        const cm = EVENT_CALL_RE.exec(bodyRaw[0]);
        if (cm) {
          evCall = cm[1].toUpperCase();
          const rem = bodyRaw[0].slice(cm[0].length).trim();
          bodyRaw = (rem ? [rem] : []).concat(bodyRaw.slice(1));
        }
      }
      const [evLoc, evBody] = extractEventLocation(bodyRaw, fallbackLoc);
      const customLoc = evLoc !== fallbackLoc && evLoc !== "Location N/A" ? evLoc : "";
      if (evBody.length && NWS_BODY_RE.test(evBody[0])) {
        evCall = "NWS";
      }
      const isNws = evCall === "NWS";
      const sm = sortMinutes(evMins);
      events.push({
        sort_key: [sm, seq],
        sort_mins: sm,
        time_label: evTime,
        location: evLoc,
        custom_location: customLoc,
        callsign: evCall,
        has_traffic: Boolean(c.has_traffic) && !isNws,
        is_first_for_checkin: firstForStation && !isNws,
        body_lines: evBody,
      });
      if (!isNws) firstForStation = false;
    }
  }

  events.sort((a, b) => a.sort_key[0] - b.sort_key[0] || a.sort_key[1] - b.sort_key[1]);
  return events;
}

/**
 * Formats station comment events block.
 * @param events — events input parameter.
 * @param maxWidth — max width input parameter.
 */
export function formatStationCommentEventsBlock(events: StationReportEvent[], maxWidth = 88): string[] {
  if (!events.length) return [];
  const callW = Math.max(8, ...events.map((e) => e.callsign.length));
  const contPrefix = `${" ".repeat(6)}   ${" ".repeat(callW)} | `;
  const wrapW = Math.max(36, maxWidth - contPrefix.length);
  const out: string[] = [];

  for (const ev of events) {
    const firstPrefix = `${ev.time_label.padEnd(6)} | ${ev.callsign.padEnd(callW)} | `;
    const bodyLines = ev.body_lines.map((l) => l.trim()).filter(Boolean);
    let paragraphs: string[];
    if (!bodyLines.length) {
      paragraphs = ev.location ? [ev.location] : [""];
    } else {
      paragraphs = [...bodyLines];
      if (ev.location && ev.location !== "Location N/A") {
        paragraphs[paragraphs.length - 1] = `${paragraphs[paragraphs.length - 1]} — ${ev.location}`;
      }
    }
    let firstEmitted = false;
    for (const para of paragraphs) {
      for (const chunk of wrapText(para, wrapW)) {
        const prefix = firstEmitted ? contPrefix : firstPrefix;
        out.push(`${prefix}${chunk}`.trimEnd());
        firstEmitted = true;
      }
    }
  }
  return out;
}

export function formatChronologicalCheckinLog(
  net: Pick<NetRecord, "started_at">,
  checkins: CheckinRecord[],
  reportEvents: StationReportEvent[],
  radiograms: RadiogramRecord[] = [],
  maxWidth = 88
): string[] {
  const [, netStartMins] = isoToHhmm(net.started_at);
  const msgIndent = " ".repeat(29);
  const wrapW = Math.max(36, maxWidth - msgIndent.length);

  const sortMinutes = (mins: number | null): number => {
    if (mins === null) return 99999;
    if (netStartMins !== null && mins + 360 < netStartMins) return mins + 1440;
    return mins;
  };

  const wrapEventRows = (timeLbl: string, callLbl: string, paragraphs: string[]): string[] => {
    const firstPrefix = `     ${timeLbl.padEnd(8)}  ${callLbl.slice(0, 12).padEnd(12)}  `;
    const rows: string[] = [];
    let firstEmitted = false;
    for (const para of paragraphs.length ? paragraphs : [""]) {
      for (const chunk of wrapText(para, wrapW)) {
        rows.push(`${firstEmitted ? msgIndent : firstPrefix}${chunk}`.trimEnd());
        firstEmitted = true;
      }
    }
    return rows;
  };

  const timeline: Array<{ key: [number, number, number]; rows: string[] }> = [];
  let seq = 0;

  checkins.forEach((c, i) => {
    seq += 1;
    const [hhmm, ciMins] = isoToHhmm(c.checked_in_at);
    const displayTime = ciMins !== null ? hhmm : "";
    const racesSuffix = c.races_id ? ` [RACES:${c.races_id}]` : "";
    const row = `${String(i + 1).padStart(3)}  ${displayTime.padEnd(8)}  ${c.callsign.padEnd(12)}  ${c.name.slice(0, 18).padEnd(18)}  ${c.qth.slice(0, 20).padEnd(20)}  ${c.status.padEnd(11)}${racesSuffix}`.trimEnd();
    timeline.push({ key: [sortMinutes(ciMins), 0, seq], rows: [row] });
  });

  for (const ev of reportEvents) {
    seq += 1;
    const paragraphs = ev.body_lines.map((l) => l.trim()).filter(Boolean);
    if (!paragraphs.length) paragraphs.push("");
    if (ev.has_traffic && ev.is_first_for_checkin && !paragraphs[0].startsWith("[TFC]")) {
      paragraphs[0] = `[TFC] ${paragraphs[0]}`.trim();
    }
    if (ev.custom_location) {
      paragraphs[paragraphs.length - 1] = paragraphs[paragraphs.length - 1]
        ? `${paragraphs[paragraphs.length - 1]} — ${ev.custom_location}`
        : ev.custom_location;
    }
    timeline.push({
      key: [ev.sort_mins, 1, seq],
      rows: wrapEventRows(ev.time_label, ev.callsign, paragraphs),
    });
  }

  for (const rg of radiograms) {
    seq += 1;
    const [timeLbl, rgMins] = radiogramTimeHhmm(rg);
    const rgCall = (rg.received_from || rg.station_of_origin || "NTS").trim().toUpperCase();
    let header = `[RADIOGRAM NR ${rg.msg_number} | ${rg.precedence || "R"}]`;
    if (rg.to_name) header += ` TO: ${rg.to_name}`;
    if (rg.check_text) header += ` (CK ${rg.check_text})`;
    if (rg.status) header += ` [${rg.status}]`;
    const paragraphs = [header];
    if (rg.message_text.trim()) {
      paragraphs.push(...rg.message_text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean));
    }
    timeline.push({
      key: [sortMinutes(rgMins), 2, seq],
      rows: wrapEventRows(timeLbl, rgCall, paragraphs),
    });
  }

  timeline.sort((a, b) => a.key[0] - b.key[0] || a.key[1] - b.key[1] || a.key[2] - b.key[2]);
  return timeline.flatMap((t) => t.rows);
}

export function buildSummaryExport(
  net: NetRecord,
  checkins: CheckinRecord[],
  radiograms: RadiogramRecord[] = []
): string {
  const totalCount = checkins.length;
  const uniqueCalls = new Set(checkins.map((c) => c.callsign).filter(Boolean)).size;
  const activeCount = checkins.filter((c) => c.status !== "CHECKED_OUT").length;
  const outCount = totalCount - activeCount;
  const trafficCount = checkins.filter((c) => c.has_traffic).length;
  const fieldStatuses = new Set(["MOBILE", "PORTABLE", "LIAISON", "RELAY"]);
  const fieldCount = checkins.filter((c) => fieldStatuses.has(c.status)).length;
  const opHours = computeOperatorHours(net, checkins);
  const statusLabel = net.ended_at ? "CLOSED" : "ACTIVE";
  const durationStr = formatDuration(net.started_at, net.ended_at);

  const ncsLocParts = [net.ncs_qth, net.ncs_grid].filter(Boolean);
  const ncsDetail = [net.ncs_name, ncsLocParts.join(" / ")].filter(Boolean).join(" — ");
  const ncsDisplay = ncsDetail ? `${net.ncs_call} (${ncsDetail})` : net.ncs_call;

  const lines = [
    `NET REPORT: ${net.name}`,
    "=".repeat(64),
    `Type:        ${net.net_type}`,
    `Status:      ${statusLabel}`,
    `NCS:         ${ncsDisplay}`,
    ...(net.secondary_ncs ? [`Sec. NCS:    ${net.secondary_ncs}`] : []),
    `Freq / Mode: ${`${net.frequency || "N/A"} ${net.band} ${net.mode}`.trim()}`,
  ];
  if (net.tone_offset) lines.push(`Tone/Offset: ${net.tone_offset}`);
  lines.push(`Started UTC: ${net.started_at}`);
  if (net.ended_at) lines.push(`Ended UTC:   ${net.ended_at}`);
  if (durationStr) lines.push(`Duration:    ${durationStr}`);

  lines.push(
    "",
    "NET STATISTICS",
    "-".repeat(64),
    `Check-Ins:         ${totalCount}`,
    `Unique Calls:      ${uniqueCalls}`,
    `Active / Out:      ${activeCount} / ${outCount}`,
    `Traffic:           ${trafficCount}`,
    `Mob / Port / Lia:  ${fieldCount}`,
    `Radiograms:        ${radiograms.length}`,
    `Operator-Hours:    ${opHours.toFixed(2)} hrs`
  );

  if (net.notes.trim()) {
    lines.push("", "NET ANNOUNCEMENTS / SESSION NOTES", "-".repeat(64), net.notes.trim());
  }

  const reportEvents = extractStationReportEvents(net, checkins);

  lines.push(
    "",
    "CHECK-IN LOG",
    `${"#".padStart(3)}  ${"UTC".padEnd(8)}  ${"CALLSIGN".padEnd(12)}  ${"NAME / EVENT".padEnd(18)}  ${"QTH / DETAILS".padEnd(20)}  ${"STATUS".padEnd(11)}`,
    "-".repeat(88),
    ...formatChronologicalCheckinLog(net, checkins, reportEvents, radiograms, 88)
  );

  if (reportEvents.length) {
    lines.push(
      "",
      "STATION COMMENTS & WEATHER REPORTS (BY TIME OF EVENT)",
      "-".repeat(88),
      ...formatStationCommentEventsBlock(reportEvents, 88)
    );
  }

  if (radiograms.length) {
    lines.push("", "ARRL RADIOGRAMS", "=".repeat(64));
    for (const rg of radiograms) {
      lines.push(
        `NR ${rg.msg_number} (${rg.precedence}) CK ${rg.check_text} FROM ${rg.station_of_origin} -> TO ${rg.to_name || "N/A"} [${rg.status}]`
      );
    }
  }
  return lines.join("\n") + "\n";
}

/**
 * Builds ICS214 text.
 * @param net — net input parameter.
 * @param checkins — checkins input parameter.
 */
export function buildIcs214Text(net: NetRecord, checkins: CheckinRecord[]): string {
  const opHours = computeOperatorHours(net, checkins);
  const events = extractStationReportEvents(net, checkins);
  const startUtc = net.started_at || "";
  const endUtc = net.ended_at || "IN PROGRESS";
  const ncsLocParts = [net.ncs_qth, net.ncs_grid].filter(Boolean);
  const ncsDetail = [net.ncs_name, ncsLocParts.join(" / ")].filter(Boolean).join(" — ");
  const ncsDisplay = ncsDetail ? `${net.ncs_call} (${ncsDetail})` : net.ncs_call;
  const lines = [
    "ICS 214 — ACTIVITY LOG",
    "=".repeat(76),
    `1. Incident / Net Name:  ${net.name}`,
    `2. Operational Period:   ${startUtc}  TO  ${endUtc}`,
    `3. Name / ICS Position:  ${ncsDisplay} — Net Control Station (NCS)`,
    ...(net.secondary_ncs ? [`   Secondary / Logger:   ${net.secondary_ncs} — Secondary NCS / Logger`] : []),
    `4. Home Agency / Unit:   Amateur Radio (${net.net_type} — ${net.frequency || "N/A"} ${net.mode})`.trim(),
    `   Total Operator-Hours: ${opHours.toFixed(2)} hrs (${checkins.length} check-in(s))`,
    "",
    "6. RESOURCES ASSIGNED (STATIONS CHECKED IN)",
    `${"CALLSIGN".padEnd(12)}  ${"NAME".padEnd(20)}  ${"QTH / LOCATION".padEnd(22)}  ${"STATUS".padEnd(11)}  ${"SPOTTER ID".padEnd(12)}  ${"RACES ID".padEnd(12)}  IN -> OUT UTC`,
    "-".repeat(110),
  ];
  for (const c of checkins) {
    const [tIn] = isoToHhmm(c.checked_in_at);
    const [tOutRaw, outMins] = isoToHhmm(c.checked_out_at);
    const tOut = outMins !== null ? tOutRaw : "ACTIVE";
    lines.push(
      `${c.callsign.padEnd(12)}  ${c.name.slice(0, 20).padEnd(20)}  ${c.qth.slice(0, 22).padEnd(22)}  ${c.status.padEnd(11)}  ${c.spotter_id.slice(0, 12).padEnd(12)}  ${c.races_id.slice(0, 12).padEnd(12)}  ${tIn} -> ${tOut}`
    );
  }
  lines.push("", "7. ACTIVITY LOG (CHRONOLOGICAL)", "-".repeat(76));
  const [startHhmm] = isoToHhmm(startUtc);
  lines.push(`${startHhmm.padEnd(8)}  Net opened by NCS ${net.ncs_call} on ${net.frequency || "N/A"} ${net.mode}`);
  for (const nl of (net.notes || "").split(/\r?\n/)) {
    if (nl.trim()) lines.push(`          NOTE: ${nl.trim()}`);
  }
  for (const ev of events) {
    const body = ev.body_lines.join(" / ");
    lines.push(`${ev.time_label.padEnd(8)}  ${body} | ${ev.location} | ${ev.callsign}`);
  }
  if (net.ended_at) {
    const [eHhmm] = isoToHhmm(net.ended_at);
    lines.push(`${eHhmm.padEnd(8)}  Net secured (closed) by NCS ${net.ncs_call}`);
  }
  lines.push("", `8. Prepared By: ${net.ncs_call} (NCS)   Date/Time UTC: ${utcNowIso()}`);
  return lines.join("\n") + "\n";
}

/**
 * Builds ICS214 HTML.
 * @param net — net input parameter.
 * @param checkins — checkins input parameter.
 */
export function buildIcs214Html(net: NetRecord, checkins: CheckinRecord[]): string {
  const opHours = computeOperatorHours(net, checkins);
  const events = extractStationReportEvents(net, checkins);
  const resourceRows = checkins
    .map((c) => {
      const [tIn] = isoToHhmm(c.checked_in_at);
      const [tOutRaw, outMins] = isoToHhmm(c.checked_out_at);
      return `<tr><td><strong>${escHtml(c.callsign)}</strong></td><td>${escHtml(c.name)}</td><td>${escHtml(c.qth)}</td><td>${escHtml(c.status)}</td><td>${escHtml(c.spotter_id)}</td><td>${escHtml(c.races_id)}</td><td>${escHtml(tIn)} &rarr; ${escHtml(outMins !== null ? tOutRaw : "ACTIVE")}</td></tr>`;
    })
    .join("");
  const eventRows = events
    .map(
      (ev) =>
        `<tr><td>${escHtml(ev.time_label)}</td><td>${escHtml(ev.callsign)}</td><td>${escHtml(ev.body_lines.join(" / "))} (${escHtml(ev.location)})</td></tr>`
    )
    .join("");
  const ncsLocParts = [net.ncs_qth, net.ncs_grid].filter(Boolean);
  const ncsDetail = [net.ncs_name, ncsLocParts.join(" / ")].filter(Boolean).join(" — ");
  const ncsDisplay = ncsDetail ? `${net.ncs_call} (${ncsDetail})` : net.ncs_call;
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8" /><title>ICS 214 — ${escHtml(net.name)}</title>
<style>body{font-family:Arial,sans-serif;font-size:12px;color:#111;margin:20px;}table{width:100%;border-collapse:collapse;margin:10px 0;}th,td{border:1px solid #333;padding:4px 6px;text-align:left;}th{background:#eee;}</style>
</head><body>
<h1>ICS 214 — ACTIVITY LOG</h1>
<p><strong>1. Incident / Net Name:</strong> ${escHtml(net.name)} &nbsp;|&nbsp; <strong>2. Operational Period:</strong> ${escHtml(net.started_at)} to ${escHtml(net.ended_at || "IN PROGRESS")}</p>
<p><strong>3. NCS:</strong> ${escHtml(ncsDisplay)}${net.secondary_ncs ? ` &nbsp;|&nbsp; <strong>Secondary NCS:</strong> ${escHtml(net.secondary_ncs)}` : ""} &nbsp;|&nbsp; <strong>Operator-Hours:</strong> ${opHours.toFixed(2)} hrs</p>
<h2>6. Resources Assigned</h2>
<table><thead><tr><th>Callsign</th><th>Name</th><th>QTH</th><th>Status</th><th>Spotter ID</th><th>RACES ID</th><th>In &rarr; Out UTC</th></tr></thead><tbody>${resourceRows}</tbody></table>
<h2>7. Activity Log</h2>
<table><thead><tr><th>UTC</th><th>Station</th><th>Notable Activity</th></tr></thead><tbody>${eventRows}</tbody></table>
</body></html>`;
}
