package io.transmeet.service;

import java.net.InetAddress;
import java.net.UnknownHostException;
import java.util.Arrays;

public record IpNetwork(byte[] address, int prefixLength) {
    public static IpNetwork parse(String value) {
        if (value == null || value.isBlank() || value.contains("%")) {
            throw new IllegalArgumentException("Invalid IP address or CIDR.");
        }
        String[] parts = value.trim().split("/", -1);
        if (parts.length > 2 || !isNumericAddress(parts[0])) {
            throw new IllegalArgumentException("Invalid IP address or CIDR.");
        }
        byte[] address = parseAddress(parts[0]);
        int bits = address.length * 8;
        int prefix = bits;
        if (parts.length == 2) {
            try {
                prefix = Integer.parseInt(parts[1]);
            } catch (NumberFormatException exception) {
                throw new IllegalArgumentException("Invalid IP prefix length.", exception);
            }
        }
        if (prefix < 0 || prefix > bits) {
            throw new IllegalArgumentException("Invalid IP prefix length.");
        }
        return new IpNetwork(mask(address, prefix), prefix);
    }

    public static byte[] parseAddress(String value) {
        if (!isNumericAddress(value)) throw new IllegalArgumentException("Invalid IP address.");
        try {
            return InetAddress.getByName(value).getAddress();
        } catch (UnknownHostException exception) {
            throw new IllegalArgumentException("Invalid IP address.", exception);
        }
    }

    public boolean contains(String ip) {
        byte[] candidate;
        try {
            candidate = parseAddress(ip);
        } catch (IllegalArgumentException exception) {
            return false;
        }
        return contains(candidate);
    }

    public boolean contains(byte[] candidate) {
        return candidate.length == address.length && Arrays.equals(mask(candidate, prefixLength), address);
    }

    public String canonicalCidr() {
        try {
            return InetAddress.getByAddress(address).getHostAddress() + "/" + prefixLength;
        } catch (UnknownHostException exception) {
            throw new IllegalStateException("IP address byte length is invalid.", exception);
        }
    }

    public static String canonicalAddress(String value) {
        try {
            return InetAddress.getByAddress(parseAddress(value)).getHostAddress();
        } catch (UnknownHostException exception) {
            throw new IllegalStateException("IP address byte length is invalid.", exception);
        }
    }

    private static byte[] mask(byte[] value, int prefix) {
        byte[] result = value.clone();
        int fullBytes = prefix / 8;
        int remainingBits = prefix % 8;
        if (remainingBits > 0) {
            result[fullBytes] &= (byte) (0xff << (8 - remainingBits));
            fullBytes++;
        }
        Arrays.fill(result, fullBytes, result.length, (byte) 0);
        return result;
    }

    private static boolean isNumericAddress(String value) {
        return value != null && !value.isBlank()
                && (value.matches("[0-9.]+") || value.matches("[0-9a-fA-F:.]+"))
                && !value.contains("..");
    }
}
