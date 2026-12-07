package io.transmeet.controller;

import io.transmeet.entity.*;
import io.transmeet.repository.*;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Email;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpStatus;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import static io.transmeet.dto.ApiDtos.*;
import io.transmeet.service.AuthApplicationService;

@RestController
@RequestMapping("/api/v1/auth")
public class AuthController {
    private final AuthApplicationService service;

    public AuthController(AuthApplicationService service) {
        this.service = service;
    }

    @GetMapping("/csrf")
    CsrfResponse csrf(HttpServletRequest request) {
        return service.csrf(request);
    }
    @PostMapping("/register")
    org.springframework.http.ResponseEntity<MessageResponse> register(
            @Valid @RequestBody(required = false) RegisterRequest body) {
        return service.register(body);
    }
    @PostMapping("/login")
    org.springframework.http.ResponseEntity<LoginResponse> login(
            @RequestBody(required = false) LoginRequest body,
            HttpServletResponse response) {
        return service.login(body, response);
    }
    @GetMapping("/me")
    UserResponse me(HttpServletRequest request) {
        return service.me(request);
    }
    @PatchMapping("/preferences")
    PreferenceResponse preferences(HttpServletRequest request, @RequestBody(required = false) PreferenceRequest body) {
        return service.preferences(request, body);
    }
    @GetMapping("/sessions")
    SessionsResponse sessions(HttpServletRequest request) {
        return service.sessions(request);
    }
    @DeleteMapping("/sessions/{id}")
    OkResponse revokeSession(HttpServletRequest request, @PathVariable String id) {
        return service.revokeSession(request, id);
    }
    @PostMapping("/logout")
    OkResponse logout(HttpServletRequest request, HttpServletResponse response) {
        return service.logout(request, response);
    }
    @PostMapping("/verify-email")
    OkResponse verifyEmail(@RequestBody(required = false) TokenRequest body) {
        return service.verifyEmail(body);
    }
    @PostMapping("/forgot-password")
    org.springframework.http.ResponseEntity<MessageResponse> forgotPassword(
            @RequestBody(required = false) Map<String, Object> body) {
        return service.forgotPassword(body);
    }
    @PostMapping("/reset-password")
    OkResponse resetPassword(@RequestBody(required = false) ResetPasswordRequest body) {
        return service.resetPassword(body);
    }
    @DeleteMapping("/account")
    OkResponse deleteAccount(
            HttpServletRequest request, HttpServletResponse response, @RequestBody(required = false) Map<String, Object> body) {
        return service.deleteAccount(request, response, body);
    }
}
