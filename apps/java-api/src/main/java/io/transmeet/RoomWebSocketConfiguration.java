package io.transmeet;

import io.transmeet.service.*;

import io.transmeet.entity.*;
import io.transmeet.repository.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.net.URI;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.context.annotation.Configuration;
import org.springframework.data.redis.connection.RedisConnectionFactory;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.script.DefaultRedisScript;
import org.springframework.http.HttpHeaders;
import org.springframework.http.server.ServerHttpRequest;
import org.springframework.http.server.ServletServerHttpRequest;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketSession;
import org.springframework.web.socket.config.annotation.EnableWebSocket;
import org.springframework.web.socket.config.annotation.WebSocketConfigurer;
import org.springframework.web.socket.config.annotation.WebSocketHandlerRegistry;
import org.springframework.web.socket.handler.TextWebSocketHandler;
import org.springframework.web.socket.server.HandshakeInterceptor;
import org.springframework.data.redis.listener.ChannelTopic;
import org.springframework.data.redis.listener.RedisMessageListenerContainer;
import org.springframework.data.redis.connection.Message;
import org.springframework.data.redis.connection.MessageListener;
import org.springframework.context.annotation.Bean;
import org.springframework.scheduling.annotation.EnableScheduling;

@Configuration
@EnableWebSocket
@EnableScheduling
class RoomWebSocketConfiguration implements WebSocketConfigurer {
    private final RoomWebSocketHandler handler;
    private final RoomSpeechWebSocketHandler speechHandler;
    private final RoomWebSocketHandshakeInterceptor handshakeInterceptor;

    RoomWebSocketConfiguration(
            RoomWebSocketHandler handler,
            RoomSpeechWebSocketHandler speechHandler,
            RoomWebSocketHandshakeInterceptor handshakeInterceptor) {
        this.handler = handler;
        this.speechHandler = speechHandler;
        this.handshakeInterceptor = handshakeInterceptor;
    }

    @Override
    public void registerWebSocketHandlers(WebSocketHandlerRegistry registry) {
        org.springframework.web.socket.server.support.DefaultHandshakeHandler handshakeHandler =
                new org.springframework.web.socket.server.support.DefaultHandshakeHandler();
        handshakeHandler.setSupportedProtocols("trans-meet");
        registry.addHandler(handler, "/api/v1/rooms/{roomId}/events")
                .addInterceptors(handshakeInterceptor)
                .setAllowedOriginPatterns("*")
                .setHandshakeHandler(handshakeHandler);
        registry.addHandler(speechHandler, "/api/v1/rooms/{roomId}/speech")
                .addInterceptors(handshakeInterceptor)
                .setAllowedOriginPatterns("*")
                .setHandshakeHandler(handshakeHandler);
    }
}

@Configuration
class RoomWebSocketRedisConfiguration {
    @Bean
    RedisMessageListenerContainer redisMessageListenerContainer(RedisConnectionFactory connectionFactory) {
        RedisMessageListenerContainer container = new RedisMessageListenerContainer();
        container.setConnectionFactory(connectionFactory);
        return container;
    }
}

@Component
class RoomWebSocketHandshakeInterceptor implements HandshakeInterceptor {
    private static final DefaultRedisScript<String> TAKE_TICKET = new DefaultRedisScript<>(
            "local value = redis.call('GET', KEYS[1]); "
                    + "if value then redis.call('DEL', KEYS[1]); end; return value;",
            String.class);
    private final StringRedisTemplate redis;
    private final ObjectMapper objectMapper;
    private final AuthService auth;
    private final RoomRepository rooms;
    private final RoomMemberRepository members;
    private final io.transmeet.config.TransMeetProperties properties;

    RoomWebSocketHandshakeInterceptor(
            StringRedisTemplate redis,
            ObjectMapper objectMapper,
            AuthService auth,
            RoomRepository rooms,
            RoomMemberRepository members,
            io.transmeet.config.TransMeetProperties properties) {
        this.redis = redis;
        this.objectMapper = objectMapper;
        this.auth = auth;
        this.rooms = rooms;
        this.members = members;
        this.properties = properties;
    }

