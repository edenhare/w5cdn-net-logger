/**
 * @file src/electron/main/services/lookup.ts — Operator callsign lookup service combining local roster, shared suite cache, QRZ.com XML, and Callook.info.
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
import path from "node:path";
import {
  assertSafeXml,
  extractXmlTag,
  readSharedOperatorCache,
  writeSharedOperatorCache,
} from "w5cdn-suite-core";
import { APP_VERSION } from "../../shared/defaults";
import { baseCallsign, normalizeCallsign, utcNowIso } from "../../shared/sanitize";
import type { OperatorRecord } from "../../shared/types";
import { NetLoggerDb } from "../db";
import { getEffectiveQrzCredentials, getPreferences } from "./preferences";

export { assertSafeXml, extractXmlTag };

const QRZ_URL = "https://xmldata.qrz.com/xml/current/";
const CALLOOK_URL = "https://callook.info";
const USER_AGENT = `W5CDN-NetLogger/${APP_VERSION}`;
const CACHE_TTL_MS = 30 * 24 * 3600 * 1000;

/**
 * Encapsulates callsign lookup service state, persistence, and domain operations.
 */
export class CallsignLookupService {
  private qrzKey: string | null = null;
  private qrzKeyUser = "";
  private readonly fetchImpl: typeof fetch;

  constructor(fetchImpl: typeof fetch = fetch) {
    this.fetchImpl = fetchImpl;
  }

  /**
   * Resets QRZ session.
   */
  resetQrzSession(): void {
    this.qrzKey = null;
    this.qrzKeyUser = "";
  }

  async testQrzCredentials(user: string, password: string): Promise<{ ok: boolean; message: string; source?: string }> {
    const cleanUser = user.trim();
    if (!cleanUser || !password) {
      return { ok: false, message: "Enter both QRZ username and password." };
    }
    try {
      const url = `${QRZ_URL}?username=${encodeURIComponent(cleanUser)}&password=${encodeURIComponent(password)}&agent=${encodeURIComponent(`W5CDN_NetLogger_${APP_VERSION}`)}`;
      const resp = await this.fetchImpl(url, { headers: { "User-Agent": USER_AGENT } });
      if (!resp.ok) return { ok: false, message: `QRZ returned HTTP ${resp.status}` };
      const xml = await resp.text();
      assertSafeXml(xml);
      const key = extractXmlTag(xml, "Key");
      const err = extractXmlTag(xml, "Error");
      const subExp = extractXmlTag(xml, "SubExp");
      if (key) {
        this.qrzKey = key;
        this.qrzKeyUser = cleanUser;
        return {
          ok: true,
          message: `QRZ XML login verified for ${cleanUser}${subExp ? ` (SubExp: ${subExp})` : ""}.`,
        };
      }
      return { ok: false, message: err || "QRZ login failed (no session key returned)." };
    } catch (err) {
      return { ok: false, message: `QRZ connection error: ${err instanceof Error ? err.message : String(err)}` };
    }
  }

  /**
   * Ensures QRZ key asynchronously.
   * @param db — DB input parameter.
   * @param forceRefresh — force refresh input parameter.
   */
  private async ensureQrzKey(db: NetLoggerDb, forceRefresh = false): Promise<string | null> {
    const [user, pass] = getEffectiveQrzCredentials(db);
    if (!user || !pass) return null;
    if (!forceRefresh && this.qrzKey && this.qrzKeyUser === user) return this.qrzKey;
    const res = await this.testQrzCredentials(user, pass);
    return res.ok ? this.qrzKey : null;
  }

