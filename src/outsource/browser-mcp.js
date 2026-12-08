import {
  DEFAULT_MCP_URL,
  RESULT_BEGIN,
  RESULT_END
} from "./constants.js";
import { isValidGeminiAppUrl, resolveBrowserOsMcpUrl } from "./prompt-and-redact.js";
import { archiveWebGeminiResult } from "./materials-and-archive.js";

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

