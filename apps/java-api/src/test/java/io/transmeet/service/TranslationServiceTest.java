package io.transmeet.service;

import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.Test;

class TranslationServiceTest {
    @Test
    void geminiInstructionPinsVietnameseSourceAndJapaneseTarget() {
        String instruction = TranslationService.geminiSystemInstruction(
                new TranslationInput("Xin chào", "vi", "ja"));

        assertTrue(instruction.contains("source language is Vietnamese (language code vi)"));
        assertTrue(instruction.contains("into Japanese (language code ja)"));
        assertTrue(instruction.contains("output must be entirely in Japanese"));
        assertTrue(instruction.contains("do not use any other language"));
    }

    @Test
    void geminiInstructionKeepsAutoDetectionButStillPinsTarget() {
        String instruction = TranslationService.geminiSystemInstruction(
                new TranslationInput("Hello", null, "vi"));

        assertTrue(instruction.contains("Detect the source language automatically"));
        assertTrue(instruction.contains("into Vietnamese (language code vi)"));
        assertTrue(instruction.contains("output must be entirely in Vietnamese"));
    }
}
