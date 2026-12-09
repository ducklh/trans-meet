import { randomUUID } from "node:crypto";

export const SPEECH_CHAT_IDLE_TIMEOUT_MS = 2000;
export const SPEECH_CHAT_MAX_MESSAGE_LENGTH = 2000;
export const SPEECH_CHAT_STREAM_CHUNK_LENGTH = 250;

export interface SpeechTranscriptEvent {
  type: "speech-transcript";
  speakerId: string;
  audioSource: "microphone" | "system_audio";
  utteranceId: string;
  revision: number;
  sourceText: string;
  isFinal: boolean;
  createdAt: string;
}

export interface SpeechTranslationEvent {
  type: "speech-translation";
  speakerId: string;
  audioSource: "microphone" | "system_audio";
  utteranceId: string;
  sourceText: string;
  createdAt: string;
}

export interface FinalizedSpeechMessage {
  utteranceId: string;
  sourceText: string;
}

function splitSpeechTextAtLimit(
  text: string,
  maxLength: number
): { chunk: string; remainder: string; consumedLength: number } {
  const lowerBound = Math.floor(maxLength * 0.6);
  let splitAt = -1;

  for (let index = maxLength - 1; index >= lowerBound; index -= 1) {
    if (".!?;:".includes(text[index]) && /\s/.test(text[index + 1] ?? "")) {
      splitAt = index + 1;
      break;
    }
  }
  if (splitAt < 0) {
    for (let index = maxLength - 1; index >= lowerBound; index -= 1) {
      if (text[index] === "," && /\s/.test(text[index + 1] ?? "")) {
        splitAt = index + 1;
        break;
      }
    }
  }
  if (splitAt < 0) {
    for (let index = maxLength - 1; index >= lowerBound; index -= 1) {
      if (index > 0 && /\s/.test(text[index])) {
        splitAt = index;
        break;
      }
    }
  }
  if (splitAt <= 0) {
    splitAt = maxLength;
    const lastCodeUnit = text.charCodeAt(splitAt - 1);
    const nextCodeUnit = text.charCodeAt(splitAt);
    if (lastCodeUnit >= 0xd800 && lastCodeUnit <= 0xdbff && nextCodeUnit >= 0xdc00 && nextCodeUnit <= 0xdfff) {
      splitAt -= 1;
    }
  }

  const remainder = text.slice(splitAt);
  return {
    chunk: text.slice(0, splitAt).trim(),
    remainder: remainder.trim(),
    consumedLength: text.length - remainder.trimStart().length
  };
}

