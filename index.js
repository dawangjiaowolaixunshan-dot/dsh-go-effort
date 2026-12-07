import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  OUTSOURCE_API_PATH,
  WEB_GEMINI_MODELS,
  WEB_GEMINI_THINKING_LEVELS,
  WEB_GEMINI_ROLES,
  createOutsourceStore,
  createDirectTurnQueue,
  formatOutsourceShortBadge,
  normalizeWebGeminiModel,
  normalizeWebGeminiThinking,
  normalizeWebGeminiRole,
  getWebGeminiRoleInfo,
  installOutsourcePreStepHook,
  installOutsourceLlmStreamHook,
  streamDirectWebGeminiTurn,
  handleOutsourceHttpRequest,
  handleWebGeminiCommand,
  buildOutsourceSystemReminder,
  hasRealUserInput
} from "./outsource.js";
import {
  HOST_OPS_API_PATH,
  HOST_RELOAD_STREAM_PATH,
  createHostOpsController
} from "./host-ops.js";

export {
  HOST_OPS_API_PATH,
  HOST_RELOAD_STREAM_PATH,
  createHostOpsController
};

export {
  OUTSOURCE_API_PATH,
  WEB_GEMINI_MODELS,
  WEB_GEMINI_THINKING_LEVELS,
  WEB_GEMINI_ROLES,
  createOutsourceStore,
  createDirectTurnQueue,
  formatOutsourceShortBadge,
  normalizeWebGeminiModel,
  normalizeWebGeminiThinking,
  normalizeWebGeminiRole,
  getWebGeminiRoleInfo,
  installOutsourcePreStepHook,
  installOutsourceLlmStreamHook,
  streamDirectWebGeminiTurn,
  handleOutsourceHttpRequest,
  handleWebGeminiCommand,
  buildOutsourceSystemReminder,
  hasRealUserInput
};

export const name = "dsh-go-effort";
export const inject = ["llm", "commands"];

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RUNTIME_LOG_PATH = path.join(__dirname, "runtime.log");

const DEFAULT_PROVIDER_ID = "effort-direct";
const DEFAULT_PROVIDER_NAME = "思考强度直选";
const DEFAULT_SOURCE_PROVIDERS = ["antigravity"];
const DEFAULT_PIN_MODELS = ["gemini-4-neon", "gemini-4-carbon", "gemini-4-hydrogen"];
const DEFAULT_MD_ROOTS = [
  path.join(os.homedir(), "Documents", "dsh调优"),
  path.join(os.homedir(), "Documents")
];
const DEFAULT_AGY_POOL_PATH = path.join(os.homedir(), ".dsh", "agy-accounts", "pool.json");
const DEFAULT_AUTO_COMPACT_WINDOW = 400_000;
const CACHE_WARM_WINDOW_MS = 5 * 60_000;
const EFFORT_SEP = "@@";
const PROVIDER_SEP = "__";
const RESOLVE_CACHE_TTL_MS = 30_000;
const MD_PAGE_CHARS = 10_000;
const MD_MAX_SCAN_FILES = 60;

const EFFORT_LABELS_ZH = {
  none: "关闭 (none)",
  off: "关闭 (off)",
  minimal: "极低 (minimal)",
  low: "低 (low)",
  medium: "中 (medium)",
  high: "高 (high)",
  xhigh: "超高 (xhigh)",
  max: "极高 (max)",
  thinking: "思考 (thinking)"
};

const EFFORT_LABELS_EN = {
  none: "None",
  off: "Off",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
  max: "Max",
  thinking: "Thinking"
};

const VALID_EFFORTS = new Set(["auto", "none", "off", "minimal", "low", "medium", "high", "xhigh", "max", "thinking"]);

let LlmAdapterBase = class {};
let llmAdapterLoaded = false;
try {
  const mod = await import("@deepseek-ai/dsh-llm");
  if (typeof mod?.LlmAdapter === "function") {
    LlmAdapterBase = mod.LlmAdapter;
    llmAdapterLoaded = true;
  }
} catch {
  // Fallback base class when running outside DSH host (e.g. standalone unit tests)
}

function writeLog(msg, detail) {
  try {
    const ts = new Date().toISOString();
    const extra = detail === undefined ? "" : ` ${typeof detail === "string" ? detail : JSON.stringify(detail)}`;
    fs.appendFileSync(RUNTIME_LOG_PATH, `[${ts}] ${msg}${extra}\n`, "utf8");
  } catch {
    // Never break host on logging error
  }
}

export function encodeEffortModelId(sourceProvider, sourceModelId, effortId) {
  return `${sourceProvider}${PROVIDER_SEP}${sourceModelId}${EFFORT_SEP}${effortId}`;
}

export function decodeEffortModelId(virtualModelId) {
  if (typeof virtualModelId !== "string") return null;
  const sepIdx = virtualModelId.lastIndexOf(EFFORT_SEP);
  if (sepIdx <= 0) return null;
  const effort = virtualModelId.slice(sepIdx + EFFORT_SEP.length).trim();
  if (!effort) return null;
  const left = virtualModelId.slice(0, sepIdx);
  const provIdx = left.indexOf(PROVIDER_SEP);
  if (provIdx <= 0) return null;
  const sourceProvider = left.slice(0, provIdx).trim();
  const sourceModel = left.slice(provIdx + PROVIDER_SEP.length).trim();
  if (!sourceProvider || !sourceModel) return null;
  return { sourceProvider, sourceModel, effort };
}

export function formatEffortLabel(effortId, effortName, style = "zh") {
  const key = String(effortId || "").toLowerCase();
  if (style === "en") {
    return EFFORT_LABELS_EN[key] ?? effortName ?? effortId;
  }
  return EFFORT_LABELS_ZH[key] ?? (effortName ? `${effortName} (${effortId})` : effortId);
}

function normalizeConfig(raw = {}) {
  const enabled = raw.enabled !== false && raw.enabled !== "false";
  const providerId = typeof raw.providerId === "string" && raw.providerId.trim()
    ? raw.providerId.trim()
    : DEFAULT_PROVIDER_ID;
  const providerName = typeof raw.providerName === "string" && raw.providerName.trim()
    ? raw.providerName.trim()
    : DEFAULT_PROVIDER_NAME;
  const sourceProviders = Array.isArray(raw.sourceProviders)
    ? raw.sourceProviders.map((s) => String(s).trim()).filter(Boolean)
    : DEFAULT_SOURCE_PROVIDERS;
  const pinModels = Array.isArray(raw.pinModels)
    ? raw.pinModels.map((s) => String(s).trim().toLowerCase()).filter(Boolean)
    : DEFAULT_PIN_MODELS;
  const mdRoots = Array.isArray(raw.mdRoots) && raw.mdRoots.length > 0
    ? raw.mdRoots.map((s) => String(s).trim()).filter(Boolean)
    : DEFAULT_MD_ROOTS;
  const patchOriginalCatalog = raw.patchOriginalCatalog !== false;
  const labelStyle = raw.labelStyle === "en" ? "en" : "zh";
  const showQuotaInGroupName = raw.showQuotaInGroupName !== false;
  const autoCompactWindow = typeof raw.autoCompactWindow === "number" && Number.isFinite(raw.autoCompactWindow) && raw.autoCompactWindow >= 0
    ? Math.floor(raw.autoCompactWindow)
    : DEFAULT_AUTO_COMPACT_WINDOW;
  const agyPoolPath = typeof raw.agyPoolPath === "string" && raw.agyPoolPath.trim()
    ? raw.agyPoolPath.trim()
    : DEFAULT_AGY_POOL_PATH;
  return {
    enabled,
    providerId,
    providerName,
    sourceProviders,
    pinModels,
    mdRoots,
    patchOriginalCatalog,
    labelStyle,
    showQuotaInGroupName,
    autoCompactWindow,
    agyPoolPath
  };
}

