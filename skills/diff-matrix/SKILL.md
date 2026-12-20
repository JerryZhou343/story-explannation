---
name: diff-matrix
description: "基于证据生成动画、漫画和小说差异矩阵，并正确处理版本缺失。"
---

# 差异矩阵

1. 读取 `analysis/evidence.json` 和 `sources/source-manifest.json`。
2. 根据实际可用版本设置 `coverage`；缺少版本时把对应格标为 `not_covered`。
3. 建立剧情、人物、设定、顺序、增删、结局与主题等维度，每个已核实格绑定 `verified` 证据编号。
4. 写入 `analysis/diff-matrix.json`。
5. 运行 `npm run story-diff -- validate <projectDir> --stage diff_matrix`，修复所有错误后执行 `complete ... diff_matrix`。

规则：
- 至少需要两个有效版本；只有一个版本时停止比较并报告阻塞。
- 冲突证据不得伪装成已核实结论。
- 矩阵只陈述证据支持的差异，不替用户做价值判断。
