#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

import { probeMedia, probeMediaSchema } from "./tools/probe.js";
import { convertMedia, convertMediaSchema } from "./tools/convert.js";
import { trimMedia, trimMediaSchema } from "./tools/trim.js";
import { extractAudio, extractAudioSchema } from "./tools/audio.js";
import { extractThumbnail, extractThumbnailSchema } from "./tools/thumbnail.js";
import { compressMedia, compressMediaSchema } from "./tools/compress.js";
import { concatMedia, concatMediaSchema } from "./tools/concat.js";
import { generateWaveform, generateWaveformSchema } from "./tools/waveform.js";
import { addSubtitles, addSubtitlesSchema } from "./tools/subtitles.js";
import { changeSpeed, changeSpeedSchema } from "./tools/speed.js";
import { reformatAspectRatio, reformatAspectSchema } from "./tools/reformat.js";
import { trimSilence, trimSilenceSchema } from "./tools/silence.js";
import { createSplitScreen, splitScreenSchema } from "./tools/split.js";
import { burnSubtitles, burnSubtitlesSchema } from "./tools/burn_subtitles.js";
import { extractKeyframes, extractKeyframesSchema } from "./tools/keyframes.js";
import { normalizeAudio, normalizeAudioSchema } from "./tools/normalize.js";
import { addOverlay, addOverlaySchema } from "./tools/overlay.js";
import { muxMedia, muxMediaSchema } from "./tools/mux.js";
import { detectScenes, detectScenesSchema } from "./tools/detect_scenes.js";
import { ffmpegDoctorSchema, runFfmpegDoctor } from "./tools/doctor.js";
import { checkDelivery, checkDeliverySchema } from "./tools/check_delivery.js";
import { redactRegion, redactRegionSchema } from "./tools/redact.js";
import { applyLut, applyLutSchema } from "./tools/lut.js";
import { transformVideo, transformVideoSchema } from "./tools/transform.js";
import { detectHwAccel } from "./utils/hwaccel.js";
import { FfmpegProgress, runCommand } from "./utils/exec.js";
import { VerifiedMediaOutput } from "./utils/verification.js";
import { getPackageVersion } from "./utils/version.js";

// Check if invoked as setup CLI
if (process.argv.includes("setup") || process.argv[2] === "setup") {
  const { runSetupCli } = await import("./cli/setup.js");
  await runSetupCli();
  process.exit(0);
}

const server = new McpServer({
  name: "ffmpeg-mcp-server",
  version: getPackageVersion(),
});

function createProgressCallback(extra: any) {
  return (p: FfmpegProgress) => {
    if (extra._meta?.progressToken !== undefined && typeof extra.sendNotification === "function") {
      extra
        .sendNotification({
          method: "notifications/progress",
          params: {
            progressToken: extra._meta.progressToken,
            progress: p.percent ?? (p.timeSeconds ? Math.round(p.timeSeconds) : 0),
            total: 100,
            message: p.percent
              ? `Processing: ${p.percent}% (speed: ${p.speed || "N/A"})`
              : `Processing media (${p.timeSeconds || 0}s rendered)...`,
          },
        })
        .catch(() => {});
    }
  };
}

function formatVerified(verified?: VerifiedMediaOutput): string {
  if (!verified) return "";
  let text = `\n\nVerified Output:\n- Size: ${verified.fileSizeFormatted} (${verified.fileSizeBytes} bytes)\n- Duration: ${verified.durationSeconds.toFixed(2)}s\n- Format: ${verified.formatName}`;
  if (verified.video) {
    text += `\n- Video: ${verified.video.codec} (${verified.video.resolution} @ ${verified.video.fps} fps)`;
  }
  if (verified.audio) {
    text += `\n- Audio: ${verified.audio.codec} (${verified.audio.sampleRateHz} Hz, ${verified.audio.channels} ch)`;
  }
  return text;
}

// Tool 1: Probe Media
server.tool(
  "media_probe",
  "Inspect audio and video files with ffprobe. Returns container metadata, stream details, codecs, resolution, bitrate, and duration as JSON.",
  probeMediaSchema.shape,
  async ({ inputPath }, extra) => {
    try {
      const result = await probeMedia(inputPath, { signal: extra.signal });
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    } catch (err: any) {
      return {
        isError: true,
        content: [{ type: "text", text: `Error probing media: ${err.message}` }],
      };
    }
  }
);

