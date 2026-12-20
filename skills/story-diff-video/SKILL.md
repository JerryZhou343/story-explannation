---
name: story-diff-video
description: "编排动画、漫画和小说差异解说视频的完整 agent loop：从素材登记到成片与发布包。"
---

# 动画差异解说总编排

## 入口

1. 读取项目当前状态：`npm run story-diff -- status <projectDir> --json`。
2. 根据 `state.json` 计算下一个可执行阶段；如果依赖或检查点未满足，先处理阻塞。
3. 从仓库 `skills/` 目录加载对应专业技能的 `SKILL.md` 并执行。
4. 用 `npm run story-diff -- complete <projectDir> <stage>` 校验并推进阶段，禁止手工把状态改为 `complete`。
5. 在 `topic`、`script`、`render` 三个人工检查点等待用户确认，再执行 `gate ... --approve`。

## 阶段路由

| 阶段 | 专业技能 | 检查点 |
| --- | --- | --- |
| intake | source-intake | 无 |
| research | canon-research | 无 |
| diff_matrix | diff-matrix | 无 |
| plan | episode-plan | topic |
| script | script-writer、fact-audit | script |
| storyboard | storyboard | 无 |
| assets | asset-builder | 无 |
| voiceover | voiceover-indextts | 无 |
| subtitles | subtitle-timing | 无 |
| timeline | remotion-compose 的前置校验 | render |
| render | remotion-compose | 无 |
| release_qa | release-qa | 无 |

## 硬性规则

- 任何事实性结论都必须绑定 `verified` 证据；缺失资料必须标记 `not_covered`。
- 动画原片单段 3–8 秒、总占比不超过 20%、不连续拼接；项目配置可覆盖。
- 每次自动修复失败后运行 `npm run story-diff -- fail <projectDir> <stage> --message "<原因>"` 记录；同一阶段第 3 次失败后状态变为 `blocked`，必须暂停并说明阻塞原因。
- 本地素材未经明确授权不得上传外部服务。
- 不自动发布到任何平台。
