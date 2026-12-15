/**
 * @file src/electron/main/main.ts — Electron main-process entry point, custom app:// protocol handler, single-instance lock, and window lifecycle.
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
import { app, BrowserWindow, dialog, ipcMain, Menu, protocol, session, shell } from "electron";
import {
  SUITE_DESKTOP_CSP,
  appendSuiteDiagnosticLog,
  applyGitUpdate,
  applyStandaloneUpdate,
  checkForUpdate,
  cleanupUpdateStaging,
  isTrustedDesktopIpcSender,
  loadSuiteWindowState,
  sanitizeHttpUrl,
  saveSuiteWindowState,
  type UpdateCheckResult,
  type UpdateProgressEvent,
} from "w5cdn-suite-core";
import { APP_TITLE, APP_VERSION } from "../shared/defaults";
import { resolveNetLoggerDataPaths } from "./dataLayout";
import { loadConfigFile, NetLoggerDb } from "./db";
import { ApiRouter } from "./router";
import { exportBackupZip } from "./services/backup";

const isSmokeBoot = process.env.NET_LOGGER_SMOKE_TEST === "1";
if (!isSmokeBoot) {
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
  } else {
    app.on("second-instance", () => {
      if (mainWindow) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.focus();
      }
    });
  }
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: "app",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json",
};

let mainWindow: BrowserWindow | null = null;
let db: NetLoggerDb | null = null;

/**
 * Resolves unified W5CDN/data paths (separated from Electron's Chromium runtime cache).
 */
function resolveDataPaths() {
  return resolveNetLoggerDataPaths({
    osAppDataDir: app.getPath("appData"),
    isPackaged: app.isPackaged,
    cwd: process.cwd(),
    env: process.env,
  });
}

if (app.isPackaged && !process.env.NET_LOGGER_DATA_DIR) {
  const { cacheDir } = resolveDataPaths();
  fs.mkdirSync(cacheDir, { recursive: true });
  app.setPath("userData", cacheDir);
}

/**
 * Resolves static dir.
 */
function resolveStaticDir(): string {
  const packagedDist = path.join(__dirname, "..", "static");
  if (fs.existsSync(packagedDist)) return packagedDist;
  return path.resolve("src", "static");
}

/**
 * Registers app protocol.
 * @param router — router input parameter.
 * @param staticDir — static dir input parameter.
 */
function registerAppProtocol(router: ApiRouter, staticDir: string): void {
  const staticRoot = path.resolve(staticDir);
  const staticAssetCache = new Map<string, { body: Buffer; contentType: string }>();

  protocol.handle("app", async (request) => {
    const url = new URL(request.url);
    const pathname = url.pathname;

    // 1. In-process API dispatch (zero localhost HTTP port!)
    if (pathname.startsWith("/api/")) {
      let body: unknown = undefined;
      let binaryBody: Buffer | undefined = undefined;
      if (request.method !== "GET" && request.method !== "HEAD") {
        const contentType = (request.headers.get("content-type") || "").toLowerCase();
        if (pathname === "/api/backup/restore" || contentType.includes("application/zip") || contentType.includes("octet-stream")) {
          const ab = await request.arrayBuffer();
          binaryBody = Buffer.from(ab);
        } else {
          const text = await request.text();
          if (text) body = text;
        }
      }

      const res = await router.dispatch({
        method: request.method,
        path: `${pathname}${url.search}`,
        body,
        binaryBody,
      });

      const headers = new Headers(res.headers || {});
      headers.set("Content-Type", res.contentType);
      headers.set("X-Content-Type-Options", "nosniff");
      headers.set("Content-Security-Policy", SUITE_DESKTOP_CSP);
      if (res.status === 204) {
        return new Response(null, { status: 204, headers });
      }
      if (res.isBinary && Array.isArray(res.body)) {
        return new Response(new Uint8Array(res.body), { status: res.status, headers });
      }
      const payload =
        res.contentType.includes("application/json") && typeof res.body !== "string"
          ? JSON.stringify(res.body)
          : String(res.body ?? "");
      return new Response(payload, { status: res.status, headers });
    }

    // 2. Static asset serving from dist/static (with in-memory cache when packaged)
    let rel = "index.html";
    if (pathname === "/favicon.ico") {
      rel = "icon.ico";
    } else if (pathname.startsWith("/static/")) {
      rel = pathname.slice("/static/".length);
    } else if (pathname !== "/" && pathname !== "/index.html") {
      rel = pathname.replace(/^\/+/, "");
    }

    const target = path.resolve(staticRoot, rel);
    if (!target.startsWith(staticRoot + path.sep) && target !== path.join(staticRoot, "index.html")) {
      return new Response("Forbidden", { status: 403 });
    }
    if (app.isPackaged && staticAssetCache.has(target)) {
      const cached = staticAssetCache.get(target)!;
      return new Response(new Uint8Array(cached.body), {
        status: 200,
        headers: {
          "Content-Type": cached.contentType,
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": SUITE_DESKTOP_CSP,
        },
      });
    }
    if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
      return new Response("Not Found", { status: 404 });
    }
    const ext = path.extname(target).toLowerCase();
    const contentType = MIME_TYPES[ext] || "application/octet-stream";
    const fileBuf = fs.readFileSync(target);
    if (app.isPackaged) {
      staticAssetCache.set(target, { body: fileBuf, contentType });
    }
    return new Response(new Uint8Array(fileBuf), {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": SUITE_DESKTOP_CSP,
      },
    });
  });
}