    @Override
    public boolean beforeHandshake(
            ServerHttpRequest request,
            org.springframework.http.server.ServerHttpResponse response,
            org.springframework.web.socket.WebSocketHandler handler,
            Map<String, Object> attributes) {
        String roomId = roomId(request.getURI());
        if (roomId == null) return false;
        String ticket = ticket(request.getHeaders());
        SessionContext session;
        if (ticket != null) {
            if (!ticket.matches("[A-Za-z0-9_-]{43}")) return false;
            String value = redis.execute(TAKE_TICKET, List.of("room:ws-ticket:" + AuthService.hash(ticket)));
            if (value == null) return false;
            JsonNode ticketData;
            try {
                ticketData = objectMapper.readTree(value);
            } catch (Exception exception) {
                return false;
            }
            if (!roomId.equals(text(ticketData, "roomId"))) return false;
            session = auth.resolveSessionId(text(ticketData, "sessionId"));
            if (session == null || !session.user().id.equals(text(ticketData, "userId"))) return false;
            if (!validOrigin(request, true)) return false;
        } else {
            if (!validOrigin(request, false)) return false;
            String cookie = null;
            if (request instanceof ServletServerHttpRequest servletRequest) {
                jakarta.servlet.http.Cookie[] cookies = servletRequest.getServletRequest().getCookies();
                if (cookies != null) {
                    for (jakarta.servlet.http.Cookie candidate : cookies) {
                        if (auth.sessionCookieName().equals(candidate.getName())) {
                            cookie = candidate.getValue();
                            break;
                        }
                    }
                }
            }
            session = auth.resolveToken(cookie);
            if (session == null) return false;
        }
        RoomEntity room = rooms.findById(roomId).orElse(null);
        RoomMemberEntity member = members.findByRoomIdAndUserId(roomId, session.user().id).orElse(null);
        if (room == null || room.closedAt != null || member == null || !"approved".equals(member.status)
                || member.leftAt != null) return false;
        attributes.put("roomId", roomId);
        attributes.put("userId", session.user().id);
        attributes.put("sessionId", session.session().id);
        return true;
    }

    @Override
    public void afterHandshake(
            ServerHttpRequest request,
            org.springframework.http.server.ServerHttpResponse response,
            org.springframework.web.socket.WebSocketHandler handler,
            Exception exception) {
    }

    private boolean validOrigin(ServerHttpRequest request, boolean hasTicket) {
        String origin = request.getHeaders().getOrigin() == null ? null : request.getHeaders().getOrigin().toString();
        List<String> allowed = io.transmeet.config.AppConfiguration.allowedOrigins(properties);
        if (origin != null && allowed.contains(origin)) return true;
        if (!hasTicket || !"http://localhost:3000".equals(origin) || properties.codespaces() == null
                || properties.codespaces().name() == null || !properties.codespaces().name().matches("[a-z0-9-]+")
                || properties.codespaces().domain() == null
                || !properties.codespaces().domain().matches("[a-z0-9.-]+")) return false;
        String referer = request.getHeaders().getFirst(HttpHeaders.REFERER);
        if (referer == null) return false;
        try {
            URI referrer = URI.create(referer);
            URI expected = URI.create(allowed.get(0));
            return expected.getScheme().equals(referrer.getScheme())
                    && expected.getAuthority().equals(referrer.getAuthority());
        } catch (IllegalArgumentException exception) {
            return false;
        }
    }

    private String ticket(HttpHeaders headers) {
        return headers.getOrEmpty("Sec-WebSocket-Protocol").stream()
                .flatMap(value -> java.util.Arrays.stream(value.split(",")))
                .map(String::trim)
                .filter(value -> value.startsWith("trans-meet-ticket."))
                .map(value -> value.substring("trans-meet-ticket.".length()))
                .findFirst().orElse(null);
    }

    private String roomId(URI uri) {
        java.util.regex.Matcher matcher = java.util.regex.Pattern
                .compile("^/api/v1/rooms/([^/]+)/(?:events|speech)/?$")
                .matcher(uri.getPath());
        return matcher.matches() ? matcher.group(1) : null;
    }

    private String text(JsonNode node, String name) {
        JsonNode value = node.get(name);
        return value != null && value.isTextual() ? value.textValue() : null;
    }
}

@Component
class RoomWebSocketHandler extends TextWebSocketHandler {
    private final RedisMessageListenerContainer listeners;
    private final AuthService auth;
    private final RoomMemberRepository members;
    private final RoomRepository rooms;
    private final ObjectMapper objectMapper;
    private final org.slf4j.Logger logger = org.slf4j.LoggerFactory.getLogger(RoomWebSocketHandler.class);
    private final Map<String, Connection> connections = new ConcurrentHashMap<>();

    RoomWebSocketHandler(
            RedisMessageListenerContainer listeners,
            AuthService auth,
            RoomMemberRepository members,
            RoomRepository rooms,
            ObjectMapper objectMapper) {
        this.listeners = listeners;
        this.auth = auth;
        this.members = members;
        this.rooms = rooms;
        this.objectMapper = objectMapper;
    }

    @Override
    public void afterConnectionEstablished(WebSocketSession socket) throws Exception {
        String roomId = (String) socket.getAttributes().get("roomId");
        String userId = (String) socket.getAttributes().get("userId");
        String sessionId = (String) socket.getAttributes().get("sessionId");
        ChannelTopic topic = new ChannelTopic("room:" + roomId + ":events");
        MessageListener listener = (message, pattern) -> forward(socket, roomId, userId, sessionId, message);
        connections.put(socket.getId(), new Connection(socket, roomId, userId, sessionId, topic, listener));
        listeners.addMessageListener(listener, topic);
        socket.sendMessage(new TextMessage("{\"type\":\"room-ready\"}"));
    }

