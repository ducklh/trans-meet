package io.transmeet;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.when;

import io.transmeet.config.TransMeetProperties;
import io.transmeet.entity.IpPolicyEntity;
import io.transmeet.service.ClientIpResolver;
import io.transmeet.service.IpNetwork;
import io.transmeet.service.IpPolicyService;
import io.transmeet.repository.IpPolicyRepository;
import jakarta.servlet.http.HttpServletRequest;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;

class IpSecurityTest {
    @Test
    void cidrMatchesOnlyWithinItsNetworkAndAddressFamily() {
        IpNetwork network = IpNetwork.parse("192.0.2.173/24");

        assertEquals("192.0.2.0/24", network.canonicalCidr());
        assertTrue(network.contains("192.0.2.91"));
        assertFalse(network.contains("192.0.3.1"));
        assertFalse(network.contains("2001:db8::1"));
        assertThrows(IllegalArgumentException.class, () -> IpNetwork.parse("192.0.2.1/33"));
    }

    @Test
    void forwardedIpIsUsedOnlyForConfiguredTrustedProxy() {
        TransMeetProperties settings = properties("10.0.0.0/8");
        ClientIpResolver resolver = new ClientIpResolver(settings);
        HttpServletRequest request = Mockito.mock(HttpServletRequest.class);
        when(request.getRemoteAddr()).thenReturn("10.4.0.9");
        when(request.getHeader("X-Forwarded-For")).thenReturn("203.0.113.17");

        assertEquals("203.0.113.17", resolver.resolve(request));

        ClientIpResolver unconfigured = new ClientIpResolver(properties(""));
        when(request.getRemoteAddr()).thenReturn("192.0.2.4");
        assertEquals("192.0.2.4", unconfigured.resolve(request));
    }

    @Test
    void blockWinsAndAllowlistRestrictsOtherAddresses() {
        IpPolicyService service = new IpPolicyService(Mockito.mock(IpPolicyRepository.class));
        IpPolicyEntity allow = policy("ALLOW", "192.0.2.0/24");
        IpPolicyEntity block = policy("BLOCK", "192.0.2.8");
        IpPolicyEntity expiredBlock = policy("BLOCK", "198.51.100.2");
        expiredBlock.expiresAt = LocalDateTime.now(ZoneOffset.UTC).minusMinutes(1);

        assertTrue(service.permits("192.0.2.9", List.of(allow, block)));
        assertFalse(service.permits("192.0.2.8", List.of(allow, block)));
        assertFalse(service.permits("198.51.100.2", List.of(allow)));
        assertTrue(service.permits("198.51.100.2", List.of()));
        assertTrue(service.permits("198.51.100.2", List.of(expiredBlock)));
    }

    private static IpPolicyEntity policy(String type, String cidr) {
        IpPolicyEntity policy = new IpPolicyEntity();
        policy.policyType = type;
        policy.cidr = cidr;
        return policy;
    }

    private static TransMeetProperties properties(String trustedProxies) {
        return new TransMeetProperties(
                "http://localhost:3000", "http://localhost:3001", false, "transmeet", 12, 2,
                null, null, null, null, null, "internal", trustedProxies, "", "");
    }
}
