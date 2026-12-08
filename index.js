import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { createRotatingLogger } from "./src/common/logger.js";
import {
  DEFAULT_AGY_POOL_PATH,
  formatCacheWarmthStatus,
  readAgyPoolQuotaSummary,
  formatQuotaMarkdown
} from "./src/effort/quota.js";
import {
  VALID_EFFORTS,
  isLlmAdapterLoaded,
  encodeEffortModelId,
  decodeEffortModelId,
  formatEffortLabel,
  extractEfforts,
  safeResolveModelInfo,
  resolveTargetSourceProviders,
  createEffortDirectAdapter
} from "./src/effort/adapter.js";
import {
  evaluateQuotaPace,
  extractTurnSignals,
  resolveSmartTurnDecision
} from "./src/effort/smart-router.js";
import {
  collectMarkdownFiles,
  handleMdCommand
} from "./src/commands/md-reader.js";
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
  createHostOpsController,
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
  hasRealUserInput,
  encodeEffortModelId,
  decodeEffortModelId,
  formatEffortLabel,
  formatCacheWarmthStatus,
  readAgyPoolQuotaSummary,
  formatQuotaMarkdown,
  createEffortDirectAdapter,
  evaluateQuotaPace,
  extractTurnSignals,
  resolveSmartTurnDecision,
  collectMarkdownFiles,
  handleMdCommand
};

export const name = "dsh-go-effort";
export const inject = ["llm", "commands"];

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RUNTIME_LOG_PATH = path.join(__dirname, "runtime.log");
const writeLog = createRotatingLogger(RUNTIME_LOG_PATH);

const DEFAULT_PROVIDER_ID = "effort-direct";
const DEFAULT_PROVIDER_NAME = "思考强度直选";
const DEFAULT_SOURCE_PROVIDERS = ["antigravity"];
const DEFAULT_PIN_MODELS = ["gemini-4-neon", "gemini-4-carbon", "gemini-4-hydrogen"];
const DEFAULT_MD_ROOTS = [
  path.join(os.homedir(), "Documents", "dsh调优"),
  path.join(os.homedir(), "Documents")
];
const DEFAULT_AUTO_COMPACT_WINDOW = 400_000;
const QUOTA_POLL_INTERVAL_MS = 120_000;

function normalizeConfig(raw = {}) {
  const enabled = raw.enabled !== false && raw.enabled !== "false";
  const providerId = typeof raw.providerId === "string" && raw.providerId.trim()
    ? raw.providerId.trim()
    : DEFAULT_PROVIDER_ID;
  const providerName = typeof raw.providerName === "string" && raw.providerName.trim()
    ? raw.providerName.trim()
    : DEFAULT_PROVIDER_NAME;
  const sourceProviders = Array.isArray(raw.sourceProviders) && raw.sourceProviders.length > 0
    ? raw.sourceProviders.map((s) => String(s).trim()).filter(Boolean)
    : DEFAULT_SOURCE_PROVIDERS;
  const pinModels = Array.isArray(raw.pinModels) && raw.pinModels.length > 0
    ? raw.pinModels.map((s) => String(s).trim().toLowerCase()).filter(Boolean)
    : DEFAULT_PIN_MODELS;
  const patchOriginalCatalog = raw.patchOriginalCatalog !== false;
  const labelStyle = raw.labelStyle === "en" ? "en" : "zh";
  const showQuotaInGroupName = raw.showQuotaInGroupName !== false;
  const agyPoolPath = typeof raw.agyPoolPath === "string" && raw.agyPoolPath.trim()
    ? raw.agyPoolPath.trim()
    : DEFAULT_AGY_POOL_PATH;
  const autoCompactWindow = typeof raw.autoCompactWindow === "number" && Number.isFinite(raw.autoCompactWindow) && raw.autoCompactWindow >= 0
    ? Math.floor(raw.autoCompactWindow)
    : DEFAULT_AUTO_COMPACT_WINDOW;
  const mdRoots = Array.isArray(raw.mdRoots) && raw.mdRoots.length > 0
    ? raw.mdRoots.map((s) => String(s).trim()).filter(Boolean)
    : DEFAULT_MD_ROOTS;
  return {
    enabled,
    providerId,
    providerName,
    sourceProviders,
    pinModels,
    patchOriginalCatalog,
    labelStyle,
    showQuotaInGroupName,
    agyPoolPath,
    autoCompactWindow,
    mdRoots
  };
}

