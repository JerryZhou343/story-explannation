---
name: remotion-compose
description: "用数据驱动 Remotion 模板合成 16:9 成片和封面。"
---

# Remotion 合成与渲染

1. 确认时间轴阶段已完成且 `render` 检查点已批准。
2. 运行 `npm run story-diff -- render <projectDir>`。
3. 如果渲染失败，阅读 `render/render.log` 或 `render/cover.log`，修复缺失素材、字体、浏览器或组件错误后重试，最多自动 2 次。
4. 运行 `npm run story-diff -- complete <projectDir> render`。

规则：
- 不在模板组件里硬编码某部作品的剧情。
- 不跳过时间轴检查直接渲染。
- 渲染失败时保留 `render/` 目录和日志。
