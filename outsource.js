import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { executeWebGeminiDirect, fetchWebGeminiPage } from "./web-gemini-runner.js";

export const OUTSOURCE_API_PATH = "/api/dsh-go-effort/outsource";
export const OUTSOURCE_PENDING_SESSION = "__pending__";
const PENDING_TTL_MS = 3 * 60_000;
const TICKET_TTL_MS = 5 * 60_000;
const PROBE_CACHE_TTL_MS = 3_000;

export const WEB_GEMINI_MODELS = Object.freeze([
  Object.freeze({ id: "carbon", name: "4 Carbon", shortName: "Carbon", menuMatch: "4 Carbon", desc: "代码与复杂工作" }),
  Object.freeze({ id: "neon", name: "4 Neon", shortName: "Neon", menuMatch: "4 Neon", desc: "更深入的分析" }),
  Object.freeze({ id: "hydrogen", name: "4 Hydrogen", shortName: "Hydrogen", menuMatch: "4 Hydrogen", desc: "高速日常处理" }),
  Object.freeze({ id: "auto", name: "自动", shortName: "自动", menuMatch: "自动", desc: "按需求自动匹配" })
]);

export const WEB_GEMINI_THINKING_LEVELS = Object.freeze([
  Object.freeze({ id: "low", label: "低", menuMatch: "低 快速、高效", desc: "快速、高效" }),
  Object.freeze({ id: "medium", label: "中", menuMatch: "中 深度适中", desc: "深度适中" }),
  Object.freeze({ id: "high", label: "高", menuMatch: "高 超级详尽", desc: "超级详尽" })
]);

const MODEL_MAP = new Map(WEB_GEMINI_MODELS.map((m) => [m.id, m]));
const THINKING_MAP = new Map(WEB_GEMINI_THINKING_LEVELS.map((t) => [t.id, t]));

const MODEL_ALIASES = new Map([
  ["carbon", "carbon"],
  ["4 carbon", "carbon"],
  ["4-carbon", "carbon"],
  ["gemini-4-carbon", "carbon"],
  ["neon", "neon"],
  ["4 neon", "neon"],
  ["4-neon", "neon"],
  ["gemini-4-neon", "neon"],
  ["hydrogen", "hydrogen"],
  ["4 hydrogen", "hydrogen"],
  ["4-hydrogen", "hydrogen"],
  ["gemini-4-hydrogen", "hydrogen"],
  ["auto", "auto"],
  ["自动", "auto"]
]);

const THINKING_ALIASES = new Map([
  ["low", "low"],
  ["低", "low"],
  ["medium", "medium"],
  ["med", "medium"],
  ["中", "medium"],
  ["high", "high"],
  ["高", "high"]
]);

// Backward-compatible legacy preset aliases so older cached clients never get rejected
const LEGACY_PRESET_MAP = new Map([
  ["review", { enabled: true, model: "carbon", thinking: "high", webSearch: false }],
  ["research", { enabled: true, model: "neon", thinking: "medium", webSearch: true }],
  ["summary", { enabled: true, model: "neon", thinking: "medium", webSearch: false }],
  ["plan", { enabled: true, model: "carbon", thinking: "high", webSearch: false }],
  ["custom", { enabled: true }]
]);

export function normalizeWebGeminiModel(raw) {
  const key = String(raw ?? "").trim().toLowerCase();
  return MODEL_ALIASES.get(key) ?? null;
}

export function normalizeWebGeminiThinking(raw) {
  const key = String(raw ?? "").trim().toLowerCase();
  return THINKING_ALIASES.get(key) ?? null;
}

export function getWebGeminiModelInfo(modelId) {
  return MODEL_MAP.get(modelId) ?? MODEL_MAP.get("neon");
}

export function getWebGeminiThinkingInfo(thinkingId) {
  return THINKING_MAP.get(thinkingId) ?? THINKING_MAP.get("medium");
}

export function formatOutsourceShortBadge(state) {
  if (!state || !state.enabled) return "反重力池";
  const m = getWebGeminiModelInfo(state.model);
  const t = getWebGeminiThinkingInfo(state.thinking);
  const parts = ["网页免费", m.shortName];
  if (m.id !== "auto") parts.push(t.label);
  if (state.webSearch) parts.push("联网");
  if (state.attachProject) parts.push("带项目");
  return parts.join(" · ");
}

export function resolveBrowserOsEndpoint(mcpConfigPath = path.join(os.homedir(), ".gemini", "config", "mcp_config.json")) {
  let host = "127.0.0.1";
  let port = 9010;
  let source = "default";
  try {
    if (mcpConfigPath && fs.existsSync(mcpConfigPath)) {
      const parsed = JSON.parse(fs.readFileSync(mcpConfigPath, "utf8"));
      const serverUrl = parsed?.mcpServers?.["browseros-neo"]?.serverUrl;
      if (typeof serverUrl === "string" && serverUrl.trim()) {
        const u = new URL(serverUrl.trim());
        host = u.hostname || host;
        port = u.port ? Number(u.port) : (u.protocol === "https:" ? 443 : 80);
        source = "mcp_config";
      }
    }
  } catch {
    // Fallback to default local BrowserOS neo MCP port
  }
  return { host, port, source };
}

