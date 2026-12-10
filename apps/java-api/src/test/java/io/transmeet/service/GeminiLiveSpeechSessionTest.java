package io.transmeet.service;

import static org.junit.jupiter.api.Assertions.assertEquals;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.Base64;
import java.util.List;
import org.junit.jupiter.api.Test;

class GeminiLiveSpeechSessionTest {
    private final ObjectMapper objectMapper = new ObjectMapper();

    @Test
    void setupConfiguresLiveTranscriptionAndSelectedLanguage() throws Exception {
        JsonNode setup = objectMapper.readTree(GeminiLiveSpeechSession.setupMessage(
                objectMapper, "gemini-3.5-transcribe-live", List.of("vi-VN")));

        assertEquals("models/gemini-3.5-transcribe-live", setup.path("setup").path("model").asText());
        assertEquals("TEXT", setup.path("setup").path("generationConfig")
                .path("responseModalities").get(0).asText());
        assertEquals("vi-VN", setup.path("setup").path("inputAudioTranscription")
                .path("languageCodes").get(0).asText());
    }

    @Test
    void audioFramesUseBase64PcmAtSixteenKilohertz() throws Exception {
        byte[] pcm = new byte[] { 0, 1, 2, 3 };
        JsonNode message = objectMapper.readTree(GeminiLiveSpeechSession.audioMessage(pcm, objectMapper));

        assertEquals("audio/pcm;rate=16000", message.path("realtimeInput").path("audio").path("mimeType").asText());
        assertEquals(Base64.getEncoder().encodeToString(pcm),
                message.path("realtimeInput").path("audio").path("data").asText());
    }
}
