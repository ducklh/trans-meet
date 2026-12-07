package io.transmeet.service;

import io.transmeet.exception.ApiException;

import io.transmeet.entity.*;
import io.transmeet.repository.*;
import io.transmeet.exception.ApiException;
import io.transmeet.repository.*;

import com.fasterxml.jackson.databind.ObjectMapper;
import io.transmeet.config.TransMeetProperties;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.core.ParameterizedTypeReference;
import org.springframework.stereotype.Service;
import org.springframework.web.client.HttpClientErrorException;
import org.springframework.web.client.RestClient;

@Service
public class LiveKitService {
    private final TransMeetProperties.LiveKit settings;
    private final RestClient restClient;
    private final ObjectMapper objectMapper;

    public LiveKitService(TransMeetProperties properties, RestClient restClient, ObjectMapper objectMapper) {
        this.settings = properties.livekit();
        this.restClient = restClient;
        this.objectMapper = objectMapper;
    }

    public String participantToken(RoomMemberEntity member, String userId) {
        Map<String, Object> payload = new LinkedHashMap<>();
        long now = Instant.now().getEpochSecond();
        payload.put("iss", settings.apiKey());
        payload.put("sub", member.livekitIdentity);
        payload.put("nbf", now - 5);
        payload.put("iat", now);
        payload.put("exp", now + 60);
        payload.put("metadata", json(Map.of("roomId", member.roomId, "userId", userId, "role", member.role)));
        payload.put("video", Map.of(
                "roomJoin", true,
                "room", member.roomId,
                "canPublish", true,
                "canSubscribe", true,
                "canPublishData", true
        ));
    return signJwt(payload);
    }

    public List<Map<String, Object>> listParticipants(String roomId) {
        Map<String, Object> response = postTwirp(
                "/twirp/livekit.RoomService/ListParticipants",
                Map.of("room", roomId),
    adminToken(roomId, false)
        );
        Object raw = response.get("participants");
    if (!(raw instanceof List<?> participants)) return List.of();
        return participants.stream()
                .filter(Map.class::isInstance)
                .map(item -> (Map<String, Object>) item)
                .toList();
    }

    public void disconnectIdentity(String roomId, String identity) {
        boolean present = listParticipants(roomId).stream()
                .anyMatch(participant -> identity.equals(participant.get("identity")));
    if (present) {
    postTwirp("/twirp/livekit.RoomService/RemoveParticipant",
                    Map.of("room", roomId, "identity", identity),
    adminToken(roomId, false));
        }
    }

    public String createDispatch(String roomId) {
        Map<String, Object> response = postTwirp(
                "/twirp/livekit.AgentDispatchService/CreateDispatch",
                Map.of("room", roomId, "agentName", settings.agentName(),
                        "metadata", json(Map.of("roomId", roomId))),
    adminToken(roomId, true)
        );
        Object dispatch = response.get("dispatch");
    if (dispatch instanceof Map<?, ?> map && map.get("id") instanceof String id) return id;
    if (response.get("id") instanceof String id) return id;
    throw new IllegalStateException("LiveKit returned no agent dispatch ID.");
    }

    public void deleteDispatch(String dispatchId, String roomId) {
        try {
    postTwirp("/twirp/livekit.AgentDispatchService/DeleteDispatch",
                    Map.of("dispatchId", dispatchId, "room", roomId),
    adminToken(roomId, true));
        } catch (HttpClientErrorException.NotFound ignored) {
            // A dispatch already removed by LiveKit is treated as completed cleanup.
        }
    }

    public String publicUrl() {
        String codespace = System.getenv("CODESPACE_NAME");
        String domain = System.getenv("GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN");
    if (codespace != null && codespace.matches("[a-z0-9-]+")
                && domain != null && domain.matches("[a-z0-9.-]+")) {
            return "wss://" + codespace + "-7880." + domain;
        }
        return settings.publicUrl();
    }

    private String adminToken(String roomId, boolean dispatch) {
        long now = Instant.now().getEpochSecond();
        Map<String, Object> video = dispatch
                ? Map.of("roomAdmin", true, "room", roomId)
                : Map.of("roomAdmin", true, "room", roomId);
    return signJwt(Map.of(
                "iss", settings.apiKey(),
                "sub", settings.apiKey(),
                "nbf", now - 5,
                "iat", now,
                "exp", now + 60,
                "video", video
        ));
    }

    private Map<String, Object> postTwirp(String path, Map<String, Object> body, String token) {
        return restClient.post()
                .uri(settings.internalUrl().replaceAll("/$", "") + path)
                .contentType(MediaType.APPLICATION_JSON)
                .header("Authorization", "Bearer " + token)
                .body(body)
                .retrieve()
                .body(new ParameterizedTypeReference<Map<String, Object>>() {});
    }

    private String signJwt(Map<String, Object> payload) {
        String header = base64Url(json(Map.of("alg", "HS256", "typ", "JWT")));
        String body = base64Url(json(payload));
        String signed = header + "." + body;
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(settings.apiSecret().getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            return signed + "." + Base64.getUrlEncoder().withoutPadding()
                    .encodeToString(mac.doFinal(signed.getBytes(StandardCharsets.UTF_8)));
        } catch (Exception exception) {
    throw new IllegalStateException("Unable to sign LiveKit token.", exception);
        }
    }

    private String json(Object value) {
        try {
            return objectMapper.writeValueAsString(value);
        } catch (Exception exception) {
    throw new IllegalStateException("Unable to encode LiveKit request.", exception);
        }
    }

    private static String base64Url(String value) {
        return Base64.getUrlEncoder().withoutPadding().encodeToString(value.getBytes(StandardCharsets.UTF_8));
    }
}
