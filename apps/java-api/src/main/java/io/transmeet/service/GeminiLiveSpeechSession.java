package io.transmeet.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.WebSocket;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Consumer;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

final class GeminiLiveSpeechSession implements AutoCloseable, WebSocket.Listener {
    private static final String ENDPOINT =
            "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta."
                    + "GenerativeService.BidiGenerateContent?key=";
    private static final HttpClient HTTP = HttpClient.newHttpClient();
    private static final Logger logger = LoggerFactory.getLogger(GeminiLiveSpeechSession.class);

    private final ObjectMapper objectMapper;
    private final String model;
    private final List<String> languageCodes;
    private final Consumer<TranscriptUpdate> onTranscript;
    private final Consumer<SpeechProcessingException> onError;
    private final CompletableFuture<Void> setupComplete = new CompletableFuture<>();
    private final AtomicBoolean closeRequested = new AtomicBoolean();
    private final AtomicBoolean errorNotified = new AtomicBoolean();
    private final StringBuilder messageBuffer = new StringBuilder();
    private final Object sendLock = new Object();
    private volatile CompletableFuture<WebSocket> connecting;
    private volatile WebSocket socket;

    private GeminiLiveSpeechSession(
            ObjectMapper objectMapper,
            String model,
            List<String> languageCodes,
            Consumer<TranscriptUpdate> onTranscript,
            Consumer<SpeechProcessingException> onError) {
        this.objectMapper = objectMapper;
        this.model = model;
        this.languageCodes = languageCodes;
        this.onTranscript = onTranscript;
        this.onError = onError;
    }

    static GeminiLiveSpeechSession connect(
            String apiKey,
            String model,
            String language,
            ObjectMapper objectMapper,
            Consumer<TranscriptUpdate> onTranscript,
            Consumer<SpeechProcessingException> onError) {
        if (apiKey == null || apiKey.isBlank()) {
            throw new SpeechProcessingException("PROVIDER_NOT_CONFIGURED",
                    "Gemini API key is required for realtime speech processing.");
        }
        if (model == null || !model.matches("[A-Za-z0-9._-]+")) {
            throw new SpeechProcessingException("PROVIDER_NOT_CONFIGURED",
                    "Gemini realtime speech model is invalid.");
        }

        List<String> languageCodes = language == null ? List.of() : List.of(language);
        GeminiLiveSpeechSession session =
                new GeminiLiveSpeechSession(objectMapper, model, languageCodes, onTranscript, onError);
        try {
            URI uri = URI.create(ENDPOINT + URLEncoder.encode(apiKey, StandardCharsets.UTF_8));
            session.connecting = HTTP.newWebSocketBuilder()
                    .connectTimeout(Duration.ofSeconds(15))
                    .buildAsync(uri, session);
            session.socket = session.connecting.get(15, TimeUnit.SECONDS);
            session.setupComplete.get(20, TimeUnit.SECONDS);
            return session;
        } catch (Exception exception) {
            session.close();
            throw new SpeechProcessingException("PROVIDER_UNAVAILABLE",
                    "Could not establish a Gemini realtime speech session.", exception);
        }
    }

    void sendAudio(byte[] pcm) {
        WebSocket current = socket;
        if (current == null || current.isOutputClosed() || closeRequested.get()) {
            throw new SpeechProcessingException("PROVIDER_UNAVAILABLE",
                    "Gemini realtime speech session is not available.");
        }
        try {
            String message = audioMessage(pcm, objectMapper);
            synchronized (sendLock) {
                current.sendText(message, true).get(2, TimeUnit.SECONDS);
            }
        } catch (Exception exception) {
            throw new SpeechProcessingException("PROVIDER_UNAVAILABLE",
                    "Could not send audio to the realtime speech provider.", exception);
        }
    }