export function probeTcpPort(host, port, timeoutMs = 800) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (connected, error = "") => {
      if (settled) return;
      settled = true;
      resolve({ connected, host, port, error, checkedAt: Date.now() });
    };
    const sock = net.createConnection({ host, port });
    sock.setTimeout(timeoutMs);
    sock.unref?.();
    sock.once("connect", () => {
      sock.destroy();
      finish(true);
    });
    sock.once("timeout", () => {
      sock.destroy();
      finish(false, "timeout");
    });
    sock.once("error", (err) => {
      sock.destroy();
      finish(false, err?.code || String(err));
    });
  });
}

export function createOutsourceStore(options = {}) {
  const sessions = new Map();
  const nowFn = typeof options.now === "function" ? options.now : () => Date.now();
  const mcpConfigPath = options.mcpConfigPath ?? path.join(os.homedir(), ".gemini", "config", "mcp_config.json");
  const probeFn = typeof options.probeFn === "function"
    ? options.probeFn
    : (host, port) => probeTcpPort(host, port, 800);

  let cachedProbe = null;
  const lastPendingPages = new Map();

  function rememberPendingPage(sessionId, info) {
    const key = normalizeSessionKey(sessionId);
    if (info && info.pageId) {
      lastPendingPages.set(key, { ...info, savedAt: nowFn() });
      lastPendingPages.set(OUTSOURCE_PENDING_SESSION, { ...info, savedAt: nowFn() });
    }
  }

  function getLastPendingPage(sessionId) {
    const key = normalizeSessionKey(sessionId);
    return lastPendingPages.get(key) ?? lastPendingPages.get(OUTSOURCE_PENDING_SESSION) ?? null;
  }

  function defaultState() {
    return {
      enabled: false,
      model: "neon",
      thinking: "medium",
      webSearch: false,
      onceOnly: true,
      keepHistory: false,
      attachProject: false,
      updatedAt: 0,
      lastTriggeredAt: 0
    };
  }

  function normalizeSessionKey(sessionId) {
    const clean = String(sessionId ?? "").trim();
    return clean || OUTSOURCE_PENDING_SESSION;
  }

  function getRaw(sessionId) {
    const key = normalizeSessionKey(sessionId);
    const existing = sessions.get(key);
    return existing ? { ...existing } : defaultState();
  }

  function getEffective(sessionId) {
    const key = normalizeSessionKey(sessionId);
    const direct = sessions.get(key);
    if (direct) return { ...direct, sourceKey: key };
    if (key !== OUTSOURCE_PENDING_SESSION) {
      const pending = sessions.get(OUTSOURCE_PENDING_SESSION);
      if (pending && pending.enabled && nowFn() - pending.updatedAt <= PENDING_TTL_MS) {
        return { ...pending, sourceKey: OUTSOURCE_PENDING_SESSION };
      }
    }
    return { ...defaultState(), sourceKey: key };
  }

  function update(sessionId, patch = {}) {
    const key = normalizeSessionKey(sessionId);
    const prev = getRaw(key);
    const next = { ...prev };

    if (patch.enabled !== undefined) {
      next.enabled = Boolean(patch.enabled);
    }
    if (patch.model !== undefined) {
      const m = normalizeWebGeminiModel(patch.model);
      if (!m) throw new Error(`不支持的网页模型：${patch.model}`);
      next.model = m;
    }
    if (patch.thinking !== undefined) {
      const t = normalizeWebGeminiThinking(patch.thinking);
      if (!t) throw new Error(`不支持的思考强度：${patch.thinking}`);
      next.thinking = t;
    }
    if (patch.webSearch !== undefined) {
      next.webSearch = Boolean(patch.webSearch);
    }
    if (patch.onceOnly !== undefined) {
      next.onceOnly = Boolean(patch.onceOnly);
    }
    if (patch.keepHistory !== undefined) {
      next.keepHistory = Boolean(patch.keepHistory);
    }
    if (patch.attachProject !== undefined) {
      next.attachProject = Boolean(patch.attachProject);
    }

    next.updatedAt = nowFn();
    sessions.set(key, next);
    if (key !== OUTSOURCE_PENDING_SESSION) {
      sessions.delete(OUTSOURCE_PENDING_SESSION);
    }
    return { ...next };
  }

  function consumeForTurn(sessionId) {
    const eff = getEffective(sessionId);
    if (!eff || !eff.enabled) return null;
    const triggeredAt = nowFn();
    const key = normalizeSessionKey(sessionId);
    const consumedState = {
      enabled: true,
      model: eff.model,
      thinking: eff.thinking,
      webSearch: eff.webSearch,
      onceOnly: eff.onceOnly,
      keepHistory: eff.keepHistory,
      attachProject: Boolean(eff.attachProject),
      modelInfo: getWebGeminiModelInfo(eff.model),
      thinkingInfo: getWebGeminiThinkingInfo(eff.thinking),
      triggeredAt
    };

    const nextStored = {
      enabled: !eff.onceOnly,
      model: eff.model,
      thinking: eff.thinking,
      webSearch: eff.webSearch,
      onceOnly: eff.onceOnly,
      keepHistory: eff.keepHistory,
      attachProject: Boolean(eff.attachProject),
      updatedAt: triggeredAt,
      lastTriggeredAt: triggeredAt
    };

    if (eff.sourceKey === OUTSOURCE_PENDING_SESSION && key !== OUTSOURCE_PENDING_SESSION) {
      sessions.delete(OUTSOURCE_PENDING_SESSION);
      sessions.set(key, nextStored);
    } else {
      sessions.set(eff.sourceKey, nextStored);
    }
    return consumedState;
  }

  async function probeBrowser(force = false) {
    const now = nowFn();
    if (!force && cachedProbe && now - cachedProbe.checkedAt < PROBE_CACHE_TTL_MS) {
      return { ...cachedProbe };
    }
    const ep = resolveBrowserOsEndpoint(mcpConfigPath);
    const res = await probeFn(ep.host, ep.port);
    cachedProbe = {
      connected: Boolean(res?.connected),
      host: ep.host,
      port: ep.port,
      source: ep.source,
      error: res?.error || "",
      checkedAt: res?.checkedAt || now
    };
    return { ...cachedProbe };
  }

  return {
    mcpConfigPath,
    getRaw,
    getEffective,
    update,
    consumeForTurn,
    probeBrowser,
    rememberPendingPage,
    getLastPendingPage
  };
}

