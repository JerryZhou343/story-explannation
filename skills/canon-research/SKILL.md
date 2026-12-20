---
name: canon-research
description: "联网核验作品版本、章节对应和公开佐证，并写入可追溯研究记录。"
---

# 公开资料核验

1. 读取 `sources/source-manifest.json` 和 `analysis/source-index/`。
2. 只通过网络补充作品版本、章节对应、出版信息和公开佐证；每条记录写入 `research/notes.json`。
3. `research/notes.json` 保存公开来源的 URL、引用、发现和 `accessedAt`；`analysis/evidence.json` 保存事实及定位，locator 使用本地 `sourceId` 或公开 URL，并记录片段/页码/章节或引用，不添加 schema 之外的 `accessedAt` 字段。
4. 来源矛盾写入 `status: "conflict"`，不得单方面选边。
5. 运行 `npm run story-diff -- validate <projectDir> --stage research`，再执行 `complete ... research`。

规则：
- 网络不可用时保留本地资料并明确报告未联网核验。
- 禁止用训练记忆替代来源。
- 不保存登录凭证，不抓取付费或 DRM 内容。
