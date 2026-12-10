package io.transmeet.service;

public class SpeechProcessingException extends RuntimeException {
    private final String code;

    public SpeechProcessingException(String code, String message) {
        super(message);
        this.code = code;
    }

    public SpeechProcessingException(String code, String message, Throwable cause) {
        super(message, cause);
        this.code = code;
    }

    public String code() {
        return code;
    }
}
