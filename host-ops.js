import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { spawn, execFileSync } from "node:child_process";

export const HOST_OPS_API_PATH = "/api/dsh-go-effort/host-ops";
export const HOST_RELOAD_STREAM_PATH = "/api/dsh-go-effort/host-reload-stream";

const DEFAULT_APP_PATH = "/Applications/DeepSeek Harness.app";
const DEFAULT_UPDATER_CACHE_DIR = path.join(os.homedir(), "Library", "Caches", "@deepseek-aidsh-desktop-updater");
const DEFAULT_FEED_URL = "https://download.deepseek.com/dsh-desk/feeds/mac-arm64/";
const DEFAULT_CHANNEL = "stable";
const RESTART_COOLDOWN_MS = 15_000;

/**
 * Parse a semver-like version string such as "0.2.2-rc.5" or "0.2.3".
 */
export function parseVersion(raw) {
  const text = String(raw ?? "").trim().replace(/^v/i, "");
  const m = text.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/);
  if (!m) return null;
  const prerelease = m[4]
    ? m[4].split(".").map((part) => (/^\d+$/.test(part) ? Number(part) : part))
    : [];
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease,
    raw: text
  };
}

/**
 * Compare two versions. Returns 1 if a > b, -1 if a < b, 0 if equal.
 */
export function compareVersions(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) {
    const sa = String(a ?? "").trim();
    const sb = String(b ?? "").trim();
    if (sa === sb) return 0;
    return sa > sb ? 1 : -1;
  }
  for (const key of ["major", "minor", "patch"]) {
    if (pa[key] !== pb[key]) return pa[key] > pb[key] ? 1 : -1;
  }
  const aPre = pa.prerelease;
  const bPre = pb.prerelease;
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;
  const len = Math.max(aPre.length, bPre.length);
  for (let i = 0; i < len; i++) {
    if (i >= aPre.length) return -1;
    if (i >= bPre.length) return 1;
    const x = aPre[i];
    const y = bPre[i];
    if (x === y) continue;
    if (typeof x === "number" && typeof y === "number") return x > y ? 1 : -1;
    if (typeof x === "number") return -1;
    if (typeof y === "number") return 1;
    return String(x) > String(y) ? 1 : -1;
  }
  return 0;
}

/**
 * Parse electron-updater stable-mac.yml / latest-mac.yml content.
 */
