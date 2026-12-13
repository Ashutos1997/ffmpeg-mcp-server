import { z } from "zod";
import { ensureFileExists, formatFileSize, runCommand } from "../utils/exec.js";

export const probeMediaSchema = z.object({
  inputPath: z.string().describe("Path to the media file to inspect (e.g. './video.mp4')"),
});

export type ProbeMediaParams = z.infer<typeof probeMediaSchema>;

export interface ProbeSummary {
  filePath: string;
  format: {
    formatName: string;
    durationSeconds: number;
    sizeBytes: number;
    sizeFormatted: string;
    bitrateKbps: number;
  };
  videoStreams: Array<{
    codec: string;
    resolution: string;
    width: number;
    height: number;
    fps: string;
    isVfr?: boolean;
    pixelFormat: string;
    aspectRatio?: string;
    colorSpace?: string;
    colorTransfer?: string;
    colorPrimaries?: string;
    isHdr?: boolean;
    rotationDegrees?: number;
  }>;
  audioStreams: Array<{
    codec: string;
    sampleRateHz: number;
    channels: number;
    channelLayout?: string;
    bitrateKbps?: number;
  }>;
  subtitleStreams: Array<{
    codec: string;
    language?: string;
  }>;
}

function parseFraction(rate?: string): number | null {
  if (!rate || rate === "0/0") return null;
  const parts = rate.split("/");
  const num = Number(parts[0]);
  const den = parts.length > 1 ? Number(parts[1]) : 1;
  if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0) return null;
  const val = num / den;
  return val > 0 ? val : null;
}

export async function probeMedia(
  inputPath: string,
  options?: { signal?: AbortSignal }
): Promise<ProbeSummary> {
  const resolvedPath = await ensureFileExists(inputPath);

  const args = [
    "-v", "quiet",
    "-print_format", "json",
    "-show_format",
    "-show_streams",
    resolvedPath,
  ];

  const { stdout } = await runCommand("ffprobe", args, { signal: options?.signal });
  const data = JSON.parse(stdout);

  const format = data.format || {};
  const streams: any[] = data.streams || [];

  const size = Number(format.size) || 0;
  const duration = Number(format.duration) || 0;
  const bitRate = Number(format.bit_rate) || 0;

  const videoStreams = streams
    .filter((s) => s.codec_type === "video")
    .map((s) => {
      const avgFps = parseFraction(s.avg_frame_rate);
      const rFps = parseFraction(s.r_frame_rate);
      const isVfr =
        avgFps !== null && rFps !== null ? Math.abs(avgFps - rFps) / rFps > 0.01 : undefined;

      const sideData: any[] = Array.isArray(s.side_data_list) ? s.side_data_list : [];
      const rotSideData = sideData.find((d) => typeof d?.rotation === "number");
      const tagRotate = s.tags?.rotate !== undefined ? Number(s.tags.rotate) : NaN;
      const rotationDegrees =
        typeof rotSideData?.rotation === "number"
          ? rotSideData.rotation
          : Number.isFinite(tagRotate)
            ? tagRotate
            : undefined;

      const hasDolbyVision = sideData.some((d) =>
        String(d?.side_data_type || "").toLowerCase().includes("dolby vision")
      );
      const isHdr =
        s.color_transfer === "smpte2084" ||
        s.color_transfer === "arib-std-b67" ||
        hasDolbyVision;

      return {
        codec: s.codec_name,
        resolution: `${s.width}x${s.height}`,
        width: s.width,
        height: s.height,
        fps: s.avg_frame_rate || s.r_frame_rate || "unknown",
        isVfr,
        pixelFormat: s.pix_fmt,
        aspectRatio: s.display_aspect_ratio,
        colorSpace: s.color_space,
        colorTransfer: s.color_transfer,
        colorPrimaries: s.color_primaries,
        isHdr: isHdr || undefined,
        rotationDegrees,
      };
    });

  const audioStreams = streams
    .filter((s) => s.codec_type === "audio")
    .map((s) => ({
      codec: s.codec_name,
      sampleRateHz: Number(s.sample_rate) || 0,
      channels: Number(s.channels) || 0,
      channelLayout: s.channel_layout,
      bitrateKbps: s.bit_rate ? Math.round(Number(s.bit_rate) / 1000) : undefined,
    }));

  const subtitleStreams = streams
    .filter((s) => s.codec_type === "subtitle")
    .map((s) => ({
      codec: s.codec_name,
      language: s.tags?.language,
    }));

  return {
    filePath: resolvedPath,
    format: {
      formatName: format.format_name || "unknown",
      durationSeconds: Math.round(duration * 100) / 100,
      sizeBytes: size,
      sizeFormatted: formatFileSize(size),
      bitrateKbps: Math.round(bitRate / 1000),
    },
    videoStreams,
    audioStreams,
    subtitleStreams,
  };
}
