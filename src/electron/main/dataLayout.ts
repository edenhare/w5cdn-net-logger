/**
 * @file src/electron/main/dataLayout.ts — Unified W5CDN/data folder layout and non-destructive legacy migration for Net Logger.
 * @project W5CDN Net Logger (w5cdn-net-logger)
 * @author Eden Blackfoot-Hare (Eden Hare), W5CDN
 * @copyright Copyright (C) 2026 Eden Blackfoot-Hare (Eden Hare), W5CDN. All rights reserved.
 * @license GPL-3.0-only
 */
import fs from "node:fs";
import path from "node:path";

export interface NetLoggerDataPaths {
  suiteRoot: string;
  dataDir: string;
  sharedDir: string;
  cacheDir: string;
  dbPath: string;
  radiogramsDir: string;
  outboxDir: string;
  legacyRadiogramsDirs: string[];
}

const SHARED_FILES = [
  "config.txt",
  "qrz-credentials.json",
  "digital-routing.json",
  "operators-cache.json",
  "installed-apps.json",
];

function copyFileIfMissing(src: string, dest: string): boolean {
  if (!fs.existsSync(src) || fs.existsSync(dest)) return false;
  try {
    if (!fs.statSync(src).isFile()) return false;
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
    return true;
  } catch {
    return false;
  }
}

function copyDirFilesIfMissing(srcDir: string, destDir: string): number {
  if (!fs.existsSync(srcDir)) return 0;
  let copied = 0;
  try {
    fs.mkdirSync(destDir, { recursive: true });
    for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      if (copyFileIfMissing(path.join(srcDir, entry.name), path.join(destDir, entry.name))) {
        copied += 1;
      }
    }
  } catch {
    // non-fatal
  }
  return copied;
}

export function resolveNetLoggerDataPaths(opts: {
  osAppDataDir: string;
  isPackaged: boolean;
  cwd?: string;
  env?: Record<string, string | undefined>;
}): NetLoggerDataPaths {
  const env = opts.env || process.env;
  const cwd = opts.cwd || process.cwd();
  const suiteRoot = env.W5CDN_SUITE_DIR
    ? path.resolve(env.W5CDN_SUITE_DIR)
    : path.join(path.resolve(opts.osAppDataDir), "W5CDN");

  if (env.NET_LOGGER_DATA_DIR?.trim()) {
    const dataDir = path.resolve(env.NET_LOGGER_DATA_DIR.trim());
    const sharedDir = path.join(dataDir, "shared");
    const dbPath = env.NET_LOGGER_DB ? path.resolve(env.NET_LOGGER_DB) : path.join(dataDir, "net_logger.db");
    return {
      suiteRoot,
      dataDir,
      sharedDir,
      cacheDir: dataDir,
      dbPath,
      radiogramsDir: env.RADIOGRAMS_DIR ? path.resolve(env.RADIOGRAMS_DIR) : path.join(sharedDir, "radiograms"),
      outboxDir: env.OUTBOX_DIR ? path.resolve(env.OUTBOX_DIR) : path.join(sharedDir, "outbox"),
      legacyRadiogramsDirs: [],
    };
  }

  if (!opts.isPackaged && !env.W5CDN_SUITE_DIR) {
    const dataDir = path.resolve(cwd);
    const sharedDir = path.join(dataDir, "shared");
    const dbPath = env.NET_LOGGER_DB ? path.resolve(env.NET_LOGGER_DB) : path.join(dataDir, "net_logger.db");
    return {
      suiteRoot,
      dataDir,
      sharedDir,
      cacheDir: path.join(suiteRoot, "cache", "Net-Logger"),
      dbPath,
      radiogramsDir: env.RADIOGRAMS_DIR ? path.resolve(env.RADIOGRAMS_DIR) : path.join(dataDir, "radiograms"),
      outboxDir: env.OUTBOX_DIR ? path.resolve(env.OUTBOX_DIR) : path.join(dataDir, "outbox"),
      legacyRadiogramsDirs: [],
    };
  }

  const dataDir = path.join(suiteRoot, "data");
  const sharedDir = path.join(dataDir, "shared");
  const cacheDir = path.join(suiteRoot, "cache", "Net-Logger");
  const dbPath = env.NET_LOGGER_DB ? path.resolve(env.NET_LOGGER_DB) : path.join(dataDir, "net_logger.db");
  const radiogramsDir = env.RADIOGRAMS_DIR ? path.resolve(env.RADIOGRAMS_DIR) : path.join(sharedDir, "radiograms");
  const outboxDir = env.OUTBOX_DIR ? path.resolve(env.OUTBOX_DIR) : path.join(sharedDir, "outbox");

  const legacySharedDir = path.join(suiteRoot, "shared");
  const legacySuiteAppDir = path.join(suiteRoot, "Net-Logger");
  const legacyFlatAppDir = path.join(path.resolve(opts.osAppDataDir), "w5cdn-net-logger");

  // Non-destructive migration into W5CDN/data (copies only when destination does not yet exist)
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(radiogramsDir, { recursive: true });
  fs.mkdirSync(outboxDir, { recursive: true });

  for (const fname of SHARED_FILES) {
    copyFileIfMissing(path.join(legacySharedDir, fname), path.join(sharedDir, fname));
  }
  copyDirFilesIfMissing(path.join(legacySharedDir, "radiograms"), radiogramsDir);
  copyDirFilesIfMissing(path.join(legacySharedDir, "outbox"), outboxDir);

  const legacyDbCandidates = [
    path.join(legacySuiteAppDir, "net_logger.db"),
    path.join(legacyFlatAppDir, "net_logger.db"),
  ];
  for (const cand of legacyDbCandidates) {
    if (copyFileIfMissing(cand, dbPath)) {
      break;
    }
  }

  for (const legacyDir of [legacySuiteAppDir, legacyFlatAppDir]) {
    copyFileIfMissing(path.join(legacyDir, "config.txt"), path.join(sharedDir, "config.txt"));
    copyDirFilesIfMissing(path.join(legacyDir, "radiograms"), radiogramsDir);
    copyDirFilesIfMissing(path.join(legacyDir, "outbox"), outboxDir);
  }

  return {
    suiteRoot,
    dataDir,
    sharedDir,
    cacheDir,
    dbPath,
    radiogramsDir,
    outboxDir,
    legacyRadiogramsDirs: [
      path.join(legacySharedDir, "radiograms"),
      path.join(legacySuiteAppDir, "radiograms"),
      path.join(legacyFlatAppDir, "radiograms"),
    ],
  };
}
