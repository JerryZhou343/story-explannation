import type { Timeline } from "@story-diff/core";
import { Composition, Still } from "remotion";
import { StoryDiffCover } from "./Cover";
import { StoryDiffVideo, type RenderProps } from "./StoryDiffVideo";

const DEFAULT_TIMELINE: Timeline = {
  version: 1,
  width: 1920,
  height: 1080,
  fps: 30,
  durationSeconds: 1,
  shots: [],
  audio: [],
  subtitles: [],
  clipStats: {
    originalClipSeconds: 0,
    totalDurationSeconds: 1,
    totalRatio: 0,
    violations: []
  }
};

const DEFAULT_RENDER_PROPS: RenderProps = {
  timeline: DEFAULT_TIMELINE,
  assetPublicPaths: {},
  assetSourceLabels: {},
  audioPublicPaths: {},
  coverTitle: "动画 · 漫画 · 小说 差异解说"
};

export const Root = () => (
  <>
    <Composition
      id="StoryDiffVideo"
      component={StoryDiffVideo}
      width={DEFAULT_TIMELINE.width}
      height={DEFAULT_TIMELINE.height}
      fps={DEFAULT_TIMELINE.fps}
      durationInFrames={Math.ceil(DEFAULT_TIMELINE.durationSeconds * DEFAULT_TIMELINE.fps)}
      defaultProps={DEFAULT_RENDER_PROPS}
      calculateMetadata={({ props }) => ({
        width: props.timeline.width,
        height: props.timeline.height,
        fps: props.timeline.fps,
        durationInFrames: Math.max(
          1,
          Math.ceil(props.timeline.durationSeconds * props.timeline.fps)
        )
      })}
    />
    <Still
      id="StoryDiffCover"
      component={StoryDiffCover}
      width={1920}
      height={1080}
      defaultProps={DEFAULT_RENDER_PROPS}
    />
  </>
);
