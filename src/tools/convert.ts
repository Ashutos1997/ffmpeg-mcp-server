import { z } from "zod";
import { ensureFileExists, ensureOutputDir, runFfmpeg, FfmpegProgress } from "../utils/exec.js";
import { detectHwAccel, getVideoEncoderArgs } from "../utils/hwaccel.js";
import { verifyMediaOutput, VerifiedMediaOutput } from "../utils/verification.js";
import { probeMedia } from "./probe.js";

export const convertMediaSchema = z.object({
  inputPath: z.string().describe("Path to the source media file to convert"),
  outputPath: z.string().describe("Destination path for the converted file (e.g. ./output.mp4, ./output.webm, ./animation.gif)"),
  preset: z
    .enum(["web_mp4", "webm", "gif", "instagram_reel", "youtube_shorts", "auto"])
    .optional()
    .describe("Encoding preset: 'web_mp4' for browser playback, 'webm' for WebM video, 'gif' for animated GIF, 'instagram_reel' (9:16 vertical 30fps), 'youtube_shorts' (9:16 vertical 60fps), or 'auto'. Default: 'auto'."),
  crf: z
    .number()
    .min(0)
    .max(51)
    .optional()
    .describe("Quality factor from 0 to 51. Lower numbers mean higher quality. Default: 23 for MP4, 30 for WebM."),
  resolution: z
    .string()
    .regex(/^\d{2,5}x\d{2,5}$/, "Resolution must be formatted as 'WIDTHxHEIGHT' (e.g. '1920x1080')")
    .optional()
    .describe("Target size formatted as 'WIDTHxHEIGHT', such as '1920x1080' or '1280x720'"),
  fps: z
    .number()
    .positive()
    .optional()
    .describe("Target frame rate in frames per second, such as 30, 60, or 15"),
  hardwareAcceleration: z
    .boolean()
    .optional()
    .describe("Use hardware-accelerated video encoding (VideoToolbox, NVENC, QSV, etc.) when available. Default: true."),
  dryRun: z
    .boolean()
    .optional()
    .describe("Plan-before-encode: returns planned FFmpeg command, parameters, and target output without writing files."),
});

export type ConvertMediaParams = z.infer<typeof convertMediaSchema>;

export interface ConvertMediaResult {
  outputPath: string;
  commandExecuted: string;
  hardwareAccelerated: boolean;
  encoderUsed: string;
  durationSeconds: number;
  dryRun?: boolean;
  verified?: VerifiedMediaOutput;
}

export async function convertMedia(
  params: ConvertMediaParams,
  options?: { signal?: AbortSignal; onProgress?: (p: FfmpegProgress) => void }
): Promise<ConvertMediaResult> {
  const input = await ensureFileExists(params.inputPath);
  const output = await ensureOutputDir(params.outputPath);

  let inputDuration: number | undefined;
  try {
    const probe = await probeMedia(input, { signal: options?.signal });
    inputDuration = probe.format.durationSeconds;
  } catch {}

  const hwInfo = await detectHwAccel();
  // Explicit CRF requests software rate control unless hardwareAcceleration was explicitly forced
  const useHw =
    params.crf !== undefined && params.hardwareAcceleration !== true
      ? false
      : (params.hardwareAcceleration ?? hwInfo.isAvailable);

  const preset = params.preset || "auto";
  const args: string[] = ["-i", input];
  let isHwUsed = false;
  let encoderUsed = "auto";

  if (preset === "gif") {
    encoderUsed = "gif (palettegen/paletteuse)";
    const scale = params.resolution
      ? `scale=${params.resolution.replace("x", ":")}:flags=lanczos`
      : "scale=iw:ih:flags=lanczos";
    const fps = params.fps ? `fps=${params.fps},` : "fps=15,";
    const filter = `${fps}${scale},split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse`;

    args.push("-vf", filter);
  } else if (preset === "instagram_reel" || preset === "youtube_shorts") {
    const isShorts = preset === "youtube_shorts";
    const enc = getVideoEncoderArgs(hwInfo, {
      useHardware: useHw,
      bitrate: isShorts ? "6M" : "4M",
      crf: params.crf ?? (isShorts ? 21 : 22),
      preset: "medium",
    });
    encoderUsed = enc.encoder;
    isHwUsed = enc.isHardware;
    args.push(...enc.args);

    const filter = "scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2:color=black";
    args.push("-vf", filter, "-r", String(params.fps ?? (isShorts ? 60 : 30)));
    args.push("-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart");
  } else if (preset === "web_mp4" || (preset === "auto" && output.toLowerCase().endsWith(".mp4"))) {
    const enc = getVideoEncoderArgs(hwInfo, {
      useHardware: useHw,
      bitrate: "4M",
      crf: params.crf ?? 23,
      preset: "medium",
    });
    encoderUsed = enc.encoder;
    isHwUsed = enc.isHardware;
    args.push(...enc.args);
    args.push("-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart");

    if (params.resolution) {
      args.push("-vf", `scale=${params.resolution.replace("x", ":")}`);
    }
    if (params.fps) {
      args.push("-r", String(params.fps));
    }
  } else if (preset === "webm" || (preset === "auto" && output.toLowerCase().endsWith(".webm"))) {
    encoderUsed = "libvpx-vp9";
    args.push(
      "-c:v", "libvpx-vp9",
      "-crf", String(params.crf ?? 30),
      "-b:v", "0",
      "-row-mt", "1",
      "-deadline", "good",
      "-cpu-used", "2",
      "-c:a", "libopus",
      "-b:a", "128k"
    );

    if (params.resolution) {
      args.push("-vf", `scale=${params.resolution.replace("x", ":")}`);
    }
    if (params.fps) {
      args.push("-r", String(params.fps));
    }
  } else {
    encoderUsed = "copy/default";
    if (params.crf !== undefined) {
      args.push("-crf", String(params.crf));
    }
    if (params.resolution) {
      args.push("-vf", `scale=${params.resolution.replace("x", ":")}`);
    }
    if (params.fps) {
      args.push("-r", String(params.fps));
    }
  }

  args.push("-y", output);

  if (params.dryRun) {
    return {
      outputPath: output,
      commandExecuted: `ffmpeg ${args.join(" ")}`,
      hardwareAccelerated: isHwUsed,
      encoderUsed,
      durationSeconds: 0,
      dryRun: true,
    };
  }

  const res = await runFfmpeg(args, {
    signal: options?.signal,
    onProgress: options?.onProgress,
    expectedDurationSeconds: inputDuration,
  });

  const verified = await verifyMediaOutput(output, { signal: options?.signal });

  return {
    outputPath: output,
    commandExecuted: res.command,
    hardwareAccelerated: isHwUsed,
    encoderUsed,
    durationSeconds: res.durationSeconds,
    verified,
  };
}