  /**
   * Fetchs QRZ asynchronously.
   * @param db — DB input parameter.
   * @param callsign — callsign input parameter.
   */
  private async fetchQrz(db: NetLoggerDb, callsign: string): Promise<Partial<OperatorRecord> | null> {
    let key = await this.ensureQrzKey(db, false);
    if (!key) return null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const url = `${QRZ_URL}?s=${encodeURIComponent(key)}&callsign=${encodeURIComponent(callsign)}`;
        const resp = await this.fetchImpl(url, { headers: { "User-Agent": USER_AGENT } });
        if (!resp.ok) return null;
        const xml = await resp.text();
        assertSafeXml(xml);
        const sessErr = extractXmlTag(xml, "Error");
        if (sessErr && /session|invalid|timeout/i.test(sessErr) && attempt === 0) {
          key = await this.ensureQrzKey(db, true);
          if (!key) return null;
          continue;
        }
        const returnedCall = extractXmlTag(xml, "call");
        if (!returnedCall) return null;
        const fname = extractXmlTag(xml, "fname");
        const lname = extractXmlTag(xml, "name");
        const city = extractXmlTag(xml, "addr2");
        const state = extractXmlTag(xml, "state");
        const county = extractXmlTag(xml, "county");
        const country = extractXmlTag(xml, "country");
        const grid = extractXmlTag(xml, "grid");
        const licClass = extractXmlTag(xml, "class");
        const qth = [city, state || country].filter(Boolean).join(", ");
        return {
          callsign: returnedCall.toUpperCase(),
          name: [fname, lname].filter(Boolean).join(" ").trim(),
          qth,
          city,
          state,
          county,
          grid,
          country,
          license_class: licClass,
          source: "qrz",
        };
      } catch {
        return null;
      }
    }
    return null;
  }

  /**
   * Fetchs callook asynchronously.
   * @param callsign — callsign input parameter.
   */
  private async fetchCallook(callsign: string): Promise<Partial<OperatorRecord> | null> {
    try {
      const resp = await this.fetchImpl(`${CALLOOK_URL}/${encodeURIComponent(callsign)}/json`, {
        headers: { "User-Agent": USER_AGENT },
      });
      if (!resp.ok) return null;
      const data = (await resp.json()) as {
        status?: string;
        name?: string;
        current?: { callsign?: string; operClass?: string };
        address?: { line2?: string };
        location?: { gridsquare?: string };
      };
      if (data.status !== "VALID") return null;
      const line2 = (data.address?.line2 || "").trim();
      const cityState = line2.replace(/\s+\d{5}(?:-\d{4})?$/, "").trim();
      const [city = "", state = ""] = cityState.split(",").map((p) => p.trim());
      return {
        callsign: (data.current?.callsign || callsign).toUpperCase(),
        name: (data.name || "").trim(),
        qth: cityState,
        city,
        state,
        county: "",
        grid: (data.location?.gridsquare || "").trim(),
        country: "United States",
        license_class: (data.current?.operClass || "").trim(),
        source: "callook",
      };
    } catch {
      return null;
    }
  }

  /**
   * Lookups asynchronously.
   * @param db — DB input parameter.
   * @param rawCallsign — raw callsign input parameter.
   * @param refresh — refresh input parameter.
   */
  async lookup(db: NetLoggerDb, rawCallsign: string, refresh = false): Promise<Record<string, unknown>> {
    const normalized = normalizeCallsign(rawCallsign);
    const base = baseCallsign(normalized);
    const cachedRow = db.queryOne("SELECT * FROM operators WHERE callsign IN (?, ?) LIMIT 1", [normalized, base]);
    const cached = cachedRow ? NetLoggerDb.mapOperator(cachedRow) : null;

    if (cached && !refresh) {
      const ttlDays = getPreferences(db).lookup_cache_ttl_days || 30;
      const ageMs = Date.now() - Date.parse(cached.cached_at || "");
      if (Number.isFinite(ageMs) && ageMs < ttlDays * 24 * 3600 * 1000 && (cached.name || cached.qth)) {
        return { ...cached, found: true, from_cache: true };
      }
    }

    const prefs = getPreferences(db);
    const sharedDir = path.dirname(prefs.radiograms_dir || db.baseDir);
    if (!refresh) {
      const ttlDays = prefs.lookup_cache_ttl_days || 30;
      const sharedCached = readSharedOperatorCache(sharedDir, base, ttlDays);
      if (sharedCached && (sharedCached.name || sharedCached.qth)) {
        return {
          callsign: sharedCached.callsign || base,
          name: sharedCached.name || "",
          qth: sharedCached.qth || sharedCached.city_state_zip || "",
          city: sharedCached.city || "",
          state: sharedCached.state || "",
          county: sharedCached.county || "",
          grid: sharedCached.grid || "",
          country: sharedCached.country || "",
          license_class: sharedCached.license_class || "",
          preferred_name: cached?.preferred_name || "",
          spotter_id: cached?.spotter_id || "",
          races_id: cached?.races_id || "",
          notes: cached?.notes || "",
          source: "cache",
          found: true,
          from_cache: true,
        };
      }
    }

    const fetched = (await this.fetchQrz(db, base)) || (await this.fetchCallook(base));
    if (fetched) {
      const now = utcNowIso();
      const targetCall = fetched.callsign || base;
      const merged = {
        callsign: targetCall,
        name: fetched.name || cached?.name || "",
        qth: fetched.qth || cached?.qth || "",
        city: fetched.city || cached?.city || "",
        state: fetched.state || cached?.state || "",
        county: fetched.county || cached?.county || "",
        grid: fetched.grid || cached?.grid || "",
        country: fetched.country || cached?.country || "",
        license_class: fetched.license_class || cached?.license_class || "",
        preferred_name: cached?.preferred_name || "",
        spotter_id: cached?.spotter_id || "",
        races_id: cached?.races_id || "",
        notes: cached?.notes || "",
        source: fetched.source || "callook",
      };
      db.run(
        `INSERT INTO operators (
           callsign, name, qth, city, state, county, grid, country, license_class,
           preferred_name, spotter_id, races_id, notes, source, checkin_count, last_seen_at, cached_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(callsign) DO UPDATE SET
           name = CASE WHEN excluded.name != '' THEN excluded.name ELSE operators.name END,
           qth = CASE WHEN excluded.qth != '' THEN excluded.qth ELSE operators.qth END,
           city = CASE WHEN excluded.city != '' THEN excluded.city ELSE operators.city END,
           state = CASE WHEN excluded.state != '' THEN excluded.state ELSE operators.state END,
           county = CASE WHEN excluded.county != '' THEN excluded.county ELSE operators.county END,
           grid = CASE WHEN excluded.grid != '' THEN excluded.grid ELSE operators.grid END,
           country = CASE WHEN excluded.country != '' THEN excluded.country ELSE operators.country END,
           license_class = CASE WHEN excluded.license_class != '' THEN excluded.license_class ELSE operators.license_class END,
           source = excluded.source,
           cached_at = excluded.cached_at`,
        [
          merged.callsign,
          merged.name,
          merged.qth,
          merged.city,
          merged.state,
          merged.county,
          merged.grid,
          merged.country,
          merged.license_class,
          merged.preferred_name,
          merged.spotter_id,
          merged.races_id,
          merged.notes,
          merged.source,
          cached?.checkin_count ?? 0,
          cached?.last_seen_at ?? null,
          now,
        ]
      );
      db.persist();
      writeSharedOperatorCache(sharedDir, {
        found: true,
        source: (merged.source as "qrz" | "callook") || "callook",
        callsign: merged.callsign,
        name: merged.name,
        address: "",
        city: merged.city,
        state: merged.state,
        zip: "",
        city_state_zip: [merged.city, merged.state].filter(Boolean).join(", "),
        county: merged.county,
        qth: merged.qth,
        grid: merged.grid,
        lat: null,
        lon: null,
        country: merged.country,
        license_class: merged.license_class,
        email: "",
      });
      const saved = NetLoggerDb.mapOperator(db.queryOne("SELECT * FROM operators WHERE callsign = ?", [merged.callsign])!);
      return { ...saved, found: true, from_cache: false };
    }

    if (cached) {
      return { ...cached, found: true, from_cache: true };
    }

    return {
      callsign: normalized,
      name: "",
      qth: "",
      city: "",
      state: "",
      county: "",
      grid: "",
      country: "",
      license_class: "",
      preferred_name: "",
      spotter_id: "",
      races_id: "",
      notes: "",
      source: "none",
      found: false,
      from_cache: false,
    };
  }
}
