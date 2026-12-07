import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  runGeminiDesktop,
  checkGeminiDesktopAvailable,
  DESKTOP_INLINE_LIMIT_CHARS,
  extractWordOrRtfText as driverExtractWordOrRtfText,
  extractXlsxText,
  extractPptxText,
  extractPdfText,
  extractStructuredDocumentText as driverExtractStructuredDocumentText
} from "./gemini-desktop-driver.js";

export const DESKTOP_SAFE_PACK_CHARS = Math.max(100_000, DESKTOP_INLINE_LIMIT_CHARS - 40_000);

export { extractXlsxText, extractPptxText, extractPdfText };

export const DEFAULT_MCP_URL = "http://127.0.0.1:9010/mcp";
export const DEFAULT_WEB_GEMINI_COOLDOWN_MS = 10_000;
export const DEFAULT_WEB_GEMINI_REFUSAL_COOLDOWN_MS = 20_000;
const DEFAULT_QUEUE_LOCK_DIR = path.join(os.homedir(), ".dsh", "cache", "web-gemini-queue");
const DEFAULT_STALE_LOCK_MS = 35 * 60_000;
const DEFAULT_CORRUPT_LOCK_GRACE_MS = 5_000;
const DEFAULT_FILE_LOCK_POLL_MS = 1_000;
const DEFAULT_QUEUE_HEARTBEAT_MS = 30_000;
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
  "licenses",
  "license",
  "archive",
  "archives",
  "backup",
  "backups",
  "vendor",
  "third_party",
  "pods",
  ".symlinks",
  ".fvm",
  ".pub-cache",
  "coverage",
  "ephemeral",
  "双子星外包成果"
]);

const SKIP_NOISE_FILE_PATTERNS = [
  /\.(bak|orig|old|tmp)(\.[^.]+)?$/i,
  /\.min\.(js|css)$/i,
  /^(OFL|LICENSE|COPYING|NOTICE)(\.(txt|md))?$/i
];

const SKIP_LICENSE_PATH_RE = /(^|[\\/])licenses([\\/]|$)/i;

const FREE_CHAT_ADVISOR_GUARDRAIL =
  "【顾问说明：你只需作为纯文本技术与业务顾问进行书面分析、根因推演与方案建议；本地文件读写、代码修改、编译打包与设备实测均由本地工程师执行，无需你访问本地环境或操控设备，请直接基于下方信息与随附材料深入作答。】";

const FREE_CHAT_RISK_ACTION_RE =
  /(落盘|连不上|还是不行|做这个|编译|打包|封包|安装|运行效果|实测效果|执行操作|session-|apk|打不开|闪退|卡死)/i;

const SHORT_FOLLOWUP_PREFIX_RE =
  /^(还是|依然|仍然|总是|又|那|好的|好|行|可以|做这个|按这个|继续|不对|不行)/;

const EXTERNAL_SEARCH_INTENT_RE =
  /(搜索|联网|上网|最新|官网|法规|国标|标准|公告|论文|新闻|价格|行情|202[5-9]|https?:\/\/)/i;

const DSH_GO_DOMAIN_HINT_RE =
  /(apk|flutter|dart|relay|webrtc|软冷启|重连|断连|连不上|手机端|后台)/i;

const CODE_FILE_RE =
  /\.(dart|ts|tsx|js|jsx|mjs|cjs|py|rs|go|swift|kt|java|c|cc|cpp|h|hpp|vue|svelte|sh)$/i;

const SRC_DIR_RE = /(^|\/)(lib|src|server|web|shared|app)\//i;
const CORE_LIB_SRC_DIR_RE = /(^|\/)(lib|src|server|web|shared)\//i;
const LOW_PRIORITY_DIR_RE = /(^|\/)(assets|examples?|fixtures?|__fixtures__|test|tests|__tests__|mocks?)\//i;
const REFERENCE_ARCHIVE_DIR_RE = /(^|\/)[^/]*(引用法规|法规汇编|标准原文|原文汇编|参考资料|参考文档|参考标准|references?)[^/]*\//i;
const REFERENCE_ASK_HINT_RE = /(法规原文|标准原文|逐条对照法规|引用法规原文)/i;
const GENERATED_CODE_RE = /\.(g|freezed|gen)\.dart$/i;
const CONNECTIVITY_HINT_RE = /(连不上|重连|断连|断网|掉线|弱网|软冷启|后台|relay|webrtc|socket|连接)/i;
const CONNECTIVITY_PATH_RE = /(reconnect|relay|webrtc|connect|transport|lifecycle|heartbeat|keepalive|socket|remote|network|watchdog|resume)/i;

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
  /(^|.*\.)env(\..+)?$/i,
  /.*\.(pem|key|p12|pfx|jks|keystore)$/i,
  /^(auth|credentials|service[_-]?account|secrets?|device[-_]?sessions?|sessions?)\.json$/i,
  /^id_(rsa|ed25519|ecdsa)(\.pub)?$/i,
  /^\.npmrc$|^\.pypirc$|^\.netrc$/i
];

const SAFE_ENV_TEMPLATE_RE = /(^|\.)env\.(example|sample|template)$/i;
const ALLOWED_HIDDEN_FILES = new Set([".gitignore", ".dockerignore"]);

