import { z } from "zod";
import {
  ensureFileExists,
  ensureOutputDir,
  isMp4OrMovPath,
  runFfmpeg,
  FfmpegProgress,
} from "../utils/exec.js";
import { detectHwAccel, getVideoEncoderArgs } from "../utils/hwaccel.js";
import { verifyMediaOutput, VerifiedMediaOutput } from "../utils/verification.js";
import { probeMedia } from "./probe.js";

export const redactRegionSchema = z.object({
  inputPath: z.string().describe("Path to the source video file."),
  outputPath: z.string().describe("Destination path for the redacted video file."),
  x: z.number().int().min(0).describe("Left X coordinate in pixels of the region to redact."),
  y: z.number().int().min(0).describe("Top Y coordinate in pixels of the region to redact."),
  width: z.number().int().min(2).describe("Width in pixels of the region to redact."),
  height: z.number().int().min(2).describe("Height in pixels of the region to redact."),
  mode: z
    .enum(["blur", "pixelate"])
    .optional()
    .default("blur")
    .describe("Redaction style: 'blur' (boxblur) or 'pixelate' (mosaic blocks). Default: 'blur'."),
  strength: z
    .number()
    .int()
    .min(2)
    .max(50)
    .optional()
    .default(20)
    .describe("Blur radius or pixelation block size (2 to 50). Default: 20."),
  hardwareAcceleration: z
    .boolean()
    .optional()
    .describe("Use hardware-accelerated video encoding when available. Default: true."),
  dryRun: z
    .boolean()
    .optional()
    .describe("Plan-before-encode: returns planned FFmpeg command without writing files."),
});

export type RedactRegionParams = z.infer<typeof redactRegionSchema>;

export interface RedactRegionResult {
  success: boolean;
  outputPath: string;
  region: { x: number; y: number; width: number; height: number };
  mode: string;
  encoderUsed: string;
  hardwareAccelerated: boolean;
  commandExecuted: string;
  durationSeconds: number;
  dryRun?: boolean;
  verified?: VerifiedMediaOutput;
}

export async function redactRegion(
  params: RedactRegionParams,
  options?: { signal?: AbortSignal; onProgress?: (p: FfmpegProgress) => void }
): Promise<RedactRegionResult> {
  const {
    inputPath,
    outputPath,
    x,
    y,
    width,
    height,
    mode = "blur",
    strength = 20,
    hardwareAcceleration,
    dryRun,
  } = params;

  const input = await ensureFileExists(inputPath);
  const output = await ensureOutputDir(outputPath);

  const probe = await probeMedia(input, { signal: options?.signal });
  if (probe.videoStreams.length === 0) {
    throw new Error(`Cannot redact region in "${inputPath}": file contains no video streams.`);
  }

  const videoW = probe.videoStreams[0].width;
  const videoH = probe.videoStreams[0].height;
  if (x >= videoW || y >= videoH) {
    throw new Error(
      `Redaction coordinates (${x}, ${y}) are outside video dimensions (${videoW}x${videoH}).`
    );
  }

  const w = Math.max(2, Math.min(width, videoW - x));
  const h = Math.max(2, Math.min(height, videoH - y));
  const hasAudio = probe.audioStreams.length > 0;
  const duration = probe.format.durationSeconds;

  let filterComplex: string;
  if (mode === "pixelate") {
    const block = Math.max(2, Math.min(strength, Math.floor(Math.min(w, h) / 2)));
    const downW = Math.max(2, Math.round(w / block));
    const downH = Math.max(2, Math.round(h / block));
    filterComplex = `[0:v]split=2[base][roi];[roi]crop=${w}:${h}:${x}:${y},scale=${downW}:${downH}:flags=neighbor,scale=${w}:${h}:flags=neighbor[pix];[base][pix]overlay=${x}:${y}[outv]`;
  } else {
    // Keep boxblur radius within chroma-safe bounds (<= min(w,h)/4) for yuv420p
    const safeRadius = Math.max(1, Math.min(strength, Math.floor(Math.min(w, h) / 4)));
    filterComplex = `[0:v]split=2[base][roi];[roi]crop=${w}:${h}:${x}:${y},boxblur=${safeRadius}:1[blurred];[base][blurred]overlay=${x}:${y}[outv]`;
  }

  const hwInfo = await detectHwAccel();
  const useHw = (hardwareAcceleration ?? hwInfo.isAvailable) && hwInfo.isAvailable;
  const enc = getVideoEncoderArgs(hwInfo, {
    useHardware: useHw,
    bitrate: "4M",
    crf: 22,
    preset: "fast",
  });

  const args: string[] = [
    "-i", input,
    "-filter_complex", filterComplex,
    "-map", "[outv]",
  ];

  if (hasAudio) {
    args.push("-map", "0:a?", "-c:a", "copy");
  }

  args.push(...enc.args, "-pix_fmt", "yuv420p");
  if (isMp4OrMovPath(output)) {
    args.push("-movflags", "+faststart");
  }
  args.push("-y", output);

  if (dryRun) {
    return {
      success: true,
      outputPath: output,
      region: { x, y, width: w, height: h },
      mode,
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
    region: { x, y, width: w, height: h },
    mode,
    encoderUsed: enc.encoder,
    hardwareAccelerated: enc.isHardware,
    commandExecuted: res.command,
    durationSeconds: res.durationSeconds,
    verified,
  };
}