// Tool 2: Convert Media
server.tool(
  "media_convert",
  "Convert video and audio files between formats. Includes presets for web MP4 (H.264/AAC), WebM (VP9/Opus), animated GIF, Instagram Reels (9:16), and YouTube Shorts (9:16). Supports dryRun plan inspection and verified output probing.",
  convertMediaSchema.shape,
  async (args, extra) => {
    try {
      const onProgress = createProgressCallback(extra);
      const result = await convertMedia(args, { signal: extra.signal, onProgress });
      if (result.dryRun) {
        return {
          content: [
            {
              type: "text",
              text: `[DRY RUN - No file written]\nPlanned Command: ${result.commandExecuted}\nTarget Output: ${result.outputPath}\nEncoder: ${result.encoderUsed} (Hardware Accelerated: ${result.hardwareAccelerated})`,
            },
          ],
        };
      }
      return {
        content: [
          {
            type: "text",
            text: `Successfully converted media:\nOutput: ${result.outputPath}\nEncoder: ${result.encoderUsed} (Hardware Accelerated: ${result.hardwareAccelerated})\nCommand: ${result.commandExecuted}${formatVerified(result.verified)}`,
          },
        ],
      };
    } catch (err: any) {
      return {
        isError: true,
        content: [{ type: "text", text: `Error converting media: ${err.message}` }],
      };
    }
  }
);

// Tool 3: Trim Media
server.tool(
  "trim_media",
  "Cut a segment from a video or audio file. Uses stream copy without re-encoding by default, or re-encodes when accurate cuts are needed. Supports dryRun plan inspection and post-flight verification.",
  trimMediaSchema.shape,
  async (args, extra) => {
    try {
      const onProgress = createProgressCallback(extra);
      const result = await trimMedia(args, { signal: extra.signal, onProgress });
      if (result.dryRun) {
        return {
          content: [
            {
              type: "text",
              text: `[DRY RUN - No file written]\nPlanned Command: ${result.commandExecuted}\nTarget Output: ${result.outputPath}\nPlanned Duration: ${result.durationSeconds}s`,
            },
          ],
        };
      }
      return {
        content: [
          {
            type: "text",
            text: `Successfully trimmed media:\nOutput: ${result.outputPath}\nCommand: ${result.commandExecuted}${formatVerified(result.verified)}`,
          },
        ],
      };
    } catch (err: any) {
      return {
        isError: true,
        content: [{ type: "text", text: `Error trimming media: ${err.message}` }],
      };
    }
  }
);

// Tool 4: Extract Audio
server.tool(
  "extract_audio",
  "Extract an audio track from a video file into a standalone audio file. Supports the 'whisper_wav' preset (16kHz mono WAV) for speech recognition models, plus MP3, AAC, FLAC, and stream copy. Automatically verifies output properties.",
  extractAudioSchema.shape,
  async (args, extra) => {
    try {
      const onProgress = createProgressCallback(extra);
      const result = await extractAudio(args, { signal: extra.signal, onProgress });
      return {
        content: [
          {
            type: "text",
            text: `Successfully extracted audio:\nOutput: ${result.outputPath}\nFormat: ${result.format}\nCommand: ${result.commandExecuted}${formatVerified(result.verified)}`,
          },
        ],
      };
    } catch (err: any) {
      return {
        isError: true,
        content: [{ type: "text", text: `Error extracting audio: ${err.message}` }],
      };
    }
  }
);

// Tool 5: Extract Thumbnail
server.tool(
  "extract_thumbnail",
  "Capture a single still image from a video. Returns the saved image path and inlined base64 image data so vision models can inspect the frame.",
  extractThumbnailSchema.shape,
  async (args, extra) => {
    try {
      const result = await extractThumbnail(args, { signal: extra.signal });
      const content: any[] = [];
      if (result.base64 && result.mimeType) {
        content.push({
          type: "image",
          data: result.base64,
          mimeType: result.mimeType,
        });
      }
      content.push({
        type: "text",
        text: `Successfully extracted thumbnail:\nOutput: ${result.outputPath}\nTimestamp: ${result.timestampUsed}\nCommand: ${result.commandExecuted}`,
      });
      return { content };
    } catch (err: any) {
      return {
        isError: true,
        content: [{ type: "text", text: `Error extracting thumbnail: ${err.message}` }],
      };
    }
  }
);