const SECRET_VALUE_PATTERNS = [
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, () => "[已脱敏_私钥块]"],
  [/\bAKIA[0-9A-Z]{16}\b/g, () => "[已脱敏_AWS访问密钥]"],
  [/([a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^:\s/@"'`]+):([^@\s/"'`]+)@/g, (_m, prefix) => `${prefix}:[已脱敏_密码]@`],
  [/(AIza[0-9A-Za-z\-_]{20,})/g, () => "[已脱敏_谷歌密钥]"],
  [/(sk-[0-9A-Za-z\-_]{20,})/g, () => "[已脱敏_接口密钥]"],
  [/(gh[pousr]_[0-9A-Za-z]{20,})/g, () => "[已脱敏_代码托管令牌]"],
  [/(xox[baprs]-[0-9A-Za-z\-]{15,})/g, () => "[已脱敏_通讯令牌]"],
  [/(Bearer\s+[0-9A-Za-z\-_.]{20,})/g, () => "Bearer [已脱敏_令牌]"]
];

const TEXT_EXTS = new Set([
  ".md", ".txt", ".csv", ".tsv", ".json", ".yaml", ".yml", ".toml", ".ini", ".cfg",
  ".xml", ".html", ".htm", ".css", ".scss", ".less",
  ".py", ".js", ".ts", ".tsx", ".jsx", ".mjs", ".cjs", ".dart",
  ".go", ".rs", ".java", ".kt", ".swift", ".c", ".cc", ".cpp", ".h", ".hpp",
  ".sh", ".zsh", ".bash", ".sql", ".r", ".lua", ".rb", ".php", ".vue", ".svelte",
  ".dockerfile", ".gitignore", ".dockerignore", ".command"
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

export const WEB_GEMINI_ROLES = Object.freeze([
  Object.freeze({ id: "none", label: "自由", name: "自由直聊", desc: "原样直发不加外壳" }),
  Object.freeze({ id: "research", label: "调研", name: "深度调研顾问", desc: "联网查证、结论与来源" }),
  Object.freeze({ id: "plan", label: "规划", name: "架构总设计师", desc: "输出改动清单与验收方案" }),
  Object.freeze({ id: "review", label: "复核", name: "硬核审稿官", desc: "挑刺找缺陷并给 PASS/BLOCK" })
]);

const ROLE_MAP = new Map(WEB_GEMINI_ROLES.map((r) => [r.id, r]));
const ROLE_ALIASES = new Map([
  ["none", "none"],
  ["free", "none"],
  ["chat", "none"],
  ["default", "none"],
  ["自由", "none"],
  ["直聊", "none"],
  ["research", "research"],
  ["search", "research"],
  ["调研", "research"],
  ["研究", "research"],
  ["plan", "plan"],
  ["design", "plan"],
  ["arch", "plan"],
  ["规划", "plan"],
  ["方案", "plan"],
  ["设计", "plan"],
  ["review", "review"],
  ["audit", "review"],
  ["check", "review"],
  ["复核", "review"],
  ["审稿", "review"],
  ["审核", "review"],
  ["审查", "review"]
]);

export function normalizeWebGeminiRole(raw) {
  const key = String(raw ?? "").trim().toLowerCase();
  return ROLE_ALIASES.get(key) ?? null;
}

export function getWebGeminiRoleInfo(roleId) {
  return ROLE_MAP.get(roleId) ?? ROLE_MAP.get("none");
}

export function isValidGeminiAppUrl(rawUrl) {
  const s = String(rawUrl ?? "").trim();
  return /^https:\/\/gemini\.google\.com\/app\/[a-zA-Z0-9_-]+(?:\/)?$/.test(s);
}

export function wrapPromptWithRole(promptText, role = "none", options = {}) {
  const roleId = normalizeWebGeminiRole(role) || "none";
  const raw = String(promptText ?? "").trim();
  const hasAttachedMaterials = Boolean(options?.hasAttachedMaterials);

  if (roleId === "none") {
    return raw;
  }

  if (roleId === "research") {
    return [
      "【角色设定：联网深度调研顾问】",
      "你只负责联网信息查证、多源比对与方案研判，无需直接操作本地文件或运行终端。",
      "请围绕下方需求给出：",
      "1. 核心结论（开门见山先给判断）",
      "2. 关键依据与一手来源（注明出处、版本或核查口径）",
      "3. 方案对比与取舍建议（优缺点、适用前提、潜在风险）",
      "",
      "---",
      "【调研需求】",
      raw
    ].join("\n");
  }

  if (roleId === "plan") {
    return [
      "【角色设定：总设计师 / 架构顾问】",
      "说明：本地另有工程师负责修改代码与运行测试，无需你操作本地文件或终端，严禁以“我是文本 AI / 无法访问本地环境”为由拒答。请直接基于随附材料与需求输出可落地的完整施工方案。",
      "必须包含以下结构化部分：",
      "1. 目标与范围",
      "2. 涉及文件清单",
      "3. 核心改动设计",
      "4. 边界风险",
      "5. 验收测试命令",
      "",
      "---",
      "【规划需求】",
      raw
    ].join("\n");
  }

  // roleId === "review"
  return [
    "【角色设定：硬核审稿官】",
    "说明：你只做文字复核、代码/文档挑刺与质量把关，无需亲自改代码或跑终端，严禁以“我是文本 AI”为由拒答。",
    "输出硬性要求：",
    "1. 必须在回答开头或最终结论处给出独占一行的明确判定标记：`VERDICT: PASS` 或 `VERDICT: BLOCK`（二者择一）。",
    "2. 按严重度分级（P0 阻断 / P1 重要 / P2 建议）列出缺陷清单、涉及位置与可执行的修复建议；若全部通过，也请简述复核覆盖范围与残留注意点。",
    "",
    "---",
    "【复核需求】",
    raw
  ].join("\n");
}

export function extractReviewVerdict(bodyText) {
  const s = String(bodyText ?? "").replace(/\r\n/g, "\n");
  if (!s.trim()) return "UNKNOWN";
  const cleaned = s.replace(/[*`]/g, "");

  const explicitMatches = [...cleaned.matchAll(/(?:^|\n|\s)VERDICT\s*[:：]\s*(PASS|BLOCK)\b/gi)];
  if (explicitMatches.length > 0) {
    return explicitMatches[explicitMatches.length - 1][1].toUpperCase();
  }

  const lineMatches = [
    ...cleaned.matchAll(
      /(?:^|\n)\s*(?:[#>*-]+\s*)?(?:最终)?(?:判定|结论|审稿结论|复核结论|审核结论)\s*[:：]\s*(PASS|BLOCK|通过|打回|不通过|驳回|拒绝)(?![A-Za-z0-9_])/gi
    )
  ];
  if (lineMatches.length > 0) {
    const token = lineMatches[lineMatches.length - 1][1].toUpperCase();
    if (token === "PASS" || token === "通过") return "PASS";
    if (token === "BLOCK" || token === "打回" || token === "不通过" || token === "驳回" || token === "拒绝") {
      return "BLOCK";
    }
  }

  const standaloneZh = [...cleaned.matchAll(/(?:^|\n)\s*(?:判定通过|复核通过|审核通过|判定打回|复核打回|不通过)\s*(?:\n|$)/gi)];
  if (standaloneZh.length > 0) {
    const last = standaloneZh[standaloneZh.length - 1][0];
    return /通过/.test(last) && !/不通过/.test(last) ? "PASS" : "BLOCK";
  }

  return "UNKNOWN";
}

/**
 * Detect short, boilerplate refusal responses returned by Gemini Web during
 * transient backend glitches or silent anti-automation throttling.
 */
export function isGenericWebGeminiRefusal(bodyText) {
  const s = String(bodyText ?? "").replace(/\r\n/g, "\n").trim();
  if (!s || s.length > 160) return false;
  if (s.split("\n").length > 3) return false;
  const compact = s.replace(/\s+/g, " ");
  return (
    /^(?:(?:很抱歉|抱歉|对不起|请恕我爱莫能助)[，,。.!！\s]*)?我(只)?是一个(大型)?语言模型[，,。.!！\s]*(理解不了|不具备|无法|没法|不能|暂时无法|帮不上|这超出了|超出了)/.test(compact) ||
    /^(?:(?:很抱歉|抱歉|对不起|请恕我爱莫能助)[，,。.!！\s]*)?由于(?:我)?(程序代码|代码|系统|模型|设计).*?(局限|限制)[，,。.!！\s]*我(?:暂时)?(没法|无法|不能|办不到|帮不上)[^。！？\n]{0,20}[。！!.？?]*$/.test(compact) ||
    /^我只会生成文本[，,。.!！\s]*(你提出的|这|该问题)?.*(超出|无法|没法|不能|帮不上)/.test(compact) ||
    /^(?:(?:很抱歉|抱歉|对不起|请恕我爱莫能助)[，,。.!！\s]*)?我(?:只)?是一个文本\s*(?:AI|人工智能|模型)[，,。.!！\s]*(?:在?这(?:方面)?|该问题)?.*(超出|无法|没法|不能|帮不上|帮不到|帮不了)/.test(compact) ||
    /^作为(一个)?(大型)?语言模型[，,。.!！\s]*我(暂时)?(无法|不能|没法|帮不上|无法协助|无法处理)/.test(compact) ||
    /^(?:很抱歉|抱歉|对不起)?[，,。.!！\s]*请恕我爱莫能助[，,。.!！\s]*(?:我(?:只)?是一个(?:大型)?语言模型[，,。.!！\s]*)?$/.test(compact) ||
    /^(?:(?:很抱歉|抱歉|对不起|请恕我爱莫能助)[，,。.!！\s]*)?我(?:只)?是一个(?:大型)?语言模型[，,。.!！\s]*$/.test(compact) ||
    /^(?:(?:很抱歉|抱歉|对不起|请恕我爱莫能助)[，,。.!！\s]*)?我(?:只)?(?:会生成文本|是一个(?:大型)?语言模型)[，,。.!！\s]*(?:不具备这方面的信息或能力|理解不了这个问题|无法提供这方面的帮助|你提出的问题超出了我的程序逻辑范畴)/.test(compact) ||
    /^(I'm|I am)\s+(just\s+)?a\s+(text-based\s+)?(AI|language model)\b.*(can't|cannot|unable|don't have the ability|beyond my)/i.test(compact) ||
    /^(Sorry[,\s]+)?I\s+(can't|cannot)\s+help\s+with\s+that[.!]?$/i.test(compact)
  );
}

/**
 * Sanitize local file:/// URLs, macOS /Users/... absolute paths, and internal
 * session UUIDs from history/context snippets before sending to Gemini Web,
 * preventing Gemini's capability-boundary guard from misclassifying prompts.
 */
export function sanitizeHistoryForWebGemini(text) {
  let out = String(text ?? "");
  if (!out) return "";

  const extractFileTail = (rawPath) => {
    const clean = String(rawPath || "").replace(/[.,;!?]+$/, "");
    const parts = clean.split("/").filter(Boolean);
    return parts[parts.length - 1] || "本地文件";
  };

  // 1. Markdown links with file:/// URLs: [label](<file:///Users/.../foo.dart#L10-L20>) or [label](file:///.../foo.dart)
  out = out.replace(/\[([^\]]+)\]\(\s*<?file:\/\/\/([^>\s)]+)>?\s*\)/gi, (_m, rawLabel, rawPath) => {
    const label = String(rawLabel || "").trim();
    const tail = extractFileTail(rawPath);
    if (!label || /file:\/\/|\/Users\//i.test(label)) {
      return `\`${tail}\``;
    }
    const tailBase = tail.split("#")[0];
    if (label === tail || label === tailBase || tail.startsWith(`${label}#`)) {
      return `\`${tail}\``;
    }
    return `${label}（\`${tail}\`）`;
  });

  // 2. Bare file:/// URLs (optionally wrapped in angle brackets)
  out = out.replace(/<?file:\/\/\/([^\s)>\]"']+)>?/gi, (_m, rawPath) => {
    const tail = extractFileTail(rawPath);
    return `\`${tail}\``;
  });

  // 3. Bare macOS absolute paths /Users/<user>/<rest> -> <rest>
  out = out.replace(/\/Users\/[^/\s]+\/([^\s)\]`"']+)/g, "$1");

  // 4. Internal session UUIDs -> 本地历史会话
  out = out.replace(/session-[0-9a-f]{8}-[0-9a-f-]{13,}/gi, "本地历史会话");

  return out;
}

function extractLatestBodySnippet(latest, maxChars = 600) {
  if (!latest || typeof latest !== "object") return "";
  let raw = "";
  const rf = String(latest.resultFile || "").trim();
  if (rf && fs.existsSync(rf)) {
    try {
      const content = fs.readFileSync(rf, "utf8").replace(/\r\n/g, "\n");
      const sepIdx = content.indexOf("\n---\n");
      raw = (sepIdx >= 0 ? content.slice(sepIdx + 5) : content).trim();
    } catch {}
  }
  if (!raw) {
    raw = String(latest.preview || "").trim();
  }
  if (!raw || isGenericWebGeminiRefusal(raw)) return "";
  const cleaned = sanitizeHistoryForWebGemini(redactSecrets(raw).text).trim();
  if (!cleaned || isGenericWebGeminiRefusal(cleaned)) return "";
  return cleaned.length > maxChars ? `${cleaned.slice(0, maxChars)}…` : cleaned;
}

export function formatMarkdownCodeFence(content, lang = "") {
  const text = String(content ?? "");
  let maxTicks = 0;
  const matches = text.match(/`+/g);
  if (matches) {
    for (const m of matches) {
      if (m.length > maxTicks) maxTicks = m.length;
    }
  }
  const fence = "`".repeat(Math.max(3, maxTicks + 1));
  const safeLang = String(lang || "").replace(/`/g, "").trim();
  return `${fence}${safeLang}\n${text}\n${fence}`;
}

function isSensitiveFilename(name) {
  if (SAFE_ENV_TEMPLATE_RE.test(name)) return false;
  return SENSITIVE_NAME_PATTERNS.some((re) => re.test(name));
}

export function redactSecrets(text) {
  let count = 0;
  let out = String(text ?? "");
  for (const [pattern, replFn] of SECRET_VALUE_PATTERNS) {
    out = out.replace(pattern, (...args) => {
      count += 1;
      return replFn(...args);
    });
  }
  return { text: out, count };
}

function looksLikeTextFile(filePath) {
  const base = path.basename(filePath).toLowerCase();
  const ext = path.extname(filePath).toLowerCase();
  if (SKIP_LOCK_FILES.has(base)) return false;
  if (
    TEXT_EXTS.has(ext) ||
    ALLOWED_HIDDEN_FILES.has(base) ||
    SAFE_ENV_TEMPLATE_RE.test(base) ||
    base === "makefile" ||
    base === "dockerfile" ||
    base === "readme" ||
    base === "license"
  ) {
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

/** .docx 复用 extractDocxText；.doc/.rtf 走 macOS textutil。 */
export function extractWordOrRtfText(filePath, opts = {}) {
  return driverExtractWordOrRtfText(filePath, { docxFn: extractDocxText, ...opts });
}

/** 统一分发 .docx/.doc/.rtf/.xlsx/.pptx/.pdf 的零依赖正文提取。 */
export function extractStructuredDocumentText(filePath, opts = {}) {
  return driverExtractStructuredDocumentText(filePath, { docxFn: extractDocxText, ...opts });
}

const OFFICE_EXTRACT_EXTS = new Set([".doc", ".rtf", ".xlsx", ".pptx", ".pdf"]);
const OFFICE_KIND_LABEL = { word: "Word 正文提取", excel: "Excel 表格提取", ppt: "PPT 讲稿提取", pdf: "PDF 正文提取" };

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
  promptHint = "",
  maxBytes = 1.8 * 1024 * 1024,
  maxChars = 0,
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
    if (!isExplicitSingleFile) {
      if (SKIP_NOISE_FILE_PATTERNS.some((re) => re.test(base))) {
        skipped.push({ path: real, reason: "跳过备份/压缩/协议文本" });
        return;
      }
      if (SKIP_LICENSE_PATH_RE.test(real)) {
        skipped.push({ path: real, reason: "跳过第三方授权协议文本" });
        return;
      }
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
    let officeFailReason = "";
    if (OFFICE_EXTRACT_EXTS.has(ext) && st.size <= 20 * 1024 * 1024) {
      const ex = extractStructuredDocumentText(real);
      if (ex?.ok && String(ex.text || "").trim()) {
        candidates.push({ path: real, size: st.size, kind: "office", text: ex.text, docKind: ex.kind });
        return;
      }
      officeFailReason = ex?.scanned ? "疑似扫描件 PDF（无文字层）" : (ex?.reason || "无法提取正文");
    }
    if (isExplicitSingleFile && DIRECT_FILE_EXTS.has(ext)) {
      if (directFiles.length < 20) {
        directFiles.push(real);
      } else {
        skipped.push({ path: real, reason: "直传附件超过 20 个上限" });
      }
      return;
    }
    if (officeFailReason) {
      skipped.push({ path: real, reason: `办公文档/PDF 未能提取正文：${officeFailReason}` });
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
            if (SKIP_DIRS.has(ent.name) || SKIP_DIRS.has(ent.name.toLowerCase()) || ent.name.startsWith(".")) continue;
            walk(path.join(dir, ent.name), depth + 1);
          } else if (ent.isFile()) {
            if (isSensitiveFilename(ent.name)) {
              skipped.push({ path: path.join(dir, ent.name), reason: "敏感文件名自动拦截" });
              continue;
            }
            if (
              ent.name.startsWith(".") &&
              !ent.name.endsWith(".md") &&
              !ALLOWED_HIDDEN_FILES.has(ent.name.toLowerCase()) &&
              !SAFE_ENV_TEMPLATE_RE.test(ent.name)
            ) {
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
  const realCwd = (() => {
    if (!cwd) return "";
    try { return fs.realpathSync(cwd); } catch { return path.resolve(cwd); }
  })();
  const relOf = (fp) => (realCwd ? path.relative(realCwd, fp) || path.basename(fp) : fp);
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

  // Identify matched top-level subdirectories when scanning a multi-project workspace
  const topSubdirs = new Set();
  for (const c of filteredCandidates) {
    const relPosix = relOf(c.path).split(path.sep).join("/");
    const slashIdx = relPosix.indexOf("/");
    if (slashIdx > 0) {
      topSubdirs.add(relPosix.slice(0, slashIdx));
    }
  }
  const matchedTopDirs = new Set();
  const hintStr = String(promptHint || "").trim();
  if (topSubdirs.size > 1 && hintStr) {
    const normToken = (v) => String(v || "").toLowerCase().replace(/[-_\s]+/g, "");
    const normHint = normToken(hintStr);
    for (const dir of topSubdirs) {
      const nd = normToken(dir);
      if (nd.length >= 2 && normHint.includes(nd)) {
        matchedTopDirs.add(dir);
      }
    }
    if (DSH_GO_DOMAIN_HINT_RE.test(hintStr) && topSubdirs.has("dsh-go")) {
      matchedTopDirs.add("dsh-go");
    }
  }

  const boostConnectivityPaths = CONNECTIVITY_HINT_RE.test(hintStr);
  const needsReferenceOriginals = REFERENCE_ASK_HINT_RE.test(hintStr);

  filteredCandidates.sort((a, b) => {
    const rank = (item) => {
      const rel = relOf(item.path);
      const relPosix = rel.split(path.sep).join("/");
      const lower = relPosix.toLowerCase();
      const base = path.basename(relPosix);
      const slashIdx = relPosix.indexOf("/");
      const isRoot = slashIdx === -1;
      const topDir = isRoot ? "" : relPosix.slice(0, slashIdx);

      let projectTier = 0;
      if (matchedTopDirs.size > 0) {
        if (topDir && matchedTopDirs.has(topDir)) projectTier = 0;
        else if (isRoot) projectTier = 1;
        else projectTier = 2;
      }

      let score;
      if (item.kind === "html-snapshot") {
        score = 10;
      } else if (!needsReferenceOriginals && REFERENCE_ARCHIVE_DIR_RE.test(relPosix)) {
        score = 9.5;
      } else if (LOW_PRIORITY_DIR_RE.test(lower) || GENERATED_CODE_RE.test(lower)) {
        score = 9;
      } else if (CORE_LIB_SRC_DIR_RE.test(lower) && CODE_FILE_RE.test(lower)) {
        score = boostConnectivityPaths && CONNECTIVITY_PATH_RE.test(lower) ? 1.5 : 2;
      } else if (SRC_DIR_RE.test(lower) && CODE_FILE_RE.test(lower)) {
        score = boostConnectivityPaths && CONNECTIVITY_PATH_RE.test(lower) ? 2.5 : 3;
      } else if (/^package\.json$|^pubspec\.yaml$|^pyproject\.toml$/i.test(base)) {
        score = 1;
      } else if (/^readme\.md$/i.test(base) && isRoot) {
        score = 0;
      } else if (isRoot && lower.endsWith(".md")) {
        score = 3;
      } else if (/^readme\.md$/i.test(base)) {
        score = 4;
      } else if (item.kind === "docx" && /(正式|干净|成品|最终|定稿|备案)/.test(relPosix)) {
        score = 4;
      } else if (CODE_FILE_RE.test(lower)) {
        score = 5;
      } else if (lower.startsWith("docs/") || lower.includes("/docs/")) {
        score = 6;
      } else if (item.kind === "docx" && !/(引用|法规|参考|原文)/.test(relPosix)) {
        score = 6;
      } else if (item.kind === "text") {
        score = 7;
      } else {
        score = 8;
      }

      return { projectTier, score };
    };
    const ra = rank(a);
    const rb = rank(b);
    if (ra.projectTier !== rb.projectTier) return ra.projectTier - rb.projectTier;
    if (ra.score !== rb.score) return ra.score - rb.score;
    return a.path.localeCompare(b.path);
  });

  let bundlePath = null;
  let redactedCount = 0;
  const includedFiles = [];
  let includedDocxCount = 0;
  let includedHtmlSnapshotCount = 0;
  const truncatedFiles = [];

  if (filteredCandidates.length > 0) {
    const baseHeaderLines = [
      `# 项目脱敏参考材料包：${title}`,
      `- 工作目录：\`${cwd || "(未指定)"}\``,
      `- 打包时间：${now.toLocaleString("zh-CN", { hour12: false })}`,
      `- 候选文件数：${filteredCandidates.length}（实际收录：000000）`,
      "",
      "## 目录索引",
      ""
    ];
    const overflowLineReserve = 128;
    const baseHeaderText = baseHeaderLines.join("\n");
    let usedBytes = Buffer.byteLength(baseHeaderText, "utf8") + overflowLineReserve;
    let usedChars = baseHeaderText.length + overflowLineReserve;
    const includedEntries = [];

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
        } else if (f.kind === "office") {
          rawText = String(f.text || "");
          if (!rawText.trim()) continue;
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
      const ext = f.kind === "docx" || f.kind === "html-snapshot" || f.kind === "office"
        ? "text"
        : (path.extname(f.path).replace(/^\./, "") || "text");
      const seqNum = includedEntries.length + 1;
      const indexLine = `${seqNum}. \`${rel}\`${f.kind === "docx" ? "（Word 正文提取）" : f.kind === "office" ? `（${OFFICE_KIND_LABEL[f.docKind] || "正文提取"}）` : f.kind === "html-snapshot" ? "（网页正文精简）" : ""}`;
      const block = `\n---\n## 文件 ${seqNum}：\`${rel}\`\n\n${formatMarkdownCodeFence(cleanText, ext)}\n`;
      const deltaBytes = Buffer.byteLength(`${indexLine}\n`, "utf8") + Buffer.byteLength(`${block}\n`, "utf8");
      const deltaChars = indexLine.length + 1 + block.length + 1;
      if (usedBytes + deltaBytes > maxBytes || (maxChars > 0 && usedChars + deltaChars > maxChars)) {
        truncatedFiles.push(rel);
        continue;
      }
      usedBytes += deltaBytes;
      usedChars += deltaChars;
      redactedCount += count;
      includedEntries.push({ rel, indexLine, block, kind: f.kind });
      includedFiles.push(rel);
      if (f.kind === "docx") includedDocxCount += 1;
      if (f.kind === "html-snapshot") includedHtmlSnapshotCount += 1;
    }

    if (includedEntries.length > 0) {
      const finalHeaderLines = [
        `# 项目脱敏参考材料包：${title}`,
        `- 工作目录：\`${cwd || "(未指定)"}\``,
        `- 打包时间：${now.toLocaleString("zh-CN", { hour12: false })}`,
        `- 候选文件数：${filteredCandidates.length}（实际收录：${includedEntries.length}）`,
        "",
        "## 目录索引",
        ...includedEntries.map((e) => e.indexLine),
        ...(truncatedFiles.length > 0 ? [`- *（另有 ${truncatedFiles.length} 个低优先级文件因体积上限略过）*`] : []),
        ""
      ];
      const parts = [...finalHeaderLines, ...includedEntries.map((e) => e.block)];
      bundlePath = path.join(taskDir, "01_项目脱敏材料包.md");
      fs.writeFileSync(bundlePath, parts.join("\n"), "utf8");
    }
  }

  const uploadFiles = [];
  if (bundlePath) uploadFiles.push(bundlePath);
  for (const df of directFiles) uploadFiles.push(df);

  const warnings = [];
  if (uploadFiles.length > 10) {
    warnings.push(`随附上传文件数量达 ${uploadFiles.length} 个（超过建议上限 10 个），网页端可能拒绝或截断，建议精简范围。`);
  }

  let bundleChars = 0;
  if (bundlePath && fs.existsSync(bundlePath)) {
    try {
      bundleChars = fs.readFileSync(bundlePath, "utf8").length;
    } catch {}
  }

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
      bundleChars,
      cappedForDesktop: Boolean(maxChars > 0 && truncatedFiles.length > 0),
      directCount: directFiles.length,
      skippedCount: skipped.length,
      truncatedCount: truncatedFiles.length,
      redactedCount,
      bundleBytes: bundlePath && fs.existsSync(bundlePath) ? fs.statSync(bundlePath).size : 0,
      warnings
    }
  };
}

