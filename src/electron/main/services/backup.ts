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
import fs from "node:fs";
import path from "node:path";
import { buildSqliteBackupZip, restoreSqliteBackupZip } from "w5cdn-suite-core";
import { APP_VERSION } from "../../shared/defaults";
import { ApiError } from "../../shared/types";
import type { NetLoggerDb } from "../db";
import { getRadiogramsDir, syncRestoredSharedSettings } from "./preferences";

/**
 * Exports backup ZIP asynchronously.
 * @param db — DB input parameter.
 */
export async function exportBackupZip(
  db: NetLoggerDb,
  env: Record<string, string | undefined> = process.env
): Promise<Buffer> {
  return buildSqliteBackupZip({
    appName: "W5CDN Net Logger",
    appVersion: APP_VERSION,
    dbFileName: "net_logger.db",
    dbBytes: Buffer.from(db.exportBytes()),
    radiogramsDir: getRadiogramsDir(db, env),
  });
}

export async function restoreBackupZip(
  db: NetLoggerDb,
  zipBytes: Buffer,
  env: Record<string, string | undefined> = process.env
): Promise<{
  ok: boolean;
  restored_radiograms: number;
  message: string;
  counts: { nets: number; checkins: number; operators: number; radiograms: number };
}> {
  try {
    if (db.dbPath && fs.existsSync(db.dbPath)) {
      try {
        const preRestorePath = path.join(path.dirname(db.dbPath), "net_logger.pre_restore.bak");
        fs.copyFileSync(db.dbPath, preRestorePath);
      } catch {
        // non-fatal if pre-restore copy cannot be written
      }
    }
    const res = await restoreSqliteBackupZip({
      expectedDbFileName: "net_logger.db",
      zipBytes,
      radiogramsDir: getRadiogramsDir(db, env),
      onReplaceDbBytes: async (bytes) => {
        await db.replaceFromBytes(bytes);
      },
    });
    syncRestoredSharedSettings(db, env);
    const nets = Number(db.queryOne<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM nets")?.cnt || 0);
    const checkins = Number(db.queryOne<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM checkins")?.cnt || 0);
    const operators = Number(db.queryOne<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM operators")?.cnt || 0);
    const radiograms = Number(db.queryOne<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM radiograms")?.cnt || 0);
    return {
      ...res,
      counts: { nets, checkins, operators, radiograms },
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const status = msg.includes("maximum allowed size") ? 413 : 400;
    throw new ApiError(status, msg);
  }
}