function extractMessageText(message) {
  if (!message) return "";
  if (typeof message.content === "string") return message.content.trim();
  if (Array.isArray(message.content)) {
    return message.content
      .filter((b) => b && (b.type === "text" || typeof b.text === "string"))
      .map((b) => String(b.text || ""))
      .join("\n")
      .trim();
  }
  return "";
}

function extractImagePathsFromMessage(message, ctx) {
  const out = [];
  if (!message || !Array.isArray(message.content)) return out;
  for (const b of message.content) {
    if (!b || typeof b !== "object") continue;
    const src = (b.attachment && typeof b.attachment === "object" ? b.attachment : null) ?? b;
    let p = typeof src.path === "string" ? src.path : "";
    if (!p && b.type === "image" && src.attachmentId && ctx?.get) {
      try {
        p = ctx.get("attachments")?.fileHostPath?.(src) || "";
      } catch {}
    }
    if (p && fs.existsSync(p) && !out.includes(p)) {
      out.push(p);
    }
  }
  return out;
}

export function isRealUserMessage(m) {
  if (!m || m.role !== "user") return false;
  const kind = m.source?.kind;
  if (kind !== "user" && kind !== "human") return false;
  if (Array.isArray(m.content)) return m.content.length > 0;
  return typeof m.content === "string" && m.content.trim().length > 0;
}

export function hasRealUserInput(messages) {
  if (!Array.isArray(messages) || messages.length === 0) return false;
  return messages.some(isRealUserMessage);
}

function findLastRealUserMessage(messages) {
  if (!Array.isArray(messages)) return null;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (isRealUserMessage(messages[i])) return messages[i];
  }
  return null;
}

function buildCompactHistoryContext(messages, currentUserMsgId, maxChars = 3200) {
  if (!Array.isArray(messages) || messages.length === 0) return "";
  const pairs = [];
  for (const m of messages) {
    if (!m) continue;
    if (currentUserMsgId && m.id === currentUserMsgId) continue;
    if (m.role === "user" && isRealUserMessage(m)) {
      const t = extractMessageText(m);
      if (t) pairs.push(`用户：${t.slice(0, 600)}`);
    } else if (m.role === "assistant") {
      const t = extractMessageText(m);
      if (t) pairs.push(`助手：${t.slice(0, 900)}`);
    }
  }
  if (pairs.length === 0) return "";
  const recent = pairs.slice(-6);
  let acc = "";
  for (let i = recent.length - 1; i >= 0; i--) {
    const next = acc ? `${recent[i]}\n\n${acc}` : recent[i];
    if (next.length > maxChars) break;
    acc = next;
  }
  return acc;
}

function isAuxiliaryTitleRequest(llmOptions) {
  const sys = String(llmOptions?.system || "");
  if (/create a concise title|session-title|title-llm|生成.*标题/i.test(sys)) return true;
  if (Array.isArray(llmOptions?.messages)) {
    for (const m of llmOptions.messages) {
      if (m?.source?.kind === "dsh-session-title-llm") return true;
    }
  }
  return false;
}

