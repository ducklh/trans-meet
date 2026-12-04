import { translateWithProtections, type TranslationProvider } from "@trans-meet/translation-provider";

export interface CaptionEvent {
  type: "caption";
  speakerId: string;
  sourceText: string;
  sourceLanguage?: string;
  targetLanguage: string;
  translatedText: string;
  createdAt: string;
}

export async function translateCaption(
  input: {
    speakerId: string;
    text: string;
    sourceLanguage?: string;
    targetLanguages: readonly string[];
  },
  provider: TranslationProvider
): Promise<CaptionEvent[]> {
  const targets = [...new Set(input.targetLanguages)];
  return Promise.all(targets.map(async (targetLanguage) => {
    const result = await translateWithProtections(provider, {
      text: input.text,
      sourceLanguage: input.sourceLanguage,
      targetLanguage
    });
    return {
      type: "caption",
      speakerId: input.speakerId,
      sourceText: input.text,
      ...(result.detectedSourceLanguage ? { sourceLanguage: result.detectedSourceLanguage } : {}),
      targetLanguage,
      translatedText: result.translatedText,
      createdAt: new Date().toISOString()
    };
  }));
}