export function formatCacheWarmthStatus(tracker, now = Date.now()) {
  if (!tracker || !tracker.lastCallAt) {
    return "暂无直选通道调用记录（首次发消息后开始追踪 5 分钟热缓存窗口）";
  }
  const elapsedMs = Math.max(0, now - tracker.lastCallAt);
  const elapsedSec = Math.floor(elapsedMs / 1000);
  const target = `${tracker.lastModel} (${tracker.lastEffort})`;
  if (elapsedMs < CACHE_WARM_WINDOW_MS) {
    const remainSec = Math.max(0, Math.ceil((CACHE_WARM_WINDOW_MS - elapsedMs) / 1000));
    const remMin = Math.floor(remainSec / 60);
    const remS = remainSec % 60;
    return `🔥 热缓存窗口内（上次 ${elapsedSec} 秒前 · ${target} · 预计还剩约 ${remMin}分${remS}秒，连续热命中 ${tracker.hotStreak} 轮）`;
  }
  const mins = Math.floor(elapsedSec / 60);
  return `❄️ 已静置 ${mins} 分钟（上次：${target}），缓存大概率已过期，建议长会话先 \`/acompact\` 再续聊`;
}

function formatResetCountdown(isoStr, now = Date.now()) {
  if (!isoStr || typeof isoStr !== "string") return "";
  const ts = Date.parse(isoStr);
  if (Number.isNaN(ts)) return "";
  const diffMs = ts - now;
  if (diffMs <= 0) return "已到重置点，待同步";
  const totalMin = Math.floor(diffMs / 60_000);
  const days = Math.floor(totalMin / (60 * 24));
  const hours = Math.floor((totalMin % (60 * 24)) / 60);
  const mins = totalMin % 60;
  if (days > 0) return `${days}天${hours}小时后重置`;
  if (hours > 0) return `${hours}小时${mins}分后重置`;
  return `${Math.max(1, mins)}分钟后重置`;
}

export function readAgyPoolQuotaSummary(poolPath = DEFAULT_AGY_POOL_PATH, now = Date.now()) {
  try {
    if (!poolPath || !fs.existsSync(poolPath)) return null;
    const raw = JSON.parse(fs.readFileSync(poolPath, "utf8"));
    const accounts = Array.isArray(raw?.accounts) ? raw.accounts.filter((a) => a && a.enabled !== false) : [];
    if (accounts.length === 0) return null;
    const activeId = raw?.activeAccountIds?.google ?? raw?.lastActiveAccountId ?? raw?.primaryAccountId;
    const acc = accounts.find((a) => a.id === activeId) ?? accounts[0];
    const quotas = acc?.quotas && typeof acc.quotas === "object" ? acc.quotas : {};
    const familyOrder = [
      { key: "google", label: "Google (Gemini)" },
      { key: "anthropic", label: "Anthropic (Claude)" },
      { key: "openai", label: "OpenAI" }
    ];
    const families = [];
    for (const f of familyOrder) {
      const q = quotas[f.key];
      if (!q || typeof q !== "object") continue;
      const fiveHour = typeof q.remainingFraction === "number" && Number.isFinite(q.remainingFraction)
        ? Math.max(0, Math.min(100, Math.round(q.remainingFraction * 100)))
        : null;
      const weekly = typeof q.weeklyFraction === "number" && Number.isFinite(q.weeklyFraction)
        ? Math.max(0, Math.min(100, Math.round(q.weeklyFraction * 100)))
        : null;
      if (fiveHour === null && weekly === null) continue;
      families.push({
        key: f.key,
        label: f.label,
        fiveHour,
        fiveHourReset: formatResetCountdown(q.resetTime, now),
        weekly,
        weeklyReset: formatResetCountdown(q.weeklyResetTime, now)
      });
    }
    const primary = families.find((f) => f.key === "google") ?? families[0] ?? null;
    const compactParts = [];
    if (primary?.fiveHour !== null && primary?.fiveHour !== undefined) {
      const r5 = primary.fiveHourReset ? `(${primary.fiveHourReset})` : "";
      compactParts.push(`5h ${primary.fiveHour}%${r5}`);
    }
    if (primary?.weekly !== null && primary?.weekly !== undefined) {
      const rw = primary.weeklyReset ? `(${primary.weeklyReset})` : "";
      compactParts.push(`周 ${primary.weekly}%${rw}`);
    }
    return {
      accountCount: accounts.length,
      primary,
      compactTag: compactParts.join(" / "),
      families
    };
  } catch {
    return null;
  }
}

export function formatQuotaMarkdown(summary) {
  if (!summary || !Array.isArray(summary.families) || summary.families.length === 0) {
    return "暂未读取到 AGY 额度数据（请确认 `dsh-agy-link` 已登录并同步过配额）。";
  }
  const lines = [
    `### AGY 实时额度（活跃账号池：${summary.accountCount} 个）`,
    `| 模型家族 | 5 小时剩余 | 5 小时重置 | 周剩余额度 | 周重置 |`,
    `| :--- | :--- | :--- | :--- | :--- |`
  ];
  for (const f of summary.families) {
    const h5 = f.fiveHour === null ? "—" : `**${f.fiveHour}%**`;
    const h5r = f.fiveHourReset || "—";
    const wk = f.weekly === null ? "—" : `**${f.weekly}%**`;
    const wkr = f.weeklyReset || "—";
    lines.push(`| ${f.label} | ${h5} | ${h5r} | ${wk} | ${wkr} |`);
  }
  return lines.join("\n");
}

function extractEfforts(info) {
  const list = info?.reasoning?.efforts;
  if (!Array.isArray(list) || list.length === 0) return [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const id = typeof item === "string" ? item.trim() : typeof item?.id === "string" ? item.id.trim() : "";
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const label = typeof item === "object" && typeof item?.name === "string" && item.name.trim()
      ? item.name.trim()
      : id;
    out.push({ id, name: label });
  }
  return out;
}

async function safeResolveModelInfo(llm, provider, modelId, signal, cache) {
  const cacheKey = `${provider}::${modelId}`;
  const now = Date.now();
  const cached = cache.get(cacheKey);
  if (cached && now - cached.at < RESOLVE_CACHE_TTL_MS) {
    return cached.value;
  }
  let value = null;
  try {
    if (typeof llm.resolveModelInfo === "function") {
      value = await llm.resolveModelInfo(provider, modelId, signal);
    } else if (typeof llm.resolveModel === "function") {
      value = await llm.resolveModel(provider, modelId, signal);
    }
  } catch {
    value = null;
  }
  if (value) {
    cache.set(cacheKey, { at: now, value });
  }
  return value;
}