/**
 * Registers desktop IPC.
 */
function registerDesktopIpc(): void {
  ipcMain.handle(
    "desktop:saveTextFile",
    async (event, args: { filename: string; content: string; dialogKind?: string }) => {
      const senderUrl = event?.senderFrame?.url || event?.sender?.getURL?.() || "";
      if (senderUrl && !isTrustedDesktopIpcSender(senderUrl)) {
        throw new Error("Untrusted IPC sender origin");
      }
      const filtersByKind: Record<string, Electron.FileFilter[]> = {
        csv: [{ name: "CSV Spreadsheet", extensions: ["csv"] }],
        adi: [{ name: "ADIF Amateur Radio Log", extensions: ["adi", "adif"] }],
        json: [{ name: "W5CDN Net Handoff Package", extensions: ["json"] }],
        txt: [{ name: "Text File", extensions: ["txt"] }],
      };
      const filters = filtersByKind[args.dialogKind || "txt"] || filtersByKind.txt;
      const opts: Electron.SaveDialogOptions = {
        defaultPath: args.filename || "export.txt",
        filters: [...filters, { name: "All Files", extensions: ["*"] }],
      };
      const res = mainWindow ? await dialog.showSaveDialog(mainWindow, opts) : await dialog.showSaveDialog(opts);
      if (res.canceled || !res.filePath) {
        return { saved: false, cancelled: true };
      }
      fs.writeFileSync(res.filePath, args.content ?? "", "utf-8");
      return { saved: true, path: res.filePath };
    }
  );
}

/**
 * Creates window asynchronously.
 */
