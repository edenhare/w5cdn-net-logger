import { buildSqliteBackupZip, restoreSqliteBackupZip } from "w5cdn-suite-core";
import { APP_VERSION } from "../../shared/defaults";
import { ApiError } from "../../shared/types";
import type { NetLoggerDb } from "../db";
import { getRadiogramsDir } from "./preferences";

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