export function createDirectTurnQueue(options = {}) {
  const nowFn = typeof options.now === "function" ? options.now : () => Date.now();
  const tickets = [];

  function prune() {
    const now = nowFn();
    for (let i = tickets.length - 1; i >= 0; i--) {
      if (now - tickets[i].createdAt > TICKET_TTL_MS) {
        tickets.splice(i, 1);
      }
    }
  }

  function enqueue(ticket) {
    prune();
    // Replace any stale unconsumed ticket for the same session
    if (ticket.sessionId) {
      for (let i = tickets.length - 1; i >= 0; i--) {
        if (tickets[i].sessionId === ticket.sessionId) {
          tickets.splice(i, 1);
        }
      }
    }
    const entry = {
      id: crypto.randomUUID(),
      createdAt: nowFn(),
      ...ticket
    };
    tickets.push(entry);
    return entry;
  }

  function takeMatching(llmOptions) {
    prune();
    if (tickets.length === 0) return null;
    if (isAuxiliaryTitleRequest(llmOptions)) return null;

    const reqSessionId = String(llmOptions?.sessionId ?? "").trim();
    const msgs = Array.isArray(llmOptions?.messages) ? llmOptions.messages : [];
    const msgIds = new Set(msgs.map((m) => m?.id).filter(Boolean));
    const lastUser = findLastRealUserMessage(msgs);
    const lastUserText = lastUser ? extractMessageText(lastUser) : "";

    // Pass 1: exact match on userMessageId (globally unique UUID)
    for (let i = tickets.length - 1; i >= 0; i--) {
      const t = tickets[i];
      if (t.userMessageId && msgIds.has(t.userMessageId)) {
        if (!reqSessionId || !t.sessionId || reqSessionId === t.sessionId) {
          tickets.splice(i, 1);
          return t;
        }
      }
    }

    // Pass 2: match on sessionId + same latest user text (handles hosts where message ids differ)
    if (reqSessionId) {
      for (let i = tickets.length - 1; i >= 0; i--) {
        const t = tickets[i];
        if (t.sessionId === reqSessionId) {
          if (!lastUserText || !t.userText || lastUserText === t.userText) {
            tickets.splice(i, 1);
            return t;
          }
        }
      }
    }

    return null;
  }

  function size() {
    prune();
    return tickets.length;
  }

  return { enqueue, takeMatching, size };
}

export function buildOutsourceSystemReminder(consumed) {
  const m = consumed.modelInfo ?? getWebGeminiModelInfo(consumed.model);
  const t = consumed.thinkingInfo ?? getWebGeminiThinkingInfo(consumed.thinking);
  return [
    `【直通 Gemini 网页免费池】模型：${m.name}`,
    ...(m.id === "auto" ? [] : [`思考强度：${t.label}`]),
    `联网：${consumed.webSearch ? "开启" : "关闭"}`,
    `记录：${consumed.keepHistory ? "保留" : "临时"}`,
    `附带项目：${consumed.attachProject ? "开启" : "按需自动"}`
  ].join(" · ");
}

function resolveSessionCwd(payload, ctx, sessionId) {
  const candidates = [
    payload?.agent?.session?.header?.cwd,
    payload?.agent?.session?.cwd,
    payload?.agent?.cwd,
    payload?.cwd
  ];
  for (const c of candidates) {
    if (typeof c === "string" && c.trim()) return c.trim();
  }
  if (sessionId && ctx) {
    try {
      const sess = ctx.get?.("sessions")?.get?.(sessionId) ?? ctx.sessions?.get?.(sessionId);
      const cwd = sess?.header?.cwd ?? sess?.cwd;
      if (typeof cwd === "string" && cwd.trim()) return cwd.trim();
    } catch {}
  }
  return "";
}

/**
 * Stage 1 hook (`agent/pre-step`): on step === 1 with real user input, consume
 * Web Gemini free pool state and enqueue an exact direct-execution ticket.
 * Never injects synthetic `<system-reminder>` messages that dsh-agy-link strips.
 */
