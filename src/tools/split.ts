import { z } from "zod";
import {
  ensureFileExists,
  ensureOutputDir,
  isMp4OrMovPath,
  parseSafeFps,
  runFfmpeg,
  FfmpegProgress,
} from "../utils/exec.js";
import { detectHwAccel, getVideoEncoderArgs } from "../utils/hwaccel.js";
import { verifyMediaOutput } from "../utils/verification.js";
import { probeMedia } from "./probe.js";

export const splitScreenSchema = z.object({
  firstVideoPath: z.string().describe("Path to the top video (vertical layout) or left video (horizontal layout)."),
  secondVideoPath: z.string().describe("Path to the bottom video (vertical layout) or right video (horizontal layout)."),
  outputPath: z.string().describe("Destination path for the split-screen output file (e.g. './reel.mp4')."),
  layout: z
    .enum(["vertical_9_16", "horizontal_16_9", "square_1_1"])
    .default("vertical_9_16")
    .describe("Split layout: 'vertical_9_16' (1080x1920 stacked top/bottom for Reels and TikTok), 'horizontal_16_9' (1920x1080 side-by-side), or 'square_1_1' (1080x1080 stacked). Default: 'vertical_9_16'."),
  audioSource: z
    .enum(["mix", "first", "second", "mute"])
    .default("mix")
    .describe("Audio track selection: 'mix' (blends audio from both videos), 'first' (uses only top/left audio), 'second' (uses only bottom/right audio), or 'mute'. Default: 'mix'."),
  subtitlesPath: z
    .string()
    .optional()
    .describe("Optional path to an .srt or .vtt subtitle file to embed into the output video."),
  hardwareAcceleration: z
    .boolean()
    .optional()
    .describe("Use hardware-accelerated video encoding (VideoToolbox, NVENC, QSV, etc.) when available. Default: true."),
});

export type SplitScreenParams = z.infer<typeof splitScreenSchema>;

export async function createSplitScreen(
  params: SplitScreenParams,
  options?: { signal?: AbortSignal; onProgress?: (p: FfmpegProgress) => void }
) {
  const {
    firstVideoPath,
    secondVideoPath,
    outputPath,
    layout = "vertical_9_16",
    audioSource = "mix",
    subtitlesPath,
    hardwareAcceleration = true,
  } = params;

  const firstInput = await ensureFileExists(firstVideoPath);
  const secondInput = await ensureFileExists(secondVideoPath);
  const output = await ensureOutputDir(outputPath);

  let subInput: string | undefined;
  if (subtitlesPath) {
    subInput = await ensureFileExists(subtitlesPath);
  }

  const [firstProbe, secondProbe] = await Promise.all([
    probeMedia(firstInput, { signal: options?.signal }),
    probeMedia(secondInput, { signal: options?.signal }),
  ]);

  if (firstProbe.videoStreams.length === 0) {
    throw new Error(`Cannot create split screen: first input "${firstVideoPath}" contains no video streams.`);
  }
  if (secondProbe.videoStreams.length === 0) {
    throw new Error(`Cannot create split screen: second input "${secondVideoPath}" contains no video streams.`);
  }

  const firstHasAudio = firstProbe.audioStreams.length > 0;
  const secondHasAudio = secondProbe.audioStreams.length > 0;
  const estimatedDuration = Math.max(firstProbe.format.durationSeconds, secondProbe.format.durationSeconds);

  const hwInfo = await detectHwAccel();
  const useHw = hardwareAcceleration && hwInfo.isAvailable;
  const enc = getVideoEncoderArgs(hwInfo, {
    useHardware: useHw,
    bitrate: "4M",
    crf: 22,
    preset: "fast",
  });

  // Normalize tile framerates to prevent vstack/hstack drift on mixed or VFR inputs
  const targetFps = parseSafeFps(firstProbe.videoStreams[0].fps);

  const layoutDims: Record<string, { tileW: number; tileH: number; total: string; stack: string }> = {
    vertical_9_16: { tileW: 1080, tileH: 960, total: "1080x1920", stack: "vstack=inputs=2" },
    horizontal_16_9: { tileW: 960, tileH: 1080, total: "1920x1080", stack: "hstack=inputs=2" },
    square_1_1: { tileW: 1080, tileH: 540, total: "1080x1080", stack: "vstack=inputs=2" },
  };
  const cfg = layoutDims[layout] || layoutDims.vertical_9_16;
  const totalResolution = cfg.total;
  let filter = `[0:v]scale=${cfg.tileW}:${cfg.tileH}:force_original_aspect_ratio=increase,crop=${cfg.tileW}:${cfg.tileH},setsar=1,fps=${targetFps}[v0];[1:v]scale=${cfg.tileW}:${cfg.tileH}:force_original_aspect_ratio=increase,crop=${cfg.tileW}:${cfg.tileH},setsar=1,fps=${targetFps}[v1];[v0][v1]${cfg.stack}[outv]`;

  const args: string[] = ["-i", firstInput, "-i", secondInput];

  let hasSubtitles = false;
  if (subInput) {
    args.push("-i", subInput);
    hasSubtitles = true;
  }

  // Audio filter handling
  let audioMapped = false;
  if (audioSource === "mix" && firstHasAudio && secondHasAudio) {
    filter += ";[0:a][1:a]amix=inputs=2:duration=longest:dropout_transition=2[outa]";
    args.push("-filter_complex", filter, "-map", "[outv]", "-map", "[outa]");
    audioMapped = true;
  } else {
    args.push("-filter_complex", filter, "-map", "[outv]");

    if (audioSource === "first" && firstHasAudio) {
      args.push("-map", "0:a:0");
      audioMapped = true;
    } else if (audioSource === "second" && secondHasAudio) {
      args.push("-map", "1:a:0");
      audioMapped = true;
    } else if (audioSource === "mix") {
      if (firstHasAudio) {
        args.push("-map", "0:a:0");
        audioMapped = true;
      } else if (secondHasAudio) {
        args.push("-map", "1:a:0");
        audioMapped = true;
      }
    }
  }

  if (hasSubtitles) {
    args.push("-map", "2:s");
    const isMp4 = isMp4OrMovPath(output);
    const subCodec = isMp4 ? "mov_text" : output.toLowerCase().endsWith(".webm") ? "webvtt" : "srt";
    args.push("-c:s", subCodec);
  }

  args.push(...enc.args, "-pix_fmt", "yuv420p");

  if (audioMapped) {
    args.push("-c:a", "aac", "-b:a", "192k");
  }

  if (isMp4OrMovPath(output)) {
    args.push("-movflags", "+faststart");
  }
  args.push("-y", output);

  const res = await runFfmpeg(args, {
    signal: options?.signal,
    onProgress: options?.onProgress,
    expectedDurationSeconds: estimatedDuration,
  });

  const verified = await verifyMediaOutput(output, { signal: options?.signal });

  return {
    success: true,
    outputPath: output,
    layout,
    resolution: totalResolution,
    audioSource,
    subtitlesEmbedded: hasSubtitles,
    encoderUsed: enc.encoder,
    hardwareAccelerated: enc.isHardware,
    commandExecuted: res.command,
    durationSeconds: res.durationSeconds,
    verified,
  };
}
