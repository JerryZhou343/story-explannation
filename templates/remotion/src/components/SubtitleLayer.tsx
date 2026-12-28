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
        paddingBottom: 0,
        pointerEvents: "none"
      }}
    >
      <div
        style={{
          width: "82%",
          minHeight: 204,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: "18px 32px",
          borderRadius: "18px 18px 0 0",
          backgroundColor: "#040814",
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
