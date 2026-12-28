---
name: asset-builder
description: "按分镜构建动画片段、漫画裁剪、原文卡、解释图和授权音频素材。"
---

# 素材构建

1. 读取分镜和素材索引。
2. 对需要动画片段的镜头：
   - 用 `find-clips` 查找候选区间；结果包含 `sourceId`、讲解点、选择理由、场景边界和缩略图。
   - 检查缩略图和场景边界，确认区间符合片段规则后，用候选的 `sourceId` 运行 `cut-clip`。
   - 默认节奏规则：原片单段 3–10 秒、原片总占比上限 75%、允许相邻原片；有动画时原片占比至少 40%、非原片不超过 50%、最多连续 3 个非原片镜头、单个非原片不超过 20 秒。
   - 优先选取有戏剧张力的关键动画画面，不用大量解释图、引文卡或转场画面替代原片。
3. 对解释型画面、原文引用和漫画裁剪，运行 `npm run story-diff -- build-assets <projectDir>`。
4. 对免费 BGM/音效，先用 `add-audio` 下载并登记许可证和署名；不允许来源或许可证不清的素材。下载失败会记录为非阻塞的 warning 缺口，应在报告中说明。
   - 背景音乐按脚本段放置时使用：
     `--name <name> --start-beat <first> --end-beat <last> [--volume <0-1>] --fade-in <seconds> --fade-out <seconds> --duck-under-voice --mood "<情绪>"`
   - `--shot` 不能与脚本段放置参数混用。BGM 默认在配音期间按 `config.audio.duckUnderVoiceDb` 压低。
   - 省略 `--volume` 时，普通 BGM 使用 `config.audio.backgroundMusicVolume`（默认 0.32），启用 ducking 时使用 `config.audio.backgroundMusicDuckedVolume`（默认 0.52）。显式传参时应结合源音频响度试听校准，避免把无 ducking 的低音量直接用于启用 ducker 的轨道。
5. AI 画面只允许用作背景、装饰或转场；把生成结果放在 `assets/ai/<shotId>.png` 后再运行 `build-assets`。
6. 运行 `npm run story-diff -- complete <projectDir> assets`。

规则：
- 原文匹配失败时禁止用近义句替代。
- 缺少画面时报告并返回分镜，不伪造素材。
- 仅当 `config.effective.json` 的 `aiVisuals.enabled` 为 `true` 时才生成或使用 AI 画面。
- 外部音频必须通过许可证校验后才能完成素材阶段。
- 原片区间与视觉节奏必须符合 `config.effective.json`；如项目需要不同阈值，先修改项目配置，不绕过校验。
