package io.transmeet;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.ObjectMapper;
import io.transmeet.config.TransMeetProperties;
import io.transmeet.entity.SessionEntity;
import io.transmeet.entity.UserEntity;
import io.transmeet.service.AuthService;
import io.transmeet.service.SessionContext;
import jakarta.servlet.FilterChain;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;

class AdminRequestSecurityTest {
    @Test
    void adminMutationRequiresCsrfToken() throws Exception {
        AuthService auth = mock(AuthService.class);
        SessionEntity session = new SessionEntity();
        session.csrfHash = AuthService.hash("expected-token");
        UserEntity user = new UserEntity();
        when(auth.resolveSession(org.mockito.ArgumentMatchers.any())).thenReturn(new SessionContext(session, user));
        BrowserSecurityFilter filter = new BrowserSecurityFilter(properties(), auth, new ObjectMapper());
        MockHttpServletRequest request = request("http://localhost:3001");
        MockHttpServletResponse response = new MockHttpServletResponse();
        FilterChain chain = mock(FilterChain.class);

        filter.doFilter(request, response, chain);

        assertEquals(403, response.getStatus());
    }

    @Test
    void adminMutationRejectsUntrustedOriginEvenWithValidCsrf() throws Exception {
        AuthService auth = mock(AuthService.class);
        SessionEntity session = new SessionEntity();
        session.csrfHash = AuthService.hash("expected-token");
        UserEntity user = new UserEntity();
        when(auth.resolveSession(org.mockito.ArgumentMatchers.any())).thenReturn(new SessionContext(session, user));
        BrowserSecurityFilter filter = new BrowserSecurityFilter(properties(), auth, new ObjectMapper());
        MockHttpServletRequest request = request("https://attacker.example");
        request.addHeader("X-CSRF-Token", "expected-token");
        MockHttpServletResponse response = new MockHttpServletResponse();

        filter.doFilter(request, response, mock(FilterChain.class));

        assertEquals(403, response.getStatus());
    }

    @Test
    void codespacesAdminDevOriginIsAllowedOnlyAsSameOrigin() throws Exception {
        AuthService auth = mock(AuthService.class);
        SessionEntity session = new SessionEntity();
        session.csrfHash = AuthService.hash("expected-token");
        UserEntity user = new UserEntity();
        when(auth.resolveSession(org.mockito.ArgumentMatchers.any())).thenReturn(new SessionContext(session, user));
        BrowserSecurityFilter filter = new BrowserSecurityFilter(properties(true), auth, new ObjectMapper());
        MockHttpServletRequest request = request("http://localhost:3001");
        request.addHeader("Sec-Fetch-Site", "same-origin");
        request.addHeader("X-CSRF-Token", "expected-token");
        MockHttpServletResponse response = new MockHttpServletResponse();
        FilterChain chain = mock(FilterChain.class);

        filter.doFilter(request, response, chain);

        assertEquals(200, response.getStatus());
        verify(chain).doFilter(request, response);
    }

    private static MockHttpServletRequest request(String origin) {
        MockHttpServletRequest request = new MockHttpServletRequest();
        request.setRequestURI("/api/v1/admin/ip-policies");
        request.setMethod("POST");
        request.addHeader("Origin", origin);
        return request;
    }

    private static TransMeetProperties properties() {
        return properties(false);
    }

    private static TransMeetProperties properties(boolean codespaces) {
        return new TransMeetProperties(
                "http://localhost:3000", "http://localhost:3001", false, "transmeet", 12, 2,
                null, null, null, null,
                codespaces ? new TransMeetProperties.Codespaces("unit", "github.dev") : null,
                "internal", "", "", "");
    }
}
