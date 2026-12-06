// 官方桌面端 Gemini.app 纯后台驱动（复用本机 cua-driver，零第三方依赖，纯 Node ESM）。
// 设计要点：
//   1. 所有 cua-driver 调用一律 delivery_mode: "background"，绝不抢前台焦点、不占剪贴板。
//   2. 控件按「角色 + 标题」定位（Gemini.app 实测不暴露稳定 id，标题随界面语言），
//      读树用足够大的 max_elements + timeout_ms，防止侧栏历史过长导致截断。
//   3. keepHistory=false 时必须强校验已进入「临时对话」（输入框标题含“临时对话”）才发消息。
//   4. 每次执行（含异常 / 取消）在 finally 中收起残留弹出层并 end_session 清理专属会话标签。
//   5. 所有外部依赖（execCua / sleep / platform）均可注入，便于离线单测。
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const GEMINI_DESKTOP_BUNDLE_ID = "com.google.GeminiMacOS";
export const DEFAULT_CUA_DRIVER_BIN = path.join(os.homedir(), ".local", "bin", "cua-driver");

/**
 * 桌面端输入框可靠内联上限（字符数）。实测见 DESKTOP_NOTES。
 * 超过则不内联，交给 auto 模式降级网页端。
 */
export const DESKTOP_INLINE_LIMIT_CHARS = 60_000;

export const DESKTOP_NOTES = [
  "联网搜索：Gemini.app 无显式联网开关，由模型按需自动联网；本通道忽略「联网搜索」开关。",
  "附件：沙盒文件选择面板无法在纯后台完成（强拉前台会抢焦点，已禁止），故不做真实上传；",
  `纯文本/Markdown 材料在 ${DESKTOP_INLINE_LIMIT_CHARS} 字符内清晰标注后内联直贴，超限或二进制/图片/PDF/Office 返回 fallbackToWeb。`
];

const INLINE_TEXT_EXTS = new Set([
  ".md", ".markdown", ".txt", ".json", ".csv", ".tsv", ".log", ".yml", ".yaml", ".toml", ".ini",
  ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".py", ".sh", ".html", ".css", ".xml", ".sql",
  ".go", ".rs", ".java", ".c", ".h", ".cpp", ".swift", ".kt", ".rb", ".php"
]);

const MODEL_KEYS = {
  neon: { code: "Neon", name: "4 Neon" },
  carbon: { code: "Carbon", name: "4 Carbon" },
  hydrogen: { code: "Hydrogen", name: "4 Hydrogen" },
  auto: { code: "自动", name: "自动" }
};
const THINKING_KEYS = {
  low: { prefix: "低", label: "低" },
  medium: { prefix: "中", label: "中" },
  high: { prefix: "高", label: "高" }
};

const defaultSleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new Error("aborted"));
    const t = setTimeout(() => {
      signal?.removeEventListener?.("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(signal.reason ?? new Error("aborted"));
    };
    signal?.addEventListener?.("abort", onAbort, { once: true });
  });

/** 默认的 cua-driver 调用器：`cua-driver call <tool> '<json>'`，返回解析后的 JSON。 */
export function createCuaExecutor({ bin = DEFAULT_CUA_DRIVER_BIN, defaultTimeoutMs = 30_000 } = {}) {
  return function execCua(tool, args = {}, { signal, timeoutMs } = {}) {
    return new Promise((resolve, reject) => {
      execFile(
        bin,
        ["call", tool, JSON.stringify(args)],
        { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: timeoutMs || defaultTimeoutMs, signal },
        (err, stdout, stderr) => {
          if (err) {
            if (signal?.aborted) return reject(signal.reason ?? err);
            const detail = `${(stdout || "").toString().trim().slice(0, 300)} ${(stderr || "").toString().trim().slice(0, 200)}`.trim() || String(err.message || "").slice(0, 200);
            return reject(new Error(`cua-driver ${tool} 失败：${detail}`));
          }
          try {
            resolve(JSON.parse(stdout));
          } catch {
            resolve({ text: String(stdout) });
          }
        }
      );
    });
  };
}

