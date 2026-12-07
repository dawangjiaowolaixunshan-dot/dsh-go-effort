import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  compareVersions,
  parseUpdaterFeedYaml,
  extractVersionFromFilename,
  buildDetachedRestartScript,
  createHostOpsController
} from "./host-ops.js";

test("compareVersions handles rc and stable versions accurately", () => {
  assert.equal(compareVersions("0.2.2-rc.5", "0.2.2-rc.5"), 0);
  assert.equal(compareVersions("0.2.2-rc.6", "0.2.2-rc.5"), 1);
  assert.equal(compareVersions("0.2.2", "0.2.2-rc.5"), 1);
  assert.equal(compareVersions("0.2.3", "0.2.2"), 1);
  assert.equal(compareVersions("0.2.2-rc.4", "0.2.2-rc.5"), -1);
});

test("parseUpdaterFeedYaml parses stable-mac.yml and rejects HTML fallback", () => {
  const sample = `
# dsh-feed-origin: stable
version: 0.2.3
files:
  - url: https://download.deepseek.com/dsh-desk/bin/mac-arm64/stable/deepseek-harness-0.2.3-mac-arm64.zip
    size: 362851939
releaseDate: '2026-12-07T08:00:00.000Z'
`;
  const parsed = parseUpdaterFeedYaml(sample);
  assert.equal(parsed?.version, "0.2.3");
  assert.equal(parsed?.size, 362851939);
  assert.equal(parsed?.releaseDate, "2026-12-07T08:00:00.000Z");
  assert.match(parsed?.url || "", /deepseek-harness-0\.2\.3-mac-arm64\.zip$/);

  assert.equal(parseUpdaterFeedYaml("<!doctype html><html><body>404</body></html>"), null);
});

test("extractVersionFromFilename extracts rc and release versions", () => {
  assert.equal(extractVersionFromFilename("deepseek-harness-0.2.2-rc.5-mac-arm64.zip"), "0.2.2-rc.5");
  assert.equal(extractVersionFromFilename("deepseek-harness-0.3.0-mac-arm64.zip"), "0.3.0");
});

test("buildDetachedRestartScript contains graceful quit, relaunch and verify pass", () => {
  const script = buildDetachedRestartScript({ appPath: "/Applications/DeepSeek Harness.app" });
  assert.match(script, /tell application "DeepSeek Harness" to quit/);
  assert.match(script, /open -a '\/Applications\/DeepSeek Harness\.app'/);
  assert.match(script, /if ! pgrep -x 'DeepSeek Harness'/);
});

test("createHostOpsController blocks restart when sessions active unless forced, and throttles repeats", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-host-ops-"));
  const fakeApp = path.join(tmpDir, "DeepSeek Harness.app");
  fs.mkdirSync(path.join(fakeApp, "Contents", "Resources"), { recursive: true });
  fs.writeFileSync(
    path.join(fakeApp, "Contents", "Info.plist"),
    `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>CFBundleShortVersionString</key><string>0.2.2-rc.5</string>
</dict></plist>`
  );
  fs.writeFileSync(
    path.join(fakeApp, "Contents", "Resources", "app-update.yml"),
    "url: https://example.com/feeds/\nchannel: stable\n"
  );

  const spawned = [];
  let now = 1_700_000_000_000;
  const fakeCtx = {
    sessions: new Map([
      ["s-busy", { id: "s-busy", status: "running" }],
      ["s-idle", { id: "s-idle", status: "idle" }]
    ])
  };
  const controller = createHostOpsController({
    ctx: fakeCtx,
    appPath: fakeApp,
    cacheDir: path.join(tmpDir, "cache"),
    nowFn: () => now,
    spawnImpl: (cmd, args, opts) => {
      spawned.push({ cmd, args, opts });
      return { unref() {} };
    },
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      text: async () => "version: 0.2.3\nreleaseDate: '2026-12-07T08:00:00.000Z'\n"
    })
  });

  const status = await controller.getStatus({ checkUpdate: true });
  assert.equal(status.ok, true);
  assert.equal(status.currentVersion, "0.2.2-rc.5");
  assert.equal(status.latestVersion, "0.2.3");
  assert.equal(status.hasUpdate, true);
  assert.equal(status.activeSessions.count, 1);

  const blocked = controller.triggerRestart({ force: false });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.blocked, true);
  assert.equal(blocked.code, "ACTIVE_SESSIONS");
  assert.equal(spawned.length, 0);

  const forced = controller.triggerRestart({ force: true });
  assert.equal(forced.ok, true);
  assert.equal(forced.scheduled, true);
  assert.equal(spawned.length, 1);
  assert.equal(spawned[0].opts.detached, true);

  const throttled = controller.triggerRestart({ force: true });
  assert.equal(throttled.ok, true);
  assert.equal(throttled.alreadyScheduled, true);
  assert.equal(spawned.length, 1);

  // Test UI reload broadcast
  const chunks = [];
  const fakeRes = {
    writeHead() {},
    write(chunk) { chunks.push(chunk); },
    end() {}
  };
  const fakeReq = { on() {} };
  controller.handleReloadStream(fakeReq, fakeRes);
  const reloadRes = controller.triggerUiReload("test");
  assert.equal(reloadRes.ok, true);
  assert.equal(reloadRes.notifiedClients, 1);
  assert.ok(chunks.some((c) => c.includes("event: reload")));

  // Test slash command status
  const cmdRes = await controller.handleSlashCommand({ rawInput: "status" });
  assert.equal(cmdRes.kind, "success");
  assert.match(cmdRes.text, /0\.2\.2-rc\.5/);
  assert.match(cmdRes.text, /0\.2\.3/);

  controller.dispose();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});
