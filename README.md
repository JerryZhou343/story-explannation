# Story Diff Video

面向 Codex 的动画、漫画和小说差异解说技能仓库。它把本地素材加工为 16:9 中文解说视频，覆盖素材索引、公开资料核验、差异分析、脚本与事实审查、分镜、素材物化、IndexTTS 配音、字幕、时间轴、Remotion 渲染、成片质检和发布包生成。

仓库只保存技能、共享代码、Schema、模板和测试；每个视频项目使用独立工作区。系统不会自动发布到任何平台。

## 依赖

- Node.js 22
- FFmpeg / ffprobe
- Python 3 与本机安装的 IndexTTS（配音阶段）
- Remotion 所需的浏览器环境（真实渲染时使用；自动测试不会启动浏览器）

## 安装

```bash
npm install
./install.sh
```

## IndexTTS 配置示例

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
    "speed": 1
  }
}
```

## 完整命令序列

```bash
npm run story-diff -- init ./projects/demo \
  --work "示例作品" --scope episode --scope-label "第 1 集" \
  --config ./config/voice.json

# 将动画、字幕、漫画、小说和音频放入 sources/ 对应目录
npm run story-diff -- intake ./projects/demo
npm run story-diff -- index-media ./projects/demo
npm run story-diff -- complete ./projects/demo intake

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
npm run story-diff -- build-assets ./projects/demo
# 可选：登记网络免费音频
npm run story-diff -- add-audio ./projects/demo \
  --shot s1 --url "https://example.com/bgm.mp3" --title "BGM" \
  --author "Author" --license "CC-BY-4.0" --attribution "Music by Author"
npm run story-diff -- complete ./projects/demo assets

npm run story-diff -- voiceover ./projects/demo
npm run story-diff -- complete ./projects/demo voiceover
npm run story-diff -- subtitles ./projects/demo
npm run story-diff -- complete ./projects/demo subtitles
npm run story-diff -- timeline ./projects/demo
npm run story-diff -- complete ./projects/demo timeline
npm run story-diff -- gate ./projects/demo render --approve

npm run story-diff -- render ./projects/demo
npm run story-diff -- complete ./projects/demo render
npm run story-diff -- postrender-qa ./projects/demo

# 写入 creative/release.json（标题候选、简介、标签）后打包
npm run story-diff -- package ./projects/demo
npm run story-diff -- complete ./projects/demo release_qa
```

## 测试

```bash
npm test
npm run typecheck
RUN_REMOTION_INTEGRATION=1 npm test -- tests/remotion-local.test.ts
```

默认测试完全离线，不依赖 GPU、真实 IndexTTS 模型或 Remotion 浏览器。真实 Remotion 渲染回归仅在设置 `RUN_REMOTION_INTEGRATION=1` 时运行。

完整设计见 `docs/superpowers/specs/`，分阶段实现计划见 `docs/superpowers/plans/`。
