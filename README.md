# Story Diff Video

面向 Codex 的动画、漫画和小说差异解说技能仓库。它把本地素材加工为 16:9 中文解说视频，覆盖素材索引、公开资料核验、差异分析、动态时长估算、叙事结构与语义事实审查、分镜与视觉节奏、素材物化、配音试听与增量 IndexTTS、字幕、时间轴、独立封面、Remotion 预览与成片渲染、多模态内容质检、发布包和哔哩哔哩发布元数据。

仓库只保存技能、共享代码、Schema、模板和测试；每个视频项目使用独立工作区。系统不会自动发布到任何平台。

## 依赖

- Node.js 22
- FFmpeg / ffprobe
- Python 3 与本机安装的 IndexTTS（配音阶段）
- 本地 ComfyUI 与 Qwen Image 2.1 模型（默认封面生成；也可导入已有图片）
- Remotion 所需的浏览器环境（真实渲染时使用；自动测试不会启动浏览器）

## 故事驱动时长

成片时长不再固定限制在 10 分钟。`estimate-duration` 根据故事篇幅和 `config.effective.json` 的 `video.durationPolicy` 生成预期时长与容差窗口：

- 优先按 `anime_video` 数量估算：`baseSeconds + episodeCount × secondsPerEpisode`
- 没有动画视频时按 `anime_subtitle` 数量估算
- 没有动画时按小说文件大小估算中文字符数：`sizeBytes / 3`，再按每千字秒数估算
- 应用 `minimumSeconds` / `maximumSeconds` 和 `toleranceRatio`（默认 ±25%）
- 选题方案的预计时长可使用更宽的 `optionMinRatio`–`optionMaxRatio` 范围；脚本与时间轴跟随已选方案的 `estimatedSeconds`

```bash
npm run story-diff -- estimate-duration ./projects/demo
```

旧项目显式设置的 `targetMinSeconds` / `targetMaxSeconds` 会作为兼容回退保留；新项目默认使用 `durationPolicy.mode = "story-driven"`。

## 安装

```bash
npm install
./install.sh
```

## 配置示例

### IndexTTS 与音色试听

初始化项目时通过 `--config` 传入项目级配置覆盖：

```json
{
  "voice": {
    "provider": "indextts",
    "pythonPath": "/path/to/index-tts/.venv/bin/python",
    "repoPath": "/path/to/index-tts",
    "modelVersion": "v2",
    "modelDir": "/path/to/index-tts/checkpoints",
    "cfgPath": "/path/to/index-tts/checkpoints/config.yaml",
    "referenceAudio": "/path/to/reference.wav",
    "device": "cuda:0",
    "speed": 1,
    "auditionRequired": true,
    "profile": {
      "gender": "male",
      "ageRange": "mature",
      "description": "正式、克制的男声解说"
    }
  }
}
```

`voice.profile` 应描述参考音频的真实音色，而不是根据文件名判断。默认先运行 `voice-audition` 生成最多 3 句试听，人工确认后再 `voice-audition --approve`。

### 本地 ComfyUI 封面与内容 QA

默认封面来自本地 ComfyUI，而不是 Remotion 模板。`creative/cover.json` 可提供标题、提示词、负向提示词和可选参考图：

```json
{
  "version": 1,
  "title": "动画与小说结局差异",
  "prompt": "高质量的动画解说视频封面，中文标题清晰醒目，电影级构图，人物表情有戏剧张力，16:9，留出标题安全区",
  "negativePrompt": "水印，错误文字，多余人物",
  "inputImage": "sources/cover-reference.png"
}
```

当 `cover.workflow` 为 `edit_plus` 时必须提供 `inputImage`，CLI 会上传参考图到本地 ComfyUI 进行编辑；`text2image` 工作流不使用参考图。

```json
{
  "cover": {
    "provider": "comfyui",
    "comfyuiUrl": "http://127.0.0.1:8188",
    "workflow": "text2image",
    "allowRemotionFallback": false
  },
  "models": {
    "vision": "qwen4:35-a3b",
    "visionContextWindow": 1000000
  }
}
```

内容 QA 使用 `qwen4:35-a3b`（1,000,000 tokens 上下文）查看 16 个关键帧、联系表和封面；发布质检会拒绝错误模型或错误上下文窗口的报告。

## 完整命令序列