export function installOutsourcePreStepHook(ctx, store, writeLog = () => {}, directQueue = null) {
  if (!ctx || typeof ctx.on !== "function") return () => {};
  const queue = directQueue || createDirectTurnQueue();

  const off = ctx.on("agent/pre-step", async (payload, next) => {
    const decision = await next();
    if (!decision || decision.kind === "reject" || payload?.signal?.aborted) {
      return decision;
    }
    const step = Number(payload?.step ?? 0);
    if (step !== 1) return decision;
    const incoming = Array.isArray(decision.messages) && decision.messages.length > 0
      ? decision.messages
      : (Array.isArray(payload?.messages) ? payload.messages : []);
    if (!hasRealUserInput(incoming)) return decision;

    const sessionId = String(
      payload?.agent?.session?.id ??
      payload?.agent?.sessionId ??
      payload?.sessionId ??
      ""
    ).trim();

    const consumed = store.consumeForTurn(sessionId);
    if (!consumed) return decision;

    const lastUserMsg = findLastRealUserMessage(incoming);
    const userText = extractMessageText(lastUserMsg);
    const userMessageId = String(lastUserMsg?.id ?? "").trim();
    const cwd = resolveSessionCwd(payload, ctx, sessionId);
    const imageFiles = extractImagePathsFromMessage(lastUserMsg, ctx);
    const allHistoryMsgs = Array.isArray(payload?.messages) ? payload.messages : [];
    const historyContext = buildCompactHistoryContext(allHistoryMsgs, userMessageId);

    const ticket = queue.enqueue({
      sessionId,
      userMessageId,
      userText,
      cwd,
      imageFiles,
      historyContext,
      consumed
    });

    writeLog("web-gemini direct turn queued", {
      ticketId: ticket.id,
      sessionId: sessionId || "(pending)",
      userMessageId: userMessageId || "(none)",
      cwd: cwd || "(none)",
      model: consumed.model,
      thinking: consumed.thinking,
      webSearch: consumed.webSearch,
      attachProject: consumed.attachProject,
      onceOnly: consumed.onceOnly,
      keepHistory: consumed.keepHistory
    });

    return decision;
  });

  return typeof off === "function" ? off : () => {};
}

function splitTextForStreaming(text, chunkSize = 180) {
  const out = [];
  const s = String(text || "");
  for (let i = 0; i < s.length; i += chunkSize) {
    out.push(s.slice(i, i + chunkSize));
  }
  return out;
}

export async function* streamDirectWebGeminiTurn(ticket, llmOptions, deps = {}) {
  const signal = llmOptions?.signal;
  const writeLog = typeof deps.writeLog === "function" ? deps.writeLog : () => {};
  const runner = typeof deps.executeRunner === "function" ? deps.executeRunner : executeWebGeminiDirect;

  const fallbackUser = findLastRealUserMessage(llmOptions?.messages);
  const promptText = (ticket.userText || extractMessageText(fallbackUser) || "").trim();
  const historyContext = ticket.historyContext || buildCompactHistoryContext(llmOptions?.messages, ticket.userMessageId);

  let blockIdx = 0;
  let reasoningAcc = "";
  let reasoningOpen = false;

  const openReasoning = () => {
    reasoningOpen = true;
    return { type: "block-start", index: blockIdx, blockType: "reasoning" };
  };
  const closeReasoning = () => {
    if (!reasoningOpen) return null;
    reasoningOpen = false;
    const chunk = {
      type: "block-end",
      index: blockIdx,
      block: { type: "reasoning", text: reasoningAcc }
    };
    blockIdx += 1;
    return chunk;
  };

  let finalOutput = "";
  let completedOk = false;

  try {
    yield openReasoning();

    const gen = runner({
      promptText,
      historyContext,
      cwd: ticket.cwd,
      state: ticket.consumed,
      imageFiles: ticket.imageFiles || [],
      mcpConfigPath: deps.mcpConfigPath,
      serverUrl: deps.serverUrl,
      clientFactory: deps.clientFactory,
      signal,
      writeLog
    });

    for await (const ev of gen) {
      if (signal?.aborted) {
        throw signal.reason ?? new Error("aborted");
      }
      if (ev.kind === "progress" && ev.text) {
        reasoningAcc += ev.text;
        yield { type: "reasoning-delta", index: blockIdx, text: ev.text };
      } else if (ev.kind === "done") {
        completedOk = true;
        const footerParts = [
          `🌐 以上由 **Gemini 网页免费池（${ev.actualLabel}）** 后台直通完成`,
          `耗时 ${ev.elapsedSec} 秒`,
          `反重力额度消耗：**0**`
        ];
        if (ev.packStats && ev.packStats.includedCount > 0) {
          footerParts.push(`随附脱敏项目文件 ${ev.packStats.includedCount} 个`);
        }
        const extraLines = [];
        if (ev.resultFile) {
          const base = path.basename(ev.resultFile);
          extraLines.push(`> 成品归档：[${base}](<file://${ev.resultFile}>)`);
        }
        if (ev.url) {
          extraLines.push(`> 网页记录：${ev.url}`);
        }
        finalOutput = [
          ev.body,
          "",
          "---",
          `> ${footerParts.join(" · ")}`,
          ...extraLines
        ].join("\n");
      } else if (ev.kind === "blocked") {
        if (ev.pageId && deps.store?.rememberPendingPage) {
          deps.store.rememberPendingPage(ticket.sessionId, {
            pageId: ev.pageId,
            cwd: ticket.cwd || "",
            resultFile: ev.resultFile || "",
            url: ev.url || ""
          });
        }
        finalOutput = [
          `### ⚠️ Gemini 网页免费池未能完成本次直通执行`,
          "",
          ev.reason || "网页端执行受阻，请检查 BrowserOS neo 后台标签页。",
          ...(ev.url ? ["", `- 相关页面：${ev.url}`] : []),
          ...(ev.pageId ? ["", `- 一键补抓：待网页写完后直接发 \`/web-gemini fetch ${ev.pageId}\` 即可抓回并归档`] : []),
          "",
          `> 本次严格绕开反重力，**未消耗任何反重力额度**。`
        ].join("\n");
      }
    }

    const endReasoning = closeReasoning();
    if (endReasoning) yield endReasoning;

    if (!finalOutput) {
      finalOutput = "⚠️ Gemini 网页免费池未返回有效正文，请检查 BrowserOS neo 后重试（本次未消耗反重力额度）。";
    }

    yield { type: "block-start", index: blockIdx, blockType: "text" };
    for (const part of splitTextForStreaming(finalOutput, 240)) {
      yield { type: "text-delta", index: blockIdx, text: part };
    }
    yield {
      type: "block-end",
      index: blockIdx,
      block: { type: "text", text: finalOutput }
    };

    yield {
      type: "usage",
      usage: { inputTokens: 0, outputTokens: 0 }
    };
    yield {
      type: "finish",
      reason: { kind: "stop" }
    };
    writeLog("web-gemini direct turn finished", {
      sessionId: ticket.sessionId || "(pending)",
      completedOk,
      outputLen: finalOutput.length
    });
  } catch (err) {
    const endReasoning = closeReasoning();
    if (endReasoning) yield endReasoning;

    if (signal?.aborted) {
      writeLog("web-gemini direct turn aborted", { sessionId: ticket.sessionId || "(pending)" });
      yield {
        type: "finish",
        reason: { kind: "aborted" }
      };
      return;
    }

    const msg = err instanceof Error ? err.message : String(err);
    writeLog("web-gemini direct turn failed", { sessionId: ticket.sessionId || "(pending)", error: msg });
    const errText = `⚠️ Gemini 网页免费池直通执行异常：${msg}\n\n> 本次未消耗任何反重力额度。`;
    yield { type: "block-start", index: blockIdx, blockType: "text" };
    yield { type: "text-delta", index: blockIdx, text: errText };
    yield { type: "block-end", index: blockIdx, block: { type: "text", text: errText } };
    yield { type: "usage", usage: { inputTokens: 0, outputTokens: 0 } };
    yield { type: "finish", reason: { kind: "stop" } };
  }
}