// Tool 6: Compress Video
server.tool(
  "compress_video",
  "Compress video files to fit upload limits (such as GitHub PRs under 10MB or Discord under 25MB) using target file sizes or CRF quality levels. Supports dryRun and post-flight verification.",
  compressMediaSchema.shape,
  async (args, extra) => {
    try {
      const onProgress = createProgressCallback(extra);
      const result = await compressMedia(args, { signal: extra.signal, onProgress });
      if (result.dryRun) {
        return {
          content: [
            {
              type: "text",
              text: `[DRY RUN - No file written]\nPlanned Command: ${result.commandExecuted}\nTarget Output: ${result.outputPath}\nProjected Size: ${(result.compressedSizeBytes / (1024 * 1024)).toFixed(2)} MB (${result.compressionRatio})`,
            },
          ],
        };
      }
      return {
        content: [
          {
            type: "text",
            text: `Successfully compressed video:\nOutput: ${result.outputPath}\nOriginal Size: ${(result.originalSizeBytes / (1024 * 1024)).toFixed(2)} MB\nCompressed Size: ${(result.compressedSizeBytes / (1024 * 1024)).toFixed(2)} MB (${result.compressionRatio} reduction)\nEncoder: ${result.encoderUsed} (Hardware Accelerated: ${result.hardwareAccelerated})\nCommand: ${result.commandExecuted}${formatVerified(result.verified)}`,
          },
        ],
      };
    } catch (err: any) {
      return {
        isError: true,
        content: [{ type: "text", text: `Error compressing video: ${err.message}` }],
      };
    }
  }
);

// Tool 7: Concat Media
server.tool(
  "concat_media",
  "Join multiple video or audio files in order into a single file. Uses stream copy for matching files or re-encodes when formats differ. Supports dryRun and post-flight verification.",
  concatMediaSchema.shape,
  async (args, extra) => {
    try {
      const onProgress = createProgressCallback(extra);
      const result = await concatMedia(args, { signal: extra.signal, onProgress });
      if (result.dryRun) {
        return {
          content: [
            {
              type: "text",
              text: `[DRY RUN - No file written]\nPlanned Command: ${result.commandExecuted}\nTarget Output: ${result.outputPath}\nTotal Inputs: ${result.totalInputs}\nStrategy: ${result.strategyUsed}`,
            },
          ],
        };
      }
      return {
        content: [
          {
            type: "text",
            text: `Successfully concatenated ${result.totalInputs} clips:\nOutput: ${result.outputPath}\nMode: ${result.mode}\nCommand: ${result.commandExecuted}${formatVerified(result.verified)}`,
          },
        ],
      };
    } catch (err: any) {
      return {
        isError: true,
        content: [{ type: "text", text: `Error concatenating media: ${err.message}` }],
      };
    }
  }
);

// Tool 8: Generate Waveform
server.tool(
  "generate_waveform",
  "Generate a PNG waveform image from an audio or video file. Returns the file path and inlined base64 image data.",
  generateWaveformSchema.shape,
  async (args, extra) => {
    try {
      const result = await generateWaveform(args, { signal: extra.signal });
      const content: any[] = [];
      if (result.base64) {
        content.push({
          type: "image",
          data: result.base64,
          mimeType: "image/png",
        });
      }
      content.push({
        type: "text",
        text: `Successfully generated waveform:\nOutput: ${result.outputPath}\nDimensions: ${result.resolution}\nColor: ${result.color}\nCommand: ${result.commandExecuted}`,
      });
      return { content };
    } catch (err: any) {
      return {
        isError: true,
        content: [{ type: "text", text: `Error generating waveform: ${err.message}` }],
      };
    }
  }
);

// Tool 9: Add Subtitles (Soft Streams)
server.tool(
  "add_subtitles",
  "Embed an SRT or VTT subtitle track into a video container (mov_text for MP4, srt for MKV) without re-encoding the video stream.",
  addSubtitlesSchema.shape,
  async (args, extra) => {
    try {
      const onProgress = createProgressCallback(extra);
      const result = await addSubtitles(args, { signal: extra.signal, onProgress });
      return {
        content: [
          {
            type: "text",
            text: `Successfully added subtitle track:\nOutput: ${result.outputPath}\nSubtitles Source: ${result.subtitlesApplied}\nCodec: ${result.subtitleCodec}\nCommand: ${result.commandExecuted}${formatVerified(result.verified)}`,
          },
        ],
      };
    } catch (err: any) {
      return {
        isError: true,
        content: [{ type: "text", text: `Error adding subtitles: ${err.message}` }],
      };
    }
  }
);