const norm = (s) => String(s ?? "").replace(/[\u200b\u200c\u200d\ufeff\ufffc]/g, "");
const elLabel = (e) => norm(e?.label ?? e?.description ?? e?.title ?? "");

/** 把 get_window_state 返回值规整为 { els, obs, truncated }。 */
export function normalizeWindowState(raw) {
  const els = Array.isArray(raw?.elements) ? raw.elements : [];
  const obs = Array.isArray(raw?.observations) ? raw.observations : [];
  return { els, obs, truncated: Boolean(raw?.truncated), snapshotId: raw?.snapshot_id || "" };
}

const INPUT_LABEL_RE = /问问\s*Gemini|通过临时对话提问/;

/** 找主输入框（排除迷你对话等无控件窗口）。 */
export function findInputArea(els) {
  return els.find((e) => e.role === "AXTextArea" && INPUT_LABEL_RE.test(elLabel(e))) || null;
}

export function isTempChatInput(inputEl) {
  return /临时对话/.test(elLabel(inputEl));
}

export function findButton(els, pred) {
  return els.find((e) => e.role === "AXButton" && !e.subrole && pred(elLabel(e), e)) || null;
}

/** 当前模型按钮：标题形如「Carbon 高，选择模型」。 */
export function parseModelButtonLabel(label) {
  const m = norm(label).match(/^(.*?)\s*[，,]\s*选择模型/);
  if (!m) return null;
  const parts = m[1].trim().split(/\s+/);
  const code = parts[0] || "";
  const thinking = parts.slice(1).join(" ");
  return { code, thinking };
}

export function findModelButton(els) {
  return findButton(els, (l) => /选择模型/.test(l));
}

/** 对话区标题（用户提问）：输入框之后的 AXHeading。 */
export function listChatHeadings(els) {
  const inputIdx = els.findIndex((e) => e.role === "AXTextArea" && INPUT_LABEL_RE.test(elLabel(e)));
  return els.filter((e, i) => e.role === "AXHeading" && i > inputIdx);
}

export function isGenerating(els) {
  return Boolean(findButton(els, (l) => /停止回答|停止生成/.test(l)));
}

const DISCLAIMER_RE = /Gemini\s*是一款\s*AI\s*工具|Gemini can make mistakes|Temporary chats don/i;

