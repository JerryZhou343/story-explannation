---
name: source-intake
description: "登记并索引动画、字幕、漫画、小说和参考素材，输出缺口清单。"
---

# 素材登记

1. 运行 `npm run story-diff -- intake <projectDir>`。
2. 运行 `npm run story-diff -- index-media <projectDir>`。
3. 阅读 `sources/source-manifest.json` 与 `analysis/source-index/`，向用户报告已识别素材和缺口。
4. 运行 `npm run story-diff -- complete <projectDir> intake`。

规则：
- 文件无法解析时只报告错误，不跳过缺口。
- 不把文件名推断当作剧情事实。
- 缺少动画、漫画或小说时写入 `gaps`，后续降级由 `diff-matrix` 处理。
