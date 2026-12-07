package io.transmeet;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.Test;
import org.springframework.security.crypto.argon2.Argon2PasswordEncoder;

class PasswordCompatibilityTest {
    private static final String NODE_ARGON2ID_HASH =
            "$argon2id$v=19$m=65536,t=3,p=1$xF7s5KwkekrbFl1xWdeM2g$bkkP3TtKe4dpJQPqPaHS87R9PCwNja0ClN0+9mUefKQ";

    @Test
    void verifiesPasswordsCreatedByTheFastifyBackend() {
        Argon2PasswordEncoder encoder = new Argon2PasswordEncoder(16, 32, 1, 65536, 3);

        assertTrue(encoder.matches("legacy-password-fixture", NODE_ARGON2ID_HASH));
        assertFalse(encoder.matches("not-the-password", NODE_ARGON2ID_HASH));
    }
}
