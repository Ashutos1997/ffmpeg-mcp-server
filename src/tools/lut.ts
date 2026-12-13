import { z } from "zod";
import {
  ensureFileExists,
  ensureOutputDir,
  escapeFilterPath,
  isMp4OrMovPath,
  runFfmpeg,
  FfmpegProgress,
} from "../utils/exec.js";
import { detectHwAccel, getVideoEncoderArgs, hasFilter } from "../utils/hwaccel.js";
import { verifyMediaOutput, VerifiedMediaOutput } from "../utils/verification.js";
import { probeMedia } from "./probe.js";

export const applyLutSchema = z.object({
  inputPath: z.string().describe("Path to the source video file."),
  lutPath: z.string().describe("Path to a 3D LUT color grading file (.cube or .3dl)."),
  outputPath: z.string().describe("Destination path for the color-graded video file."),
  intensity: z
    .number()
    .min(0.05)
    .max(1.0)
    .optional()
    .default(1.0)
    .describe("LUT blend intensity from 0.05 (subtle) to 1.0 (full grade). Default: 1.0."),
  hardwareAcceleration: z
    .boolean()
    .optional()
    .describe("Use hardware-accelerated video encoding when available. Default: true."),
  dryRun: z
    .boolean()
    .optional()
    .describe("Plan-before-encode: returns planned FFmpeg command without writing files."),
});

export type ApplyLutParams = z.infer<typeof applyLutSchema>;

export interface ApplyLutResult {
  success: boolean;
  outputPath: string;
  lutApplied: string;
  intensity: number;
  encoderUsed: string;
  hardwareAccelerated: boolean;
  commandExecuted: string;
  durationSeconds: number;
  dryRun?: boolean;
  verified?: VerifiedMediaOutput;
}

export async function applyLut(
  params: ApplyLutParams,
  options?: { signal?: AbortSignal; onProgress?: (p: FfmpegProgress) => void }
): Promise<ApplyLutResult> {
  const {
    inputPath,
    lutPath,
    outputPath,
    intensity = 1.0,
    hardwareAcceleration,
    dryRun,
  } = params;

  const input = await ensureFileExists(inputPath);
  const lut = await ensureFileExists(lutPath);
  if (!/\.(cube|3dl)$/i.test(lut)) {
    throw new Error(`Unsupported LUT file "${lutPath}". Expected a .cube or .3dl file.`);
  }
  const output = await ensureOutputDir(outputPath);

  if (!(await hasFilter("lut3d"))) {
    throw new Error("FFmpeg installation is missing the 'lut3d' filter.");
  }

  const probe = await probeMedia(input, { signal: options?.signal });
  if (probe.videoStreams.length === 0) {
    throw new Error(`Cannot apply LUT to "${inputPath}": file contains no video streams.`);
  }
  const hasAudio = probe.audioStreams.length > 0;
  const duration = probe.format.durationSeconds;

  const escapedLut = escapeFilterPath(lut);
  const hwInfo = await detectHwAccel();
  const useHw = (hardwareAcceleration ?? hwInfo.isAvailable) && hwInfo.isAvailable;
  const enc = getVideoEncoderArgs(hwInfo, {
    useHardware: useHw,
    bitrate: "4M",
    crf: 22,
    preset: "fast",
  });

  const args: string[] = ["-i", input];

  if (intensity >= 0.99) {
    args.push("-vf", `lut3d=file='${escapedLut}'`);
  } else {
    const filterComplex = `[0:v]split=2[orig][lutsrc];[lutsrc]lut3d=file='${escapedLut}'[graded];[orig][graded]blend=all_mode=normal:all_opacity=${intensity.toFixed(2)}[outv]`;
    args.push("-filter_complex", filterComplex, "-map", "[outv]");
    if (hasAudio) {
      args.push("-map", "0:a?");
    }
  }

  args.push(...enc.args, "-pix_fmt", "yuv420p");
  if (hasAudio) {
    args.push("-c:a", "copy");
  } else {
    args.push("-an");
  }
  if (isMp4OrMovPath(output)) {
    args.push("-movflags", "+faststart");
  }
  args.push("-y", output);

  if (dryRun) {
    return {
      success: true,
      outputPath: output,
      lutApplied: lut,
      intensity,
      encoderUsed: enc.encoder,
      hardwareAccelerated: enc.isHardware,
      commandExecuted: `ffmpeg ${args.join(" ")}`,
      durationSeconds: duration,
      dryRun: true,
    };
  }

  const res = await runFfmpeg(args, {
    signal: options?.signal,
    onProgress: options?.onProgress,
    expectedDurationSeconds: duration,
  });

  const verified = await verifyMediaOutput(output, { signal: options?.signal });

  return {
    success: true,
    outputPath: output,
    lutApplied: lut,
    intensity,
    encoderUsed: enc.encoder,
    hardwareAccelerated: enc.isHardware,
    commandExecuted: res.command,
    durationSeconds: res.durationSeconds,
    verified,
  };
}
