package io.transmeet;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.transmeet.exception.ApiException;
import io.transmeet.service.AuthService;
import io.transmeet.service.RoomOperations;
import io.transmeet.service.SessionContext;
import io.transmeet.service.SpeechProcessingException;
import io.transmeet.service.SpeechRecognitionService;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.web.socket.BinaryMessage;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketSession;
import org.springframework.web.socket.handler.AbstractWebSocketHandler;

@Component
class RoomSpeechWebSocketHandler extends AbstractWebSocketHandler {
    private static final Logger logger = LoggerFactory.getLogger(RoomSpeechWebSocketHandler.class);

    private final AuthService auth;
    private final ObjectMapper objectMapper;
    private final SpeechRecognitionService speech;
    private final ConcurrentHashMap<String, Connection> connections = new ConcurrentHashMap<>();

    RoomSpeechWebSocketHandler(
            AuthService auth, ObjectMapper objectMapper, SpeechRecognitionService speech) {
        this.auth = auth;
        this.objectMapper = objectMapper;
        this.speech = speech;
    }

    @Override
    public void afterConnectionEstablished(WebSocketSession socket) {
        socket.setBinaryMessageSizeLimit(32_000);
        socket.setTextMessageSizeLimit(1_024);
        String roomId = attribute(socket, "roomId");
        String userId = attribute(socket, "userId");
        String sessionId = attribute(socket, "sessionId");
        if (roomId == null || userId == null || sessionId == null) {
            close(socket, CloseStatus.POLICY_VIOLATION);
            return;
        }
        connections.put(socket.getId(), new Connection(socket, roomId, userId, sessionId));
    }

    @Override
    protected void handleTextMessage(WebSocketSession socket, TextMessage message) {
        Connection connection = connections.get(socket.getId());
        if (connection == null) {
            close(socket, CloseStatus.POLICY_VIOLATION);
            return;
        }
        try {
            JsonNode request = objectMapper.readTree(message.getPayload());
            if ("stop".equals(text(request, "type"))) {
                close(socket, CloseStatus.NORMAL);
                return;
            }
            if (!"start".equals(text(request, "type")) || connection.stream != null) {
                close(socket, CloseStatus.POLICY_VIOLATION);
                return;
            }
            String audioSource = text(request, "audioSource");
            SessionContext current = auth.touchSessionId(connection.sessionId);
            if (current == null || !current.user().id.equals(connection.userId)) {
                close(socket, CloseStatus.POLICY_VIOLATION);
                return;
            }
            connection.stream = speech.start(connection.roomId, connection.userId, audioSource);
            connection.audioSource = audioSource;
            connection.lastAuthorizationCheck = System.currentTimeMillis();
            socket.sendMessage(new TextMessage("{\"type\":\"speech-ready\"}"));
        } catch (SpeechProcessingException exception) {
            sendError(socket, exception.code());
            close(socket, CloseStatus.SERVER_ERROR);
        } catch (ApiException exception) {
            sendError(socket, exception.code());
            close(socket, CloseStatus.POLICY_VIOLATION);
        } catch (RuntimeException exception) {
            logger.warn("Could not start speech stream for room {}", connection.roomId, exception);
            sendError(socket, "PROVIDER_UNAVAILABLE");
            close(socket, CloseStatus.SERVER_ERROR);
        } catch (IOException exception) {
            logger.warn("Could not send speech stream readiness for room {}", connection.roomId, exception);
            close(socket, CloseStatus.SERVER_ERROR);
        }
    }

    @Override
    protected void handleBinaryMessage(WebSocketSession socket, BinaryMessage message) {
        Connection connection = connections.get(socket.getId());
        if (connection == null || connection.stream == null) {
            close(socket, CloseStatus.POLICY_VIOLATION);
            return;
        }
        try {
            long now = System.currentTimeMillis();
            if (now - connection.lastAuthorizationCheck >= 500) {
                SessionContext current = auth.validateSessionId(connection.sessionId);
                if (current == null || !current.user().id.equals(connection.userId)
                        || !speech.isAuthorized(connection.roomId, connection.userId, connection.audioSource)) {
                    close(socket, CloseStatus.POLICY_VIOLATION);
                    return;
                }
                connection.lastAuthorizationCheck = now;
            }
            ByteBuffer payload = message.getPayload().asReadOnlyBuffer();
            byte[] pcm = new byte[payload.remaining()];
            payload.get(pcm);
            connection.stream.sendAudio(pcm);
        } catch (SpeechProcessingException exception) {
            sendError(socket, exception.code());
            close(socket, CloseStatus.SERVER_ERROR);
        } catch (RuntimeException exception) {
            logger.warn("Could not process speech audio for room {}", connection.roomId, exception);
            sendError(socket, "PROVIDER_UNAVAILABLE");
            close(socket, CloseStatus.SERVER_ERROR);
        }
    }

    @Override
    public void afterConnectionClosed(WebSocketSession socket, CloseStatus status) {
        Connection connection = connections.remove(socket.getId());
        if (connection != null && connection.stream != null) connection.stream.close();
    }

    @Override
    public void handleTransportError(WebSocketSession socket, Throwable exception) {
        Connection connection = connections.get(socket.getId());
        logger.warn("Speech WebSocket transport failed for room {}",
                connection == null ? "unknown" : connection.roomId, exception);
        close(socket, CloseStatus.SERVER_ERROR);
    }

    @Scheduled(fixedRate = 30_000)
    void expireInvalidSessions() {
        for (Map.Entry<String, Connection> entry : connections.entrySet()) {
            Connection connection = entry.getValue();
            try {
                SessionContext current = auth.validateSessionId(connection.sessionId);
                if (current == null || !current.user().id.equals(connection.userId)
                        || (connection.stream != null && !speech.isAuthorized(
                                connection.roomId, connection.userId, connection.audioSource))) {
                    close(connection.socket, CloseStatus.POLICY_VIOLATION);
                }
            } catch (RuntimeException exception) {
                logger.error("Could not validate speech connection {}", entry.getKey(), exception);
                close(connection.socket, CloseStatus.SERVER_ERROR);
            }
        }
    }

    private void sendError(WebSocketSession socket, String code) {
        try {
            if (socket.isOpen()) {
                socket.sendMessage(new TextMessage(objectMapper.writeValueAsString(
                        Map.of("type", "speech-error", "code", code))));
            }
        } catch (IOException exception) {
            logger.warn("Could not send speech error for connection {}", socket.getId(), exception);
        }
    }

    private void close(WebSocketSession socket, CloseStatus status) {
        Connection connection = connections.remove(socket.getId());
        if (connection != null && connection.stream != null) connection.stream.close();
        try {
            if (socket.isOpen()) socket.close(status);
        } catch (IOException exception) {
            logger.warn("Could not close speech WebSocket connection {}", socket.getId(), exception);
        }
    }

    private String attribute(WebSocketSession socket, String key) {
        Object value = socket.getAttributes().get(key);
        return value instanceof String text ? text : null;
    }

    private String text(JsonNode node, String key) {
        JsonNode value = node.get(key);
        return value != null && value.isTextual() ? value.textValue() : null;
    }

    private static final class Connection {
        private final WebSocketSession socket;
        private final String roomId;
        private final String userId;
        private final String sessionId;
        private volatile SpeechRecognitionService.SpeechStream stream;
        private volatile String audioSource;
        private volatile long lastAuthorizationCheck;

        private Connection(WebSocketSession socket, String roomId, String userId, String sessionId) {
            this.socket = socket;
            this.roomId = roomId;
            this.userId = userId;
            this.sessionId = sessionId;
        }
    }
}
