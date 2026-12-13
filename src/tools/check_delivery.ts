import { z } from "zod";
import { probeMedia } from "./probe.js";

export const checkDeliverySchema = z.object({
  inputPath: z.string().describe("Path to the media file to validate against platform delivery specs."),
  platform: z
    .enum([
      "instagram_reel",
      "youtube_shorts",
      "tiktok",
      "youtube",
      "twitter_x",
      "linkedin",
      "github_pr",
      "discord",
      "podcast",
    ])
    .describe("Target platform specification to validate against."),
});

export type CheckDeliveryParams = z.infer<typeof checkDeliverySchema>;

export interface DeliveryCheckItem {
  name: string;
  status: "PASS" | "WARN" | "FAIL";
  actual: string;
  expected: string;
  fix?: string;
}

export interface CheckDeliveryResult {
  platform: string;
  overallStatus: "PASS" | "WARN" | "FAIL";
  passed: number;
  warnings: number;
  failures: number;
  checks: DeliveryCheckItem[];
}

interface PlatformSpec {
  requiresVideo?: boolean;
  requiresAudio?: boolean;
  targetAspectRatio?: { label: string; ratio: number };
  maxDurationSeconds?: number;
  maxSizeMB?: number;
  allowedVideoCodecs?: string[];
  allowedAudioCodecs?: string[];
  requireYuv420p?: boolean;
}

const PLATFORM_SPECS: Record<CheckDeliveryParams["platform"], PlatformSpec> = {
  instagram_reel: {
    requiresVideo: true,
    targetAspectRatio: { label: "9:16", ratio: 9 / 16 },
    maxDurationSeconds: 90,
    maxSizeMB: 100,
    allowedVideoCodecs: ["h264", "hevc"],
    allowedAudioCodecs: ["aac"],
    requireYuv420p: true,
  },
  youtube_shorts: {
    requiresVideo: true,
    targetAspectRatio: { label: "9:16", ratio: 9 / 16 },
    maxDurationSeconds: 180,
    allowedVideoCodecs: ["h264", "hevc", "vp9", "av1"],
    allowedAudioCodecs: ["aac", "opus"],
    requireYuv420p: true,
  },
  tiktok: {
    requiresVideo: true,
    targetAspectRatio: { label: "9:16", ratio: 9 / 16 },
    maxDurationSeconds: 600,
    maxSizeMB: 287,
    allowedVideoCodecs: ["h264", "hevc"],
    allowedAudioCodecs: ["aac"],
    requireYuv420p: true,
  },
  youtube: {
    requiresVideo: true,
    targetAspectRatio: { label: "16:9", ratio: 16 / 9 },
    allowedVideoCodecs: ["h264", "hevc", "vp9", "av1"],
    allowedAudioCodecs: ["aac", "opus"],
    requireYuv420p: true,
  },
  twitter_x: {
    requiresVideo: true,
    maxDurationSeconds: 140,
    maxSizeMB: 512,
    allowedVideoCodecs: ["h264"],
    allowedAudioCodecs: ["aac"],
    requireYuv420p: true,
  },
  linkedin: {
    requiresVideo: true,
    maxDurationSeconds: 600,
    maxSizeMB: 200,
    allowedVideoCodecs: ["h264"],
    allowedAudioCodecs: ["aac"],
    requireYuv420p: true,
  },
  github_pr: {
    requiresVideo: true,
    maxSizeMB: 10,
    allowedVideoCodecs: ["h264", "vp9", "gif"],
    requireYuv420p: true,
  },
  discord: {
    requiresVideo: true,
    maxSizeMB: 25,
    allowedVideoCodecs: ["h264", "vp9", "hevc"],
    requireYuv420p: true,
  },
  podcast: {
    requiresAudio: true,
    allowedAudioCodecs: ["mp3", "aac", "flac", "opus"],
  },
};

