import type { Timeline } from "@story-diff/core";
import { AbsoluteFill, useCurrentFrame } from "remotion";

export const SubtitleLayer = ({
  cues,
  fps
}: {
  cues: Timeline["subtitles"];
  fps: number;
}) => {
  const frame = useCurrentFrame();
  const time = frame / fps;
  const activeCue = cues.find((cue) => time >= cue.startSeconds && time < cue.endSeconds);

  if (!activeCue) return null;

  return (
    <AbsoluteFill
      style={{
        justifyContent: "flex-end",
        alignItems: "center",
        paddingBottom: 64,
        pointerEvents: "none"
      }}
    >
      <div
        style={{
          maxWidth: "82%",
          padding: "18px 32px",
          borderRadius: 18,
          backgroundColor: "rgba(4, 8, 20, 0.8)",
          border: "1px solid rgba(255,255,255,0.16)",
          boxShadow: "0 12px 36px rgba(0,0,0,0.42)",
          fontSize: 50,
          lineHeight: 1.32,
          fontWeight: 650,
          letterSpacing: 1,
          textAlign: "center",
          whiteSpace: "pre-line",
          textShadow: "0 2px 10px rgba(0,0,0,0.85)"
        }}
      >
        {activeCue.text}
      </div>
    </AbsoluteFill>
  );
};
