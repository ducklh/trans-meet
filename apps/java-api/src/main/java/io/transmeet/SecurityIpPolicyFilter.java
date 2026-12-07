package io.transmeet;

import com.fasterxml.jackson.databind.ObjectMapper;
import io.transmeet.service.ClientIpResolver;
import io.transmeet.service.IpPolicyService;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.util.Map;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

@Component
@Order(Ordered.HIGHEST_PRECEDENCE + 5)
class SecurityIpPolicyFilter extends OncePerRequestFilter {
    private final ClientIpResolver clientIpResolver;
    private final IpPolicyService policies;
    private final ObjectMapper objectMapper;

    SecurityIpPolicyFilter(ClientIpResolver clientIpResolver, IpPolicyService policies, ObjectMapper objectMapper) {
        this.clientIpResolver = clientIpResolver;
        this.policies = policies;
        this.objectMapper = objectMapper;
    }

    @Override
    protected boolean shouldNotFilter(HttpServletRequest request) {
        return !request.getRequestURI().startsWith("/api/");
    }

    @Override
    protected void doFilterInternal(
            HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
        String address = clientIpResolver.resolve(request);
        request.setAttribute("transmeet.clientIp", address);
        if (!policies.permits(address, policies.activePolicies())) {
            response.setStatus(HttpServletResponse.SC_FORBIDDEN);
            response.setContentType("application/json");
            objectMapper.writeValue(response.getOutputStream(), Map.of("error", Map.of(
                    "code", "IP_RESTRICTED",
                    "message", "Access is restricted from this IP address."
            )));
            return;
        }
        chain.doFilter(request, response);
    }
}