// Tool 10: Change Speed
server.tool(
  "change_speed",
  "Change video and audio playback speed (such as 2x for fast forward or 0.5x for slow motion) with pitch correction.",
  changeSpeedSchema.shape,
  async (args, extra) => {
    try {
      const onProgress = createProgressCallback(extra);
      const result = await changeSpeed(args, { signal: extra.signal, onProgress });
      return {
        content: [
          {
            type: "text",
            text: `Successfully adjusted playback speed:\nOutput: ${result.outputPath}\nMultiplier: ${result.speedMultiplier}x\nCommand: ${result.commandExecuted}${formatVerified(result.verified)}`,
          },
        ],
      };
    } catch (err: any) {
      return {
        isError: true,
        content: [{ type: "text", text: `Error changing speed: ${err.message}` }],
      };
    }
  }
);

// Tool 11: Reformat Aspect Ratio
server.tool(
  "reformat_aspect_ratio",
  "Change video aspect ratio to 9:16 vertical, 1:1 square, or 4:5 portrait. Adds blurred video borders, solid padding, or center crops. Supports dryRun and post-flight verification.",
  reformatAspectSchema.shape,
  async (args, extra) => {
    try {
      const onProgress = createProgressCallback(extra);
      const result = await reformatAspectRatio(args, { signal: extra.signal, onProgress });
      if (result.dryRun) {
        return {
          content: [
            {
              type: "text",
              text: `[DRY RUN - No file written]\nPlanned Command: ${result.commandExecuted}\nTarget Output: ${result.outputPath}\nTarget Ratio: ${result.targetRatio} (${result.targetResolution})\nMode: ${result.mode}`,
            },
          ],
        };
      }
      return {
        content: [
          {
            type: "text",
            text: `Successfully reformatted video aspect ratio:\nOutput: ${result.outputPath}\nTarget Ratio: ${result.targetRatio} (${result.targetResolution})\nMode: ${result.mode}\nEncoder: ${result.encoderUsed} (Hardware Accelerated: ${result.hardwareAccelerated})\nCommand: ${result.commandExecuted}${formatVerified(result.verified)}`,
          },
        ],
      };
    } catch (err: any) {
      return {
        isError: true,
        content: [{ type: "text", text: `Error reformatting aspect ratio: ${err.message}` }],
      };
    }
  }
);

// Tool 12: Trim Silence
server.tool(
  "trim_silence",
  "Detect and remove silent pauses from audio or video files. Preserves video & audio lip-sync in 'start_end' mode. Returns original duration and seconds saved.",
  trimSilenceSchema.shape,
  async (args, extra) => {
    try {
      const onProgress = createProgressCallback(extra);
      const result = await trimSilence(args, { signal: extra.signal, onProgress });
      return {
        content: [
          {
            type: "text",
            text: `Successfully trimmed silence:\nOutput: ${result.outputPath}\nMode: ${result.mode}\nOriginal Duration: ${result.originalDurationSeconds}s\nNew Duration: ${result.newDurationSeconds}s (Saved ${result.timeSavedSeconds}s of dead air)\nCommand: ${result.commandExecuted}${formatVerified(result.verified)}`,
          },
        ],
      };
    } catch (err: any) {
      return {
        isError: true,
        content: [{ type: "text", text: `Error trimming silence: ${err.message}` }],
      };
    }
  }
);

// Tool 13: Create Split Screen
server.tool(
  "create_split_screen",
  "Combine two video files into a split-screen video. Stacks clips vertically (1080x1920 for Reels and TikTok) or places them side-by-side. Supports audio mixing and subtitle embedding.",
  splitScreenSchema.shape,
  async (args, extra) => {
    try {
      const onProgress = createProgressCallback(extra);
      const result = await createSplitScreen(args, { signal: extra.signal, onProgress });
      return {
        content: [
          {
            type: "text",
            text: `Successfully created split-screen video:\nOutput: ${result.outputPath}\nLayout: ${result.layout} (${result.resolution})\nAudio Source: ${result.audioSource}\nSubtitles: ${result.subtitlesEmbedded}\nEncoder: ${result.encoderUsed} (Hardware Accelerated: ${result.hardwareAccelerated})\nCommand: ${result.commandExecuted}${formatVerified(result.verified)}`,
          },
        ],
      };
    } catch (err: any) {
      return {
        isError: true,
        content: [{ type: "text", text: `Error creating split screen: ${err.message}` }],
      };
    }
  }
);

