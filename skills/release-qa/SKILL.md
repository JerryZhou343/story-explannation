---
name: release-qa
description: "检查成片技术与多模态内容质量，生成标题、简介、章节、来源、许可证报告和最终发布包。"
---

# 成片质检与发布包

1. 读取 `render/final.mp4` 和 `render/timeline.json`，运行 `npm run story-diff -- postrender-qa <projectDir>`。
2. 修复所有 error：分辨率、帧率、容器、音轨、时长偏差或读取失败；warning 写入报告并请用户确认。
3. 运行 `npm run story-diff -- content-qa <projectDir>`，生成 16 个关键帧、联系表和 `reports/content-qa-packet.json`。
4. 使用配置的 `qwen4:35-a3b`（默认 1,000,000 tokens 上下文）查看联系表、关键帧和封面，检查黑帧、重复字幕、原字幕透出、裁切、AI 异常、过渡画面过多、人物一致性和封面标题识别度。
5. 将审阅结论写入 JSON，记录模型、上下文窗口、`passed`、`summary` 和 `findings`，再运行 `npm run story-diff -- content-qa <projectDir> --record <file>`。模型或上下文窗口不符合配置会被拒绝。
6. 根据内容和来源写出 `creative/release.json`，包含多个标题候选、简介和标签；可选加入 `platforms.bilibili` 的标题、简介和标签覆盖值。
7. 运行 `npm run story-diff -- package <projectDir>`。发布包会生成 `release/metadata/bilibili/` 下的标题、简介、标签、章节和人工上传清单，简介包含全季剧透提示、素材署名和手动发布说明。
8. 运行 `npm run story-diff -- complete <projectDir> release_qa`。

规则：
- 不自动发布到 B 站或其他平台。
- 不删除许可证报告或来源附录。
- 技术 QC 或多模态内容 QA 未通过时，不得生成最终发布包。
- 不得用非 `qwen4:35-a3b` 模型或伪造的上下文窗口记录绕过内容审阅。
- 上传前仍需人工检查成片、封面、简介、章节和署名。
