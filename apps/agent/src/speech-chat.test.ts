import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createSpeechSilenceDebouncer,
  createSpeechTranscriptBuffer,
  getGeminiSttLanguage,
  SPEECH_CHAT_IDLE_TIMEOUT_MS,
  SPEECH_CHAT_MAX_MESSAGE_LENGTH,
  splitFinalizedSpeechMessage,
  splitSpeechText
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

test("stable partial speech is sent while later transcript updates continue without duplicates", () => {
  const buffer = createSpeechTranscriptBuffer("speaker-1");
  const firstTranscript = "Câu một đã xong. Câu hai đã xong. Câu ba đã xong. Câu bốn đã xong.";
  const expandedTranscript = `${firstTranscript} Câu năm đã xong.`;
  buffer.update("item-1", firstTranscript, false);
  assert.deepEqual(buffer.takePartialChunks("item-1", 40).chunks, []);

  buffer.update("item-1", expandedTranscript, false);
  const firstFlush = buffer.takePartialChunks("item-1", 40);

  assert.deepEqual(firstFlush.chunks.map(({ sourceText }) => sourceText), [
    "Câu một đã xong. Câu hai đã xong."
  ]);
  assert.equal(firstFlush.transcript?.sourceText, "Câu ba đã xong. Câu bốn đã xong. Câu năm đã xong.");

  buffer.update("item-1", `${expandedTranscript} Câu sáu đã xong.`, false);
  const secondFlush = buffer.takePartialChunks("item-1", 40);

  assert.deepEqual(secondFlush.chunks.map(({ sourceText }) => sourceText), [
    "Câu ba đã xong. Câu bốn đã xong."
  ]);
  assert.equal(secondFlush.transcript?.sourceText, "Câu năm đã xong. Câu sáu đã xong.");
});

test("long speech is split at natural boundaries without exceeding the message limit", () => {
  const text = `${"Câu nói dài. ".repeat(170)}kết thúc.`;
  const chunks = splitSpeechText(text);

  assert.ok(chunks.length > 1);
  assert.ok(chunks.every((chunk) => chunk.length <= SPEECH_CHAT_MAX_MESSAGE_LENGTH));
  assert.ok(chunks.slice(0, -1).every((chunk) => chunk.endsWith(".")));
  assert.equal(chunks.join(" "), text.trim());
});

test("speech chunks prefer sentence endings over later clause boundaries", () => {
  const text = `${"a".repeat(20)}. ${"b".repeat(5)}, ${"c".repeat(20)}`;
  const chunks = splitSpeechText(text, 32);

  assert.equal(chunks[0], `${"a".repeat(20)}.`);
  assert.equal(chunks.join(" "), text);
});

test("speech chunks use a comma when no sentence ending is near the limit", () => {
  const text = `${"a".repeat(14)}, ${"b".repeat(20)}`;
  const chunks = splitSpeechText(text, 24);

  assert.equal(chunks[0], `${"a".repeat(14)},`);
  assert.equal(chunks.join(" "), text);
});

test("speech chunks do not split a surrogate pair", () => {
  const chunks = splitSpeechText(`${"a".repeat(SPEECH_CHAT_MAX_MESSAGE_LENGTH - 1)}😀cuối`);

  assert.equal(chunks[0].length, SPEECH_CHAT_MAX_MESSAGE_LENGTH - 1);
  assert.equal(chunks[1], "😀cuối");
});

test("stable long speech is sent while listening continues with the remaining text", () => {
  const buffer = createSpeechTranscriptBuffer("speaker-1");
  buffer.update("item-1", "a".repeat(30), false);
  assert.deepEqual(buffer.takeFinalizedChunks(20), []);

  buffer.update("item-1", "a".repeat(30), true);
  const [chunk] = buffer.takeFinalizedChunks(20);

  assert.equal(chunk.sourceText, "a".repeat(20));
  assert.equal(chunk.sourceText.length <= 20, true);
  assert.equal(buffer.finalize()?.sourceText, "a".repeat(10));
});

test("stable speech is sent as soon as it reaches the message limit", () => {
  const buffer = createSpeechTranscriptBuffer("speaker-1");
  buffer.update("item-1", "a".repeat(SPEECH_CHAT_MAX_MESSAGE_LENGTH), true);

  const [chunk] = buffer.takeFinalizedChunks();

  assert.equal(chunk.sourceText.length, SPEECH_CHAT_MAX_MESSAGE_LENGTH);
  assert.deepEqual(buffer.finalize(), null);
});

test("remaining text is split into individually bounded messages after silence", () => {
  const messages = splitFinalizedSpeechMessage({
    utteranceId: "utterance-1",
    sourceText: "b".repeat(45)
  }, 20);

  assert.deepEqual(messages.map((message) => message.sourceText.length), [20, 20, 5]);
  assert.equal(messages[0].utteranceId, "utterance-1");
  assert.notEqual(messages[1].utteranceId, messages[0].utteranceId);
  assert.equal(messages.map((message) => message.sourceText).join(""), "b".repeat(45));
});

test("speech chat waits for 2 seconds after the last transcript update", (context) => {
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