    @Override
    public void close() {
        if (!closeRequested.compareAndSet(false, true)) return;
        WebSocket current = socket;
        if (current == null) {
            CompletableFuture<WebSocket> pending = connecting;
            if (pending != null) pending.cancel(true);
            return;
        }
        if (current.isOutputClosed()) return;
        try {
            synchronized (sendLock) {
                current.sendText("{\"realtimeInput\":{\"audioStreamEnd\":true}}", true)
                        .get(2, TimeUnit.SECONDS);
                current.sendClose(WebSocket.NORMAL_CLOSURE, "speech stream ended")
                        .get(2, TimeUnit.SECONDS);
            }
        } catch (Exception exception) {
            logger.warn("Could not close the Gemini realtime speech session cleanly.");
            current.abort();
        }
    }

    @Override
    public void onOpen(WebSocket webSocket) {
        socket = webSocket;
        webSocket.request(1);
        try {
            webSocket.sendText(setupMessage(objectMapper, model, languageCodes), true);
        } catch (Exception exception) {
            setupComplete.completeExceptionally(exception);
            notifyError(new SpeechProcessingException("PROVIDER_UNAVAILABLE",
                    "Could not configure the realtime speech provider.", exception));
        }
    }

    @Override
    public CompletableFuture<?> onText(WebSocket webSocket, CharSequence data, boolean last) {
        synchronized (messageBuffer) {
            messageBuffer.append(data);
            if (last) {
                String message = messageBuffer.toString();
                messageBuffer.setLength(0);
                handleMessage(message);
            }
        }
        webSocket.request(1);
        return CompletableFuture.completedFuture(null);
    }

    @Override
    public CompletableFuture<?> onClose(WebSocket webSocket, int statusCode, String reason) {
        if (!closeRequested.get()) {
            SpeechProcessingException error = new SpeechProcessingException("PROVIDER_UNAVAILABLE",
                    "Gemini realtime speech session closed unexpectedly.");
            setupComplete.completeExceptionally(error);
            notifyError(error);
        }
        return CompletableFuture.completedFuture(null);
    }

    @Override
    public void onError(WebSocket webSocket, Throwable error) {
        SpeechProcessingException failure = new SpeechProcessingException("PROVIDER_UNAVAILABLE",
                "Gemini realtime speech session failed.", error);
        setupComplete.completeExceptionally(failure);
        notifyError(failure);
    }

    private void handleMessage(String message) {
        try {
            JsonNode root = objectMapper.readTree(message);
            if (root.has("error")) {
                SpeechProcessingException error = new SpeechProcessingException("PROVIDER_UNAVAILABLE",
                        "Gemini realtime speech provider returned an error.");
                setupComplete.completeExceptionally(error);
                notifyError(error);
                return;
            }
            if (root.has("setupComplete")) {
                setupComplete.complete(null);
                return;
            }
            JsonNode content = root.path("serverContent");
            publishTranscript(content.path("interimInputTranscription"), false);
            publishTranscript(content.path("inputTranscription"), true);
        } catch (Exception exception) {
            SpeechProcessingException failure = new SpeechProcessingException("PROVIDER_UNAVAILABLE",
                    "Could not read the realtime speech provider response.", exception);
            setupComplete.completeExceptionally(failure);
            notifyError(failure);
        }
    }

    private void publishTranscript(JsonNode node, boolean isFinal) {
        JsonNode text = node.get("text");
        if (text == null || !text.isTextual() || text.textValue().isBlank()) return;
        onTranscript.accept(new TranscriptUpdate(text.textValue(), isFinal));
    }

    private void notifyError(SpeechProcessingException error) {
        if (!closeRequested.get() && errorNotified.compareAndSet(false, true)) onError.accept(error);
    }

    static String setupMessage(ObjectMapper mapper, String model, List<String> languageCodes) throws Exception {
        Map<String, Object> setup = Map.of(
                "model", "models/" + model,
                "generationConfig", Map.of("responseModalities", List.of("TEXT")),
                "inputAudioTranscription", Map.of("languageCodes", languageCodes));
        return mapper.writeValueAsString(Map.of("setup", setup));
    }

    static String audioMessage(byte[] pcm, ObjectMapper mapper) throws Exception {
        Map<String, Object> audio = Map.of(
                "data", Base64.getEncoder().encodeToString(pcm),
                "mimeType", "audio/pcm;rate=16000");
        return mapper.writeValueAsString(Map.of("realtimeInput", Map.of("audio", audio)));
    }

    record TranscriptUpdate(String text, boolean isFinal) {}
}