// 比较用归一化：去掉行首列表序号 / 项目符号与 Markdown 标记，使“纯文本版”与“带 Markdown 版”可互相识别为同一段
function stripForCompare(s) {
  return norm(s)
    .replace(/(^|\n)[ \t]*(?:\d+[.)、]|[-*•])[ \t]+/g, "$1")
    .replace(/[*_`#>\s]/g, "");
}

/** 清洗桌面端正文：去零宽字符、列表行首多余空格、多余空行。 */
export function cleanDesktopBody(text) {
  return norm(text)
    .replace(/\r\n/g, "\n")
    .replace(/^[ \t](?=\d+[.)、]\s)/gm, "")
    .replace(/^[ \t](?=[-*•]\s)/gm, "")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * 提取“本轮最新助手回复”：最后一条用户标题之后的静态文本 / 分组 / 文本区，
 * 以 frame.y 排序，剔除免责声明、思考摘要按钮，去除被更完整（含 Markdown）条目覆盖的重复片段。
 */
export function extractLatestAssistantReply(state) {
  const { els, obs } = state;
  const headings = listChatHeadings(els);
  if (headings.length === 0) return "";
  const last = headings[headings.length - 1];
  const lastIdx = els.indexOf(last);
  const baseY = Number(last.frame?.y ?? -Infinity);
  const pieces = [];
  els.forEach((e, i) => {
    if (i <= lastIdx) return;
    if (!["AXStaticText", "AXTextArea", "AXGroup"].includes(e.role)) return;
    const t = norm(e.value ?? e.label ?? "");
    if (t.trim()) pieces.push({ y: Number(e.frame?.y ?? 0), text: t, order: i });
  });
  for (const o of obs) {
    if (!["AXStaticText", "AXTextArea", "AXGroup"].includes(o.role)) continue;
    if (Number(o.frame?.y ?? 0) < baseY) continue;
    if (Number(o.frame?.x ?? 1000) < 300) continue; // 侧栏
    const t = norm(o.value ?? o.label ?? "");
    if (t.trim()) pieces.push({ y: Number(o.frame?.y ?? 0), text: t, order: 100000 });
  }
  const kept = pieces.filter((p) => !DISCLAIMER_RE.test(p.text));
  const compact = kept.map((p) => ({ ...p, cmp: stripForCompare(p.text) }));
  // 被更长条目包含的片段丢弃；内容相同时保留原文更长者（带 Markdown 标记），再相同保留先出现者
  const uniq = compact.filter((p, i) =>
    !compact.some(
      (q, j) =>
        j !== i &&
        ((q.cmp.length > p.cmp.length && q.cmp.includes(p.cmp)) ||
          (q.cmp === p.cmp && (q.text.length > p.text.length || (q.text.length === p.text.length && j < i))))
    )
  );
  uniq.sort((a, b) => a.y - b.y || a.order - b.order);
  return cleanDesktopBody(uniq.map((p) => p.text).join("\n\n"));
}

/** 评估附件：能内联的纯文本返回 inlineBlocks，否则给出 fallbackToWeb 原因。 */
export function planDesktopAttachments(files = [], { inlineLimit = DESKTOP_INLINE_LIMIT_CHARS, readFile = (f) => fs.readFileSync(f, "utf8") } = {}) {
  const list = (Array.isArray(files) ? files : []).filter(Boolean);
  if (list.length === 0) return { ok: true, blocks: [], totalChars: 0 };
  const blocks = [];
  let total = 0;
  for (const f of list) {
    const ext = path.extname(f).toLowerCase();
    if (!INLINE_TEXT_EXTS.has(ext)) {
      return {
        ok: false,
        fallbackToWeb: true,
        reason: `附件「${path.basename(f)}」是二进制/图片/PDF/Office 类文件，桌面端无法在纯后台安全上传（不会强拉前台），需走网页版上传`
      };
    }
    let text;
    try {
      text = readFile(f);
    } catch (err) {
      return { ok: false, fallbackToWeb: true, reason: `读取附件「${path.basename(f)}」失败：${err?.message || err}` };
    }
    total += text.length;
    if (total > inlineLimit) {
      return {
        ok: false,
        fallbackToWeb: true,
        reason: `随附材料约 ${Math.round(total / 1000)}K 字符，超过桌面端输入框可靠内联上限（${Math.round(inlineLimit / 1000)}K 字符），需走网页版上传`
      };
    }
    blocks.push({ name: path.basename(f), text });
  }
  return { ok: true, blocks, totalChars: total };
}

export function buildInlinePrompt(promptText, blocks = []) {
  if (!blocks.length) return String(promptText ?? "");
  const parts = [String(promptText ?? "").trim(), "", "（以下为随附的本地脱敏材料全文，已直接内联在本消息末尾，请基于它们作答；不是上传文件。）"];
  for (const b of blocks) {
    parts.push("", `=== 随附材料：${b.name} ===`, b.text, `=== 材料结束：${b.name} ===`);
  }
  return parts.join("\n");
}

/** 检测桌面端是否可用。返回 { available, reason, pid, windowId, title }。 */
export async function checkGeminiDesktopAvailable({
  execCua = createCuaExecutor(),
  platform = process.platform,
  session = "",
  signal
} = {}) {
  if (platform !== "darwin") return { available: false, reason: "当前不是 macOS，无法使用官方桌面端 Gemini.app" };
  try {
    return await locateMainWindow({ execCua, session, signal });
  } catch (err) {
    return { available: false, reason: `cua-driver 不可达或调用失败：${err?.message || err}` };
  }
}

async function locateMainWindow({ execCua, session, signal }) {
  const lw = await execCua("list_windows", { app: GEMINI_DESKTOP_BUNDLE_ID }, { signal, timeoutMs: 15_000 });
  const wins = (Array.isArray(lw?.windows) ? lw.windows : []).filter((w) => (w.layer ?? 0) === 0);
  if (wins.length === 0) return { available: false, reason: "未发现 Gemini.app 窗口（应用未运行或主窗口已关闭）" };
  wins.sort((a, b) => Number(b.bounds?.width || 0) * Number(b.bounds?.height || 0) - Number(a.bounds?.width || 0) * Number(a.bounds?.height || 0));
  for (const w of wins) {
    let st;
    try {
      st = await execCua(
        "get_window_state",
        {
          pid: w.pid,
          window_id: w.window_id,
          tree_format: "elements",
          query: "AXTextArea",
          max_elements: 400,
          timeout_ms: 5000,
          include_screenshot: false,
          ...(session ? { session } : {})
        },
        { signal, timeoutMs: 20_000 }
      );
    } catch {
      continue;
    }
    const ns = normalizeWindowState(st);
    const win = ns.els.find((e) => e.role === "AXWindow");
    if (findInputArea(ns.els)) {
      return { available: true, pid: w.pid, windowId: w.window_id, title: elLabel(win) || w.title || "" };
    }
  }
  return { available: false, reason: "找到 Gemini.app 窗口但没有可输入的主对话区（可能仅剩迷你对话窗，或需要先登录）" };
}

function makeSessionLabel() {
  return `dsh-gd-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

/**
 * 桌面端执行器（异步生成器）。
 * yields: { kind:"progress", text } ... 最后一个 { kind:"result", ok, body, actualLabel, ... }
 * 结果字段：
 *   ok=true  → body / actualLabel / thinkingLabel / tempVerified / elapsedSec
 *   ok=false → fallbackToWeb(true=可降级网页端) / reason / partialBody
 */
export async function* runGeminiDesktop({
  promptText,
  model = "neon",
  thinking = "medium",
  keepHistory = false,
  uploadFiles = [],
  signal,
  execCua = createCuaExecutor(),
  sleep = defaultSleep,
  platform = process.platform,
  inlineLimit = DESKTOP_INLINE_LIMIT_CHARS,
  readFile,
  pollIntervalMs = 2_500,
  maxWaitMs = 15 * 60_000,
  progressEveryMs = 30_000,
  now = () => Date.now()
} = {}) {
  const startedAt = now();
  const session = makeSessionLabel();
  let cleaning = false; // 清理阶段不再受取消信号影响，确保收起弹出层与 end_session
  const cua = (tool, args = {}, opts = {}) =>
    execCua(tool, { ...args, session }, { signal: cleaning ? undefined : signal, ...opts });
  let win = null;
  let generationStarted = false;
  let finished = false;

  const fail = (reason, extra = {}) => ({ kind: "result", ok: false, reason, fallbackToWeb: true, ...extra });

  const readState = async () => {
    const raw = await cua(
      "get_window_state",
      {
        pid: win.pid,
        window_id: win.windowId,
        tree_format: "elements",
        max_elements: 4000,
        timeout_ms: 8000,
        include_screenshot: false
      },
      { timeoutMs: 40_000 }
    );
    if (raw?.status === "refused" || raw?.refusal) {
      throw new Error(`读取 Gemini.app 窗口被拒：${raw?.refusal?.message || raw?.refusal?.code || "未知原因"}`);
    }
    return normalizeWindowState(raw);
  };
  // 点击：界面动画期间令牌可能被拒（element_outside_target_window 等），重读最新快照按「角色+标题」重新定位后重试
  const press = async (st, el) => {
    if (!el?.element_token) throw new Error("控件缺少 element_token");
    let target = el;
    let lastErr = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await cua("click", { element_token: target.element_token, delivery_mode: "background" }, { timeoutMs: 20_000 });
        if (res?.effect === "refused" || res?.status === "refused") throw new Error(`点击被拒：${res?.code || res?.refusal?.code || "未知"}`);
        return res;
      } catch (err) {
        if (signal?.aborted && !cleaning) throw err;
        lastErr = err;
        await sleep(900);
        const fresh = await readState();
        const again = fresh.els.find((e) => e.role === el.role && elLabel(e) === elLabel(el) && e.element_token);
        if (!again) break;
        target = again;
      }
    }
    throw lastErr || new Error("点击失败");
  };
  const settle = (ms = 900) => sleep(ms, signal);

  // 关闭残留弹出层（模型选择器等）：先后台 Esc；实测 Esc 对该弹层无效，再后台点一次模型按钮（再点即收起）。不抢焦点
  const closePopovers = async () => {
    try {
      for (let i = 0; i < 3; i++) {
        const st = await readState();
        if (!st.els.some((e) => e.role === "AXPopover")) return;
        if (i === 0) {
          await cua("press_key", { pid: win.pid, key: "escape", delivery_mode: "background" }, { timeoutMs: 10_000 });
        } else {
          const mb = findModelButton(st.els);
          if (mb) await press(st, mb);
        }
        await sleep(500);
      }
    } catch {
      /* 清理尽力而为 */
    }
  };

  try {
    if (platform !== "darwin") {
      yield fail("当前不是 macOS，无法使用官方桌面端 Gemini.app");
      return;
    }

    // 0. 附件评估（先于任何界面操作，失败直接建议降级）
    const plan = planDesktopAttachments(uploadFiles, { inlineLimit, ...(readFile ? { readFile } : {}) });
    if (!plan.ok) {
      yield fail(plan.reason);
      return;
    }
    const finalText = buildInlinePrompt(promptText, plan.blocks);
    if (plan.blocks.length) {
      const sizeText = plan.totalChars >= 1000 ? `约 ${(plan.totalChars / 1000).toFixed(1).replace(/\.0$/, "")}K 字符` : `${plan.totalChars} 字符`;
      yield { kind: "progress", text: `📎 桌面端无法纯后台上传文件，已将 ${plan.blocks.length} 份纯文本材料（${sizeText}）清晰标注后内联到消息中。\n` };
    }

    // 1. 定位主窗口
    const loc = await locateMainWindow({ execCua: (t, a, o) => cua(t, a, o), session: "", signal });
    if (!loc.available) {
      yield fail(loc.reason);
      return;
    }
    win = loc;

    // 2. 新对话
    let st = await readState();
    const newBtn = findButton(st.els, (l) => l === "发起新对话");
    if (!newBtn) {
      yield fail("未找到「发起新对话」按钮，Gemini.app 界面可能已改版");
      return;
    }
    await press(st, newBtn);
    await settle(1200);
    st = await readState();
    let input = findInputArea(st.els);
    if (!input) {
      yield fail("点击「发起新对话」后找不到输入框");
      return;
    }

    // 3. 临时对话强校验
    if (!keepHistory) {
      if (!isTempChatInput(input)) {
        const tempBtn = findButton(st.els, (l) => l === "临时对话");
        if (!tempBtn) {
          yield fail("未找到「临时对话」按钮，为避免污染历史侧栏已拒绝发送");
          return;
        }
        await press(st, tempBtn);
        await settle(1200);
        st = await readState();
        input = findInputArea(st.els);
      }
      if (!input || !isTempChatInput(input)) {
        yield fail("无法确认已进入「临时对话」（输入框未显示“通过临时对话提问”），为避免污染历史侧栏已拒绝发送");
        return;
      }
      yield { kind: "progress", text: "🕶️ 已确认进入桌面端「临时对话」（输入框显示“通过临时对话提问”）。\n" };
    } else if (isTempChatInput(input)) {
      yield fail("需要保留历史，但新对话仍处于临时对话状态，无法安全切换");
      return;
    }

    // 4. 模型 + 思考等级
    const mk = MODEL_KEYS[String(model).toLowerCase()] || MODEL_KEYS.neon;
    const tk = THINKING_KEYS[String(thinking).toLowerCase()] || THINKING_KEYS.medium;
    const wantThinking = mk.code !== "自动";
    const readModelLabel = (s) => parseModelButtonLabel(elLabel(findModelButton(s.els)));
    let cur = readModelLabel(st);
    // 实测：思考等级为「低」时 Gemini.app 的模型按钮标题不带等级后缀（形如“Neon，选择模型”）
    const thinkingMatches = (c) => (tk.label === "低" ? c.thinking === "" || c.thinking.includes("低") : c.thinking.includes(tk.label));
    const modelOk = (c) => c && c.code.includes(mk.code) && (!wantThinking || thinkingMatches(c));
    if (!modelOk(cur)) {
      // 打开选择器
      const openPicker = async () => {
        const s = await readState();
        await press(s, findModelButton(s.els));
        await settle(1000);
        return readState();
      };
      let ps = await openPicker();
      const popPick = (s, pred) => s.els.find((e) => e.role === "AXButton" && pred(elLabel(e)));
      const keyBtn = popPick(ps, (l) => l.includes(mk.code));
      if (!keyBtn) {
        await closePopovers();
        yield fail(`模型菜单里找不到「${mk.name}」，Gemini.app 可能已改版`);
        return;
      }
      if (!keyBtn.selected) {
        await press(ps, keyBtn);
        await settle(1000);
        ps = await readState();
        if (!ps.els.some((e) => e.role === "AXPopover")) ps = await openPicker();
      }
      if (wantThinking) {
        const thinkBtn = popPick(ps, (l) => l === "思考等级");
        if (!thinkBtn) {
          await closePopovers();
          yield fail("模型菜单里找不到「思考等级」，无法确保思考强度");
          return;
        }
        const nowVal = norm(thinkBtn.value ?? "");
        const alreadyThere = tk.label === "低" ? nowVal === "" || nowVal.includes("低") : nowVal.includes(tk.label);
        if (!alreadyThere) {
          await press(ps, thinkBtn);
          await settle(1000);
          ps = await readState();
          const optBtn = popPick(ps, (l) => l.startsWith(tk.prefix + "、"));
          if (!optBtn) {
            await closePopovers();
            yield fail(`思考等级里找不到「${tk.label}」选项`);
            return;
          }
          await press(ps, optBtn);
          await settle(1000);
        }
      }
      await closePopovers();
      st = await readState();
      cur = readModelLabel(st);
      if (!modelOk(cur)) {
        yield fail(`模型切换后回读不符（期望 ${mk.name}${wantThinking ? " " + tk.label : ""}，实际：${cur ? cur.code + " " + cur.thinking : "未知"}）`);
        return;
      }
    }
    const shownThinking = cur?.thinking || (wantThinking ? tk.label : "");
    const actualLabel = cur ? `${cur.code.startsWith("4") ? cur.code : "4 " + cur.code}${shownThinking ? " " + shownThinking : ""}` : mk.name;
    yield { kind: "progress", text: `🎛️ 桌面端模型已实测切换：${actualLabel}。\n` };

    // 5. 写入输入框并回读校验
    const baselineHeadings = listChatHeadings(st.els).length;
    input = findInputArea(st.els);
    const setRes = await cua("set_value", { element_token: input.element_token, value: finalText }, { timeoutMs: 60_000 });
    if (setRes?.status === "refused" || setRes?.refusal) {
      yield fail(`写入输入框被拒：${setRes?.refusal?.message || "未知原因"}`);
      return;
    }
    await settle(900);
    st = await readState();
    input = findInputArea(st.els);
    const written = norm(input?.value ?? "").replace(/\r\n/g, "\n");
    const expectNorm = norm(finalText).replace(/\r\n/g, "\n");
    if (!written || written.length < expectNorm.length * 0.98 || written.slice(0, 200) !== expectNorm.slice(0, 200)) {
      yield fail(`输入框回读与写入内容不一致（写入 ${expectNorm.length} 字，回读 ${written.length} 字），已放弃发送`);
      return;
    }
    const sendBtn = findButton(st.els, (l) => l === "提交");
    if (!sendBtn) {
      yield fail("输入后找不到「提交」按钮（可能输入未生效）");
      return;
    }
    await press(st, sendBtn);
    generationStarted = true;
    yield { kind: "progress", text: "🚀 已在桌面端 Gemini.app 后台提交，等待回答…\n" };

    // 6. 轮询
    const deadline = startedAt + maxWaitMs;
    let lastProgressAt = now();
    let stableBody = "";
    let stableRounds = 0;
    let sawStop = false;
    for (;;) {
      await sleep(pollIntervalMs, signal);
      st = await readState();
      const gen = isGenerating(st.els);
      if (gen) sawStop = true;
      const heads = listChatHeadings(st.els);
      if (!gen && heads.length > baselineHeadings) {
        const body = extractLatestAssistantReply(st);
        if (body) {
          if (body === stableBody) stableRounds += 1;
          else {
            stableBody = body;
            stableRounds = 1;
          }
          if (stableRounds >= 2 || (sawStop && stableRounds >= 1)) {
            finished = true;
            yield {
              kind: "result",
              ok: true,
              body,
              actualLabel,
              thinkingLabel: wantThinking ? tk.label : "",
              tempVerified: !keepHistory,
              inlineAttachments: plan.blocks.length,
              elapsedSec: Math.max(1, Math.round((now() - startedAt) / 1000))
            };
            return;
          }
        }
      } else {
        stableBody = "";
        stableRounds = 0;
      }
      const t = now();
      if (t >= deadline) {
        const partial = heads.length > baselineHeadings ? extractLatestAssistantReply(st) : "";
        yield {
          kind: "result",
          ok: false,
          fallbackToWeb: false,
          reason: `桌面端 Gemini.app 回答超过 ${Math.round(maxWaitMs / 60000)} 分钟仍未结束，已停止等待（本轮已提交，未自动回退以免重复提问）`,
          partialBody: partial
        };
        return;
      }
      if (t - lastProgressAt >= progressEveryMs) {
        lastProgressAt = t;
        yield { kind: "progress", text: `⏳ 桌面端 ${actualLabel} 仍在${gen ? "生成" : "等待"}中（已用时 ${Math.round((t - startedAt) / 1000)} 秒）…\n` };
      }
    }
  } catch (err) {
    if (signal?.aborted) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    yield generationStarted
      ? { kind: "result", ok: false, fallbackToWeb: false, reason: `桌面端执行中途异常：${msg}（本轮已提交，未自动回退以免重复提问）` }
      : fail(`桌面端执行异常：${msg}`);
  } finally {
    // 取消/异常时若仍在生成，后台点「停止回答」；然后收起弹出层并结束专属会话
    cleaning = true;
    if (win) {
      if (generationStarted && !finished) {
        try {
          const s = await readState();
          const stop = findButton(s.els, (l) => /停止回答|停止生成/.test(l));
          if (stop) await press(s, stop);
        } catch {
          /* ignore */
        }
      }
      await closePopovers();
    }
    try {
      await execCua("end_session", { session }, { timeoutMs: 10_000 });
    } catch {
      /* ignore */
    }
  }
}
