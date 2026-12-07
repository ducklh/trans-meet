package io.transmeet.service;

import io.transmeet.exception.ApiException;

import io.transmeet.entity.*;
import io.transmeet.repository.*;
import static io.transmeet.dto.ApiDtos.*;
import io.transmeet.exception.ApiException;
import io.transmeet.job.DocumentProcessor;
import io.transmeet.service.*;

import io.transmeet.repository.*;

import jakarta.servlet.http.HttpServletRequest;
import java.time.ZoneOffset;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;



@org.springframework.stereotype.Service
public class TranslationApplicationService {
    private final AuthService auth;
    private final TranslationService translator;
    private final TranslationRecordRepository translations;
    private final AuditService audit;

    public TranslationApplicationService(
            AuthService auth, TranslationService translator,
            TranslationRecordRepository translations, AuditService audit) {
        this.auth = auth;
        this.translator = translator;
        this.translations = translations;
        this.audit = audit;
    }
    public TranslationCapabilitiesResponse capabilities() {
        return translator.capabilities();
    }

    @PostMapping
    @Transactional
    public TranslationResponse translate(HttpServletRequest request, TranslateRequest body) {
        UserEntity user = auth.requireVerifiedUser(request);
        if (body == null) throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_INPUT",
                "Text is required and must be at most 20000 characters; target language is required.");
        boolean saveHistory = Boolean.TRUE.equals(body.saveHistory());
        TranslationResult result;
        try {
            result = translator.translate(new TranslationInput(body.text(), body.sourceLanguage(), body.targetLanguage()));
        } catch (TranslationFailure exception) {
            int status = switch (exception.code) {
                case "PROVIDER_NOT_CONFIGURED" -> 503;
                case "INVALID_INPUT" -> 400;
                case "TIMEOUT", "PROVIDER_UNAVAILABLE" -> 502;
                default -> 502;
            };
            throw new ApiException(HttpStatus.valueOf(status), exception.code, exception.getMessage());
        }
        String sourceLanguage = result.detectedSourceLanguage() == null
                ? body.sourceLanguage() : result.detectedSourceLanguage();
        if (saveHistory) {
            TranslationRecordEntity entity = new TranslationRecordEntity();
            entity.id = UUID.randomUUID().toString();
            entity.userId = user.id;
            entity.sourceLanguage = sourceLanguage;
            entity.targetLanguage = body.targetLanguage();
            entity.sourceText = body.text();
            entity.translatedText = result.translatedText();
            entity.provider = result.provider();
            entity.model = result.model();
            entity.createdAt = AuthService.utcNow();
            translations.save(entity);
            audit.record("translation.saved", user.id, entity.id);
        }
        return new TranslationResponse(result.translatedText(), result.detectedSourceLanguage(),
                result.provider(), result.model(), sourceLanguage, body.targetLanguage());
    }

    @GetMapping
    public TranslationHistoryResponse history(HttpServletRequest request) {
        UserEntity user = auth.requireUser(request);
        List<TranslationHistoryEntry> result = translations.findTop100ByUserIdOrderByCreatedAtDesc(user.id).stream()
                .map(item -> new TranslationHistoryEntry(item.id, item.userId, item.sourceLanguage,
                        item.targetLanguage, item.sourceText, item.translatedText, item.provider, item.model,
                        item.createdAt.toInstant(ZoneOffset.UTC).toString())).toList();
        return new TranslationHistoryResponse(result);
    }
    @Transactional
    public OkResponse delete(HttpServletRequest request, String id) {
        UserEntity user = auth.requireUser(request);
        TranslationRecordEntity item = translations.findByIdAndUserId(id, user.id)
                .orElseThrow(() -> new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "Translation not found."));
        translations.delete(item);
        audit.record("translation.deleted", user.id, id);
        return new OkResponse(true);
    }
}
