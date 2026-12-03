import type { TranslationProvider } from "@trans-meet/translation-provider";

export type RoomChatEvent = {
  type: "chat-message";
  messageId: string;
  senderId: string;
  sourceText: string;
  sourceLanguage?: string;
  targetLanguage: string;
  translatedText: string;
  createdAt: string;
};

export async function translateRoomChatMessage(input: {
  messageId: string;
  senderId: string;
  text: string;
  sourceLanguage?: string;
  targetLanguages: string[];
}, provider: TranslationProvider): Promise<RoomChatEvent[]> {
  const targetLanguages = [...new Set(input.targetLanguages)];
  return Promise.all(targetLanguages.map(async (targetLanguage) => {
    const sourceBaseLanguage = input.sourceLanguage?.split("-")[0].toLowerCase();
    const targetBaseLanguage = targetLanguage.split("-")[0].toLowerCase();
    const result = sourceBaseLanguage && sourceBaseLanguage === targetBaseLanguage
      ? { translatedText: input.text, detectedSourceLanguage: input.sourceLanguage }
      : await provider.translate({
          text: input.text,
          sourceLanguage: input.sourceLanguage,
          targetLanguage
        });
    return {
      type: "chat-message",
      messageId: input.messageId,
      senderId: input.senderId,
      sourceText: input.text,
      sourceLanguage: result.detectedSourceLanguage || input.sourceLanguage,
      targetLanguage,
      translatedText: result.translatedText,
      createdAt: new Date().toISOString()
    };
  }));
}