/**
 * Stage 2 hook (`llm/stream` waterfall): intercepts ANY provider (antigravity,
 * 00-effort-direct, etc.) when a direct Web Gemini ticket was queued for this turn.
 * Completely short-circuits `next()` so AGY is NEVER invoked and consumes 0 quota.
 */
export function installOutsourceLlmStreamHook(ctx, store, directQueue, deps = {}) {
  if (!ctx || typeof ctx.on !== "function") return () => {};
  const writeLog = typeof deps.writeLog === "function" ? deps.writeLog : () => {};

  const handler = (llmOptions, next) => {
    const ticket = directQueue?.takeMatching?.(llmOptions);
    if (!ticket) {
      return next();
    }
    writeLog("llm/stream intercepted -> direct Web Gemini (0 AGY quota)", {
      ticketId: ticket.id,
      sessionId: ticket.sessionId || llmOptions?.sessionId || "(none)",
      bypassedProvider: llmOptions?.provider || "(unknown)",
      bypassedModel: llmOptions?.model || "(unknown)",
      webModel: ticket.consumed?.model,
      webThinking: ticket.consumed?.thinking
    });
    return streamDirectWebGeminiTurn(ticket, llmOptions, {
      ...deps,
      store,
      mcpConfigPath: deps.mcpConfigPath ?? store?.mcpConfigPath,
      writeLog
    });
  };

  const off = ctx.on("llm/stream", handler, { global: true });
  return typeof off === "function" ? off : () => {};
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store"
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error("request body too large"));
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
      } catch {
        reject(new Error("invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

function buildApiPayload(sessionId, state, browser) {
  return {
    ok: true,
    version: "0.6.0",
    directMode: true,
    sessionId: sessionId || "",
    state: {
      enabled: Boolean(state.enabled),
      model: state.model,
      thinking: state.thinking,
      webSearch: Boolean(state.webSearch),
      onceOnly: Boolean(state.onceOnly),
      keepHistory: Boolean(state.keepHistory),
      attachProject: Boolean(state.attachProject),
      updatedAt: state.updatedAt || 0,
      lastTriggeredAt: state.lastTriggeredAt || 0
    },
    badge: formatOutsourceShortBadge(state),
    models: WEB_GEMINI_MODELS,
    thinkingLevels: WEB_GEMINI_THINKING_LEVELS,
    browser
  };
}

export async function handleOutsourceHttpRequest(req, res, store, writeLog = () => {}) {
  try {
    const method = String(req.method || "GET").toUpperCase();
    const parsedUrl = new URL(req.url || OUTSOURCE_API_PATH, "http://127.0.0.1");

    if (method === "GET") {
      const sessionId = parsedUrl.searchParams.get("sessionId") || "";
      const refresh = parsedUrl.searchParams.get("refresh") === "1" || parsedUrl.searchParams.get("refresh") === "true";
      const state = store.getEffective(sessionId);
      const browser = await store.probeBrowser(refresh);
      return sendJson(res, 200, buildApiPayload(sessionId, state, browser));
    }

    if (method === "POST") {
      const body = await readJsonBody(req);
      const sessionId = String(body?.sessionId ?? parsedUrl.searchParams.get("sessionId") ?? "").trim();
      const patch = {};
      if (body?.enabled !== undefined) patch.enabled = body.enabled;
      if (body?.model !== undefined) patch.model = body.model;
      if (body?.thinking !== undefined) patch.thinking = body.thinking;
      if (body?.webSearch !== undefined) patch.webSearch = body.webSearch;
      if (body?.onceOnly !== undefined) patch.onceOnly = body.onceOnly;
      if (body?.keepHistory !== undefined) patch.keepHistory = body.keepHistory;
      if (body?.attachProject !== undefined) patch.attachProject = body.attachProject;

      const updated = store.update(sessionId, patch);
      const browser = await store.probeBrowser(Boolean(body?.refresh));
      writeLog("outsource state updated via HTTP", {
        sessionId: sessionId || OUTSOURCE_PENDING_SESSION,
        enabled: updated.enabled,
        model: updated.model,
        thinking: updated.thinking,
        webSearch: updated.webSearch,
        attachProject: updated.attachProject,
        onceOnly: updated.onceOnly,
        keepHistory: updated.keepHistory
      });
      return sendJson(res, 200, buildApiPayload(sessionId, updated, browser));
    }

    return sendJson(res, 405, { ok: false, error: `Method ${method} not allowed` });
  } catch (err) {
    writeLog("outsource HTTP error", String(err));
    return sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) });
  }
}

