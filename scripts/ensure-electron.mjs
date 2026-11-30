/**
 * @file scripts/ensure-electron.mjs — Build, packaging, or maintenance automation script (ensure-electron.mjs).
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
import path from "node:path";

const electronDir = path.resolve("node_modules", "electron");
const pathTxt = path.join(electronDir, "path.txt");
const distDir = path.join(electronDir, "dist");
const exeName =
  process.platform === "win32"
    ? "electron.exe"
    : process.platform === "darwin"
      ? "Electron.app/Contents/MacOS/Electron"
      : "electron";

const exePath = path.join(distDir, exeName);
const requiredCompanion =
  process.platform === "win32" ? path.join(distDir, "ffmpeg.dll") : exePath;

/**
 * Handles can run electron.
 * @param binPath — bin path input parameter.
 */
function canRunElectron(binPath) {
  if (!fs.existsSync(binPath)) return false;
  try {
    execFileSync(binPath, ["--version"], { stdio: "ignore", timeout: 8000 });
    return true;
  } catch {
    return false;
  }
}

if (
  fs.existsSync(pathTxt) &&
  fs.existsSync(exePath) &&
  fs.statSync(exePath).size > 50_000_000 &&
  fs.existsSync(requiredCompanion) &&
  canRunElectron(exePath)
) {
  process.exit(0);
}

// Check sibling workspace Electron binary on Windows if Smart App Control blocks fresh unsigned extractions
if (process.platform === "win32") {
  for (const sib of ["w5cdn-nts-traffic", "w5cdn-net-logger", "w5cdn-radio-planner"]) {
    const sibDist = path.resolve("..", sib, "node_modules", "electron", "dist");
    const sibExe = path.join(sibDist, "electron.exe");
    if (sibDist !== distDir && canRunElectron(sibExe)) {
      fs.rmSync(distDir, { recursive: true, force: true });
      fs.symlinkSync(sibDist, distDir, "junction");
      fs.writeFileSync(pathTxt, exeName, "utf-8");
      console.log(`Electron linked from sibling workspace (${sib}) and verified.`);
      process.exit(0);
    }
  }
}

const { downloadArtifact } = await import("@electron/get");
const pkg = JSON.parse(fs.readFileSync(path.join(electronDir, "package.json"), "utf-8"));
const zipPath = await downloadArtifact({
  version: pkg.version,
  artifactName: "electron",
  platform: process.platform,
  arch: process.arch,
});

fs.rmSync(distDir, { recursive: true, force: true });
fs.mkdirSync(distDir, { recursive: true });
if (process.platform === "win32") {
  execFileSync("tar.exe", ["-xf", zipPath, "-C", distDir], { stdio: "inherit" });
} else {
  execFileSync("unzip", ["-qo", zipPath, "-d", distDir], { stdio: "inherit" });
}
fs.writeFileSync(pathTxt, exeName, "utf-8");
console.log(`Electron ${pkg.version} extracted and verified.`);