    @Override
    protected void handleTextMessage(WebSocketSession socket, TextMessage message) throws Exception {
        Connection connection = connections.get(socket.getId());
        if (connection == null || !"ping".equals(message.getPayload())) {
            socket.close(CloseStatus.POLICY_VIOLATION);
            return;
        }
        SessionContext current = auth.touchSessionId(connection.sessionId);
        if (current == null || !current.user().id.equals(connection.userId)) {
            socket.close(CloseStatus.POLICY_VIOLATION);
            return;
        }
        socket.sendMessage(new TextMessage("pong"));
    }

    @Override
    public void afterConnectionClosed(WebSocketSession socket, CloseStatus status) {
        remove(socket);
    }

    @Override
    public void handleTransportError(WebSocketSession socket, Throwable exception) {
        logger.warn("Room WebSocket transport failed for connection {}", socket.getId(), exception);
        remove(socket);
        try {
            if (socket.isOpen()) socket.close(CloseStatus.SERVER_ERROR);
        } catch (java.io.IOException closeException) {
            logger.warn("Could not close room WebSocket connection {}", socket.getId(), closeException);
        }
    }

    @Scheduled(fixedRate = 30_000)
    void expireInvalidSessions() {
        for (Connection connection : connections.values()) {
            try {
                if (auth.validateSessionId(connection.sessionId) == null) {
                    connection.socket.close(CloseStatus.POLICY_VIOLATION);
                }
            } catch (RuntimeException exception) {
                logger.error("Could not validate room WebSocket session {}", connection.sessionId, exception);
                try {
                    connection.socket.close(CloseStatus.SERVER_ERROR);
                } catch (java.io.IOException closeException) {
                    logger.warn("Could not close room WebSocket connection {}", connection.socket.getId(), closeException);
                }
            } catch (java.io.IOException exception) {
                logger.warn("Could not close expired room WebSocket connection {}", connection.socket.getId(), exception);
            }
        }
    }

    private void forward(WebSocketSession socket, String roomId, String userId, String sessionId, Message message) {
        if (!socket.isOpen()) return;
        try {
            SessionContext current = auth.validateSessionId(sessionId);
            if (current == null || !current.user().id.equals(userId)) {
                socket.close(CloseStatus.POLICY_VIOLATION);
                return;
            }
            JsonNode event = objectMapper.readTree(message.getBody());
            String type = text(event, "type");
            if ("member-removed".equals(type) && userId.equals(text(event, "userId"))) {
                send(socket, "{\"type\":\"member-kicked\"}");
                socket.close(CloseStatus.POLICY_VIOLATION);
                return;
            }
            if ("room-closed".equals(type) || "room-deleted".equals(type)) {
                send(socket, "{\"type\":\"" + type + "\"}");
                socket.close(CloseStatus.POLICY_VIOLATION);
                return;
            }
            RoomEntity room = rooms.findById(roomId).orElse(null);
            RoomMemberEntity member = members.findByRoomIdAndUserId(roomId, userId).orElse(null);
            if (room == null || room.closedAt != null || member == null || !"approved".equals(member.status)
                    || member.leftAt != null) {
                socket.close(CloseStatus.POLICY_VIOLATION);
                return;
            }
            String targetLanguage = text(event, "targetLanguage");
            String expectedLanguage = member.sourceLanguage == null ? member.targetLanguage : member.sourceLanguage;
            if (("caption".equals(type) || "caption-transcript".equals(type)) && !member.receiveCaptions) return;
            if ("caption".equals(type) && !expectedLanguage.equals(targetLanguage)) return;
            if ("speech-error".equals(type) && !userId.equals(text(event, "speakerId"))) return;
            if ("chat-message".equals(type)) {
                String chatLanguage = userId.equals(text(event, "senderId"))
                        ? member.targetLanguage : expectedLanguage;
                if (!userId.equals(text(event, "recipientId")) || !chatLanguage.equals(targetLanguage)) return;
            }
            send(socket, new String(message.getBody(), java.nio.charset.StandardCharsets.UTF_8));
        } catch (Exception exception) {
            logger.error("Could not deliver room event to connection {}", socket.getId(), exception);
            try {
                if (socket.isOpen()) socket.close(CloseStatus.SERVER_ERROR);
            } catch (java.io.IOException closeException) {
                logger.warn("Could not close room WebSocket connection {}", socket.getId(), closeException);
            }
        }
    }

    private void send(WebSocketSession socket, String payload) {
        try {
            if (socket.isOpen()) socket.sendMessage(new TextMessage(payload));
        } catch (java.io.IOException exception) {
            logger.warn("Could not send room event to connection {}", socket.getId(), exception);
        }
    }

    private String text(JsonNode node, String name) {
        JsonNode value = node.get(name);
        return value != null && value.isTextual() ? value.textValue() : null;
    }

    private void remove(WebSocketSession socket) {
        Connection connection = connections.remove(socket.getId());
        if (connection != null) listeners.removeMessageListener(connection.listener, connection.topic);
    }

    private record Connection(
            WebSocketSession socket, String roomId, String userId, String sessionId,
            ChannelTopic topic, MessageListener listener) {}
}