function resolveArchiveBaseDir(cwd, archiveRoot = "") {
  if (archiveRoot) return archiveRoot;
  if (cwd && fs.existsSync(cwd)) return path.join(cwd, "双子星外包成果");
  return path.join(os.homedir(), ".dsh", "web-gemini-archive");
}

export function resolveLatestIndexPath(cwd = "", archiveRoot = "") {
  return path.join(resolveArchiveBaseDir(cwd, archiveRoot), "LATEST.json");
}

function makeCleanPreview(text, maxChars = 300) {
  const clean = String(text ?? "")
    .replace(/\r\n/g, "\n")
    .replace(/\n{2,}/g, "\n")
    .trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, maxChars)}…`;
}

export function readLatestIndex(cwd = "", archiveRoot = "") {
  try {
    const idxPath = resolveLatestIndexPath(cwd, archiveRoot);
    if (!fs.existsSync(idxPath)) return null;
    const parsed = JSON.parse(fs.readFileSync(idxPath, "utf8"));
    if (!parsed || typeof parsed !== "object") return null;
    return parsed;
  } catch {
    return null;
  }
}

export function updateLatestIndex(cwd = "", entry = {}, archiveRoot = "") {
  const idxPath = resolveLatestIndexPath(cwd, archiveRoot);
  fs.mkdirSync(path.dirname(idxPath), { recursive: true });
  const prev = readLatestIndex(cwd, archiveRoot);
  const role = normalizeWebGeminiRole(entry.role) || "none";
  const url = String(entry.url || "").trim();
  const record = {
    role,
    title: String(entry.title || "").trim(),
    resultFile: String(entry.resultFile || "").trim(),
    bundleFile: String(entry.bundleFile || "").trim(),
    url,
    actualLabel: String(entry.actualLabel || "").trim(),
    verdict: entry.verdict || "UNKNOWN",
    charCount: Number(entry.charCount || 0),
    preview: makeCleanPreview(entry.preview || entry.body || "", 300),
    sessionId: String(entry.sessionId || "").trim(),
    channel: entry.channel === "desktop" ? "desktop" : "web",
    createdAt: entry.createdAt || new Date().toISOString()
  };

  const prevByRole = prev?.byRole && typeof prev.byRole === "object" ? prev.byRole : {};
  const byRole = {
    research: prevByRole.research ?? null,
    plan: prevByRole.plan ?? null,
    review: prevByRole.review ?? null,
    none: prevByRole.none ?? null
  };
  byRole[role] = record;

  const nextLastChatUrl = isValidGeminiAppUrl(url) ? url : String(prev?.lastChatUrl || "");
  const nextIndex = {
    version: 1,
    updatedAt: new Date().toISOString(),
    latest: record,
    byRole,
    lastChatUrl: nextLastChatUrl
  };

  const tmpPath = `${idxPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(nextIndex, null, 2), "utf8");
  fs.renameSync(tmpPath, idxPath);
  return { indexPath: idxPath, data: nextIndex };
}

function readOptionalTextWithLimit(filePath, maxChars = 120_000) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile()) return null;
    let raw = "";
    if (path.extname(filePath).toLowerCase() === ".docx") {
      raw = extractDocxText(filePath);
    } else {
      raw = fs.readFileSync(filePath, "utf8");
    }
    if (!raw) return null;
    if (raw.length > maxChars) {
      return `${raw.slice(0, maxChars)}\n...（内容已按 ${maxChars} 字上限截断，原长 ${raw.length} 字）`;
    }
    return raw;
  } catch {
    return null;
  }
}

export function packReviewMaterials({
  cwd = "",
  title = "复核差异包",
  extraFiles = [],
  latestPlanPath = "",
  receiptPath = "",
  testSummary = "",
  maxDiffBytes = 180_000,
  maxFileBytes = 120_000,
  maxTotalBytes = 1_600_000,
  archiveRoot = ""
} = {}) {
  const now = new Date();
  const ts = formatTimestamp(now);
  const slug = sanitizeSlug(title);
  const baseOut = resolveArchiveBaseDir(cwd, archiveRoot);
  const taskDir = path.join(baseOut, `${ts}_${slug}`);
  fs.mkdirSync(taskDir, { recursive: true });

  const resolvedCwd = cwd ? path.resolve(cwd) : "";
  const isGitRepo = (() => {
    if (!resolvedCwd || !fs.existsSync(resolvedCwd)) return false;
    try {
      const out = execFileSync("git", ["rev-parse", "--is-inside-work-tree"], {
        cwd: resolvedCwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"]
      });
      return out.trim() === "true";
    } catch {
      return false;
    }
  })();

  let redactedCount = 0;
  const skipped = [];
  const truncatedFiles = [];
  const includedFiles = [];
  const directFiles = [];
  const warnings = [];
  const seenReal = new Set();

  let statusText = "";
  let diffText = "";
  let diffBytes = 0;
  let diffTruncated = false;
  let changedCount = 0;
  const candidateFiles = [];

  const tryQueueCandidate = (absPath, sourceTag = "changed") => {
    if (!absPath || !fs.existsSync(absPath)) return;
    let real;
    try {
      real = fs.realpathSync(absPath);
    } catch {
      real = path.resolve(absPath);
    }
    if (seenReal.has(real)) return;
    seenReal.add(real);

    const base = path.basename(real);
    if (isSensitiveFilename(base)) {
      skipped.push({ path: real, reason: "敏感文件名自动拦截" });
      return;
    }
    if (SKIP_LOCK_FILES.has(base.toLowerCase())) {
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
        candidateFiles.push({ path: real, size: st.size, kind: "docx", sourceTag });
      } else {
        skipped.push({ path: real, reason: "Word 文档超过 12 MB 已跳过" });
      }
      return;
    }
    if (DIRECT_FILE_EXTS.has(ext) && sourceTag === "extra") {
      if (directFiles.length < 20) directFiles.push(real);
      else skipped.push({ path: real, reason: "直传附件超过 20 个上限" });
      return;
    }
    if (!looksLikeTextFile(real)) {
      skipped.push({ path: real, reason: "非文本文件已跳过" });
      return;
    }
    if (st.size > maxFileBytes) {
      skipped.push({ path: real, reason: `单文件超过 ${Math.round(maxFileBytes / 1024)} KB 已跳过` });
      return;
    }
    candidateFiles.push({ path: real, size: st.size, kind: "text", sourceTag });
  };

  if (isGitRepo) {
    const runGit = (args) => {
      try {
        return execFileSync("git", args, {
          cwd: resolvedCwd,
          encoding: "utf8",
          maxBuffer: 12 * 1024 * 1024,
          stdio: ["ignore", "pipe", "ignore"]
        });
      } catch {
        return "";
      }
    };
    const rawStatus = runGit(["status", "--short"]);
    const rawStaged = runGit(["diff", "--staged"]);
    const rawUnstaged = runGit(["diff"]);

    const redStatus = redactSecrets(rawStatus.trim());
    redactedCount += redStatus.count;
    statusText = redStatus.text;

    const combinedDiffParts = [];
    if (rawStaged.trim()) {
      combinedDiffParts.push("### 已暂存改动 (git diff --staged)\n" + rawStaged.trim());
    }
    if (rawUnstaged.trim()) {
      combinedDiffParts.push("### 未暂存改动 (git diff)\n" + rawUnstaged.trim());
    }
    const redDiff = redactSecrets(combinedDiffParts.join("\n\n"));
    redactedCount += redDiff.count;
    const rawDiffBuf = Buffer.from(redDiff.text, "utf8");
    diffBytes = rawDiffBuf.length;
    if (rawDiffBuf.length > maxDiffBytes) {
      diffTruncated = true;
      diffText = rawDiffBuf.subarray(0, maxDiffBytes).toString("utf8") +
        `\n...（Git Diff 已按 ${maxDiffBytes} 字节上限截断，原长 ${rawDiffBuf.length} 字节）`;
    } else {
      diffText = redDiff.text;
    }

    const porcelain = runGit(["status", "--porcelain"]);
    const relPaths = new Set();
    for (const line of porcelain.split(/\r?\n/)) {
      if (!line || line.length < 4) continue;
      const xy = line.slice(0, 2);
      if (xy.includes("D")) continue;
      let rel = line.slice(3).trim();
      const arrowIdx = rel.indexOf(" -> ");
      if (arrowIdx !== -1) rel = rel.slice(arrowIdx + 4).trim();
      rel = rel.replace(/^"|"$/g, "");
      if (!rel || rel.startsWith("双子星外包成果/")) continue;
      relPaths.add(rel);
    }
    changedCount = relPaths.size;
    for (const rel of relPaths) {
      tryQueueCandidate(path.resolve(resolvedCwd, rel), "changed");
    }
  } else if (resolvedCwd && fs.existsSync(resolvedCwd)) {
    // Non-Git directory fallback: snapshot recently modified text/doc files
    const recent = [];
    const walkRecent = (dir, depth) => {
      if (depth > 4) return;
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const ent of entries) {
        if (ent.isDirectory()) {
          if (SKIP_DIRS.has(ent.name) || ent.name.startsWith(".")) continue;
          walkRecent(path.join(dir, ent.name), depth + 1);
        } else if (ent.isFile()) {
          if (isSensitiveFilename(ent.name)) {
            skipped.push({ path: path.join(dir, ent.name), reason: "敏感文件名自动拦截" });
            continue;
          }
          if (
            ent.name.startsWith(".") &&
            !ent.name.endsWith(".md") &&
            !ALLOWED_HIDDEN_FILES.has(ent.name.toLowerCase()) &&
            !SAFE_ENV_TEMPLATE_RE.test(ent.name)
          ) {
            continue;
          }
          const full = path.join(dir, ent.name);
          try {
            const st = fs.statSync(full);
            recent.push({ path: full, mtimeMs: st.mtimeMs });
          } catch {}
        }
      }
    };
    walkRecent(resolvedCwd, 0);
    recent.sort((a, b) => b.mtimeMs - a.mtimeMs);
    changedCount = recent.length;
    for (const item of recent.slice(0, 25)) {
      tryQueueCandidate(item.path, "recent");
    }
  }

  for (const rawExtra of Array.isArray(extraFiles) ? extraFiles : []) {
    if (!rawExtra) continue;
    const abs = path.isAbsolute(rawExtra)
      ? rawExtra
      : path.resolve(resolvedCwd || process.cwd(), rawExtra);
    tryQueueCandidate(abs, "extra");
  }

  const realCwd = (() => {
    if (!resolvedCwd) return "";
    try { return fs.realpathSync(resolvedCwd); } catch { return resolvedCwd; }
  })();
  const relOf = (fp) => (realCwd ? path.relative(realCwd, fp) || path.basename(fp) : fp);

  const resolvedPlanPath = latestPlanPath
    || readLatestIndex(resolvedCwd, archiveRoot)?.byRole?.plan?.resultFile
    || "";
  const planContentRaw = readOptionalTextWithLimit(resolvedPlanPath, 60_000);
  let includedPlan = false;
  let planSection = "";
  if (planContentRaw) {
    const red = redactSecrets(planContentRaw);
    redactedCount += red.count;
    includedPlan = true;
    planSection = `## 最新规划方案（\`${relOf(resolvedPlanPath)}\`）\n\n${formatMarkdownCodeFence(red.text, "markdown")}\n`;
  }

  const defaultReceiptCandidates = resolvedCwd
    ? [
        path.join(resolvedCwd, "双子星外包成果", "最新施工回执.md"),
        path.join(resolvedCwd, "双子星外包成果", "receipt.md")
      ]
    : [];
  const resolvedReceiptPath = receiptPath || defaultReceiptCandidates.find((p) => fs.existsSync(p)) || "";
  const receiptRaw = readOptionalTextWithLimit(resolvedReceiptPath, 40_000);
  let includedReceipt = false;
  let receiptSection = "";
  if (receiptRaw) {
    const red = redactSecrets(receiptRaw);
    redactedCount += red.count;
    includedReceipt = true;
    receiptSection = `## 本地施工回执（\`${relOf(resolvedReceiptPath)}\`）\n\n${formatMarkdownCodeFence(red.text, "markdown")}\n`;
  }

  let includedTestSummary = false;
  let testSection = "";
  const trimmedTest = String(testSummary ?? "").trim();
  if (trimmedTest) {
    const clipped = trimmedTest.length > 8000 ? `${trimmedTest.slice(0, 8000)}\n...（测试摘要已截断）` : trimmedTest;
    const red = redactSecrets(clipped);
    redactedCount += red.count;
    includedTestSummary = true;
    testSection = `## 最近一轮测试 / 构建输出摘要\n\n${formatMarkdownCodeFence(red.text, "text")}\n`;
  }

  const headerLines = [
    `# 代码与文档复核差异包：${title}`,
    `- 工作目录：\`${resolvedCwd || "(未指定)"}\``,
    `- 打包时间：${now.toLocaleString("zh-CN", { hour12: false })}`,
    `- 仓库状态：${isGitRepo ? `Git 仓库（检测到 ${changedCount} 个变动文件）` : "非 Git 仓库，已降级为最近修改文件快照"}`,
    `- 附带规划成品：${includedPlan ? "是" : "无"} · 施工回执：${includedReceipt ? "是" : "无"} · 测试摘要：${includedTestSummary ? "是" : "无"}`,
    ""
  ];
  if (isGitRepo) {
    headerLines.push("## Git 变更状态（git status --short）\n");
    headerLines.push(formatMarkdownCodeFence(statusText || "（工作区无未提交变更）", "text"));
    headerLines.push("");
    if (diffText) {
      headerLines.push("## Git Diff 详情\n");
      headerLines.push(formatMarkdownCodeFence(diffText, "diff"));
      headerLines.push("");
    }
  }

  const parts = [headerLines.join("\n")];
  let usedBytes = Buffer.byteLength(parts[0], "utf8");

  for (const extraSec of [planSection, receiptSection, testSection]) {
    if (!extraSec) continue;
    const bytes = Buffer.byteLength(extraSec, "utf8");
    if (usedBytes + bytes <= maxTotalBytes) {
      parts.push(extraSec);
      usedBytes += bytes;
    }
  }

  if (candidateFiles.length > 0) {
    parts.push("## 变动 / 核心文件全文快照\n");
    for (let i = 0; i < candidateFiles.length; i++) {
      const f = candidateFiles[i];
      const rel = relOf(f.path);
      let rawText = "";
      try {
        rawText = f.kind === "docx" ? extractDocxText(f.path) : fs.readFileSync(f.path, "utf8");
      } catch (err) {
        skipped.push({ path: f.path, reason: `读取失败：${String(err)}` });
        continue;
      }
      if (!rawText) continue;
      const red = redactSecrets(rawText);
      redactedCount += red.count;
      const ext = f.kind === "docx" ? "text" : (path.extname(f.path).replace(/^\./, "") || "text");
      const block = `### 文件 ${i + 1}：\`${rel}\`\n\n${formatMarkdownCodeFence(red.text, ext)}\n`;
      const blockBytes = Buffer.byteLength(block, "utf8");
      if (usedBytes + blockBytes > maxTotalBytes) {
        truncatedFiles.push(rel);
        continue;
      }
      parts.push(block);
      usedBytes += blockBytes;
      includedFiles.push(rel);
    }
  }

  const bundlePath = path.join(taskDir, "01_复核差异包.md");
  fs.writeFileSync(bundlePath, parts.join("\n"), "utf8");

  const uploadFiles = [bundlePath, ...directFiles];
  if (uploadFiles.length > 10) {
    warnings.push(`随附上传文件数量达 ${uploadFiles.length} 个（超过建议上限 10 个），网页端可能拒绝或截断，建议精简范围。`);
  }

  return {
    taskDir,
    bundlePath,
    uploadFiles,
    resultFile: path.join(taskDir, "03_双子星成品.md"),
    stats: {
      isGitRepo,
      changedCount,
      diffBytes,
      diffTruncated,
      includedPlan,
      includedReceipt,
      includedTestSummary,
      includedCount: includedFiles.length,
      includedTopFiles: includedFiles.slice(0, 6),
      directCount: directFiles.length,
      skippedCount: skipped.length,
      truncatedCount: truncatedFiles.length,
      redactedCount,
      bundleBytes: fs.existsSync(bundlePath) ? fs.statSync(bundlePath).size : 0,
      warnings
    }
  };
}

