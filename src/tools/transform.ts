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

export const transformVideoSchema = z.object({
  inputPath: z.string().describe("Path to the source video file."),
  outputPath: z.string().describe("Destination path for the transformed video file."),
  rotate: z
    .enum(["none", "90_cw", "90_ccw", "180"])
    .optional()
    .default("none")
    .describe("Rotation angle: '90_cw', '90_ccw', '180', or 'none'. Default: 'none'."),
  flip: z
    .enum(["none", "horizontal", "vertical", "both"])
    .optional()
    .default("none")
    .describe("Mirror flip direction: 'horizontal', 'vertical', 'both', or 'none'. Default: 'none'."),
  crop: z
    .object({
      x: z.number().int().min(0).optional().default(0).describe("Left X coordinate in pixels."),
      y: z.number().int().min(0).optional().default(0).describe("Top Y coordinate in pixels."),
      width: z.number().int().min(2).describe("Crop width in pixels."),
      height: z.number().int().min(2).describe("Crop height in pixels."),
    })
    .optional()
    .describe("Optional pixel crop rectangle."),
  deinterlace: z
    .boolean()
    .optional()
    .default(false)
    .describe("Apply yadif deinterlacing for interlaced source footage. Default: false."),
  hardwareAcceleration: z
    .boolean()
    .optional()
    .describe("Use hardware-accelerated video encoding when available. Default: true."),
  dryRun: z
    .boolean()
    .optional()
    .describe("Plan-before-encode: returns planned FFmpeg command without writing files."),
});

export type TransformVideoParams = z.infer<typeof transformVideoSchema>;

export interface TransformVideoResult {
  success: boolean;
  outputPath: string;
  transformsApplied: string[];
  encoderUsed: string;
  hardwareAccelerated: boolean;
  commandExecuted: string;
  durationSeconds: number;
  dryRun?: boolean;
  verified?: VerifiedMediaOutput;
}

export async function transformVideo(
  params: TransformVideoParams,
  options?: { signal?: AbortSignal; onProgress?: (p: FfmpegProgress) => void }
): Promise<TransformVideoResult> {
  const {
    inputPath,
    outputPath,
    rotate = "none",
    flip = "none",
    crop,
    deinterlace = false,
    hardwareAcceleration,
    dryRun,
  } = params;

  if (rotate === "none" && flip === "none" && !crop && !deinterlace) {
    throw new Error("Specify at least one transform (rotate, flip, crop, or deinterlace).");
  }

  const input = await ensureFileExists(inputPath);
  const output = await ensureOutputDir(outputPath);

  const probe = await probeMedia(input, { signal: options?.signal });
  if (probe.videoStreams.length === 0) {
    throw new Error(`Cannot transform "${inputPath}": file contains no video streams.`);
  }

  const videoW = probe.videoStreams[0].width;
  const videoH = probe.videoStreams[0].height;
  const hasAudio = probe.audioStreams.length > 0;
  const duration = probe.format.durationSeconds;

  const filters: string[] = [];
  const transformsApplied: string[] = [];

  if (deinterlace) {
    filters.push("yadif=mode=0");
    transformsApplied.push("deinterlace");
  }

  if (crop) {
    const cx = crop.x ?? 0;
    const cy = crop.y ?? 0;
    if (cx >= videoW || cy >= videoH) {
      throw new Error(
        `Crop coordinates (${cx}, ${cy}) are outside video dimensions (${videoW}x${videoH}).`
      );
    }
    const cw = Math.max(2, Math.min(crop.width, videoW - cx));
    const ch = Math.max(2, Math.min(crop.height, videoH - cy));
    filters.push(`crop=${cw}:${ch}:${cx}:${cy}`);
    if (cw % 2 !== 0 || ch % 2 !== 0) {
      filters.push("scale=trunc(iw/2)*2:trunc(ih/2)*2");
    }
    transformsApplied.push(`crop(${cw}x${ch}@${cx},${cy})`);
  }

  if (rotate === "90_cw") {
    filters.push("transpose=1");
    transformsApplied.push("rotate_90_cw");
  } else if (rotate === "90_ccw") {
    filters.push("transpose=2");
    transformsApplied.push("rotate_90_ccw");
  } else if (rotate === "180") {
    filters.push("transpose=1,transpose=1");
    transformsApplied.push("rotate_180");
  }

  if (flip === "horizontal") {
    filters.push("hflip");
    transformsApplied.push("flip_horizontal");
  } else if (flip === "vertical") {
    filters.push("vflip");
    transformsApplied.push("flip_vertical");
  } else if (flip === "both") {
    filters.push("hflip,vflip");
    transformsApplied.push("flip_both");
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
    "-vf", filters.join(","),
    ...enc.args,
    "-pix_fmt", "yuv420p",
  ];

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
      transformsApplied,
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
    transformsApplied,
    encoderUsed: enc.encoder,
    hardwareAccelerated: enc.isHardware,
    commandExecuted: res.command,
    durationSeconds: res.durationSeconds,
    verified,
  };
}
