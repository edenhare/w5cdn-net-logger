/**
 * @file scripts/run-smoke.mjs — Build, packaging, or maintenance automation script (run-smoke.mjs).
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
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
const packagedExe = process.argv[2] ? path.resolve(process.argv[2]) : null;
const exePath = packagedExe || require("electron");
const exeArgs = packagedExe ? [] : ["."];
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "net-logger-smoke-"));

try {
  const output = execFileSync(exePath, exeArgs, {
    encoding: "utf-8",
    timeout: 45_000,
    env: {
      ...process.env,
      NET_LOGGER_SMOKE_TEST: "1",
      NET_LOGGER_DATA_DIR: tmpDir,
    },
  });
  process.stdout.write(output);
  if (!output.includes("ELECTRON_NET_LOGGER_SMOKE_OK")) {
    throw new Error("Smoke test did not emit ELECTRON_NET_LOGGER_SMOKE_OK");
  }
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