export function archiveWebGeminiResult({
  resultFile,
  bundleFile = "",
  cwd,
  title,
  promptText,
  body,
  role = "none",
  verdict = "",
  sessionId = "",
  actualModel,
  actualThinking,
  webSearch,
  keepHistory,
  url,
  elapsedSec,
  packStats,
  channel = "web"
}) {
  try {
    const isDesktopChannel = channel === "desktop";
    let targetPath = resultFile;
    if (!targetPath) {
      const baseOut = resolveArchiveBaseDir(cwd);
      const dir = path.join(baseOut, `${formatTimestamp()}_${sanitizeSlug(title || promptText)}`);
      fs.mkdirSync(dir, { recursive: true });
      targetPath = path.join(dir, "03_双子星成品.md");
    } else {
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    }
    const normRole = normalizeWebGeminiRole(role) || "none";
    const isRefusal = isGenericWebGeminiRefusal(body);
    const resolvedVerdict = isRefusal ? "UNKNOWN" : (verdict || (normRole === "review" ? extractReviewVerdict(body) : "UNKNOWN"));
    const roleInfo = getWebGeminiRoleInfo(normRole);
    const meta = [
      `# Gemini 网页免费池直通成品`,
      "",
      ...(normRole !== "none" ? [`- 工作流角色：${roleInfo.name}（${normRole}）`] : []),
      ...(isRefusal ? [`- 异常标记：疑似谷歌网页版短时罐头拒答（已保留此文件，未覆盖 LATEST.json）`] : []),
      ...(resolvedVerdict && resolvedVerdict !== "UNKNOWN" ? [`- 审稿判定：VERDICT: ${resolvedVerdict}`] : []),
      `- 执行通道：${isDesktopChannel ? "官方桌面端 Gemini.app" : "专属浏览器网页版"}`,
      `- ${isDesktopChannel ? "实际模型" : "实际网页模型"}：${actualModel || "未知"}`,
      ...(actualThinking ? [`- 思考强度：${actualThinking}`] : []),
      `- 谷歌联网搜索：${isDesktopChannel ? "桌面端无开关，由模型按需自动联网" : (webSearch ? "开启" : "关闭")}`,
      `- ${isDesktopChannel ? "桌面端会话记录" : "网页会话记录"}：${keepHistory ? "保留历史" : "无痕临时对话"}`,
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
    if (!isRefusal) {
      try {
        updateLatestIndex(cwd, {
          role: normRole,
          title: title || sanitizeSlug(promptText),
          resultFile: targetPath,
          bundleFile,
          url,
          actualLabel: actualModel || "",
          verdict: resolvedVerdict,
          charCount: String(body || "").length,
          preview: body,
          sessionId,
          channel
        });
      } catch {
        // Non-fatal if index update fails
      }
    }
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
          clientInfo: { name: "dsh-web-gemini", version: "0.7.0" }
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
  const rawContinueUrl = typeof cfg.continueUrl === "string" ? cfg.continueUrl.trim() : "";
  if (rawContinueUrl && !isValidGeminiAppUrl(rawContinueUrl)) {
    throw new Error(`非法的 Gemini 续聊链接（仅允许 https://gemini.google.com/app/<id>）：${rawContinueUrl}`);
  }
  const cfgJson = JSON.stringify({
    model: cfg.model || "neon",
    thinking: cfg.thinking || "medium",
    webSearch: Boolean(cfg.webSearch),
    keepHistory: Boolean(cfg.keepHistory) || Boolean(rawContinueUrl),
    continueUrl: rawContinueUrl,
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

      const targetUrl = CFG.continueUrl || "https://gemini.google.com/app";
      const page = await browser.open(targetUrl);
      const info0 = await page.info();
      if (/accounts\.google\.com|signin|ServiceLogin/i.test(String(info0?.url || ""))) {
        return pack({
          ok: false,
          blocked: true,
          canFallbackNewChat: Boolean(CFG.continueUrl),
          reason: "Google 账号未登录或登录已过期，请在 BrowserOS neo 中完成登录后重试。",
          pageId: page.id,
          url: info0?.url || ""
        });
      }

      const ready = await page.waitForSelector('button[aria-label*="模式选择器"], button[aria-label*="上传和工具"], button[aria-label*="Upload"]', { timeout: 20000 });
      await page.waitForTime(700);
      if (CFG.continueUrl) {
        const checkInvalid = await page.evaluateInPage(() => {
          const text = document.body ? document.body.innerText || "" : "";
          const title = document.title || "";
          const notFound = /(找不到对话|找不到该对话|无法打开对话|Conversation not found|404|Page not found|无法访问此页面)/i.test(text + "\n" + title);
          return { notFound, href: location.href || "" };
        });
        const cv = checkInvalid?.value ?? checkInvalid;
        if (cv?.notFound) {
          return pack({
            ok: false,
            blocked: true,
            canFallbackNewChat: true,
            reason: "原网页对话不存在或已失效（找不到对话 / 404），请改用新对话或关闭「续聊原网页」。",
            pageId: page.id,
            url: cv?.href || info0?.url || CFG.continueUrl
          });
        }
      }
      let snap = await page.snapshot({ mode: "interactive" });
      if (!ready?.matched && !findRef(snap.text, [isRoleWith("textbox", "Gemini"), isRoleWith("textbox")])) {
        return pack({
          ok: false,
          blocked: true,
          canFallbackNewChat: Boolean(CFG.continueUrl),
          reason: "网页双子星界面未就绪（可能需要登录或遇到人机校验），已保留后台标签页供你查看。",
          pageId: page.id,
          url: snap.url || info0?.url || ""
        });
      }

      const notes = [];

      // 1. Temporary chat when keepHistory is false AND not continuing an existing chat URL
      if (!CFG.keepHistory && !CFG.continueUrl) {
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
      } else if (CFG.continueUrl) {
        notes.push("已进入原网页链接续聊");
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
      const baselineRes = await page.evaluateInPage(() => document.querySelectorAll("message-content").length);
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

          const modelResponses = Array.from(document.querySelectorAll("model-response"));
          const lastModelResp = modelResponses.length > 0 ? modelResponses[modelResponses.length - 1] : null;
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
          const hasNewTurnContainer =
            nodes.length > baseCount ||
            modelResponses.length > baseCount ||
            (baseCount === 0 && (nodes.length > 0 || modelResponses.length > 0));
          const findVisibleRetryBtn = (root) => {
            if (!root) return null;
            const btns = Array.from(root.querySelectorAll("button"));
            for (let i = btns.length - 1; i >= 0; i--) {
              const b = btns[i];
              if (!b || b.disabled || b.offsetParent === null) continue;
              if (b.closest("message-content")) continue;
              const label = (b.innerText || b.getAttribute("aria-label") || "").trim();
              if (/^(重试|Retry|Try again)$/i.test(label)) return b;
            }
            return null;
          };
          const findDetachedBannerRetryBtn = () => {
            if (lastModelResp) return null;
            const banners = Array.from(document.querySelectorAll(".banner-action-button"));
            const lastBanner = banners.length > 0 ? banners[banners.length - 1] : null;
            if (!lastBanner || lastBanner.closest("model-response")) return null;
            return findVisibleRetryBtn(lastBanner.parentElement);
          };
          const hasRetryButton = Boolean(
            hasNewTurnContainer && (findVisibleRetryBtn(lastModelResp) || findDetachedBannerRetryBtn())
          );
          let respChromeTail = "";
          if (hasNewTurnContainer && lastModelResp) {
            const fullRespText = (lastModelResp.innerText || "").trim();
            const msgRaw = lastNode ? (lastNode.innerText || "").trim() : "";
            if (msgRaw) {
              const anchor = msgRaw.slice(-80);
              const idx = fullRespText.lastIndexOf(anchor);
              respChromeTail = idx >= 0 ? fullRespText.slice(idx + anchor.length).trim() : "";
            } else {
              respChromeTail = fullRespText.slice(-300);
            }
          }
          const hasNewResponse = nodes.length > baseCount || (baseCount === 0 && text.length > 0);
          const thinkingActive = Boolean(
            document.querySelector('[aria-label*="正在思考"], [aria-label*="Thinking"], mat-progress-bar, .thinking-indicator, mat-progress-spinner')
          );
          const tailBody = bodyText.slice(-300);
          const stuckSearching = /正在搜索网络|Searching the web/i.test(tailBody);
          const errorRe = /(出现错误|出了点问题|Something went wrong|An error occurred|无法生成|请稍后重试|网络错误)/i;
          const errorBanner = Boolean(
            (respChromeTail && errorRe.test(respChromeTail)) ||
            (text.length === 0 && errorRe.test(tailBody))
          );

          return {
            blocked: false,
            url,
            isGenerating: isStopVisible,
            thinkingActive,
            stuckSearching,
            errorBanner,
            hasRetryButton,
            responseCount: nodes.length,
            hasNewResponse,
            text
          };
        }, ARG.baselineCount);
        return res?.value ?? res ?? {};
      };

      let emptyIdleHits = 0;
      let streamErrorHits = 0;
      while (Date.now() - startAt < ARG.maxWaitMs) {
        const st = await readState();
        if (st.blocked) {
          return pack({ ok: false, blocked: true, reason: st.reason, pageId: ARG.pageId, url: st.url || "" });
        }
        const curText = String(st.text || "").trim();
        const isMidStreamError = Boolean(
          st.hasRetryButton || (st.errorBanner && (st.hasNewResponse || curText.length > 0))
        );
        if (isMidStreamError) {
          streamErrorHits += 1;
          emptyIdleHits = 0;
          stableHits = 0;
          if (streamErrorHits >= 2) {
            return pack({
              ok: true,
              done: false,
              streamError: true,
              hasRetryButton: Boolean(st.hasRetryButton),
              errorBanner: Boolean(st.errorBanner),
              isGenerating: Boolean(st.isGenerating),
              pageId: ARG.pageId,
              url: st.url || "",
              partialLen: curText.length,
              partialText: curText
            });
          }
        } else {
          streamErrorHits = 0;
        }
        if (!isMidStreamError && !st.isGenerating && st.hasNewResponse && curText.length > 0) {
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
        } else if (!isMidStreamError && !st.isGenerating && curText.length === 0) {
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
        } else if (!isMidStreamError) {
          emptyIdleHits = 0;
          lastText = curText;
          stableHits = 0;
        }
        await page.waitForTime(2000);
      }

      const finalSt = await readState();
      const finalText = String(finalSt.text || "").trim();
      const finalMidStreamError = Boolean(
        finalSt.hasRetryButton || (finalSt.errorBanner && (finalSt.hasNewResponse || finalText.length > 0))
      );
      return pack({
        ok: true,
        done: false,
        streamError: finalMidStreamError,
        hasRetryButton: Boolean(finalSt.hasRetryButton),
        errorBanner: Boolean(finalSt.errorBanner),
        stalledEmpty: Boolean(!finalMidStreamError && !finalSt.isGenerating && finalText.length === 0 && emptyIdleHits >= 8),
        stuckSearching: Boolean(finalSt.stuckSearching),
        pageId: ARG.pageId,
        url: finalSt.url || "",
        isGenerating: Boolean(finalSt.isGenerating),
        thinkingActive: Boolean(finalSt.thinkingActive),
        partialLen: finalText.length,
        ...(finalMidStreamError ? { partialText: finalText } : {})
      });
    })();
  };

  return `return (${scriptBody.toString()})(${argJson});`;
}

