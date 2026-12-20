# 动画差异解说技能仓库实施路线图

**设计规格：** `docs/superpowers/specs/2026-12-20-story-diff-video-repo-design.md`

## 拆分原则

该仓库包含四个边界清晰、需要分别验证的子系统。实施按顺序推进，每份计划结束都留下可运行、可测试的软件能力。

| 顺序 | 实施计划 | 独立交付能力 | 依赖 |
| --- | --- | --- | --- |
| 1 | [01-foundation](2026-12-20-story-diff-video-01-foundation.md) | 项目初始化、配置、Artifact Schema、状态机、CLI 与技能安装 | 无 |
| 2 | [02-analysis](2026-12-20-story-diff-video-02-analysis.md) | 素材登记、媒体解析、研究记录、证据与差异矩阵 | 计划 1 |
| 3 | [03-creative-assets](2026-12-20-story-diff-video-03-creative-assets.md) | 选题、脚本、事实审查、分镜、片段构建与许可证检查 | 计划 1、2 |
| 4 | [04-voice-render-release](2026-12-20-story-diff-video-04-voice-render-release.md) | IndexTTS、字幕、时间轴、Remotion、质检与发布包 | 计划 1、2、3 |

## 全局技术基线

- Node.js 22、TypeScript ESM、npm workspaces、Vitest。
- 共享 CLI 与 Schema 使用 TypeScript；Remotion 使用 React/TypeScript；IndexTTS 与可选 Whisper 适配器使用 Python。
- FFmpeg/ffprobe 负责媒体探测、切片、音频分析和抽帧。
- JSON 是机器可信源，Markdown 是生成的可读视图。
- 默认成片 1920×1080、30fps、5–15 分钟；单段原片 3–8 秒、总占比不超过 20%、不连续拼接。
- 自动测试默认离线、无 GPU、无 IndexTTS 模型；真实媒体和 Remotion 渲染使用本机集成测试。

## 阶段验收

1. 计划 1 完成后，可以在临时目录创建项目、校验产物、通过 CLI 推进阶段并安装顶层技能。
2. 计划 2 完成后，可以登记用户提供的动画、漫画、小说素材，建立证据与差异矩阵，并正确降级为两版对照。
3. 计划 3 完成后，可以从差异矩阵生成脚本和分镜，构建受规则约束的片段与素材，并拦截许可证不合规的音频。
4. 计划 4 完成后，可以使用模拟 IndexTTS 和真实 Remotion 样例完成端到端生产，并生成发布包。

## 执行规则

- 严格按计划 1 → 2 → 3 → 4 顺序执行。
- 每个任务先写失败测试，再写最小实现，再运行测试与类型检查。
- 未经用户明确要求，不创建 Git 提交。
- 修改上游 Artifact 时，必须保留状态机失效与恢复测试通过。
