/**
 * @file src/electron/main/services/backup.ts — Full-snapshot ZIP backup and restore service for Net Logger SQLite database and radiogram files.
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
import { buildSqliteBackupZip, restoreSqliteBackupZip } from "w5cdn-suite-core";
import { APP_VERSION } from "../../shared/defaults";
import { ApiError } from "../../shared/types";
import type { NetLoggerDb } from "../db";
import { getRadiogramsDir } from "./preferences";

/**
 * Exports backup ZIP asynchronously.
 * @param db — DB input parameter.
 */
export async function exportBackupZip(db: NetLoggerDb): Promise<Buffer> {
  return buildSqliteBackupZip({
    appName: "W5CDN Net Logger",
    appVersion: APP_VERSION,
    dbFileName: "net_logger.db",
    dbBytes: Buffer.from(db.exportBytes()),
    radiogramsDir: getRadiogramsDir(db),
  });
}

export async function restoreBackupZip(
  db: NetLoggerDb,
  zipBytes: Buffer
): Promise<{ ok: boolean; restored_radiograms: number; message: string }> {
  try {
    return await restoreSqliteBackupZip({
      expectedDbFileName: "net_logger.db",
      zipBytes,
      radiogramsDir: getRadiogramsDir(db),
      onReplaceDbBytes: async (bytes) => {
        await db.replaceFromBytes(bytes);
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const status = msg.includes("maximum allowed size") ? 413 : 400;
    throw new ApiError(status, msg);
  }
}
