import { z } from "zod";
import {
  runFfmpeg,
  ensureFileExists,
  ensureOutputDir,
  isMp4OrMovPath,
  FfmpegProgress,
} from "../utils/exec.js";
import { verifyMediaOutput } from "../utils/verification.js";
import { probeMedia } from "./probe.js";

export const addSubtitlesSchema = z.object({
  videoPath: z.string().describe("Path to the source video file"),
  subtitlesPath: z.string().describe("Path to subtitle file (.srt or .vtt)"),
  outputPath: z.string().describe("Target output video path (.mp4, .mkv, or .mov)"),
  language: z
    .string()
    .regex(/^[a-zA-Z]{2,4}$/, "Must be an ISO 2-4 letter language code (e.g. 'eng')")
    .optional()
    .default("eng")
    .describe("ISO 639-2 three-letter language code (e.g. 'eng', 'spa', 'fra', 'deu')"),
  title: z
    .string()
    .max(100)
    .optional()
    .default("English")
    .describe("Subtitle track label displayed in video players"),
});

export type AddSubtitlesParams = z.infer<typeof addSubtitlesSchema>;

export async function addSubtitles(
  params: AddSubtitlesParams,
  options?: { signal?: AbortSignal; onProgress?: (p: FfmpegProgress) => void }
) {
  const { videoPath, subtitlesPath, outputPath, language = "eng", title = "English" } = params;

  const video = await ensureFileExists(videoPath);
  const subs = await ensureFileExists(subtitlesPath);
  const output = await ensureOutputDir(outputPath);

  const probe = await probeMedia(video, { signal: options?.signal });
  if (probe.videoStreams.length === 0) {
    throw new Error(`Cannot add subtitles to "${videoPath}": file contains no video streams.`);
  }

  const lowerOut = output.toLowerCase();
  const isMp4 = isMp4OrMovPath(output);
  const subtitleCodec = isMp4 ? "mov_text" : lowerOut.endsWith(".webm") ? "webvtt" : "srt";

  const args: string[] = [
    "-i", video,
    "-i", subs,
    "-map", "0:v?",
    "-map", "0:a?",
    "-map", "1:s:0",
    "-c:v", "copy",
    "-c:a", "copy",
    "-c:s", subtitleCodec,
    "-metadata:s:s:0", `language=${language}`,
    "-metadata:s:s:0", `title=${title}`,
  ];
  if (isMp4) {
    args.push("-movflags", "+faststart");
  }
  args.push("-y", output);

  const result = await runFfmpeg(args, {
    signal: options?.signal,
    onProgress: options?.onProgress,
    expectedDurationSeconds: probe.format.durationSeconds || undefined,
  });

  const verified = await verifyMediaOutput(output, { signal: options?.signal });

  return {
    success: true,
    outputPath: output,
    subtitlesApplied: subs,
    subtitleCodec,
    commandExecuted: result.command,
    durationSeconds: result.durationSeconds,
    verified,
  };
}
