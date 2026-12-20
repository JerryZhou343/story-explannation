import type { Timeline } from "@story-diff/core";
import {
  AbsoluteFill,
  Freeze,
  Img,
  OffthreadVideo,
  Sequence,
  staticFile,
  useVideoConfig
} from "remotion";

type TimelineShot = Timeline["shots"][number];
type VisualPlan = TimelineShot["visual"];

const DIAGRAM_TITLES: Record<
  Extract<VisualPlan, { type: "diagram" }>["diagramType"],
  string
> = {
  timeline: "时间线",
  relationships: "人物关系",
  setting: "设定对照",
  comparison: "版本对比"
};

function formatDiagramValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    return value.map(formatDiagramValue).filter(Boolean).join(" · ");
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>);
    return entries
      .map(([key, nested]) => {
        const formatted = formatDiagramValue(nested);
        return formatted ? `${key}: ${formatted}` : "";
      })
      .filter(Boolean)
      .join("；");
  }
  return "";
}

function ProvenanceBadge({ label }: { label: string }) {
  return (
    <div
      style={{
        position: "absolute",
        top: 34,
        left: 40,
        padding: "8px 16px",
        borderRadius: 999,
        backgroundColor: "rgba(4, 8, 20, 0.74)",
        border: "1px solid rgba(255,255,255,0.2)",
        color: "#dbeafe",
        fontSize: 23,
        fontWeight: 600
      }}
    >
      {label}
    </div>
  );
}

function MissingVisual({ label }: { label: string }) {
  return (
    <AbsoluteFill
      style={{
        justifyContent: "center",
        alignItems: "center",
        backgroundColor: "#111827",
        color: "#cbd5e1",
        fontSize: 40
      }}
    >
      {label}
    </AbsoluteFill>
  );
}

function renderVisual(
  visual: VisualPlan,
  publicPath: string | undefined,
  fps: number,
  displayDurationInFrames: number
) {
  if (visual.type === "original_clip") {
    if (!publicPath) return <MissingVisual label="原片素材不可用" />;
    const sourceFrames = Math.max(
      1,
      Math.round((visual.endSeconds - visual.startSeconds) * fps)
    );
    const displayFrames = Math.max(1, displayDurationInFrames);
    return (
      <AbsoluteFill style={{ backgroundColor: "#05070f" }}>
        <Sequence durationInFrames={Math.min(sourceFrames, displayFrames)}>
          <OffthreadVideo
            src={staticFile(publicPath)}
            muted
            style={{ width: "100%", height: "100%", objectFit: "contain" }}
          />
        </Sequence>
        {displayFrames > sourceFrames ? (
          <Sequence
            from={sourceFrames}
            durationInFrames={displayFrames - sourceFrames}
          >
            <Freeze frame={sourceFrames - 1}>
              <OffthreadVideo
                src={staticFile(publicPath)}
                muted
                style={{ width: "100%", height: "100%", objectFit: "contain" }}
              />
            </Freeze>
          </Sequence>
        ) : null}
      </AbsoluteFill>
    );
  }

  if (visual.type === "manga_panel" || visual.type === "ai_visual") {
    if (!publicPath) {
      return <MissingVisual label={visual.type === "ai_visual" ? "AI 示意不可用" : "漫画素材不可用"} />;
    }
    return (
      <AbsoluteFill
        style={{
          justifyContent: "center",
          alignItems: "center",
          backgroundColor: visual.type === "ai_visual" ? "#152018" : "#131a2e"
        }}
      >
        <Img
          src={staticFile(publicPath)}
          style={{ width: "100%", height: "100%", objectFit: "contain" }}
        />
      </AbsoluteFill>
    );
  }

  if (visual.type === "novel_quote") {
    return (
      <AbsoluteFill
        style={{
          justifyContent: "center",
          padding: "110px 140px",
          gap: 38,
          background: "linear-gradient(135deg, #131b31 0%, #0a1020 100%)"
        }}
      >
        <div style={{ fontSize: 28, letterSpacing: 3, color: "#93c5fd", fontWeight: 600 }}>
          {visual.chapter}
        </div>
        <blockquote
          style={{
            margin: 0,
            paddingLeft: 38,
            borderLeft: "6px solid #60a5fa",
            fontSize: 58,
            lineHeight: 1.58,
            fontWeight: 600
          }}
        >
          {visual.quote}
        </blockquote>
      </AbsoluteFill>
    );
  }

  if (visual.type === "diagram") {
    const entries = Object.entries(visual.data).slice(0, 8);
    return (
      <AbsoluteFill
        style={{
          justifyContent: "center",
          padding: "96px 130px",
          gap: 38,
          background: "linear-gradient(160deg, #101a32 0%, #0a1020 100%)"
        }}
      >
        <div style={{ fontSize: 52, fontWeight: 750, color: "#bfdbfe" }}>
          {DIAGRAM_TITLES[visual.diagramType]}
        </div>
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
            gap: 22
          }}
        >
          {entries.length > 0 ? entries.map(([key, value]) => (
            <div
              key={key}
              style={{
                padding: "20px 24px",
                borderRadius: 16,
                backgroundColor: "rgba(255,255,255,0.06)",
                border: "1px solid rgba(255,255,255,0.12)"
              }}
            >
              <div style={{ fontSize: 24, color: "#93c5fd", marginBottom: 8 }}>{key}</div>
              <div style={{ fontSize: 32, lineHeight: 1.35 }}>
                {formatDiagramValue(value) || "—"}
              </div>
            </div>
          )) : (
            <div style={{ fontSize: 34, color: "#cbd5e1" }}>暂无结构化内容</div>
          )}
        </div>
      </AbsoluteFill>
    );
  }

  return (
    <AbsoluteFill
      style={{
        justifyContent: "center",
        alignItems: "center",
        padding: 80,
        background: "radial-gradient(circle at 50% 35%, #1e3a8a 0%, #0b1020 68%)"
      }}
    >
      <div style={{ fontSize: 78, fontWeight: 800, textAlign: "center" }}>{visual.title}</div>
    </AbsoluteFill>
  );
}

export const ShotRenderer = ({
  shot,
  assetPublicPaths,
  sourceLabel,
  displayDurationInFrames
}: {
  shot: TimelineShot;
  assetPublicPaths: Record<string, string>;
  sourceLabel?: string;
  displayDurationInFrames: number;
}) => {
  const { fps } = useVideoConfig();
  const visual = shot.visual;
  const primaryAssetId = shot.assetIds[0];
  const publicPath = primaryAssetId ? assetPublicPaths[primaryAssetId] : undefined;
  const sourceBadgeTypes = new Set(["original_clip", "manga_panel", "ai_visual"]);

  return (
    <AbsoluteFill style={{ backgroundColor: "#0b1020", color: "#f8fafc", overflow: "hidden" }}>
      {renderVisual(
        visual,
        publicPath,
        fps,
        displayDurationInFrames
      )}
      {sourceLabel && sourceBadgeTypes.has(visual.type) ? (
        <ProvenanceBadge label={sourceLabel} />
      ) : null}
      {shot.aiLabel ? (
        <div
          style={{
            position: "absolute",
            top: 34,
            right: 40,
            padding: "8px 18px",
            borderRadius: 999,
            backgroundColor: "rgba(180, 83, 9, 0.9)",
            border: "1px solid rgba(253, 230, 138, 0.55)",
            color: "#fffbeb",
            fontSize: 23,
            fontWeight: 700
          }}
        >
          {shot.aiLabel}
        </div>
      ) : null}
    </AbsoluteFill>
  );
};
