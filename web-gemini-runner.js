import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const DEFAULT_MCP_URL = "http://127.0.0.1:9010/mcp";
const RESULT_BEGIN = "__DGE_WG_JSON_BEGIN__";
const RESULT_END = "__DGE_WG_JSON_END__";

const SKIP_DIRS = new Set([
  ".git",
  ".svn",
  ".hg",
  "node_modules",
  "__pycache__",
  ".venv",
  "venv",
  ".mypy_cache",
  ".pytest_cache",
  "dist",
  "build",
  "target",
  ".next",
  ".nuxt",
  ".idea",
  ".vscode",
  ".gradle",
  ".dart_tool",
  "双子星外包成果"
]);

const SKIP_LOCK_FILES = new Set([
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "pubspec.lock",
  "cargo.lock",
  "poetry.lock",
  "uv.lock",
  "composer.lock"
]);

const SENSITIVE_NAME_PATTERNS = [
  /^\.env(\..+)?$/i,
  /.*\.(pem|key|p12|pfx|jks|keystore)$/i,
  /^(auth|credentials|service[_-]?account|secrets?|device[-_]?sessions?|sessions?)\.json$/i,
  /^id_(rsa|ed25519|ecdsa)(\.pub)?$/i,
  /^\.npmrc$|^\.pypirc$|^\.netrc$/i
];

const SECRET_VALUE_PATTERNS = [
  [/(AIza[0-9A-Za-z\-_]{20,})/g, "[已脱敏_谷歌密钥]"],
  [/(sk-[0-9A-Za-z\-_]{20,})/g, "[已脱敏_接口密钥]"],
  [/(gh[pousr]_[0-9A-Za-z]{20,})/g, "[已脱敏_代码托管令牌]"],
  [/(xox[baprs]-[0-9A-Za-z\-]{15,})/g, "[已脱敏_通讯令牌]"],
  [/(Bearer\s+[0-9A-Za-z\-_.]{20,})/g, "Bearer [已脱敏_令牌]"]
];

const TEXT_EXTS = new Set([
  ".md", ".txt", ".csv", ".tsv", ".json", ".yaml", ".yml", ".toml", ".ini", ".cfg",
  ".xml", ".html", ".htm", ".css", ".scss", ".less",
  ".py", ".js", ".ts", ".tsx", ".jsx", ".mjs", ".cjs", ".dart",
  ".go", ".rs", ".java", ".kt", ".swift", ".c", ".cc", ".cpp", ".h", ".hpp",
  ".sh", ".zsh", ".bash", ".sql", ".r", ".lua", ".rb", ".php", ".vue", ".svelte",
  ".dockerfile", ".gitignore", ".command"
]);

const DIRECT_FILE_EXTS = new Set([
  ".pdf", ".docx", ".doc", ".xlsx", ".xls", ".pptx", ".ppt",
  ".png", ".jpg", ".jpeg", ".webp", ".gif"
]);

const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);

const PROJECT_INTENT_RE = /(本项目|当前项目|这个项目|整个项目|当前目录|这个目录|项目代码|代码库|整个仓库|审核项目|审一下项目|审查项目|审查代码|审一下代码|看下项目|看看项目|检查项目|缺陷|bug|漏洞|架构评审)/i;

export function resolveBrowserOsMcpUrl(mcpConfigPath = path.join(os.homedir(), ".gemini", "config", "mcp_config.json")) {
  try {
    if (mcpConfigPath && fs.existsSync(mcpConfigPath)) {
      const parsed = JSON.parse(fs.readFileSync(mcpConfigPath, "utf8"));
      const serverUrl = parsed?.mcpServers?.["browseros-neo"]?.serverUrl;
      if (typeof serverUrl === "string" && serverUrl.trim()) {
        return serverUrl.trim();
      }
    }
  } catch {
    // Fallback to default local BrowserOS neo MCP URL
  }
  return DEFAULT_MCP_URL;
}