function parseBoolFlag(val) {
  const s = String(val ?? "").trim().toLowerCase();
  return s === "1" || s === "true" || s === "on" || s === "yes";
}

function formatStatusReply(st, browser) {
  const m = getWebGeminiModelInfo(st.model);
  const t = getWebGeminiThinkingInfo(st.thinking);
  const channelText = st.enabled
    ? `**Gemini 网页免费池 · 真直通（0 消耗反重力）**（\`${m.name}\`${m.id === "auto" ? "" : ` · 思考：${t.label}`}${st.webSearch ? " · 联网" : ""}${st.attachProject ? " · 附带本项目" : ""}）`
    : `**反重力模型池**（默认主模型）`;
  const tag = `[wg:v=6;enabled=${st.enabled ? 1 : 0};model=${st.model};thinking=${st.thinking};search=${st.webSearch ? 1 : 0};once=${st.onceOnly ? 1 : 0};keep=${st.keepHistory ? 1 : 0};proj=${st.attachProject ? 1 : 0};conn=${browser.connected ? 1 : 0}]`;
  return [
    `### 双池切换状态`,
    `- 当前通道：${channelText}`,
    `- 专属浏览器（BrowserOS neo）：${browser.connected ? `🟢 已连接（${browser.host}:${browser.port}）` : `⚪ 未连接（${browser.host}:${browser.port}）`}`,
    `- 开关：${st.onceOnly ? "仅本次生效" : "持续生效"} · ${st.keepHistory ? "保留网页记录" : "无痕临时对话"} · ${st.attachProject ? "附带当前项目" : "项目按需自动附带"}`,
    `<!-- ${tag} -->`
  ].join("\n");
}

