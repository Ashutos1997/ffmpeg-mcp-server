import { z } from "zod";
import {
  ensureFileExists,
  ensureOutputDir,
  getAudioCodecArgsForPath,
  isMp4OrMovPath,
  runCommand,
  runFfmpeg,
  FfmpegProgress,
} from "../utils/exec.js";
import { verifyMediaOutput, VerifiedMediaOutput } from "../utils/verification.js";
import { probeMedia } from "./probe.js";

export const normalizeAudioSchema = z.object({
  inputPath: z.string().describe("Path to the source audio or video file."),
  outputPath: z
    .string()
    .optional()
    .describe("Destination path for the normalized media file. Required unless measureOnly is true."),
  targetLufs: z
    .number()
    .min(-30)
    .max(-10)
    .optional()
    .default(-16)
    .describe("Target integrated loudness in LUFS (-16 for podcasts/Reels, -14 for YouTube, -23 for broadcast). Default: -16."),
  targetPeakDb: z
    .number()
    .min(-5)
    .max(0)
    .optional()
    .default(-1.5)
    .describe("Maximum allowed true peak level in dBTP. Default: -1.5."),
  voiceClarity: z
    .boolean()
    .optional()
    .default(false)
    .describe("Apply speech enhancement filters (80Hz high-pass to remove mic rumble and gentle compressor for presence). Default: false."),
  twoPass: z
    .boolean()
    .optional()
    .default(true)
    .describe("Use two-pass EBU R128 loudnorm with measured stats for broadcast-accurate loudness. Default: true."),
  measureOnly: z
    .boolean()
    .optional()
    .default(false)
    .describe("Measure current loudness (LUFS, true peak, LRA) without writing an output file. Default: false."),
});

export type NormalizeAudioParams = z.infer<typeof normalizeAudioSchema>;

export interface LoudnormMeasuredStats {
  integratedLufs: number;
  truePeakDb: number;
  loudnessRange: number;
  thresholdDb: number;
  targetOffsetDb: number;
}

export interface NormalizeAudioResult {
  success: boolean;
  outputPath?: string;
  targetLufs: number;
  targetPeakDb: number;
  voiceClarityEnabled: boolean;
  twoPass: boolean;
  measureOnly: boolean;
  isVideo: boolean;
  measured?: LoudnormMeasuredStats;
  commandExecuted: string;
  durationSeconds: number;
  verified?: VerifiedMediaOutput;
}

interface RawLoudnormJson {
  input_i: string;
  input_tp: string;
  input_lra: string;
  input_thresh: string;
  target_offset: string;
}

function parseLoudnormJson(stderr: string): RawLoudnormJson | null {
  const match = stderr.match(/\{[\s\S]*?"input_i"[\s\S]*?\}/);
  if (!match) return null;
  try {
    const parsed = JSON.parse(match[0]);
    if (
      typeof parsed.input_i === "string" &&
      typeof parsed.input_tp === "string" &&
      typeof parsed.input_lra === "string" &&
      typeof parsed.input_thresh === "string" &&
      typeof parsed.target_offset === "string"
    ) {
      return parsed;
    }
  } catch {}
  return null;
}

export async function normalizeAudio(
  params: NormalizeAudioParams,
  options?: { signal?: AbortSignal; onProgress?: (p: FfmpegProgress) => void }
): Promise<NormalizeAudioResult> {
  const {
    inputPath,
    outputPath,
    targetLufs = -16,
    targetPeakDb = -1.5,
    voiceClarity = false,
    twoPass = true,
    measureOnly = false,
  } = params;

  const input = await ensureFileExists(inputPath);
  if (!measureOnly && !outputPath) {
    throw new Error("outputPath is required unless measureOnly is true.");
  }
  const output = outputPath ? await ensureOutputDir(outputPath) : undefined;

  const probe = await probeMedia(input, { signal: options?.signal });
  if (probe.audioStreams.length === 0) {
    throw new Error(`Cannot normalize audio: input file '${input}' contains no audio streams.`);
  }

  const isVideo = probe.videoStreams.length > 0;
  const duration = probe.format.durationSeconds;
  const clarityPrefix = voiceClarity
    ? "highpass=f=80,acompressor=threshold=-21dB:ratio=3:attack=15:release=100,"
    : "";

  let rawStats: RawLoudnormJson | null = null;
  let measured: LoudnormMeasuredStats | undefined;
  let measureCmd = "";

  if (measureOnly || twoPass) {
    const pass1Args = [
      "-i", input,
      "-vn",
      "-af", `${clarityPrefix}loudnorm=I=${targetLufs}:TP=${targetPeakDb}:LRA=11:print_format=json`,
      "-f", "null",
      "-",
    ];
    measureCmd = `ffmpeg ${pass1Args.join(" ")}`;
    const pass1Res = await runCommand("ffmpeg", pass1Args, { signal: options?.signal });
    rawStats = parseLoudnormJson(`${pass1Res.stdout}\n${pass1Res.stderr}`);
    if (rawStats) {
      measured = {
        integratedLufs: Number(rawStats.input_i),
        truePeakDb: Number(rawStats.input_tp),
        loudnessRange: Number(rawStats.input_lra),
        thresholdDb: Number(rawStats.input_thresh),
        targetOffsetDb: Number(rawStats.target_offset),
      };
    }
  }

  if (measureOnly) {
    if (!measured) {
      throw new Error(`Failed to parse EBU R128 loudness measurements from FFmpeg output for '${inputPath}'.`);
    }
    return {
      success: true,
      targetLufs,
      targetPeakDb,
      voiceClarityEnabled: voiceClarity,
      twoPass: false,
      measureOnly: true,
      isVideo,
      measured,
      commandExecuted: measureCmd,
      durationSeconds: duration,
    };
  }

  const loudnormFilter =
    twoPass && rawStats
      ? `loudnorm=I=${targetLufs}:TP=${targetPeakDb}:LRA=11:measured_I=${rawStats.input_i}:measured_TP=${rawStats.input_tp}:measured_LRA=${rawStats.input_lra}:measured_thresh=${rawStats.input_thresh}:offset=${rawStats.target_offset}:linear=true`
      : `loudnorm=I=${targetLufs}:TP=${targetPeakDb}:LRA=11`;

  const audioFilter = `${clarityPrefix}${loudnormFilter}`;
  const args: string[] = ["-i", input, "-af", audioFilter];

  if (isVideo) {
    args.push("-c:v", "copy", ...getAudioCodecArgsForPath(output!));
    if (isMp4OrMovPath(output!)) {
      args.push("-movflags", "+faststart");
    }
  } else {
    args.push(...getAudioCodecArgsForPath(output!));
  }

  args.push("-y", output!);

  const res = await runFfmpeg(args, {
    signal: options?.signal,
    onProgress: options?.onProgress,
    expectedDurationSeconds: duration,
  });

  const verified = await verifyMediaOutput(output!, { signal: options?.signal });

  return {
    success: true,
    outputPath: output,
    targetLufs,
    targetPeakDb,
    voiceClarityEnabled: voiceClarity,
    twoPass: Boolean(twoPass && rawStats),
    measureOnly: false,
    isVideo,
    measured,
    commandExecuted: res.command,
    durationSeconds: res.durationSeconds,
    verified,
  };
}
