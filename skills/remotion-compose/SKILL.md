---
name: remotion-compose
description: "用数据驱动 Remotion 模板预览并合成 16:9 成片。"
---

# Remotion 合成与渲染

1. 确认时间轴阶段已完成、`render` 检查点已批准，并已完成独立封面阶段及 `cover` 检查点。
2. 可选：运行 `npm run story-diff -- render <projectDir> --preview` 生成缩放、较低码率的 `render/preview.mp4`，用于快速审片；预览不替代最终渲染。
3. 运行 `npm run story-diff -- render <projectDir>` 生成 `render/final.mp4`。
4. 如果渲染失败，阅读 `render/render.log` 或 `render/preview.log`，修复缺失素材、字体、浏览器或组件错误后重试，最多自动 2 次。
5. 运行 `npm run story-diff -- complete <projectDir> render`。

规则：
- 不在模板组件里硬编码某部作品的剧情。
- 不跳过时间轴检查直接渲染。
- 渲染失败时保留 `render/` 目录和日志。
- 来源角标由 `render.sourceBadgeMode` 控制：`friendly` 显示作品名与时间/页码，`debug` 显示 sourceId 与定位，`off` 关闭角标。
- BGM 的淡入淡出和配音压低由 Remotion 模板按时间轴 `ducking` 配置执行，不在组件里写死某首音乐。
- 封面默认由独立封面阶段使用本地 ComfyUI 生成；只有显式允许时才能用 Remotion 封面回退。
