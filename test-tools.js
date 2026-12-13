import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { probeMedia } from "./dist/tools/probe.js";
import { convertMedia } from "./dist/tools/convert.js";
import { trimMedia } from "./dist/tools/trim.js";
import { extractAudio } from "./dist/tools/audio.js";
import { extractThumbnail } from "./dist/tools/thumbnail.js";
import { compressMedia } from "./dist/tools/compress.js";
import { concatMedia } from "./dist/tools/concat.js";
import { generateWaveform } from "./dist/tools/waveform.js";
import { addSubtitles } from "./dist/tools/subtitles.js";
import { changeSpeed } from "./dist/tools/speed.js";
import { reformatAspectRatio } from "./dist/tools/reformat.js";
import { trimSilence } from "./dist/tools/silence.js";
import { createSplitScreen } from "./dist/tools/split.js";
import { burnSubtitles } from "./dist/tools/burn_subtitles.js";
import { extractKeyframes } from "./dist/tools/keyframes.js";
import { normalizeAudio } from "./dist/tools/normalize.js";
import { addOverlay } from "./dist/tools/overlay.js";
import { muxMedia } from "./dist/tools/mux.js";
import { detectScenes } from "./dist/tools/detect_scenes.js";
import { runFfmpegDoctor } from "./dist/tools/doctor.js";
import { checkDelivery } from "./dist/tools/check_delivery.js";
import { redactRegion } from "./dist/tools/redact.js";
import { applyLut } from "./dist/tools/lut.js";
import { transformVideo } from "./dist/tools/transform.js";
import { runSetupCli } from "./dist/cli/setup.js";
import { detectHwAccel } from "./dist/utils/hwaccel.js";
import { escapeFilterPath, getImageMimeType } from "./dist/utils/exec.js";
import { getPackageVersion } from "./dist/utils/version.js";

const execAsync = promisify(execFile);

const testFiles = [
  "./test_input.mp4",
  "./test_input2.mp4",
  "./test_logo.png",
  "./test_output.webm",
  "./test_output.gif",
  "./test_trimmed.mp4",
  "./test_trimmed_end_time.mp4",
  "./test_audio.wav",
  "./test_thumb.png",
  "./test_compressed.mp4",
  "./test_target_compressed.mp4",
  "./test_concatenated.mp4",
  "./test_reencoded_concat.mp4",
  "./test_auto_concat_mismatch.mp4",
  "./test_waveform.png",
  "./test_subtitled.mp4",
  "./test_pre_subtitled.mp4",
  "./test_old.srt",
  "./test_new.srt",
  "./test_speed.mp4",
  "./test_dummy.srt",
  "./test_reformatted.mp4",
  "./test_silence_cut.mp4",
  "./test_split_screen.mp4",
  "./test_burned_subs.mp4",
  "./test_keyframes_grid.png",
  "./test_normalized.mp4",
  "./test_overlayed.mp4",
  "./test_muxed.mp4",
  "./test_scenes_sheet.png",
  "./test_silent.mp4",
  "./test_trimmed_clamped.mp4",
  "./test_trimmed_audio.wav",
  "./test_speed_audio.wav",
  "./test_thumb_clamped.png",
  "./test_thumb.jpg",
  "./test_speed_silent.mp4",
  "./test_silence_long_tail.mp4",
  "./test_silence_long_tail_cut.mp4",
  "./test_multiscene.mp4",
  "./test_multiscene_sheet.png",
  "./test_cancelled.mp4",
  "./test_norm_2pass.mp4",
  "./test_silence_padded_cut.mp4",
  "./test_redacted.mp4",
  "./test_redacted_pix.mp4",
  "./test_identity.cube",
  "./test_lut.mp4",
  "./test_transformed.mp4",
];

function cleanup() {
  for (const f of testFiles) {
    if (fs.existsSync(f)) {
      try { fs.unlinkSync(f); } catch {}
    }
  }
}