export function buildClickRetryButtonRunCode(pageId, { disableWebSearch = true } = {}) {
  const disableSearchFlag = Boolean(disableWebSearch);
  return `
const pack = (obj) => "${RESULT_BEGIN}" + JSON.stringify(obj) + "${RESULT_END}";
try {
  const page = browser.page(${Number(pageId)});
  const res = await page.evaluateInPage((wantDisableSearch) => {
    let disabledSearch = false;
    if (wantDisableSearch) {
      const searchChip = document.querySelector(
        'button[aria-label*="取消选择“在 Google 上搜索”"], button[aria-label*="取消选择\\"在 Google 上搜索\\""], button[aria-label*="Deselect"][aria-label*="Search"]'
      );
      if (searchChip && searchChip.offsetParent !== null && !searchChip.disabled) {
        searchChip.click();
        disabledSearch = true;
      }
    }
    const findVisibleRetryBtn = (root) => {
      if (!root) return null;
      const btns = Array.from(root.querySelectorAll("button"));
      for (let i = btns.length - 1; i >= 0; i--) {
        const b = btns[i];
        if (!b || b.disabled || b.offsetParent === null) continue;
        if (b.closest("message-content")) continue;
        const label = (b.innerText || b.getAttribute("aria-label") || "").trim();
        if (/^(重试|Retry|Try again)$/i.test(label)) return b;
      }
      return null;
    };
    const modelResponses = Array.from(document.querySelectorAll("model-response"));
    const lastModelResp = modelResponses.length > 0 ? modelResponses[modelResponses.length - 1] : null;
    const banners = Array.from(document.querySelectorAll(".banner-action-button"));
    const lastBanner = banners.length > 0 ? banners[banners.length - 1] : null;
    const detachedBannerHost = (!lastModelResp && lastBanner && !lastBanner.closest("model-response"))
      ? lastBanner.parentElement
      : null;
    const retryBtn = findVisibleRetryBtn(lastModelResp) || findVisibleRetryBtn(detachedBannerHost);
    if (!retryBtn) {
      return { clicked: false, disabledSearch, url: location.href || "" };
    }
    retryBtn.click();
    return { clicked: true, disabledSearch, label: (retryBtn.innerText || "").trim(), url: location.href || "" };
  }, ${disableSearchFlag});
  const val = res?.value ?? res ?? {};
  if (val.clicked) {
    await page.waitForTime(2000);
  }
  return pack({ ok: true, ...val });
} catch (err) {
  return pack({ ok: false, clicked: false, error: String(err) });
}
`;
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
    const modelResponses = Array.from(document.querySelectorAll("model-response"));
    const lastModelResp = modelResponses.length > 0 ? modelResponses[modelResponses.length - 1] : null;
    const nodes = Array.from(document.querySelectorAll("message-content"));
    const last = nodes[nodes.length - 1];
    const panel = last ? (last.querySelector(".markdown-main-panel") || last) : null;
    const stopBtn = document.querySelector('button[aria-label*="停止"], button[aria-label*="Stop"]');
    const panelText = panel ? (panel.innerText || "").trim() : "";
    let respChromeTail = "";
    if (lastModelResp) {
      const fullResp = (lastModelResp.innerText || "").trim();
      const rawMsg = last ? (last.innerText || "").trim() : "";
      if (rawMsg) {
        const anchor = rawMsg.slice(-80);
        const idx = fullResp.lastIndexOf(anchor);
        respChromeTail = idx >= 0 ? fullResp.slice(idx + anchor.length).trim() : "";
      } else {
        respChromeTail = fullResp.slice(-300);
      }
    }
    const btns = lastModelResp ? Array.from(lastModelResp.querySelectorAll("button")) : [];
    const hasRetryButton = btns.some((b) => {
      if (!b || b.disabled || b.offsetParent === null || b.closest("message-content")) return false;
      return /^(重试|Retry|Try again)$/i.test((b.innerText || b.getAttribute("aria-label") || "").trim());
    });
    const errorRe = /(出现错误|出了点问题|Something went wrong|An error occurred|无法生成|请稍后重试|网络错误)/i;
    const errorBanner = Boolean(respChromeTail && errorRe.test(respChromeTail));
    return {
      url: location.href || "",
      hasStop: Boolean(stopBtn && stopBtn.offsetParent !== null && !stopBtn.disabled),
      hasRetryButton,
      errorBanner,
      textLen: panelText.length,
      partialText: panelText.slice(0, 8000)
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
      "01_复核差异包.md",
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
      streamError: Boolean(pollRes?.streamError),
      hasRetryButton: Boolean(pollRes?.hasRetryButton),
      partialLen: Number(pollRes?.partialLen || 0),
      ...(pollRes?.partialText ? { partialBody: cleanExtractedGeminiBody(pollRes.partialText, uploadedNames) } : {})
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

const HELD_PROCESS_LOCKS = new Map();
let exitCleanupRegistered = false;

function ensureExitLockCleanup() {
  if (exitCleanupRegistered) return;
  exitCleanupRegistered = true;
  process.once("exit", () => {
    for (const [lockPath, token] of HELD_PROCESS_LOCKS.entries()) {
      try {
        const raw = fs.readFileSync(lockPath, "utf8");
        const parsed = JSON.parse(raw);
        if (parsed?.token === token) {
          fs.unlinkSync(lockPath);
        }
      } catch {
        // Ignore cleanup failures during exit
      }
    }
    HELD_PROCESS_LOCKS.clear();
  });
}

function makeAbortError(signal) {
  if (signal?.reason instanceof Error) return signal.reason;
  if (signal?.reason !== undefined && signal?.reason !== null && String(signal.reason).trim()) {
    const err = new Error(String(signal.reason));
    err.name = "AbortError";
    return err;
  }
  const err = new Error("aborted");
  err.name = "AbortError";
  return err;
}

function sleepWithAbort(ms, signal) {
  const delay = Math.max(0, Number(ms) || 0);
  if (signal?.aborted) {
    return Promise.reject(makeAbortError(signal));
  }
  if (delay === 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(makeAbortError(signal));
    };
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener("abort", onAbort);
      resolve();
    }, delay);
    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }
  });
}

