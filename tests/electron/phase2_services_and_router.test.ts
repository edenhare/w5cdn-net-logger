/**
 * @file tests/electron/phase2_services_and_router.test.ts — Automated test suite (phase2_services_and_router.test.ts).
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
import net from "node:net";
import os from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NetLoggerDb } from "../../src/electron/main/db";
import { resolveNetLoggerDataPaths } from "../../src/electron/main/dataLayout";
import { ApiRouter } from "../../src/electron/main/router";
import { CallsignLookupService } from "../../src/electron/main/services/lookup";
import { NwsWeatherService } from "../../src/electron/main/services/nws";
import { startTestHttpServer } from "../../src/electron/main/testServer";

/**
 * Starts mock BPQ.
 */
function startMockBpq(): Promise<{ port: number; received: string[]; close: () => Promise<void> }> {
  const received: string[] = [];
  const server = net.createServer((socket) => {
    socket.setEncoding("utf-8");
    let stage = "user";
    let buf = "";
    socket.write("user:");
    socket.on("data", (chunk: string) => {
      buf += chunk;
      while (buf.includes("\n")) {
        const idx = buf.indexOf("\n");
        const line = buf.slice(0, idx).replace(/\r/g, "");
        buf = buf.slice(idx + 1);
        received.push(line);
        if (stage === "user") {
          stage = "pass";
          socket.write("password:");
        } else if (stage === "pass") {
          stage = "node";
          socket.write("Connected to W5CDN Node\r\n");
        } else if (line.toUpperCase() === "BBS") {
          stage = "bbs";
          socket.write("de W5CDN>\r\n");
        } else if (/^S[PT]\s+/i.test(line)) {
          stage = "subject";
          socket.write("Enter Title (only):\r\n");
        } else if (stage === "subject") {
          stage = "body";
          socket.write("Enter Message Text (end with /ex):\r\n");
        } else if (stage === "body" && line.trim().toUpperCase() === "/EX") {
          stage = "bbs";
          socket.write("Message Saved\r\nde W5CDN>\r\n");
        } else if (line.trim().toUpperCase() === "B") {
          socket.write("73 Bye\r\n");
          socket.end();
        }
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address() as net.AddressInfo;
      resolve({ port: addr.port, received, close: () => new Promise<void>((r) => server.close(() => r())) });
    });
  });
}

describe("Electron Phase 2 Full Router & Services Parity", () => {
  let tmpDir: string;
  let db: NetLoggerDb;
  let router: ApiRouter;
  const cleanups: Array<() => Promise<void> | void> = [];

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "net-logger-p2-"));
    db = await NetLoggerDb.open(path.join(tmpDir, "net_logger.db"), tmpDir);

    const mockNwsFetch = (async (input: string | URL | Request) => {
      const u = new URL(String(input));
      if (u.hostname === "api.weather.gov" && u.pathname === "/zones") {
        return new Response(
          JSON.stringify({
            features: [{ properties: { id: "TXC423", name: "Smith", cwa: ["SHV"] } }],
          }),
          { status: 200 }
        );
      }
      if (u.hostname === "api.weather.gov" && u.pathname === "/alerts/active") {
        return new Response(
          JSON.stringify({
            features: [
              {
                properties: {
                  id: "alert-1",
                  event: "Tornado Warning",
                  severity: "Extreme",
                  urgency: "Immediate",
                  certainty: "Observed",
                  headline: "Tornado Warning for Smith County",
                  areaDesc: "Smith, TX",
                  geocode: { UGC: ["TXC423"] },
                  description: "Confirmed tornado moving NE.",
                  instruction: "Take shelter now.",
                },
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ "@graph": [] }), { status: 200 });
    }) as typeof fetch;

    router = new ApiRouter(db, {
      lookup: new CallsignLookupService(mockNwsFetch),
      nws: new NwsWeatherService(mockNwsFetch),
      env: { OPERATOR_CALL: "W5CDN", RADIOGRAMS_DIR: path.join(tmpDir, "radiograms") },
    });
  });

  afterEach(async () => {
    while (cleanups.length) {
      await cleanups.pop()?.();
    }
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("handles Skywarn NWS auto-fetch, chronological Net Report, CSV, ADIF, and ICS-214 exports", async () => {
    await router.dispatch({
      method: "PUT",
      path: "/api/preferences",
      body: { nws_county: "Smith", nws_state: "TX" },
    });

    const netRes = await router.dispatch({
      method: "POST",
      path: "/api/nets",
      body: { name: "East Texas Skywarn", net_type: "Skywarn", frequency: "146.940", mode: "FM" },
    });
    expect(netRes.status).toBe(201);
    const net = netRes.body as { id: number; checkins: Array<{ comments: string }> };
    expect(net.checkins[0].comments).toContain("NWS: 1 active alert(s) — Tornado Warning");

    // Fix net start time & add check-in with timestamped report + radiogram
    db.run("UPDATE nets SET started_at = '2026-11-24T16:00:00Z' WHERE id = ?", [net.id]);
    db.run("UPDATE checkins SET checked_in_at = '2026-11-24T16:00:00Z' WHERE net_id = ?", [net.id]);

    const ciRes = await router.dispatch({
      method: "POST",
      path: `/api/nets/${net.id}/checkins`,
      body: {
        callsign: "WM5Q",
        name: "José Spotter",
        qth: "Whitehouse, TX",
        county: "Smith",
        state: "TX",
        status: "MOBILE",
        has_traffic: true,
        races_id: "TX-42",
        comments: "[16:12Z] WM5Q [LOC: Hwy 69] [HAIL] Quarter size hail\n[16:25Z] [WIND] 60 mph gusts",
      },
    });
    const ci = ciRes.body as { id: number };
    db.run("UPDATE checkins SET checked_in_at = '2026-11-24T16:05:00Z' WHERE id = ?", [ci.id]);

    const rgRes = await router.dispatch({
      method: "POST",
      path: `/api/radiograms`,
      body: {
        net_id: net.id,
        msg_number: "101",
        precedence: "P",
        hx: "c",
        station_of_origin: "WM5Q",
        received_from: "WM5Q",
        received_at: "1618Z",
        to_name: "EOC TYLER",
        to_city_state_zip: "TYLER, TX 75702",
        message_text: "ARL ONE X SHELTER OPEN",
      },
    });
    expect(rgRes.status).toBe(201);
    const rg = rgRes.body as { id: number; hx: string; check_text: string; file_path: string };
    expect(rg.hx).toBe("HXC");
    expect(rg.check_text).toBe("ARL 5");
    expect(fs.existsSync(rg.file_path)).toBe(true);

    // Chronological Net Report parity
    const sumRes = await router.dispatch({ method: "GET", path: `/api/nets/${net.id}/export/summary` });
    const txt = String(sumRes.body);
    expect(txt.indexOf("CHECK-IN LOG")).toBeLessThan(txt.indexOf("STATION COMMENTS & WEATHER REPORTS (BY TIME OF EVENT)"));
    expect(txt).toContain("[RACES:TX-42]");
    expect(txt).toContain("16:12Z    WM5Q          [TFC] [HAIL] Quarter size hail — Hwy 69");
    expect(txt).toContain("16:18Z    WM5Q          [RADIOGRAM NR 101 | P] TO: EOC TYLER (CK ARL 5) [LISTED]");
    expect(txt).toContain("NWS           [WX] NWS: 1 active alert(s)");
    expect(txt).toContain("| NWS      | [WX] NWS: 1 active alert(s)");

    // ADIF UTF-8 byte length check for 'José Spotter' (13 bytes, 12 chars)
    const adifRes = await router.dispatch({ method: "GET", path: `/api/nets/${net.id}/export/adif` });
    expect(String(adifRes.body)).toContain("<NAME:13>José Spotter");

    // CSV & ICS-214 (text + HTML)
    const csvRes = await router.dispatch({ method: "GET", path: `/api/nets/${net.id}/export/csv` });
    expect(String(csvRes.body)).toContain("TX-42");
    const icsTxt = await router.dispatch({ method: "GET", path: `/api/nets/${net.id}/export/ics214?format=text` });
    expect(String(icsTxt.body)).toContain("ICS 214 — ACTIVITY LOG");
    const icsHtml = await router.dispatch({ method: "GET", path: `/api/nets/${net.id}/export/ics214?format=html` });
    expect(String(icsHtml.body)).toContain("<h1>ICS 214 — ACTIVITY LOG</h1>");
  });

  it("supports NTS History, Monthly Net Report, LinBPQ Telnet push, and ZIP Backup/Restore", async () => {
    const bpq = await startMockBpq();
    cleanups.push(bpq.close);

    await router.dispatch({
      method: "PUT",
      path: "/api/preferences",
      body: {
        digital_routing: {
          packet_enabled: true,
          winlink_enabled: true,
          transport: "bpq_telnet",
          tnc_protocol: "BPQ Telnet",
          tnc_host: "127.0.0.1",
          tnc_port: bpq.port,
          bpq_user: "W5CDN",
          bpq_bbs_cmd: "BBS",
          bpq_nts_msg_type: "ST",
          bpq_winlink_prefix: "RMS:",
        },
        bpq_pass: "secret",
      },
    });

    const testDig = await router.dispatch({ method: "POST", path: "/api/preferences/test-digital-node" });
    expect((testDig.body as { ok: boolean }).ok).toBe(true);

    const netRes = await router.dispatch({ method: "POST", path: "/api/nets", body: { name: "NTS Net", net_type: "NTS" } });
    const netId = (netRes.body as { id: number }).id;
    const rgRes = await router.dispatch({
      method: "POST",
      path: "/api/radiograms",
      body: { net_id: netId, to_name: "STM TX", to_city_state_zip: "AUSTIN, TX 78701", message_text: "TEST TRAFFIC" },
    });
    const rgId = (rgRes.body as { id: number }).id;

    const pushRes = await router.dispatch({
      method: "POST",
      path: `/api/radiograms/${rgId}/push`,
      body: { mode: "packet", to_address: "TXNTS", bbs_msg_type: "ST" },
    });
    expect((pushRes.body as { ok: boolean }).ok).toBe(true);
    expect(bpq.received).toContain("ST TXNTS");

    // Monthly Net Report preview + finalize for completed prior month
    const prev = await router.dispatch({ method: "GET", path: "/api/radiograms/monthly-report/preview?month=2025-10" });
    expect((prev.body as { can_finalize: boolean }).can_finalize).toBe(true);

    const badMonthly = await router.dispatch({
      method: "POST",
      path: "/api/radiograms/monthly-report",
      body: { month: "2025-10", validated: false },
    });
    expect(badMonthly.status).toBe(422);

    const okMonthly = await router.dispatch({
      method: "POST",
      path: "/api/radiograms/monthly-report",
      body: { month: "2025-10", validated: true, to_name: "STM" },
    });
    expect(okMonthly.status).toBe(201);

    const hist = await router.dispatch({ method: "GET", path: "/api/radiograms/history" });
    expect((hist.body as { total_net_reports: number }).total_net_reports).toBe(1);

    // Backup export + restore + traversal rejection
    const backupRes = await router.dispatch({ method: "GET", path: "/api/backup/export" });
    expect(backupRes.status).toBe(200);
    const zipBytes = Buffer.from(backupRes.body as number[]);
    await router.dispatch({ method: "DELETE", path: `/api/nets/${netId}` });
    expect((await router.dispatch({ method: "GET", path: "/api/nets" })).body).toHaveLength(0);

    const restoreRes = await router.dispatch({
      method: "POST",
      path: "/api/backup/restore",
      binaryBody: zipBytes,
    });
    expect(restoreRes.status).toBe(200);
    expect((await router.dispatch({ method: "GET", path: "/api/nets" })).body).toHaveLength(1);

    // Path traversal inside malicious ZIP must be rejected with 400
    const badZip = new JSZip();
    badZip.file("../evil.txt", "pwned");
    const badBytes = await badZip.generateAsync({ type: "nodebuffer" });
    const badRestore = await router.dispatch({
      method: "POST",
      path: "/api/backup/restore",
      binaryBody: badBytes,
    });
    expect(badRestore.status).toBe(400);
  });

  it("exercises remaining API routes, QRZ XML login/lookup, outbox digital staging, and testServer HTTP adapter", async () => {
    const qrzFetch = (async (input: string | URL | Request) => {
      const u = new URL(String(input));
      if (u.hostname === "xmldata.qrz.com" && u.search.includes("password=")) {
        return new Response("<QRZDatabase><Session><Key>K999</Key><SubExp>2027-01-01</SubExp></Session></QRZDatabase>");
      }
      if (u.hostname === "xmldata.qrz.com" && u.search.includes("callsign=W5CDN")) {
        return new Response(
          "<QRZDatabase><Callsign><call>W5CDN</call><fname>Eden</fname><name>Hare</name><addr2>Tyler</addr2><state>TX</state><county>Smith</county><country>USA</country><grid>EM22</grid><class>E</class></Callsign></QRZDatabase>"
        );
      }
      return new Response("{}", { status: 404 });
    }) as typeof fetch;

    const r = new ApiRouter(db, {
      lookup: new CallsignLookupService(qrzFetch),
      nws: new NwsWeatherService(qrzFetch),
      env: { OPERATOR_CALL: "W5CDN", RADIOGRAMS_DIR: path.join(tmpDir, "radiograms") },
    });

    // Health, config, unload, updates, 404
    expect((await r.dispatch({ method: "GET", path: "/api/health" })).status).toBe(200);
    expect((await r.dispatch({ method: "POST", path: "/api/client/unload" })).status).toBe(200);
    expect((await r.dispatch({ method: "GET", path: "/api/config" })).status).toBe(200);
    expect((await r.dispatch({ method: "GET", path: "/api/update/check" })).status).toBe(200);
    expect((await r.dispatch({ method: "GET", path: "/api/update/progress" })).status).toBe(200);
    expect((await r.dispatch({ method: "POST", path: "/api/update/apply" })).status).toBe(200);
    expect((await r.dispatch({ method: "GET", path: "/api/does-not-exist" })).status).toBe(404);

    // QRZ test, verification persistence, & lookup
    await r.dispatch({ method: "PUT", path: "/api/preferences", body: { qrz_user: "W5CDN", qrz_pass: "pw" } });
    const preTestPrefs = (await r.dispatch({ method: "GET", path: "/api/preferences" })).body as { qrz_verified: boolean };
    expect(preTestPrefs.qrz_verified).toBe(false);
    const qrzTest = await r.dispatch({ method: "POST", path: "/api/preferences/test-qrz", body: {} });
    expect((qrzTest.body as { ok: boolean; qrz_verified: boolean }).ok).toBe(true);
    expect((qrzTest.body as { ok: boolean; qrz_verified: boolean }).qrz_verified).toBe(true);
    const postTestPrefs = (await r.dispatch({ method: "GET", path: "/api/preferences" })).body as { qrz_verified: boolean };
    expect(postTestPrefs.qrz_verified).toBe(true);
    // Updating unrelated preferences preserves QRZ verified status
    const afterUnrelated = (
      await r.dispatch({ method: "PUT", path: "/api/preferences", body: { operator_name: "Eden" } })
    ).body as { qrz_verified: boolean };
    expect(afterUnrelated.qrz_verified).toBe(true);
    // Changing QRZ credentials resets verified status to false
    const afterUserChange = (
      await r.dispatch({ method: "PUT", path: "/api/preferences", body: { qrz_user: "W5CDN2" } })
    ).body as { qrz_verified: boolean };
    expect(afterUserChange.qrz_verified).toBe(false);
    await r.dispatch({ method: "PUT", path: "/api/preferences", body: { qrz_user: "W5CDN", qrz_pass: "pw" } });
    await r.dispatch({ method: "POST", path: "/api/preferences/test-qrz", body: {} });
    const look = await r.dispatch({ method: "GET", path: "/api/lookup/W5CDN?refresh=true" });
    expect((look.body as { source: string; qth: string }).source).toBe("qrz");

    // Scripts & Operators routes
    expect((await r.dispatch({ method: "GET", path: "/api/scripts" })).status).toBe(200);
    const sc = await r.dispatch({ method: "POST", path: "/api/scripts", body: { name: "S1", body: "Hi" } });
    const scId = (sc.body as { id: number }).id;
    expect((await r.dispatch({ method: "PUT", path: `/api/scripts/${scId}`, body: { name: "S2" } })).status).toBe(200);
    expect((await r.dispatch({ method: "DELETE", path: `/api/scripts/${scId}` })).status).toBe(204);

    expect((await r.dispatch({ method: "PUT", path: "/api/operators/K5ABC", body: { name: "Bob" } })).status).toBe(200);
    expect((await r.dispatch({ method: "GET", path: "/api/operators?q=Bob" })).status).toBe(200);
    expect((await r.dispatch({ method: "GET", path: "/api/operators/export/csv" })).status).toBe(200);
    expect(
      (await r.dispatch({ method: "POST", path: "/api/operators/import/csv", body: { csv_text: "call,name\nN5Z,Zed\n" } })).status
    ).toBe(200);
    expect((await r.dispatch({ method: "DELETE", path: "/api/operators/N5Z" })).status).toBe(204);

    // Nets & Checkins routes + Outbox staging for radiogram & net report
    const net = (await r.dispatch({ method: "POST", path: "/api/nets", body: { name: "Outbox Net" } })).body as { id: number };
    expect((await r.dispatch({ method: "PATCH", path: `/api/nets/${net.id}`, body: { notes: "Updated" } })).status).toBe(200);
    expect((await r.dispatch({ method: "POST", path: `/api/nets/${net.id}/close` })).status).toBe(200);
    expect((await r.dispatch({ method: "POST", path: `/api/nets/${net.id}/reopen` })).status).toBe(200);
    expect((await r.dispatch({ method: "POST", path: `/api/nets/${net.id}/handoff`, body: { new_ncs_call: "K5ABC" } })).status).toBe(200);
    const cloned = await r.dispatch({ method: "POST", path: `/api/nets/${net.id}/clone`, body: {} });
    expect(cloned.status).toBe(201);

    const ci = (await r.dispatch({ method: "POST", path: `/api/nets/${net.id}/checkins`, body: { callsign: "K5ABC" } })).body as { id: number };
    expect((await r.dispatch({ method: "POST", path: `/api/checkins/${ci.id}/heard` })).status).toBe(200);
    expect((await r.dispatch({ method: "PATCH", path: `/api/checkins/${ci.id}`, body: { status: "MOBILE" } })).status).toBe(200);
    expect((await r.dispatch({ method: "DELETE", path: `/api/checkins/${ci.id}` })).status).toBe(204);

    await r.dispatch({
      method: "PUT",
      path: "/api/preferences",
      body: {
        digital_routing: {
          packet_enabled: true,
          winlink_enabled: true,
          transport: "packet_bbs",
          tnc_protocol: "None / Manual Relay",
          outbox_dir: path.join(tmpDir, "outbox"),
        },
      },
    });
    expect((await r.dispatch({ method: "POST", path: "/api/preferences/test-digital-node" })).status).toBe(200);

    const rg = (await r.dispatch({ method: "POST", path: "/api/radiograms", body: { net_id: net.id, message_text: "HELLO" } })).body as { id: number };
    expect((await r.dispatch({ method: "GET", path: `/api/radiograms/${rg.id}` })).status).toBe(200);
    expect((await r.dispatch({ method: "GET", path: `/api/radiograms/${rg.id}/digital` })).status).toBe(200);
    expect((await r.dispatch({ method: "GET", path: `/api/radiograms/${rg.id}/text` })).status).toBe(200);
    expect((await r.dispatch({ method: "PATCH", path: `/api/radiograms/${rg.id}`, body: { to_name: "BOB" } })).status).toBe(200);
    expect(
      (await r.dispatch({ method: "POST", path: `/api/radiograms/${rg.id}/push`, body: { mode: "packet", to_address: "K5ABC" } })).status
    ).toBe(200);
    expect((await r.dispatch({ method: "POST", path: `/api/radiograms/${rg.id}/cancel` })).status).toBe(200);
    expect((await r.dispatch({ method: "GET", path: `/api/nets/${net.id}/export/radiograms` })).status).toBe(200);
    expect(
      (await r.dispatch({ method: "POST", path: `/api/nets/${net.id}/push-report`, body: { mode: "winlink", to_address: "W5CDN@WINLINK.ORG", body: "REPORT" } })).status
    ).toBe(200);
    expect((await r.dispatch({ method: "DELETE", path: `/api/radiograms/${rg.id}` })).status).toBe(204);

    // NWS needs_location check and corrupt DB self-healing verification
    const nwsNeeds = await r.dispatch({ method: "GET", path: "/api/nws/county-report" });
    expect((nwsNeeds.body as { needs_location: boolean }).needs_location).toBe(true);

    const corruptPath = path.join(tmpDir, "corrupt_net.db");
    fs.writeFileSync(corruptPath, "CORRUPT_NON_SQLITE_BYTES");
    const healedDb = await NetLoggerDb.open(corruptPath, tmpDir);
    expect(healedDb.queryAll("SELECT * FROM scripts").length).toBeGreaterThan(0);
    healedDb.close();
    expect(fs.readdirSync(tmpDir).some((f) => f.startsWith("corrupt_net.db.corrupt."))).toBe(true);

    // Exercise ephemeral HTTP test server adapter end-to-end
    const staticDir = path.resolve("src", "static");
    const srv = await startTestHttpServer(r, staticDir);
    cleanups.push(srv.close);
    const htmlResp = await fetch(`${srv.url}/`);
    expect(htmlResp.status).toBe(200);
    expect(await htmlResp.text()).toContain("W5CDN Net Logger");
    const healthResp = await fetch(`${srv.url}/api/health`);
    expect((await healthResp.json()).ok).toBe(true);
    const cssResp = await fetch(`${srv.url}/static/styles.css`);
    expect(cssResp.status).toBe(200);
  });

  it("supports Secondary / Logger NCS across preferences, auto-check-in, handoff swap, cloning, and exports", async () => {
    const r = new ApiRouter(db, { env: { OPERATOR_CALL: "W5CDN" } });

    // Default Secondary NCS preference round-trip
    const prefRes = await r.dispatch({
      method: "PUT",
      path: "/api/preferences",
      body: { default_secondary_ncs: "w5cdn" },
    });
    expect(prefRes.status).toBe(200);
    expect((prefRes.body as { default_secondary_ncs: string }).default_secondary_ncs).toBe("W5CDN");

    // Start net where another operator (K5NCS) is Primary NCS and we (W5CDN) are Secondary NCS / Logger
    const created = await r.dispatch({
      method: "POST",
      path: "/api/nets",
      body: {
        name: "Smith County Listening Net",
        net_type: "ARES",
        frequency: "147.000",
        ncs_call: "K5NCS",
        secondary_ncs: "W5CDN",
      },
    });
    expect(created.status).toBe(201);
    const netBody = created.body as {
      id: number;
      ncs_call: string;
      secondary_ncs: string;
      checkins: Array<{ callsign: string; comments: string; status: string }>;
    };
    expect(netBody.ncs_call).toBe("K5NCS");
    expect(netBody.secondary_ncs).toBe("W5CDN");
    expect(netBody.checkins).toHaveLength(2);
    expect(netBody.checkins[0].callsign).toBe("K5NCS");
    expect(netBody.checkins[1].callsign).toBe("W5CDN");
    expect(netBody.checkins[1].comments).toBe("Secondary NCS / Logger");
    expect(netBody.checkins[1].status).toBe("ACTIVE");

    // Summary Report, CSV, ICS-214 Text & HTML include Secondary NCS
    const summary = (await r.dispatch({ method: "GET", path: `/api/nets/${netBody.id}/export/summary` })).body as string;
    expect(summary).toContain("NCS:         K5NCS");
    expect(summary).toContain("Sec. NCS:    W5CDN");

    const csv = (await r.dispatch({ method: "GET", path: `/api/nets/${netBody.id}/export/csv` })).body as string;
    expect(csv).toContain(",NCS,Secondary NCS,");
    expect(csv).toContain(",K5NCS,W5CDN,");

    const icsTxt = (await r.dispatch({ method: "GET", path: `/api/nets/${netBody.id}/export/ics214` })).body as string;
    expect(icsTxt).toContain("Secondary / Logger:   W5CDN");

    const icsHtml = (await r.dispatch({ method: "GET", path: `/api/nets/${netBody.id}/export/ics214?format=html` })).body as string;
    expect(icsHtml).toContain("<strong>Secondary NCS:</strong> W5CDN");

    // Handoff to Secondary NCS automatically swaps Primary <-> Secondary
    const handedOff = await r.dispatch({
      method: "POST",
      path: `/api/nets/${netBody.id}/handoff`,
      body: { new_ncs_call: "W5CDN", notes: "Primary stepped away" },
    });
    expect(handedOff.status).toBe(200);
    const hoBody = handedOff.body as { ncs_call: string; secondary_ncs: string };
    expect(hoBody.ncs_call).toBe("W5CDN");
    expect(hoBody.secondary_ncs).toBe("K5NCS");

    // Clone preserves Secondary NCS
    const cloned = await r.dispatch({ method: "POST", path: `/api/nets/${netBody.id}/clone`, body: {} });
    expect(cloned.status).toBe(201);
    const cloneBody = cloned.body as { ncs_call: string; secondary_ncs: string; checkins: unknown[] };
    expect(cloneBody.ncs_call).toBe("W5CDN");
    expect(cloneBody.secondary_ncs).toBe("K5NCS");
    expect(cloneBody.checkins).toHaveLength(2);

    // PATCH can update or clear secondary_ncs
    const cleared = await r.dispatch({
      method: "PATCH",
      path: `/api/nets/${netBody.id}`,
      body: { secondary_ncs: "" },
    });
    expect((cleared.body as { secondary_ncs: string }).secondary_ncs).toBe("");
  });

  it("synchronizes Packet & Winlink configuration two-way via shared digital-routing.json", async () => {
    const localTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nl_dig_sync_"));
    cleanups.push(() => fs.rmSync(localTmpDir, { recursive: true, force: true }));
    const sharedDir = path.join(localTmpDir, "W5CDN", "shared");
    const rgDir = path.join(sharedDir, "radiograms");
    fs.mkdirSync(rgDir, { recursive: true });

    const localDb = await NetLoggerDb.open(path.join(localTmpDir, "nl.db"), localTmpDir);
    cleanups.push(() => localDb.close());
    const env = { RADIOGRAMS_DIR: rgDir };
    const r = new ApiRouter(localDb, { env });

    // 1. Saving Packet/Winlink in Net Logger writes W5CDN/shared/digital-routing.json
    const saveRes = await r.dispatch({
      method: "PUT",
      path: "/api/preferences",
      body: {
        digital_routing: {
          packet_enabled: true,
          winlink_enabled: true,
          transport: "bpq_telnet",
          tnc_protocol: "BPQ Telnet",
          tnc_host: "192.168.1.50",
          tnc_port: 8010,
          bpq_user: "W5CDN",
          bpq_bbs_cmd: "BBS",
          bpq_nts_msg_type: "ST",
          bpq_winlink_prefix: "RMS:",
          bpq_webmail_url: "http://192.168.1.50:8080/WebMail",
          winlink_to_default: "TXNTS",
        },
        bpq_pass: "bpq-secret-1",
      },
    });
    expect(saveRes.status).toBe(200);
    const sharedPath = path.join(sharedDir, "digital-routing.json");
    expect(fs.existsSync(sharedPath)).toBe(true);
    const written = JSON.parse(fs.readFileSync(sharedPath, "utf-8")) as Record<string, unknown>;
    expect(written.packet_enabled).toBe(true);
    expect(written.winlink_enabled).toBe(true);
    expect(written.method).toBe("bpq_telnet");
    expect(written.bpq_host).toBe("192.168.1.50");
    expect(written.bpq_port).toBe(8010);
    expect(written.bpq_user).toBe("W5CDN");
    expect(written.bpq_pass).toBe("bpq-secret-1");
    expect(written.bpq_nts_type).toBe("ST");
    expect(written.default_to).toBe("TXNTS");

    // 2. Updating W5CDN/shared/digital-routing.json from NTS Traffic Manager is immediately read by Net Logger
    fs.writeFileSync(
      sharedPath,
      JSON.stringify({
        packet_enabled: true,
        winlink_enabled: false,
        method: "bpq_telnet",
        default_to: "W5BBS",
        bpq_host: "10.0.0.22",
        bpq_port: 8011,
        bpq_bbs_cmd: "BBS",
        bpq_user: "K5NTS",
        bpq_pass: "nts-secret-2",
        bpq_nts_type: "SP",
        bpq_wl_prefix: "RMS:",
        bpq_webmail_url: "http://10.0.0.22:8080/WebMail",
        pat_url: "http://127.0.0.1:8080",
        outbox_dir: "",
        updated_at: "2099-01-01T00:00:00.000Z",
      }),
      "utf-8"
    );

    const reloaded = (await r.dispatch({ method: "GET", path: "/api/preferences" })).body as {
      digital_routing: {
        packet_enabled: boolean;
        winlink_enabled: boolean;
        tnc_host: string;
        tnc_port: number;
        bpq_user: string;
        bpq_pass_set: boolean;
        winlink_to_default: string;
      };
    };
    expect(reloaded.digital_routing.packet_enabled).toBe(true);
    expect(reloaded.digital_routing.winlink_enabled).toBe(false);
    expect(reloaded.digital_routing.tnc_host).toBe("10.0.0.22");
    expect(reloaded.digital_routing.tnc_port).toBe(8011);
    expect(reloaded.digital_routing.bpq_user).toBe("K5NTS");
    expect(reloaded.digital_routing.bpq_pass_set).toBe(true);
    expect(reloaded.digital_routing.winlink_to_default).toBe("W5BBS");
  });

  it("synchronizes QRZ credentials and invalid/verified status two-way via shared qrz-credentials.json", async () => {
    const localTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nl_qrz_sync_"));
    cleanups.push(() => fs.rmSync(localTmpDir, { recursive: true, force: true }));
    const sharedDir = path.join(localTmpDir, "W5CDN", "shared");
    const rgDir = path.join(sharedDir, "radiograms");
    fs.mkdirSync(rgDir, { recursive: true });

    const localDb = await NetLoggerDb.open(path.join(localTmpDir, "nl.db"), localTmpDir);
    cleanups.push(() => localDb.close());
    const env = { RADIOGRAMS_DIR: rgDir };
    const r = new ApiRouter(localDb, {
      env,
      lookupFetch: (async (input: string | URL | Request) => {
        const u = String(input);
        if (u.includes("password=badpass")) {
          return new Response("<QRZDatabase><Session><Error>Username/password incorrect</Error></Session></QRZDatabase>", { status: 200 });
        }
        return new Response("<QRZDatabase><Session><Key>OKKEY</Key></Session></QRZDatabase>", { status: 200 });
      }) as typeof fetch,
    });

    await r.dispatch({
      method: "PUT",
      path: "/api/preferences",
      body: { qrz_user: "W5CDN", qrz_pass: "badpass" },
    });
    const sharedPath = path.join(sharedDir, "qrz-credentials.json");
    expect(fs.existsSync(sharedPath)).toBe(true);
    let sharedJson = JSON.parse(fs.readFileSync(sharedPath, "utf-8")) as Record<string, unknown>;
    expect(sharedJson.qrz_user).toBe("W5CDN");
    expect(sharedJson.qrz_pass).toBe("badpass");
    expect(sharedJson.qrz_status).toBe("unverified");

    // Failed test marks invalid in local and shared qrz-credentials.json
    const failRes = await r.dispatch({ method: "POST", path: "/api/preferences/test-qrz", body: {} });
    expect((failRes.body as { ok: boolean; qrz_status: string }).ok).toBe(false);
    expect((failRes.body as { ok: boolean; qrz_status: string }).qrz_status).toBe("invalid");
    sharedJson = JSON.parse(fs.readFileSync(sharedPath, "utf-8")) as Record<string, unknown>;
    expect(sharedJson.qrz_status).toBe("invalid");

    // External update from NTS/RadioPlanner marking verified is immediately read by Net Logger
    fs.writeFileSync(
      sharedPath,
      JSON.stringify({
        qrz_user: "W5CDN",
        qrz_pass: "goodpass",
        qrz_status: "verified",
        updated_at: "2099-01-01T00:00:00.000Z",
      }),
      "utf-8"
    );
    const reloaded = (await r.dispatch({ method: "GET", path: "/api/preferences" })).body as {
      qrz_user: string;
      qrz_configured: boolean;
      qrz_status: string;
      qrz_verified: boolean;
    };
    expect(reloaded.qrz_user).toBe("W5CDN");
    expect(reloaded.qrz_configured).toBe(true);
    expect(reloaded.qrz_status).toBe("verified");
    expect(reloaded.qrz_verified).toBe(true);
  });

  it("returns counts on backup restore, preserves restored shared settings, builds redacted bug reports, and migrates legacy data into W5CDN/data", async () => {
    const localTmp = fs.mkdtempSync(path.join(os.tmpdir(), "nl_backup_data_"));
    cleanups.push(() => fs.rmSync(localTmp, { recursive: true, force: true }));

    // 1. Unified W5CDN/data layout + non-destructive legacy migration + env/dev branches
    const legacyAppDir = path.join(localTmp, "w5cdn-net-logger");
    const legacySharedDir = path.join(localTmp, "W5CDN", "shared");
    const legacyRgDir = path.join(legacySharedDir, "radiograms");
    fs.mkdirSync(legacyAppDir, { recursive: true });
    fs.mkdirSync(legacyRgDir, { recursive: true });
    fs.writeFileSync(path.join(legacyAppDir, "net_logger.db"), "LEGACY-SQLITE-BYTES");
    fs.writeFileSync(path.join(legacySharedDir, "config.txt"), "OPERATOR_CALL=W5CDN\n", "utf-8");
    fs.writeFileSync(path.join(legacyRgDir, "RG-1.txt"), "TEST RADIOGRAM", "utf-8");

    const paths = resolveNetLoggerDataPaths({ osAppDataDir: localTmp, isPackaged: true, env: {} });
    expect(paths.dataDir).toBe(path.join(localTmp, "W5CDN", "data"));
    expect(paths.dbPath).toBe(path.join(localTmp, "W5CDN", "data", "net_logger.db"));
    expect(paths.sharedDir).toBe(path.join(localTmp, "W5CDN", "data", "shared"));
    expect(paths.cacheDir).toBe(path.join(localTmp, "W5CDN", "cache", "Net-Logger"));
    expect(fs.readFileSync(paths.dbPath, "utf-8")).toBe("LEGACY-SQLITE-BYTES");
    expect(fs.readFileSync(path.join(paths.sharedDir, "config.txt"), "utf-8")).toContain("OPERATOR_CALL=W5CDN");
    expect(fs.readFileSync(path.join(paths.radiogramsDir, "RG-1.txt"), "utf-8")).toBe("TEST RADIOGRAM");
    // Original legacy files remain intact (non-destructive migration)
    expect(fs.existsSync(path.join(legacyAppDir, "net_logger.db"))).toBe(true);

    // Explicit NET_LOGGER_DATA_DIR override branch
    const overrideDir = path.join(localTmp, "custom-nl-dir");
    const overridePaths = resolveNetLoggerDataPaths({
      osAppDataDir: localTmp,
      isPackaged: true,
      env: { NET_LOGGER_DATA_DIR: overrideDir },
    });
    expect(overridePaths.dataDir).toBe(path.resolve(overrideDir));

    // Unpackaged dev-mode branch (uses cwd)
    const devPaths = resolveNetLoggerDataPaths({
      osAppDataDir: localTmp,
      isPackaged: false,
      cwd: localTmp,
      env: {},
    });
    expect(devPaths.dataDir).toBe(path.resolve(localTmp));

    // 2. Backup export & restore returns counts and syncs restored QRZ/digital prefs to shared files
    await router.dispatch({
      method: "PUT",
      path: "/api/preferences",
      body: { operator_call: "W5CDN", qrz_user: "W5CDN", qrz_pass: "restored-secret" },
    });
    const exp = await router.dispatch({ method: "GET", path: "/api/backup/export" });
    expect(exp.status).toBe(200);
    const zipBytes = Buffer.from(exp.body as number[]);
    expect(zipBytes.byteLength).toBeGreaterThan(100);

    const rest = await router.dispatch({
      method: "POST",
      path: "/api/backup/restore",
      binaryBody: zipBytes,
    });
    expect(rest.status).toBe(200);
    const restBody = rest.body as {
      ok: boolean;
      counts: { nets: number; checkins: number; operators: number; radiograms: number };
    };
    expect(restBody.ok).toBe(true);
    expect(restBody.counts).toBeDefined();
    expect(typeof restBody.counts.nets).toBe("number");
    expect(typeof restBody.counts.checkins).toBe("number");
    expect(typeof restBody.counts.operators).toBe("number");
    expect(typeof restBody.counts.radiograms).toBe("number");

    // 3. Bug report endpoint reads & redacts diagnostic logs and returns pre-filled GitHub issue URL
    const logsDir = path.join(tmpDir, "logs");
    fs.mkdirSync(logsDir, { recursive: true });
    fs.writeFileSync(path.join(logsDir, "app.log"), "INFO boot\nERROR token=logsecret999 failed\n", "utf-8");
    const bugRes = await router.dispatch({
      method: "POST",
      path: "/api/diagnostics/bug-report",
      body: {
        title: "Restore Error",
        error: "Failed login password=supersecret api_key=abc999 token=tok123",
        context: "Backup & Restore",
      },
    });
    expect(bugRes.status).toBe(200);
    const bugBody = bugRes.body as { ok: boolean; repo: string; url: string; markdown: string };
    expect(bugBody.ok).toBe(true);
    expect(bugBody.repo).toBe("edenhare/w5cdn-net-logger");
    expect(bugBody.url).toContain("https://github.com/edenhare/w5cdn-net-logger/issues/new?");
    expect(bugBody.markdown).not.toContain("supersecret");
    expect(bugBody.markdown).not.toContain("abc999");
    expect(bugBody.markdown).not.toContain("tok123");
    expect(bugBody.markdown).not.toContain("logsecret999");
    expect(bugBody.markdown).toContain("Recent Diagnostic Log");
    expect(bugBody.markdown).toContain("[REDACTED]");
  });

  it("updates NCS name and location in both net data and check-in list on handoff, edit, and check-in edit, and deletes aborted nets cleanly", async () => {
    const r = new ApiRouter(db, { env: { OPERATOR_CALL: "W5CDN" } });

    // 1. Start net with explicit Primary NCS name/location
    const createdRes = await r.dispatch({
      method: "POST",
      path: "/api/nets",
      body: {
        name: "Smith County Weekly Net",
        net_type: "ARES",
        frequency: "146.960",
        mode: "FM",
        ncs_call: "W5CDN",
        ncs_name: "Eden Hare",
        ncs_qth: "Tyler, TX",
        ncs_grid: "EM22",
        ncs_county: "Smith",
        ncs_state: "TX",
      },
    });
    expect(createdRes.status).toBe(201);
    const net = createdRes.body as {
      id: number;
      ncs_call: string;
      ncs_name: string;
      ncs_qth: string;
      ncs_grid: string;
      checkins: Array<{
        id: number;
        callsign: string;
        name: string;
        qth: string;
        grid: string;
        status: string;
        comments: string;
      }>;
    };
    expect(net.ncs_name).toBe("Eden Hare");
    expect(net.ncs_qth).toBe("Tyler, TX");
    expect(net.ncs_grid).toBe("EM22");
    expect(net.checkins[0].callsign).toBe("W5CDN");
    expect(net.checkins[0].name).toBe("Eden Hare");
    expect(net.checkins[0].qth).toBe("Tyler, TX");

    // Check in relief operator K5REL earlier with minimal info and then check them out
    const ciRes = await r.dispatch({
      method: "POST",
      path: `/api/nets/${net.id}/checkins`,
      body: { callsign: "K5REL", name: "Old Name", qth: "Old Town, TX", status: "CHECKED_OUT" },
    });
    expect(ciRes.status).toBe(201);

    // 2. Handoff to already-checked-in K5REL with updated name & location -> updates BOTH net AND check-in row & reactivates
    const hoRes = await r.dispatch({
      method: "POST",
      path: `/api/nets/${net.id}/handoff`,
      body: {
        new_ncs_call: "K5REL",
        ncs_name: "Jordan Relief",
        ncs_qth: "Lindale, TX",
        ncs_grid: "EM22gp",
        ncs_county: "Smith",
        ncs_state: "TX",
        notes: "Relief NCS taking over",
      },
    });
    expect(hoRes.status).toBe(200);
    const hoNet = hoRes.body as typeof net;
    expect(hoNet.ncs_call).toBe("K5REL");
    expect(hoNet.ncs_name).toBe("Jordan Relief");
    expect(hoNet.ncs_qth).toBe("Lindale, TX");
    expect(hoNet.ncs_grid).toBe("EM22GP");
    const relCi = hoNet.checkins.find((c) => c.callsign === "K5REL")!;
    expect(relCi).toBeDefined();
    expect(relCi.name).toBe("Jordan Relief");
    expect(relCi.qth).toBe("Lindale, TX");
    expect(relCi.grid).toBe("EM22GP");
    expect(relCi.status).toBe("ACTIVE");
    expect(relCi.comments).toContain("Assumed Net Control Station (NCS) from W5CDN");
    expect(relCi.comments).toContain("Relief NCS taking over");
    const oldNcsCi = hoNet.checkins.find((c) => c.callsign === "W5CDN")!;
    expect(oldNcsCi.comments).toBe("Former Net Control Station (NCS)");

    // 3. Edit Net to change NCS to a brand-new station N5NEW with name & location -> updates net AND adds check-in row
    const editRes = await r.dispatch({
      method: "PATCH",
      path: `/api/nets/${net.id}`,
      body: {
        ncs_call: "N5NEW",
        ncs_name: "Sam Control",
        ncs_qth: "Longview, TX",
        ncs_grid: "EM22pm",
        ncs_county: "Gregg",
        ncs_state: "TX",
      },
    });
    expect(editRes.status).toBe(200);
    const editedNet = editRes.body as typeof net;
    expect(editedNet.ncs_call).toBe("N5NEW");
    expect(editedNet.ncs_name).toBe("Sam Control");
    expect(editedNet.ncs_qth).toBe("Longview, TX");
    expect(editedNet.ncs_grid).toBe("EM22PM");
    const newNcsCi = editedNet.checkins.find((c) => c.callsign === "N5NEW")!;
    expect(newNcsCi).toBeDefined();
    expect(newNcsCi.name).toBe("Sam Control");
    expect(newNcsCi.qth).toBe("Longview, TX");
    expect(newNcsCi.grid).toBe("EM22PM");
    expect(newNcsCi.comments).toContain("Assumed Net Control Station (NCS) from K5REL");

    // 4. Editing the current NCS check-in row directly keeps net NCS name/location synchronized
    const patchCiRes = await r.dispatch({
      method: "PATCH",
      path: `/api/checkins/${newNcsCi.id}`,
      body: { name: "Sam Control Portable", qth: "Kilgore, TX", grid: "EM22nj" },
    });
    expect(patchCiRes.status).toBe(200);
    const refreshedNet = (await r.dispatch({ method: "GET", path: `/api/nets/${net.id}` })).body as typeof net;
    expect(refreshedNet.ncs_name).toBe("Sam Control Portable");
    expect(refreshedNet.ncs_qth).toBe("Kilgore, TX");
    expect(refreshedNet.ncs_grid).toBe("EM22NJ");

    // Summary & ICS-214 reports include updated NCS name & location
    const summaryText = String((await r.dispatch({ method: "GET", path: `/api/nets/${net.id}/export/summary` })).body);
    expect(summaryText).toContain("N5NEW (Sam Control Portable — Kilgore, TX / EM22NJ)");
    const icsText = String((await r.dispatch({ method: "GET", path: `/api/nets/${net.id}/export/ics214` })).body);
    expect(icsText).toContain("N5NEW (Sam Control Portable — Kilgore, TX / EM22NJ)");

    // 5. Log a radiogram on an aborted net, then DELETE the net -> net & check-ins removed, radiogram preserved (net_id = null)
    const abortedRes = await r.dispatch({
      method: "POST",
      path: "/api/nets",
      body: { name: "Aborted Test Net", ncs_call: "W5CDN" },
    });
    expect(abortedRes.status).toBe(201);
    const abortedId = (abortedRes.body as { id: number }).id;
    const rgRes = await r.dispatch({
      method: "POST",
      path: "/api/radiograms",
      body: {
        net_id: abortedId,
        msg_number: "99",
        precedence: "R",
        station_of_origin: "W5CDN",
        place_of_origin: "TYLER TX",
        to_name: "TEST RECIPIENT",
        message_text: "TEST ABORTED NET PRESERVATION",
      },
    });
    expect(rgRes.status).toBe(201);
    const rgId = (rgRes.body as { id: number }).id;

    const delRes = await r.dispatch({ method: "DELETE", path: `/api/nets/${abortedId}` });
    expect(delRes.status).toBe(204);
    expect((await r.dispatch({ method: "GET", path: `/api/nets/${abortedId}` })).status).toBe(404);
    const remainingCi = db.queryAll("SELECT id FROM checkins WHERE net_id = ?", [abortedId]);
    expect(remainingCi.length).toBe(0);
    const preservedRg = (await r.dispatch({ method: "GET", path: `/api/radiograms/${rgId}` })).body as {
      id: number;
      net_id: number | null;
    };
    expect(preservedRg.id).toBe(rgId);
    expect(preservedRg.net_id).toBeNull();
  });

  it("enforces alphanumeric-only check-in callsigns and refreshes operator info when check-in callsign changes", async () => {
    const r = new ApiRouter(db, { env: { OPERATOR_CALL: "W5CDN" } });
    const netRes = await r.dispatch({
      method: "POST",
      path: "/api/nets",
      body: { name: "Callsign Validation Net", ncs_call: "W5CDN" },
    });
    expect(netRes.status).toBe(201);
    const netId = (netRes.body as { id: number }).id;

    // Special characters in check-in callsigns are rejected with 422
    const badSlash = await r.dispatch({
      method: "POST",
      path: `/api/nets/${netId}/checkins`,
      body: { callsign: "W5ABC/M" },
    });
    expect(badSlash.status).toBe(422);
    const badDash = await r.dispatch({
      method: "POST",
      path: `/api/nets/${netId}/checkins`,
      body: { callsign: "W5-ABC" },
    });
    expect(badDash.status).toBe(422);

    // Seed target operator in roster so callsign edit resolves new info
    await r.dispatch({
      method: "PUT",
      path: "/api/operators/K5FIX",
      body: { name: "Fixed Operator", qth: "Athens, TX", grid: "EM22ab", county: "Henderson", state: "TX" },
    });

    const goodCi = await r.dispatch({
      method: "POST",
      path: `/api/nets/${netId}/checkins`,
      body: { callsign: "K5TYP", name: "Wrong Typo", qth: "Nowhere, TX" },
    });
    expect(goodCi.status).toBe(201);
    const ciId = (goodCi.body as { id: number }).id;

    // PATCH rejecting special characters
    const badPatch = await r.dispatch({
      method: "PATCH",
      path: `/api/checkins/${ciId}`,
      body: { callsign: "K5FIX/P" },
    });
    expect(badPatch.status).toBe(422);

    // PATCH changing callsign without manual name/qth refreshes from operator roster
    const fixedPatch = await r.dispatch({
      method: "PATCH",
      path: `/api/checkins/${ciId}`,
      body: { callsign: "K5FIX" },
    });
    expect(fixedPatch.status).toBe(200);
    const fixedCi = fixedPatch.body as { callsign: string; name: string; qth: string; grid: string };
    expect(fixedCi.callsign).toBe("K5FIX");
    expect(fixedCi.name).toBe("Fixed Operator");
    expect(fixedCi.qth).toBe("Athens, TX");
    expect(fixedCi.grid).toBe("EM22AB");
  });

  it("allows adding, renaming, editing, and removing net types in preferences with validation", async () => {
    const r = new ApiRouter(db, { env: { OPERATOR_CALL: "W5CDN" } });

    // Empty net_type_defaults must be rejected with 422
    const emptyRes = await r.dispatch({
      method: "PUT",
      path: "/api/preferences",
      body: { net_type_defaults: {} },
    });
    expect(emptyRes.status).toBe(422);

    // Case-insensitive duplicate net type names must be rejected with 422
    const dupeRes = await r.dispatch({
      method: "PUT",
      path: "/api/preferences",
      body: {
        net_type_defaults: {
          "ARES Net": { name: "County ARES Net", frequency: "147.000", mode: "FM" },
          "ares net": { name: "Duplicate ARES", frequency: "146.940", mode: "FM" },
        },
      },
    });
    expect(dupeRes.status).toBe(422);

    // Save custom/renamed net types (replacing defaults cleanly and inferring band when omitted)
    const saveRes = await r.dispatch({
      method: "PUT",
      path: "/api/preferences",
      body: {
        net_type_defaults: {
          "ARES Net": {
            name: "Smith County ARES Net",
            frequency: "147.000",
            band: "2m",
            mode: "FM",
            tone_offset: "PL 100.0 Hz, +0.600",
          },
          "CERT Net": {
            name: "Weekly CERT Activation",
            frequency: "444.500",
            band: "",
            mode: "fm",
            tone_offset: "PL 123.0 Hz, +5.000",
          },
        },
      },
    });
    expect(saveRes.status).toBe(200);
    const savedDefs = (saveRes.body as { net_type_defaults: Record<string, { name: string; frequency: string; band: string; mode: string; tone_offset: string }> }).net_type_defaults;
    expect(Object.keys(savedDefs)).toEqual(["ARES Net", "CERT Net"]);
    expect(savedDefs["ARES Net"].name).toBe("Smith County ARES Net");
    expect(savedDefs["CERT Net"].band).toBe("70cm");
    expect(savedDefs["CERT Net"].mode).toBe("FM");

    // Re-reading preferences preserves exact user-defined net types
    const reloadedDefs = (
      (await r.dispatch({ method: "GET", path: "/api/preferences" })).body as {
        net_type_defaults: Record<string, { name: string; frequency: string; band: string }>;
      }
    ).net_type_defaults;
    expect(Object.keys(reloadedDefs)).toEqual(["ARES Net", "CERT Net"]);

    // Starting a net with the custom net type persists cleanly
    const customNetRes = await r.dispatch({
      method: "POST",
      path: "/api/nets",
      body: {
        name: "Weekly CERT Activation",
        net_type: "CERT Net",
        frequency: "444.500",
        mode: "FM",
      },
    });
    expect(customNetRes.status).toBe(201);
    expect((customNetRes.body as { net_type: string; band: string }).net_type).toBe("CERT Net");
    expect((customNetRes.body as { net_type: string; band: string }).band).toBe("70cm");
  });

  it("exports, previews, transfers via digital outbox, and imports/merges NCS handoff packages with net_uuid", async () => {
    const outboxDir = path.join(tmpDir, "handoff-outbox");
    fs.mkdirSync(outboxDir, { recursive: true });
    const r = new ApiRouter(db, { env: { OPERATOR_CALL: "W5CDN" } });

    // Configure Winlink Outbox transport for push-handoff test
    await r.dispatch({
      method: "PUT",
      path: "/api/preferences",
      body: {
        digital_routing: {
          winlink_push_method: "outbox",
          outbox_dir: outboxDir,
        },
      },
    });

    // 1. Create net with check-ins and a radiogram
    const netRes = await r.dispatch({
      method: "POST",
      path: "/api/nets",
      body: {
        name: "East Texas ARES Activation",
        net_type: "ARES / RACES",
        frequency: "146.940",
        mode: "FM",
        ncs_call: "W5CDN",
        ncs_name: "Eden",
        ncs_qth: "Tyler, TX",
        notes: "Activation started at 1700Z",
      },
    });
    expect(netRes.status).toBe(201);
    const net = netRes.body as { id: number; net_uuid: string; checkins: Array<{ callsign: string }> };
    expect(net.net_uuid).toMatch(/^[A-Za-z0-9-]{8,64}$/);

    await r.dispatch({
      method: "POST",
      path: `/api/nets/${net.id}/checkins`,
      body: { callsign: "K5REL", name: "Riley", qth: "Mineola, TX", has_traffic: true, comments: "Ready for relief shift" },
    });
    await r.dispatch({
      method: "POST",
      path: `/api/radiograms`,
      body: {
        net_id: net.id,
        msg_number: "42",
        precedence: "P",
        station_of_origin: "W5CDN",
        place_of_origin: "TYLER TX",
        to_name: "SMITH COUNTY EOC",
        to_city_state_zip: "TYLER TX 75702",
        message_text: "SHELTER OPEN AT CIVIC CENTER",
      },
    });

    // Perform NCS handoff to K5REL
    await r.dispatch({
      method: "POST",
      path: `/api/nets/${net.id}/handoff`,
      body: {
        new_ncs_call: "K5REL",
        ncs_name: "Riley",
        ncs_qth: "Mineola, TX",
        notes: "1800Z shift relief",
      },
    });

    // 2. Build handoff package including roll-call progress
    const buildRes = await r.dispatch({
      method: "POST",
      path: `/api/nets/${net.id}/handoff-package`,
      body: { roll_round: 2, roll_called_calls: ["W5CDN"] },
    });
    expect(buildRes.status).toBe(200);
    const built = buildRes.body as {
      package: { net: { net_uuid: string; ncs_call: string }; checkins: unknown[]; radiograms: unknown[]; roll_call: { round: number; called_callsigns: string[] } };
      briefing_text: string;
      encoded_block: string;
      combined_text: string;
      json_text: string;
      filename: string;
    };
    expect(built.package.net.net_uuid).toBe(net.net_uuid);
    expect(built.package.net.ncs_call).toBe("K5REL");
    expect(built.package.roll_call).toEqual({ round: 2, called_callsigns: ["W5CDN"] });
    expect(built.briefing_text).toContain("NCS HANDOFF BRIEFING");
    expect(built.briefing_text).toContain("K5REL");
    expect(built.briefing_text).toContain("NR 42");
    expect(built.encoded_block).toContain("-----BEGIN W5CDN NET HANDOFF v1-----");
    expect(built.encoded_block).toContain("-----END W5CDN NET HANDOFF-----");
    expect(built.filename).toMatch(/\.w5net\.json$/);

    // 3. Push handoff via Winlink outbox to relief NCS chosen at handoff time
    const missingDestRes = await r.dispatch({
      method: "POST",
      path: `/api/nets/${net.id}/push-handoff`,
      body: { mode: "winlink", to_address: "" },
    });
    expect(missingDestRes.status).toBe(200);
    expect((missingDestRes.body as { ok: boolean }).ok).toBe(false);

    const pushRes = await r.dispatch({
      method: "POST",
      path: `/api/nets/${net.id}/push-handoff`,
      body: {
        mode: "winlink",
        to_address: "K5REL@winlink.org",
        include_block: true,
        roll_round: 2,
        roll_called_calls: ["W5CDN"],
      },
    });
    expect(pushRes.status).toBe(200);
    expect((pushRes.body as { ok: boolean }).ok).toBe(true);
    const stagedFiles = fs.readdirSync(outboxDir);
    expect(stagedFiles.length).toBeGreaterThan(0);
    const stagedText = fs.readFileSync(path.join(outboxDir, stagedFiles[0]), "utf-8");
    expect(stagedText).toContain("TO: K5REL@WINLINK.ORG");
    expect(stagedText).toContain("-----BEGIN W5CDN NET HANDOFF v1-----");

    // 4. Corrupted checksum block is rejected with 422
    const tampered = built.encoded_block.replace(/SHA256:[0-9a-f]+/, "SHA256:0000000000000000");
    const badPrev = await r.dispatch({
      method: "POST",
      path: "/api/nets/handoff-import/preview",
      body: { payload: tampered },
    });
    expect(badPrev.status).toBe(422);

    // 5. Import into a separate Relief NCS database (first-time import preserves net_uuid)
    const reliefDb = await NetLoggerDb.open(path.join(tmpDir, "relief.db"));
    try {
      const reliefRouter = new ApiRouter(reliefDb, { env: { OPERATOR_CALL: "K5REL" } });
      const wrappedEmail = `Hi Riley,\nHere is the net handoff.\n\n${built.combined_text}\n\n73 de W5CDN`;
      const prevRelief = await reliefRouter.dispatch({
        method: "POST",
        path: "/api/nets/handoff-import/preview",
        body: { payload: wrappedEmail },
      });
      expect(prevRelief.status).toBe(200);
      const prevReliefBody = prevRelief.body as {
        valid: boolean;
        source_format: string;
        existing_match: unknown;
      };
      expect(prevReliefBody.valid).toBe(true);
      expect(prevReliefBody.source_format).toBe("block");
      expect(prevReliefBody.existing_match).toBeNull();

      const importRelief = await reliefRouter.dispatch({
        method: "POST",
        path: "/api/nets/handoff-import",
        body: { payload: wrappedEmail, mode: "new" },
      });
      expect(importRelief.status).toBe(201);
      const reliefImported = importRelief.body as {
        action: string;
        net: { id: number; net_uuid: string; checkins: Array<{ callsign: string }> };
        roll_call: { round: number; called_callsigns: string[] };
        imported_checkins: number;
        imported_radiograms: number;
      };
      expect(reliefImported.action).toBe("created");
      expect(reliefImported.net.net_uuid).toBe(net.net_uuid);
      expect(reliefImported.imported_checkins).toBe(2);
      expect(reliefImported.imported_radiograms).toBe(1);
      expect(reliefImported.roll_call).toEqual({ round: 2, called_callsigns: ["W5CDN"] });

      // Relief NCS logs a new station during their shift and hands back to W5CDN
      await reliefRouter.dispatch({
        method: "POST",
        path: `/api/nets/${reliefImported.net.id}/checkins`,
        body: { callsign: "N5LATE", name: "Pat Late", qth: "Canton, TX", comments: "Checked in during Shift B" },
      });
      const handBackBuild = await reliefRouter.dispatch({
        method: "POST",
        path: `/api/nets/${reliefImported.net.id}/handoff-package`,
        body: { roll_round: 3, roll_called_calls: ["W5CDN", "K5REL"] },
      });
      const handBackJson = (handBackBuild.body as { json_text: string }).json_text;

      // 6. Original NCS previews hand-back -> detects existing_match by net_uuid!
      const prevBack = await r.dispatch({
        method: "POST",
        path: "/api/nets/handoff-import/preview",
        body: { payload: handBackJson },
      });
      expect(prevBack.status).toBe(200);
      const prevBackBody = prevBack.body as {
        source_format: string;
        existing_match: { id: number; net_uuid: string } | null;
      };
      expect(prevBackBody.source_format).toBe("json");
      expect(prevBackBody.existing_match?.id).toBe(net.id);

      // Update existing net in place -> merges N5LATE without duplicating W5CDN/K5REL or radiogram NR 42
      const updateBack = await r.dispatch({
        method: "POST",
        path: "/api/nets/handoff-import",
        body: { payload: handBackJson, mode: "update" },
      });
      expect(updateBack.status).toBe(200);
      const updatedBody = updateBack.body as {
        action: string;
        net: { id: number; checkins: Array<{ callsign: string }>; radiogram_count: number };
        imported_checkins: number;
        updated_checkins: number;
        imported_radiograms: number;
      };
      expect(updatedBody.action).toBe("updated");
      expect(updatedBody.net.id).toBe(net.id);
      expect(updatedBody.imported_checkins).toBe(1);
      expect(updatedBody.updated_checkins).toBe(2);
      expect(updatedBody.imported_radiograms).toBe(0);
      expect(updatedBody.net.checkins.map((c) => c.callsign).sort()).toEqual(["K5REL", "N5LATE", "W5CDN"]);
      expect(updatedBody.net.radiogram_count).toBe(1);

      // Importing same handoff explicitly as mode="new" creates a separate copy with a fresh UUID
      const copyRes = await r.dispatch({
        method: "POST",
        path: "/api/nets/handoff-import",
        body: { payload: handBackJson, mode: "new" },
      });
      expect(copyRes.status).toBe(201);
      const copyBody = copyRes.body as { action: string; net: { id: number; net_uuid: string } };
      expect(copyBody.action).toBe("created");
      expect(copyBody.net.id).not.toBe(net.id);
      expect(copyBody.net.net_uuid).not.toBe(net.net_uuid);
    } finally {
      reliefDb.close();
    }
  });
});
