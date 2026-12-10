package io.transmeet.service;

import com.fasterxml.jackson.databind.ObjectMapper;
import io.transmeet.config.TransMeetProperties;
import io.transmeet.entity.RoomEntity;
import io.transmeet.entity.RoomMemberEntity;
import io.transmeet.exception.ApiException;
import io.transmeet.repository.RoomMemberRepository;
import io.transmeet.repository.RoomRepository;
import java.time.Instant;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;

@Service
public class SpeechRecognitionService {
    private static final int MAX_CHAT_LENGTH = 2000;
    private static final Map<String, String> GEMINI_LANGUAGES = Map.of(
            "en", "en-US",
            "vi", "vi-VN",
            "ja", "ja-JP",
            "ko", "ko-KR",
            "zh", "zh-CN",
            "fr", "fr-FR",
            "de", "de-DE",
            "es", "es-ES");

    private final TransMeetProperties properties;
    private final RoomRepository rooms;
    private final RoomMemberRepository members;
    private final RoomOperations operations;
    private final RoomApplicationService roomApplicationService;
    private final ObjectMapper objectMapper;

    public SpeechRecognitionService(
            TransMeetProperties properties,
            RoomRepository rooms,
            RoomMemberRepository members,
            RoomOperations operations,
            RoomApplicationService roomApplicationService,
            ObjectMapper objectMapper) {
        this.properties = properties;
        this.rooms = rooms;
        this.members = members;
        this.operations = operations;
        this.roomApplicationService = roomApplicationService;
        this.objectMapper = objectMapper;
    }

    public SpeechStream start(String roomId, String userId, String audioSource) {
        if (!"microphone".equals(audioSource) && !"system_audio".equals(audioSource)) {
            throw invalid("Speech audio source is invalid.");
        }
        RoomMemberEntity member = authorizedMember(roomId, userId, audioSource);
        TransMeetProperties.Translation translation = properties.translation();
        if (translation.geminiApiKey() == null || translation.geminiApiKey().isBlank()) {
            throw new SpeechProcessingException("PROVIDER_NOT_CONFIGURED",
                    "Gemini API key is required for realtime speech processing.");
        }
        String language = geminiLanguage(member.sourceLanguage);
        SpeechStream stream = new SpeechStream(roomId, userId, audioSource);
        GeminiLiveSpeechSession session = GeminiLiveSpeechSession.connect(
                translation.geminiApiKey(),
                translation.geminiSttModel(),
                language,
                objectMapper,
                stream::onTranscript,
                stream::onProviderError);
        stream.attach(session);
        return stream;
    }

    public boolean isAuthorized(String roomId, String userId, String audioSource) {
        try {
            authorizedMember(roomId, userId, audioSource);
            return true;
        } catch (ApiException exception) {
            return false;
        }
    }

    private RoomMemberEntity authorizedMember(String roomId, String userId, String audioSource) {
        RoomEntity room = rooms.findById(roomId).orElse(null);
        RoomMemberEntity member = members.findByRoomIdAndUserId(roomId, userId).orElse(null);
        LocalDateTime now = AuthService.utcNow();
        boolean consented = member != null && ("microphone".equals(audioSource)
                ? member.sttConsent : "system_audio".equals(audioSource) && member.systemAudioConsent);
        if (room == null || room.closedAt != null || !room.expiresAt.isAfter(now) || !room.realtimeEnabled
                || member == null || !"approved".equals(member.status) || member.leftAt != null || !consented) {
            throw new ApiException(HttpStatus.FORBIDDEN, "FORBIDDEN",
                    "Speech recognition is not enabled for this member.");
        }
        return member;
    }

    private String geminiLanguage(String sourceLanguage) {
        if (sourceLanguage == null) return null;
        String language = GEMINI_LANGUAGES.get(sourceLanguage);
        if (language == null) {
            throw new SpeechProcessingException("PROVIDER_NOT_CONFIGURED",
                    "The selected language is not supported for speech recognition.");
        }
        return language;
    }

    private void publishError(String roomId, String userId, String utteranceId, String code) {
        Map<String, Object> event = new LinkedHashMap<>();
        event.put("type", "speech-error");
        event.put("speakerId", userId);
        if (utteranceId != null) event.put("utteranceId", utteranceId);
        event.put("code", code);
        operations.publish(roomId, "events", event);
    }

    private ApiException invalid(String message) {
        return new ApiException(HttpStatus.BAD_REQUEST, "INVALID_REQUEST", message);
    }

    public final class SpeechStream implements AutoCloseable {
        private final String roomId;
        private final String userId;
        private final String audioSource;
        private final ExecutorService finalizedSpeech;
        private final AtomicReference<String> utteranceId = new AtomicReference<>();
        private final AtomicInteger revision = new AtomicInteger();
        private final AtomicBoolean closed = new AtomicBoolean();
        private volatile GeminiLiveSpeechSession provider;

