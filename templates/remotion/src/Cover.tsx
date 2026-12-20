import { AbsoluteFill, Img, staticFile } from "remotion";
import type { RenderProps } from "./StoryDiffVideo";

const FONT_FAMILY = '"Noto Sans CJK SC", "Microsoft YaHei", "PingFang SC", sans-serif';
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"]);

type CoverBackground = {
  assetId: string;
  publicPath: string;
  label: string | null;
};

function isImagePath(publicPath: string): boolean {
  const cleanPath = publicPath.split(/[?#]/)[0] ?? publicPath;
  const extensionIndex = cleanPath.lastIndexOf(".");
  if (extensionIndex < 0) return false;
  return IMAGE_EXTENSIONS.has(cleanPath.slice(extensionIndex).toLowerCase());
}

export function selectCoverBackground(props: RenderProps): CoverBackground | null {
  const visited = new Set<string>();
  for (const shot of props.timeline.shots) {
    for (const assetId of shot.assetIds) {
      if (visited.has(assetId)) continue;
      visited.add(assetId);
      const publicPath = props.assetPublicPaths[assetId];
      if (publicPath && isImagePath(publicPath)) {
        return {
          assetId,
          publicPath,
          label: props.assetSourceLabels[assetId] ?? null
        };
      }
    }
  }
  for (const [assetId, publicPath] of Object.entries(props.assetPublicPaths)) {
    if (isImagePath(publicPath)) {
      return {
        assetId,
        publicPath,
        label: props.assetSourceLabels[assetId] ?? null
      };
    }
  }
  return null;
}

export const StoryDiffCover = (props: RenderProps) => {
  const background = selectCoverBackground(props);

  return (
    <AbsoluteFill
      style={{
        backgroundColor: "#0b1020",
        color: "#f8fafc",
        fontFamily: FONT_FAMILY
      }}
    >
      {background ? (
        <Img
          src={staticFile(background.publicPath)}
          style={{ width: "100%", height: "100%", objectFit: "cover" }}
        />
      ) : (
        <AbsoluteFill
          style={{
            background:
              "radial-gradient(circle at 78% 24%, #1d4ed8 0%, #111827 42%, #070b16 100%)"
          }}
        />
      )}
      <AbsoluteFill
        style={{
          background:
            "linear-gradient(90deg, rgba(5,8,20,0.94) 0%, rgba(5,8,20,0.72) 56%, rgba(5,8,20,0.24) 100%)"
        }}
      />
      {background?.label ? (
        <div
          style={{
            position: "absolute",
            top: 48,
            left: 64,
            maxWidth: 920,
            padding: "10px 20px",
            borderRadius: 999,
            backgroundColor: "rgba(4, 8, 20, 0.8)",
            border: "1px solid rgba(255,255,255,0.24)",
            color: "#dbeafe",
            fontSize: 24,
            fontWeight: 700,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap"
          }}
        >
          {background.label}
        </div>
      ) : null}
      <div
        style={{
          position: "absolute",
          left: 120,
          right: 180,
          bottom: 150,
          display: "flex",
          flexDirection: "column",
          gap: 34
        }}
      >
        <div style={{ fontSize: 28, letterSpacing: 5, color: "#93c5fd", fontWeight: 600 }}>
          动画 · 漫画 · 小说 差异解说
        </div>
        <div
          style={{
            fontSize: 82,
            lineHeight: 1.22,
            fontWeight: 800,
            textShadow: "0 8px 28px rgba(0,0,0,0.62)"
          }}
        >
          {props.coverTitle}
        </div>
      </div>
    </AbsoluteFill>
  );
};
