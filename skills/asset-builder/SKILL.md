---
name: asset-builder
description: "按分镜构建动画片段、漫画裁剪、原文卡、解释图和授权音频素材。"
---

# 素材构建

1. 读取分镜和素材索引。
2. 对需要动画片段的镜头：
   - 用 `find-clips` 查找候选区间；结果包含 `sourceId`、讲解点、选择理由、场景边界和缩略图。
   - 检查缩略图和场景边界，确认区间符合片段规则后，用候选的 `sourceId` 运行 `cut-clip`。
3. 对解释型画面、原文引用和漫画裁剪，运行 `npm run story-diff -- build-assets <projectDir>`。
4. 对免费 BGM/音效，先用 `add-audio` 下载并登记许可证和署名；不允许来源或许可证不清的素材。下载失败会记录为非阻塞的 warning 缺口，应在报告中说明。
5. AI 画面只允许用作背景、装饰或转场；把生成结果放在 `assets/ai/<shotId>.png` 后再运行 `build-assets`。
6. 运行 `npm run story-diff -- complete <projectDir> assets`。

规则：
- 原文匹配失败时禁止用近义句替代。
- 缺少画面时报告并返回分镜，不伪造素材。
- 仅当 `config.effective.json` 的 `aiVisuals.enabled` 为 `true` 时才生成或使用 AI 画面。
- 外部音频必须通过许可证校验后才能完成素材阶段。
