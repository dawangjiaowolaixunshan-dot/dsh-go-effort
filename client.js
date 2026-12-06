window.__ModuleLoader__.load({
  id: "dsh-go-effort",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

    const name = "dsh-go-effort";
    const inject = ["slots"];

    const API_PATH = "/api/dsh-go-effort/outsource";
    const STYLE_ID = "dsh-go-effort-outsource-style";
    const SYNC_EVENT = "dsh-go-effort:outsource-updated";

    const FALLBACK_MODELS = [
      { id: "carbon", name: "4 Carbon", shortName: "Carbon", desc: "代码与复杂工作" },
      { id: "neon", name: "4 Neon", shortName: "Neon", desc: "更深入的分析" },
      { id: "hydrogen", name: "4 Hydrogen", shortName: "Hydrogen", desc: "高速日常处理" },
      { id: "auto", name: "自动", shortName: "自动", desc: "按需求自动匹配" },
    ];

    const FALLBACK_THINKING = [
      { id: "low", label: "低" },
      { id: "medium", label: "中" },
      { id: "high", label: "高" },
    ];

    const FALLBACK_ROLES = [
      { id: "research", label: "调研", desc: "联网查证" },
      { id: "plan", label: "规划", desc: "方案设计" },
      { id: "review", label: "复核", desc: "挑刺审稿" },
      { id: "none", label: "自由", desc: "原样直聊" },
    ];

    const WORKFLOW_PRESETS = {
      research: { enabled: true, role: "research", model: "neon", thinking: "medium", webSearch: true, attachProject: false, onceOnly: true },
      plan: { enabled: true, role: "plan", model: "carbon", thinking: "high", webSearch: false, attachProject: true, onceOnly: true },
      review: { enabled: true, role: "review", model: "carbon", thinking: "high", webSearch: false, attachProject: true, onceOnly: true },
      none: { enabled: true, role: "none" },
    };

    const CSS = `
.dge-pill-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 9px;
  border-radius: 999px;
  border: 1px solid rgba(127, 127, 127, 0.20);
  background: transparent;
  color: var(--dsw-alias-text-secondary, var(--text-secondary, #52525b));
  font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif;
  font-size: 12px;
  font-weight: 500;
  line-height: 1;
  cursor: pointer;
  white-space: nowrap;
  user-select: none;
  transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease;
}
.dge-pill-btn:hover {
  background: var(--dsw-alias-bg-hover, rgba(127, 127, 127, 0.12));
  color: var(--dsw-alias-text-primary, var(--text-primary, #18181b));
}
.dge-pill-btn.is-web-active {
  background: rgba(16, 185, 129, 0.12);
  border-color: rgba(16, 185, 129, 0.36);
  color: #059669;
  font-weight: 600;
}
.dge-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
  background: #9ca3af;
}
.dge-dot.is-online {
  background: #10b981;
  box-shadow: 0 0 0 2px rgba(16, 185, 129, 0.18);
}
.dge-popover {
  position: fixed;
  z-index: 2147483640;
  width: 300px;
  border-radius: 14px;
  background: var(--dsw-alias-bg-elevated, var(--bg-elevated, #ffffff));
  color: var(--dsw-alias-text-primary, var(--text-primary, #18181b));
  border: 1px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.22));
  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.16), 0 2px 8px rgba(0, 0, 0, 0.08);
  padding: 10px;
  font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif;
  user-select: none;
  box-sizing: border-box;
}
.dge-seg {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 4px;
  padding: 3px;
  border-radius: 10px;
  background: var(--dsw-alias-bg-secondary, rgba(127, 127, 127, 0.10));
  margin-bottom: 10px;
}
.dge-seg-btn {
  border: 0;
  border-radius: 8px;
  padding: 6px 8px;
  background: transparent;
  color: var(--dsw-alias-text-secondary, rgba(113, 113, 122, 0.95));
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: background 0.12s ease, color 0.12s ease, box-shadow 0.12s ease;
}
.dge-seg-btn.is-active {
  background: var(--dsw-alias-bg-elevated, #ffffff);
  color: var(--dsw-alias-text-primary, #18181b);
  font-weight: 600;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.10);
}
.dge-seg-btn.is-active.is-web {
  color: #059669;
}
.dge-conn-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 10px;
  padding: 6px 10px;
  border-radius: 9px;
  background: var(--dsw-alias-bg-secondary, rgba(127, 127, 127, 0.08));
  font-size: 12px;
  color: var(--dsw-alias-text-secondary, rgba(113, 113, 122, 0.95));
}
.dge-conn-left {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}
.dge-refresh-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: inherit;
  cursor: pointer;
  padding: 0;
  opacity: 0.78;
}
.dge-refresh-btn:hover {
  background: rgba(127, 127, 127, 0.14);
  opacity: 1;
}
.dge-refresh-btn.is-spinning svg {
  animation: dge-spin 0.8s linear infinite;
}
@keyframes dge-spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}
.dge-sec-label {
  font-size: 11.5px;
  font-weight: 600;
  opacity: 0.65;
  margin: 0 2px 6px;
}
.dge-model-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px;
  margin-bottom: 10px;
}
.dge-model-card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: 8px 10px;
  border-radius: 9px;
  border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.18));
  background: transparent;
  color: inherit;
  cursor: pointer;
  text-align: left;
  font: inherit;
  transition: background 0.12s ease, border-color 0.12s ease;
}
.dge-model-card:hover {
  background: var(--dsw-alias-bg-hover, rgba(127, 127, 127, 0.08));
}
.dge-model-card.is-selected {
  background: rgba(16, 185, 129, 0.10);
  border-color: rgba(16, 185, 129, 0.45);
  color: #059669;
}
.dge-model-name {
  font-size: 12.5px;
  font-weight: 600;
}
.dge-model-desc {
  font-size: 11px;
  opacity: 0.72;
}
.dge-think-row {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 5px;
  padding: 3px;
  border-radius: 9px;
  background: var(--dsw-alias-bg-secondary, rgba(127, 127, 127, 0.09));
  margin-bottom: 10px;
}
.dge-think-btn {
  border: 0;
  border-radius: 7px;
  padding: 6px 0;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}
.dge-think-btn.is-selected {
  background: var(--dsw-alias-bg-elevated, #ffffff);
  color: #059669;
  font-weight: 600;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.10);
}
.dge-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 12px;
  padding-top: 8px;
  border-top: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.16));
  font-size: 12px;
  color: var(--dsw-alias-text-secondary, inherit);
}
.dge-check {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  cursor: pointer;
  user-select: none;
}
.dge-check input {
  width: 14px;
  height: 14px;
  margin: 0;
  accent-color: #059669;
  cursor: pointer;
}
.dge-agy-note {
  padding: 8px 4px 2px;
  font-size: 12px;
  line-height: 1.5;
  opacity: 0.75;
}
.dge-preset-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 5px;
  margin-bottom: 10px;
}
.dge-preset-btn {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 1px;
  padding: 6px 4px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.18));
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
  transition: background 0.12s ease, border-color 0.12s ease;
}
.dge-preset-btn:hover {
  background: var(--dsw-alias-bg-hover, rgba(127, 127, 127, 0.08));
}
.dge-preset-btn.is-selected {
  background: rgba(16, 185, 129, 0.12);
  border-color: rgba(16, 185, 129, 0.48);
  color: #059669;
  font-weight: 600;
}
.dge-preset-title {
  font-size: 12px;
  line-height: 1.2;
}
.dge-preset-sub {
  font-size: 10px;
  opacity: 0.68;
}
.dge-check.is-disabled {
  opacity: 0.48;
  cursor: not-allowed;
}
.dge-check.is-disabled input {
  cursor: not-allowed;
}
.dge-handover {
  margin-top: 9px;
  padding: 8px 9px;
  border-radius: 9px;
  border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.18));
  background: var(--dsw-alias-bg-secondary, rgba(127, 127, 127, 0.07));
  font-size: 11.5px;
}
.dge-handover-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  margin-bottom: 5px;
}
.dge-handover-meta {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 500;
}
.dge-verdict-badge {
  display: inline-block;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.02em;
}
.dge-verdict-badge.is-pass {
  background: rgba(16, 185, 129, 0.16);
  color: #059669;
}
.dge-verdict-badge.is-block {
  background: rgba(239, 68, 68, 0.16);
  color: #dc2626;
}
.dge-handover-btn {
  width: 100%;
  border: 1px solid rgba(16, 185, 129, 0.36);
  border-radius: 7px;
  padding: 5px 8px;
  background: rgba(16, 185, 129, 0.10);
  color: #059669;
  font: inherit;
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.12s ease;
}
.dge-handover-btn:hover {
  background: rgba(16, 185, 129, 0.18);
}
.dge-handover-tip {
  margin-top: 4px;
  font-size: 11px;
  opacity: 0.8;
}
.dge-model-opt {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  border: 0;
  border-top: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.16));
  margin-top: 4px;
  padding: 8px 10px 6px;
  background: transparent;
  color: inherit;
  cursor: pointer;
  font: inherit;
  font-size: 12.5px;
  text-align: left;
}
.dge-model-opt:hover {
  background: var(--dsw-alias-bg-hover, rgba(127, 127, 127, 0.10));
}
.dge-model-opt-left {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-weight: 500;
}
.dge-model-opt-right {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  opacity: 0.85;
}
`;

    function ensureStyle() {
      if (typeof document === "undefined") return;
      if (document.getElementById(STYLE_ID)) return;
      const el = document.createElement("style");
      el.id = STYLE_ID;
      el.textContent = CSS;
      (document.head || document.documentElement).appendChild(el);
    }

    function resolveReact() {
      try { return require("react"); } catch { return null; }
    }

    function resolveReactDom() {
      try { return require("react-dom"); } catch { return null; }
    }

    let latestSessionId = "";

    function detectSessionId(props) {
      const fromProps = props?.sessionId || props?.session?.id || props?.scope?.sessionId || "";
      if (typeof fromProps === "string" && fromProps.trim()) {
        latestSessionId = fromProps.trim();
        return latestSessionId;
      }
      if (typeof window !== "undefined") {
        try {
          const href = `${window.location.pathname || ""} ${window.location.search || ""} ${window.location.hash || ""}`;
          const m = href.match(/session-[0-9a-f]{8}-[0-9a-f-]{12,}/i) || href.match(/session-[a-z0-9_-]{8,}/i);
          if (m && m[0]) {
            latestSessionId = m[0];
            return latestSessionId;
          }
          const q = new URLSearchParams(window.location.search || "").get("sessionId");
          if (q && q.trim()) {
            latestSessionId = q.trim();
            return latestSessionId;
          }
        } catch {}
      }
      return latestSessionId;
    }

    async function fetchOutsourceState(sessionId, refresh = false) {
      const params = new URLSearchParams();
      if (sessionId) params.set("sessionId", sessionId);
      if (refresh) params.set("refresh", "1");
      const res = await fetch(`${API_PATH}?${params.toString()}`, { credentials: "same-origin", cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    }

    async function postOutsourceUpdate(sessionId, patch) {
      const res = await fetch(API_PATH, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sessionId: sessionId || "", ...patch }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      try {
        window.dispatchEvent(new CustomEvent(SYNC_EVENT, { detail: { sessionId: sessionId || "", data } }));
      } catch {}
      return data;
    }

    function renderSparkleIcon(h, size = 13) {
      return h(
        "svg",
        {
          width: size,
          height: size,
          viewBox: "0 0 24 24",
          fill: "none",
          stroke: "currentColor",
          strokeWidth: 1.9,
          strokeLinecap: "round",
          strokeLinejoin: "round",
          "aria-hidden": "true",
        },
        h("path", {
          d: "M12 3l1.9 5.6a2 2 0 0 0 1.3 1.3L21 12l-5.8 2.1a2 2 0 0 0-1.3 1.3L12 21l-1.9-5.6a2 2 0 0 0-1.3-1.3L3 12l5.8-2.1a2 2 0 0 0 1.3-1.3L12 3z",
        }),
      );
    }

    function renderRefreshIcon(h) {
      return h(
        "svg",
        {
          width: 13,
          height: 13,
          viewBox: "0 0 24 24",
          fill: "none",
          stroke: "currentColor",
          strokeWidth: 2,
          strokeLinecap: "round",
          strokeLinejoin: "round",
          "aria-hidden": "true",
        },
        h("path", { d: "M21 12a9 9 0 1 1-2.64-6.36" }),
        h("polyline", { points: "21 3 21 9 15 9" }),
      );
    }

    function formatShortPillText(st, models, thinkingLevels, roles) {
      if (!st?.enabled) return "反重力池";
      const m = (models || FALLBACK_MODELS).find((x) => x.id === st.model) || FALLBACK_MODELS[1];
      const t = (thinkingLevels || FALLBACK_THINKING).find((x) => x.id === st.thinking) || FALLBACK_THINKING[1];
      const roleId = st.role || "none";
      if (roleId !== "none") {
        const r = (roles || FALLBACK_ROLES).find((x) => x.id === roleId);
        const roleLabel = r ? r.label : roleId;
        const parts = ["网页", roleLabel, m.shortName || m.name];
        if (m.id !== "auto") parts.push(t.label);
        if (st.webSearch) parts.push("联网");
        if (st.attachProject) parts.push("带项目");
        if (st.continueChat) parts.push("续聊");
        return parts.join(" · ");
      }
      const parts = ["网页免费", m.shortName || m.name];
      if (m.id !== "auto") parts.push(t.label);
      if (st.webSearch) parts.push("联网");
      if (st.attachProject) parts.push("带项目");
      if (st.continueChat) parts.push("续聊");
      return parts.join(" · ");
    }

    function fillComposerInputWithoutSending(text) {
      if (typeof document === "undefined") return false;
      const selectors = [
        "textarea[data-testid='composer-input']",
        "textarea[placeholder]",
        "textarea",
        "[contenteditable='true'][role='textbox']",
        "[contenteditable='true']"
      ];
      let target = null;
      for (const sel of selectors) {
        const list = Array.from(document.querySelectorAll(sel));
        const visible = list.find((el) => el && el.offsetParent !== null && !el.disabled && !el.readOnly);
        if (visible) {
          target = visible;
          break;
        }
      }
      if (!target) return false;
      try {
        target.focus?.();
        if (target.tagName === "TEXTAREA" || target.tagName === "INPUT") {
          const proto = target.tagName === "TEXTAREA" ? window.HTMLTextAreaElement?.prototype : window.HTMLInputElement?.prototype;
          const setter = proto && Object.getOwnPropertyDescriptor(proto, "value")?.set;
          if (setter) setter.call(target, text);
          else target.value = text;
        } else {
          target.textContent = text;
        }
        target.dispatchEvent(new Event("input", { bubbles: true }));
        target.dispatchEvent(new Event("change", { bubbles: true }));
        return true;
      } catch {
        return false;
      }
    }

    function createOutsourceComponents() {
      const React = resolveReact();
      if (!React || typeof React.createElement !== "function") return null;
      const ReactDOM = resolveReactDom();
      const createPortal = typeof ReactDOM?.createPortal === "function" ? ReactDOM.createPortal : null;
      const { useState, useEffect, useRef, useCallback } = React;
      const h = React.createElement;

      function useOutsourceController(sessionId) {
        const [data, setData] = useState({
          state: { enabled: false, role: "none", model: "neon", thinking: "medium", webSearch: false, onceOnly: true, keepHistory: false, attachProject: false, continueChat: false, lastChatUrl: "" },
          roles: FALLBACK_ROLES,
          models: FALLBACK_MODELS,
          thinkingLevels: FALLBACK_THINKING,
          browser: { connected: false },
          latest: null,
        });
        const [loading, setLoading] = useState(false);

        const refresh = useCallback(
          async (forceProbe = false) => {
            setLoading(true);
            try {
              const next = await fetchOutsourceState(sessionId, forceProbe);
              if (next && next.ok) setData(next);
            } catch {}
            finally {
              setLoading(false);
            }
          },
          [sessionId],
        );

        useEffect(() => {
          refresh(false);
          const onSync = (ev) => {
            const detail = ev?.detail;
            if (!detail?.data?.ok) return;
            if (!detail.sessionId || !sessionId || detail.sessionId === sessionId) {
              setData(detail.data);
            }
          };
          const onFocus = () => refresh(false);
          window.addEventListener(SYNC_EVENT, onSync);
          window.addEventListener("focus", onFocus);
          const timer = setInterval(() => refresh(false), 15000);
          return () => {
            window.removeEventListener(SYNC_EVENT, onSync);
            window.removeEventListener("focus", onFocus);
            clearInterval(timer);
          };
        }, [sessionId, refresh]);

        const mutate = useCallback(
          async (patch) => {
            setLoading(true);
            try {
              const next = await postOutsourceUpdate(sessionId, patch);
              if (next && next.ok) setData(next);
              return next;
            } catch {
              return null;
            } finally {
              setLoading(false);
            }
          },
          [sessionId],
        );

        return { data, loading, refresh, mutate };
      }

      function computePopoverPosition(anchorEl) {
        const width = 304;
        const estHeight = 420;
        const margin = 10;
        const vw = typeof window !== "undefined" ? window.innerWidth : 1200;
        const vh = typeof window !== "undefined" ? window.innerHeight : 800;
        if (!anchorEl || typeof anchorEl.getBoundingClientRect !== "function") {
          return { left: Math.max(margin, vw - width - 24), bottom: 68 };
        }
        const rect = anchorEl.getBoundingClientRect();
        let left = rect.right - width;
        if (left < margin) left = Math.max(margin, rect.left);
        if (left + width > vw - margin) left = Math.max(margin, vw - width - margin);
        if (rect.top >= estHeight + 12 || rect.top >= vh - rect.bottom) {
          return { left: Math.round(left), bottom: Math.round(vh - rect.top + 8) };
        }
        return { left: Math.round(left), top: Math.round(rect.bottom + 8) };
      }

      function DualPoolPopover({ open, anchorRef, data, loading, onClose, onRefresh, onMutate }) {
        const popRef = useRef(null);
        const [pos, setPos] = useState(() => computePopoverPosition(anchorRef?.current));
        const [handoverTip, setHandoverTip] = useState("");

        useEffect(() => {
          if (!open) {
            setHandoverTip("");
            return;
          }
          setPos(computePopoverPosition(anchorRef?.current));
          const reposition = () => setPos(computePopoverPosition(anchorRef?.current));
          const onPointerDown = (e) => {
            if (popRef.current && popRef.current.contains(e.target)) return;
            if (anchorRef?.current && anchorRef.current.contains(e.target)) return;
            onClose();
          };
          const onKeyDown = (e) => {
            if (e.key === "Escape") onClose();
          };
          window.addEventListener("resize", reposition);
          window.addEventListener("scroll", reposition, true);
          document.addEventListener("pointerdown", onPointerDown, true);
          document.addEventListener("keydown", onKeyDown, true);
          return () => {
            window.removeEventListener("resize", reposition);
            window.removeEventListener("scroll", reposition, true);
            document.removeEventListener("pointerdown", onPointerDown, true);
            document.removeEventListener("keydown", onKeyDown, true);
          };
        }, [open, anchorRef, onClose]);

        if (!open) return null;

        const st = data?.state || { enabled: false, role: "none", model: "neon", thinking: "medium", webSearch: false, onceOnly: true, keepHistory: false, attachProject: false, continueChat: false, lastChatUrl: "" };
        const models = Array.isArray(data?.models) && data.models.length ? data.models : FALLBACK_MODELS;
        const thinkingLevels = Array.isArray(data?.thinkingLevels) && data.thinkingLevels.length ? data.thinkingLevels : FALLBACK_THINKING;
        const connected = Boolean(data?.browser?.connected);
        const activeRole = st.role || "none";
        const availableChatUrl = st.lastChatUrl || data?.latest?.lastChatUrl || "";
        const latestRec = data?.latest?.latest || null;
        const latestRoleLabel = latestRec
          ? ((FALLBACK_ROLES.find((r) => r.id === latestRec.role)?.label) || latestRec.role || "自由")
          : "";

        const handleSwitchToAgyWithHandover = async () => {
          if (!latestRec?.resultFile) return;
          await onMutate({ enabled: false });
          const handoverMsg = `请读取最新网页双子星成品 ${latestRec.resultFile}，按方案汇报计划后本地实施，完成后把改动与测试摘要写进 双子星外包成果/最新施工回执.md。`;
          const filled = fillComposerInputWithoutSending(handoverMsg);
          if (filled) {
            setHandoverTip("已切回反重力并填入交接语（请核对后手动发送）");
            return;
          }
          try {
            if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
              await navigator.clipboard.writeText(handoverMsg);
              setHandoverTip("已切回反重力并复制交接语，请粘贴后发送");
              return;
            }
          } catch {}
          setHandoverTip(`已切回反重力，请手动查阅：${latestRec.resultFile}`);
        };

        const renderHandoverBar = () => {
          if (!latestRec || !latestRec.resultFile) return null;
          const verdict = latestRec.verdict || "UNKNOWN";
          return h(
            "div",
            { className: "dge-handover" },
            h(
              "div",
              { className: "dge-handover-head" },
              h(
                "span",
                { className: "dge-handover-meta", title: latestRec.resultFile },
                `最近成品 · ${latestRoleLabel}${latestRec.actualLabel ? ` (${latestRec.actualLabel})` : ""}`,
              ),
              verdict === "PASS" || verdict === "BLOCK"
                ? h(
                    "span",
                    { className: `dge-verdict-badge ${verdict === "PASS" ? "is-pass" : "is-block"}` },
                    verdict,
                  )
                : null,
            ),
            h(
              "button",
              {
                type: "button",
                className: "dge-handover-btn",
                onClick: handleSwitchToAgyWithHandover,
              },
              "切回反重力并填入交接语",
            ),
            handoverTip ? h("div", { className: "dge-handover-tip" }, handoverTip) : null,
          );
        };

        const content = h(
          "div",
          {
            ref: popRef,
            className: "dge-popover",
            role: "dialog",
            "aria-label": "双池切换：反重力模型池与 Gemini 网页免费池",
            style: pos,
            onClick: (e) => e.stopPropagation(),
          },
          h(
            "div",
            { className: "dge-seg" },
            h(
              "button",
              {
                type: "button",
                className: `dge-seg-btn${!st.enabled ? " is-active" : ""}`,
                onClick: async () => {
                  await onMutate({ enabled: false });
                  onClose();
                },
              },
              "反重力池",
            ),
            h(
              "button",
              {
                type: "button",
                className: `dge-seg-btn is-web${st.enabled ? " is-active" : ""}`,
                onClick: () => onMutate({ enabled: true }),
              },
              "Gemini 网页免费池",
            ),
          ),
          !st.enabled
            ? h(
                React.Fragment,
                null,
                h(
                  "div",
                  { className: "dge-agy-note" },
                  "当前使用左侧选中的反重力模型；点击上方「Gemini 网页免费池」将直接通过本机专属浏览器直连网页版 Gemini，彻底绕开反重力、0 消耗 AGY 额度。",
                ),
                renderHandoverBar(),
              )
            : h(
                React.Fragment,
                null,
                h(
                  "div",
                  { className: "dge-conn-bar" },
                  h(
                    "span",
                    { className: "dge-conn-left" },
                    h("span", { className: `dge-dot${connected ? " is-online" : ""}` }),
                    h("span", null, connected ? "BrowserOS neo 已连接" : "BrowserOS neo 未连接"),
                  ),
                  h(
                    "button",
                    {
                      type: "button",
                      className: `dge-refresh-btn${loading ? " is-spinning" : ""}`,
                      title: "重新检测专属浏览器连接",
                      onClick: () => onRefresh(true),
                    },
                    renderRefreshIcon(h),
                  ),
                ),
                h("div", { className: "dge-sec-label" }, "工作流预设"),
                h(
                  "div",
                  { className: "dge-preset-grid" },
                  FALLBACK_ROLES.map((r) =>
                    h(
                      "button",
                      {
                        key: r.id,
                        type: "button",
                        className: `dge-preset-btn${activeRole === r.id ? " is-selected" : ""}`,
                        title: r.desc,
                        onClick: () => onMutate(WORKFLOW_PRESETS[r.id] || { enabled: true, role: r.id }),
                      },
                      h("span", { className: "dge-preset-title" }, r.label),
                      h("span", { className: "dge-preset-sub" }, r.desc),
                    ),
                  ),
                ),
                h("div", { className: "dge-sec-label" }, "网页模型"),
                h(
                  "div",
                  { className: "dge-model-grid" },
                  models.map((m) =>
                    h(
                      "button",
                      {
                        key: m.id,
                        type: "button",
                        className: `dge-model-card${st.model === m.id ? " is-selected" : ""}`,
                        onClick: () => onMutate({ enabled: true, model: m.id }),
                      },
                      h("span", { className: "dge-model-name" }, m.name),
                      h("span", { className: "dge-model-desc" }, m.desc || ""),
                    ),
                  ),
                ),
                st.model !== "auto"
                  ? h(
                      React.Fragment,
                      null,
                      h("div", { className: "dge-sec-label" }, "思考强度"),
                      h(
                        "div",
                        { className: "dge-think-row" },
                        thinkingLevels.map((t) =>
                          h(
                            "button",
                            {
                              key: t.id,
                              type: "button",
                              className: `dge-think-btn${st.thinking === t.id ? " is-selected" : ""}`,
                              onClick: () => onMutate({ enabled: true, thinking: t.id }),
                            },
                            t.label,
                          ),
                        ),
                      ),
                    )
                  : null,
                h(
                  "div",
                  { className: "dge-footer" },
                  h(
                    "label",
                    { className: "dge-check" },
                    h("input", {
                      type: "checkbox",
                      checked: Boolean(st.onceOnly),
                      onChange: (e) => onMutate({ onceOnly: e.target.checked }),
                    }),
                    h("span", null, "仅本次生效"),
                  ),
                  h(
                    "label",
                    { className: "dge-check" },
                    h("input", {
                      type: "checkbox",
                      checked: Boolean(st.webSearch),
                      onChange: (e) => onMutate({ webSearch: e.target.checked }),
                    }),
                    h("span", null, "联网搜索"),
                  ),
                  h(
                    "label",
                    { className: "dge-check", title: "勾选后自动脱敏打包当前项目源码上传；说“审核本项目”也会自动附带" },
                    h("input", {
                      type: "checkbox",
                      checked: Boolean(st.attachProject),
                      onChange: (e) => onMutate({ attachProject: e.target.checked }),
                    }),
                    h("span", null, "附带本项目"),
                  ),
                  h(
                    "label",
                    { className: "dge-check" },
                    h("input", {
                      type: "checkbox",
                      checked: Boolean(st.keepHistory),
                      onChange: (e) => onMutate({ keepHistory: e.target.checked }),
                    }),
                    h("span", null, "保留网页记录"),
                  ),
                  h(
                    "label",
                    {
                      className: `dge-check${availableChatUrl ? "" : " is-disabled"}`,
                      title: availableChatUrl ? `续聊原网页：${availableChatUrl}` : "需先保留历史完成一轮",
                    },
                    h("input", {
                      type: "checkbox",
                      disabled: !availableChatUrl,
                      checked: Boolean(st.continueChat && availableChatUrl),
                      onChange: (e) => onMutate(
                        e.target.checked
                          ? { continueChat: true, keepHistory: true }
                          : { continueChat: false }
                      ),
                    }),
                    h("span", null, "续聊原网页"),
                  ),
                ),
                renderHandoverBar(),
              ),
        );

        if (createPortal && typeof document !== "undefined" && document.body) {
          return createPortal(content, document.body);
        }
        return content;
      }

      function WebGeminiComposerPill(props) {
        const sessionId = detectSessionId(props);
        const { data, loading, refresh, mutate } = useOutsourceController(sessionId);
        const [open, setOpen] = useState(false);
        const btnRef = useRef(null);

        const st = data?.state || { enabled: false, role: "none", model: "neon", thinking: "medium", webSearch: false, onceOnly: true, keepHistory: false, attachProject: false, continueChat: false };
        const connected = Boolean(data?.browser?.connected);
        const label = formatShortPillText(st, data?.models, data?.thinkingLevels, data?.roles);

        return h(
          React.Fragment,
          null,
          h(
            "button",
            {
              ref: btnRef,
              type: "button",
              className: `dge-pill-btn${st.enabled ? " is-web-active" : ""}`,
              title: st.enabled
                ? `当前走 Gemini 网页免费池（${label}），不消耗反重力额度`
                : "当前走反重力额度池，点击可切换至 Gemini 网页免费池",
              onClick: () => {
                const next = !open;
                setOpen(next);
                if (next) refresh(true);
              },
            },
            renderSparkleIcon(h, 13),
            h("span", null, label),
            h("span", { className: `dge-dot${connected ? " is-online" : ""}` }),
          ),
          h(DualPoolPopover, {
            open,
            anchorRef: btnRef,
            data,
            loading,
            onClose: () => setOpen(false),
            onRefresh: refresh,
            onMutate: mutate,
          }),
        );
      }

      function WebGeminiModelOption(props) {
        const sessionId = detectSessionId(props);
        const { data, loading, refresh, mutate } = useOutsourceController(sessionId);
        const [open, setOpen] = useState(false);
        const rowRef = useRef(null);

        const st = data?.state || { enabled: false, role: "none", model: "neon", thinking: "medium", webSearch: false, onceOnly: true, keepHistory: false, attachProject: false, continueChat: false };
        const connected = Boolean(data?.browser?.connected);
        const label = formatShortPillText(st, data?.models, data?.thinkingLevels, data?.roles);

        return h(
          React.Fragment,
          null,
          h(
            "button",
            {
              ref: rowRef,
              type: "button",
              className: "dge-model-opt",
              onClick: (e) => {
                e.stopPropagation();
                const next = !open;
                setOpen(next);
                if (next) refresh(true);
              },
            },
            h(
              "span",
              { className: "dge-model-opt-left" },
              renderSparkleIcon(h, 13),
              h("span", null, "Gemini 网页免费池"),
            ),
            h(
              "span",
              { className: "dge-model-opt-right" },
              h("span", null, label),
              h("span", { className: `dge-dot${connected ? " is-online" : ""}` }),
            ),
          ),
          h(DualPoolPopover, {
            open,
            anchorRef: rowRef,
            data,
            loading,
            onClose: () => setOpen(false),
            onRefresh: refresh,
            onMutate: mutate,
          }),
        );
      }

      return { WebGeminiComposerPill, WebGeminiModelOption };
    }

    function apply(ctx) {
      const install = () => {
        ensureStyle();
        const comps = createOutsourceComponents();
        const disposers = [];

        if (comps && ctx?.slots && typeof ctx.slots.inject === "function" && typeof ctx.slots.register === "function") {
          try {
            const offRight = ctx.slots.inject("conversation.input.right", () =>
              ctx.slots.register(
                {
                  name: "conversation.input.right",
                  id: "dge-web-gemini-pill",
                  order: 40,
                },
                comps.WebGeminiComposerPill,
              ),
            );
            if (typeof offRight === "function") disposers.push(offRight);
          } catch (err) {
            console.warn("[dsh-go-effort] failed to mount conversation.input.right slot:", err);
          }

          try {
            const offModelOpt = ctx.slots.inject("conversation.input.model.options", () =>
              ctx.slots.register(
                {
                  name: "conversation.input.model.options",
                  id: "dge-web-gemini-option",
                  order: 90,
                },
                comps.WebGeminiModelOption,
              ),
            );
            if (typeof offModelOpt === "function") disposers.push(offModelOpt);
          } catch (err) {
            console.warn("[dsh-go-effort] failed to mount conversation.input.model.options slot:", err);
          }
        }

        return () => {
          for (const off of disposers) {
            try {
              if (typeof off === "function") off();
              else off?.dispose?.();
            } catch {}
          }
          document.getElementById(STYLE_ID)?.remove();
        };
      };

      if (ctx && typeof ctx.effect === "function") {
        ctx.effect(install);
      } else {
        install();
      }
    }

    exports.name = name;
    exports.inject = inject;
    exports.apply = apply;
    return module.exports;
  },
});