export function splitSpeechText(text: string, maxLength = SPEECH_CHAT_MAX_MESSAGE_LENGTH): string[] {
  if (!Number.isInteger(maxLength) || maxLength < 1) {
    throw new Error("Speech message maximum length must be a positive integer.");
  }

  const chunks: string[] = [];
  let remaining = text.trim();
  while (remaining.length > maxLength) {
    const split = splitSpeechTextAtLimit(remaining, maxLength);
    if (!split.chunk) throw new Error("Unable to split speech text within the maximum message length.");
    chunks.push(split.chunk);
    remaining = split.remainder;
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

export function splitFinalizedSpeechMessage(
  message: FinalizedSpeechMessage,
  maxLength = SPEECH_CHAT_MAX_MESSAGE_LENGTH
): FinalizedSpeechMessage[] {
  return splitSpeechText(message.sourceText, maxLength).map((sourceText, index) => ({
    utteranceId: index === 0 ? message.utteranceId : randomUUID(),
    sourceText
  }));
}

const geminiSttLanguages: Readonly<Record<string, string>> = {
  en: "en-US",
  vi: "vi-VN",
  ja: "ja-JP",
  ko: "ko-KR",
  zh: "zh-CN",
  fr: "fr-FR",
  de: "de-DE",
  es: "es-ES"
};

export function getGeminiSttLanguage(sourceLanguage: string | null): string | null {
  if (sourceLanguage === null) return null;
  const language = geminiSttLanguages[sourceLanguage];
  if (!language) throw new Error(`Unsupported speech recognition language: ${sourceLanguage}`);
  return language;
}

export function createSpeechTranscriptBuffer(
  speakerId: string,
  audioSource: "microphone" | "system_audio" = "microphone"
) {
  type TranscriptSegment = {
    text: string;
    isFinal: boolean;
    committedLength: number;
    stableText: string;
  };

  let utteranceId: string | null = null;
  let revision = 0;
  let anonymousItemNumber = 0;
  let currentAnonymousItem: string | null = null;
  let previousAnonymousItemWasFinal = false;
  const segments = new Map<string, TranscriptSegment>();

  const sourceText = () => [...segments.values()].map(({ text }) => text).filter(Boolean).join(" ");
  const createTranscriptEvent = (isFinal: boolean): SpeechTranscriptEvent => ({
    type: "speech-transcript",
    speakerId,
    audioSource,
    utteranceId: utteranceId!,
    revision: ++revision,
    sourceText: sourceText(),
    isFinal,
    createdAt: new Date().toISOString()
  });

  return {
    update(itemId: string | null, transcript: string, isFinal: boolean): SpeechTranscriptEvent {
      if (!utteranceId) {
        utteranceId = randomUUID();
        revision = 0;
        segments.clear();
      }

      let segmentId: string;
      if (itemId) {
        segmentId = `provider:${itemId}`;
        if (currentAnonymousItem && !previousAnonymousItemWasFinal) {
          const anonymousTranscript = segments.get(currentAnonymousItem);
          if (anonymousTranscript) segments.set(segmentId, anonymousTranscript);
          segments.delete(currentAnonymousItem);
        }
        currentAnonymousItem = null;
        previousAnonymousItemWasFinal = isFinal;
      } else {
        if (!currentAnonymousItem || previousAnonymousItemWasFinal) {
          currentAnonymousItem = `anonymous:${++anonymousItemNumber}`;
          previousAnonymousItemWasFinal = false;
        }
        segmentId = currentAnonymousItem;
        previousAnonymousItemWasFinal = isFinal;
      }

      const previous = segments.get(segmentId);
      const normalizedTranscript = transcript.trim();
      const committedLength = previous?.committedLength ?? 0;
      const text = normalizedTranscript.slice(committedLength).trim();
      let stableLength = 0;
      while (
        previous &&
        stableLength < previous.text.length &&
        stableLength < text.length &&
        previous.text[stableLength] === text[stableLength]
      ) {
        stableLength += 1;
      }

      segments.set(segmentId, {
        text,
        isFinal,
        committedLength,
        stableText: text.slice(0, stableLength)
      });
      return createTranscriptEvent(isFinal);
    },
    takePartialChunks(
      itemId: string | null,
      maxLength = SPEECH_CHAT_STREAM_CHUNK_LENGTH
    ): { chunks: FinalizedSpeechMessage[]; transcript: SpeechTranscriptEvent | null } {
      if (!Number.isInteger(maxLength) || maxLength < 1) {
        throw new Error("Speech message maximum length must be a positive integer.");
      }

      const segmentId = itemId ? `provider:${itemId}` : currentAnonymousItem;
      const segment = segmentId ? segments.get(segmentId) : undefined;
      if (!segment || segment.isFinal) return { chunks: [], transcript: null };

      const chunks: FinalizedSpeechMessage[] = [];
      while (segment.stableText.length >= maxLength) {
        const split = splitSpeechTextAtLimit(segment.stableText, maxLength);
        if (!split.chunk) throw new Error("Unable to split speech text within the maximum message length.");
        const remainingText = segment.text.slice(split.consumedLength).trim();
        if (!remainingText) break;
        chunks.push({ utteranceId: randomUUID(), sourceText: split.chunk });
        segment.committedLength += split.consumedLength;
        segment.text = remainingText;
        segment.stableText = segment.stableText.slice(split.consumedLength).trim();
      }

      return chunks.length > 0
        ? { chunks, transcript: createTranscriptEvent(false) }
        : { chunks, transcript: null };
    },
    takeFinalizedChunks(maxLength = SPEECH_CHAT_MAX_MESSAGE_LENGTH): FinalizedSpeechMessage[] {
      if (!Number.isInteger(maxLength) || maxLength < 1) {
        throw new Error("Speech message maximum length must be a positive integer.");
      }

      const chunks: FinalizedSpeechMessage[] = [];
      while (true) {
        const stableSegments: Array<[string, TranscriptSegment]> = [];
        for (const entry of segments) {
          if (!entry[1].isFinal) break;
          stableSegments.push(entry);
        }
        const stableText = stableSegments.map(([, segment]) => segment.text).filter(Boolean).join(" ");
        if (stableText.length < maxLength) break;

        const { chunk, remainder } = splitSpeechTextAtLimit(stableText, maxLength);
        if (!chunk) throw new Error("Unable to split speech text within the maximum message length.");
        chunks.push({ utteranceId: randomUUID(), sourceText: chunk });

        const firstSegmentId = stableSegments[0]?.[0];
        if (firstSegmentId && remainder) {
          const firstSegment = segments.get(firstSegmentId);
          if (firstSegment) {
            segments.set(firstSegmentId, { ...firstSegment, text: remainder, stableText: remainder });
          }
          for (const [segmentId] of stableSegments.slice(1)) segments.delete(segmentId);
        } else {
          for (const [segmentId] of stableSegments) segments.delete(segmentId);
        }
      }
      return chunks;
    },
    finalize(): FinalizedSpeechMessage | null {
      if (!utteranceId) return null;
      const message = { utteranceId, sourceText: sourceText().trim() };
      utteranceId = null;
      revision = 0;
      currentAnonymousItem = null;
      previousAnonymousItemWasFinal = false;
      segments.clear();
      return message.sourceText ? message : null;
    }
  };
}

export function createSpeechSilenceDebouncer(onSilence: () => void) {
  let timer: ReturnType<typeof setTimeout> | null = null;

  return {
    reset() {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        onSilence();
      }, SPEECH_CHAT_IDLE_TIMEOUT_MS);
    },
    cancel() {
      if (timer) clearTimeout(timer);
      timer = null;
    }
  };
}