export async function checkDelivery(
  params: CheckDeliveryParams,
  options?: { signal?: AbortSignal }
): Promise<CheckDeliveryResult> {
  const { inputPath, platform } = params;
  const spec = PLATFORM_SPECS[platform];
  const probe = await probeMedia(inputPath, { signal: options?.signal });

  const checks: DeliveryCheckItem[] = [];
  const v = probe.videoStreams[0];
  const a = probe.audioStreams[0];
  const sizeMB = probe.format.sizeBytes / (1024 * 1024);

  if (spec.requiresVideo) {
    checks.push(
      v
        ? {
            name: "video_stream",
            status: "PASS",
            actual: `${v.codec} (${v.resolution})`,
            expected: "Video stream present",
          }
        : {
            name: "video_stream",
            status: "FAIL",
            actual: "None",
            expected: "Video stream present",
            fix: "Provide a video file.",
          }
    );
  }

  if (spec.requiresAudio) {
    checks.push(
      a
        ? {
            name: "audio_stream",
            status: "PASS",
            actual: `${a.codec} (${a.sampleRateHz} Hz)`,
            expected: "Audio stream present",
          }
        : {
            name: "audio_stream",
            status: "FAIL",
            actual: "None",
            expected: "Audio stream present",
            fix: "Provide an audio file or extract audio with extract_audio.",
          }
    );
  }

  if (spec.maxSizeMB !== undefined) {
    const ok = sizeMB <= spec.maxSizeMB;
    checks.push({
      name: "file_size",
      status: ok ? "PASS" : "FAIL",
      actual: `${sizeMB.toFixed(2)} MB`,
      expected: `<= ${spec.maxSizeMB} MB`,
      fix: ok ? undefined : `Run compress_video with targetSizeMB: ${(spec.maxSizeMB * 0.95).toFixed(1)}`,
    });
  }

  if (spec.maxDurationSeconds !== undefined) {
    const dur = probe.format.durationSeconds;
    const ok = dur <= spec.maxDurationSeconds;
    checks.push({
      name: "duration",
      status: ok ? "PASS" : "FAIL",
      actual: `${dur.toFixed(2)}s`,
      expected: `<= ${spec.maxDurationSeconds}s`,
      fix: ok ? undefined : `Trim to <= ${spec.maxDurationSeconds}s using trim_media or trim_silence.`,
    });
  }

  if (spec.targetAspectRatio && v && v.height > 0) {
    const actualRatio = v.width / v.height;
    const diff = Math.abs(actualRatio - spec.targetAspectRatio.ratio);
    const ok = diff < 0.03;
    checks.push({
      name: "aspect_ratio",
      status: ok ? "PASS" : "WARN",
      actual: `${v.width}x${v.height} (${actualRatio.toFixed(2)})`,
      expected: `${spec.targetAspectRatio.label} (${spec.targetAspectRatio.ratio.toFixed(2)})`,
      fix: ok
        ? undefined
        : `Run reformat_aspect_ratio with targetRatio: '${spec.targetAspectRatio.label}'`,
    });
  }

  if (spec.allowedVideoCodecs && v) {
    const ok = spec.allowedVideoCodecs.includes(v.codec);
    checks.push({
      name: "video_codec",
      status: ok ? "PASS" : "WARN",
      actual: v.codec,
      expected: spec.allowedVideoCodecs.join(" | "),
      fix: ok ? undefined : `Re-encode with media_convert (preset: 'web_mp4').`,
    });
  }

  if (spec.requireYuv420p && v && v.codec !== "gif") {
    const ok = v.pixelFormat === "yuv420p";
    checks.push({
      name: "pixel_format",
      status: ok ? "PASS" : "WARN",
      actual: v.pixelFormat || "unknown",
      expected: "yuv420p",
      fix: ok ? undefined : `Re-encode with media_convert (preset: 'web_mp4') for broad player compatibility.`,
    });
  }

  if (spec.allowedAudioCodecs && a) {
    const ok = spec.allowedAudioCodecs.includes(a.codec);
    checks.push({
      name: "audio_codec",
      status: ok ? "PASS" : "WARN",
      actual: a.codec,
      expected: spec.allowedAudioCodecs.join(" | "),
      fix: ok ? undefined : `Convert audio via media_convert or extract_audio.`,
    });
  }

  const passed = checks.filter((c) => c.status === "PASS").length;
  const warnings = checks.filter((c) => c.status === "WARN").length;
  const failures = checks.filter((c) => c.status === "FAIL").length;
  const overallStatus = failures > 0 ? "FAIL" : warnings > 0 ? "WARN" : "PASS";

  return {
    platform,
    overallStatus,
    passed,
    warnings,
    failures,
    checks,
  };
}
