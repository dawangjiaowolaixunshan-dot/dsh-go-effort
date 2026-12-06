# dsh-go-effort

面向 DeepSeek Harness（桌面端与手机端 DSH Go）的自用增强插件。

## 核心功能
1. **★ 思考强度直选（`00-effort-direct`）**：
   - 自动发现本机源通道（默认 `antigravity`）下支持思考强度的模型，按档位展开成独立可选项（低 / 中 / 高 / 超高），选中后透明转发到真实模型并注入对应 `reasoningEffort`。
   - 置顶显示常用模型（默认 `gemini-4-neon`、`gemini-4-carbon`、`gemini-4-hydrogen`）。
   - 同时补全原通道模型目录中缺失的 `reasoning` 元数据。
2. **快捷斜杠命令**：
   - `/md`：列出授权目录与当前工作区最近修改的 `.md` 文档；`/md 1` 直接排版阅读，`/md 1 p2` 翻页，`/md toc 1` 查看目录。
   - `/effort <auto|low|medium|high|xhigh|max>`：查看或临时覆盖思考强度档位。
   - `/go-status`：一屏查看插件运行状态、展开档位数与快捷用法。

## 配置与维护
- 配置文件：`/Users/leidai/.dsh/profiles/desktop/cordis.patch.yml` 中 `id: dsh-go-effort` 区块。
- 运行日志：`/Users/leidai/Documents/dsh调优/dsh-go-effort/runtime.log`。
- 单元测试：`node --test /Users/leidai/Documents/dsh调优/dsh-go-effort/test.mjs`。
