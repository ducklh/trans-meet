package io.transmeet.service;

public record TranslationResult(String translatedText, String detectedSourceLanguage, String provider, String model) {}
