---
name: storyboard
description: "把定稿脚本拆解为镜头，指定画面类型、素材来源、引用区间和时长。"
---

# 分镜设计

1. 读取已批准脚本、差异矩阵和素材索引。
2. 写入 `creative/storyboard.json`，每个镜头必须：
   - 绑定一个已有脚本段。
   - 旁白拼接后与该脚本段文本一致。
   - 选择 `original_clip`、`manga_panel`、`novel_quote`、`diagram`、`ai_visual` 或 `chapter_card`。
   - 原片区间符合 `config.effective.json` 的片段规则（默认 3–8 秒、禁止相邻原片）。
   - 解释型画面绑定证据编号。
3. 运行 `npm run story-diff -- validate <projectDir> --stage storyboard`，修复后执行 `complete ... storyboard`。

规则：
- 一段旁白需要多个画面时可以拆镜头，但不得改写脚本内容。
- 不把 AI 画面设计成原作场景或角色重演。
