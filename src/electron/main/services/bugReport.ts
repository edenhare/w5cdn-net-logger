/**
 * @file src/electron/main/services/bugReport.ts — Sanitized GitHub Issue bug report URL & diagnostics builder.
 * @project W5CDN Net Logger (w5cdn-net-logger)
 * @author Eden Blackfoot-Hare (Eden Hare), W5CDN
 * @copyright Copyright (C) 2026 Eden Blackfoot-Hare (Eden Hare), W5CDN. All rights reserved.
 * @license GPL-3.0-only
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const BUG_REPORT_REPO = "edenhare/w5cdn-net-logger";

const SECRET_REDACT_PATTERNS: Array<[RegExp, string]> = [
  [/((?:password|passwd|qrz_pass|bpq_pass|api_?key|token|secret|authorization)\s*[:=]\s*)([^\s&"',;\r\n]+)/gi, "$1[REDACTED]"],
  [/([?&](?:password|pass|key|apikey|token)=)([^&\s]+)/gi, "$1[REDACTED]"],
];

export function redactDiagnosticsText(raw: string): string {
  let out = String(raw || "");
  for (const [re, replacement] of SECRET_REDACT_PATTERNS) {
    out = out.replace(re, replacement);
  }
  return out;
}

export function readRecentDiagnosticLog(dirs: string[], maxLines = 25): string {
  for (const dir of dirs) {
    if (!dir) continue;
    const logPath = path.join(dir, "logs", "app.log");
    if (!fs.existsSync(logPath)) continue;
    try {
      const content = fs.readFileSync(logPath, "utf-8").trim();
      if (!content) continue;
      const lines = content.split(/\r?\n/);
      return redactDiagnosticsText(lines.slice(-maxLines).join("\n"));
    } catch {
      // ignore unreadable log
    }
  }
  return "";
}

export function buildGitHubBugReport(opts: {
  appName: string;
  appVersion: string;
  repo?: string;
  title?: string;
  errorMessage?: string;
  context?: string;
  logDirs?: string[];
}): { ok: true; repo: string; url: string; markdown: string } {
  const repo = opts.repo || BUG_REPORT_REPO;
  const cleanErr = redactDiagnosticsText((opts.errorMessage || "").trim()).slice(0, 1200);
  const cleanCtx = redactDiagnosticsText((opts.context || "").trim()).slice(0, 400);
  const logTail = readRecentDiagnosticLog(opts.logDirs || [], 20).slice(0, 1400);
  const envInfo = `${opts.appName} v${opts.appVersion} • ${process.platform} ${os.release()} (${process.arch})`;

  const rawTitle = (opts.title || "").trim() || (cleanErr ? `Bug: ${cleanErr.split(/\r?\n/)[0].slice(0, 80)}` : `Bug Report (${opts.appName} v${opts.appVersion})`);

  const sections = [
    "### Environment",
    `- **App:** ${opts.appName} v${opts.appVersion}`,
    `- **OS:** ${process.platform} ${os.release()} (${process.arch})`,
    `- **Environment:** ${envInfo}`,
    "",
  ];
  if (cleanErr) {
    sections.push("### Error Message", "```", cleanErr, "```", "");
  }
  if (cleanCtx) {
    sections.push("### Context", cleanCtx, "");
  }
  sections.push(
    "### Steps to Reproduce",
    "1. ",
    "2. ",
    "",
    "### Expected Behavior",
    "",
  );
  if (logTail) {
    sections.push("### Recent Diagnostic Log (Sanitized)", "```", logTail, "```", "");
  }

  const markdown = sections.join("\n").trim();
  const urlBody = markdown.length > 3200 ? `${markdown.slice(0, 3150)}\n...\n(truncated)` : markdown;
  const url = `https://github.com/${repo}/issues/new?title=${encodeURIComponent(rawTitle)}&body=${encodeURIComponent(urlBody)}`;
  return { ok: true, repo, url, markdown };
}
