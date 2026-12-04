import type { TranslationInput, TranslationProvider, TranslationResult } from "./index.js";
import { ProviderError } from "./index.js";

type GlossaryEntry = {
  source: string;
  targetLanguage: string;
  translation: string;
};

function captureValue(match: string[]): { value: string; start: number; end: number } {
  const rawValue = match[1]!;
  const value = rawValue.trim();
  if (!value || /\[(?:MASK|TERM)_\d+\]/i.test(value)) {
    return { value: "", start: 0, end: 0 };
  }
  const start = match[0]!.lastIndexOf(rawValue) + rawValue.indexOf(value);
  return { value, start, end: start + value.length };
}

function isGlossaryEntry(entry: unknown): entry is GlossaryEntry {
  if (typeof entry !== "object" || entry === null) return false;
  const value = entry as Record<string, unknown>;
  return typeof value.source === "string" &&
    value.source.trim().length > 0 &&
    value.source.length <= 100 &&
    typeof value.targetLanguage === "string" &&
    typeof value.translation === "string" &&
    value.translation.trim().length > 0 &&
    value.translation.length <= 100;
}

function getGlossary(): GlossaryEntry[] {
  const configured = process.env.TRANSLATION_GLOSSARY;
  if (!configured) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(configured);
  } catch {
    throw new ProviderError("INVALID_INPUT", "TRANSLATION_GLOSSARY must be a JSON array.");
  }
  if (
    !Array.isArray(parsed) ||
    parsed.length > 200 ||
    !parsed.every(isGlossaryEntry)
  ) {
    throw new ProviderError("INVALID_INPUT", "TRANSLATION_GLOSSARY entries must define source, targetLanguage, and translation.");
  }
  return parsed as GlossaryEntry[];
}

function replaceMatches(
  text: string,
  pattern: RegExp,
  values: Map<string, string>,
  prefix: "MASK" | "TERM",
  replacementForMatch: (match: string[]) => {
    value: string;
    start: number;
    end: number;
    restoreValue?: string;
  } =
    (match) => ({ value: match[0]!, start: 0, end: match[0]!.length })
): string {
  return text.replace(pattern, (...args: unknown[]) => {
    const fullMatch = args[0] as string;
    const captures = args.slice(1).filter((value): value is string => typeof value === "string");
    const match = [fullMatch, ...captures];
    const replacement = replacementForMatch(match);
    if (!replacement.value) return fullMatch;
    const placeholder = `[${prefix}_${values.size + 1}]`;
    values.set(placeholder, replacement.restoreValue ?? replacement.value);
    return `${fullMatch.slice(0, replacement.start)}${placeholder}${fullMatch.slice(replacement.end)}`;
  });
}

function maskSensitiveData(text: string, values: Map<string, string>): string {
  let result = replaceMatches(
    text,
    /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/giu,
    values,
    "MASK"
  );
  result = replaceMatches(
    result,
    /(?<![\p{L}\p{N}])\+?\d[\d\s().-]{5,}\d(?![\p{L}\p{N}])/gu,
    values,
    "MASK",
    (match) => (match[0]!.match(/\d/g)?.length || 0) >= 8
      ? { value: match[0]!, start: 0, end: match[0]!.length }
      : { value: "", start: 0, end: 0 }
  );
  result = replaceMatches(
    result,
    /(?:full name|name|họ tên|tên đầy đủ|account holder)\s*[:=]\s*([^\n,;]+)/giu,
    values,
    "MASK",
    captureValue
  );
  result = replaceMatches(
    result,
    /(?:bank account|account number|số tài khoản|tài khoản)\s*[:=]\s*([A-Z0-9 -]{6,})/giu,
    values,
    "MASK",
    captureValue
  );
  result = replaceMatches(
    result,
    /(?:\b(?:passport(?: number)?|national id|identity(?: card| number)?|id number|tax id|cccd|cmnd)\b|mã định danh|số định danh|căn cước(?: công dân)?|chứng minh nhân dân)\s*[:=#]\s*([A-Z0-9-]{6,})/giu,
    values,
    "MASK",
    captureValue
  );
  return replaceMatches(
    result,
    /(?:\b(?:e-?mail|phone|mobile|telephone|tel|address|date of birth|dob|credit card|debit card|card number)\b|số điện thoại|điện thoại|địa chỉ|ngày sinh|số thẻ|thẻ tín dụng|thẻ ghi nợ)\s*[:=#]\s*([^\n,;]+)/giu,
    values,
    "MASK",
    captureValue
  );
}

function protectGlossaryTerms(
  text: string,
  targetLanguage: string,
  glossary: GlossaryEntry[],
  values: Map<string, string>
): string {
  let result = text;
  for (const entry of glossary
    .filter((item) => item.targetLanguage === targetLanguage)
    .sort((left, right) => right.source.length - left.source.length)) {
    const escaped = entry.source.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    result = replaceMatches(
      result,
      new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, "giu"),
      values,
      "TERM",
      (match) => ({
        value: match[0]!,
        start: 0,
        end: match[0]!.length,
        restoreValue: entry.translation
      })
    );
  }
  return result;
}

function restorePlaceholders(text: string, values: Map<string, string>): string {
  let result = text;
  for (const [placeholder, value] of values) {
    const occurrences = result.split(placeholder).length - 1;
    if (occurrences !== 1) {
      throw new ProviderError("PROVIDER_UNAVAILABLE", "Translation provider did not preserve protected placeholders.");
    }
    result = result.replace(placeholder, value);
  }
  if (/\[(?:MASK|TERM)_\d+\]/.test(result)) {
    throw new ProviderError("PROVIDER_UNAVAILABLE", "Translation provider returned an unknown protected placeholder.");
  }
  return result;
}

export async function translateWithProtections(
  provider: TranslationProvider,
  input: TranslationInput
): Promise<TranslationResult> {
  if (/\[(?:MASK|TERM)_\d+\]/i.test(input.text)) {
    throw new ProviderError("INVALID_INPUT", "Text cannot contain reserved [MASK_n] or [TERM_n] placeholders.");
  }
  const values = new Map<string, string>();
  const glossaryProtected = protectGlossaryTerms(input.text, input.targetLanguage, getGlossary(), values);
  const protectedText = maskSensitiveData(glossaryProtected, values);
  const result = await provider.translate({ ...input, text: protectedText });
  return {
    ...result,
    translatedText: restorePlaceholders(result.translatedText, values)
  };
}
