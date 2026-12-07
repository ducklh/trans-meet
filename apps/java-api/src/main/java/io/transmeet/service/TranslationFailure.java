package io.transmeet.service;

public class TranslationFailure extends RuntimeException {
    public final String code;
    public TranslationFailure(String code, String message) {
        super(message);
        this.code = code;
    }
}
