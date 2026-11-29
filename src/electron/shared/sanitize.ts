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

export function safeChildPath(baseDir: string, filename: string): string {
  try {
    return coreSafeChildPath(baseDir, filename);
  } catch (err) {
    throw new ApiError(400, err instanceof Error ? err.message : "Invalid filename");
  }
}

export function normalizeCallsign(raw: string): string {
  try {
    return coreNormalizeCallsign(raw);
  } catch {
    throw new ApiError(422, "Invalid callsign format");
  }
}
