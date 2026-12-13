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
import { probeMedia } from "./probe.js";
import { detectHwAccel, getVideoEncoderArgs } from "../utils/hwaccel.js";
import { verifyMediaOutput, VerifiedMediaOutput } from "../utils/verification.js";

export const trimSilenceSchema = z.object({
  inputPath: z.string().describe("Path to the source audio or video file."),
  outputPath: z.string().describe("Destination path for the trimmed file (e.g. './recordings/cleaned.mp4')."),
  mode: z
    .enum(["start_end", "all_pauses"])
    .default("start_end")
    .describe("Trim mode: 'start_end' removes silence at the start and end (preserving perfect A/V sync on videos); 'all_pauses' removes silent pauses across audio files. Default: 'start_end'."),
  thresholdDb: z
    .number()
    .min(-60)
    .max(-10)
    .default(-35)
    .describe("Volume threshold in decibels, between -60dB and -10dB. Audio quieter than this is treated as silence. Default: -35."),
  minDurationSeconds: z
    .number()
    .min(0.1)
    .max(10)
    .default(0.5)
    .describe("Minimum silence duration in seconds to trigger a cut. Default: 0.5."),
  paddingSeconds: z
    .number()
    .min(0)
    .max(2)
    .default(0.1)
    .describe("Safety buffer in seconds preserved before/after speech boundaries to prevent clipping word onsets or decays. Default: 0.1."),
});

export type TrimSilenceArgs = z.infer<typeof trimSilenceSchema>;

export async function trimSilence(
  args: TrimSilenceArgs,
  options?: { signal?: AbortSignal; onProgress?: (p: FfmpegProgress) => void }
) {
  const input = await ensureFileExists(args.inputPath);
  const output = await ensureOutputDir(args.outputPath);

  const mode = args.mode ?? "start_end";
  const thresholdDb = args.thresholdDb ?? -35;
  const minDuration = args.minDurationSeconds ?? 0.5;
  const paddingSeconds = args.paddingSeconds ?? 0.1;

  const originalProbe = await probeMedia(input, { signal: options?.signal });
  if (originalProbe.audioStreams.length === 0) {
    throw new Error(`Cannot trim silence: input file '${input}' contains no audio streams.`);
  }

  const isVideo = originalProbe.videoStreams.length > 0;
  const originalDuration = originalProbe.format.durationSeconds;

  if (isVideo && mode === "all_pauses") {
    throw new Error(
      "Trimming internal pauses ('all_pauses') on video files causes severe audio/video desync. For video files, please use mode: 'start_end', or extract the audio track first with extract_audio."
    );
  }

  let commandExecuted = "";
  let durationSeconds = 0;

  if (isVideo && mode === "start_end") {
    // Detect silence intervals using silencedetect filter
    const detectRes = await runCommand(
      "ffmpeg",
      ["-i", input, "-af", `silencedetect=noise=${thresholdDb}dB:d=${minDuration}`, "-f", "null", "-"],
      { signal: options?.signal }
    );

    const log = `${detectRes.stdout}\n${detectRes.stderr}`;
    const silenceEventRegex = /silence_(start|end):\s*([0-9.]+)/g;

    interface SilenceInterval {
      start: number;
      end?: number;
    }

    const intervals: SilenceInterval[] = [];
    let match: RegExpExecArray | null;
    while ((match = silenceEventRegex.exec(log)) !== null) {
      const eventType = match[1];
      const timestamp = parseFloat(match[2]);
      if (isNaN(timestamp)) continue;

      if (eventType === "start") {
        intervals.push({ start: timestamp });
      } else if (intervals.length > 0 && intervals[intervals.length - 1].end === undefined) {
        intervals[intervals.length - 1].end = timestamp;
      }
    }

    let startTime = 0;
    let endTime = originalDuration;

    // Trim leading silence if the first silent interval begins near t=0 (preserve padding buffer)
    if (intervals.length > 0 && intervals[0].start < 0.2 && intervals[0].end !== undefined) {
      const paddedStart = Math.max(0, intervals[0].end - paddingSeconds);
      startTime = Math.min(Math.max(0, originalDuration - 0.1), paddedStart);
    }

    // Trim trailing silence only if the last silent interval extends to (or remains open at) EOF
    if (intervals.length > 0) {
      const lastInterval = intervals[intervals.length - 1];
      const reachesEnd =
        lastInterval.end === undefined || originalDuration - lastInterval.end <= 0.15;
      if (reachesEnd && lastInterval.start > startTime) {
        endTime = Math.min(originalDuration, lastInterval.start + paddingSeconds);
      }
    }

    // Guard against completely silent clips collapsing to zero duration
    if (endTime - startTime < 0.05) {
      startTime = 0;
      endTime = originalDuration;
    }

    const hwInfo = await detectHwAccel();
    const enc = getVideoEncoderArgs(hwInfo, {
      useHardware: hwInfo.isAvailable,
      bitrate: "4M",
      crf: 22,
      preset: "fast",
    });
    const ffmpegArgs: string[] = ["-ss", startTime.toFixed(3), "-i", input];

    if (endTime < originalDuration) {
      ffmpegArgs.push("-t", Math.max(0.05, endTime - startTime).toFixed(3));
    }

    ffmpegArgs.push(...enc.args, "-c:a", "aac", "-b:a", "192k", "-pix_fmt", "yuv420p");
    if (isMp4OrMovPath(output)) {
      ffmpegArgs.push("-movflags", "+faststart");
    }
    ffmpegArgs.push("-y", output);

    const res = await runFfmpeg(ffmpegArgs, {
      signal: options?.signal,
      onProgress: options?.onProgress,
      expectedDurationSeconds: Math.max(0.1, endTime - startTime),
    });
    commandExecuted = res.command;
    durationSeconds = res.durationSeconds;
  } else {
    // Audio file or fallback
    let audioFilter = "";
    if (mode === "start_end") {
      audioFilter = `silenceremove=start_periods=1:start_duration=${minDuration}:start_threshold=${thresholdDb}dB:detection=peak,areverse,silenceremove=start_periods=1:start_duration=${minDuration}:start_threshold=${thresholdDb}dB:detection=peak,areverse`;
    } else {
      audioFilter = `silenceremove=stop_periods=-1:stop_duration=${minDuration}:stop_threshold=${thresholdDb}dB`;
    }

    const ffmpegArgs: string[] = [
      "-i", input,
      "-af", audioFilter,
      ...getAudioCodecArgsForPath(output),
      "-y", output,
    ];

    const res = await runFfmpeg(ffmpegArgs, {
      signal: options?.signal,
      onProgress: options?.onProgress,
      expectedDurationSeconds: originalDuration,
    });
    commandExecuted = res.command;
    durationSeconds = res.durationSeconds;
  }

  let verified: VerifiedMediaOutput | undefined;
  let timeSaved = 0;
  let newDuration = originalDuration;
  try {
    verified = await verifyMediaOutput(output, { signal: options?.signal });
    newDuration = verified.durationSeconds;
    timeSaved = Number(Math.max(0, originalDuration - newDuration).toFixed(2));
  } catch {
    // Optional
  }

  return {
    success: true,
    outputPath: output,
    mode,
    originalDurationSeconds: originalDuration,
    newDurationSeconds: newDuration,
    timeSavedSeconds: timeSaved,
    thresholdDb,
    paddingSeconds,
    commandExecuted,
    durationSeconds,
    verified,
  };
}
