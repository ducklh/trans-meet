package io.transmeet.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.content;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.method;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.requestTo;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withSuccess;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withStatus;

import com.fasterxml.jackson.databind.ObjectMapper;
import io.transmeet.config.TransMeetProperties;
import io.transmeet.repository.SensitiveTermRepository;
import java.net.URI;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.test.web.client.MockRestServiceServer;
import org.springframework.web.client.RestClient;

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

    @Test
    void appsScriptProviderSendsSharedTokenAndUsesLanguageAppResponse() {
        TransMeetProperties properties = mock(TransMeetProperties.class);
        when(properties.translation()).thenReturn(new TransMeetProperties.Translation(
                "google-apps-script", "[]", null, null, null, null, null,
                "https://script.google.com/macros/s/test/exec", "test-token", 20000));
        SensitiveTermRepository sensitiveTerms = mock(SensitiveTermRepository.class);
        when(sensitiveTerms.findAllByOrderByCreatedAtDesc()).thenReturn(List.of());

        RestClient.Builder clientBuilder = RestClient.builder();
        MockRestServiceServer server = MockRestServiceServer.bindTo(clientBuilder).build();
        URI contentUrl = URI.create("https://script.googleusercontent.com/macros/echo?content-key=one-time");
        server.expect(requestTo("https://script.google.com/macros/s/test/exec"))
                .andExpect(method(org.springframework.http.HttpMethod.POST))
                .andExpect(content().json("""
                        {
                          "text": "Hello",
                          "sourceLanguage": "",
                          "targetLanguage": "vi",
                          "token": "test-token"
                        }
                        """))
                .andRespond(withStatus(HttpStatus.FOUND).location(contentUrl));
        server.expect(requestTo(contentUrl))
                .andExpect(method(org.springframework.http.HttpMethod.GET))
                .andRespond(withSuccess("""
                        {"translatedText":"Xin chào"}
                        """, MediaType.APPLICATION_JSON));

        TranslationService service = new TranslationService(
                properties, clientBuilder.build(), new ObjectMapper(), sensitiveTerms);
        TranslationResult result = service.translate(new TranslationInput("Hello", "auto", "vi"));

        assertEquals("Xin chào", result.translatedText());
        assertEquals("google-apps-script", result.provider());
        assertEquals("LanguageApp", result.model());
        server.verify();
    }

    @Test
    void appsScriptTokenRejectionExplainsWhichConfigurationMustMatch() {
        TransMeetProperties properties = mock(TransMeetProperties.class);
        when(properties.translation()).thenReturn(new TransMeetProperties.Translation(
                "google-apps-script", "[]", null, null, null, null, null,
                "https://script.google.com/macros/s/test/exec", "test-token", 20000));
        SensitiveTermRepository sensitiveTerms = mock(SensitiveTermRepository.class);
        when(sensitiveTerms.findAllByOrderByCreatedAtDesc()).thenReturn(List.of());

        RestClient.Builder clientBuilder = RestClient.builder();
        MockRestServiceServer server = MockRestServiceServer.bindTo(clientBuilder).build();
        server.expect(requestTo("https://script.google.com/macros/s/test/exec"))
                .andRespond(withSuccess("""
                        {"error":"unauthorized"}
                        """, MediaType.APPLICATION_JSON));
        TranslationService service = new TranslationService(
                properties, clientBuilder.build(), new ObjectMapper(), sensitiveTerms);

        TranslationFailure failure = assertThrows(
                TranslationFailure.class,
                () -> service.translate(new TranslationInput("Hello", "en", "vi")));

        assertTrue(failure.getMessage().contains("GOOGLE_APPS_SCRIPT_TOKEN"));
        assertTrue(failure.getMessage().contains("TRANSLATION_API_TOKEN"));
        server.verify();
    }

    @Test
    void appsScriptInvalidResultReportsResponseShapeWithoutExposingValues() {
        TransMeetProperties properties = mock(TransMeetProperties.class);
        when(properties.translation()).thenReturn(new TransMeetProperties.Translation(
                "google-apps-script", "[]", null, null, null, null, null,
                "https://script.google.com/macros/s/test/exec", "test-token", 20000));
        SensitiveTermRepository sensitiveTerms = mock(SensitiveTermRepository.class);
        when(sensitiveTerms.findAllByOrderByCreatedAtDesc()).thenReturn(List.of());

        RestClient.Builder clientBuilder = RestClient.builder();
        MockRestServiceServer server = MockRestServiceServer.bindTo(clientBuilder).build();
        server.expect(requestTo("https://script.google.com/macros/s/test/exec"))
                .andRespond(withSuccess("""
                        {"result":"do-not-leak-this"}
                        """, MediaType.APPLICATION_JSON));
        TranslationService service = new TranslationService(
                properties, clientBuilder.build(), new ObjectMapper(), sensitiveTerms);

        TranslationFailure failure = assertThrows(
                TranslationFailure.class,
                () -> service.translate(new TranslationInput("Hello", "en", "vi")));

        assertTrue(failure.getMessage().contains("[result]"));
        assertFalse(failure.getMessage().contains("do-not-leak-this"));
        server.verify();
    }

    @Test
    void appsScriptDoesNotFollowRedirectsOutsideGoogleContentService() {
        TransMeetProperties properties = mock(TransMeetProperties.class);
        when(properties.translation()).thenReturn(new TransMeetProperties.Translation(
                "google-apps-script", "[]", null, null, null, null, null,
                "https://script.google.com/macros/s/test/exec", "test-token", 20000));
        SensitiveTermRepository sensitiveTerms = mock(SensitiveTermRepository.class);
        when(sensitiveTerms.findAllByOrderByCreatedAtDesc()).thenReturn(List.of());

        RestClient.Builder clientBuilder = RestClient.builder();
        MockRestServiceServer server = MockRestServiceServer.bindTo(clientBuilder).build();
        server.expect(requestTo("https://script.google.com/macros/s/test/exec"))
                .andRespond(withStatus(HttpStatus.FOUND)
                        .location(URI.create("https://example.com/collect")));
        TranslationService service = new TranslationService(
                properties, clientBuilder.build(), new ObjectMapper(), sensitiveTerms);

        TranslationFailure failure = assertThrows(
                TranslationFailure.class,
                () -> service.translate(new TranslationInput("Hello", "en", "vi")));

        assertTrue(failure.getMessage().contains("invalid content redirect"));
        server.verify();
    }
}