function defaultIsProcessAlive(pid) {
  const num = Number(pid);
  if (!Number.isInteger(num) || num <= 0) return false;
  try {
    process.kill(num, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

function normalizeQueueKey(rawKey) {
  const s = String(rawKey || DEFAULT_MCP_URL).trim().toLowerCase().replace(/\/+$/, "");
  return s || DEFAULT_MCP_URL;
}

function hashQueueKey(key) {
  return crypto.createHash("sha256").update(String(key)).digest("hex").slice(0, 12);
}

/**
 * Create a per-account (per BrowserOS MCP endpoint) FIFO serial queue with
 * optional cross-process lockfile coordination and gentle inter-task cooldown.
 */
export function createWebGeminiSerialQueue({
  lockDir = DEFAULT_QUEUE_LOCK_DIR,
  enableFileLock = true,
  cooldownMs = DEFAULT_WEB_GEMINI_COOLDOWN_MS,
  refusalCooldownMs = DEFAULT_WEB_GEMINI_REFUSAL_COOLDOWN_MS,
  staleLockMs = DEFAULT_STALE_LOCK_MS,
  corruptLockGraceMs = DEFAULT_CORRUPT_LOCK_GRACE_MS,
  fileLockPollMs = DEFAULT_FILE_LOCK_POLL_MS,
  heartbeatMs = DEFAULT_QUEUE_HEARTBEAT_MS,
  isProcessAlive = defaultIsProcessAlive,
  now = () => Date.now()
} = {}) {
  const buckets = new Map();

  const getBucket = (key) => {
    const k = normalizeQueueKey(key);
    let b = buckets.get(k);
    if (!b) {
      b = {
        key: k,
        active: null,
        waiters: [],
        cooldownUntil: 0,
        lastWasRefusal: false
      };
      buckets.set(k, b);
    }
    return b;
  };

  const getLockPaths = (key) => {
    const slug = hashQueueKey(key);
    return {
      lockPath: path.join(lockDir, `web-gemini-slot-${slug}.lock`),
      cooldownPath: path.join(lockDir, `web-gemini-slot-${slug}.cooldown.json`)
    };
  };

  const readCrossProcessCooldown = (cooldownPath) => {
    if (!enableFileLock || !lockDir) return { until: 0, isRefusal: false };
    try {
      const raw = fs.readFileSync(cooldownPath, "utf8");
      const parsed = JSON.parse(raw);
      const until = Number(parsed?.until) || 0;
      return { until, isRefusal: Boolean(parsed?.isRefusal) };
    } catch {
      return { until: 0, isRefusal: false };
    }
  };

  const writeCrossProcessCooldown = (cooldownPath, until, isRefusal) => {
    if (!enableFileLock || !lockDir || !(until > 0)) return;
    try {
      fs.mkdirSync(lockDir, { recursive: true });
      const tmpPath = `${cooldownPath}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify({ until, isRefusal: Boolean(isRefusal), pid: process.pid }), "utf8");
      fs.renameSync(tmpPath, cooldownPath);
    } catch {
      // Non-fatal: in-process cooldown remains active
    }
  };

  const tryAcquireFileLock = (lockPath, entry, writeLog) => {
    if (!enableFileLock || !lockDir) return { acquired: true, disabled: true, holder: null };
    try {
      fs.mkdirSync(lockDir, { recursive: true });
    } catch (err) {
      writeLog?.("web-gemini queue lockDir unavailable, falling back to in-process queue", String(err?.message || err));
      return { acquired: true, disabled: true, holder: null };
    }

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const fd = fs.openSync(lockPath, "wx", 0o600);
        try {
          const payload = JSON.stringify({
            token: entry.token,
            pid: process.pid,
            label: entry.label,
            key: entry.key,
            createdAt: now()
          });
          fs.writeFileSync(fd, payload, "utf8");
        } finally {
          fs.closeSync(fd);
        }
        ensureExitLockCleanup();
        HELD_PROCESS_LOCKS.set(lockPath, entry.token);
        return { acquired: true, disabled: false, holder: null };
      } catch (err) {
        if (err?.code !== "EEXIST") {
          writeLog?.("web-gemini queue lockfile error, falling back to in-process queue", String(err?.message || err));
          return { acquired: true, disabled: true, holder: null };
        }
        // Inspect existing lock for stale/dead owner
        let holder = null;
        let shouldReclaim = false;
        let reclaimReason = "";
        try {
          const raw = fs.readFileSync(lockPath, "utf8");
          const parsed = JSON.parse(raw);
          holder = parsed;
          const age = now() - (Number(parsed?.createdAt) || 0);
          const ownerPid = Number(parsed?.pid);
          if (ownerPid > 0 && ownerPid !== process.pid && !isProcessAlive(ownerPid)) {
            shouldReclaim = true;
            reclaimReason = `dead-pid:${ownerPid}`;
          } else if (staleLockMs > 0 && age > staleLockMs) {
            shouldReclaim = true;
            reclaimReason = `stale-age:${Math.round(age / 1000)}s`;
          }
        } catch (readErr) {
          if (readErr?.code === "ENOENT") {
            continue;
          }
          try {
            const st = fs.statSync(lockPath);
            if (now() - st.mtimeMs > corruptLockGraceMs) {
              shouldReclaim = true;
              reclaimReason = "corrupt-lock";
            }
          } catch (statErr) {
            if (statErr?.code === "ENOENT") continue;
          }
        }
        if (shouldReclaim) {
          try {
            fs.unlinkSync(lockPath);
            writeLog?.("web-gemini queue reclaimed stale lockfile", { lockPath, reason: reclaimReason });
          } catch (unlinkErr) {
            if (unlinkErr?.code !== "ENOENT") {
              return { acquired: false, disabled: false, holder };
            }
          }
          continue;
        }
        return { acquired: false, disabled: false, holder };
      }
    }
    return { acquired: false, disabled: false, holder: null };
  };

  const releaseFileLock = (lockPath, token) => {
    if (!lockPath || !token) return;
    if (HELD_PROCESS_LOCKS.get(lockPath) === token) {
      HELD_PROCESS_LOCKS.delete(lockPath);
    }
    try {
      const raw = fs.readFileSync(lockPath, "utf8");
      const parsed = JSON.parse(raw);
      if (parsed?.token === token) {
        fs.unlinkSync(lockPath);
      }
    } catch {
      // Already removed or unreadable
    }
  };

  const pumpBucket = (bucket) => {
    if (bucket.active) return;
    while (bucket.waiters.length > 0) {
      const next = bucket.waiters.shift();
      if (next.cancelled) continue;
      bucket.active = next.entry;
      next.resolve();
      return;
    }
  };

  async function* acquire({ key = DEFAULT_MCP_URL, label = "网页直通任务", signal, writeLog } = {}) {
    if (signal?.aborted) {
      throw makeAbortError(signal);
    }
    const bucket = getBucket(key);
    const token = `${process.pid}-${now()}-${Math.random().toString(36).slice(2, 10)}`;
    const cleanLabel = String(label || "网页直通任务").trim() || "网页直通任务";
    const entry = { token, key: bucket.key, label: cleanLabel, startedAt: now() };
    const { lockPath, cooldownPath } = getLockPaths(bucket.key);

    let waiter = null;
    let activeClaimed = false;
    let fileLockHeld = false;
    let handedOff = false;
    const waitStartedAt = now();
    let didWait = false;

    const releaseInProcess = () => {
      if (!activeClaimed) return;
      activeClaimed = false;
      if (bucket.active?.token === token) {
        bucket.active = null;
        pumpBucket(bucket);
      }
    };

    const removeWaiter = () => {
      if (!waiter) return;
      waiter.cancelled = true;
      const idx = bucket.waiters.indexOf(waiter);
      if (idx >= 0) bucket.waiters.splice(idx, 1);
      waiter = null;
    };

    try {
      // 1. In-process strict FIFO queue
      if (!bucket.active && bucket.waiters.length === 0) {
        bucket.active = entry;
        activeClaimed = true;
      } else {
        didWait = true;
        let resolveWait;
        const turnPromise = new Promise((resolve) => {
          resolveWait = resolve;
        });
        waiter = {
          entry,
          cancelled: false,
          resolve: () => {
            activeClaimed = true;
            waiter = null;
            resolveWait();
          }
        };
        bucket.waiters.push(waiter);
        const pos = bucket.waiters.length;
        const holderDesc = bucket.active?.label || "前序任务";
        writeLog?.("web-gemini queue waiting (in-process)", {
          key: bucket.key,
          label: cleanLabel,
          position: pos,
          holder: holderDesc
        });
        yield {
          kind: "progress",
          text: `🚦 已有网页直通任务正在运行（${holderDesc}），当前排在第 ${pos} 位自动等待，避免同账号并发触发风控…\n`
        };

        while (!activeClaimed) {
          if (signal?.aborted) {
            throw makeAbortError(signal);
          }
          let abortHandler = null;
          let hbTimer = null;
          const raceOutcome = await new Promise((resolve, reject) => {
            const cleanup = () => {
              if (hbTimer) clearTimeout(hbTimer);
              if (signal && abortHandler) signal.removeEventListener("abort", abortHandler);
            };
            turnPromise.then(() => {
              cleanup();
              resolve("acquired");
            });
            if (signal) {
              abortHandler = () => {
                cleanup();
                reject(makeAbortError(signal));
              };
              if (signal.aborted) {
                abortHandler();
                return;
              }
              signal.addEventListener("abort", abortHandler, { once: true });
            }
            if (heartbeatMs > 0) {
              hbTimer = setTimeout(() => {
                cleanup();
                resolve("heartbeat");
              }, heartbeatMs);
            }
          });
          if (raceOutcome === "heartbeat" && !activeClaimed) {
            const curPos = waiter ? Math.max(1, bucket.waiters.indexOf(waiter) + 1) : 1;
            const curHolder = bucket.active?.label || "前序任务";
            const waitedSec = Math.max(1, Math.round((now() - waitStartedAt) / 1000));
            yield {
              kind: "progress",
              text: `⏳ 仍在排队等待网页空闲（已等 ${waitedSec} 秒 · 当前第 ${curPos} 位 · 运行中：${curHolder}）…\n`
            };
          }
        }
      }

      // 2. Cross-process lockfile coordination (DSH + CLI sharing same BrowserOS account)
      let announcedCrossProc = false;
      let lastCrossProcHb = now();
      for (;;) {
        if (signal?.aborted) {
          throw makeAbortError(signal);
        }
        const res = tryAcquireFileLock(lockPath, entry, writeLog);
        if (res.acquired) {
          fileLockHeld = !res.disabled;
          break;
        }
        didWait = true;
        const holderLabel = res.holder?.label
          ? `${res.holder.label}${res.holder?.pid ? ` (PID ${res.holder.pid})` : ""}`
          : (res.holder?.pid ? `PID ${res.holder.pid}` : "其他进程任务");
        if (!announcedCrossProc) {
          announcedCrossProc = true;
          lastCrossProcHb = now();
          writeLog?.("web-gemini queue waiting (cross-process)", {
            key: bucket.key,
            label: cleanLabel,
            holder: holderLabel
          });
          yield {
            kind: "progress",
            text: `🚦 检测到本机另一个进程正在使用同一网页账号（${holderLabel}），已自动排队等待，避免并发触发风控…\n`
          };
        } else if (heartbeatMs > 0 && now() - lastCrossProcHb >= heartbeatMs) {
          lastCrossProcHb = now();
          const waitedSec = Math.max(1, Math.round((now() - waitStartedAt) / 1000));
          yield {
            kind: "progress",
            text: `⏳ 仍在等待另一进程的网页任务完成（已等 ${waitedSec} 秒 · 占用方：${holderLabel}）…\n`
          };
        }
        await sleepWithAbort(Math.max(15, Number(fileLockPollMs) || DEFAULT_FILE_LOCK_POLL_MS), signal);
      }

      if (didWait) {
        const waitedSec = Math.max(1, Math.round((now() - waitStartedAt) / 1000));
        yield {
          kind: "progress",
          text: `🟢 前序网页任务已结束，轮到当前任务执行（排队耗时 ${waitedSec} 秒）。\n`
        };
      }

      // 3. Gentle inter-task cooldown buffer to reduce rapid tab-opening bursts
      const extCooldown = readCrossProcessCooldown(cooldownPath);
      const effectiveUntil = Math.max(bucket.cooldownUntil, extCooldown.until);
      const prevWasRefusal = extCooldown.until > bucket.cooldownUntil
        ? extCooldown.isRefusal
        : bucket.lastWasRefusal;
      const remainMs = effectiveUntil - now();
      if (remainMs > 0) {
        const remainSec = Math.max(1, Math.ceil(remainMs / 1000));
        writeLog?.("web-gemini queue cooldown buffer", {
          key: bucket.key,
          label: cleanLabel,
          remainMs,
          prevWasRefusal
        });
        yield {
          kind: "progress",
          text: prevWasRefusal
            ? `🫧 上一个网页任务刚遇到短时罐头拒答，温和缓冲 ${remainSec} 秒后自动发送（若仍秒拒建议歇 15～20 分钟再试）…\n`
            : `🫧 上一个网页任务刚结束，为避免连续开页触发风控，温和缓冲 ${remainSec} 秒后自动发送…\n`
        };
        await sleepWithAbort(remainMs, signal);
      }

      let released = false;
      const release = (outcome = {}) => {
        if (released) return;
        released = true;
        if (outcome?.touchedBrowser) {
          const isRefusal = Boolean(outcome?.isRefusal);
          const gap = Math.max(0, Number(isRefusal ? refusalCooldownMs : cooldownMs) || 0);
          if (gap > 0) {
            const until = now() + gap;
            if (until >= bucket.cooldownUntil) {
              bucket.cooldownUntil = until;
              bucket.lastWasRefusal = isRefusal;
            }
            writeCrossProcessCooldown(cooldownPath, bucket.cooldownUntil, bucket.lastWasRefusal);
          }
        }
        if (fileLockHeld) {
          fileLockHeld = false;
          releaseFileLock(lockPath, token);
        }
        releaseInProcess();
      };

      handedOff = true;
      return {
        token,
        key: bucket.key,
        waitedMs: didWait ? Math.max(0, now() - waitStartedAt) : 0,
        release
      };
    } finally {
      if (!handedOff) {
        removeWaiter();
        if (fileLockHeld) {
          fileLockHeld = false;
          releaseFileLock(lockPath, token);
        }
        releaseInProcess();
      }
    }
  }

  const getStatus = (key = DEFAULT_MCP_URL) => {
    const k = normalizeQueueKey(key);
    const b = buckets.get(k);
    if (!b) {
      return { key: k, busy: false, activeLabel: "", waitingCount: 0, cooldownRemainMs: 0 };
    }
    return {
      key: k,
      busy: Boolean(b.active),
      activeLabel: b.active?.label || "",
      waitingCount: b.waiters.filter((w) => !w.cancelled).length,
      cooldownRemainMs: Math.max(0, b.cooldownUntil - now())
    };
  };

  return { acquire, getStatus };
}

const defaultWebGeminiQueue = createWebGeminiSerialQueue();

export const WEB_GEMINI_TRANSPORTS = Object.freeze(["auto", "desktop", "web"]);

export function normalizeWebGeminiTransport(raw) {
  const v = String(raw ?? "").trim().toLowerCase();
  if (!v) return "";
  if (["auto", "自动"].includes(v)) return "auto";
  if (["desktop", "app", "桌面", "桌面端"].includes(v)) return "desktop";
  if (["web", "browser", "网页", "网页端", "网页版"].includes(v)) return "web";
  return "";
}

/** 通道优先级：显式参数 / state.transport > 环境变量 DSH_GEMINI_TRANSPORT > auto。 */
export function resolveWebGeminiTransport({ transport = "", state = null, env = process.env } = {}) {
  return (
    normalizeWebGeminiTransport(transport) ||
    normalizeWebGeminiTransport(state?.transport) ||
    normalizeWebGeminiTransport(env?.DSH_GEMINI_TRANSPORT) ||
    "auto"
  );
}

export function describeWebGeminiChannel(channel) {
  return channel === "desktop" ? "官方桌面端 Gemini.app" : "专属浏览器网页版（BrowserOS neo）";
}

export function getDefaultWebGeminiQueueStatus(mcpUrl = DEFAULT_MCP_URL) {
  return defaultWebGeminiQueue.getStatus(mcpUrl);
}

/**
 * End-to-end direct Web Gemini execution generator.
 * Yields:
 *   { kind: "progress", text: string }
 *   { kind: "done", body, role, verdict, actualLabel, url, resultFile, bundleFile, latestIndexFile, elapsedSec, packStats }
 *   { kind: "blocked", reason, pageId, url, canFallbackNewChat }
 */
export async function* executeWebGeminiDirect({
  promptText,
  historyContext = "",
  cwd = "",
  state,
  sessionId = "",
  files = [],
  includeGitDiff = false,
  testSummary = "",
  continueUrl = "",
  imageFiles = [],
  mcpConfigPath,
  serverUrl,
  clientFactory,
  serialQueue = defaultWebGeminiQueue,
  bypassQueue = false,
  signal,
  maxPollRounds = 22,
  extraStreamingRounds = 4,
  pollWindowMs = 42_000,
  maxRefusalRetries = 1,
  refusalRetryDelayMs = 3_000,
  maxStreamErrorRetries = 1,
  maxStalledPartialRounds = 4,
  transport = "",
  allowWebHydrogenFallback = true,
  desktopRunner = runGeminiDesktop,
  desktopChecker = checkGeminiDesktopAvailable,
  execCua,
  env = process.env,
  writeLog = () => {}
}) {
  const transportMode = resolveWebGeminiTransport({ transport, state, env });
  const roleId = normalizeWebGeminiRole(state?.role) || "none";
  const roleInfo = getWebGeminiRoleInfo(roleId);
  const modelName = state?.modelInfo?.name || state?.model || "4 Neon";
  const thinkingLabel = state?.model === "auto" ? "" : (state?.thinkingInfo?.label || state?.thinking || "中");
  const targetDesc = thinkingLabel ? `${modelName} · 思考 ${thinkingLabel}` : modelName;
  const roleDesc = roleId !== "none" ? ` · 角色「${roleInfo.label}」` : "";

  yield {
    kind: "progress",
    text: `🌐 已切换直通「Gemini 网页免费池（${targetDesc}${roleDesc}${state?.webSearch ? " · 联网" : ""}）」，彻底绕开反重力，不消耗 AGY 额度。通道策略：${transportMode === "auto" ? "自动（官方桌面端优先，网页版备用）" : transportMode === "desktop" ? "仅官方桌面端" : "仅网页版"}。\n`
  };

  // Resolve continue-chat URL if requested
  const explicitUrl = typeof continueUrl === "string" ? continueUrl.trim() : "";
  if (explicitUrl && !isValidGeminiAppUrl(explicitUrl)) {
    yield {
      kind: "blocked",
      reason: `非法的续聊链接格式（仅允许 https://gemini.google.com/app/<id>）：${explicitUrl}`,
      pageId: null,
      url: explicitUrl
    };
    return;
  }

  let resolvedContinueUrl = explicitUrl;
  const wantContinue = Boolean(explicitUrl) || Boolean(state?.continueChat);
  if (!resolvedContinueUrl && state?.continueChat) {
    const candStateUrl = typeof state?.lastChatUrl === "string" ? state.lastChatUrl.trim() : "";
    const candIdxUrl = cwd ? String(readLatestIndex(cwd)?.lastChatUrl || "").trim() : "";
    if (isValidGeminiAppUrl(candStateUrl)) {
      resolvedContinueUrl = candStateUrl;
    } else if (isValidGeminiAppUrl(candIdxUrl)) {
      resolvedContinueUrl = candIdxUrl;
    } else {
      yield {
        kind: "progress",
        text: "ℹ️ 已开启「续聊原网页」，但暂未找到有效的历史对话链接，本次将优雅降级为新开对话。\n"
      };
    }
  }
  const effectiveKeepHistory = Boolean(state?.keepHistory) || Boolean(resolvedContinueUrl);

  // Step 1: Material packing (explicit files / review diff bundle / full project)
  const cleanHistoryContext = sanitizeHistoryForWebGemini(historyContext).trim();
  const packPromptHint = `${String(promptText || "")}\n${cleanHistoryContext.slice(0, 800)}`;
  const explicitFiles = Array.isArray(files)
    ? files
        .map((f) => (f ? (path.isAbsolute(f) ? f : path.resolve(cwd || process.cwd(), f)) : ""))
        .filter((f) => f && fs.existsSync(f))
    : [];
  const useReviewPack = Boolean(includeGitDiff) || (roleId === "review" && explicitFiles.length === 0);
  const uploadFiles = [];
  let packResult = null;

  if (useReviewPack) {
    yield {
      kind: "progress",
      text: "📦 正在采集复核差异包（Git 状态/Diff + 变动文件 + 规划成品/施工回执/测试摘要，并自动脱敏）…\n"
    };
    packResult = packReviewMaterials({
      cwd,
      title: path.basename(cwd || "代码复核"),
      extraFiles: explicitFiles,
      testSummary
    });
    for (const f of packResult.uploadFiles) uploadFiles.push(f);
    const sizeKb = Math.max(1, Math.round((packResult.stats.bundleBytes || 0) / 1024));
    yield {
      kind: "progress",
      text: `📦 复核包已就绪（${packResult.stats.isGitRepo ? `Git 仓库 · ${packResult.stats.changedCount} 个变动文件` : "非 Git 快照模式"} · 收录 ${packResult.stats.includedCount} 份全文 · 约 ${sizeKb} KB` +
        (packResult.stats.includedPlan ? " · 含规划方案" : "") +
        (packResult.stats.includedReceipt ? " · 含施工回执" : "") +
        (packResult.stats.includedTestSummary ? " · 含测试摘要" : "") +
        (packResult.stats.redactedCount > 0 ? ` · 已脱敏 ${packResult.stats.redactedCount} 处` : "") +
        "）。\n"
    };
  } else if (explicitFiles.length > 0) {
    yield {
      kind: "progress",
      text: `📦 正在精准脱敏打包指定 ${explicitFiles.length} 个文件（不盲扫全仓）…\n`
    };
    packResult = packProjectMaterials({
      targets: explicitFiles,
      cwd,
      title: path.basename(cwd || "指定文件分析"),
      promptHint: packPromptHint
    });
    for (const f of packResult.uploadFiles) uploadFiles.push(f);
    const sizeKb = Math.max(1, Math.round((packResult.stats.bundleBytes || 0) / 1024));
    yield {
      kind: "progress",
      text: `📦 打包完成：共收录 ${packResult.stats.includedCount} 份文本 + ${packResult.stats.directCount} 份原件（约 ${sizeKb} KB${packResult.stats.redactedCount > 0 ? `，已脱敏 ${packResult.stats.redactedCount} 处` : ""}）。\n`
    };
  } else {
    const attachDecision = shouldAttachProjectContext(promptText, state?.attachProject, cwd);
    if (attachDecision.attach) {
      yield {
        kind: "progress",
        text: `📦 ${attachDecision.reason}，正在本地脱敏打包源码与文档（自动跳过 .git / node_modules 与密钥文件）…\n`
      };
      packResult = packProjectMaterials({
        targets: attachDecision.targets,
        cwd,
        title: path.basename(cwd || "项目分析"),
        promptHint: packPromptHint,
        ...(transportMode !== "web" ? { maxChars: DESKTOP_SAFE_PACK_CHARS } : {})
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
          (packResult.stats.truncatedCount > 0
            ? `，超容略过 ${packResult.stats.truncatedCount} 份${packResult.stats.cappedForDesktop ? "低优先级参考文件以适配官方桌面端" : ""}`
            : "") +
          `）${topPreview ? ` · 含：${topPreview}${packResult.stats.includedCount > 4 ? " 等" : ""}` : ""}。\n`
      };
    }
  }

  for (const w of packResult?.stats?.warnings || []) {
    yield { kind: "progress", text: `⚠️ ${w}\n` };
  }

  for (const img of imageFiles) {
    if (img && fs.existsSync(img) && IMAGE_EXTS.has(path.extname(img).toLowerCase()) && !uploadFiles.includes(img)) {
      uploadFiles.push(img);
    }
  }

  // Avoid webSearch conflict when attaching a large local code bundle for internal analysis
  let effectiveWebSearch = Boolean(state?.webSearch);
  if (
    effectiveWebSearch &&
    roleId !== "research" &&
    Number(packResult?.stats?.bundleBytes || 0) >= 250 * 1024 &&
    !EXTERNAL_SEARCH_INTENT_RE.test(String(promptText || ""))
  ) {
    effectiveWebSearch = false;
    yield {
      kind: "progress",
      text: "💡 检测到随附大体积本地材料包且提问聚焦内部实现，已自动关闭本次联网搜索以防触发谷歌网页端秒拒。\n"
    };
  }

  // Auto-supplement latest valid plan/result context for short or subjectless follow-up prompts
  let autoLatestContext = "";
  const rawPromptTrimmed = String(promptText || "").trim();
  const compactPromptLen = rawPromptTrimmed.replace(/\s+/g, "").length;
  const isShortOrSubjectless = compactPromptLen <= 45 || SHORT_FOLLOWUP_PREFIX_RE.test(rawPromptTrimmed);
  if (!resolvedContinueUrl && !cleanHistoryContext && cwd && isShortOrSubjectless) {
    const latestRec = readLatestIndex(cwd)?.latest;
    const latestSnippet = extractLatestBodySnippet(latestRec, 600);
    if (latestSnippet) {
      const latestTitle = String(latestRec?.title || "").trim();
      autoLatestContext = [
        "【前序方案背景（自动补齐，供理解当前追问语境）】",
        ...(latestTitle ? [`主题：${latestTitle}`] : []),
        latestSnippet,
        ""
      ].join("\n");
    }
  }

  const wrappedPrompt = wrapPromptWithRole(promptText, roleId, {
    hasAttachedMaterials: uploadFiles.length > 0
  });
  const needsFreeChatGuardrail =
    roleId === "none" &&
    (uploadFiles.length > 0 ||
      Boolean(cleanHistoryContext) ||
      Boolean(autoLatestContext) ||
      FREE_CHAT_RISK_ACTION_RE.test(rawPromptTrimmed));

  const finalPromptParts = [];
  if (needsFreeChatGuardrail) {
    finalPromptParts.push(FREE_CHAT_ADVISOR_GUARDRAIL);
  }
  if (cleanHistoryContext && !resolvedContinueUrl) {
    finalPromptParts.push(`【前文对话背景（仅供参考，请重点回答下方的当前问题）】\n${cleanHistoryContext}\n`);
  } else if (autoLatestContext) {
    finalPromptParts.push(autoLatestContext);
  }
  finalPromptParts.push(wrappedPrompt);
  const desktopPrompt = finalPromptParts.join("\n").trim();
  if (uploadFiles.length > 0) {
    const names = uploadFiles.map((f) => path.basename(f)).join("、");
    finalPromptParts.push(`\n（已随附上传本地脱敏文件：${names}，请直接基于随附文件内容作答）`);
  }
  const finalPrompt = finalPromptParts.join("\n").trim();

  // Step 2: Acquire per-account serial queue slot & connect BrowserOS neo MCP
  const mcpUrl = serverUrl || resolveBrowserOsMcpUrl(mcpConfigPath);
  const projectLabel = path.basename(cwd || "") || "自由对话";
  const taskLabel = `${projectLabel} · ${targetDesc}`;

  let queueSlot = null;
  let slotGen = null;
  const queueOutcome = { touchedBrowser: false, isRefusal: false };

  try {
    if (!bypassQueue && serialQueue && typeof serialQueue.acquire === "function") {
      slotGen = serialQueue.acquire({
        key: mcpUrl,
        label: taskLabel,
        signal,
        writeLog
      });
      for (;;) {
        const step = await slotGen.next();
        if (step.done) {
          queueSlot = step.value;
          slotGen = null;
          break;
        }
        if (step.value) {
          yield step.value;
        }
      }
    }

    const execStartedAt = Date.now();
    let channel = "web";
    let fallbackReason = "";
    let desktopOk = null;
    let client = null;
    let pageId = null;
    let actualLabel = parseActualModelLabel("", modelName, thinkingLabel);
    let finalBody = "";
    let finalUrl = "";
    let finalThinkingLabel = thinkingLabel;
    let done = false;
    let finalWebSearch = effectiveWebSearch;
    let finalKeepHistory = effectiveKeepHistory;
    let finalContinueUrl = resolvedContinueUrl;

    // ── 通道一：官方桌面端 Gemini.app（auto 优先 / desktop 强制），失败时 auto 平滑回退网页版 ──
    if (transportMode !== "web") {
      let desktopFailReason = "";
      let desktopHardFail = false;
      if (resolvedContinueUrl) {
        desktopFailReason = "指定了网页续聊链接，官方桌面端无法按链接精确定位续聊";
      } else {
        let avail = null;
        try {
          avail = await desktopChecker({ execCua, signal });
        } catch (err) {
          avail = { available: false, reason: err instanceof Error ? err.message : String(err) };
        }
        if (!avail?.available) desktopFailReason = avail?.reason || "官方桌面端当前不可用";
      }
      if (!desktopFailReason) {
        queueOutcome.touchedBrowser = true;
        if (state?.webSearch) {
          yield { kind: "progress", text: "ℹ️ 官方桌面端没有联网搜索开关，由 Gemini 按需自动联网，本次忽略「联网搜索」开关。\n" };
        }
        yield { kind: "progress", text: `🖥️ 正在通过官方桌面端 Gemini.app 纯后台执行（${effectiveKeepHistory ? "保留历史" : "无痕临时对话"}），配置 ${targetDesc}…\n` };
        let dres = null;
        try {
          for await (const dev of desktopRunner({
            promptText: desktopPrompt,
            model: state?.model || "neon",
            thinking: state?.thinking || "medium",
            keepHistory: effectiveKeepHistory,
            uploadFiles,
            redactText: (t) => redactSecrets(t).text,
            signal,
            ...(execCua ? { execCua } : {})
          })) {
            if (dev?.kind === "progress" && dev.text) yield { kind: "progress", text: dev.text };
            else if (dev?.kind === "result") dres = dev;
          }
        } catch (err) {
          if (signal?.aborted) throw err;
          dres = { ok: false, fallbackToWeb: true, reason: `桌面端异常：${err instanceof Error ? err.message : String(err)}` };
        }
        writeLog("web-gemini desktop result", { ok: dres?.ok, fallbackToWeb: dres?.fallbackToWeb, reason: dres?.reason });
        if (dres?.ok && dres.body) {
          const cleaned = cleanExtractedGeminiBody(dres.body, []);
          if (transportMode === "auto" && isGenericWebGeminiRefusal(cleaned)) {
            desktopFailReason = "官方桌面端返回了疑似罐头拒答";
          } else {
            desktopOk = dres;
            channel = "desktop";
            finalBody = cleaned || dres.body;
            actualLabel = dres.actualLabel || actualLabel;
            finalWebSearch = false;
            finalKeepHistory = effectiveKeepHistory;
            finalContinueUrl = "";
            done = true;
          }
        } else {
          desktopFailReason = dres?.reason || "官方桌面端未能返回结果";
          desktopHardFail = dres?.fallbackToWeb === false;
          if (dres?.partialBody) {
            desktopFailReason += `\n\n#### 已生成的部分正文（供参考，未写入 \`LATEST.json\`）\n\n${String(dres.partialBody).slice(0, 4000)}`;
          }
        }
      }
      if (!desktopOk) {
        if (transportMode === "desktop" || desktopHardFail) {
          yield {
            kind: "blocked",
            reason: `官方桌面端 Gemini.app 未能完成${transportMode === "desktop" ? "（当前为「仅桌面端」模式，不回退网页版）" : ""}：${desktopFailReason}。本次未消耗反重力额度。`,
            pageId: null,
            url: "",
            channel: "desktop"
          };
          return;
        }
        fallbackReason = desktopFailReason;
        yield { kind: "progress", text: `↩️ 官方桌面端暂不可用，自动回退到专属浏览器网页版：${desktopFailReason}\n` };
      }
    }

    if (channel === "web") {
    client = typeof clientFactory === "function"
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

    // Step 3 & Step 4: Submit & poll (with bounded silent retry on fast boilerplate refusal inside same queue slot)
    const retryBudget = Math.max(0, Number(maxRefusalRetries) || 0);
    const requestedModel = String(state?.model || "neon").toLowerCase();
    const hydrogenFallbackEligible =
      allowWebHydrogenFallback &&
      transportMode === "auto" &&
      Boolean(fallbackReason) &&
      (requestedModel === "carbon" || requestedModel === "neon");
    let hydrogenActive = false;
    let loopMax = retryBudget;

    for (let attempt = 0; attempt <= loopMax; attempt++) {
      const isRetry = attempt > 0;
      const attemptStartedAt = Date.now();
      const attemptContinueUrl = isRetry ? "" : resolvedContinueUrl;
      const attemptKeepHistory = isRetry ? Boolean(state?.keepHistory) : effectiveKeepHistory;
      const attemptWebSearch = isRetry ? false : effectiveWebSearch;
      const attemptPrompt = isRetry
        ? (finalPrompt.startsWith(FREE_CHAT_ADVISOR_GUARDRAIL)
            ? finalPrompt
            : `${FREE_CHAT_ADVISOR_GUARDRAIL}\n${finalPrompt}`)
        : finalPrompt;

      finalWebSearch = attemptWebSearch;
      finalKeepHistory = attemptKeepHistory;
      finalContinueUrl = attemptContinueUrl;

      yield {
        kind: "progress",
        text: `🧭 正在后台打开 ${attemptContinueUrl ? "原网页对话续聊" : "gemini.google.com"}（${attemptKeepHistory ? "保留网页记录" : "无痕临时对话"}），配置 ${targetDesc}${uploadFiles.length > 0 ? ` 并静默上传 ${uploadFiles.length} 份附件` : ""}…\n`
      };

      queueOutcome.touchedBrowser = true;
      let setupRes;
      try {
        setupRes = await client.runScript(
          buildSetupAndSendRunCode({
            model: hydrogenActive ? "hydrogen" : (state?.model || "neon"),
            thinking: hydrogenActive ? "high" : (state?.thinking || "medium"),
            webSearch: attemptWebSearch,
            keepHistory: attemptKeepHistory,
            continueUrl: attemptContinueUrl,
            uploadFiles,
            promptText: attemptPrompt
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
          url: setupRes?.url || "",
          canFallbackNewChat: Boolean(setupRes?.canFallbackNewChat)
        };
        return;
      }

      pageId = setupRes.pageId;
      actualLabel = hydrogenActive
        ? parseActualModelLabel(setupRes.actualPickerLine, "4 Hydrogen", "高")
        : parseActualModelLabel(setupRes.actualPickerLine, modelName, thinkingLabel);
      if (hydrogenActive) finalThinkingLabel = "高";
      writeLog("web-gemini submitted", {
        pageId,
        attempt,
        role: roleId,
        continueUrl: attemptContinueUrl || "(new)",
        webSearch: attemptWebSearch,
        actualLabel,
        uploaded: setupRes.uploadedNames,
        notes: setupRes.notes
      });

      yield {
        kind: "progress",
        text: `🚀 已成功提交给网页双子星（实测生效：**${actualLabel}**${roleId !== "none" ? ` · 角色：${roleInfo.label}` : ""}${setupRes.uploadedNames?.length ? ` · 已挂载附件：${setupRes.uploadedNames.join("、")}` : ""}），正在等待网页端思考与输出…\n`
      };

      finalBody = "";
      finalUrl = "";
      done = false;

      let totalRounds = maxPollRounds;
      let extendedStreaming = false;
      let streamErrorRetries = 0;
      const streamRetryBudget = Math.max(0, Number(maxStreamErrorRetries) || 0);
      const stalledPartialLimit = Math.max(0, Number(maxStalledPartialRounds) || 0);
      let lastPartialLen = 0;
      let stalledPartialRounds = 0;
      let lastProgressGrew = false;
      const formatPartialNote = (rawPartial) => {
        const cleaned = cleanExtractedGeminiBody(rawPartial || "", setupRes.uploadedNames);
        if (!cleaned) return { partialBody: "", snippet: "" };
        const preview = cleaned.length > 4000
          ? `${cleaned.slice(0, 4000)}\n\n…（已截断，完整半截正文共 ${cleaned.length} 字，可在后台标签页查看）`
          : cleaned;
        return {
          partialBody: cleaned,
          snippet: `\n\n#### 已生成的部分正文（供参考，未写入 \`LATEST.json\`）\n\n${preview}`
        };
      };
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
          if (pollRes?.streamError) {
            const errPartialLen = Number(pollRes?.partialLen || 0);
            if (pollRes.hasRetryButton && streamErrorRetries < streamRetryBudget) {
              streamErrorRetries += 1;
              yield {
                kind: "progress",
                text: `⚠️ 检测到网页端中途报错中断（${errPartialLen > 0 ? `已输出约 ${errPartialLen} 字` : "尚无正文"}${pollRes.isGenerating ? "，停止按钮处于假死状态" : ""}），正在自动点击页面「重试」按钮尝试挽回（第 ${streamErrorRetries}/${streamRetryBudget} 次）…\n`
              };
              let retryClick = null;
              try {
                retryClick = await client.runScript(
                  buildClickRetryButtonRunCode(pageId, { disableWebSearch: true }),
                  { timeout: 15_000, signal }
                );
              } catch {}
              if (retryClick?.ok && retryClick.clicked) {
                writeLog("web-gemini mid-stream error retry clicked", {
                  pageId,
                  attempt,
                  retry: streamErrorRetries,
                  errPartialLen,
                  disabledSearch: Boolean(retryClick.disabledSearch)
                });
                lastPartialLen = 0;
                stalledPartialRounds = 0;
                lastProgressGrew = false;
                yield {
                  kind: "progress",
                  text: `🔄 已触发页面「重试」${retryClick.disabledSearch ? "（并已顺手取消联网搜索）" : ""}，继续等待完整输出…\n`
                };
                continue;
              }
            }
            const { partialBody, snippet } = formatPartialNote(pollRes.partialText);
            writeLog("web-gemini mid-stream error stopped", {
              pageId,
              attempt,
              streamErrorRetries,
              partialLen: partialBody.length || errPartialLen,
              isGenerating: Boolean(pollRes.isGenerating),
              hasRetryButton: Boolean(pollRes.hasRetryButton)
            });
            yield {
              kind: "blocked",
              reason: `Google 网页端本次生成中途报错中断（${pollRes.isGenerating ? "检测到「停止回答」按钮假死滞留，但页面已弹出报错/重试提示" : "页面已弹出报错提示"}，${streamErrorRetries > 0 ? `已自动点击「重试」${streamErrorRetries} 次仍未恢复` : "已立即止损避免白等与长期占锁"}）。建议关闭「联网搜索」后重新发起，或在后台标签页手动点「重试」。${snippet}`,
              pageId,
              url: pollRes.url || "",
              partialBody,
              resultFile: packResult?.resultFile || ""
            };
            return;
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
            if (reloadCheck?.ok && !reloadCheck.hasRetryButton && !reloadCheck.errorBanner && (reloadCheck.textLen > 0 || reloadCheck.hasStop)) {
              yield { kind: "progress", text: `✅ 刷新后恢复检测到输出，继续抓取完整正文…\n` };
              continue;
            }
            const curUrl = reloadCheck?.url || pollRes.url || "";
            const noChatIdCreated = !/\/app\/[a-z0-9]+/i.test(curUrl);
            const failReason = pollRes.stuckSearching
              ? "Google 网页端在「正在搜索网络」阶段发生静默断流（刷新后无输出，历史记录可能显示审核失败）。建议**关闭「联网搜索」开关**后重试，审核本地大项目时通常无需联网。"
              : (!effectiveWebSearch && noChatIdCreated
                ? "Google 网页端本次请求在深度思考阶段被服务端静默掐断（未生成对话记录且刷新后无正文；本次已关闭联网，大概率因随附材料体积过大或含高敏词条触发网页端超时/风控）。建议精简附带文件或改走官方桌面端。"
                : "Google 网页端本次请求发生静默中断（停止按钮已消失且刷新后无正文），已立即止损避免白等。建议重试或关闭「联网搜索」后再发。");
            yield {
              kind: "blocked",
              reason: failReason,
              pageId,
              url: reloadCheck?.url || pollRes.url || "",
              resultFile: packResult?.resultFile || ""
            };
            return;
          }
          const curPartialLen = Number(pollRes?.partialLen || 0);
          if (curPartialLen > 0) {
            if (curPartialLen === lastPartialLen) {
              stalledPartialRounds += 1;
              lastProgressGrew = false;
            } else {
              lastPartialLen = curPartialLen;
              stalledPartialRounds = 0;
              lastProgressGrew = true;
            }
          } else {
            lastPartialLen = 0;
            stalledPartialRounds = 0;
            lastProgressGrew = false;
          }
          if (stalledPartialLimit > 0 && curPartialLen > 0 && stalledPartialRounds >= stalledPartialLimit) {
            yield {
              kind: "progress",
              text: `🔎 检测到网页端正文连续 ${stalledPartialRounds + 1} 轮停在约 ${curPartialLen} 字不再增长，正在刷新核验是否已中断或假死…\n`
            };
            let reloadCheck = null;
            try {
              reloadCheck = await client.runScript(buildReloadAndCheckRunCode(pageId), { timeout: 20_000, signal });
            } catch {}
            const reloadedLen = Number(reloadCheck?.textLen || 0);
            const reloadHasError = Boolean(reloadCheck?.hasRetryButton || reloadCheck?.errorBanner);
            if (reloadCheck?.ok && !reloadHasError && reloadedLen > curPartialLen) {
              lastPartialLen = reloadedLen;
              stalledPartialRounds = 0;
              lastProgressGrew = true;
              yield { kind: "progress", text: `✅ 刷新后正文已推进至约 ${reloadedLen} 字，继续抓取完整正文…\n` };
              continue;
            }
            if (reloadCheck?.ok && !reloadHasError && !reloadCheck.hasStop && reloadedLen > 0) {
              stalledPartialRounds = 0;
              yield { kind: "progress", text: `✅ 刷新后确认网页端已停止生成（约 ${reloadedLen} 字），立即提取完整正文…\n` };
              continue;
            }
            const { partialBody, snippet } = formatPartialNote(reloadCheck?.partialText || pollRes?.partialText || "");
            writeLog("web-gemini stalled partial stopped", {
              pageId,
              attempt,
              curPartialLen,
              reloadedLen,
              reloadHasError,
              stalledPartialRounds
            });
            yield {
              kind: "blocked",
              reason: `Google 网页端输出停滞在约 ${curPartialLen} 字长时间不再增长${reloadHasError ? "（刷新后确认页面已报错中断）" : "（刷新后仍无新输出，疑似断流或停止按钮假死）"}，已主动止损释放排队锁。${snippet}`,
              pageId,
              url: reloadCheck?.url || pollRes.url || "",
              partialBody,
              resultFile: packResult?.resultFile || ""
            };
            return;
          }
          if (round === totalRounds && !extendedStreaming && curPartialLen > 0 && lastProgressGrew && extraStreamingRounds > 0) {
            totalRounds += extraStreamingRounds;
            extendedStreaming = true;
          }
          const elapsedSec = Math.round((Date.now() - execStartedAt) / 1000);
          const statusDetail = curPartialLen > 0
            ? `已生成约 ${curPartialLen} 字${stalledPartialRounds > 0 ? `（停滞 ${stalledPartialRounds} 轮）` : ""}`
            : (pollRes?.thinkingActive ? "深度思考推演中" : "正在生成中");
          yield {
            kind: "progress",
            text: `⏳ 网页版 ${actualLabel} 仍在运行（第 ${round}/${totalRounds} 轮 · 已用时 ${elapsedSec} 秒 · ${statusDetail}）…\n`
          };
        }
      } catch (err) {
        if (signal?.aborted) {
          if (!attemptKeepHistory && pageId != null) {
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
          reason: `网页版 ${actualLabel} 思考时间超过预期（已守候 ${Math.round((Date.now() - execStartedAt) / 1000)} 秒仍未完全结束）。已为你保留 BrowserOS neo 后台标签页（pageId=${pageId}），稍后直接发送 \`/web fetch ${pageId}\` 即可一键把写完的正文拉回当前对话并归档。`,
          pageId,
          url: finalUrl,
          resultFile: packResult?.resultFile || ""
        };
        return;
      }

      const attemptElapsedSec = Math.max(1, Math.round((Date.now() - attemptStartedAt) / 1000));
      if (attempt < retryBudget && attemptElapsedSec <= 60 && isGenericWebGeminiRefusal(finalBody)) {
        if (!attemptContinueUrl && pageId != null) {
          try {
            await client.runScript(buildClosePageRunCode(pageId), { timeout: 10_000, signal });
          } catch {}
        }
        writeLog("web-gemini fast refusal detected, retrying once", {
          attempt,
          attemptElapsedSec,
          bodyPreview: finalBody.slice(0, 80)
        });
        yield {
          kind: "progress",
          text: "🔄 检测到网页端前置门卫误判返回罐头拒答，正在自动切换「纯文本分析护栏 + 关闭联网搜索」静默重试一次…\n"
        };
        await sleepWithAbort(refusalRetryDelayMs, signal);
        continue;
      }

      if (
        hydrogenFallbackEligible &&
        !hydrogenActive &&
        attempt === retryBudget &&
        attemptElapsedSec <= 60 &&
        isGenericWebGeminiRefusal(finalBody)
      ) {
        if (!attemptContinueUrl && !attemptKeepHistory && pageId != null) {
          try {
            await client.runScript(buildClosePageRunCode(pageId), { timeout: 10_000, signal });
          } catch {}
        }
        writeLog("web-gemini soft refusal on high-tier model, falling back to Hydrogen", {
          attempt,
          requestedModel,
          bodyPreview: finalBody.slice(0, 80)
        });
        yield {
          kind: "progress",
          text: "🛟 网页版高阶模型触发软拒答，正在自动降级为网页端可用档位「4 Hydrogen · 思考 高」做兜底执行…\n"
        };
        hydrogenActive = true;
        loopMax = retryBudget + 1;
        await sleepWithAbort(refusalRetryDelayMs, signal);
        continue;
      }

      break;
    }
    }

    // Step 5: Close temporary tab cleanly when finalKeepHistory is false
    if (channel === "web" && client && !finalKeepHistory && pageId != null) {
      try {
        await client.runScript(buildClosePageRunCode(pageId), { timeout: 10_000, signal });
      } catch {
        // Non-fatal
      }
    }

    const elapsedSec = Math.max(1, Math.round((Date.now() - execStartedAt) / 1000));
    const isRefusal = isGenericWebGeminiRefusal(finalBody);
    queueOutcome.isRefusal = isRefusal;
    const verdict = !isRefusal && (roleId === "review" || /\bVERDICT\s*[:：]/i.test(finalBody))
      ? extractReviewVerdict(finalBody)
      : "UNKNOWN";
    const savedUrl = finalKeepHistory ? (finalUrl || finalContinueUrl) : "";
    const resultFile = archiveWebGeminiResult({
      resultFile: packResult?.resultFile || "",
      bundleFile: packResult?.bundlePath || "",
      cwd,
      title: path.basename(cwd || "") || promptText.slice(0, 16),
      promptText,
      body: finalBody,
      role: roleId,
      verdict,
      sessionId,
      actualModel: actualLabel,
      actualThinking: finalThinkingLabel,
      webSearch: finalWebSearch,
      keepHistory: finalKeepHistory,
      url: savedUrl,
      elapsedSec,
      packStats: packResult?.stats || null,
      channel
    });
    const latestUpdated = Boolean(resultFile && !isRefusal);
    const latestIndexFile = latestUpdated ? resolveLatestIndexPath(cwd) : "";

    yield {
      kind: "progress",
      text: isRefusal
        ? `⚠️ ${channel === "desktop" ? "桌面端" : "网页版"} ${actualLabel} 返回了疑似短时罐头拒答（耗时 ${elapsedSec} 秒），已跳过覆盖最新方案索引。\n`
        : `✅ ${channel === "desktop" ? "桌面端" : "网页版"} ${actualLabel} 已完成输出（共 ${finalBody.length} 字 · 耗时 ${elapsedSec} 秒${verdict !== "UNKNOWN" ? ` · 判定 ${verdict}` : ""}）${resultFile ? "，已自动归档至本地" : ""}。\n`
    };

    yield {
      kind: "done",
      body: finalBody,
      role: roleId,
      verdict,
      isRefusal,
      latestUpdated,
      actualLabel,
      url: savedUrl,
      resultFile,
      bundleFile: packResult?.bundlePath || "",
      latestIndexFile,
      elapsedSec,
      waitedSec: queueSlot?.waitedMs ? Math.round(queueSlot.waitedMs / 1000) : 0,
      packStats: packResult?.stats || null,
      channel,
      ...(fallbackReason ? { fallbackReason } : {})
    };
  } finally {
    if (slotGen) {
      try {
        await slotGen.return();
      } catch {
        // Ignore generator return errors
      }
      slotGen = null;
    }
    if (queueSlot) {
      queueSlot.release(queueOutcome);
      queueSlot = null;
    }
  }
}