export async function handleWebGeminiCommand(rawInput, sessionId, store, writeLog = () => {}, extra = {}) {
  const input = String(rawInput ?? "").trim();
  const tokens = input ? input.split(/\s+/).filter(Boolean) : [];
  const first = (tokens[0] || "").toLowerCase();

  if (first === "fetch" || first === "pull" || first === "抓回" || first === "补抓") {
    const saved = store.getLastPendingPage?.(sessionId) ?? null;
    const rawPage = tokens[1] || (saved?.pageId ? String(saved.pageId) : "");
    const pageId = Number(rawPage);
    if (!Number.isFinite(pageId) || pageId <= 0) {
      return { kind: "error", text: "请提供要补抓的标签页编号，例如 `/web-gemini fetch 184`。" };
    }
    const fetchFn = typeof extra.fetchPageFn === "function" ? extra.fetchPageFn : fetchWebGeminiPage;
    try {
      const res = await fetchFn({
        pageId,
        cwd: extra.cwd || saved?.cwd || "",
        resultFile: saved?.resultFile || "",
        mcpConfigPath: store?.mcpConfigPath
      });
      if (!res?.ok || res?.blocked) {
        return { kind: "error", text: `补抓失败（pageId=${pageId}）：${res?.reason || "页面受阻或已关闭"}。` };
      }
      if (!res.done) {
        return {
          kind: "success",
          text: `⏳ 后台标签页 \`pageId=${pageId}\` 仍在思考/输出中（当前约 ${res.partialLen || 0} 字），请稍后再发 \`/web-gemini fetch ${pageId}\`。`
        };
      }
      const footer = [
        "",
        "---",
        `> 🌐 已从 **Gemini 网页免费池（pageId=${pageId}）** 补抓完整正文（共 ${res.body.length} 字 · 反重力额度消耗：**0**）`,
        ...(res.resultFile ? [`> 成品归档：[${path.basename(res.resultFile)}](<file://${res.resultFile}>)`] : []),
        ...(res.url ? [`> 网页记录：${res.url}`] : [])
      ].join("\n");
      writeLog("/web-gemini fetch succeeded", { pageId, len: res.body.length, resultFile: res.resultFile });
      return { kind: "success", text: `${res.body}${footer}` };
    } catch (err) {
      return { kind: "error", text: `补抓失败（pageId=${pageId}）：${err instanceof Error ? err.message : String(err)}` };
    }
  }

  if (!first || first === "status" || first === "probe" || first === "状态") {
    const force = first === "probe";
    const st = store.getEffective(sessionId);
    const browser = await store.probeBrowser(force);
    return { kind: "success", text: formatStatusReply(st, browser) };
  }

  const patch = {};
  let hasChange = false;
  let explicitEnabled = false;

  for (const tok of tokens) {
    const lower = tok.toLowerCase();
    if (lower === "off" || lower === "close" || lower === "agy" || lower === "antigravity" || lower === "关闭" || lower === "反重力") {
      patch.enabled = false;
      explicitEnabled = true;
      hasChange = true;
      continue;
    }
    if (lower === "on" || lower === "web" || lower === "open" || lower === "开启" || lower === "网页") {
      patch.enabled = true;
      explicitEnabled = true;
      hasChange = true;
      continue;
    }
    if (LEGACY_PRESET_MAP.has(lower)) {
      Object.assign(patch, LEGACY_PRESET_MAP.get(lower));
      explicitEnabled = true;
      hasChange = true;
      continue;
    }
    if (lower.startsWith("enabled=")) {
      patch.enabled = parseBoolFlag(lower.slice(8));
      explicitEnabled = true;
      hasChange = true;
      continue;
    }
    if (lower.startsWith("model=")) {
      const m = normalizeWebGeminiModel(lower.slice(6));
      if (!m) return { kind: "error", text: `不支持的网页模型：\`${tok}\`（可选：carbon / neon / hydrogen / auto）。` };
      patch.model = m;
      hasChange = true;
      continue;
    }
    if (lower.startsWith("thinking=") || lower.startsWith("effort=")) {
      const rawT = lower.includes("thinking=") ? lower.slice(9) : lower.slice(7);
      const t = normalizeWebGeminiThinking(rawT);
      if (!t) return { kind: "error", text: `不支持的思考强度：\`${tok}\`（可选：low / medium / high）。` };
      patch.thinking = t;
      hasChange = true;
      continue;
    }
    if (lower.startsWith("search=") || lower.startsWith("websearch=")) {
      const rawS = lower.includes("websearch=") ? lower.slice(10) : lower.slice(7);
      patch.webSearch = parseBoolFlag(rawS);
      hasChange = true;
      continue;
    }
    if (lower.startsWith("once=")) {
      patch.onceOnly = parseBoolFlag(lower.slice(5));
      hasChange = true;
      continue;
    }
    if (lower.startsWith("keep=")) {
      patch.keepHistory = parseBoolFlag(lower.slice(5));
      hasChange = true;
      continue;
    }
    if (lower.startsWith("project=") || lower.startsWith("proj=") || lower.startsWith("attach=")) {
      const idx = lower.indexOf("=");
      patch.attachProject = parseBoolFlag(lower.slice(idx + 1));
      hasChange = true;
      continue;
    }
    const maybeModel = normalizeWebGeminiModel(tok);
    if (maybeModel) {
      patch.model = maybeModel;
      if (!explicitEnabled) patch.enabled = true;
      hasChange = true;
      continue;
    }
    const maybeThink = normalizeWebGeminiThinking(tok);
    if (maybeThink) {
      patch.thinking = maybeThink;
      hasChange = true;
      continue;
    }
    return {
      kind: "error",
      text: `未识别参数 \`${tok}\`。用法示例：\`/web-gemini carbon high\`、\`/web-gemini on model=carbon thinking=high search=1 proj=1 once=1 keep=0\` 或 \`/web-gemini off\`。`
    };
  }

  if (!hasChange) {
    return { kind: "error", text: "请提供切换参数，例如 `/web-gemini carbon high` 或 `/web-gemini off`。" };
  }

  const updated = store.update(sessionId, patch);
  const browser = await store.probeBrowser(false);
  writeLog("/web-gemini updated", { sessionId: sessionId || OUTSOURCE_PENDING_SESSION, ...updated });
  return { kind: "success", text: formatStatusReply(updated, browser) };
}
