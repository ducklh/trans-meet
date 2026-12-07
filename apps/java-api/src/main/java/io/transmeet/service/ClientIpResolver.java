package io.transmeet.service;

import jakarta.servlet.http.HttpServletRequest;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import org.springframework.stereotype.Component;
import io.transmeet.config.TransMeetProperties;

@Component
public class ClientIpResolver {
    private final List<IpNetwork> trustedProxies;

    public ClientIpResolver(TransMeetProperties properties) {
        String configured = properties.trustedProxyCidrs();
        if (configured == null || configured.isBlank()) {
            trustedProxies = List.of();
        } else {
            trustedProxies = Arrays.stream(configured.split(","))
                    .map(String::trim)
                    .filter(value -> !value.isEmpty())
                    .map(IpNetwork::parse)
                    .toList();
        }
    }

    public String resolve(HttpServletRequest request) {
        String remote = request.getRemoteAddr();
        byte[] remoteAddress;
        try {
            remoteAddress = IpNetwork.parseAddress(remote);
        } catch (IllegalArgumentException exception) {
            return "unknown";
        }
        boolean trustedRemote = trustedProxies.stream().anyMatch(proxy -> proxy.contains(remoteAddress));
        String forwardedFor = request.getHeader("X-Forwarded-For");
        if (!trustedRemote || forwardedFor == null || forwardedFor.isBlank()) {
            return IpNetwork.canonicalAddress(remote);
        }
        String[] forwarded = forwardedFor.split(",");
        List<byte[]> chain = new ArrayList<>();
        try {
            for (String value : forwarded) chain.add(IpNetwork.parseAddress(value.trim()));
        } catch (IllegalArgumentException exception) {
            return IpNetwork.canonicalAddress(remote);
        }
        chain.add(remoteAddress);
        for (int index = chain.size() - 1; index >= 0; index--) {
            byte[] candidate = chain.get(index);
            boolean trusted = trustedProxies.stream().anyMatch(proxy -> proxy.contains(candidate));
            if (!trusted) {
                try {
                    return java.net.InetAddress.getByAddress(candidate).getHostAddress();
                } catch (java.net.UnknownHostException exception) {
                    return IpNetwork.canonicalAddress(remote);
                }
            }
        }
        return IpNetwork.canonicalAddress(remote);
    }
}
