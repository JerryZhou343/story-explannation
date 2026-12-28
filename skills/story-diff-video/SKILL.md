---
name: story-diff-video
description: "编排动画、漫画和小说差异解说视频的完整 agent loop：从素材登记到成片与发布包。"
---

# 动画差异解说总编排

## 入口

1. 读取项目当前状态：`npm run story-diff -- status <projectDir> --json`。
2. 运行 `npm run story-diff -- diff <projectDir>` 检查已记录产物是否被修改；有变化时先复跑受影响阶段。
3. 运行 `npm run story-diff -- next <projectDir>` 获取下一可执行阶段；如果依赖或检查点未满足，先处理阻塞。
4. 素材索引完成后运行 `npm run story-diff -- estimate-duration <projectDir>`，按作品篇幅确定故事驱动时长窗口，而不是固定为 10 分钟。
5. 从仓库 `skills/` 目录加载对应专业技能的 `SKILL.md` 并执行。
6. 用 `npm run story-diff -- complete <projectDir> <stage>` 校验并推进阶段，禁止手工把状态改为 `complete`。
7. 在 `topic`、`script`、`render`、`cover` 四个人工检查点等待用户确认，再执行 `gate ... --approve`。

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
| cover | 独立封面阶段（本地 ComfyUI 优先） | cover |
| render | remotion-compose | 无 |
| release_qa | release-qa | 无 |

## 硬性规则

- 任何事实性结论都必须绑定 `verified` 证据，并为事实段提供语义级 `claimChecks`；推断必须改为观点或补充直接证据。缺失资料必须标记 `not_covered`。
- 每个选题和脚本都要包含故事内核、人物弧光、观众问题和因果链；脚本必须回答全部观众问题，并引用全部人物弧光与因果链。
- 时长由 `durationPolicy` 和素材篇幅决定：优先按动画集数估算，其次按字幕文件数，再按小说字数估算；计划阶段使用故事驱动的方案范围，脚本与时间轴跟随已选方案的 `estimatedSeconds`。旧项目的 `targetMinSeconds/targetMaxSeconds` 仅作为兼容回退。
- 有动画素材时优先使用原片：默认原片单段 3–10 秒、原片总占比上限 75%、允许相邻原片；同时要求原片占比不低于 40%、非原片不超过 50%、最多连续 3 个非原片镜头、单个非原片时长不超过 20 秒。项目配置可覆盖。
- 背景音乐必须登记许可证与署名，按脚本段设置起止、淡入淡出、`duckUnderVoice` 和 `mood`；配音期间默认压低 8 dB。默认基础音量按是否启用 ducking 区分：普通 BGM 使用 `config.audio.backgroundMusicVolume`（默认 0.32），启用 ducking 时使用 `config.audio.backgroundMusicDuckedVolume`（默认 0.52）。
- 配音默认先运行 `voice-audition`、人工确认音色，再 `voice-audition --approve`；完整配音会复用未变化的段落，只重做新增或变化的文本。确认参考音频的实际性别与年龄层，不凭文件名判断。
- 封面是独立阶段：默认使用本地 ComfyUI Qwen Image 2.1 工作流，输出 `render/cover.png` 与 `render/cover.meta.json`；`edit_plus` 必须提供参考图，Remotion 仅作为显式允许的回退方案。
- 成片内容审阅使用配置的 `qwen4:35-a3b`（1,000,000 tokens 上下文窗口）查看关键帧与联系表；错误模型或错误上下文窗口不能通过发布质检。
- 每次自动修复失败后运行 `npm run story-diff -- fail <projectDir> <stage> --message "<原因>"` 记录；同一阶段第 3 次失败后状态变为 `blocked`，必须暂停并说明阻塞原因。
- 本地素材未经明确授权不得上传外部服务。
- 发布包会生成哔哩哔哩标题、简介、标签、章节和人工上传清单，但不会自动上传到任何平台。
