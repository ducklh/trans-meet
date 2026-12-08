import { GoogleGenAI } from "@google/genai";
import { MAX_TRANSLATION_CHARS, supportedSourceLanguages } from "@trans-meet/shared";

export type ProviderErrorCode =
  | "PROVIDER_NOT_CONFIGURED"
  | "PROVIDER_UNAVAILABLE"
  | "TIMEOUT"
  | "INVALID_INPUT";

export class ProviderError extends Error {
  constructor(
    public readonly code: ProviderErrorCode,
    message: string
  ) {
    super(message);
    this.name = "ProviderError";
  }
}

export interface TranslationResult {
  translatedText: string;
  detectedSourceLanguage?: string;
  provider: string;
  model: string;
}

export interface TranslationInput {
  text: string;
  sourceLanguage?: string;
  targetLanguage: string;
}

export interface TranslationCapabilities {
  sourceLanguages: readonly (typeof supportedSourceLanguages)[number][];
  targetLanguages: readonly (typeof supportedSourceLanguages)[number][];
  supportsAutoDetect: boolean;
  maxInputCharacters: number;
}

export interface TranslationProvider {
  translate(input: TranslationInput): Promise<TranslationResult>;
  getCapabilities(): TranslationCapabilities;
}

const capabilities: TranslationCapabilities = {
  sourceLanguages: supportedSourceLanguages,
  targetLanguages: supportedSourceLanguages.filter((language) => language.code !== "auto"),
  supportsAutoDetect: true,
  maxInputCharacters: MAX_TRANSLATION_CHARS
};

function validateInput(input: TranslationInput): void {
  const supportedSources = new Set<string>(capabilities.sourceLanguages.map((language) => language.code));
  const supportedTargets = new Set<string>(capabilities.targetLanguages.map((language) => language.code));
  if (
    !input ||
    typeof input.text !== "string" ||
    !input.text.trim() ||
    input.text.length > MAX_TRANSLATION_CHARS ||
    typeof input.targetLanguage !== "string" ||
    !supportedTargets.has(input.targetLanguage) ||
    (input.sourceLanguage !== undefined &&
      (typeof input.sourceLanguage !== "string" ||
        !supportedSources.has(input.sourceLanguage)))
  ) {
    throw new ProviderError("INVALID_INPUT", "Translation request is invalid.");
  }
}

export class GeminiTranslationProvider implements TranslationProvider {
  getCapabilities(): TranslationCapabilities {
    return capabilities;
  }

  async translate(input: TranslationInput): Promise<TranslationResult> {
    validateInput(input);
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      throw new ProviderError("PROVIDER_NOT_CONFIGURED", "Gemini API key is not configured.");
    }

    const model = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
    const client = new GoogleGenAI({ apiKey });
    const source = input.sourceLanguage && input.sourceLanguage !== "auto"
      ? `from ${input.sourceLanguage} `
      : "";
    let timeout: NodeJS.Timeout | undefined;
    try {
      const response = await Promise.race([
        client.models.generateContent({
          model,
          contents: `Translate the following user-provided text ${source}to ${input.targetLanguage}. Preserve meaning, formatting, URLs, email addresses, numbers, and identifiers. Return only the translation.\n\n${input.text}`
        }),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(
            () => reject(new ProviderError("TIMEOUT", "Translation timed out.")),
            30_000
          );
        })
      ]);
      const translatedText = response.text?.trim();
      if (!translatedText) {
        throw new ProviderError("PROVIDER_UNAVAILABLE", "Translation provider returned an empty result.");
      }
      return {
        translatedText,
        detectedSourceLanguage: input.sourceLanguage && input.sourceLanguage !== "auto"
          ? input.sourceLanguage
          : undefined,
        provider: "gemini",
        model
      };
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      throw new ProviderError("PROVIDER_UNAVAILABLE", "Translation provider is unavailable.");
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }
}

type GoogleTranslateResponse = {
  data?: {
    translations?: Array<{
      translatedText?: string;
      detectedSourceLanguage?: string;
    }>;
  };
};

export class GoogleCloudTranslationProvider implements TranslationProvider {
  constructor(private readonly fetcher: typeof fetch = fetch) {}

  getCapabilities(): TranslationCapabilities {
    return capabilities;
  }