// Tool 14: Burn Subtitles (Hardcoded)
server.tool(
  "burn_subtitles",
  "Hardcode/burn subtitles directly into video frames with customizable font size, colors, and positioning. Unlike soft subtitles, burned subtitles render on all platforms including TikTok, Instagram Reels, and YouTube Shorts.",
  burnSubtitlesSchema.shape,
  async (args, extra) => {
    try {
      const onProgress = createProgressCallback(extra);
      const result = await burnSubtitles(args, { signal: extra.signal, onProgress });
      return {
        content: [
          {
            type: "text",
            text: `Successfully burned subtitles into video:\nOutput: ${result.outputPath}\nSubtitles: ${result.subtitlesBurned}\nFont Size: ${result.fontSize}pt (${result.fontColor})\nEncoder: ${result.encoderUsed} (Hardware Accelerated: ${result.hardwareAccelerated})\nCommand: ${result.commandExecuted}${formatVerified(result.verified)}`,
          },
        ],
      };
    } catch (err: any) {
      return {
        isError: true,
        content: [{ type: "text", text: `Error burning subtitles: ${err.message}` }],
      };
    }
  }
);

// Tool 15: Extract Keyframes (Multi-Frame / Contact Sheet)
server.tool(
  "extract_keyframes",
  "Extract multiple representative frames across a video's timeline. In 'montage' mode, merges frames into a single contact-sheet grid image and inlines base64 for vision models to inspect the whole video at once.",
  extractKeyframesSchema.shape,
  async (args, extra) => {
    try {
      const result = await extractKeyframes(args, { signal: extra.signal });
      const content: any[] = [];
      if (result.base64 && result.mimeType) {
        content.push({
          type: "image",
          data: result.base64,
          mimeType: result.mimeType,
        });
      }
      content.push({
        type: "text",
        text: `Successfully extracted ${result.frameCount} keyframes:\nOutput: ${result.outputPath}\nLayout: ${result.layout}${result.gridDimensions ? ` (${result.gridDimensions} grid)` : ""}\nCommand: ${result.commandExecuted}`,
      });
      return { content };
    } catch (err: any) {
      return {
        isError: true,
        content: [{ type: "text", text: `Error extracting keyframes: ${err.message}` }],
      };
    }
  }
);

// Tool 16: Normalize Audio (Loudnorm / EBU R128)
server.tool(
  "normalize_audio",
  "Normalize audio loudness using the broadcast standard EBU R128 (loudnorm). Supports -16 LUFS (podcasts/Reels), -14 LUFS (YouTube), and optional voice clarity enhancement (80Hz high-pass to remove mic rumble). Works on audio or video files with post-flight verification.",
  normalizeAudioSchema.shape,
  async (args, extra) => {
    try {
      const onProgress = createProgressCallback(extra);
      const result = await normalizeAudio(args, { signal: extra.signal, onProgress });
      if (result.measureOnly && result.measured) {
        return {
          content: [
            {
              type: "text",
              text: `EBU R128 Loudness Measurement:\n- Integrated: ${result.measured.integratedLufs} LUFS\n- True Peak: ${result.measured.truePeakDb} dBTP\n- LRA: ${result.measured.loudnessRange} LU\n- Threshold: ${result.measured.thresholdDb} LUFS\n- Target Offset: ${result.measured.targetOffsetDb} dB\nCommand: ${result.commandExecuted}`,
            },
          ],
        };
      }
      return {
        content: [
          {
            type: "text",
            text: `Successfully normalized audio loudness:\nOutput: ${result.outputPath}\nTarget LUFS: ${result.targetLufs} LUFS (Peak: ${result.targetPeakDb} dBTP)\nTwo-Pass: ${result.twoPass ? "Yes" : "No"}\nVoice Clarity: ${result.voiceClarityEnabled ? "Enabled" : "Disabled"}\nMedia Type: ${result.isVideo ? "Video (lossless video stream copy)" : "Audio"}\nCommand: ${result.commandExecuted}${formatVerified(result.verified)}`,
          },
        ],
      };
    } catch (err: any) {
      return {
        isError: true,
        content: [{ type: "text", text: `Error normalizing audio: ${err.message}` }],
      };
    }
  }
);

// Tool 17: Add Overlay (Watermark / Branding)
server.tool(
  "add_overlay",
  "Place a watermark image, logo PNG, or branding graphic over a video with customizable position, padding, scaling, and opacity.",
  addOverlaySchema.shape,
  async (args, extra) => {
    try {
      const onProgress = createProgressCallback(extra);
      const result = await addOverlay(args, { signal: extra.signal, onProgress });
      return {
        content: [
          {
            type: "text",
            text: `Successfully added overlay:\nOutput: ${result.outputPath}\nPosition: ${result.position} (padding: ${result.padding}px)\nOpacity: ${result.opacity}\nEncoder: ${result.encoderUsed} (Hardware Accelerated: ${result.hardwareAccelerated})\nCommand: ${result.commandExecuted}${formatVerified(result.verified)}`,
          },
        ],
      };
    } catch (err: any) {
      return {
        isError: true,
        content: [{ type: "text", text: `Error adding overlay: ${err.message}` }],
      };
    }
  }
);

