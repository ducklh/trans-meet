package io.transmeet.service;

import java.util.Collection;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public final class SensitiveTermMasker {
    private SensitiveTermMasker() {}

    public static String mask(String text, Collection<String> terms, Map<String, String> protectedValues) {
        List<String> ordered = terms.stream()
                .filter(term -> term != null && !term.isBlank())
                .distinct()
                .sorted(Comparator.comparingInt(String::length).reversed())
                .toList();
        String result = text;
        for (String term : ordered) {
            Pattern pattern = Pattern.compile(
                    "(?<![\\p{L}\\p{N}_])" + Pattern.quote(term) + "(?![\\p{L}\\p{N}_])",
                    Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE);
            Matcher matcher = pattern.matcher(result);
            StringBuffer output = new StringBuffer();
            while (matcher.find()) {
                String placeholder = "[MASK_" + (protectedValues.size() + 1) + "]";
                protectedValues.put(placeholder, matcher.group());
                matcher.appendReplacement(output, Matcher.quoteReplacement(placeholder));
            }
            matcher.appendTail(output);
            result = output.toString();
        }
        return result;
    }
}
