import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createSpeechSilenceDebouncer,
  createSpeechTranscriptBuffer,
  getGeminiSttLanguage,
  SPEECH_CHAT_IDLE_TIMEOUT_MS
} from "./speech-chat.js";

test("Gemini speech recognition uses the selected language and auto-detects only when requested", () => {
  assert.equal(getGeminiSttLanguage("vi"), "vi-VN");
  assert.equal(getGeminiSttLanguage("ja"), "ja-JP");
  assert.equal(getGeminiSttLanguage(null), null);
  assert.throws(() => getGeminiSttLanguage("th"), /Unsupported speech recognition language/);
});

test("speech transcript segments update in place until the silence timeout", () => {
  const buffer = createSpeechTranscriptBuffer("speaker-1");
  const firstPartial = buffer.update("item-1", "Xin", false);
  const secondPartial = buffer.update("item-1", "Xin chào", false);
  const segmentFinal = buffer.update("item-1", "Xin chào", true);
  const nextSegment = buffer.update("item-2", "bạn khỏe không", false);

  assert.equal(firstPartial.utteranceId, secondPartial.utteranceId);
  assert.equal(secondPartial.utteranceId, segmentFinal.utteranceId);
  assert.equal(segmentFinal.utteranceId, nextSegment.utteranceId);
  assert.equal(secondPartial.revision, 2);
  assert.equal(nextSegment.sourceText, "Xin chào bạn khỏe không");
  assert.deepEqual(buffer.finalize(), {
    utteranceId: nextSegment.utteranceId,
    sourceText: "Xin chào bạn khỏe không"
  });
  assert.notEqual(buffer.update("item-3", "Câu mới", false).utteranceId, nextSegment.utteranceId);
});

test("transcript buffers retain their audio source", () => {
  const microphoneBuffer = createSpeechTranscriptBuffer("speaker-1");
  const systemAudioBuffer = createSpeechTranscriptBuffer("speaker-1", "system_audio");

  assert.equal(microphoneBuffer.update("mic-item", "Hello", false).audioSource, "microphone");
  assert.equal(systemAudioBuffer.update("system-item", "Hello", false).audioSource, "system_audio");
});

test("a provider item ID arriving after an anonymous partial does not duplicate its text", () => {
  const buffer = createSpeechTranscriptBuffer("speaker-1");
  buffer.update(null, "Xin", false);
  const updated = buffer.update("item-1", "Xin chào", true);

  assert.equal(updated.sourceText, "Xin chào");
  assert.equal(buffer.finalize()?.sourceText, "Xin chào");
});

test("speech chat waits for 3.5 seconds after the last transcript update", (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  let finalized = 0;
  const debouncer = createSpeechSilenceDebouncer(() => { finalized += 1; });

  debouncer.reset();
  context.mock.timers.tick(SPEECH_CHAT_IDLE_TIMEOUT_MS - 1);
  assert.equal(finalized, 0);

  debouncer.reset();
  context.mock.timers.tick(SPEECH_CHAT_IDLE_TIMEOUT_MS - 1);
  assert.equal(finalized, 0);
  context.mock.timers.tick(1);
  assert.equal(finalized, 1);
});
