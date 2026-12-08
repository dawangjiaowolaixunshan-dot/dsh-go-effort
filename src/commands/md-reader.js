import fs from "node:fs";
import path from "node:path";

const MD_PAGE_CHARS = 10_000;
const MD_MAX_SCAN_FILES = 60;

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