// Tool 18: Mux Media (Replace/Add Audio Tracks)
server.tool(
  "mux_media",
  "Multiplex (mux) an audio track into a video file or combine standalone video and audio streams. Supports replacing audio, mixing, and instantaneous stream copy without re-encoding video.",
  muxMediaSchema.shape,
  async (args, extra) => {
    try {
      const onProgress = createProgressCallback(extra);
      const result = await muxMedia(args, { signal: extra.signal, onProgress });
      return {
        content: [
          {
            type: "text",
            text: `Successfully muxed media:\nOutput: ${result.outputPath}\nMode: ${result.mode}\nEncoder: ${result.encoderUsed}\nCommand: ${result.commandExecuted}${formatVerified(result.verified)}`,
          },
        ],
      };
    } catch (err: any) {
      return {
        isError: true,
        content: [{ type: "text", text: `Error muxing media: ${err.message}` }],
      };
    }
  }
);

// Tool 19: Detect Scenes
server.tool(
  "detect_scenes",
  "Detect video cuts and scene transitions. Returns structured timestamps, scene durations, and cut boundaries as JSON, with optional contact-sheet image preview for vision models.",
  detectScenesSchema.shape,
  async (args, extra) => {
    try {
      const onProgress = createProgressCallback(extra);
      const result = await detectScenes(args, { signal: extra.signal, onProgress });
      const content: any[] = [];
      if (result.base64 && result.mimeType) {
        content.push({
          type: "image",
          data: result.base64,
          mimeType: result.mimeType,
        });
      }
      const scenesList = result.scenes
        .map(
          (s) =>
            `  • Scene ${s.sceneIndex}: ${s.startTimeSeconds}s - ${s.endTimeSeconds}s (${s.durationSeconds}s)`
        )
        .join("\n");
      content.push({
        type: "text",
        text: `Successfully detected ${result.totalScenes} scenes (${result.totalCuts} cuts):\nCut Timestamps: [${result.cutTimestamps.join(", ")}]\n\nScenes:\n${scenesList}${result.contactSheetPath ? `\n\nContact Sheet: ${result.contactSheetPath}` : ""}\nCommand: ${result.commandExecuted}`,
      });
      return { content };
    } catch (err: any) {
      return {
        isError: true,
        content: [{ type: "text", text: `Error detecting scenes: ${err.message}` }],
      };
    }
  }
);

// Tool 20: FFmpeg Doctor & Diagnostics
server.tool(
  "ffmpeg_doctor",
  "Comprehensive diagnostics for FFmpeg environment: detects binary paths, versions, hardware acceleration capabilities, audio/video codecs, and critical filters (libass, loudnorm, silencedetect) with automated health checks and fix recommendations.",
  ffmpegDoctorSchema.shape,
  async (args, extra) => {
    try {
      const report = await runFfmpegDoctor(args, { signal: extra.signal });
      return {
        content: [{ type: "text", text: JSON.stringify(report, null, 2) }],
      };
    } catch (err: any) {
      return {
        isError: true,
        content: [{ type: "text", text: `Error running ffmpeg_doctor: ${err.message}` }],
      };
    }
  }
);

// Tool 21: Check Delivery Compliance
server.tool(
  "check_delivery",
  "Validate a rendered video or audio file against platform delivery specifications (Instagram Reels, YouTube Shorts, TikTok, YouTube, X, LinkedIn, GitHub PR, Discord, Podcast). Returns PASS/WARN/FAIL checks with actionable fix recommendations.",
  checkDeliverySchema.shape,
  async (args, extra) => {
    try {
      const report = await checkDelivery(args, { signal: extra.signal });
      return {
        content: [{ type: "text", text: JSON.stringify(report, null, 2) }],
      };
    } catch (err: any) {
      return {
        isError: true,
        content: [{ type: "text", text: `Error checking delivery: ${err.message}` }],
      };
    }
  }
);