export function extractMentionedPaths(text, cwd) {
  if (!text || !cwd) return [];
  const found = [];
  const seen = new Set();
  const re = /@([^\s,;，；、()（）[\]【】"'<>]+)/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const raw = m[1].replace(/[.,:;!?。，：；！？]+$/, "");
    if (!raw || raw.startsWith("@")) continue;
    const candidate = path.isAbsolute(raw) ? raw : path.resolve(cwd, raw);
    if (fs.existsSync(candidate) && !seen.has(candidate)) {
      seen.add(candidate);
      found.push(candidate);
    }
  }
  return found;
}

export function shouldAttachProjectContext(userText, attachProjectFlag, cwd) {
  if (!cwd || !fs.existsSync(cwd)) return { attach: false, targets: [], reason: "" };
  const mentioned = extractMentionedPaths(userText, cwd);
  if (mentioned.length > 0) {
    return { attach: true, targets: mentioned, reason: "用户消息显式引用本地路径" };
  }
  if (attachProjectFlag === true) {
    return { attach: true, targets: [cwd], reason: "已开启「附带本项目」开关" };
  }
  if (PROJECT_INTENT_RE.test(String(userText || ""))) {
    return { attach: true, targets: [cwd], reason: "检测到审核/分析本项目需求" };
  }
  return { attach: false, targets: [], reason: "" };
}

function isSensitiveFilename(name) {
  return SENSITIVE_NAME_PATTERNS.some((re) => re.test(name));
}

function redactSecrets(text) {
  let count = 0;
  let out = text;
  for (const [pattern, repl] of SECRET_VALUE_PATTERNS) {
    out = out.replace(pattern, () => {
      count += 1;
      return repl;
    });
  }
  return { text: out, count };
}

function looksLikeTextFile(filePath) {
  const base = path.basename(filePath).toLowerCase();
  const ext = path.extname(filePath).toLowerCase();
  if (SKIP_LOCK_FILES.has(base)) return false;
  if (TEXT_EXTS.has(ext) || base === "makefile" || base === "dockerfile" || base === "readme" || base === "license") {
    return true;
  }
  if (DIRECT_FILE_EXTS.has(ext)) return false;
  try {
    const fd = fs.openSync(filePath, "r");
    const buf = Buffer.alloc(2048);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    for (let i = 0; i < n; i++) {
      if (buf[i] === 0) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function sanitizeSlug(text, maxLen = 20) {
  const cleaned = String(text || "")
    .replace(/[\\/:*?"<>|\s]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "");
  return (cleaned || "网页双子星").slice(0, maxLen);
}

function formatTimestamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function decodeXmlEntities(s) {
  return String(s || "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      try { return String.fromCodePoint(parseInt(hex, 16)); } catch { return ""; }
    })
    .replace(/&#([0-9]+);/g, (_, num) => {
      try { return String.fromCodePoint(parseInt(num, 10)); } catch { return ""; }
    });
}

export function extractDocxText(filePath) {
  try {
    const xml = execFileSync("unzip", ["-p", filePath, "word/document.xml"], {
      encoding: "utf8",
      maxBuffer: 12 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"]
    });
    if (xml && xml.includes("<w:")) {
      const text = xml
        .replace(/<w:tab\b[^>]*\/>/g, "\t")
        .replace(/<w:br\b[^>]*\/>/g, "\n")
        .replace(/<\/w:tc>/g, " | ")
        .replace(/<\/w:tr>/g, "\n")
        .replace(/<\/w:p>/g, "\n")
        .replace(/<[^>]+>/g, "");
      const cleaned = decodeXmlEntities(text)
        .replace(/[ \t]*\|[ \t]*\n/g, "\n")
        .replace(/[ \t]+\n/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
      if (cleaned) return cleaned;
    }
  } catch {
    // Fallback to macOS textutil
  }
  try {
    const txt = execFileSync("textutil", ["-convert", "txt", "-stdout", filePath], {
      encoding: "utf8",
      maxBuffer: 12 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"]
    });
    return String(txt || "").replace(/\r\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  } catch {
    return "";
  }
}

export function stripHtmlToCleanText(html, maxChars = 6000) {
  const noCode = String(html || "")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(br|\/p|\/div|\/li|\/tr|\/h[1-6])\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  const text = decodeXmlEntities(noCode)
    .replace(/[ \t]+/g, " ")
    .replace(/[ \t]*\n[ \t]*/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n...（网页快照正文已精简截断，原长 ${text.length} 字）`;
}

function isSnapshotHtmlFile(filePath, sizeBytes) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext !== ".html" && ext !== ".htm") return false;
  const name = path.basename(filePath);
  if (sizeBytes > 80 * 1024) return true;
  return /(题录页|国家标准|公开系统|原文|核验台|汇总|存档|snapshot|archive)/i.test(name);
}

/**
 * Pack & redact local text/code/Word (.docx) files into a single clean Markdown bundle for Web Gemini.
 * - Text/code files up to 1.5 MB are included cleanly.
 * - Directory `.docx` files are extracted into clean text (preserving tables) and deduplicated when both
 *   marked-up review copies and clean final copies exist.
 * - Large saved webpage `.html` snapshots are stripped of raw tags/scripts and deprioritized so they never
 *   bloat the bundle or choke Web Gemini search.
 */
export function packProjectMaterials({
  targets = [],
  cwd = "",
  title = "项目分析",
  maxBytes = 3.5 * 1024 * 1024,
  maxSingleFileBytes = 1.5 * 1024 * 1024,
  archiveRoot = ""
} = {}) {
  const now = new Date();
  const ts = formatTimestamp(now);
  const slug = sanitizeSlug(title);
  const baseOut = archiveRoot
    || (cwd && fs.existsSync(cwd) ? path.join(cwd, "双子星外包成果") : path.join(os.homedir(), ".dsh", "web-gemini-archive"));
  const taskDir = path.join(baseOut, `${ts}_${slug}`);
  fs.mkdirSync(taskDir, { recursive: true });

  const candidates = [];
  const directFiles = [];
  const skipped = [];
  const seen = new Set();

  const handleFile = (filePath, isExplicitSingleFile) => {
    let real;
    try {
      real = fs.realpathSync(filePath);
    } catch {
      real = path.resolve(filePath);
    }
    if (seen.has(real)) return;
    seen.add(real);

    const base = path.basename(real);
    if (isSensitiveFilename(base)) {
      skipped.push({ path: real, reason: "敏感文件名自动拦截" });
      return;
    }
    if (!isExplicitSingleFile && SKIP_LOCK_FILES.has(base.toLowerCase())) {
      skipped.push({ path: real, reason: "跳过锁文件" });
      return;
    }
    let st;
    try {
      st = fs.statSync(real);
    } catch {
      return;
    }
    if (!st.isFile()) return;

    const ext = path.extname(real).toLowerCase();
    if (ext === ".docx") {
      if (st.size <= 12 * 1024 * 1024) {
        candidates.push({ path: real, size: st.size, kind: "docx" });
      } else {
        skipped.push({ path: real, reason: "Word 文档超过 12 MB 已跳过" });
      }
      return;
    }
    if (isExplicitSingleFile && DIRECT_FILE_EXTS.has(ext)) {
      if (directFiles.length < 6) {
        directFiles.push(real);
      } else {
        skipped.push({ path: real, reason: "直传附件超过 6 个上限" });
      }
      return;
    }
    if (looksLikeTextFile(real)) {
      if (isSnapshotHtmlFile(real, st.size)) {
        candidates.push({ path: real, size: st.size, kind: "html-snapshot" });
        return;
      }
      if (st.size > maxSingleFileBytes) {
        skipped.push({ path: real, reason: `单文件超过 ${Math.round(maxSingleFileBytes / 1024)} KB 已跳过` });
        return;
      }
      candidates.push({ path: real, size: st.size, kind: "text" });
    } else if (isExplicitSingleFile) {
      skipped.push({ path: real, reason: "非文本且非支持直传格式" });
    }
  };

  for (const rawTarget of targets) {
    if (!rawTarget || !fs.existsSync(rawTarget)) continue;
    let st;
    try {
      st = fs.statSync(rawTarget);
    } catch {
      continue;
    }
    if (st.isFile()) {
      handleFile(rawTarget, true);
    } else if (st.isDirectory()) {
      const walk = (dir, depth) => {
        if (depth > 6) return;
        let entries;
        try {
          entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
          return;
        }
        entries.sort((a, b) => a.name.localeCompare(b.name));
        for (const ent of entries) {
          if (ent.isDirectory()) {
            if (SKIP_DIRS.has(ent.name) || ent.name.startsWith(".")) continue;
            walk(path.join(dir, ent.name), depth + 1);
          } else if (ent.isFile()) {
            if (ent.name.startsWith(".") && !ent.name.endsWith(".md")) {
              if (isSensitiveFilename(ent.name)) {
                skipped.push({ path: path.join(dir, ent.name), reason: "敏感文件名自动拦截" });
              }
              continue;
            }
            handleFile(path.join(dir, ent.name), false);
          }
        }
      };
      walk(rawTarget, 0);
    }
  }

  // Deduplicate twin .docx copies (e.g. marked-up review vs clean final) and root .md/.docx pairs
  const relOf = (fp) => (cwd ? path.relative(cwd, fp) || path.basename(fp) : fp);
  const rootMdStems = new Set(
    candidates
      .filter((c) => c.kind === "text" && path.extname(c.path).toLowerCase() === ".md" && !relOf(c.path).includes(path.sep))
      .map((c) => path.basename(c.path, ".md"))
  );
  const cleanDocxNames = new Set(
    candidates
      .filter((c) => c.kind === "docx" && /(正式|干净|成品|最终|定稿|备案)/.test(relOf(c.path)))
      .map((c) => path.basename(c.path))
  );

  const filteredCandidates = [];
  for (const c of candidates) {
    const rel = relOf(c.path);
    const base = path.basename(c.path);
    if (c.kind === "docx") {
      if (!rel.includes(path.sep) && rootMdStems.has(path.basename(base, ".docx"))) {
        skipped.push({ path: c.path, reason: "已有同名 Markdown 版本，跳过重复 Word" });
        continue;
      }
      if (/(标红|审阅版|草稿)/.test(rel) && cleanDocxNames.has(base)) {
        skipped.push({ path: c.path, reason: "已有正式干净版，跳过重复标红副本" });
        continue;
      }
    }
    filteredCandidates.push(c);
  }

  filteredCandidates.sort((a, b) => {
    const score = (item) => {
      const rel = relOf(item.path);
      const lower = rel.toLowerCase();
      const isRoot = !rel.includes(path.sep);
      if (item.kind === "html-snapshot") return 8;
      if (/^readme\.md$/i.test(path.basename(rel))) return 0;
      if (isRoot && lower.endsWith(".md")) return 1;
      if (/^package\.json$|^pubspec\.yaml$|^pyproject\.toml$/i.test(path.basename(rel))) return 2;
      if (item.kind === "docx" && /(正式|干净|成品|最终|定稿|备案)/.test(rel)) return 3;
      if (lower.startsWith("docs/") || lower.startsWith("shared/") || lower.startsWith("src/") || lower.startsWith("server/") || lower.startsWith("web/")) return 4;
      if (item.kind === "docx" && !/(引用|法规|参考|原文)/.test(rel)) return 5;
      if (item.kind === "text") return 6;
      return 7;
    };
    const sa = score(a);
    const sb = score(b);
    if (sa !== sb) return sa - sb;
    return a.path.localeCompare(b.path);
  });

  let bundlePath = null;
  let redactedCount = 0;
  const includedFiles = [];
  let includedDocxCount = 0;
  let includedHtmlSnapshotCount = 0;
  const truncatedFiles = [];

  if (filteredCandidates.length > 0) {
    const headerLines = [
      `# 项目脱敏参考材料包：${title}`,
      `- 工作目录：\`${cwd || "(未指定)"}\``,
      `- 打包时间：${now.toLocaleString("zh-CN", { hour12: false })}`,
      `- 候选文件数：${filteredCandidates.length}`,
      "",
      "## 目录索引",
      ...filteredCandidates.map((f, idx) => `${idx + 1}. \`${relOf(f.path)}\`${f.kind === "docx" ? "（Word 正文提取）" : f.kind === "html-snapshot" ? "（网页正文精简）" : ""}`),
      ""
    ];
    let usedBytes = Buffer.byteLength(headerLines.join("\n"), "utf8");
    const parts = [...headerLines];

    for (let i = 0; i < filteredCandidates.length; i++) {
      const f = filteredCandidates[i];
      const rel = relOf(f.path);
      let rawText = "";
      try {
        if (f.kind === "docx") {
          rawText = extractDocxText(f.path);
          if (!rawText) {
            skipped.push({ path: f.path, reason: "Word 正文为空或无法提取" });
            continue;
          }
        } else if (f.kind === "html-snapshot") {
          const rawHtml = fs.readFileSync(f.path, "utf8");
          rawText = stripHtmlToCleanText(rawHtml, 4000);
          if (!rawText) continue;
        } else {
          rawText = fs.readFileSync(f.path, "utf8");
        }
      } catch (err) {
        skipped.push({ path: f.path, reason: `读取失败：${String(err)}` });
        continue;
      }
      const { text: cleanText, count } = redactSecrets(rawText);
      redactedCount += count;
      const ext = f.kind === "docx" || f.kind === "html-snapshot"
        ? "text"
        : (path.extname(f.path).replace(/^\./, "") || "text");
      const block = `\n---\n## 文件 ${i + 1}：\`${rel}\`\n\n\`\`\`${ext}\n${cleanText}\n\`\`\`\n`;
      const blockBytes = Buffer.byteLength(block, "utf8");
      if (usedBytes + blockBytes > maxBytes) {
        truncatedFiles.push(rel);
        continue;
      }
      parts.push(block);
      usedBytes += blockBytes;
      includedFiles.push(rel);
      if (f.kind === "docx") includedDocxCount += 1;
      if (f.kind === "html-snapshot") includedHtmlSnapshotCount += 1;
    }

    bundlePath = path.join(taskDir, "01_项目脱敏材料包.md");
    fs.writeFileSync(bundlePath, parts.join("\n"), "utf8");
  }

  const uploadFiles = [];
  if (bundlePath) uploadFiles.push(bundlePath);
  for (const df of directFiles) uploadFiles.push(df);

  return {
    taskDir,
    bundlePath,
    uploadFiles,
    resultFile: path.join(taskDir, "03_双子星成品.md"),
    stats: {
      includedCount: includedFiles.length,
      includedDocxCount,
      includedHtmlSnapshotCount,
      includedTopFiles: includedFiles.slice(0, 6),
      directCount: directFiles.length,
      skippedCount: skipped.length,
      truncatedCount: truncatedFiles.length,
      redactedCount,
      bundleBytes: bundlePath && fs.existsSync(bundlePath) ? fs.statSync(bundlePath).size : 0
    }
  };
}

export function archiveWebGeminiResult({
  resultFile,
  cwd,
  title,
  promptText,
  body,
  actualModel,
  actualThinking,
  webSearch,
  keepHistory,
  url,
  elapsedSec,
  packStats
}) {
  try {
    let targetPath = resultFile;
    if (!targetPath) {
      const baseOut = cwd && fs.existsSync(cwd)
        ? path.join(cwd, "双子星外包成果")
        : path.join(os.homedir(), ".dsh", "web-gemini-archive");
      const dir = path.join(baseOut, `${formatTimestamp()}_${sanitizeSlug(title || promptText)}`);
      fs.mkdirSync(dir, { recursive: true });
      targetPath = path.join(dir, "03_双子星成品.md");
    } else {
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    }
    const meta = [
      `# Gemini 网页免费池直通成品`,
      "",
      `- 实际网页模型：${actualModel || "未知"}`,
      ...(actualThinking ? [`- 思考强度：${actualThinking}`] : []),
      `- 谷歌联网搜索：${webSearch ? "开启" : "关闭"}`,
      `- 网页会话记录：${keepHistory ? "保留历史" : "无痕临时对话"}`,
      `- 执行耗时：${elapsedSec} 秒（反重力额度消耗：0）`,
      `- 完成时间：${new Date().toLocaleString("zh-CN", { hour12: false })}`,
      ...(url ? [`- 网页链接：${url}`] : []),
      ...(packStats ? [`- 随附脱敏材料：${packStats.includedCount} 个文本/源码文件（脱敏打码 ${packStats.redactedCount} 处）`] : []),
      "",
      "---",
      "",
      body,
      ""
    ];
    fs.writeFileSync(targetPath, meta.join("\n"), "utf8");
    return targetPath;
  } catch {
    return "";
  }
}

export function parseMcpResponseBody(rawText, contentType = "") {
  const trimmed = String(rawText || "").trim();
  if (!trimmed) return null;
  if (!contentType.includes("text/event-stream") && (trimmed.startsWith("{") || trimmed.startsWith("["))) {
    try {
      return JSON.parse(trimmed);
    } catch {
      // Fall through to SSE parser
    }
  }
  const lines = trimmed.split(/\r?\n/);
  const payloads = [];
  let dataBuf = [];
  const flush = () => {
    if (dataBuf.length === 0) return;
    const joined = dataBuf.join("\n").trim();
    dataBuf = [];
    if (!joined) return;
    try {
      payloads.push(JSON.parse(joined));
    } catch {
      // ignore non-json heartbeat
    }
  };
  for (const line of lines) {
    if (line.startsWith("data:")) {
      dataBuf.push(line.slice(5).trimStart());
    } else if (line.trim() === "") {
      flush();
    }
  }
  flush();
  if (payloads.length === 0) return null;
  for (let i = payloads.length - 1; i >= 0; i--) {
    if (payloads[i] && (payloads[i].result !== undefined || payloads[i].error !== undefined)) {
      return payloads[i];
    }
  }
  return payloads[payloads.length - 1];
}

export function extractMarkedJsonFromRunResult(toolResult) {
  const texts = [];
  if (Array.isArray(toolResult?.content)) {
    for (const item of toolResult.content) {
      if (item && typeof item.text === "string") texts.push(item.text);
    }
  } else if (typeof toolResult === "string") {
    texts.push(toolResult);
  }
  const joined = texts.join("\n");
  const start = joined.indexOf(RESULT_BEGIN);
  if (start !== -1) {
    const end = joined.indexOf(RESULT_END, start + RESULT_BEGIN.length);
    if (end !== -1) {
      const rawJson = joined.slice(start + RESULT_BEGIN.length, end);
      try {
        return { parsed: JSON.parse(rawJson), rawText: joined };
      } catch {
        // Sometimes run wraps string returns with JSON escaping (e.g. \"...\")
        try {
          const unescaped = JSON.parse(`"${rawJson.replace(/^"|"$/g, "")}"`);
          return { parsed: JSON.parse(unescaped), rawText: joined };
        } catch {}
      }
    }
  }
  if (toolResult?.structuredContent && typeof toolResult.structuredContent === "object") {
    return { parsed: toolResult.structuredContent, rawText: joined };
  }
  return { parsed: null, rawText: joined };
}

export class BrowserOsMcpClient {
  constructor({ serverUrl = DEFAULT_MCP_URL, fetchImpl = globalThis.fetch } = {}) {
    this.serverUrl = serverUrl || DEFAULT_MCP_URL;
    this.fetchImpl = fetchImpl;
    this.sessionId = "";
    this.reqId = 0;
  }

  async _postJsonRpc(payload, { signal, timeoutMs = 60_000, expectResponse = true } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error(`BrowserOS MCP 请求超时 (${timeoutMs}ms)`)), timeoutMs);
    const onOuterAbort = () => controller.abort(signal?.reason ?? new Error("aborted"));
    if (signal) {
      if (signal.aborted) {
        clearTimeout(timer);
        throw signal.reason ?? new Error("aborted");
      }
      signal.addEventListener("abort", onOuterAbort, { once: true });
    }
    try {
      const headers = {
        "content-type": "application/json",
        accept: "application/json, text/event-stream"
      };
      if (this.sessionId) {
        headers["mcp-session-id"] = this.sessionId;
      }
      const res = await this.fetchImpl(this.serverUrl, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        signal: controller.signal
      });
      const returnedSid = res.headers?.get?.("mcp-session-id");
      if (returnedSid) this.sessionId = returnedSid;
      const contentType = String(res.headers?.get?.("content-type") || "");
      const rawText = await res.text();
      if (!res.ok) {
        const err = new Error(`BrowserOS MCP HTTP ${res.status}: ${rawText.slice(0, 240)}`);
        err.status = res.status;
        throw err;
      }
      if (!expectResponse || res.status === 202 || res.status === 204) {
        return null;
      }
      const parsed = parseMcpResponseBody(rawText, contentType);
      if (parsed?.error) {
        throw new Error(`BrowserOS MCP 错误: ${parsed.error.message || JSON.stringify(parsed.error)}`);
      }
      return parsed?.result ?? null;
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener("abort", onOuterAbort);
    }
  }

  async initialize({ signal } = {}) {
    this.sessionId = "";
    const result = await this._postJsonRpc(
      {
        jsonrpc: "2.0",
        id: ++this.reqId,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "dsh-web-gemini", version: "0.6.0" }
        }
      },
      { signal, timeoutMs: 10_000 }
    );
    try {
      await this._postJsonRpc(
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { signal, timeoutMs: 5_000, expectResponse: false }
      );
    } catch {
      // Non-fatal if server ignores initialized notification
    }
    return result;
  }

  async callTool(name, args = {}, { signal, timeoutMs = 65_000 } = {}) {
    if (!this.sessionId) {
      await this.initialize({ signal });
    }
    const invoke = () =>
      this._postJsonRpc(
        {
          jsonrpc: "2.0",
          id: ++this.reqId,
          method: "tools/call",
          params: { name, arguments: args }
        },
        { signal, timeoutMs }
      );

    try {
      const res = await invoke();
      if (res?.isError) {
        const text = Array.isArray(res.content) ? res.content.map((c) => c?.text || "").join("\n") : JSON.stringify(res);
        throw new Error(text || `BrowserOS 工具 ${name} 执行失败`);
      }
      return res;
    } catch (err) {
      if (err?.status === 404) {
        await this.initialize({ signal });
        const retryRes = await invoke();
        if (retryRes?.isError) {
          const text = Array.isArray(retryRes.content) ? retryRes.content.map((c) => c?.text || "").join("\n") : JSON.stringify(retryRes);
          throw new Error(text || `BrowserOS 工具 ${name} 执行失败`);
        }
        return retryRes;
      }
      throw err;
    }
  }

  async runScript(code, { timeout = 55_000, maxChars = 140_000, signal } = {}) {
    const res = await this.callTool(
      "run",
      { code, timeout, maxChars },
      { signal, timeoutMs: timeout + 15_000 }
    );
    const { parsed, rawText } = extractMarkedJsonFromRunResult(res);
    if (parsed) return parsed;
    // Check if BrowserOS offloaded large output via output.id -> read_output
    const outIdMatch = rawText.match(/"id"\s*:\s*"([a-zA-Z0-9_-]{8,})"/) || rawText.match(/outputId[=:\s"]+([a-zA-Z0-9_-]{8,})/);
    if (outIdMatch) {
      const fullText = await this.readFullOutput(outIdMatch[1], { signal });
      const recovered = extractMarkedJsonFromRunResult(fullText);
      if (recovered.parsed) return recovered.parsed;
    }
    throw new Error(`无法解析网页脚本返回结果：${rawText.slice(0, 320)}`);
  }

  async readFullOutput(outputId, { signal } = {}) {
    let acc = "";
    let offset = 0;
    for (let i = 0; i < 12; i++) {
      const res = await this.callTool(
        "read_output",
        { outputId, part: "return", offset },
        { signal, timeoutMs: 15_000 }
      );
      const chunk = Array.isArray(res?.content) ? res.content.map((c) => c?.text || "").join("") : "";
      if (!chunk) break;
      acc += chunk;
      const nextMatch = chunk.match(/nextOffset[=:\s"]+([0-9]+)/);
      if (!nextMatch) break;
      const next = Number(nextMatch[1]);
      if (!Number.isFinite(next) || next <= offset) break;
      offset = next;
    }
    return acc;
  }
}

export function buildSetupAndSendRunCode(cfg) {
  const cfgJson = JSON.stringify({
    model: cfg.model || "neon",
    thinking: cfg.thinking || "medium",
    webSearch: Boolean(cfg.webSearch),
    keepHistory: Boolean(cfg.keepHistory),
    uploadFiles: Array.isArray(cfg.uploadFiles) ? cfg.uploadFiles : [],
    promptText: String(cfg.promptText || ""),
    resultBegin: RESULT_BEGIN,
    resultEnd: RESULT_END
  });

  const scriptBody = function (CFG) {
    return (async () => {
      const pack = (obj) => CFG.resultBegin + JSON.stringify(obj) + CFG.resultEnd;

      function findRef(snapText, predicates) {
        const lines = String(snapText || "").split("\n");
        for (const pred of predicates) {
          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line.includes("[ref=e")) continue;
            if (!pred(line)) continue;
            const m = line.match(/\[ref=(e\d+)\]/);
            if (m) return { ref: m[1], line };
          }
        }
        return null;
      }

      const hasAll = (...parts) => (line) => {
        const lower = line.toLowerCase();
        return parts.every((p) => lower.includes(String(p).toLowerCase()));
      };
      const isRoleWith = (role, ...parts) => (line) => {
        const lower = line.toLowerCase();
        return lower.includes("- " + role.toLowerCase()) && parts.every((p) => lower.includes(String(p).toLowerCase()));
      };
      const isExactButton = (label) => (line) => line.includes('- button "' + label + '"');

      const page = await browser.open("https://gemini.google.com/app");
      const info0 = await page.info();
      if (/accounts\.google\.com|signin|ServiceLogin/i.test(String(info0?.url || ""))) {
        return pack({
          ok: false,
          blocked: true,
          reason: "Google 账号未登录或登录已过期，请在 BrowserOS neo 中完成登录后重试。",
          pageId: page.id,
          url: info0?.url || ""
        });
      }

      const ready = await page.waitForSelector('button[aria-label*="模式选择器"], button[aria-label*="上传和工具"], button[aria-label*="Upload"]', { timeout: 20000 });
      await page.waitForTime(700);
      let snap = await page.snapshot({ mode: "interactive" });
      if (!ready?.matched && !findRef(snap.text, [isRoleWith("textbox", "Gemini"), isRoleWith("textbox")])) {
        return pack({
          ok: false,
          blocked: true,
          reason: "网页双子星界面未就绪（可能需要登录或遇到人机校验），已保留后台标签页供你查看。",
          pageId: page.id,
          url: snap.url || info0?.url || ""
        });
      }

      const notes = [];

      // 1. Temporary chat when keepHistory is false
      if (!CFG.keepHistory) {
        const tempBtn = findRef(snap.text, [
          isExactButton("开启临时对话"),
          isRoleWith("button", "开启临时对话"),
          isRoleWith("button", "Temporary chat")
        ]);
        if (tempBtn) {
          await page.click(tempBtn.ref);
          await page.waitForText("关闭临时对话", { timeout: 6000 });
          await page.waitForTime(500);
          snap = await page.snapshot({ mode: "interactive" });
          notes.push("临时对话已开启");
        }
      }

      // 2. Select model & thinking level (verified roles: menuitemradio / menuitem)
      const MODEL_MATCHERS = {
        carbon: [isRoleWith("menuitemradio", "4 Carbon"), isRoleWith("menuitemradio", "Carbon"), isRoleWith("menuitem", "4 Carbon")],
        neon: [isRoleWith("menuitemradio", "4 Neon"), isRoleWith("menuitemradio", "Neon"), isRoleWith("menuitem", "4 Neon")],
        hydrogen: [isRoleWith("menuitemradio", "4 Hydrogen"), isRoleWith("menuitemradio", "Hydrogen"), isRoleWith("menuitem", "4 Hydrogen")],
        auto: [isRoleWith("menuitemradio", "自动"), isRoleWith("menuitemradio", "Auto")]
      };
      const THINK_MATCHERS = {
        low: [isRoleWith("menuitemradio", "快速", "高效"), isRoleWith("menuitemradio", "低"), isRoleWith("menuitemradio", "Low")],
        medium: [isRoleWith("menuitemradio", "深度适中"), isRoleWith("menuitemradio", "中"), isRoleWith("menuitemradio", "Medium")],
        high: [isRoleWith("menuitemradio", "超级详尽"), isRoleWith("menuitemradio", "高"), isRoleWith("menuitemradio", "High")]
      };
      const PICKER_MATCHERS = [
        isRoleWith("button", "打开模式选择器"),
        isRoleWith("button", "模式选择器"),
        isRoleWith("button", "mode picker"),
        isRoleWith("button", "Switch model")
      ];

      if (CFG.model) {
        let picker = findRef(snap.text, PICKER_MATCHERS);
        if (picker) {
          await page.click(picker.ref);
          await page.waitForTime(500);
          snap = await page.snapshot({ mode: "interactive" });
          const targetModel = findRef(snap.text, MODEL_MATCHERS[CFG.model] || [isRoleWith("menuitemradio", CFG.model)]);
          if (targetModel) {
            await page.click(targetModel.ref);
            await page.waitForTime(550);
            snap = await page.snapshot({ mode: "interactive" });
            notes.push("已切模型:" + targetModel.line);
          } else {
            notes.push("未找到模型菜单项:" + CFG.model);
          }

          if (CFG.model !== "auto") {
            let thinkEntry = findRef(snap.text, [
              isRoleWith("menuitem", "思考等级"),
              isRoleWith("menuitem", "Thinking")
            ]);
            if (!thinkEntry) {
              picker = findRef(snap.text, PICKER_MATCHERS);
              if (picker) {
                await page.click(picker.ref);
                await page.waitForTime(500);
                snap = await page.snapshot({ mode: "interactive" });
                thinkEntry = findRef(snap.text, [
                  isRoleWith("menuitem", "思考等级"),
                  isRoleWith("menuitem", "Thinking")
                ]);
              }
            }
            if (thinkEntry) {
              await page.click(thinkEntry.ref);
              await page.waitForTime(500);
              snap = await page.snapshot({ mode: "interactive" });
              const targetThink = findRef(snap.text, THINK_MATCHERS[CFG.thinking] || THINK_MATCHERS.medium);
              if (targetThink) {
                await page.click(targetThink.ref);
                await page.waitForTime(500);
                notes.push("已切思考:" + targetThink.line);
              }
            }
          }
          await page.press("Escape");
          await page.waitForTime(300);
          snap = await page.snapshot({ mode: "interactive" });
        }
      }

      const verifiedPicker = findRef(snap.text, PICKER_MATCHERS);
      const actualPickerLine = verifiedPicker ? verifiedPicker.line : "";

      // 3. Toggle Google Search if requested
      if (CFG.webSearch) {
        const toolsBtn = findRef(snap.text, [
          isExactButton("上传和工具"),
          isRoleWith("button", "上传和工具"),
          isRoleWith("button", "Upload and tools"),
          isRoleWith("button", "Tools")
        ]);
        if (toolsBtn) {
          await page.click(toolsBtn.ref);
          await page.waitForTime(450);
          snap = await page.snapshot({ mode: "interactive" });
          const searchItem = findRef(snap.text, [
            isRoleWith("menuitemcheckbox", "Google"),
            hasAll("在 Google 上搜索"),
            hasAll("Google Search")
          ]);
          if (searchItem && !/\[checked\]|checked|选中/i.test(searchItem.line)) {
            await page.click(searchItem.ref);
            await page.waitForTime(350);
            notes.push("已开启联网搜索");
          }
          await page.press("Escape");
          await page.waitForTime(250);
          snap = await page.snapshot({ mode: "interactive" });
        }
      }

      // 4. Silent file upload via CDP
      const uploadedNames = [];
      if (Array.isArray(CFG.uploadFiles) && CFG.uploadFiles.length > 0) {
        const imgExts = /\.(png|jpe?g|webp|gif)$/i;
        const docFiles = CFG.uploadFiles.filter((f) => !imgExts.test(f));
        const imgFiles = CFG.uploadFiles.filter((f) => imgExts.test(f));

        const uploadBatch = async (files, selectors) => {
          if (!files.length) return;
          const doc = await page.cdp("DOM.getDocument", JSON.stringify({ depth: -1, pierce: true }));
          const rootNodeId = doc?.root?.nodeId;
          if (!rootNodeId) throw new Error("DOM.getDocument 未返回 rootNodeId");
          let targetNodeId = 0;
          for (const sel of selectors) {
            const q = await page.cdp("DOM.querySelector", JSON.stringify({ nodeId: rootNodeId, selector: sel }));
            if (q && q.nodeId) {
              targetNodeId = q.nodeId;
              break;
            }
          }
          if (!targetNodeId) {
            const tb = findRef(snap.text, [isExactButton("上传和工具"), isRoleWith("button", "上传"), isRoleWith("button", "Upload")]);
            if (tb) {
              await page.click(tb.ref);
              await page.waitForTime(350);
              await page.press("Escape");
              await page.waitForTime(200);
              const doc2 = await page.cdp("DOM.getDocument", JSON.stringify({ depth: -1, pierce: true }));
              for (const sel of selectors) {
                const q2 = await page.cdp("DOM.querySelector", JSON.stringify({ nodeId: doc2?.root?.nodeId || 0, selector: sel }));
                if (q2 && q2.nodeId) {
                  targetNodeId = q2.nodeId;
                  break;
                }
              }
            }
          }
          if (!targetNodeId) throw new Error("未找到网页版隐藏文件上传控件");
          await page.cdp("DOM.setFileInputFiles", JSON.stringify({ nodeId: targetNodeId, files }));
          const firstBase = files[0].split("/").pop();
          if (firstBase) {
            await page.waitForText(firstBase.replace(/\.[^.]+$/, "").slice(0, 16), { timeout: 12000 });
          } else {
            await page.waitForTime(1500);
          }
          for (const f of files) uploadedNames.push(f.split("/").pop() || f);
        };

        if (docFiles.length) {
          await uploadBatch(docFiles, ['input[type="file"][accept*=".md"]', 'input[type="file"][accept*="text"]', 'input[type="file"]']);
        }
        if (imgFiles.length) {
          await uploadBatch(imgFiles, ['input[type="file"][accept*="image"]', 'input[type="file"]']);
        }
        // Wait for Gemini background upload spinner to finish before clicking Send
        for (let w = 0; w < 15; w++) {
          const upRes = await page.evaluateInPage(() => {
            const busy = document.querySelector('mat-progress-spinner, [role="progressbar"], .file-upload-spinner, .uploading');
            return Boolean(busy && busy.offsetParent !== null);
          });
          if (!upRes?.value) break;
          await page.waitForTime(500);
        }
        await page.waitForTime(1200);
        snap = await page.snapshot({ mode: "interactive" });
      }

      // 5. Focus textbox, insertText safely, click Send
      const baselineRes = await page.evaluateInPage(() => document.querySelectorAll("message-content, model-response").length);
      const baselineCount = Number(baselineRes?.value ?? 0);

      const inputRef = findRef(snap.text, [
        isRoleWith("textbox", "为 Gemini 输入提示"),
        isRoleWith("textbox", "Enter a prompt"),
        isRoleWith("textbox")
      ]);
      if (!inputRef) {
        return pack({ ok: false, blocked: true, reason: "未找到 Gemini 主输入框，已保留页面供检查。", pageId: page.id, url: snap.url || "" });
      }
      await page.click(inputRef.ref);
      await page.waitForTime(150);
      await page.insertText(CFG.promptText);
      await page.waitForTime(500);
      snap = await page.snapshot({ mode: "interactive" });

      const sendBtn = findRef(snap.text, [
        isExactButton("发送"),
        isExactButton("Send message"),
        isExactButton("Send"),
        isRoleWith("button", "发送"),
        isRoleWith("button", "Send")
      ]);
      if (!sendBtn) {
        return pack({ ok: false, blocked: true, reason: "提示词已写入但未找到发送按钮，已保留页面供检查。", pageId: page.id, url: snap.url || "" });
      }
      await page.click(sendBtn.ref);
      await page.waitForTime(1500);

      return pack({
        ok: true,
        pageId: page.id,
        baselineCount,
        actualPickerLine,
        uploadedNames,
        notes
      });
    })();
  };

  return `return (${scriptBody.toString()})(${cfgJson});`;
}

export function buildPollAndExtractRunCode({ pageId, baselineCount = 0, maxWaitMs = 42_000 }) {
  const argJson = JSON.stringify({
    pageId: Number(pageId),
    baselineCount: Number(baselineCount),
    maxWaitMs: Number(maxWaitMs),
    resultBegin: RESULT_BEGIN,
    resultEnd: RESULT_END
  });

  const scriptBody = function (ARG) {
    return (async () => {
      const pack = (obj) => ARG.resultBegin + JSON.stringify(obj) + ARG.resultEnd;
      const page = browser.page(ARG.pageId);
      const startAt = Date.now();
      let lastText = "";
      let stableHits = 0;

      const readState = async () => {
        const res = await page.evaluateInPage((baseCount) => {
          const url = location.href || "";
          if (/accounts\.google\.com|signin/i.test(url)) {
            return { blocked: true, reason: "页面已跳转至登录页，请先登录 Google 账号。", url };
          }
          const bodyText = document.body ? document.body.innerText || "" : "";
          if (/verify you are human|unusual traffic|captcha|人机身份验证/i.test(bodyText) && !document.querySelector("message-content")) {
            return { blocked: true, reason: "检测到网页安全验证/人机校验，请在 BrowserOS neo 后台标签页手动确认。", url };
          }

          const stopBtn = document.querySelector('button[aria-label*="停止"], button[aria-label*="Stop"]');
          const isStopVisible = Boolean(stopBtn && stopBtn.offsetParent !== null && !stopBtn.disabled);

          const nodes = Array.from(document.querySelectorAll("message-content"));
          const lastNode = nodes.length > 0 ? nodes[nodes.length - 1] : null;
          const panel = lastNode ? (lastNode.querySelector(".markdown-main-panel") || lastNode) : null;

          const toCleanMarkdown = (root) => {
            if (!root) return "";
            const SKIP_SELECTOR = "button, mat-icon, .code-block-decoration, .buttons, source-footnote, sources-carousel-inline, .attachment-chip, .citation-chip, sup.citation, [aria-hidden='true']";
            const walk = (node) => {
              if (!node) return "";
              if (node.nodeType === 3) {
                return node.nodeValue || "";
              }
              if (node.nodeType !== 1) return "";
              if (node.matches && node.matches(".katex, .math-inline, .math-block")) {
                const ann = node.querySelector("annotation");
                const tex = ann ? (ann.textContent || "").trim() : "";
                if (tex) return "`" + tex.replace(/\\text\{([^}]*)\}/g, "$1").replace(/\\circ/g, "°").replace(/\\approx/g, "≈").replace(/\\sim/g, "~") + "`";
                return (node.textContent || "").trim();
              }
              if (node.matches && node.matches(SKIP_SELECTOR) && !node.closest("pre")) return "";
              const tag = node.tagName.toLowerCase();
              if (tag === "br") return "\n";
              if (tag === "hr") return "\n\n---\n\n";
              if (tag === "pre") {
                const codeEl = node.querySelector("code");
                const cls = (codeEl && codeEl.className) || "";
                const langMatch = cls.match(/language-([a-zA-Z0-9_+-]+)/);
                const lang = langMatch ? langMatch[1] : "";
                const codeText = (codeEl ? codeEl.textContent : node.textContent) || "";
                return "\n\n```" + lang + "\n" + codeText.replace(/\n$/, "") + "\n```\n\n";
              }
              if (tag === "code") {
                const t = (node.textContent || "").trim();
                return t ? "`" + t + "`" : "";
              }
              if (tag === "table") {
                const rows = Array.from(node.querySelectorAll("tr")).map((tr) =>
                  Array.from(tr.children).map((cell) => walk(cell).replace(/\s+/g, " ").trim())
                ).filter((r) => r.length > 0);
                if (rows.length === 0) return "";
                const cols = Math.max(...rows.map((r) => r.length));
                const norm = rows.map((r) => {
                  const padded = r.slice();
                  while (padded.length < cols) padded.push("");
                  return "| " + padded.join(" | ") + " |";
                });
                const sep = "| " + Array(cols).fill(":---").join(" | ") + " |";
                return "\n\n" + [norm[0], sep, ...norm.slice(1)].join("\n") + "\n\n";
              }
              let inner = "";
              for (const child of node.childNodes) inner += walk(child);
              if (/^h[1-6]$/.test(tag)) {
                const level = Math.min(6, Math.max(1, Number(tag[1]) || 2));
                const t = inner.trim();
                return t ? "\n\n" + "#".repeat(level) + " " + t + "\n\n" : "";
              }
              if (tag === "strong" || tag === "b") {
                const t = inner.trim();
                return t ? "**" + t + "**" : "";
              }
              if (tag === "em" || tag === "i") {
                const t = inner.trim();
                return t ? "*" + t + "*" : "";
              }
              if (tag === "li") {
                const t = inner.trim().replace(/\n{2,}/g, "\n  ");
                return t ? "\n- " + t : "";
              }
              if (tag === "ul" || tag === "ol") {
                return "\n" + inner.trim() + "\n\n";
              }
              if (tag === "p" || tag === "blockquote") {
                const t = inner.trim();
                if (!t) return "";
                return tag === "blockquote"
                  ? "\n\n> " + t.replace(/\n/g, "\n> ") + "\n\n"
                  : "\n\n" + t + "\n\n";
              }
              return inner;
            };
            return walk(root)
              .replace(/\r\n/g, "\n")
              .replace(/[ \t]+\n/g, "\n")
              .replace(/\n{3,}/g, "\n\n")
              .trim();
          };

          const text = toCleanMarkdown(panel);
          const hasNewResponse = nodes.length > baseCount || text.length > 0;
          const thinkingActive = Boolean(
            document.querySelector('[aria-label*="正在思考"], [aria-label*="Thinking"], mat-progress-bar, .thinking-indicator, mat-progress-spinner')
          );
          const tailBody = bodyText.slice(-300);
          const stuckSearching = /正在搜索网络|Searching the web/i.test(tailBody);
          const errorBanner = /(出了点问题|Something went wrong|无法生成|请稍后重试|网络错误)/i.test(tailBody);

          return {
            blocked: false,
            url,
            isGenerating: isStopVisible,
            thinkingActive,
            stuckSearching,
            errorBanner,
            responseCount: nodes.length,
            hasNewResponse,
            text
          };
        }, ARG.baselineCount);
        return res?.value ?? res ?? {};
      };

      let emptyIdleHits = 0;
      while (Date.now() - startAt < ARG.maxWaitMs) {
        const st = await readState();
        if (st.blocked) {
          return pack({ ok: false, blocked: true, reason: st.reason, pageId: ARG.pageId, url: st.url || "" });
        }
        const curText = String(st.text || "").trim();
        if (!st.isGenerating && st.hasNewResponse && curText.length > 0) {
          emptyIdleHits = 0;
          if (curText === lastText) {
            stableHits += 1;
            if (stableHits >= 2) {
              return pack({
                ok: true,
                done: true,
                pageId: ARG.pageId,
                url: st.url || "",
                text: curText
              });
            }
          } else {
            lastText = curText;
            stableHits = 1;
          }
        } else if (!st.isGenerating && curText.length === 0) {
          lastText = "";
          stableHits = 0;
          emptyIdleHits += 1;
          if (st.errorBanner || emptyIdleHits >= 12) {
            return pack({
              ok: true,
              done: false,
              stalledEmpty: true,
              stuckSearching: Boolean(st.stuckSearching),
              errorBanner: Boolean(st.errorBanner),
              pageId: ARG.pageId,
              url: st.url || "",
              partialLen: 0
            });
          }
        } else {
          emptyIdleHits = 0;
          lastText = curText;
          stableHits = 0;
        }
        await page.waitForTime(2000);
      }

      const finalSt = await readState();
      return pack({
        ok: true,
        done: false,
        stalledEmpty: Boolean(!finalSt.isGenerating && String(finalSt.text || "").trim().length === 0 && emptyIdleHits >= 8),
        stuckSearching: Boolean(finalSt.stuckSearching),
        pageId: ARG.pageId,
        url: finalSt.url || "",
        isGenerating: Boolean(finalSt.isGenerating),
        thinkingActive: Boolean(finalSt.thinkingActive),
        partialLen: String(finalSt.text || "").length
      });
    })();
  };

  return `return (${scriptBody.toString()})(${argJson});`;
}

export function buildReloadAndCheckRunCode(pageId) {
  return `
const pack = (obj) => "${RESULT_BEGIN}" + JSON.stringify(obj) + "${RESULT_END}";
try {
  const page = browser.page(${Number(pageId)});
  await page.reload();
  await page.waitForTime(3500);
  const info = await page.info();
  const check = await page.evaluateInPage(() => {
    const nodes = Array.from(document.querySelectorAll("message-content"));
    const last = nodes[nodes.length - 1];
    const panel = last ? (last.querySelector(".markdown-main-panel") || last) : null;
    const stopBtn = document.querySelector('button[aria-label*="停止"], button[aria-label*="Stop"]');
    return {
      url: location.href || "",
      hasStop: Boolean(stopBtn && stopBtn.offsetParent !== null && !stopBtn.disabled),
      textLen: panel ? (panel.innerText || "").trim().length : 0
    };
  });
  return pack({ ok: true, ...(check?.value ?? {}), url: check?.value?.url || info?.url || "" });
} catch (err) {
  return pack({ ok: false, error: String(err) });
}
`;
}

export function buildClosePageRunCode(pageId) {
  return `
const pack = (obj) => "${RESULT_BEGIN}" + JSON.stringify(obj) + "${RESULT_END}";
try {
  const page = browser.page(${Number(pageId)});
  await page.close();
  return pack({ ok: true, closed: true });
} catch (err) {
  return pack({ ok: true, closed: false, error: String(err) });
}
`;
}

export function cleanExtractedGeminiBody(rawText, uploadedNames = []) {
  let out = String(rawText || "").replace(/\r\n/g, "\n").trim();
  const chipNames = new Set(
    [
      "01_项目脱敏材料包.md",
      "01_投喂材料包.md",
      ...(Array.isArray(uploadedNames) ? uploadedNames : [])
    ]
      .map((n) => String(n || "").trim())
      .filter(Boolean)
  );
  const lines = out.split("\n").filter((line) => !chipNames.has(line.trim()));
  out = lines
    .join("\n")
    .replace(/\n[ \t]*([。；，！？])/g, "$1")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return out;
}

export async function fetchWebGeminiPage({
  pageId,
  cwd = "",
  resultFile = "",
  title = "补抓网页双子星成品",
  uploadedNames = [],
  closeTab = false,
  mcpConfigPath,
  serverUrl,
  clientFactory,
  signal
}) {
  const numId = Number(pageId);
  if (!Number.isFinite(numId) || numId <= 0) {
    throw new Error(`无效的网页标签页编号：${pageId}`);
  }
  const mcpUrl = serverUrl || resolveBrowserOsMcpUrl(mcpConfigPath);
  const client = typeof clientFactory === "function"
    ? clientFactory({ serverUrl: mcpUrl })
    : new BrowserOsMcpClient({ serverUrl: mcpUrl });
  await client.initialize({ signal });

  const pollRes = await client.runScript(
    buildPollAndExtractRunCode({ pageId: numId, baselineCount: 0, maxWaitMs: 5_000 }),
    { timeout: 20_000, maxChars: 145_000, signal }
  );
  if (pollRes?.blocked) {
    return { ok: false, blocked: true, reason: pollRes.reason || "页面受阻", pageId: numId, url: pollRes.url || "" };
  }
  if (!pollRes?.done || !pollRes.text) {
    return {
      ok: true,
      done: false,
      pageId: numId,
      url: pollRes?.url || "",
      isGenerating: Boolean(pollRes?.isGenerating),
      partialLen: Number(pollRes?.partialLen || 0)
    };
  }
  const body = cleanExtractedGeminiBody(pollRes.text, uploadedNames);
  if (closeTab) {
    try {
      await client.runScript(buildClosePageRunCode(numId), { timeout: 10_000, signal });
    } catch {}
  }
  const savedPath = archiveWebGeminiResult({
    resultFile,
    cwd,
    title,
    promptText: title,
    body,
    actualModel: "Gemini 网页免费池（后台补抓）",
    actualThinking: "",
    webSearch: false,
    keepHistory: !closeTab,
    url: pollRes.url || "",
    elapsedSec: 0,
    packStats: null
  });
  return {
    ok: true,
    done: true,
    pageId: numId,
    url: pollRes.url || "",
    body,
    resultFile: savedPath
  };
}

export function parseActualModelLabel(pickerLine, fallbackModelName, fallbackThinkingLabel) {
  const s = String(pickerLine || "");
  const m = s.match(/当前模式为[“"]([^”"]+)[”"]/) || s.match(/Current mode[:\s]+[“"]([^”"]+)[”"]/i);
  if (m && m[1]) return m[1].trim();
  return fallbackThinkingLabel ? `${fallbackModelName} · ${fallbackThinkingLabel}` : fallbackModelName;
}

/**
 * End-to-end direct Web Gemini execution generator.
 * Yields:
 *   { kind: "progress", text: string }
 *   { kind: "done", body, actualLabel, url, resultFile, elapsedSec, packStats }
 *   { kind: "blocked", reason, pageId, url }
 */
export async function* executeWebGeminiDirect({
  promptText,
  historyContext = "",
  cwd = "",
  state,
  imageFiles = [],
  mcpConfigPath,
  serverUrl,
  clientFactory,
  signal,
  maxPollRounds = 22,
  extraStreamingRounds = 4,
  pollWindowMs = 42_000,
  writeLog = () => {}
}) {
  const startedAt = Date.now();
  const modelName = state?.modelInfo?.name || state?.model || "4 Neon";
  const thinkingLabel = state?.model === "auto" ? "" : (state?.thinkingInfo?.label || state?.thinking || "中");
  const targetDesc = thinkingLabel ? `${modelName} · 思考 ${thinkingLabel}` : modelName;

  yield {
    kind: "progress",
    text: `🌐 已切换直通「Gemini 网页免费池（${targetDesc}${state?.webSearch ? " · 联网" : ""}）」，彻底绕开反重力，不消耗 AGY 额度。\n`
  };

  // Step 1: Optional project material packing + redaction
  const attachDecision = shouldAttachProjectContext(promptText, state?.attachProject, cwd);
  const uploadFiles = [];
  let packResult = null;

  if (attachDecision.attach) {
    yield {
      kind: "progress",
      text: `📦 ${attachDecision.reason}，正在本地脱敏打包源码与文档（自动跳过 .git / node_modules 与密钥文件）…\n`
    };
    packResult = packProjectMaterials({
      targets: attachDecision.targets,
      cwd,
      title: path.basename(cwd || "项目分析")
    });
    for (const f of packResult.uploadFiles) uploadFiles.push(f);
    const sizeKb = Math.max(1, Math.round((packResult.stats.bundleBytes || 0) / 1024));
    const topPreview = (packResult.stats.includedTopFiles || []).slice(0, 4).map((f) => path.basename(f)).join("、");
    yield {
      kind: "progress",
      text: `📦 打包完成：共收录 ${packResult.stats.includedCount} 份核心文件（约 ${sizeKb} KB` +
        (packResult.stats.includedDocxCount > 0 ? `，含 ${packResult.stats.includedDocxCount} 份 Word 正文` : "") +
        (packResult.stats.directCount > 0 ? ` + ${packResult.stats.directCount} 份原件` : "") +
        (packResult.stats.redactedCount > 0 ? `，已脱敏 ${packResult.stats.redactedCount} 处` : "") +
        (packResult.stats.truncatedCount > 0 ? `，超容略过 ${packResult.stats.truncatedCount} 份` : "") +
        `）${topPreview ? ` · 含：${topPreview}${packResult.stats.includedCount > 4 ? " 等" : ""}` : ""}。\n`
    };
  }

  for (const img of imageFiles) {
    if (img && fs.existsSync(img) && IMAGE_EXTS.has(path.extname(img).toLowerCase()) && !uploadFiles.includes(img)) {
      uploadFiles.push(img);
    }
  }

  const finalPromptParts = [];
  if (historyContext && historyContext.trim()) {
    finalPromptParts.push(`【前文对话背景（仅供参考，请重点回答下方的当前问题）】\n${historyContext.trim()}\n`);
  }
  finalPromptParts.push(String(promptText || "").trim());
  if (uploadFiles.length > 0) {
    const names = uploadFiles.map((f) => path.basename(f)).join("、");
    finalPromptParts.push(`\n（已随附上传本地脱敏文件：${names}，请直接基于随附文件内容作答）`);
  }
  const finalPrompt = finalPromptParts.join("\n").trim();

  // Step 2: Connect BrowserOS neo MCP
  const mcpUrl = serverUrl || resolveBrowserOsMcpUrl(mcpConfigPath);
  const client = typeof clientFactory === "function"
    ? clientFactory({ serverUrl: mcpUrl })
    : new BrowserOsMcpClient({ serverUrl: mcpUrl });

  yield { kind: "progress", text: `🔌 正在连接本机专属浏览器（BrowserOS neo · ${mcpUrl}）…\n` };
  try {
    await client.initialize({ signal });
    try {
      await client.callTool(
        "name_session",
        { name: "web-gemini", category: "research", summary: "DSH direct Web Gemini free pool execution" },
        { signal, timeoutMs: 8_000 }
      );
    } catch {
      // Optional session naming
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    writeLog("web-gemini MCP connect failed", msg);
    yield {
      kind: "blocked",
      reason: `无法连接本机专属浏览器 BrowserOS neo（${mcpUrl}）：${msg}。\n\n请先确认电脑上的 **BrowserOS neo** 已打开并处于在线状态，然后重试；本次未消耗任何反重力额度。`,
      pageId: null,
      url: ""
    };
    return;
  }

  // Step 3: Open Gemini in background, configure model/thinking/search/temp-chat, upload files & submit
  yield {
    kind: "progress",
    text: `🧭 正在后台打开 gemini.google.com（${state?.keepHistory ? "保留网页记录" : "无痕临时对话"}），配置 ${targetDesc}${uploadFiles.length > 0 ? ` 并静默上传 ${uploadFiles.length} 份附件` : ""}…\n`
  };

  let setupRes;
  try {
    setupRes = await client.runScript(
      buildSetupAndSendRunCode({
        model: state?.model || "neon",
        thinking: state?.thinking || "medium",
        webSearch: Boolean(state?.webSearch),
        keepHistory: Boolean(state?.keepHistory),
        uploadFiles,
        promptText: finalPrompt
      }),
      { timeout: 55_000, maxChars: 60_000, signal }
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    writeLog("web-gemini setup run failed", msg);
    yield {
      kind: "blocked",
      reason: `后台操作网页双子星失败：${msg}。本次未消耗反重力额度，可检查 BrowserOS neo 后重试。`,
      pageId: null,
      url: ""
    };
    return;
  }

  if (!setupRes?.ok || setupRes?.blocked) {
    writeLog("web-gemini setup blocked", setupRes);
    yield {
      kind: "blocked",
      reason: setupRes?.reason || "网页双子星未能提交请求，已保留后台标签页供排查。",
      pageId: setupRes?.pageId ?? null,
      url: setupRes?.url || ""
    };
    return;
  }

  const pageId = setupRes.pageId;
  const actualLabel = parseActualModelLabel(setupRes.actualPickerLine, modelName, thinkingLabel);
  writeLog("web-gemini submitted", {
    pageId,
    actualLabel,
    uploaded: setupRes.uploadedNames,
    notes: setupRes.notes
  });

  yield {
    kind: "progress",
    text: `🚀 已成功提交给网页双子星（实测生效：**${actualLabel}**${setupRes.uploadedNames?.length ? ` · 已挂载附件：${setupRes.uploadedNames.join("、")}` : ""}），正在等待网页端思考与输出…\n`
  };

  // Step 4: Poll in bounded chunks until generation completes
  let finalBody = "";
  let finalUrl = "";
  let done = false;

  let totalRounds = maxPollRounds;
  let extendedStreaming = false;
  try {
    for (let round = 1; round <= totalRounds; round++) {
      if (signal?.aborted) {
        throw signal.reason ?? new Error("aborted");
      }
      const pollRes = await client.runScript(
        buildPollAndExtractRunCode({
          pageId,
          baselineCount: setupRes.baselineCount ?? 0,
          maxWaitMs: pollWindowMs
        }),
        { timeout: Math.min(58_000, pollWindowMs + 14_000), maxChars: 145_000, signal }
      );
      if (pollRes?.blocked) {
        yield {
          kind: "blocked",
          reason: pollRes.reason || "网页端需要人工确认，已保留后台标签页。",
          pageId,
          url: pollRes.url || ""
        };
        return;
      }
      if (pollRes?.done && pollRes.text) {
        finalBody = cleanExtractedGeminiBody(pollRes.text, setupRes.uploadedNames);
        finalUrl = pollRes.url || "";
        done = true;
        break;
      }
      if (pollRes?.stalledEmpty) {
        yield {
          kind: "progress",
          text: `🔎 检测到网页端停止按钮已消失且正文为空（${pollRes.stuckSearching ? "停留在「正在搜索网络」" : "可能发生静默断流"}），正在刷新核验一次…\n`
        };
        let reloadCheck = null;
        try {
          reloadCheck = await client.runScript(buildReloadAndCheckRunCode(pageId), { timeout: 20_000, signal });
        } catch {}
        if (reloadCheck?.ok && (reloadCheck.textLen > 0 || reloadCheck.hasStop)) {
          yield { kind: "progress", text: `✅ 刷新后恢复检测到输出，继续抓取完整正文…\n` };
          continue;
        }
        const failReason = pollRes.stuckSearching
          ? "Google 网页端在「正在搜索网络」阶段发生静默断流（刷新后无输出，历史记录可能显示审核失败）。建议**关闭「联网搜索」开关**后重试，审核本地大项目时通常无需联网。"
          : "Google 网页端本次请求发生静默中断（停止按钮已消失且刷新后无正文），已立即止损避免白等。建议重试或关闭「联网搜索」后再发。";
        yield {
          kind: "blocked",
          reason: failReason,
          pageId,
          url: reloadCheck?.url || pollRes.url || "",
          resultFile: packResult?.resultFile || ""
        };
        return;
      }
      if (round === totalRounds && !extendedStreaming && Number(pollRes?.partialLen || 0) > 0 && extraStreamingRounds > 0) {
        totalRounds += extraStreamingRounds;
        extendedStreaming = true;
      }
      const elapsedSec = Math.round((Date.now() - startedAt) / 1000);
      const statusDetail = pollRes?.partialLen > 0
        ? `已生成约 ${pollRes.partialLen} 字`
        : (pollRes?.thinkingActive ? "深度思考推演中" : "正在生成中");
      yield {
        kind: "progress",
        text: `⏳ 网页版 ${actualLabel} 仍在运行（第 ${round}/${totalRounds} 轮 · 已用时 ${elapsedSec} 秒 · ${statusDetail}）…\n`
      };
    }
  } catch (err) {
    if (signal?.aborted) {
      if (!state?.keepHistory && pageId != null) {
        try {
          await client.runScript(buildClosePageRunCode(pageId), { timeout: 8_000 });
        } catch {}
      }
      throw err;
    }
    const msg = err instanceof Error ? err.message : String(err);
    writeLog("web-gemini poll error", msg);
    yield {
      kind: "blocked",
      reason: `等待网页双子星回答时发生异常：${msg}。已保留后台标签页（pageId=${pageId}），你可以直接在 BrowserOS neo 中查看已生成内容。`,
      pageId,
      url: ""
    };
    return;
  }

  if (!done || !finalBody) {
    yield {
      kind: "blocked",
      reason: `网页版 ${actualLabel} 思考时间超过预期（已守候 ${Math.round((Date.now() - startedAt) / 1000)} 秒仍未完全结束）。已为你保留 BrowserOS neo 后台标签页（pageId=${pageId}），稍后直接发送 \`/web-gemini fetch ${pageId}\` 即可一键把写完的正文拉回当前对话并归档。`,
      pageId,
      url: finalUrl,
      resultFile: packResult?.resultFile || ""
    };
    return;
  }

  // Step 5: Close temporary tab cleanly when keepHistory is false
  if (!state?.keepHistory && pageId != null) {
    try {
      await client.runScript(buildClosePageRunCode(pageId), { timeout: 10_000, signal });
    } catch {
      // Non-fatal
    }
  }

  const elapsedSec = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
  const resultFile = archiveWebGeminiResult({
    resultFile: packResult?.resultFile || "",
    cwd,
    title: path.basename(cwd || "") || promptText.slice(0, 16),
    promptText,
    body: finalBody,
    actualModel: actualLabel,
    actualThinking: thinkingLabel,
    webSearch: Boolean(state?.webSearch),
    keepHistory: Boolean(state?.keepHistory),
    url: state?.keepHistory ? finalUrl : "",
    elapsedSec,
    packStats: packResult?.stats || null
  });

  yield {
    kind: "progress",
    text: `✅ 网页版 ${actualLabel} 已完成输出（共 ${finalBody.length} 字 · 耗时 ${elapsedSec} 秒）${resultFile ? "，已自动归档至本地" : ""}。\n`
  };

  yield {
    kind: "done",
    body: finalBody,
    actualLabel,
    url: state?.keepHistory ? finalUrl : "",
    resultFile,
    elapsedSec,
    packStats: packResult?.stats || null
  };
}
