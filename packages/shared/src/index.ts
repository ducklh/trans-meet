export const MAX_TRANSLATION_CHARS = 20_000;

export const supportedSourceLanguages = [
  { code: "auto", name: "Auto-detect" },
  { code: "en", name: "English" },
  { code: "vi", name: "Tiếng Việt" },
  { code: "ja", name: "日本語" },
  { code: "ko", name: "한국어" },
  { code: "zh", name: "中文" },
  { code: "fr", name: "Français" },
  { code: "de", name: "Deutsch" },
  { code: "es", name: "Español" }
] as const;

export type AppErrorCode =
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "INVALID_INPUT"
  | "RATE_LIMITED"
  | "PROVIDER_UNAVAILABLE"
  | "PROVIDER_NOT_CONFIGURED"
  | "TIMEOUT"
  | "NOT_FOUND"
  | "CONFLICT"
  | "INTERNAL";

export interface ApiError {
  error: {
    code: AppErrorCode;
    message: string;
    requestId: string;
  };
}
