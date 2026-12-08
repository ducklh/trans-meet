import { randomUUID } from "node:crypto";

export const SPEECH_CHAT_IDLE_TIMEOUT_MS = 3500;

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
  let utteranceId: string | null = null;
  let revision = 0;
  let anonymousItemNumber = 0;
  let currentAnonymousItem: string | null = null;
  let previousAnonymousItemWasFinal = false;
  const segments = new Map<string, string>();

  const sourceText = () => [...segments.values()].filter(Boolean).join(" ");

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

      segments.set(segmentId, transcript.trim());
      revision += 1;
      return {
        type: "speech-transcript",
        speakerId,
        audioSource,
        utteranceId,
        revision,
        sourceText: sourceText(),
        isFinal,
        createdAt: new Date().toISOString()
      };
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