async function safeListProviderModels(rawListModels, llm, provider) {
  if (typeof rawListModels === "function") {
    try {
      const res = await rawListModels.call(llm, provider);
      if (Array.isArray(res) && res.length > 0) return res;
    } catch {}
  }
  if (typeof llm.discoverModels === "function") {
    try {
      const res = await llm.discoverModels(provider);
      if (Array.isArray(res) && res.length > 0) return res;
      if (Array.isArray(res?.models) && res.models.length > 0) return res.models;
    } catch {
      try {
        const res2 = await llm.discoverModels({ provider });
        if (Array.isArray(res2) && res2.length > 0) return res2;
        if (Array.isArray(res2?.models) && res2.models.length > 0) return res2.models;
      } catch {}
    }
  }
  return [];
}

function resolveTargetSourceProviders(llm, cfg) {
  const wantAll = cfg.sourceProviders.length === 0 || cfg.sourceProviders.includes("*");
  const available = typeof llm.listProviders === "function"
    ? llm.listProviders().map((p) => (typeof p === "string" ? p : p?.id)).filter((id) => typeof id === "string" && id && id !== cfg.providerId)
    : [];
  if (wantAll) return available;
  if (available.length === 0) {
    return cfg.sourceProviders.filter((id) => id !== cfg.providerId);
  }
  const availSet = new Set(available);
  return cfg.sourceProviders.filter((id) => id !== cfg.providerId && availSet.has(id));
}

function pinRank(modelId, pinModels) {
  const low = String(modelId || "").toLowerCase();
  const idx = pinModels.findIndex((p) => low === p || low.startsWith(p));
  return idx >= 0 ? idx : pinModels.length + 100;
}

export function createEffortDirectAdapter(llm, rawListModels, cfg, runtimeState = {}) {
  const resolveCache = new Map();

  class EffortDirectAdapter extends LlmAdapterBase {
    providerInfo() {
      let displayName = cfg.providerName;
      if (cfg.showQuotaInGroupName) {
        const q = readAgyPoolQuotaSummary(cfg.agyPoolPath);
        if (q?.compactTag) {
          displayName = `${cfg.providerName} · ${q.compactTag}`;
        }
      }
      return {
        id: cfg.providerId,
        name: displayName
      };
    }

    async listModels() {
      const providers = resolveTargetSourceProviders(llm, cfg);
      const multipleProviders = providers.length > 1;
      const expanded = [];
      const seenIds = new Set();

      for (const srcProvider of providers) {
        const models = await safeListProviderModels(rawListModels, llm, srcProvider);
        const enriched = await Promise.all(models.map(async (m) => {
          const modelId = typeof m?.id === "string" ? m.id.trim() : "";
          if (!modelId) return null;
          let efforts = extractEfforts(m);
          let resolved = null;
          if (efforts.length === 0) {
            resolved = await safeResolveModelInfo(llm, srcProvider, modelId, undefined, resolveCache);
            efforts = extractEfforts(resolved);
          }
          if (efforts.length === 0) return null;
          return { raw: m, resolved, modelId, efforts };
        }));

        const validItems = enriched.filter(Boolean);
        validItems.sort((a, b) => pinRank(a.modelId, cfg.pinModels) - pinRank(b.modelId, cfg.pinModels));

        for (const item of validItems) {
          const baseName = (typeof item.raw?.name === "string" && item.raw.name.trim())
            || (typeof item.resolved?.name === "string" && item.resolved.name.trim())
            || item.modelId;
          const displayBase = multipleProviders ? `[${srcProvider}] ${baseName}` : baseName;
          const inputModalities = Array.isArray(item.raw?.inputModalities)
            ? item.raw.inputModalities
            : Array.isArray(item.resolved?.inputModalities)
              ? item.resolved.inputModalities
              : ["text", "image"];

          for (const effort of item.efforts) {
            const vid = encodeEffortModelId(srcProvider, item.modelId, effort.id);
            if (seenIds.has(vid)) continue;
            seenIds.add(vid);
            expanded.push({
              provider: cfg.providerId,
              id: vid,
              name: `${displayBase} · ${formatEffortLabel(effort.id, effort.name, cfg.labelStyle)}`,
              inputModalities,
              reasoning: {
                efforts: [{ id: effort.id, name: effort.name }],
                defaultEffort: effort.id
              }
            });
          }
        }
      }

      runtimeState.lastListAt = new Date().toISOString();
      runtimeState.lastSourceProviders = providers;
      runtimeState.lastExpandedCount = expanded.length;
      writeLog("listModels completed", { providers, count: expanded.length });
      return expanded;
    }

    async resolveModel(_provider, modelId, signal) {
      const decoded = decodeEffortModelId(modelId);
      if (!decoded) {
        return {
          provider: cfg.providerId,
          id: String(modelId || ""),
          name: String(modelId || ""),
          inputModalities: ["text", "image"],
          context: { contextWindow: 200_000 },
          defaultMaxTokens: 8192
        };
      }
      if (decoded.sourceProvider === cfg.providerId) {
        throw new Error(`[dsh-go-effort] recursive provider reference blocked: ${modelId}`);
      }
      const upstream = await safeResolveModelInfo(llm, decoded.sourceProvider, decoded.sourceModel, signal, resolveCache);
      const baseName = (typeof upstream?.name === "string" && upstream.name.trim()) || decoded.sourceModel;
      const upstreamEfforts = extractEfforts(upstream);
      const matched = upstreamEfforts.find((e) => e.id === decoded.effort);
      const upstreamWindow = typeof upstream?.context?.contextWindow === "number" && upstream.context.contextWindow > 0
        ? upstream.context.contextWindow
        : 200_000;
      const effectiveWindow = cfg.autoCompactWindow > 0
        ? Math.min(upstreamWindow, cfg.autoCompactWindow)
        : upstreamWindow;
      return {
        ...(upstream && typeof upstream === "object" ? upstream : {}),
        provider: cfg.providerId,
        id: modelId,
        name: `${baseName} · ${formatEffortLabel(decoded.effort, matched?.name, cfg.labelStyle)}`,
        inputModalities: Array.isArray(upstream?.inputModalities) ? upstream.inputModalities : ["text", "image"],
        context: {
          ...(upstream?.context && typeof upstream.context === "object" ? upstream.context : {}),
          contextWindow: effectiveWindow
        },
        defaultMaxTokens: typeof upstream?.defaultMaxTokens === "number" ? upstream.defaultMaxTokens : 8192,
        reasoning: {
          efforts: [{ id: decoded.effort, name: matched?.name ?? decoded.effort }],
          defaultEffort: decoded.effort
        }
      };
    }

    async prepareCall(provider, modelId, signal) {
      if (signal?.aborted) {
        throw signal.reason ?? new Error("aborted");
      }
      const resolved = await this.resolveModel(provider, modelId, signal);
      return {
        model: resolved,
        stream: (options) => this.stream({
          ...options,
          provider: cfg.providerId,
          model: modelId,
          signal: options?.signal ?? signal
        })
      };
    }

    async *stream(options) {
      const decoded = decodeEffortModelId(options?.model);
      if (!decoded) {
        throw new Error(`[dsh-go-effort] invalid effort-direct model id: ${String(options?.model ?? "")}`);
      }
      if (decoded.sourceProvider === cfg.providerId) {
        throw new Error(`[dsh-go-effort] recursive provider call blocked: ${decoded.sourceProvider}`);
      }
      if (typeof llm.stream !== "function") {
        throw new Error("[dsh-go-effort] ctx.llm.stream is unavailable");
      }
      const effectiveEffort = runtimeState.effortOverride && runtimeState.effortOverride !== "auto"
        ? runtimeState.effortOverride
        : decoded.effort;
      const forwarded = {
        ...options,
        provider: decoded.sourceProvider,
        model: decoded.sourceModel,
        reasoningEffort: effectiveEffort
      };
      const now = Date.now();
      const prev = runtimeState.cacheTracker;
      const sameTarget = prev && prev.lastModel === forwarded.model && prev.lastEffort === forwarded.reasoningEffort;
      const withinWarm = prev && prev.lastCallAt && now - prev.lastCallAt < CACHE_WARM_WINDOW_MS;
      runtimeState.cacheTracker = {
        lastCallAt: now,
        lastModel: forwarded.model,
        lastEffort: forwarded.reasoningEffort,
        hotStreak: sameTarget && withinWarm ? (prev.hotStreak ?? 0) + 1 : 0
      };
      writeLog("stream forwarding", {
        from: options?.model,
        toProvider: forwarded.provider,
        toModel: forwarded.model,
        reasoningEffort: forwarded.reasoningEffort,
        hotStreak: runtimeState.cacheTracker.hotStreak
      });
      yield* llm.stream(forwarded);
    }
  }

  return new EffortDirectAdapter();
}