export function parseUpdaterFeedYaml(yamlText) {
  const text = String(yamlText ?? "");
  if (!text.trim() || /^\s*<!doctype html/i.test(text) || /^\s*<html/i.test(text)) {
    return null;
  }
  const versionMatch = text.match(/^version:\s*['"]?([^\s'"#]+)['"]?/m);
  if (!versionMatch) return null;
  const releaseDateMatch = text.match(/^releaseDate:\s*['"]?([^'"\r\n]+)['"]?/m);
  const sizeMatch = text.match(/^\s*size:\s*(\d+)/m);
  const urlMatch = text.match(/https?:\/\/[^\s'"]+\.(?:zip|dmg)/i);
  return {
    version: versionMatch[1].trim(),
    releaseDate: releaseDateMatch ? releaseDateMatch[1].trim() : null,
    size: sizeMatch ? Number(sizeMatch[1]) : null,
    url: urlMatch ? urlMatch[0].trim() : null
  };
}

/**
 * Parse simple key: value lines from app-update.yml.
 */
export function parseAppUpdateYml(yamlText) {
  const out = {};
  for (const line of String(yamlText ?? "").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z0-9_]+)\s*:\s*['"]?(.+?)['"]?\s*$/);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

/**
 * Extract version from updater pending filename like deepseek-harness-0.2.2-rc.5-mac-arm64.zip.
 */
export function extractVersionFromFilename(fileName) {
  const cleaned = String(fileName ?? "").replace(/(?:-mac|-darwin|-arm64|-x64|-universal|\.(?:zip|dmg)).*$/i, "");
  const m = cleaned.match(/(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/);
  return m ? m[1] : null;
}

export function readInstalledAppInfo(appPath = DEFAULT_APP_PATH) {
  let currentVersion = null;
  let feedUrl = DEFAULT_FEED_URL;
  let channel = DEFAULT_CHANNEL;
  let updaterCacheDirName = "@deepseek-aidsh-desktop-updater";

  const infoPlistPath = path.join(appPath, "Contents", "Info.plist");
  if (fs.existsSync(infoPlistPath)) {
    try {
      const out = execFileSync("defaults", ["read", infoPlistPath, "CFBundleShortVersionString"], {
        encoding: "utf8",
        timeout: 3000
      });
      const trimmed = String(out ?? "").trim();
      if (trimmed) currentVersion = trimmed;
    } catch {
      try {
        const xml = fs.readFileSync(infoPlistPath, "utf8");
        const m = xml.match(/<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/);
        if (m) currentVersion = m[1].trim();
      } catch {}
    }
  }

  const updateYmlPath = path.join(appPath, "Contents", "Resources", "app-update.yml");
  if (fs.existsSync(updateYmlPath)) {
    try {
      const parsed = parseAppUpdateYml(fs.readFileSync(updateYmlPath, "utf8"));
      if (parsed.url) feedUrl = parsed.url;
      if (parsed.channel) channel = parsed.channel;
      if (parsed.updaterCacheDirName) updaterCacheDirName = parsed.updaterCacheDirName;
    } catch {}
  }

  return {
    appPath,
    installed: fs.existsSync(appPath),
    currentVersion,
    feedUrl,
    channel,
    updaterCacheDirName
  };
}

export function readPendingUpdaterInfo(cacheDir = DEFAULT_UPDATER_CACHE_DIR, currentVersion = null) {
  const pendingInfoPath = path.join(cacheDir, "pending", "update-info.json");
  if (!fs.existsSync(pendingInfoPath)) {
    return { exists: false, fileName: null, version: null, readyToInstall: false };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(pendingInfoPath, "utf8"));
    const fileName = String(raw?.fileName ?? "").trim() || null;
    const filePath = fileName ? path.join(cacheDir, "pending", fileName) : null;
    const fileExists = Boolean(filePath && fs.existsSync(filePath));
    const version = extractVersionFromFilename(fileName);
    const isNewer = Boolean(version && currentVersion && compareVersions(version, currentVersion) > 0);
    return {
      exists: fileExists,
      fileName,
      version,
      readyToInstall: Boolean(fileExists && isNewer)
    };
  } catch {
    return { exists: false, fileName: null, version: null, readyToInstall: false };
  }
}

export async function fetchLatestOfficialUpdate({
  feedUrl = DEFAULT_FEED_URL,
  channel = DEFAULT_CHANNEL,
  timeoutMs = 6000,
  fetchImpl = globalThis.fetch
} = {}) {
  if (typeof fetchImpl !== "function") {
    return { ok: false, error: "当前运行环境不支持联网检查" };
  }
  const base = feedUrl.endsWith("/") ? feedUrl : `${feedUrl}/`;
  const candidates = [`${channel}-mac.yml`, "latest-mac.yml"];
  let lastError = "未获取到官方版本清单";

  for (const file of candidates) {
    const targetUrl = `${base}${file}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const resp = await fetchImpl(targetUrl, {
        method: "GET",
        signal: controller.signal,
        headers: { "user-agent": "DeepSeek-Harness-HostOps/1.0" }
      });
      if (!resp.ok) {
        lastError = `HTTP ${resp.status}`;
        continue;
      }
      const body = await resp.text();
      const parsed = parseUpdaterFeedYaml(body);
      if (parsed?.version) {
        return { ok: true, sourceUrl: targetUrl, ...parsed };
      }
      lastError = "返回内容不是有效的版本清单";
    } catch (err) {
      lastError = err?.name === "AbortError" ? "检查超时" : String(err?.message || err);
    } finally {
      clearTimeout(timer);
    }
  }
  return { ok: false, error: lastError };
}

export function countActiveSessions(ctx, excludeSessionId = null) {
  const ids = [];
  try {
    const sessionsSvc = ctx?.get?.("sessions") ?? ctx?.sessions ?? null;
    let iterable = null;
    if (sessionsSvc) {
      if (typeof sessionsSvc.values === "function") iterable = sessionsSvc.values();
      else if (typeof sessionsSvc.list === "function") iterable = sessionsSvc.list();
      else if (sessionsSvc.sessions && typeof sessionsSvc.sessions.values === "function") {
        iterable = sessionsSvc.sessions.values();
      } else if (Array.isArray(sessionsSvc)) {
        iterable = sessionsSvc;
      }
    }
    if (iterable) {
      for (const s of iterable) {
        if (!s) continue;
        const sid = String(s.id ?? s.sessionId ?? s.header?.id ?? "").trim();
        if (excludeSessionId && sid && sid === String(excludeSessionId).trim()) continue;
        const status = String(s.status ?? s.state ?? s.runState ?? s.agent?.status ?? "").toLowerCase();
        const busy =
          Boolean(s.isRunning || s.running || s.busy || s.streaming || s.activeTurn || s.agent?.isRunning || s.agent?.running) ||
          status === "running" ||
          status === "streaming" ||
          status === "busy" ||
          status === "in_progress";
        if (busy) ids.push(sid || "unknown");
      }
    }
  } catch {}
  return { count: ids.length, ids };
}

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

/**
 * Build a detached shell script that gracefully quits DeepSeek Harness and
 * reliably relaunches it (with a second verification pass to avoid stranding).
 */
export function buildDetachedRestartScript({
  appPath = DEFAULT_APP_PATH,
  appName = "DeepSeek Harness",
  delaySec = 1,
  quitWaitHalfSecs = 16,
  relaunchPauseSec = 1.5,
  verifyDelaySec = 5
} = {}) {
  const qPath = shellQuote(appPath);
  const qName = shellQuote(appName);
  return [
    `sleep ${Number(delaySec) || 1}`,
    `osascript -e ${shellQuote(`tell application "${appName}" to quit`)} >/dev/null 2>&1 || true`,
    `i=0`,
    `while [ "$i" -lt ${Number(quitWaitHalfSecs) || 16} ]; do`,
    `  pgrep -x ${qName} >/dev/null 2>&1 || break`,
    `  sleep 0.5`,
    `  i=$((i+1))`,
    `done`,
    `if pgrep -x ${qName} >/dev/null 2>&1; then`,
    `  pkill -TERM -x ${qName} >/dev/null 2>&1 || true`,
    `  sleep 2`,
    `fi`,
    `sleep ${Number(relaunchPauseSec) || 1.5}`,
    `open -a ${qPath} >/dev/null 2>&1 || true`,
    `sleep ${Number(verifyDelaySec) || 5}`,
    `if ! pgrep -x ${qName} >/dev/null 2>&1; then`,
    `  open -a ${qPath} >/dev/null 2>&1 || true`,
    `fi`
  ].join("\n");
}

function readJsonBody(req, maxBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error("Request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(new Error(`Invalid JSON: ${err.message}`));
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store"
  });
  res.end(body);
}

export function createHostOpsController({
  ctx = null,
  writeLog = () => {},
  appPath = DEFAULT_APP_PATH,
  cacheDir = null,
  spawnImpl = spawn,
  fetchImpl = globalThis.fetch,
  nowFn = () => Date.now()
} = {}) {
  const bootId = crypto.randomBytes(6).toString("hex");
  const startedAtMs = nowFn();
  const reloadClients = new Map();
  let lastRestartTriggeredAt = 0;
  let lastUpdateCache = null;

  function resolveCacheDir(appInfo) {
    if (cacheDir) return cacheDir;
    return path.join(os.homedir(), "Library", "Caches", appInfo.updaterCacheDirName || "@deepseek-aidsh-desktop-updater");
  }

  async function getStatus({ checkUpdate = false, excludeSessionId = null } = {}) {
    const appInfo = readInstalledAppInfo(appPath);
    const pendingUpdate = readPendingUpdaterInfo(resolveCacheDir(appInfo), appInfo.currentVersion);
    const activeSessions = countActiveSessions(ctx, excludeSessionId);

    let updateResult = lastUpdateCache;
    if (checkUpdate || !updateResult) {
      const fetched = await fetchLatestOfficialUpdate({
        feedUrl: appInfo.feedUrl,
        channel: appInfo.channel,
        fetchImpl
      });
      if (fetched.ok) {
        updateResult = { ...fetched, checkedAt: new Date(nowFn()).toISOString() };
        lastUpdateCache = updateResult;
      } else if (checkUpdate) {
        updateResult = { ok: false, error: fetched.error, checkedAt: new Date(nowFn()).toISOString() };
      }
    }

    const latestVersion = updateResult?.ok ? updateResult.version : null;
    const hasUpdate = Boolean(
      latestVersion && appInfo.currentVersion && compareVersions(latestVersion, appInfo.currentVersion) > 0
    );

    const now = nowFn();
    return {
      ok: true,
      bootId,
      pid: process.pid,
      hostName: os.hostname(),
      platform: process.platform,
      uptimeSec: Math.max(0, Math.floor((now - startedAtMs) / 1000)),
      installed: appInfo.installed,
      currentVersion: appInfo.currentVersion,
      channel: appInfo.channel,
      latestVersion,
      releaseDate: updateResult?.ok ? updateResult.releaseDate : null,
      hasUpdate,
      updateCheckError: updateResult && !updateResult.ok ? updateResult.error : null,
      checkedAt: updateResult?.checkedAt ?? null,
      pendingUpdate,
      activeSessions,
      connectedUiClients: reloadClients.size,
      restarting: lastRestartTriggeredAt > 0 && now - lastRestartTriggeredAt < RESTART_COOLDOWN_MS
    };
  }

  function triggerUiReload(reason = "remote") {
    const payload = JSON.stringify({ type: "reload", reason, ts: nowFn() });
    let notified = 0;
    for (const [res, keepAlive] of Array.from(reloadClients.entries())) {
      try {
        res.write(`event: reload\ndata: ${payload}\n\n`);
        notified += 1;
      } catch {
        clearInterval(keepAlive);
        reloadClients.delete(res);
      }
    }
    writeLog("host-ops: UI reload broadcast", { reason, notified });
    return {
      ok: true,
      action: "reload",
      notifiedClients: notified,
      message:
        notified > 0
          ? `已向电脑端 ${notified} 个界面窗口发送刷新指令。`
          : "已发送刷新信号（当前未检测到打开的电脑端前端窗口，若桌面版已最小化或未加载扩展界面可直接使用「重启电脑端」）。"
    };
  }

  function triggerRestart({ force = false, excludeSessionId = null, dryRun = false } = {}) {
    const appInfo = readInstalledAppInfo(appPath);
    if (!appInfo.installed) {
      return {
        ok: false,
        code: "APP_NOT_FOUND",
        message: `未找到电脑端应用：${appPath}`
      };
    }

    const now = nowFn();
    if (lastRestartTriggeredAt > 0 && now - lastRestartTriggeredAt < RESTART_COOLDOWN_MS) {
      return {
        ok: true,
        action: "restart",
        scheduled: true,
        alreadyScheduled: true,
        bootId,
        message: "电脑端重启已在执行中，请稍候约 10～20 秒等待自动重连。"
      };
    }

    const activeSessions = countActiveSessions(ctx, excludeSessionId);
    if (activeSessions.count > 0 && !force) {
      return {
        ok: false,
        blocked: true,
        code: "ACTIVE_SESSIONS",
        activeSessions,
        message: `检测到电脑端当前有 ${activeSessions.count} 个对话正在运行，已拦截重启以免中断任务；如确认要立刻重启，请选择「强制重启」。`
      };
    }

    const script = buildDetachedRestartScript({ appPath });
    if (!dryRun) {
      lastRestartTriggeredAt = now;
      const child = spawnImpl("/bin/sh", ["-c", script], {
        detached: true,
        stdio: "ignore",
        env: { ...process.env }
      });
      child?.unref?.();
    }
    writeLog("host-ops: restart scheduled", { force, dryRun, bootId, activeCount: activeSessions.count });
    return {
      ok: true,
      action: "restart",
      scheduled: true,
      dryRun,
      bootId,
      script: dryRun ? script : undefined,
      message: "已安排电脑端安全重启，连接会短暂断开约 10～20 秒，请稍候自动重连。"
    };
  }

  function handleReloadStream(req, res) {
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive"
    });
    res.write(`event: hello\ndata: ${JSON.stringify({ bootId, ts: nowFn() })}\n\n`);
    const keepAlive = setInterval(() => {
      try {
        res.write(`: ping ${nowFn()}\n\n`);
      } catch {
        clearInterval(keepAlive);
        reloadClients.delete(res);
      }
    }, 25_000);
    keepAlive.unref?.();
    reloadClients.set(res, keepAlive);
    req.on("close", () => {
      clearInterval(keepAlive);
      reloadClients.delete(res);
    });
  }

  async function handleHttpRequest(req, res) {
    try {
      const method = String(req.method ?? "GET").toUpperCase();
      if (method === "GET") {
        const url = new URL(req.url || "/", "http://localhost");
        const checkUpdate = url.searchParams.get("checkUpdate") === "1" || url.searchParams.get("checkUpdate") === "true";
        const status = await getStatus({ checkUpdate });
        return sendJson(res, 200, status);
      }
      if (method === "POST") {
        const body = await readJsonBody(req);
        const action = String(body?.action ?? "status").trim().toLowerCase();
        if (action === "status" || action === "check" || action === "check-update") {
          const status = await getStatus({ checkUpdate: action !== "status" || Boolean(body?.checkUpdate) });
          return sendJson(res, 200, status);
        }
        if (action === "reload" || action === "refresh") {
          const result = triggerUiReload(String(body?.reason ?? "dsh-go"));
          return sendJson(res, 200, result);
        }
        if (action === "restart") {
          const result = triggerRestart({
            force: Boolean(body?.force),
            excludeSessionId: body?.excludeSessionId ?? null
          });
          return sendJson(res, result.ok ? 200 : result.blocked ? 409 : 400, result);
        }
        return sendJson(res, 400, { ok: false, message: `未知操作：${action}` });
      }
      return sendJson(res, 405, { ok: false, message: "仅支持 GET / POST" });
    } catch (err) {
      writeLog("host-ops HTTP error", String(err?.message || err));
      return sendJson(res, 500, { ok: false, message: String(err?.message || err) });
    }
  }

  async function handleSlashCommand(invocation) {
    const raw = String(invocation?.rawInput ?? invocation?.input ?? "").trim().toLowerCase();
    const parts = raw ? raw.split(/\s+/) : [];
    const sub = parts[0] || "status";
    const sessionId = invocation?.sessionId ?? invocation?.session?.id ?? null;

    if (sub === "reload" || sub === "refresh") {
      const res = triggerUiReload("slash-command");
      return { kind: "success", text: res.message };
    }
    if (sub === "restart" || sub === "reboot") {
      const force = parts.includes("force") || parts.includes("-f") || parts.includes("--force");
      const res = triggerRestart({ force, excludeSessionId: sessionId });
      return { kind: res.ok ? "success" : "error", text: res.message };
    }

    const st = await getStatus({ checkUpdate: true, excludeSessionId: sessionId });
    const lines = [
      `**电脑端 DSH 状态（${st.hostName}）**`,
      `- 当前版本：\`${st.currentVersion || "未知"}\`（通道：${st.channel}）`,
      `- 官方最新：${
        st.latestVersion
          ? `\`${st.latestVersion}\`${st.hasUpdate ? "（🆕 有新版本可更新）" : "（已是最新）"}`
          : `检查失败（${st.updateCheckError || "网络不可达"}）`
      }`,
      `- 待安装缓存：${
        st.pendingUpdate?.readyToInstall
          ? `已就绪（${st.pendingUpdate.version || st.pendingUpdate.fileName}，重启即可生效）`
          : "无待安装新包"
      }`,
      `- 活跃对话：${st.activeSessions?.count || 0} 个 · 在线桌面窗口：${st.connectedUiClients} 个`,
      `- 可用命令：\`/dsh-host status\`（查更新）、\`/dsh-host reload\`（刷新桌面界面）、\`/dsh-host restart\`（安全重启）`
    ];
    return { kind: "success", text: lines.join("\n") };
  }

  function dispose() {
    for (const [res, keepAlive] of Array.from(reloadClients.entries())) {
      clearInterval(keepAlive);
      try {
        res.end();
      } catch {}
    }
    reloadClients.clear();
  }

  return {
    bootId,
    getStatus,
    triggerUiReload,
    triggerRestart,
    handleReloadStream,
    handleHttpRequest,
    handleSlashCommand,
    dispose
  };
}
