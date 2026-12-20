---
name: release-qa
description: "检查成片技术质量，生成标题、简介、章节、来源、许可证报告和最终发布包。"
---

# 成片质检与发布包

1. 读取 `render/final.mp4` 和 `render/timeline.json`，运行 `npm run story-diff -- postrender-qa <projectDir>`。
2. 修复所有 error：分辨率、帧率、容器、音轨、时长偏差或读取失败；warning 写入报告并请用户确认。
3. 根据内容和来源写出 `creative/release.json`，包含多个标题候选、简介和标签。
4. 运行 `npm run story-diff -- package <projectDir>`。
5. 运行 `npm run story-diff -- complete <projectDir> release_qa`。

规则：
- 不自动发布到 B 站或其他平台。
- 不删除许可证报告或来源附录。
- QC 未通过时不得生成最终发布包。