export function apply(ctx, entryConfig = {}) {
  const cfg = normalizeConfig(entryConfig);
  if (!cfg.enabled) {
    writeLog("plugin disabled by config");
    return;
  }

  const llm = ctx.llm;
  const llmAdapterLoaded = isLlmAdapterLoaded();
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

  const adapter = createEffortDirectAdapter(llm, rawListModels, cfg, runtimeState, writeLog);
  let handle = null;
  try {
    handle = llm.registerAdapter([cfg.providerId], adapter);
    writeLog("registerAdapter succeeded", { providerId: cfg.providerId });
  } catch (err) {
    writeLog("registerAdapter failed", String(err));
    restoreListModels?.();
    return;
  }

  // Watch pool.json for real quota percentage / coarse bucket changes (never churn every minute).
  let quotaWatcher = null;
  let quotaPollTimer = null;
  let quotaDebounce = null;
  if (cfg.showQuotaInGroupName && cfg.agyPoolPath) {
    let lastRefreshKey = readAgyPoolQuotaSummary(cfg.agyPoolPath)?.refreshKey ?? "";
    const checkQuotaChanged = () => {
      const summary = readAgyPoolQuotaSummary(cfg.agyPoolPath);
      const nextKey = summary?.refreshKey ?? "";
      if (!nextKey || nextKey === lastRefreshKey) return;
      lastRefreshKey = nextKey;
      writeLog("pool.json quota updated, refreshing provider group", { compactTag: summary.compactTag, refreshKey: nextKey });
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
    quotaPollTimer = setInterval(checkQuotaChanged, QUOTA_POLL_INTERVAL_MS);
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
            `- 插件版本：\`0.8.0\`（LlmAdapter 基类：${runtimeState.llmAdapterLoaded ? "已继承原生基类" : "兼容模式"} · 网页免费池：真直通模式 / 0 消耗 AGY）`,
            `- 直选分组：**${adapter.providerInfo().name}**（\`${cfg.providerId}\`），当前已展开 **${models.length}** 个思考档位项`,
            `- 源通道：${runtimeState.lastSourceProviders.map((p) => `\`${p}\``).join("、") || "（等待加载）"}`,
            `- 自动压缩软窗口：\`${cfg.autoCompactWindow > 0 ? cfg.autoCompactWindow.toLocaleString("en-US") : "跟随上游"}\` tokens`,
            `- 缓存热窗口：${formatCacheWarmthStatus(runtimeState.cacheTracker)}`,
            `- 置顶模型：${cfg.pinModels.map((m) => `\`${m}\``).join("、")}`,
            `- 当前 \`/effort\` 临时覆盖：\`${runtimeState.effortOverride}\`${runtimeState.lastRouteDecision ? `（最近路由：${runtimeState.lastRouteDecision.tier} · ${runtimeState.lastRouteDecision.reason}）` : ""}`,
            `- 双池切换状态：**${outsourceBadge}**（${outsourceState.onceOnly ? "仅本次" : "持续"} · ${outsourceState.keepHistory ? "留记录" : "临时"} · ${outsourceState.attachProject ? "附带项目" : "项目按需"} · BrowserOS neo ${browserProbe.connected ? "已连接" : "未连接"}）`,
            `- \`/md\` 可读目录：${cfg.mdRoots.map((r) => `\`${r}\``).join("、")}`,
            ``,
            formatQuotaMarkdown(quotaSummary),
            ``,
            `**手机端 DSH Go 快捷用法**：`,
            `- 双池切模型：点顶部/底部模型胶囊，直接在「反重力池 / Gemini 网页免费池」间切换模型与思考强度`,
            `- 查额度：发 \`/quota\` 或 \`/go-status\``,
            `- 看文档：发 \`/md\` 列清单，发 \`/md 1\` 直接阅读`,
            `- 切档位：发 \`/effort smart|low|medium|high|xhigh|auto\`（\`smart\` 开启配额速率+5分钟热缓存自适应档位）`,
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

    // Host maintenance slash command (/dsh-host status | reload | restart wait | restart force | cancel)
    safeRegister({
      name: "dsh-host",
      description: "查看电脑端更新、0打断刷界面、等任务完后自动重启、强重启自动续跑或取消排队",
      input: { hint: "[status | reload | restart wait | restart force | cancel]" },
      handler: (invocation) => hostOps.handleSlashCommand(invocation)
    });
    registeredCmds.push("/dsh-host");

    writeLog("commands registered", { registeredCmds, hasNativeCompact: hasCompact });
  } else {
    writeLog("ctx.commands unavailable; slash commands skipped");
  }

  // Mount HTTP routes for host-ops & outsource state on webServer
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
