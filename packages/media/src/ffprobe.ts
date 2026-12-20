import { execa } from "execa";

export type MediaMetadata = {
  durationSeconds: number;
  width: number | null;
  height: number | null;
  fps: number | null;
  hasAudio: boolean;
  videoCodec: string | null;
  audioCodec: string | null;
  videoDurationSeconds: number | null;
  audioDurationSeconds: number | null;
  formatName: string;
};

export async function probeMedia(filePath: string): Promise<MediaMetadata> {
  const { stdout } = await execa("ffprobe", [
    "-v", "error", "-print_format", "json", "-show_format", "-show_streams", filePath
  ]);
  const parsed = JSON.parse(stdout) as {
    format?: { duration?: string; format_name?: string };
    streams?: Array<{
      codec_type?: string;
      codec_name?: string;
      duration?: string;
      width?: number;
      height?: number;
      avg_frame_rate?: string;
    }>;
  };
  const video = parsed.streams?.find((stream) => stream.codec_type === "video");
  const audio = parsed.streams?.find((stream) => stream.codec_type === "audio");
  const parseDuration = (value: string | undefined): number | null => {
    if (value === undefined) return null;
    const duration = Number(value);
    return Number.isFinite(duration) ? duration : null;
  };
  const fpsParts = video?.avg_frame_rate?.split("/").map(Number) ?? [];
  const numerator = fpsParts[0];
  const denominator = fpsParts[1];
  const fps = fpsParts.length === 2 && numerator !== undefined && denominator
    ? Number((numerator / denominator).toFixed(3))
    : null;
  return {
    durationSeconds: Number(parsed.format?.duration ?? 0),
    width: video?.width ?? null,
    height: video?.height ?? null,
    fps,
    hasAudio: Boolean(audio),
    videoCodec: video?.codec_name ?? null,
    audioCodec: audio?.codec_name ?? null,
    videoDurationSeconds: parseDuration(video?.duration),
    audioDurationSeconds: parseDuration(audio?.duration),
    formatName: parsed.format?.format_name ?? "unknown"
  };
}