  async translate(input: TranslationInput): Promise<TranslationResult> {
    validateInput(input);
    const apiKey = process.env.GOOGLE_TRANSLATE_API_KEY;
    if (!apiKey) {
      throw new ProviderError("PROVIDER_NOT_CONFIGURED", "Google Cloud Translation API key is not configured.");
    }
    const model = process.env.GOOGLE_TRANSLATE_MODEL || "v2";
    const url = new URL("https://translation.googleapis.com/language/translate/v2");
    url.searchParams.set("key", apiKey);
    const sourceLanguage = input.sourceLanguage && input.sourceLanguage !== "auto"
      ? input.sourceLanguage
      : undefined;
    try {
      const response = await this.fetcher(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          q: input.text,
          target: input.targetLanguage,
          ...(sourceLanguage ? { source: sourceLanguage } : {}),
          format: "text"
        }),
        signal: AbortSignal.timeout(30_000)
      });
      if (!response.ok) {
        throw new ProviderError("PROVIDER_UNAVAILABLE", "Google Cloud Translation is unavailable.");
      }
      const body = await response.json() as GoogleTranslateResponse;
      const translation = body.data?.translations?.[0];
      if (!translation?.translatedText) {
        throw new ProviderError("PROVIDER_UNAVAILABLE", "Google Cloud Translation returned an empty result.");
      }
      return {
        translatedText: translation.translatedText,
        detectedSourceLanguage: translation.detectedSourceLanguage || sourceLanguage,
        provider: "google-cloud-translation",
        model
      };
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      if (error instanceof DOMException && error.name === "TimeoutError") {
        throw new ProviderError("TIMEOUT", "Translation timed out.");
      }
      throw new ProviderError("PROVIDER_UNAVAILABLE", "Google Cloud Translation is unavailable.");
    }
  }
}

type GoogleAppsScriptResponse = {
  translatedText?: string;
  detectedSourceLanguage?: string;
  error?: string;
};

export class GoogleAppsScriptTranslationProvider implements TranslationProvider {
  constructor(private readonly fetcher: typeof fetch = fetch) {}

  getCapabilities(): TranslationCapabilities {
    return capabilities;
  }

  async translate(input: TranslationInput): Promise<TranslationResult> {
    validateInput(input);
    const url = process.env.GOOGLE_APPS_SCRIPT_URL;
    const token = process.env.GOOGLE_APPS_SCRIPT_TOKEN;
    if (
      !url?.startsWith("https://script.google.com/macros/s/") ||
      !url.endsWith("/exec") ||
      !token
    ) {
      throw new ProviderError(
        "PROVIDER_NOT_CONFIGURED",
        "A valid Google Apps Script Web App URL and token are required."
      );
    }

    try {
      const response = await this.fetcher(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          text: input.text,
          sourceLanguage: input.sourceLanguage && input.sourceLanguage !== "auto"
            ? input.sourceLanguage
            : "",
          targetLanguage: input.targetLanguage,
          token
        }),
        signal: AbortSignal.timeout(30_000)
      });
      if (!response.ok) {
        throw new ProviderError("PROVIDER_UNAVAILABLE", "Google Apps Script Translation is unavailable.");
      }
      const body = await response.json() as GoogleAppsScriptResponse;
      if (body.error) {
        const message = body.error === "unauthorized"
          ? "Google Apps Script rejected the token. Verify GOOGLE_APPS_SCRIPT_TOKEN matches the TRANSLATION_API_TOKEN Script Property."
          : body.error === "invalid_request"
            ? "Google Apps Script rejected the request. Check the target language and input."
            : "Google Apps Script returned an error response.";
        throw new ProviderError("PROVIDER_UNAVAILABLE", message);
      }
      if (!body.translatedText?.trim()) {
        throw new ProviderError(
          "PROVIDER_UNAVAILABLE",
          `Google Apps Script response must contain a non-empty top-level translatedText; received fields: ${Object.keys(body).slice(0, 10).join(", ")}.`
        );
      }
      return {
        translatedText: body.translatedText,
        detectedSourceLanguage: body.detectedSourceLanguage ||
          (input.sourceLanguage && input.sourceLanguage !== "auto" ? input.sourceLanguage : undefined),
        provider: "google-apps-script",
        model: "LanguageApp"
      };
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      if (error instanceof DOMException && error.name === "TimeoutError") {
        throw new ProviderError("TIMEOUT", "Translation timed out.");
      }
      throw new ProviderError("PROVIDER_UNAVAILABLE", "Google Apps Script Translation is unavailable.");
    }
  }
}

export class MockTranslationProvider implements TranslationProvider {
  getCapabilities(): TranslationCapabilities {
    return capabilities;
  }

  async translate(input: TranslationInput): Promise<TranslationResult> {
    validateInput(input);
    if (process.env.NODE_ENV === "production") {
      throw new ProviderError("PROVIDER_UNAVAILABLE", "Mock provider is disabled in production.");
    }
    return {
      translatedText: `[MOCK ${input.targetLanguage}] ${input.text}`,
      detectedSourceLanguage: input.sourceLanguage,
      provider: "mock",
      model: "test-fixture"
    };
  }
}

export function getTranslationProvider(): TranslationProvider {
  const configuredProvider = process.env.TRANSLATION_PROVIDER || "gemini";
  if (configuredProvider === "mock" && process.env.NODE_ENV !== "production") {
    return new MockTranslationProvider();
  }
  if (configuredProvider === "gemini") return new GeminiTranslationProvider();
  if (configuredProvider === "google-cloud-translation") {
    return new GoogleCloudTranslationProvider();
  }
  if (configuredProvider === "google-apps-script") {
    return new GoogleAppsScriptTranslationProvider();
  }
  throw new ProviderError("PROVIDER_UNAVAILABLE", "Configured translation provider is unsupported.");
}

export { translateWithProtections } from "./protected-translation.js";