```bash
npm run story-diff -- init ./projects/demo \
  --work "示例作品" --scope episode --scope-label "第 1 集" \
  --config ./config/voice.json

# 将动画、字幕、漫画、小说和音频放入 sources/ 对应目录
npm run story-diff -- intake ./projects/demo
npm run story-diff -- index-media ./projects/demo
npm run story-diff -- complete ./projects/demo intake
npm run story-diff -- estimate-duration ./projects/demo

# 由技能生成 research/notes.json、analysis/evidence.json、差异矩阵、选题、脚本和分镜
npm run story-diff -- validate ./projects/demo --stage research
npm run story-diff -- complete ./projects/demo research
npm run story-diff -- complete ./projects/demo diff_matrix
npm run story-diff -- complete ./projects/demo plan
npm run story-diff -- gate ./projects/demo topic --approve
npm run story-diff -- validate ./projects/demo --stage script
npm run story-diff -- complete ./projects/demo script
npm run story-diff -- gate ./projects/demo script --approve
npm run story-diff -- complete ./projects/demo storyboard

npm run story-diff -- find-clips ./projects/demo --query "对峙" --limit 5
npm run story-diff -- cut-clip ./projects/demo \
  --source src_anime --start 10 --end 17 --output clips/s1.mp4
npm run story-diff -- build-assets ./projects/demo

# 背景音乐：按脚本段放置，配音期间自动压低
npm run story-diff -- add-audio ./projects/demo \
  --name bgm_theme --start-beat b01 --end-beat b14 \
  --fade-in 2 --fade-out 2 --duck-under-voice --mood "沉重、悬念" \
  --url "https://example.com/bgm.mp3" --title "BGM" \
  --author "Author" --license "CC-BY-4.0" --attribution "Music by Author"
npm run story-diff -- complete ./projects/demo assets

`--volume` 是线性增益。未传该参数时，普通背景音乐使用 `config.audio.backgroundMusicVolume`（默认 `0.32`），启用 `--duck-under-voice` 时使用 `config.audio.backgroundMusicDuckedVolume`（默认 `0.52`，用于抵消默认 8 dB 压低）。显式传参仍可覆盖默认值，并应结合源 BGM 响度试听校准。

# 先试听并确认音色，再生成正式配音
npm run story-diff -- voice-audition ./projects/demo
npm run story-diff -- voice-audition ./projects/demo --approve
npm run story-diff -- voiceover ./projects/demo
npm run story-diff -- complete ./projects/demo voiceover

npm run story-diff -- subtitles ./projects/demo
npm run story-diff -- complete ./projects/demo subtitles
npm run story-diff -- timeline ./projects/demo
npm run story-diff -- complete ./projects/demo timeline
npm run story-diff -- gate ./projects/demo render --approve

# 独立封面阶段：默认本地 ComfyUI，也可 --input 导入已有图片
npm run story-diff -- cover ./projects/demo
npm run story-diff -- complete ./projects/demo cover
npm run story-diff -- gate ./projects/demo cover --approve

# 可选快速预览，然后渲染最终成片
npm run story-diff -- render ./projects/demo --preview
npm run story-diff -- render ./projects/demo
npm run story-diff -- complete ./projects/demo render
npm run story-diff -- postrender-qa ./projects/demo

# 生成内容 QA 证据包，使用 qwen4:35-a3b 审阅并记录结果
npm run story-diff -- content-qa ./projects/demo
# 将审阅 JSON 保存为本地文件后：
npm run story-diff -- content-qa ./projects/demo --record ./content-qa-review.json

# 写入 creative/release.json（标题、简介、标签和可选的 platforms.bilibili）后打包
npm run story-diff -- package ./projects/demo
npm run story-diff -- complete ./projects/demo release_qa
```

辅助命令：

```bash
npm run story-diff -- next ./projects/demo
npm run story-diff -- diff ./projects/demo
```

`package` 会生成 `release/metadata/bilibili/` 下的标题、简介、标签、章节和人工上传清单。简介会自动包含全季剧透提示、BGM / CC-BY 素材署名和手动发布说明，但不会上传到哔哩哔哩或任何其他平台。

## 测试

```bash
npm test
npm run typecheck
RUN_REMOTION_INTEGRATION=1 npm test -- tests/remotion-local.test.ts
```

默认测试完全离线，不依赖 GPU、真实 IndexTTS 模型、ComfyUI 服务或 Remotion 浏览器。真实 Remotion 渲染回归仅在设置 `RUN_REMOTION_INTEGRATION=1` 时运行。

初始设计见 `docs/superpowers/specs/`，分阶段实现记录见 `docs/superpowers/plans/`；这些目录保留初始实现历史，当前默认规则以本 README、`skills/` 和配置 Schema 为准。
