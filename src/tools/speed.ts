import { z } from "zod";
import {
  runFfmpeg,
  ensureFileExists,
  ensureOutputDir,
  getAudioCodecArgsForPath,
  isMp4OrMovPath,
  FfmpegProgress,
} from "../utils/exec.js";
import { detectHwAccel, getVideoEncoderArgs } from "../utils/hwaccel.js";
import { verifyMediaOutput } from "../utils/verification.js";
import { probeMedia } from "./probe.js";

export const changeSpeedSchema = z.object({
  inputPath: z.string().describe("Path to the source video or audio file"),
  outputPath: z.string().describe("Target output file path"),
  speed: z.number().positive().min(0.1).max(50.0).describe("Playback speed multiplier (e.g., 2.0 for 2x fast-forward/timelapse, 0.5 for slow-motion)"),
  muteAudio: z.boolean().optional().default(false).describe("Whether to strip audio track completely"),
});

export type ChangeSpeedParams = z.infer<typeof changeSpeedSchema>;

function getAtempoFilter(speed: number): string {
  const filters: string[] = [];
  let s = speed;
  while (s > 2.0) {
    filters.push("atempo=2.0");
    s /= 2.0;
  }
  while (s < 0.5) {
    filters.push("atempo=0.5");
    s /= 0.5;
  }
  filters.push(`atempo=${s.toFixed(4)}`);
  return filters.join(",");
}

export async function changeSpeed(
  params: ChangeSpeedParams,
  options?: { signal?: AbortSignal; onProgress?: (p: FfmpegProgress) => void }
) {
  const { inputPath, outputPath, speed, muteAudio = false } = params;
  const input = await ensureFileExists(inputPath);
  const output = await ensureOutputDir(outputPath);

  const probe = await probeMedia(input, { signal: options?.signal });
  const hasVideo = probe.videoStreams.length > 0;
  const hasAudio = probe.audioStreams.length > 0;
  const expectedDuration =
    probe.format.durationSeconds > 0 ? probe.format.durationSeconds / speed : undefined;

  if (!hasVideo && !hasAudio) {
    throw new Error(`Cannot change speed of "${inputPath}": file contains no video or audio streams.`);
  }
  if (!hasVideo && muteAudio) {
    throw new Error(`Cannot mute audio when changing speed of audio-only file "${inputPath}".`);
  }

  const args: string[] = ["-i", input];

  if (hasVideo) {
    const hwInfo = await detectHwAccel();
    const videoFilter = `setpts=${(1 / speed).toFixed(6)}*PTS`;
    args.push("-filter:v", videoFilter);

    if (muteAudio || !hasAudio) {
      args.push("-an");
    } else {
      args.push("-filter:a", getAtempoFilter(speed));
    }

    const enc = getVideoEncoderArgs(hwInfo, {
      useHardware: hwInfo.isAvailable,
      bitrate: "4M",
      crf: 22,
      preset: "fast",
    });
    args.push(...enc.args, "-pix_fmt", "yuv420p");

    if (isMp4OrMovPath(output)) {
      args.push("-movflags", "+faststart");
    }
  } else {
    args.push("-filter:a", getAtempoFilter(speed), ...getAudioCodecArgsForPath(output));
  }

  args.push("-y", output);

  const result = await runFfmpeg(args, {
    signal: options?.signal,
    onProgress: options?.onProgress,
    expectedDurationSeconds: expectedDuration,
  });

  const verified = await verifyMediaOutput(output, { signal: options?.signal });

  return {
    success: true,
    outputPath: output,
    speedMultiplier: speed,
    audioMuted: muteAudio,
    commandExecuted: result.command,
    durationSeconds: result.durationSeconds,
    verified,
  };
}