async function runTests() {
  cleanup();

  console.log("=== Checking Cross-Platform Hardware Acceleration ===");
  const hw = await detectHwAccel();
  console.log(`✓ Hardware Available: ${hw.isAvailable} (${hw.hardwareType})`);
  console.log(`✓ H.264 Encoder: ${hw.h264Encoder}, HEVC Encoder: ${hw.hevcEncoder}`);

  console.log("\nGenerating synthetic test assets...");
  await execAsync("ffmpeg", [
    "-f", "lavfi", "-i", "testsrc=duration=3:size=640x360:rate=30",
    "-f", "lavfi", "-i", "sine=frequency=1000:duration=3",
    "-c:v", "libx264", "-c:a", "aac",
    "-pix_fmt", "yuv420p",
    "-y", "./test_input.mp4"
  ]);

  // Create second clip
  await execAsync("ffmpeg", [
    "-f", "lavfi", "-i", "testsrc=duration=2:size=640x360:rate=30",
    "-f", "lavfi", "-i", "sine=frequency=800:duration=2",
    "-c:v", "libx264", "-c:a", "aac",
    "-pix_fmt", "yuv420p",
    "-y", "./test_input2.mp4"
  ]);

  // Create silent video clip for input guard verification
  await execAsync("ffmpeg", [
    "-f", "lavfi", "-i", "testsrc=duration=2:size=320x240:rate=15",
    "-c:v", "libx264",
    "-pix_fmt", "yuv420p",
    "-y", "./test_silent.mp4"
  ]);

  // Create test logo image for watermark overlay
  await execAsync("ffmpeg", [
    "-f", "lavfi", "-i", "color=c=cyan:s=120x60:d=1",
    "-vframes", "1",
    "-y", "./test_logo.png"
  ]);

  // Create dummy SRT for subtitles test
  const dummySrt = "1\n00:00:00,500 --> 00:00:02,500\nHello from FFmpeg MCP Server!\n";
  fs.writeFileSync("./test_dummy.srt", dummySrt, "utf8");

  console.log("=== Testing 1: media_probe ===");
  const probe = await probeMedia("./test_input.mp4");
  console.log("✓ Duration:", probe.format.durationSeconds, "s, Streams:", probe.videoStreams.length, "video,", probe.audioStreams.length, "audio");

  console.log("\n=== Testing 2: media_convert (with Progress Tracking) ===");
  let progressUpdates = 0;
  const conv = await convertMedia(
    {
      inputPath: "./test_input.mp4",
      outputPath: "./test_output.webm",
      preset: "webm",
    },
    {
      onProgress: (p) => {
        progressUpdates++;
      },
    }
  );
  console.log("✓ Converted:", conv.outputPath, "HwAccel:", conv.hardwareAccelerated, "Progress Events:", progressUpdates);
  assert.ok(conv.verified, "conv.verified should exist");
  assert.equal(conv.verified.verified, true);
  assert.ok(conv.verified.fileSizeBytes > 0);
  console.log("✓ Post-Flight Verified:", conv.verified.fileSizeFormatted, conv.verified.formatName);

  // Test Plan-Before-Encode (dryRun)
  const dryConv = await convertMedia({
    inputPath: "./test_input.mp4",
    outputPath: "./test_dry_nonexistent.mp4",
    preset: "instagram_reel",
    dryRun: true,
  });
  assert.equal(dryConv.dryRun, true);
  assert.ok(dryConv.commandExecuted.includes("ffmpeg"));
  assert.ok(!fs.existsSync("./test_dry_nonexistent.mp4"), "Dry run should not create file");
  console.log("✓ Plan-Before-Encode (dryRun): Planned command previewed without file creation");

  console.log("\n=== Testing 3: media_convert (GIF) ===");
  const gif = await convertMedia({
    inputPath: "./test_input.mp4",
    outputPath: "./test_output.gif",
    preset: "gif",
    fps: 10,
  });
  console.log("✓ GIF:", gif.outputPath);

  console.log("\n=== Testing 4: trim_media ===");
  const trim = await trimMedia({
    inputPath: "./test_input.mp4",
    outputPath: "./test_trimmed.mp4",
    startTime: "00:00:01",
    duration: "1",
  });
  console.log("✓ Trimmed:", trim.outputPath);
  assert.ok(trim.verified, "trim.verified should exist");
  assert.equal(trim.verified.verified, true);

  // Test Plan-Before-Encode (dryRun) on trim
  const dryTrim = await trimMedia({
    inputPath: "./test_input.mp4",
    outputPath: "./test_dry_trim.mp4",
    startTime: "0",
    duration: "1",
    dryRun: true,
  });
  assert.equal(dryTrim.dryRun, true);
  assert.ok(!fs.existsSync("./test_dry_trim.mp4"), "Dry run should not create file");
  console.log("✓ Plan-Before-Encode (dryRun) on trim verified");

  const trimWithEndTime = await trimMedia({
    inputPath: "./test_input.mp4",
    outputPath: "./test_trimmed_end_time.mp4",
    startTime: "1",
    endTime: "2",
    accurateReencode: true,
  });
  const trimmedProbe = await probeMedia(trimWithEndTime.outputPath);
  assert.ok(
    Math.abs(trimmedProbe.format.durationSeconds - 1) < 0.15,
    `Expected a 1s trim, got ${trimmedProbe.format.durationSeconds}s`
  );

  // Test Smart Input Guards in trim_media
  await assert.rejects(
    trimMedia({
      inputPath: "./test_input.mp4",
      outputPath: "./test_trimmed_clamped.mp4",
      startTime: "10",
      duration: "1",
    }),
    /startTime .* is greater than or equal to file duration/
  );

  await assert.rejects(
    trimMedia({
      inputPath: "./test_input.mp4",
      outputPath: "./test_trimmed_clamped.mp4",
      startTime: "2",
      endTime: "1",
    }),
    /endTime .* must be later than startTime/
  );

  const trimClamped = await trimMedia({
    inputPath: "./test_input.mp4",
    outputPath: "./test_trimmed_clamped.mp4",
    startTime: "1",
    duration: "10",
  });
  assert.ok(trimClamped.outputPath);
  console.log("✓ Smart Guard: Trim correctly rejects out-of-bounds start times and clamps overrun durations");

  console.log("\n=== Testing 5: extract_audio (Whisper 16kHz WAV) ===");
  const audio = await extractAudio({
    inputPath: "./test_input.mp4",
    outputPath: "./test_audio.wav",
    format: "whisper_wav",
  });
  console.log("✓ Audio:", audio.outputPath, "Format:", audio.format);

  // Test Smart Input Guard: Reject silent inputs with no audio tracks
  await assert.rejects(
    extractAudio({
      inputPath: "./test_silent.mp4",
      outputPath: "./test_audio.wav",
    }),
    /contains no audio streams/
  );
  console.log("✓ Smart Guard: extract_audio rejects inputs with no audio streams");

  console.log("\n=== Testing 6: extract_thumbnail (Multimodal Base64) ===");
  const thumb = await extractThumbnail({
    inputPath: "./test_input.mp4",
    outputPath: "./test_thumb.png",
    timestamp: "midpoint",
  });
  console.log("✓ Thumbnail:", thumb.outputPath, "Base64 Length:", thumb.base64 ? thumb.base64.length : "none");

  // Test Smart Input Guard: Clamps timestamp past EOF and rejects audio-only files
  const thumbPastEof = await extractThumbnail({
    inputPath: "./test_input.mp4",
    outputPath: "./test_thumb_clamped.png",
    timestamp: "100",
  });
  assert.ok(thumbPastEof.outputPath);

  await assert.rejects(
    extractThumbnail({
      inputPath: "./test_audio.wav",
      outputPath: "./test_thumb_clamped.png",
    }),
    /contains no video streams/
  );
  console.log("✓ Smart Guard: extract_thumbnail clamps past-EOF timestamps and rejects video-less files");

  console.log("\n=== Testing 7: compress_video (Target Size / Hardware Accel) ===");
  const comp = await compressMedia({
    inputPath: "./test_input.mp4",
    outputPath: "./test_compressed.mp4",
    preset: "github_pr",
  });
  console.log("✓ Compressed:", comp.outputPath, "Encoder:", comp.encoderUsed, "HwAccel:", comp.hardwareAccelerated);

  await assert.rejects(
    compressMedia({
      inputPath: "./test_input.mp4",
      outputPath: "./test_target_compressed.mp4",
      targetSizeMB: 0.01,
      hardwareAcceleration: false,
    }),
    /too small/
  );
  const targetComp = await compressMedia({
    inputPath: "./test_input.mp4",
    outputPath: "./test_target_compressed.mp4",
    targetSizeMB: 0.2,
    hardwareAcceleration: false,
  });
  assert.ok(targetComp.compressedSizeBytes <= 0.2 * 1024 * 1024);

  console.log("\n=== Testing 8: concat_media ===");
  const concat = await concatMedia({
    inputPaths: ["./test_input.mp4", "./test_input2.mp4"],
    outputPath: "./test_concatenated.mp4",
  });
  assert.strictEqual(concat.strategyUsed, "lossless");
  console.log("✓ Concatenated (auto matching -> lossless):", concat.outputPath, `(${concat.totalInputs} clips)`);

  const reencodedConcat = await concatMedia({
    inputPaths: ["./test_input2.mp4", "./test_output.webm"],
    outputPath: "./test_reencoded_concat.mp4",
    mode: "reencode",
  });
  const reencodedConcatProbe = await probeMedia(reencodedConcat.outputPath);
  assert.ok(
    reencodedConcatProbe.format.durationSeconds >= 4.8,
    `Expected both clips in reencoded concat, got ${reencodedConcatProbe.format.durationSeconds}s`
  );

  const autoMismatchConcat = await concatMedia({
    inputPaths: ["./test_input2.mp4", "./test_output.webm"],
    outputPath: "./test_auto_concat_mismatch.mp4",
  });
  assert.strictEqual(autoMismatchConcat.strategyUsed, "reencode");
  const autoMismatchProbe = await probeMedia(autoMismatchConcat.outputPath);
  assert.ok(
    autoMismatchProbe.format.durationSeconds >= 4.8,
    `Expected both clips in auto mismatched concat, got ${autoMismatchProbe.format.durationSeconds}s`
  );
  console.log("✓ Concatenated (auto mismatched -> reencode):", autoMismatchConcat.outputPath);

  console.log("\n=== Testing 9: generate_waveform (Multimodal Base64) ===");
  const wave = await generateWaveform({
    inputPath: "./test_input.mp4",
    outputPath: "./test_waveform.png",
    color: "0x6366f1",
  });
  console.log("✓ Waveform:", wave.outputPath, wave.resolution, "Base64 Length:", wave.base64 ? wave.base64.length : "none");

  // Test Smart Input Guard: Reject silent inputs with no audio tracks
  await assert.rejects(
    generateWaveform({
      inputPath: "./test_silent.mp4",
      outputPath: "./test_waveform.png",
    }),
    /contains no audio streams/
  );
  console.log("✓ Smart Guard: generate_waveform rejects inputs with no audio streams");

  console.log("\n=== Testing 10: add_subtitles (Soft Track) ===");
  const sub = await addSubtitles({
    videoPath: "./test_input.mp4",
    subtitlesPath: "./test_dummy.srt",
    outputPath: "./test_subtitled.mp4",
    title: "English Subs",
  });
  console.log("✓ Subtitled:", sub.outputPath, `Codec: ${sub.subtitleCodec}`);

  fs.writeFileSync(
    "./test_old.srt",
    "1\n00:00:00,000 --> 00:00:01,000\nOLD_TRACK\n",
    "utf8"
  );
  fs.writeFileSync(
    "./test_new.srt",
    "1\n00:00:00,000 --> 00:00:01,000\nNEW_TRACK\n",
    "utf8"
  );
  await execAsync("ffmpeg", [
    "-i", "./test_input.mp4",
    "-i", "./test_old.srt",
    "-map", "0:v",
    "-map", "0:a",
    "-map", "1:s",
    "-c", "copy",
    "-c:s", "mov_text",
    "-y", "./test_pre_subtitled.mp4",
  ]);
  await addSubtitles({
    videoPath: "./test_pre_subtitled.mp4",
    subtitlesPath: "./test_new.srt",
    outputPath: "./test_subtitled.mp4",
  });
  const { stdout: extractedSubtitle } = await execAsync("ffmpeg", [
    "-i", "./test_subtitled.mp4",
    "-map", "0:s:0",
    "-f", "srt",
    "-",
  ]);
  assert.match(extractedSubtitle, /NEW_TRACK/);

  console.log("\n=== Testing 11: change_speed ===");
  const speed = await changeSpeed({
    inputPath: "./test_input.mp4",
    outputPath: "./test_speed.mp4",
    speed: 2.0,
  });
  console.log("✓ Speed adjusted:", speed.outputPath, `${speed.speedMultiplier}x`);

  // Test Smart Input Guard: Silent video with muteAudio=false succeeds without crashing on missing audio track
  const silentSpeed = await changeSpeed({
    inputPath: "./test_silent.mp4",
    outputPath: "./test_speed_silent.mp4",
    speed: 2.0,
  });
  assert.ok(silentSpeed.outputPath);
  console.log("✓ Smart Guard: change_speed cleanly handles silent videos without failing on audio filters");

  console.log("\n=== Testing 12: reformat_aspect_ratio (9:16 Blurred Reel) ===");
  const reformat = await reformatAspectRatio({
    inputPath: "./test_input.mp4",
    outputPath: "./test_reformatted.mp4",
    targetRatio: "9:16",
    mode: "blur_background",
  });
  console.log("✓ Reformatted:", reformat.outputPath, reformat.targetResolution, "HwAccel:", reformat.hardwareAccelerated);

  console.log("\n=== Testing 13: trim_silence (with A/V Sync Guard) ===");
  const silence = await trimSilence({
    inputPath: "./test_input.mp4",
    outputPath: "./test_silence_cut.mp4",
    mode: "start_end",
  });
  console.log("✓ Silence trimmed:", silence.outputPath);

  console.log("\n=== Testing 14: create_split_screen (Top/Bottom Stack + Subtitles) ===");
  const split = await createSplitScreen({
    firstVideoPath: "./test_input2.mp4",
    secondVideoPath: "./test_input.mp4",
    outputPath: "./test_split_screen.mp4",
    layout: "vertical_9_16",
    audioSource: "mix",
    subtitlesPath: "./test_dummy.srt",
  });
  const { stdout: splitProbeJson } = await execAsync("ffprobe", [
    "-v", "error",
    "-show_entries", "stream=codec_type,duration",
    "-of", "json",
    split.outputPath,
  ]);
  const splitStreams = JSON.parse(splitProbeJson).streams;
  const splitVideoDuration = Number(splitStreams.find((stream) => stream.codec_type === "video").duration);
  const splitAudioDuration = Number(splitStreams.find((stream) => stream.codec_type === "audio").duration);
  assert.ok(
    Math.abs(splitVideoDuration - splitAudioDuration) < 0.15,
    `Expected aligned split-screen streams, got video=${splitVideoDuration}s audio=${splitAudioDuration}s`
  );
  console.log("✓ Split Screen Reel:", split.outputPath, split.resolution, `Subtitles: ${split.subtitlesEmbedded}`, `HwAccel: ${split.hardwareAccelerated}`);

  console.log("\n=== Testing 15 (NEW): burn_subtitles (Hardcoded Subtitles) ===");
  try {
    const burned = await burnSubtitles({
      videoPath: "./test_input.mp4",
      subtitlesPath: "./test_dummy.srt",
      outputPath: "./test_burned_subs.mp4",
      fontSize: 26,
      fontColor: "yellow",
    });
    console.log("✓ Hardcoded Subtitles:", burned.outputPath, `Font: ${burned.fontSize}pt (${burned.fontColor})`, "HwAccel:", burned.hardwareAccelerated);
  } catch (err) {
    if (err.message.includes("missing the 'subtitles' filter")) {
      console.log("✓ burn_subtitles: Handled missing libass in local FFmpeg build with diagnostic guidance");
    } else {
      throw err;
    }
  }

  console.log("\n=== Testing 16 (NEW): extract_keyframes (Contact Sheet Montage for Vision) ===");
  const kf = await extractKeyframes({
    inputPath: "./test_input.mp4",
    outputPath: "./test_keyframes_grid.png",
    count: 4,
    layout: "montage",
  });
  console.log("✓ Keyframe Montage:", kf.outputPath, `Grid: ${kf.gridDimensions}`, "Base64 Length:", kf.base64 ? kf.base64.length : "none");

  console.log("\n=== Testing 17 (NEW): normalize_audio (EBU R128 + Voice Clarity) ===");
  const norm = await normalizeAudio({
    inputPath: "./test_input.mp4",
    outputPath: "./test_normalized.mp4",
    targetLufs: -16,
    voiceClarity: true,
  });
  console.log("✓ Normalized Audio:", norm.outputPath, `Target: ${norm.targetLufs} LUFS`, "Voice Clarity:", norm.voiceClarityEnabled);

  console.log("\n=== Testing 18 (NEW): add_overlay (Watermark / Branding) ===");
  const overlay = await addOverlay({
    videoPath: "./test_input.mp4",
    overlayPath: "./test_logo.png",
    outputPath: "./test_overlayed.mp4",
    position: "top_right",
    opacity: 0.85,
  });
  console.log("✓ Watermark Overlay:", overlay.outputPath, "Position:", overlay.position, "Opacity:", overlay.opacity, "HwAccel:", overlay.hardwareAccelerated);

  console.log("\n=== Testing 19 (NEW): mux_media (Stream Copy Video + Audio Track) ===");
  const muxed = await muxMedia({
    videoPath: "./test_input.mp4",
    audioPath: "./test_audio.wav",
    outputPath: "./test_muxed.mp4",
    mode: "replace",
    streamCopyVideo: true,
  });
  console.log("✓ Muxed Media:", muxed.outputPath, "Mode:", muxed.mode, "Encoder:", muxed.encoderUsed);

  console.log("\n=== Testing 20 (NEW): detect_scenes (Scene Cuts + Contact Sheet) ===");
  const scenes = await detectScenes({
    inputPath: "./test_input.mp4",
    threshold: 0.3,
    minDurationSeconds: 0.2,
    outputPath: "./test_scenes_sheet.png",
  });
  console.log("✓ Detected Scenes:", `Total: ${scenes.totalScenes} scenes, ${scenes.totalCuts} cuts`, "Sheet:", scenes.contactSheetPath ? "generated" : "none", "Base64 Length:", scenes.base64 ? scenes.base64.length : "none");

  console.log("\n=== Testing 21 (NEW): AbortSignal Cancellation ===");
  const controller = new AbortController();
  // Abort on the first progress event (with a fallback timer) so cancellation kills an active ffmpeg process
  const fallbackAbortTimer = setTimeout(() => controller.abort(), 2000);
  try {
    await convertMedia(
      {
        inputPath: "./test_input.mp4",
        outputPath: "./test_cancelled.mp4",
        preset: "webm",
      },
      {
        signal: controller.signal,
        onProgress: () => controller.abort(),
      }
    );
    throw new Error("Cancellation test failed: process did not abort!");
  } catch (err) {
    if (err.message.includes("cancelled") || err.message.includes("aborted")) {
      console.log("✓ AbortSignal cancellation successfully intercepted:", err.message);
    } else {
      throw err;
    }
  } finally {
    clearTimeout(fallbackAbortTimer);
  }

  console.log("\n=== Testing 22 (NEW): ffmpeg_doctor (System & Filter Diagnostics) ===");
  const doctor = await runFfmpegDoctor();
  assert.equal(doctor.healthy, true, "Doctor report should be healthy");
  assert.equal(doctor.binaries.ffmpeg.found, true, "FFmpeg binary should be found");
  assert.equal(doctor.binaries.ffprobe.found, true, "FFprobe binary should be found");
  assert.ok(typeof doctor.hardwareAcceleration.available === "boolean");
  assert.ok(doctor.codecs.h264, "H.264 codec should be available");
  console.log("✓ Doctor Report: FFmpeg", doctor.binaries.ffmpeg.version, "| HwAccel:", doctor.hardwareAcceleration.activeType, "| Recommendations:", doctor.recommendations.length);

  console.log("\n=== Testing 23 (NEW): 0.7.2 Regression Guards (Silence, Scenes, CRF/FPS, Setup JSON, Stream Guards) ===");

  // 23a. Dynamic package version matches package.json
  const pkgVersion = JSON.parse(fs.readFileSync("./package.json", "utf8")).version;
  assert.equal(getPackageVersion(), pkgVersion, "Runtime package version should match package.json");

  // 23b. Convert explicit CRF & WebM FPS/row-mt dryRun checks
  const dryCrfConvert = await convertMedia({
    inputPath: "./test_input.mp4",
    outputPath: "./test_dry_crf.mp4",
    preset: "web_mp4",
    crf: 24,
    dryRun: true,
  });
  assert.ok(dryCrfConvert.commandExecuted.includes("-crf 24"), "convertMedia should honor explicit crf");
  const dryWebmConvert = await convertMedia({
    inputPath: "./test_input.mp4",
    outputPath: "./test_dry_webm.webm",
    preset: "webm",
    fps: 12,
    dryRun: true,
  });
  assert.ok(dryWebmConvert.commandExecuted.includes("-r 12"), "convertMedia webm should honor fps");
  assert.ok(dryWebmConvert.commandExecuted.includes("-row-mt 1"), "convertMedia webm should enable row-mt");

  // 23c. Compress explicit CRF dryRun check
  const dryCrfCompress = await compressMedia({
    inputPath: "./test_input.mp4",
    outputPath: "./test_dry_compress.mp4",
    crf: 28,
    dryRun: true,
  });
  assert.ok(dryCrfCompress.commandExecuted.includes("-crf 28"), "compressMedia should honor explicit crf");

  // 23d. Trim mutual exclusion & audio-only accurateReencode
  await assert.rejects(
    trimMedia({
      inputPath: "./test_input.mp4",
      outputPath: "./test_trimmed_clamped.mp4",
      startTime: "0",
      endTime: "1",
      duration: "1",
    }),
    /either 'endTime' or 'duration'/
  );
  const trimmedAudio = await trimMedia({
    inputPath: "./test_audio.wav",
    outputPath: "./test_trimmed_audio.wav",
    startTime: "0",
    duration: "1",
    accurateReencode: true,
  });
  assert.ok(trimmedAudio.verified && trimmedAudio.verified.fileSizeBytes > 0, "Audio-only accurateReencode trim should succeed");

  // 23e. Video stream & audio stream pre-flight guards
  await assert.rejects(
    extractKeyframes({ inputPath: "./test_audio.wav", outputPath: "./test_keyframes_grid.png" }),
    /contains no video streams/
  );
  await assert.rejects(
    reformatAspectRatio({ inputPath: "./test_audio.wav", outputPath: "./test_reformatted.mp4" }),
    /contains no video streams/
  );
  await assert.rejects(
    detectScenes({ inputPath: "./test_audio.wav" }),
    /contains no video streams/
  );
  await assert.rejects(
    muxMedia({ videoPath: "./test_input.mp4", audioPath: "./test_silent.mp4", outputPath: "./test_muxed.mp4" }),
    /contains no audio streams/
  );

  // 23f. Trim silence with >2s trailing silence AND internal pause (must trim trailing silence without cutting final speech)
  await execAsync("ffmpeg", [
    "-f", "lavfi", "-i", "testsrc=duration=6.9:size=320x240:rate=15",
    "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono:d=1.5",
    "-f", "lavfi", "-i", "sine=frequency=900:r=44100:d=1.5",
    "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono:d=0.6",
    "-f", "lavfi", "-i", "sine=frequency=700:r=44100:d=0.8",
    "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono:d=2.5",
    "-filter_complex", "[1:a][2:a][3:a][4:a][5:a]concat=n=5:v=0:a=1[aout]",
    "-map", "0:v", "-map", "[aout]",
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac",
    "-y", "./test_silence_long_tail.mp4",
  ]);
  const longTailCut = await trimSilence({
    inputPath: "./test_silence_long_tail.mp4",
    outputPath: "./test_silence_long_tail_cut.mp4",
    mode: "start_end",
  });
  assert.ok(
    longTailCut.newDurationSeconds >= 2.5 && longTailCut.newDurationSeconds <= 3.5,
    `Expected ~2.9s after trimming 1.5s head and 2.5s tail while keeping post-pause speech, got ${longTailCut.newDurationSeconds}s`
  );

  // 23g. Multi-scene detect_scenes filters micro-cuts and builds matching contact sheet
  await execAsync("ffmpeg", [
    "-f", "lavfi", "-i", "color=c=red:s=320x240:d=1.0",
    "-f", "lavfi", "-i", "color=c=white:s=320x240:d=0.15",
    "-f", "lavfi", "-i", "color=c=blue:s=320x240:d=1.0",
    "-f", "lavfi", "-i", "color=c=green:s=320x240:d=1.0",
    "-filter_complex", "[0:v][1:v][2:v][3:v]concat=n=4:v=1:a=0",
    "-c:v", "libx264", "-pix_fmt", "yuv420p",
    "-y", "./test_multiscene.mp4",
  ]);
  const multiScene = await detectScenes({
    inputPath: "./test_multiscene.mp4",
    threshold: 0.3,
    minDurationSeconds: 0.5,
    outputPath: "./test_multiscene_sheet.png",
  });
  assert.equal(multiScene.totalScenes, 3, `Expected 3 filtered scenes (micro-cut filtered), got ${multiScene.totalScenes}`);
  const sheetProbe = await probeMedia("./test_multiscene_sheet.png");
  assert.equal(sheetProbe.videoStreams[0].width, 960, "3x1 contact sheet should be 960px wide");
  assert.equal(sheetProbe.videoStreams[0].height, 180, "3x1 contact sheet should be 180px tall");

  // 23h. Setup CLI merges valid config and refuses to clobber malformed JSON
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "ffmpeg-setup-test-"));
  try {
    const cursorDir = path.join(tmpHome, ".cursor");
    const claudeDir = path.join(tmpHome, ".claude");
    fs.mkdirSync(cursorDir, { recursive: true });
    fs.mkdirSync(claudeDir, { recursive: true });
    const cursorCfgPath = path.join(cursorDir, "mcp.json");
    const claudeCfgPath = path.join(claudeDir, "mcp.json");
    fs.writeFileSync(cursorCfgPath, JSON.stringify({ mcpServers: { existing: { command: "echo" } } }), "utf8");
    const invalidJsonContent = "{ broken json";
    fs.writeFileSync(claudeCfgPath, invalidJsonContent, "utf8");

    await runSetupCli({ homeDir: tmpHome, platform: "darwin" });

    const updatedCursor = JSON.parse(fs.readFileSync(cursorCfgPath, "utf8"));
    assert.ok(updatedCursor.mcpServers.existing, "Setup CLI must preserve existing servers");
    assert.deepEqual(updatedCursor.mcpServers.ffmpeg.args, ["-y", "@ash_j1997/ffmpeg-mcp-server@latest"]);
    assert.equal(fs.readFileSync(claudeCfgPath, "utf8"), invalidJsonContent, "Setup CLI must not overwrite invalid JSON config");
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
  console.log("✓ Regression guards verified (version, CRF/FPS, audio trim, stream guards, silence tail, scene sheet, setup JSON safety)");

  console.log("\n=== Testing 24 (NEW): Audio Speed, Verification, Filter Escaping & Guards ===");

  // 24a. Verify post-flight verified metadata across remaining media-writing tools
  assert.ok(sub.verified?.verified, "addSubtitles should return verified metadata");
  assert.ok(speed.verified?.verified, "changeSpeed should return verified metadata");
  assert.ok(silence.verified?.verified, "trimSilence should return verified metadata");
  assert.ok(split.verified?.verified, "createSplitScreen should return verified metadata");
  assert.ok(overlay.verified?.verified, "addOverlay should return verified metadata");
  assert.ok(muxed.verified?.verified, "muxMedia should return verified metadata");

  // 24b. Audio-only changeSpeed skips video filters/codecs and rejects muteAudio=true
  const audioSpeed = await changeSpeed({
    inputPath: "./test_audio.wav",
    outputPath: "./test_speed_audio.wav",
    speed: 2.0,
  });
  assert.ok(!audioSpeed.commandExecuted.includes("-c:v"), "Audio-only changeSpeed must not include -c:v");
  assert.ok(audioSpeed.verified?.verified, "Audio-only changeSpeed should return verified metadata");
  await assert.rejects(
    changeSpeed({
      inputPath: "./test_audio.wav",
      outputPath: "./test_speed_audio.wav",
      speed: 2.0,
      muteAudio: true,
    }),
    /Cannot mute audio/
  );

  // 24c. Individual keyframes pattern validation & JPEG/WebP MIME type
  await assert.rejects(
    extractKeyframes({
      inputPath: "./test_input.mp4",
      outputPath: "./test_keyframes_grid.png",
      layout: "individual",
    }),
    /numbered filename pattern/
  );
  const jpgThumb = await extractThumbnail({
    inputPath: "./test_input.mp4",
    outputPath: "./test_thumb.jpg",
    timestamp: "1",
  });
  assert.equal(jpgThumb.mimeType, "image/jpeg", "JPEG thumbnail should report image/jpeg MIME type");
  assert.equal(getImageMimeType("frame.webp"), "image/webp", "WebP helper should report image/webp MIME type");
  assert.equal(getImageMimeType("frame.png"), "image/png", "PNG helper should report image/png MIME type");

  // 24d. addSubtitles stream guard & FFmpeg two-level filter path escaping
  await assert.rejects(
    addSubtitles({
      videoPath: "./test_audio.wav",
      subtitlesPath: "./test_dummy.srt",
      outputPath: "./test_subtitled.mp4",
    }),
    /contains no video streams/
  );
  const escapedFilterPath = escapeFilterPath("/tmp/a'b:c.srt");
  assert.equal(escapedFilterPath, "/tmp/a'\\\\\\''b\\:c.srt");

  console.log("✓ Audio speed, post-flight verification, WebP MIME, pattern guards, and filter escaping verified");

  console.log("\n=== Testing 25 (NEW): 0.8.0 Upgrades (Probe VFR, Two-Pass/Measure Loudness, Silence Padding) ===");
  assert.equal(probe.videoStreams[0].isVfr, false, "CFR test_input.mp4 should report isVfr=false");

  const loudMeasure = await normalizeAudio({
    inputPath: "./test_input.mp4",
    measureOnly: true,
    targetLufs: -16,
  });
  assert.equal(loudMeasure.measureOnly, true);
  assert.ok(typeof loudMeasure.measured?.integratedLufs === "number", "measureOnly should return integratedLufs");

  const twoPassNorm = await normalizeAudio({
    inputPath: "./test_input.mp4",
    outputPath: "./test_norm_2pass.mp4",
    targetLufs: -16,
    twoPass: true,
  });
  assert.equal(twoPassNorm.twoPass, true);
  assert.ok(twoPassNorm.verified?.verified, "Two-pass normalize should verify output");

  const paddedSilence = await trimSilence({
    inputPath: "./test_silence_long_tail.mp4",
    outputPath: "./test_silence_padded_cut.mp4",
    mode: "start_end",
    paddingSeconds: 0.25,
  });
  assert.ok(
    paddedSilence.newDurationSeconds >= longTailCut.newDurationSeconds,
    `Expected paddingSeconds=0.25 (${paddedSilence.newDurationSeconds}s) >= default (${longTailCut.newDurationSeconds}s)`
  );
  console.log("✓ Upgraded probe (isVfr), 2-pass/measure-only loudnorm, and silence padding verified");

  console.log("\n=== Testing 26 (NEW): 0.8.0 Tools (check_delivery, redact_region, apply_lut, transform_video) ===");

  // 26a. check_delivery
  const reelPass = await checkDelivery({ inputPath: "./test_reformatted.mp4", platform: "instagram_reel" });
  assert.equal(reelPass.overallStatus, "PASS", `Reformatted 9:16 video should pass instagram_reel, got ${JSON.stringify(reelPass)}`);
  const reelWarn = await checkDelivery({ inputPath: "./test_input.mp4", platform: "instagram_reel" });
  assert.equal(reelWarn.overallStatus, "WARN", "16:9 video should warn on instagram_reel aspect_ratio");

  // 26b. redact_region (blur + pixelate + dryRun + bounds guard)
  const dryRedact = await redactRegion({
    inputPath: "./test_input.mp4",
    outputPath: "./test_dry_redact.mp4",
    x: 10,
    y: 10,
    width: 100,
    height: 60,
    dryRun: true,
  });
  assert.equal(dryRedact.dryRun, true);
  const redactedBlur = await redactRegion({
    inputPath: "./test_input.mp4",
    outputPath: "./test_redacted.mp4",
    x: 20,
    y: 20,
    width: 120,
    height: 80,
    mode: "blur",
  });
  assert.ok(redactedBlur.verified?.verified, "Blur redaction should return verified output");
  const redactedPix = await redactRegion({
    inputPath: "./test_input.mp4",
    outputPath: "./test_redacted_pix.mp4",
    x: 20,
    y: 20,
    width: 120,
    height: 80,
    mode: "pixelate",
    strength: 12,
  });
  assert.ok(redactedPix.verified?.verified, "Pixelate redaction should return verified output");
  await assert.rejects(
    redactRegion({ inputPath: "./test_input.mp4", outputPath: "./test_redacted.mp4", x: 9999, y: 10, width: 50, height: 50 }),
    /outside video dimensions/
  );

  // 26c. apply_lut (synthetic 2x2x2 identity .cube LUT at 0.6 intensity)
  const identityCube = [
    "TITLE \"Identity\"",
    "LUT_3D_SIZE 2",
    "0.0 0.0 0.0",
    "1.0 0.0 0.0",
    "0.0 1.0 0.0",
    "1.0 1.0 0.0",
    "0.0 0.0 1.0",
    "1.0 0.0 1.0",
    "0.0 1.0 1.0",
    "1.0 1.0 1.0",
    "",
  ].join("\n");
  fs.writeFileSync("./test_identity.cube", identityCube, "utf8");
  try {
    const lutRes = await applyLut({
      inputPath: "./test_input.mp4",
      lutPath: "./test_identity.cube",
      outputPath: "./test_lut.mp4",
      intensity: 0.6,
    });
    assert.ok(lutRes.verified?.verified, "apply_lut should return verified output");
  } catch (err) {
    if (err.message.includes("missing the 'lut3d' filter")) {
      console.log("✓ apply_lut: Handled missing lut3d in FFmpeg build with diagnostic guidance");
    } else {
      throw err;
    }
  }

  // 26d. transform_video (crop 320x240 + rotate 90_cw -> 240x320)
  const transformed = await transformVideo({
    inputPath: "./test_input.mp4",
    outputPath: "./test_transformed.mp4",
    crop: { x: 0, y: 0, width: 320, height: 240 },
    rotate: "90_cw",
  });
  assert.equal(transformed.verified?.video?.width, 240, "Rotated 320x240 crop should have width=240");
  assert.equal(transformed.verified?.video?.height, 320, "Rotated 320x240 crop should have height=320");
  console.log("✓ check_delivery, redact_region, apply_lut, and transform_video verified");

  console.log("\n🎉 ALL 26 TEST SUITES (24 TOOLS + HW ACCEL + VERIFICATION + DRY RUN + CANCELLATION + REGRESSIONS) PASSED FLAWLESSLY!");
  cleanup();
}

runTests().catch((err) => {
  console.error("Test failed:", err);
  cleanup();
  process.exit(1);
});