        private SpeechStream(String roomId, String userId, String audioSource) {
            this.roomId = roomId;
            this.userId = userId;
            this.audioSource = audioSource;
            finalizedSpeech = Executors.newSingleThreadExecutor(task -> {
                Thread thread = new Thread(task, "speech-finalize-" + roomId);
                thread.setDaemon(true);
                return thread;
            });
        }

        private void attach(GeminiLiveSpeechSession session) {
            provider = session;
        }

        public void sendAudio(byte[] pcm) {
            if (pcm == null || pcm.length < 2 || pcm.length > 32_000 || pcm.length % 2 != 0) {
                throw invalid("Speech audio frame must be 16-bit PCM and no larger than 32 KB.");
            }
            GeminiLiveSpeechSession current = provider;
            if (current == null) {
                throw new SpeechProcessingException("PROVIDER_UNAVAILABLE",
                        "Realtime speech provider is not ready.");
            }
            current.sendAudio(pcm);
        }

        private void onTranscript(GeminiLiveSpeechSession.TranscriptUpdate update) {
            if (closed.get()) return;
            if (!isAuthorized(roomId, userId, audioSource)) return;
            String id = utteranceId.updateAndGet(current -> current == null ? UUID.randomUUID().toString() : current);
            int currentRevision = revision.incrementAndGet();
            operations.publish(roomId, "events", Map.of(
                    "type", "speech-transcript",
                    "speakerId", userId,
                    "audioSource", audioSource,
                    "utteranceId", id,
                    "revision", currentRevision,
                    "sourceText", update.text(),
                    "isFinal", update.isFinal(),
                    "createdAt", Instant.now().toString()));
            if (!update.isFinal()) return;

            utteranceId.compareAndSet(id, null);
            revision.set(0);
            List<FinalizedMessage> messages = splitTranscript(update.text(), MAX_CHAT_LENGTH);
            if (!messages.isEmpty()) {
                messages.set(0, new FinalizedMessage(id, messages.get(0).text()));
            }
            finalizedSpeech.execute(() -> {
                for (FinalizedMessage message : messages) {
                    if (closed.get() || !isAuthorized(roomId, userId, audioSource)) return;
                    operations.publish(roomId, "events", Map.of(
                            "type", "speech-translation",
                            "speakerId", userId,
                            "audioSource", audioSource,
                            "utteranceId", message.utteranceId(),
                            "sourceText", message.text(),
                            "createdAt", Instant.now().toString()));
                    try {
                        roomApplicationService.sendSpeechChat(
                                roomId, userId, message.text(), message.utteranceId(), audioSource);
                    } catch (RuntimeException exception) {
                        String code = exception instanceof SpeechProcessingException speechError
                                ? speechError.code()
                                : exception instanceof ApiException apiException
                                        ? apiException.code() : "PROVIDER_UNAVAILABLE";
                        publishError(roomId, userId, message.utteranceId(), code);
                    }
                }
            });
        }

        private void onProviderError(SpeechProcessingException error) {
            if (closed.get()) return;
            String currentId = utteranceId.get();
            publishError(roomId, userId, currentId, error.code());
        }

        @Override
        public void close() {
            if (!closed.compareAndSet(false, true)) return;
            GeminiLiveSpeechSession current = provider;
            provider = null;
            if (current != null) current.close();
            finalizedSpeech.shutdownNow();
            try {
                finalizedSpeech.awaitTermination(2, TimeUnit.SECONDS);
            } catch (InterruptedException exception) {
                Thread.currentThread().interrupt();
            }
        }
    }

    static List<FinalizedMessage> splitTranscript(String text, int maxLength) {
        if (maxLength < 1) throw new IllegalArgumentException("Maximum transcript length must be positive.");
        List<FinalizedMessage> messages = new ArrayList<>();
        String remaining = text == null ? "" : text.trim();
        if (remaining.isEmpty()) return messages;
        while (remaining.length() > maxLength) {
            int splitAt = maxLength;
            if (Character.isHighSurrogate(remaining.charAt(splitAt - 1))
                    && Character.isLowSurrogate(remaining.charAt(splitAt))) splitAt--;
            int boundary = -1;
            for (int i = splitAt - 1; i >= maxLength / 2; i--) {
                if (Character.isWhitespace(remaining.charAt(i)) || ".,!?;。！？".indexOf(remaining.charAt(i)) >= 0) {
                    boundary = i + 1;
                    break;
                }
            }
            if (boundary > 0) splitAt = boundary;
            String chunk = remaining.substring(0, splitAt).trim();
            if (chunk.isEmpty()) throw new IllegalStateException("Could not split speech transcript.");
            messages.add(new FinalizedMessage(UUID.randomUUID().toString(), chunk));
            remaining = remaining.substring(splitAt).trim();
        }
        if (!remaining.isEmpty()) messages.add(new FinalizedMessage(UUID.randomUUID().toString(), remaining));
        return messages;
    }

    record FinalizedMessage(String utteranceId, String text) {}
}