export function collectMarkdownFiles(roots, maxFiles = MD_MAX_SCAN_FILES) {
  const results = [];
  const seen = new Set();
  const ignoreDirs = new Set(["node_modules", ".git", ".next", "dist", "build", ".venv", "__pycache__"]);

  function walk(dir, depth) {
    if (depth > 3 || results.length >= maxFiles * 2) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.name.startsWith(".") && ent.name !== ".dsh") continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (!ignoreDirs.has(ent.name)) walk(full, depth + 1);
      } else if (ent.isFile() && /\.md$/i.test(ent.name)) {
        let real = full;
        try {
          real = fs.realpathSync(full);
        } catch {}
        if (seen.has(real)) continue;
        seen.add(real);
        try {
          const st = fs.statSync(full);
          results.push({
            path: full,
            name: ent.name,
            mtimeMs: st.mtimeMs,
            size: st.size
          });
        } catch {}
      }
    }
  }

  for (const r of roots) {
    if (typeof r === "string" && r.trim() && fs.existsSync(r)) {
      walk(path.resolve(r), 0);
    }
  }
  results.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return results.slice(0, maxFiles);
}

function isPathInsideRoots(targetPath, roots) {
  let resolvedTarget;
  try {
    resolvedTarget = fs.realpathSync(targetPath);
  } catch {
    resolvedTarget = path.resolve(targetPath);
  }
  for (const r of roots) {
    if (!r) continue;
    let resolvedRoot;
    try {
      resolvedRoot = fs.realpathSync(r);
    } catch {
      resolvedRoot = path.resolve(r);
    }
    const rel = path.relative(resolvedRoot, resolvedTarget);
    if (rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))) {
      return true;
    }
  }
  return false;
}

export function handleMdCommand(rawInput, roots, state) {
  const trimmed = String(rawInput || "").trim();
  const tokens = trimmed ? trimmed.split(/\s+/) : [];
  const files = collectMarkdownFiles(roots);
  state.lastMdList = files;

  if (tokens.length === 0 || tokens[0].toLowerCase() === "list") {
    if (files.length === 0) {
      return {
        kind: "success",
        text: `未在当前授权目录中找到 Markdown (.md) 文件。\n已扫描目录：\n${roots.map((r) => `- \`${r}\``).join("\n")}`
      };
    }
    const lines = [
      `### 可直接打开的 Markdown 文档（共 ${files.length} 份，按最近修改排序）`,
      `输入 \`/md 编号\` 即可直接排版阅读（例如 \`/md 1\`），大文件可用 \`/md 1 p2\` 翻页，\`/md toc 1\` 看目录：\n`
    ];
    files.slice(0, 20).forEach((f, idx) => {
      const kb = Math.max(1, Math.round(f.size / 1024));
      lines.push(`${idx + 1}. **${f.name}**（${kb} KB）— \`${f.path}\``);
    });
    return { kind: "success", text: lines.join("\n") };
  }

  let tocMode = false;
  let page = 1;
  const filtered = [];
  for (const tok of tokens) {
    if (tok.toLowerCase() === "toc") {
      tocMode = true;
    } else if (/^p(\d+)$/i.test(tok)) {
      page = Math.max(1, Number(tok.slice(1)));
    } else {
      filtered.push(tok);
    }
  }

  const query = filtered.join(" ").trim();
  let targetFile = null;

  if (/^\d+$/.test(query)) {
    const idx = Number(query) - 1;
    targetFile = files[idx] ?? null;
  } else if (query) {
    const candidate = path.isAbsolute(query) ? query : path.resolve(roots[0] || process.cwd(), query);
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile() && isPathInsideRoots(candidate, roots)) {
      targetFile = { path: candidate, name: path.basename(candidate) };
    } else {
      const low = query.toLowerCase();
      targetFile = files.find((f) => f.name.toLowerCase() === low)
        ?? files.find((f) => f.name.toLowerCase().includes(low))
        ?? files.find((f) => f.path.toLowerCase().includes(low))
        ?? null;
    }
  }

  if (!targetFile) {
    return {
      kind: "error",
      text: `未找到匹配的 Markdown 文件：\`${query}\`。\n请先发送 \`/md\` 查看可用文档编号。`
    };
  }

  let content;
  try {
    content = fs.readFileSync(targetFile.path, "utf8");
  } catch (err) {
    return { kind: "error", text: `读取文件失败：${String(err?.message ?? err)}` };
  }

  if (tocMode) {
    const headings = content
      .split(/\r?\n/)
      .filter((line) => /^#{1,6}\s+/.test(line.trim()))
      .map((line) => line.trim());
    return {
      kind: "success",
      text: headings.length > 0
        ? `### 目录：${targetFile.name}\n\n${headings.join("\n")}`
        : `**${targetFile.name}** 中未检测到 Markdown 标题。`
    };
  }

  const totalPages = Math.max(1, Math.ceil(content.length / MD_PAGE_CHARS));
  const safePage = Math.min(page, totalPages);
  const start = (safePage - 1) * MD_PAGE_CHARS;
  const slice = content.slice(start, start + MD_PAGE_CHARS);
  const header = `> **${targetFile.name}**（第 ${safePage}/${totalPages} 页 · 路径：\`${targetFile.path}\`）\n\n`;
  const footer = safePage < totalPages
    ? `\n\n---\n*还有后续内容，发送 \`/md ${query} p${safePage + 1}\` 查看下一页。*`
    : "";
  return { kind: "success", text: `${header}${slice}${footer}` };
}