// Tool 22: Redact Region (Blur / Pixelate)
server.tool(
  "redact_region",
  "Blur or pixelate a rectangular region of a video (e.g., to hide API keys, emails, faces, or sensitive UI in screen recordings). Supports dryRun and post-flight verification.",
  redactRegionSchema.shape,
  async (args, extra) => {
    try {
      const onProgress = createProgressCallback(extra);
      const result = await redactRegion(args, { signal: extra.signal, onProgress });
      if (result.dryRun) {
        return {
          content: [
            {
              type: "text",
              text: `[DRY RUN - No file written]\nPlanned Command: ${result.commandExecuted}\nTarget Output: ${result.outputPath}\nRegion: ${result.region.width}x${result.region.height} at (${result.region.x}, ${result.region.y}) [${result.mode}]`,
            },
          ],
        };
      }
      return {
        content: [
          {
            type: "text",
            text: `Successfully redacted region:\nOutput: ${result.outputPath}\nRegion: ${result.region.width}x${result.region.height} at (${result.region.x}, ${result.region.y}) [${result.mode}]\nEncoder: ${result.encoderUsed} (Hardware Accelerated: ${result.hardwareAccelerated})\nCommand: ${result.commandExecuted}${formatVerified(result.verified)}`,
          },
        ],
      };
    } catch (err: any) {
      return {
        isError: true,
        content: [{ type: "text", text: `Error redacting region: ${err.message}` }],
      };
    }
  }
);

// Tool 23: Apply 3D LUT Color Grade
server.tool(
  "apply_lut",
  "Apply a .cube or .3dl 3D LUT color grade to a video with adjustable blend intensity (0.05 to 1.0). Supports dryRun and post-flight verification.",
  applyLutSchema.shape,
  async (args, extra) => {
    try {
      const onProgress = createProgressCallback(extra);
      const result = await applyLut(args, { signal: extra.signal, onProgress });
      if (result.dryRun) {
        return {
          content: [
            {
              type: "text",
              text: `[DRY RUN - No file written]\nPlanned Command: ${result.commandExecuted}\nTarget Output: ${result.outputPath}\nLUT: ${result.lutApplied} (Intensity: ${result.intensity})`,
            },
          ],
        };
      }
      return {
        content: [
          {
            type: "text",
            text: `Successfully applied 3D LUT:\nOutput: ${result.outputPath}\nLUT: ${result.lutApplied} (Intensity: ${result.intensity})\nEncoder: ${result.encoderUsed} (Hardware Accelerated: ${result.hardwareAccelerated})\nCommand: ${result.commandExecuted}${formatVerified(result.verified)}`,
          },
        ],
      };
    } catch (err: any) {
      return {
        isError: true,
        content: [{ type: "text", text: `Error applying LUT: ${err.message}` }],
      };
    }
  }
);

// Tool 24: Transform Video (Rotate / Flip / Crop / Deinterlace)
server.tool(
  "transform_video",
  "Rotate (90_cw, 90_ccw, 180), flip (horizontal/vertical), crop exact pixel rectangles, or deinterlace (yadif) video files. Supports dryRun and post-flight verification.",
  transformVideoSchema.shape,
  async (args, extra) => {
    try {
      const onProgress = createProgressCallback(extra);
      const result = await transformVideo(args, { signal: extra.signal, onProgress });
      if (result.dryRun) {
        return {
          content: [
            {
              type: "text",
              text: `[DRY RUN - No file written]\nPlanned Command: ${result.commandExecuted}\nTarget Output: ${result.outputPath}\nTransforms: ${result.transformsApplied.join(", ")}`,
            },
          ],
        };
      }
      return {
        content: [
          {
            type: "text",
            text: `Successfully transformed video:\nOutput: ${result.outputPath}\nTransforms: ${result.transformsApplied.join(", ")}\nEncoder: ${result.encoderUsed} (Hardware Accelerated: ${result.hardwareAccelerated})\nCommand: ${result.commandExecuted}${formatVerified(result.verified)}`,
          },
        ],
      };
    } catch (err: any) {
      return {
        isError: true,
        content: [{ type: "text", text: `Error transforming video: ${err.message}` }],
      };
    }
  }
);

// Resource 1: Capabilities & Hardware Info
server.registerResource(
  "system_capabilities",
  "media://capabilities",
  {
    title: "FFmpeg System Capabilities",
    description: "Detected FFmpeg version, hardware acceleration devices, and available video encoders.",
    mimeType: "application/json",
  },
  async () => {
    const hwInfo = await detectHwAccel();
    let versionStr = "unknown";
    try {
      const res = await runCommand("ffmpeg", ["-version"]);
      const firstLine = res.stdout.split("\n")[0] || "";
      versionStr = firstLine.replace(/^ffmpeg version\s*/, "").split(" ")[0];
    } catch {}

    const data = {
      ffmpegVersion: versionStr,
      hardwareAcceleration: {
        isAvailable: hwInfo.isAvailable,
        primaryType: hwInfo.hardwareType,
        supportedTypes: hwInfo.availableTypes,
        h264Encoder: hwInfo.h264Encoder,
        hevcEncoder: hwInfo.hevcEncoder,
      },
      availableEncoders: hwInfo.encoders,
      totalToolsActive: 24,
    };

    return {
      contents: [
        {
          uri: "media://capabilities",
          mimeType: "application/json",
          text: JSON.stringify(data, null, 2),
        },
      ],
    };
  }
);

