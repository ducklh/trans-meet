package io.transmeet;

import static org.junit.jupiter.api.Assertions.assertEquals;

import io.transmeet.service.SensitiveTermMasker;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

class SensitiveTermMaskerTest {
    @Test
    void masksPhrasesCaseInsensitivelyWithoutReplacingSubstrings() {
        Map<String, String> protectedValues = new LinkedHashMap<>();

        String masked = SensitiveTermMasker.mask(
                "The SECRET PROJECT is secretive.", List.of("secret", "secret project"), protectedValues);

        assertEquals("The [MASK_1] is secretive.", masked);
        assertEquals("SECRET PROJECT", protectedValues.get("[MASK_1]"));
    }
}