export function apply(ctx, entryConfig = {}) {
  const cfg = normalizeConfig(entryConfig);
  if (!cfg.enabled) {
    writeLog("plugin disabled by config");
    return;
  }

  const llm = ctx.llm;
  const llmKeys = llm ? Object.getOwnPropertyNames(Object.getPrototypeOf(llm)).concat(Object.keys(llm)) : [];
  writeLog("apply started", {
    llmAdapterLoaded,
    providerId: cfg.providerId,
    sourceProviders: cfg.sourceProviders,
    llmMethods: [...new Set(llmKeys)].slice(0, 30)
  });

  if (!llm || typeof llm.registerAdapter !== "function") {
    writeLog("ctx.llm.registerAdapter unavailable");
    return;
  }

  const runtimeState = {
    startedAt: new Date().toISOString(),
    llmAdapterLoaded,
    effortOverride: "auto",
    lastListAt: null,
    lastSourceProviders: [],
    lastExpandedCount: 0,
    lastMdList: []
  };

  const rawListModels = typeof llm.listModels === "function" ? llm.listModels : null;
  const enrichCache = new Map();
  let restoreListModels = null;

  if (cfg.patchOriginalCatalog && rawListModels) {
    const wrappedListModels = async function patchedListModels(provider, ...rest) {
      const rows = await rawListModels.call(this, provider, ...rest);
      if (!Array.isArray(rows) || rows.length === 0 || provider === cfg.providerId) {
        return rows;
      }
      const targetProviders = resolveTargetSourceProviders(llm, cfg);
      if (provider && targetProviders.length > 0 && !targetProviders.includes(provider)) {
        return rows;
      }
      return Promise.all(rows.map(async (row) => {
        if (!row || typeof row !== "object" || extractEfforts(row).length > 0) return row;
        const p = typeof row.provider === "string" && row.provider ? row.provider : provider;
        const id = typeof row.id === "string" ? row.id : "";
        if (!p || !id || p === cfg.providerId) return row;
        const resolved = await safeResolveModelInfo(llm, p, id, undefined, enrichCache);
        if (resolved?.reasoning && extractEfforts(resolved).length > 0) {
          return {
            ...row,
            reasoning: resolved.reasoning
          };
        }
        return row;
      }));
    };
    try {
      llm.listModels = wrappedListModels;
      restoreListModels = () => {
        if (llm.listModels === wrappedListModels) {
          llm.listModels = rawListModels;
        }
      };
    } catch (err) {
      writeLog("wrap llm.listModels failed", String(err));
    }
  }

  const adapter = createEffortDirectAdapter(llm, rawListModels, cfg, runtimeState);
  let handle = null;
  try {
    handle = llm.registerAdapter([cfg.providerId], adapter);
    writeLog("registerAdapter succeeded", { providerId: cfg.providerId });
  } catch (err) {
    writeLog("registerAdapter failed", String(err));
    restoreListModels?.();
    return;
  }

  // Watch pool.json for real-time 5h/weekly quota resets and refresh provider metadata immediately.
  let quotaWatcher = null;
  let quotaPollTimer = null;
  let quotaDebounce = null;
  if (cfg.showQuotaInGroupName && cfg.agyPoolPath) {
    let lastTag = readAgyPoolQuotaSummary(cfg.agyPoolPath)?.compactTag ?? "";
    const checkQuotaChanged = () => {
      const nextTag = readAgyPoolQuotaSummary(cfg.agyPoolPath)?.compactTag ?? "";
      if (!nextTag || nextTag === lastTag) return;
      lastTag = nextTag;
      writeLog("pool.json quota updated, refreshing provider group", { compactTag: nextTag });
      try {
        if (typeof handle?.replace === "function") {
          handle.replace([cfg.providerId]);
        } else {
          if (typeof handle === "function") handle();
          else if (typeof handle?.dispose === "function") handle.dispose();
          handle = llm.registerAdapter([cfg.providerId], adapter);
        }
      } catch (err) {
        writeLog("refresh adapter on quota change failed", String(err));
      }
      try {
        ctx.emit?.("llm/providers-changed");
      } catch {}
    };
    const scheduleCheck = () => {
      if (quotaDebounce) clearTimeout(quotaDebounce);
      quotaDebounce = setTimeout(() => {
        quotaDebounce = null;
        checkQuotaChanged();
      }, 600);
    };
    try {
      const poolDir = path.dirname(cfg.agyPoolPath);
      const poolBase = path.basename(cfg.agyPoolPath);
      if (fs.existsSync(poolDir)) {
        quotaWatcher = fs.watch(poolDir, (_eventType, filename) => {
          if (!filename || filename === poolBase) scheduleCheck();
        });
        quotaWatcher.on?.("error", () => {});
        quotaWatcher.unref?.();
      }
    } catch {}
    // Fallback lightweight check every 60s in case atomic rename misses fs.watch on macOS.
    quotaPollTimer = setInterval(checkQuotaChanged, 60_000);
    quotaPollTimer.unref?.();
  }

  const outsourceStore = createOutsourceStore({
    mcpConfigPath: typeof entryConfig?.mcpConfigPath === "string" && entryConfig.mcpConfigPath.trim()
      ? entryConfig.mcpConfigPath.trim()
      : undefined
  });
  const outsourceDirectQueue = createDirectTurnQueue();
  const offOutsourcePreStep = installOutsourcePreStepHook(ctx, outsourceStore, writeLog, outsourceDirectQueue);
  const offOutsourceLlmStream = installOutsourceLlmStreamHook(ctx, outsourceStore, outsourceDirectQueue, { writeLog });
  const hostOps = createHostOpsController({ ctx, writeLog });

  const commandDisposers = [];
  let commandsSvc = null;
  try {
    commandsSvc = ctx.commands ?? ctx.get?.("commands") ?? null;
  } catch (err) {
    writeLog("access ctx.commands threw", String(err));
  }
  if (commandsSvc && typeof commandsSvc.register === "function") {
    const safeRegister = (def) => {
      try {
        const d = commandsSvc.register(def);
        if (typeof d === "function") commandDisposers.push(d);
        else if (typeof d?.dispose === "function") commandDisposers.push(() => d.dispose());
      } catch (err) {
        writeLog(`register command /${def.name} failed`, String(err));
      }
    };

    safeRegister({
      name: "md",
      description: "在手机端 DSH Go 或桌面端直接列出并原生排版阅读 Markdown (.md) 文件",
      input: { hint: "<list|编号|文件名|toc 编号|编号 p2>" },
      handler: (invocation) => {
        const cwd = invocation?.cwd || invocation?.workspaceRoot || "";
        const roots = [cwd, ...cfg.mdRoots].filter(Boolean);
        return handleMdCommand(invocation?.rawInput ?? "", roots, runtimeState);
      }
    });

    safeRegister({
      name: "effort",
      description: "查看或设置「思考强度直选」通道的临时思考强度覆盖（auto|low|medium|high|xhigh|max）",
      input: { hint: "<status|auto|low|medium|high|xhigh|max>" },
      handler: (invocation) => {
        const arg = String(invocation?.rawInput ?? "").trim().toLowerCase();
        if (!arg || arg === "status") {
          return {
            kind: "success",
            text: [
              `### 思考强度控制状态`,
              `- 直选分组：**${cfg.providerName}**（\`${cfg.providerId}\`）`,
              `- 当前临时覆盖档位：\`${runtimeState.effortOverride}\`（\`auto\` 表示按所选模型档位执行）`,
              `- 用法：发送 \`/effort low\`、\`/effort medium\`、\`/effort high\`、\`/effort xhigh\` 或 \`/effort auto\` 恢复自动。`
            ].join("\n")
          };
        }
        if (!VALID_EFFORTS.has(arg)) {
          return {
            kind: "error",
            text: `不支持的思考档位：\`${arg}\`。可选值：\`auto\` / \`low\` / \`medium\` / \`high\` / \`xhigh\` / \`max\`。`
          };
        }
        runtimeState.effortOverride = arg;
        writeLog("effort override updated", { effortOverride: arg });
        return {
          kind: "success",
          text: arg === "auto"
            ? `已恢复为 \`auto\`：将按你在「${cfg.providerName}」里选中的具体档位执行。`
            : `已将「${cfg.providerName}」通道的思考强度临时锁定为 **\`${arg}\`**（发送 \`/effort auto\` 恢复）。`
        };
      }
    });

    safeRegister({
      name: "quota",
      description: "查看 AGY 各模型家族的 5 小时额度、周额度与重置倒计时",
      handler: () => {
        const summary = readAgyPoolQuotaSummary(cfg.agyPoolPath);
        return {
          kind: "success",
          text: formatQuotaMarkdown(summary)
        };
      }
    });

    const webGeminiHandler = async (invocation) => {
      const sid = String(
        invocation?.session?.id ??
        invocation?.agent?.session?.id ??
        invocation?.sessionId ??
        ""
      ).trim();
      const cwd = String(
        invocation?.cwd ??
        invocation?.workspaceRoot ??
        invocation?.session?.header?.cwd ??
        invocation?.agent?.session?.header?.cwd ??
        ""
      ).trim();
      return await handleWebGeminiCommand(invocation?.rawInput ?? invocation?.input ?? "", sid, outsourceStore, writeLog, { cwd });
    };

    safeRegister({
      name: "web-gemini",
      description: "双池真直通切换：反重力池（off）↔ Gemini 网页免费池（plan|research|review|free|latest|continue|carbon|neon|hydrogen|auto，支持 ch/nh/search on/proj on/keep on/once off）",
      input: { hint: "<status|latest|plan|research|review|free|continue|off|on|ch|fetch>" },
      handler: webGeminiHandler
    });

    safeRegister({
      name: "web",
      description: "/web-gemini 的快捷短别名（如 /web plan、/web research、/web review、/web latest、/web continue、/web off）",
      input: { hint: "<plan|research|review|free|latest|continue|off|ch|status|fetch>" },
      handler: webGeminiHandler
    });

    safeRegister({
      name: "go-status",
      description: "一屏查看 DSH Go 思考强度插件状态、AGY 5h/周额度与手机端快捷命令",
      handler: async (invocation) => {
        const models = await adapter.listModels();
        const quotaSummary = readAgyPoolQuotaSummary(cfg.agyPoolPath);
        const sid = String(invocation?.session?.id ?? invocation?.sessionId ?? "").trim();
        const outsourceState = outsourceStore.getEffective(sid);
        const outsourceBadge = formatOutsourceShortBadge(outsourceState);
        const browserProbe = await outsourceStore.probeBrowser(false);
        return {
          kind: "success",
          text: [
            `### DSH Go 增强插件运行状态`,
            `- 插件版本：\`0.7.0\`（LlmAdapter 基类：${runtimeState.llmAdapterLoaded ? "已继承原生基类" : "兼容模式"} · 网页免费池：真直通模式 / 0 消耗 AGY）`,
            `- 直选分组：**${adapter.providerInfo().name}**（\`${cfg.providerId}\`），当前已展开 **${models.length}** 个思考档位项`,
            `- 源通道：${runtimeState.lastSourceProviders.map((p) => `\`${p}\``).join("、") || "（等待加载）"}`,
            `- 自动压缩软窗口：\`${cfg.autoCompactWindow > 0 ? cfg.autoCompactWindow.toLocaleString("en-US") : "跟随上游"}\` tokens`,
            `- 缓存热窗口：${formatCacheWarmthStatus(runtimeState.cacheTracker)}`,
            `- 置顶模型：${cfg.pinModels.map((m) => `\`${m}\``).join("、")}`,
            `- 当前 \`/effort\` 临时覆盖：\`${runtimeState.effortOverride}\``,
            `- 双池切换状态：**${outsourceBadge}**（${outsourceState.onceOnly ? "仅本次" : "持续"} · ${outsourceState.keepHistory ? "留记录" : "临时"} · ${outsourceState.attachProject ? "附带项目" : "项目按需"} · BrowserOS neo ${browserProbe.connected ? "已连接" : "未连接"}）`,
            `- \`/md\` 可读目录：${cfg.mdRoots.map((r) => `\`${r}\``).join("、")}`,
            ``,
            formatQuotaMarkdown(quotaSummary),
            ``,
            `**手机端 DSH Go 快捷用法**：`,
            `- 双池切模型：点顶部/底部模型胶囊，直接在「反重力池 / Gemini 网页免费池」间切换模型与思考强度`,
            `- 查额度：发 \`/quota\` 或 \`/go-status\``,
            `- 看文档：发 \`/md\` 列清单，发 \`/md 1\` 直接阅读`,
            `- 切档位：发 \`/effort low|medium|high|xhigh|auto\``,
            `- 答选择题：看到 \`[1][2][3][4]\` 列表时，手机端直接回复数字如 \`1\` 或 \`1 2\` 即可`
          ].join("\n")
        };
      }
    });

    // Bridge /compact to /acompact or /acp if native /compact was disabled (e.g. by billion-context).
    const hasCompact = (() => {
      try {
        if (commandsSvc.get?.("compact")) return true;
        const list = typeof commandsSvc.list === "function" ? commandsSvc.list() : [];
        return Array.isArray(list) && list.some((c) => c?.name === "compact");
      } catch {
        return false;
      }
    })();
    const registeredCmds = ["/md", "/effort", "/quota", "/web-gemini", "/web", "/go-status"];
    if (!hasCompact) {
      safeRegister({
        name: "compact",
        description: "压缩上下文（自动桥接至 /acompact 或 /acp）",
        input: { hint: "[可选保留焦点]" },
        handler: async (invocation) => {
          const rawInput = String(invocation?.rawInput ?? invocation?.input ?? "").trim();
          for (const target of ["acompact", "acp"]) {
            let cmd = null;
            try { cmd = commandsSvc.get?.(target) ?? null; } catch {}
            if (!cmd && typeof commandsSvc.list === "function") {
              try { cmd = commandsSvc.list().find((c) => c?.name === target) ?? null; } catch {}
            }
            if (cmd && typeof cmd.handler === "function") {
              return await cmd.handler({ ...invocation, name: target, rawInput, input: rawInput });
            }
          }
          if (typeof commandsSvc.execute === "function") {
            for (const target of ["acompact", "acp"]) {
              try {
                const res = await commandsSvc.execute({
                  ...invocation,
                  name: target,
                  line: rawInput ? `/${target} ${rawInput}` : `/${target}`,
                  rawInput
                });
                if (res && res.kind !== "error") return res;
              } catch {}
            }
          }
          return { kind: "error", text: "未检测到可用的压缩指令（/acompact 或 /acp）。" };
        }
      });
      registeredCmds.push("/compact");
    }

    // Host fallback: register /title command (works on Desktop & DSH Go) so renaming never fails when dsh-finder-reveal backend is skipped.
    safeRegister({
      name: "title",
      description: "自动提炼本会话中心思想作为标题（或 /title 自定义标题）",
      input: { hint: "[留空自动提炼 | 自定义标题]" },
      handler: async (invocation) => {
        const finderModPath = path.resolve(__dirname, "..", "dsh-finder-reveal", "index.js");
        if (!fs.existsSync(finderModPath)) {
          return { kind: "error", text: "未找到标题提炼模块（dsh-finder-reveal/index.js）。" };
        }
        const mod = await import(pathToFileURL(finderModPath).href);
        const session =
          invocation?.session ??
          invocation?.agent?.session ??
          (invocation?.sessionId ? ctx.get?.("sessions")?.get?.(invocation.sessionId) : null);
        const titles = ctx.get?.("sessionTitle") ?? ctx.sessionTitle ?? null;
        if (!session || !titles || typeof titles.rename !== "function") {
          writeLog("/title failed: missing session or sessionTitle", {
            hasSession: Boolean(session),
            hasTitles: Boolean(titles),
            sessionId: invocation?.sessionId ?? null
          });
          return { kind: "error", text: "当前环境暂不支持修改会话标题。" };
        }
        const custom = mod.cleanGeneratedTitle(String(invocation?.rawInput ?? invocation?.input ?? ""));
        if (custom.length >= 2) {
          titles.rename(session, custom);
          writeLog("/title renamed manually", { sessionId: session.id ?? invocation?.sessionId ?? null, title: custom });
          return { kind: "success", text: `已将本会话标题修改为：**${custom}**` };
        }
        const snippet = mod.extractSessionDialogSnippet(session);
        const llm = ctx.get?.("llm") ?? ctx.llm ?? null;
        let lastErrDetail = "";
        const topic = await mod.generateThreadTopicTitle({
          llm,
          userText: snippet.userText,
          assistantText: snippet.assistantText,
          allowFallback: false,
          onLog: (msg, detail) => {
            writeLog(`/title ${msg}`, detail);
            if (detail?.finishReason?.failure?.message) lastErrDetail = detail.finishReason.failure.message;
            else if (detail?.error) lastErrDetail = detail.error;
          }
        });
        if (!topic) {
          return {
            kind: "error",
            text: lastErrDetail
              ? `自动提炼标题失败（${lastErrDetail}），已保留原标题；你也可以发 \`/title 你的标题\` 手动指定。`
              : "暂未能由模型提炼出有效标题，已保留原标题（可查看 runtime.log 或发 `/title 你的标题` 手动指定）。"
          };
        }
        titles.rename(session, topic);
        writeLog("/title renamed automatically", { sessionId: session.id ?? invocation?.sessionId ?? null, title: topic });
        return { kind: "success", text: `已根据本线程中心思想更新标题为：**${topic}**` };
      }
    });
    registeredCmds.push("/title");

    // Host maintenance slash command (/dsh-host status | reload | restart [force])
    safeRegister({
      name: "dsh-host",
      description: "查看电脑端 DSH 版本与更新、刷新桌面界面或安全重启电脑端",
      input: { hint: "[status | reload | restart | restart force]" },
      handler: (invocation) => hostOps.handleSlashCommand(invocation)
    });
    registeredCmds.push("/dsh-host");

    writeLog("commands registered", { registeredCmds, hasNativeCompact: hasCompact });
  } else {
    writeLog("ctx.commands unavailable; slash commands skipped");
  }

  // Mount /api/dsh-go-effort/outsource HTTP state endpoint on webServer
  if (typeof ctx.inject === "function") {
    ctx.inject(["webServer"], (sub) => {
      const webServer = sub?.get?.("webServer") ?? sub?.webServer ?? null;
      if (!webServer || typeof webServer.register !== "function") {
        writeLog("outsource route: webServer unavailable");
        return;
      }
      if (!globalThis.__DSH_GO_EFFORT_HOST_OPS_ROUTE__) {
        globalThis.__DSH_GO_EFFORT_HOST_OPS_ROUTE__ = true;
        const disposeHostOps = webServer.register({
          kind: "exact",
          path: HOST_OPS_API_PATH,
          handler: (req, res) => void hostOps.handleHttpRequest(req, res)
        });
        const disposeHostReloadStream = webServer.register({
          kind: "exact",
          path: HOST_RELOAD_STREAM_PATH,
          handler: (req, res) => hostOps.handleReloadStream(req, res)
        });
        writeLog("host-ops HTTP routes mounted", {
          paths: [HOST_OPS_API_PATH, HOST_RELOAD_STREAM_PATH],
          port: webServer.port ?? null
        });
        sub.effect?.(() => () => {
          globalThis.__DSH_GO_EFFORT_HOST_OPS_ROUTE__ = false;
          try {
            if (typeof disposeHostOps === "function") disposeHostOps();
            else disposeHostOps?.dispose?.();
          } catch {}
          try {
            if (typeof disposeHostReloadStream === "function") disposeHostReloadStream();
            else disposeHostReloadStream?.dispose?.();
          } catch {}
          hostOps.dispose();
        });
      }
      if (globalThis.__DSH_GO_EFFORT_OUTSOURCE_ROUTE__) {
        writeLog("outsource route: already mounted");
        return;
      }
      globalThis.__DSH_GO_EFFORT_OUTSOURCE_ROUTE__ = true;
      const disposeOutsourceRoute = webServer.register({
        kind: "exact",
        path: OUTSOURCE_API_PATH,
        handler: (req, res) =>
          void handleOutsourceHttpRequest(req, res, outsourceStore, writeLog, {
            resolveCwdFn: (sid) => {
              if (!sid) return "";
              try {
                const sess = ctx.get?.("sessions")?.get?.(sid) ?? ctx.sessions?.get?.(sid);
                return String(sess?.header?.cwd ?? sess?.cwd ?? "").trim();
              } catch {
                return "";
              }
            }
          })
      });
      writeLog("outsource HTTP route mounted", { path: OUTSOURCE_API_PATH, port: webServer.port ?? null });
      sub.effect?.(() => () => {
        globalThis.__DSH_GO_EFFORT_OUTSOURCE_ROUTE__ = false;
        try {
          if (typeof disposeOutsourceRoute === "function") disposeOutsourceRoute();
          else disposeOutsourceRoute?.dispose?.();
        } catch {}
      });
    });
  }

  // Host fallback: mount dsh-finder-reveal exact HTTP routes on webServer (same pattern as dsh-agy-link)
  // so Finder right-click reveal / preview / zip never falls through to 405 static handler.
  if (typeof ctx.inject === "function") {
    ctx.inject(["webServer"], (sub) => {
      const webServer = sub?.get?.("webServer") ?? sub?.webServer ?? null;
      if (!webServer || typeof webServer.register !== "function") {
        writeLog("finder-reveal fallback: webServer unavailable");
        return;
      }
      if (globalThis.__DSH_FINDER_ROUTES_MOUNTED__) {
        writeLog("finder-reveal fallback: routes already mounted");
        return;
      }
      const finderModPath = path.resolve(__dirname, "..", "dsh-finder-reveal", "index.js");
      if (!fs.existsSync(finderModPath)) {
        writeLog("finder-reveal fallback: module not found", { finderModPath });
        return;
      }
      globalThis.__DSH_FINDER_ROUTES_MOUNTED__ = true;
      let disposers = [];
      let liveMonitor = null;
      let disposed = false;
      import(pathToFileURL(finderModPath).href)
        .then((mod) => {
          if (disposed) return;
          if (typeof mod.createDshLiveMonitor === "function") {
            liveMonitor = mod.createDshLiveMonitor(ctx);
          }
          const routes = [
            { kind: "exact", path: "/plugins/finder-reveal/open", handler: (req, res) => void mod.handleOpenRequest(req, res) },
            { kind: "exact", path: "/plugins/finder-reveal/view", handler: (req, res) => mod.handleViewRequest(req, res) },
            { kind: "exact", path: "/plugins/finder-reveal/zip", handler: (req, res) => void mod.handleZipRequest(req, res) },
            ...(liveMonitor
              ? [
                  { kind: "exact", path: "/plugins/finder-reveal/live", handler: (req, res) => void Promise.resolve(liveMonitor.handleSnapshotRequest(req, res)).catch((err) => writeLog("finder-reveal live error", String(err))) },
                  { kind: "exact", path: "/plugins/finder-reveal/live/stream", handler: (req, res) => void Promise.resolve(liveMonitor.handleStreamRequest(req, res)).catch((err) => writeLog("finder-reveal live stream error", String(err))) }
                ]
              : [])
          ];
          disposers = routes.map((r) => webServer.register(r));
          writeLog("finder-reveal exact routes mounted via dsh-go-effort", {
            port: webServer.port ?? null,
            paths: routes.map((r) => r.path)
          });
        })
        .catch((err) => {
          globalThis.__DSH_FINDER_ROUTES_MOUNTED__ = false;
          writeLog("finder-reveal fallback import failed", String(err));
        });

      sub.effect?.(() => () => {
        disposed = true;
        globalThis.__DSH_FINDER_ROUTES_MOUNTED__ = false;
        try {
          liveMonitor?.dispose?.();
        } catch {}
        for (const d of disposers) {
          try {
            if (typeof d === "function") d();
            else d?.dispose?.();
          } catch {}
        }
      });
    });
  }

  // Host fallback: auto-summarize thread topic title on turn 1 (and refine on turn 2 if turn 1 was a greeting).
  if (typeof ctx.on === "function" && !globalThis.__DSH_AUTO_TITLE_MOUNTED__) {
    globalThis.__DSH_AUTO_TITLE_MOUNTED__ = true;
    const sessionState = new Map();
    const finderModPath = path.resolve(__dirname, "..", "dsh-finder-reveal", "index.js");
    const offAutoTitle = ctx.on("session/event", (sessionOrId, event) => {
      if (!sessionOrId || !event || event.type !== "turn/end") return;
      if (event.reason?.kind === "error" || event.data?.reason?.kind === "error") return;
      const session =
        typeof sessionOrId === "string"
          ? ctx.get?.("sessions")?.get?.(sessionOrId) ?? null
          : sessionOrId;
      if (!session) return;
      const sid = String(session.id || session.sessionId || (typeof sessionOrId === "string" ? sessionOrId : ""));
      if (!sid) return;
      const titles = ctx.get?.("sessionTitle") ?? ctx.sessionTitle ?? null;
      if (!titles || typeof titles.rename !== "function") return;
      const st = sessionState.get(sid) || { titledAtTurn: 0, inFlight: false };
      if (st.inFlight) return;
      if (!fs.existsSync(finderModPath)) return;
      st.inFlight = true;
      sessionState.set(sid, st);
      import(pathToFileURL(finderModPath).href)
        .then(async (mod) => {
          const snippet = mod.extractSessionDialogSnippet(session);
          if (!snippet.userText && !snippet.assistantText) return;
          const turn = Math.max(1, snippet.turnCount);
          const shouldRun =
            (st.titledAtTurn === 0 && turn >= 1) ||
            (st.titledAtTurn === 1 && snippet.firstUserIsGreeting && turn >= 2);
          if (!shouldRun) return;
          const llm = ctx.get?.("llm") ?? ctx.llm ?? null;
          const topic = await mod.generateThreadTopicTitle({
            llm,
            userText: snippet.userText,
            assistantText: snippet.assistantText,
            onLog: (msg, detail) => writeLog(`auto-title ${msg}`, detail)
          });
          if (topic && topic.length >= 3) {
            titles.rename(session, topic);
            st.titledAtTurn = turn;
            writeLog("auto-title renamed session", { sessionId: sid, turn, title: topic });
          }
        })
        .catch((err) => {
          writeLog("auto-title failed", { sessionId: sid, error: String(err) });
        })
        .finally(() => {
          st.inFlight = false;
          sessionState.set(sid, st);
        });
    });
    ctx.effect?.(() => () => {
      globalThis.__DSH_AUTO_TITLE_MOUNTED__ = false;
      if (typeof offAutoTitle === "function") offAutoTitle();
    });
  }

  ctx.effect?.(() => () => {
    try { hostOps.dispose(); } catch {}
    try { offOutsourceLlmStream?.(); } catch {}
    try { offOutsourcePreStep?.(); } catch {}
    if (quotaDebounce) clearTimeout(quotaDebounce);
    if (quotaPollTimer) clearInterval(quotaPollTimer);
    try { quotaWatcher?.close?.(); } catch {}
    for (const off of commandDisposers) {
      try { off(); } catch {}
    }
    try {
      if (typeof handle === "function") handle();
      else if (typeof handle?.dispose === "function") handle.dispose();
      else if (typeof handle?.replace === "function") handle.replace([]);
    } catch {}
    try {
      restoreListModels?.();
    } catch {}
  });
}

export default { name, inject, apply };
