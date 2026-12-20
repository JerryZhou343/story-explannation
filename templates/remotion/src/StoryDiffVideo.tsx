import type { Timeline } from "@story-diff/core";
import { AbsoluteFill, Audio, Sequence, staticFile, useVideoConfig } from "remotion";
import { ShotRenderer } from "./components/ShotRenderer";
import { SubtitleLayer } from "./components/SubtitleLayer";

export type RenderProps = {
  timeline: Timeline;
  assetPublicPaths: Record<string, string>;
  assetSourceLabels: Record<string, string>;
  audioPublicPaths: Record<string, string>;
  coverTitle: string;
};

const FONT_FAMILY = '"Noto Sans CJK SC", "Microsoft YaHei", "PingFang SC", sans-serif';

export function getSequenceFrameBounds(
  startSeconds: number,
  endSeconds: number,
  fps: number,
  minimumEndFrame?: number
): { from: number; durationInFrames: number } {
  const from = Math.round(startSeconds * fps);
  const to = Math.max(
    from + 1,
    Math.round(endSeconds * fps),
    minimumEndFrame ?? 0
  );
  return { from, durationInFrames: to - from };
}

export const StoryDiffVideo = ({
  timeline,
  assetPublicPaths,
  assetSourceLabels,
  audioPublicPaths
}: RenderProps) => {
  const { fps } = useVideoConfig();
  const compositionEndFrame = Math.ceil(timeline.durationSeconds * fps);

  return (
    <AbsoluteFill
      style={{
        backgroundColor: "#0b1020",
        color: "#f8fafc",
        fontFamily: FONT_FAMILY
      }}
    >
      {timeline.shots.map((shot, index) => {
        const isLastShot = index === timeline.shots.length - 1;
        const bounds = getSequenceFrameBounds(
          shot.startSeconds,
          shot.endSeconds,
          fps,
          isLastShot ? compositionEndFrame : undefined
        );
        const firstAssetId = shot.assetIds[0];
        return (
          <Sequence
            key={shot.id}
            from={bounds.from}
            durationInFrames={bounds.durationInFrames}
          >
            <ShotRenderer
              shot={shot}
              assetPublicPaths={assetPublicPaths}
              sourceLabel={firstAssetId ? assetSourceLabels[firstAssetId] : undefined}
              displayDurationInFrames={bounds.durationInFrames}
            />
          </Sequence>
        );
      })}
      {timeline.audio.map((track) => {
        const publicPath = audioPublicPaths[track.id];
        if (!publicPath) return null;
        const bounds = getSequenceFrameBounds(
          track.startSeconds,
          track.endSeconds,
          fps
        );
        return (
          <Sequence
            key={track.id}
            from={bounds.from}
            durationInFrames={bounds.durationInFrames}
          >
            <Audio src={staticFile(publicPath)} volume={track.volume} />
          </Sequence>
        );
      })}
      <SubtitleLayer cues={timeline.subtitles} fps={fps} />
    </AbsoluteFill>
  );
};