async function createWindow(): Promise<void> {
  const isSmoke = process.env.NET_LOGGER_SMOKE_TEST === "1";
  const dataPaths = resolveDataPaths();
  const { dataDir, sharedDir, dbPath, radiogramsDir, outboxDir, legacyRadiogramsDirs } = dataPaths;
  fs.mkdirSync(dataDir, { recursive: true });

  process.on("uncaughtException", (err) => {
    appendSuiteDiagnosticLog({
      baseDir: dataDir,
      level: "ERROR",
      event: "UNCAUGHT_EXCEPTION",
      detail: err,
    });
  });
  process.on("unhandledRejection", (reason) => {
    appendSuiteDiagnosticLog({
      baseDir: dataDir,
      level: "ERROR",
      event: "UNHANDLED_REJECTION",
      detail: reason,
    });
  });

  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => {
    callback(false);
  });
  loadConfigFile(path.join(dataDir, "config.txt"));
  loadConfigFile(path.join(dataDir, ".env"));
  cleanupUpdateStaging(dataDir);
  fs.mkdirSync(radiogramsDir, { recursive: true });
  fs.mkdirSync(outboxDir, { recursive: true });
  loadConfigFile(path.join(sharedDir, "config.txt"));
  if (!process.env.RADIOGRAMS_DIR) {
    process.env.RADIOGRAMS_DIR = radiogramsDir;
  }

  db = await NetLoggerDb.open(dbPath, dataDir);
  // Migrate stored radiograms_dir if it still points to a pre-W5CDN/data legacy path
  const storedRgDir = (db.getStoredSettings().radiograms_dir || "").trim();
  if (storedRgDir && legacyRadiogramsDirs.some((legacy) => path.resolve(storedRgDir).toLowerCase() === path.resolve(legacy).toLowerCase())) {
    db.setSetting("radiograms_dir", radiogramsDir, new Date().toISOString());
    db.persist();
  }
  let lastUpdateCheck: UpdateCheckResult | null = null;
  let lastUpdateProgress: UpdateProgressEvent = {
    stage: "idle",
    percent: null,
    downloaded_bytes: 0,
    total_bytes: 0,
    message: "",
  };
  const repoRoot = path.resolve(__dirname, "..", "..");
  const createPreUpdateBackup = async (): Promise<string | null> => {
    if (db) {
      try {
        db.persist();
        const zipBuf = await exportBackupZip(db);
        const bakPath = path.join(dataDir, "net_logger.pre_update.bak");
        fs.writeFileSync(bakPath, zipBuf);
        return bakPath;
      } catch {
        return null;
      }
    }
    return null;
  };
  const router = new ApiRouter(db, {
    updateCheckFn: async () => {
      const res = await checkForUpdate({
        appName: APP_TITLE,
        currentVersion: APP_VERSION,
        repo: "edenhare/w5cdn-net-logger",
        projectDir: repoRoot,
      });
      lastUpdateCheck = res;
      return res as unknown as Record<string, unknown>;
    },
    updateProgressFn: () => lastUpdateProgress as unknown as Record<string, unknown>,
    updateApplyFn: async () => {
      lastUpdateProgress = {
        stage: "checking",
        percent: 0,
        downloaded_bytes: 0,
        total_bytes: 0,
        message: "Checking latest GitHub Release...",
      };
      const checkRes =
        lastUpdateCheck ??
        (await checkForUpdate({
          appName: APP_TITLE,
          currentVersion: APP_VERSION,
          repo: "edenhare/w5cdn-net-logger",
          projectDir: repoRoot,
        }));
      lastUpdateCheck = checkRes;
      if (!checkRes.update_available || !checkRes.can_self_update) {
        lastUpdateProgress = {
          stage: "idle",
          percent: null,
          downloaded_bytes: 0,
          total_bytes: 0,
          message: checkRes.message,
        };
        return {
          ok: false,
          message: checkRes.message,
          target_version: checkRes.latest_version,
        };
      }
      if (checkRes.install_mode === "git") {
        lastUpdateProgress = {
          stage: "installing",
          percent: null,
          downloaded_bytes: 0,
          total_bytes: 0,
          message: "Updating Git checkout...",
        };
        const res = await applyGitUpdate({
          appName: APP_TITLE,
          currentVersion: APP_VERSION,
          projectDir: repoRoot,
          createPreUpdateBackupFn: createPreUpdateBackup,
        });
        if (res.ok && res.restart_required) {
          setTimeout(() => {
            app.relaunch();
            app.exit(0);
          }, 800);
        }
        return res;
      }
      if (checkRes.install_mode === "standalone" && checkRes.asset_url && checkRes.asset_name && checkRes.checksum_url) {
        return applyStandaloneUpdate({
          baseDir: dataDir,
          currentVersion: APP_VERSION,
          appName: APP_TITLE,
          assetName: checkRes.asset_name,
          assetUrl: checkRes.asset_url,
          checksumUrl: checkRes.checksum_url,
          installDir: app.isPackaged ? path.dirname(process.execPath) : undefined,
          relaunchExePath: app.isPackaged ? process.execPath : undefined,
          createPreUpdateBackupFn: createPreUpdateBackup,
          onProgress: (ev) => {
            lastUpdateProgress = ev;
          },
          onRestartRequested: () => {
            if (db) {
              db.close();
              db = null;
            }
            app.quit();
          },
        });
      }
      return {
        ok: false,
        message: "Use GitHub Releases to download the latest installer.",
        target_version: checkRes.latest_version,
      };
    },
  });
  const staticDir = resolveStaticDir();

  registerAppProtocol(router, staticDir);
  registerDesktopIpc();

  const iconPath = path.join(staticDir, process.platform === "win32" ? "icon.ico" : "icon.png");
  const winState = loadSuiteWindowState(dataDir, { width: 1440, height: 920 });

  mainWindow = new BrowserWindow({
    width: winState.width,
    height: winState.height,
    ...(typeof winState.x === "number" && typeof winState.y === "number" ? { x: winState.x, y: winState.y } : {}),
    minWidth: 1024,
    minHeight: 680,
    show: !isSmoke,
    autoHideMenuBar: true,
    title: APP_TITLE,
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
    },
  });

  if (process.platform !== "darwin") {
    Menu.setApplicationMenu(null);
    mainWindow.removeMenu();
  }
  mainWindow.setMenuBarVisibility(false);

  if (!isSmoke && winState.isMaximized) {
    mainWindow.maximize();
  }

  // Safe external link handling (only http/https)
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    const safe = sanitizeHttpUrl(url);
    if (safe) {
      void shell.openExternal(safe);
    }
    return { action: "deny" };
  });

  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (!url.startsWith("app://local/")) {
      event.preventDefault();
      const safe = sanitizeHttpUrl(url);
      if (safe) {
        void shell.openExternal(safe);
      }
    }
  });

  let boundsSaveTimer: NodeJS.Timeout | null = null;
  const persistWindowBounds = () => {
    if (!mainWindow || isSmoke || mainWindow.isDestroyed()) return;
    const isMaximized = mainWindow.isMaximized();
    const bounds = isMaximized ? mainWindow.getNormalBounds() : mainWindow.getBounds();
    saveSuiteWindowState(dataDir, {
      width: bounds.width,
      height: bounds.height,
      x: bounds.x,
      y: bounds.y,
      isMaximized,
    });
  };
  const schedulePersistWindowBounds = () => {
    if (boundsSaveTimer) clearTimeout(boundsSaveTimer);
    boundsSaveTimer = setTimeout(persistWindowBounds, 300);
  };
  mainWindow.on("resize", schedulePersistWindowBounds);
  mainWindow.on("move", schedulePersistWindowBounds);
  mainWindow.on("close", () => {
    if (boundsSaveTimer) clearTimeout(boundsSaveTimer);
    persistWindowBounds();
  });

  mainWindow.webContents.on("render-process-gone", (_event, details) => {
    appendSuiteDiagnosticLog({
      baseDir: dataDir,
      level: "ERROR",
      event: "RENDER_PROCESS_GONE",
      detail: details,
    });
  });

  // Native right-click spellcheck suggestions + clipboard context menu
  mainWindow.webContents.on("context-menu", (_event, params) => {
    const items: Electron.MenuItemConstructorOptions[] = [];
    if (params.misspelledWord && params.dictionarySuggestions.length > 0) {
      for (const suggestion of params.dictionarySuggestions.slice(0, 6)) {
        items.push({
          label: suggestion,
          click: () => mainWindow?.webContents.replaceMisspelling(suggestion),
        });
      }
      items.push({ type: "separator" });
    }
    if (params.isEditable) {
      items.push(
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { type: "separator" },
        { role: "selectAll" }
      );
    } else if (params.selectionText) {
      items.push({ role: "copy" });
    }
    if (items.length > 0) {
      Menu.buildFromTemplate(items).popup();
    }
  });

  const rendererErrors: string[] = [];
  if (isSmoke) {
    mainWindow.webContents.on("console-message", (details) => {
      if (details.level === "error") rendererErrors.push(details.message);
    });
  }

  await mainWindow.loadURL("app://local/");

  if (isSmoke) {
    const result = await mainWindow.webContents.executeJavaScript(`
      (async () => {
        const health = await fetch('/api/health').then(r => r.json());
        const cfg = await fetch('/api/config').then(r => r.json());
        const net = await fetch('/api/nets', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Electron Smoke Net', net_type: 'ARES', frequency: '147.000', mode: 'FM' }),
        }).then(r => r.json());
        const ci = await fetch('/api/nets/' + net.id + '/checkins', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ callsign: 'WM5Q', name: 'Wayne', qth: 'Whitehouse, TX', has_traffic: true, comments: '[16:12Z] Smoke traffic' }),
        }).then(r => r.json());
        const report = await fetch('/api/nets/' + net.id + '/export/summary').then(r => r.text());
        return {
          title: document.title,
          healthOk: health.ok,
          runtime: cfg.runtime,
          netId: net.id,
          ciCall: ci.callsign,
          hasReportLine: report.includes('WM5Q') && report.includes('Smoke traffic'),
        };
      })()
    `);
    if (!result.healthOk || !result.hasReportLine || rendererErrors.length > 0) {
      console.error("ELECTRON_SMOKE_FAILED", { result, rendererErrors });
      process.exitCode = 1;
    } else {
      console.log(
        `ELECTRON_NET_LOGGER_SMOKE_OK title=${result.title} health=${result.healthOk} runtime=${result.runtime} net=${result.netId} ci=${result.ciCall}`
      );
    }
    mainWindow.close();
    return;
  }

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

app.whenReady().then(createWindow);

app.on("before-quit", () => {
  if (db) {
    db.close();
    db = null;
  }
});

app.on("window-all-closed", () => {
  if (db) {
    db.close();
    db = null;
  }
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    void createWindow();
  }
});