// Resource 2: Social Presets & Standards
server.registerResource(
  "social_presets",
  "media://presets",
  {
    title: "Media Presets and Guidelines",
    description: "Aspect ratio standards, loudness limits, and upload specifications for social media platforms.",
    mimeType: "application/json",
  },
  async () => {
    const presets = {
      aspectRatios: {
        vertical_9_16: { resolution: "1080x1920", platforms: ["TikTok", "Instagram Reels", "YouTube Shorts"] },
        horizontal_16_9: { resolution: "1920x1080", platforms: ["YouTube", "Twitter/X", "Vimeo"] },
        square_1_1: { resolution: "1080x1080", platforms: ["Instagram Post", "LinkedIn"] },
        portrait_4_5: { resolution: "1080x1350", platforms: ["Instagram Feed"] },
      },
      targetSizes: {
        github_pr: { maxMB: 10, recommendedPreset: "github_pr" },
        discord_free: { maxMB: 25, recommendedPreset: "discord" },
        email_attachment: { maxMB: 15, recommendedPreset: "email" },
      },
      audioStandards: {
        podcast_and_shorts: { lufs: -16, peakDb: -1.5 },
        youtube: { lufs: -14, peakDb: -1.0 },
        broadcast_ebu_r128: { lufs: -23, peakDb: -1.0 },
        speech_recognition: { sampleRate: 16000, channels: 1, codec: "pcm_s16le" },
      },
    };

    return {
      contents: [
        {
          uri: "media://presets",
          mimeType: "application/json",
          text: JSON.stringify(presets, null, 2),
        },
      ],
    };
  }
);

// Prompt 1: Social Media Clip Generator
server.registerPrompt(
  "social_clip_generator",
  {
    title: "Generate Viral Social Media Clip",
    description: "Step-by-step workflow for turning landscape footage into a 9:16 vertical short with burned subtitles.",
    argsSchema: {
      inputPath: z.string().describe("Path to the source landscape video"),
      subtitlesPath: z.string().optional().describe("Optional path to subtitles file (.srt)"),
    },
  },
  async ({ inputPath, subtitlesPath }) => {
    return {
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `Please convert this video into a 9:16 vertical reel suitable for TikTok, Instagram Reels, and YouTube Shorts:
Source Video: ${inputPath}
${subtitlesPath ? `Subtitles: ${subtitlesPath}` : "No separate subtitles provided."}

Recommended workflow:
1. Use 'ffmpeg_doctor' to verify system health and libass subtitle filter availability.
2. Use 'media_probe' to check duration and resolution.
3. Use 'reformat_aspect_ratio' with targetRatio: '9:16' and mode: 'blur_background' (supports dryRun: true to preview).
4. Use 'trim_silence' with mode: 'start_end' to eliminate dead air at the beginning and end.
5. If subtitles are available, use 'burn_subtitles' to hardcode visible captions for mobile viewers.
6. Use 'normalize_audio' with targetLufs: -16 to ensure consistent loudness.`,
          },
        },
      ],
    };
  }
);

// Prompt 2: Whisper Transcription Prep
server.registerPrompt(
  "whisper_audio_prep",
  {
    title: "Prepare Media for Whisper Speech Recognition",
    description: "Extract and normalize 16kHz mono audio optimized for Whisper and local STT models.",
    argsSchema: {
      inputPath: z.string().describe("Path to video or audio file"),
    },
  },
  async ({ inputPath }) => {
    return {
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `Extract the audio from '${inputPath}' for speech-to-text processing:
1. Use 'extract_audio' with format: 'whisper_wav' (16kHz mono PCM WAV).
2. If the audio is quiet, use 'normalize_audio' with voiceClarity: true.
3. Pass the resulting WAV to your speech recognition tool.`,
          },
        },
      ],
    };
  }
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("FFmpeg MCP Server running on stdio (24 tools, 2 resources, 2 prompts active)");
}

main().catch((err) => {
  console.error("Fatal error starting FFmpeg MCP server:", err);
  process.exit(1);
});
