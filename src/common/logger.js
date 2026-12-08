import fs from "node:fs";
import path from "node:path";

export const DEFAULT_LOG_MAX_BYTES = 512 * 1024;
export const DEFAULT_LOG_KEEP_BYTES = 256 * 1024;

/**
 * 带自动大小上限轮转的插件日志器：
 * 超过 maxBytes 时自动保留末尾 keepBytes，并将旧快照轮转至 `.1`（最多 1 份），防止 runtime.log 无限膨胀。
 */
export function createRotatingLogger(logPath, { maxBytes = DEFAULT_LOG_MAX_BYTES, keepBytes = DEFAULT_LOG_KEEP_BYTES } = {}) {
  let writeCount = 0;

  function maybeRotate(force = false) {
    try {
      if (!fs.existsSync(logPath)) return;
      const st = fs.statSync(logPath);
      if (!force && st.size <= maxBytes) return;
      if (st.size <= maxBytes) return;

      const backupPath = `${logPath}.1`;
      try {
        fs.copyFileSync(logPath, backupPath);
      } catch {}

      const fd = fs.openSync(logPath, "r");
      try {
        const readSize = Math.min(keepBytes, st.size);
        const buf = Buffer.alloc(readSize);
        fs.readSync(fd, buf, 0, readSize, st.size - readSize);
        let text = buf.toString("utf8");
        const firstNewline = text.indexOf("\n");
        if (firstNewline >= 0 && st.size > readSize) {
          text = text.slice(firstNewline + 1);
        }
        const header = `[${new Date().toISOString()}] [logger] rotated (previous=${st.size}B, kept=${Buffer.byteLength(text, "utf8")}B)\n`;
        fs.writeFileSync(logPath, header + text, "utf8");
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      // Never break host on log rotation error
    }
  }

  // 启动时立即检查一次，防止历史膨胀日志遗留
  maybeRotate(true);

  function writeLog(msg, detail) {
    try {
      const ts = new Date().toISOString();
      const extra = detail === undefined ? "" : ` ${typeof detail === "string" ? detail : JSON.stringify(detail)}`;
      fs.appendFileSync(logPath, `[${ts}] ${msg}${extra}\n`, "utf8");
      writeCount += 1;
      if (writeCount % 32 === 0) {
        maybeRotate(false);
      }
    } catch {
      // Never break host on logging error
    }
  }

  writeLog.rotateNow = () => maybeRotate(true);
  writeLog.logPath = logPath;
  writeLog.maxBytes = maxBytes;
  return writeLog;
}

export function resolvePluginDir(metaUrl) {
  return path.dirname(new URL(metaUrl).pathname);
}
