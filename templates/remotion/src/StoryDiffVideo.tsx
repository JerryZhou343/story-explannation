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

export function getAudioTrackVolume(input: {
  frame: number;
  durationInFrames: number;
  fps: number;
  volume: number;
  fadeInSeconds?: number;
  fadeOutSeconds?: number;
  startSeconds?: number;
  duckUnderVoice?: boolean;
  duckDepthDb?: number;
  duckAttackSeconds?: number;
  duckReleaseSeconds?: number;
  voiceIntervals?: Array<{ startSeconds: number; endSeconds: number }>;
}): number {
  const { frame, durationInFrames, fps } = input;
  const fadeInFrames = Math.max(0, Math.round((input.fadeInSeconds ?? 0) * fps));
  const fadeOutFrames = Math.max(0, Math.round((input.fadeOutSeconds ?? 0) * fps));
  const fadeIn = fadeInFrames > 0 ? Math.min(1, frame / fadeInFrames) : 1;
  const fadeOut = fadeOutFrames > 0
    ? Math.min(1, Math.max(0, (durationInFrames - 1 - frame) / fadeOutFrames))
    : 1;
  let duckGain = 1;
  if (input.duckUnderVoice && (input.duckDepthDb ?? 0) > 0) {
    const time = (input.startSeconds ?? 0) + frame / fps;
    const attack = input.duckAttackSeconds ?? 0;
    const release = input.duckReleaseSeconds ?? 0;
    let attenuation = 0;
    for (const interval of input.voiceIntervals ?? []) {
      if (time >= interval.startSeconds && time < interval.endSeconds) {
        attenuation = 1;
      } else if (
        attack > 0 &&
        time >= interval.startSeconds - attack &&
        time < interval.startSeconds
      ) {
        attenuation = Math.max(
          attenuation,
          (time - (interval.startSeconds - attack)) / attack
        );
      } else if (
        release > 0 &&
        time >= interval.endSeconds &&
        time < interval.endSeconds + release
      ) {
        attenuation = Math.max(
          attenuation,
          1 - (time - interval.endSeconds) / release
        );
      }
      if (attenuation >= 1) break;
    }
    attenuation = Math.max(0, Math.min(1, attenuation));
    duckGain = 10 ** (-((input.duckDepthDb ?? 0) * attenuation) / 20);
  }
  return input.volume * Math.min(fadeIn, fadeOut) * duckGain;
}

export const StoryDiffVideo = ({
  timeline,
  assetPublicPaths,
  assetSourceLabels,
  audioPublicPaths
}: RenderProps) => {
  const { fps } = useVideoConfig();
  const compositionEndFrame = Math.ceil(timeline.durationSeconds * fps);
  const voiceIntervals = timeline.audio
    .filter((track) => track.assetId === null)
    .map((track) => ({
      startSeconds: track.startSeconds,
      endSeconds: track.endSeconds
    }));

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
            <Audio
              src={staticFile(publicPath)}
              volume={(frame) => getAudioTrackVolume({
                frame,
                durationInFrames: bounds.durationInFrames,
                fps,
                volume: track.volume,
                fadeInSeconds: track.fadeInSeconds,
                fadeOutSeconds: track.fadeOutSeconds,
                startSeconds: track.startSeconds,
                duckUnderVoice: track.duckUnderVoice,
                duckDepthDb: timeline.ducking?.depthDb ?? 0,
                duckAttackSeconds: timeline.ducking?.attackSeconds ?? 0,
                duckReleaseSeconds: timeline.ducking?.releaseSeconds ?? 0,
                voiceIntervals
              })}
            />
          </Sequence>
        );
      })}
      <SubtitleLayer cues={timeline.subtitles} fps={fps} />
    </AbsoluteFill>
  );
};
