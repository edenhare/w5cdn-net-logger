/**
 * @file src/electron/shared/sanitize.ts — String sanitization, UTC timestamp formatters, and CSV/HTML escaping helpers.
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
import {
  CTRL_CHARS_RE,
  CTRL_CHARS_TEST_RE,
  baseCallsign,
  cleanSingleLine,
  csvSafeCell,
  inferBandFromFreq,
  normalizeCallsign as coreNormalizeCallsign,
  parseFrequencyMhz,
  safeChildPath as coreSafeChildPath,
  sanitizeFolderPath,
  sanitizeHost,
  sanitizeHttpUrl,
  utcNowIso,
} from "w5cdn-suite-core";
import { ApiError } from "./types";

export {
  CTRL_CHARS_RE,
  CTRL_CHARS_TEST_RE,
  baseCallsign,
  cleanSingleLine,
  csvSafeCell,
  inferBandFromFreq,
  parseFrequencyMhz,
  sanitizeFolderPath,
  sanitizeHost,
  sanitizeHttpUrl,
  utcNowIso,
};

/**
 * Handles safe child path.
 * @param baseDir — base dir input parameter.
 * @param filename — filename input parameter.
 */
export function safeChildPath(baseDir: string, filename: string): string {
  try {
    return coreSafeChildPath(baseDir, filename);
  } catch (err) {
    throw new ApiError(400, err instanceof Error ? err.message : "Invalid filename");
  }
}

/**
 * Handles normalize callsign.
 * @param raw — raw input parameter.
 */
export function normalizeCallsign(raw: string): string {
  try {
    return coreNormalizeCallsign(raw);
  } catch {
    throw new ApiError(422, "Invalid callsign format");
  }
}
