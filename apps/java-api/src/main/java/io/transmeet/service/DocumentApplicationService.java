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
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.LinkedHashMap;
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
public class DocumentApplicationService {
    private static final String PDF_MIME = DocumentStorage.PDF_MIME;
    private static final String XLSX_MIME = DocumentStorage.XLSX_MIME;
    private static final String DOCX_MIME = DocumentStorage.DOCX_MIME;
    private final AuthService auth;
    private final DocumentJobRepository jobs;
    private final DocumentStorage storage;
    private final AuditService audit;
    private final DocumentProcessor processor;

    public DocumentApplicationService(
            AuthService auth, DocumentJobRepository jobs, DocumentStorage storage,
            AuditService audit, DocumentProcessor processor) {
        this.auth = auth;
        this.jobs = jobs;
        this.storage = storage;
        this.audit = audit;
        this.processor = processor;
    }

    @PostMapping
    @Transactional
    public org.springframework.http.ResponseEntity<CreateDocumentResponse> create(
            HttpServletRequest request, CreateDocumentRequest body) {
        UserEntity user = auth.requireVerifiedUser(request);
        String filename = body == null || body.filename() == null ? "" : body.filename().trim();
        if (filename.isEmpty() || filename.length() > 255 || !filename.matches("(?i).+\\.(docx|pdf|xlsx)$")
                || body.targetLanguage() == null || !TranslationService.TARGET_CODES.contains(body.targetLanguage())
                || (body.sourceLanguage() != null
                && !body.sourceLanguage().equals("auto")
                && !TranslationService.SOURCE_CODES.contains(body.sourceLanguage()))) {
            throw invalid("Upload a PDF, DOCX, or XLSX file and choose a target language.");
        }
        String mimeType = filename.toLowerCase().endsWith(".pdf") ? PDF_MIME
                : filename.toLowerCase().endsWith(".xlsx") ? XLSX_MIME : DOCX_MIME;
        String id = UUID.randomUUID().toString();
        String incomingKey = "incoming/" + user.id + "/" + id;
        DocumentJobEntity job = new DocumentJobEntity();
        job.id = id;
        job.userId = user.id;
        job.filename = filename;
        job.incomingKey = incomingKey;
        job.status = "PENDING_UPLOAD";
        job.targetLanguage = body.targetLanguage();
        job.sourceLanguage = body.sourceLanguage() == null || body.sourceLanguage().equals("auto")
                ? null : body.sourceLanguage();
        job.mimeType = mimeType;
        job.sizeBytes = 0;
        job.progress = 0;
        job.createdAt = AuthService.utcNow();
        job.expiresAt = job.createdAt.plusHours(24);
        jobs.save(job);
        audit.record("document.created", user.id, job.id);
        UploadPlan upload = storage.createUpload(incomingKey, mimeType);
        return org.springframework.http.ResponseEntity.status(HttpStatus.CREATED).body(new CreateDocumentResponse(
                job.id, job.status, upload.uploadUrl(), upload.uploadFields(), upload.objectKey(), upload.maxBytes()));
    }
    public org.springframework.http.ResponseEntity<DocumentQueuedResponse> completeUpload(
            HttpServletRequest request, String id) {
        UserEntity user = auth.requireUser(request);
        DocumentJobEntity job = findOwnedJob(id, user.id);
        if (job.incomingKey == null) throw notFound();
        if (!"PENDING_UPLOAD".equals(job.status)) {
            throw new ApiException(HttpStatus.CONFLICT, "CONFLICT", "Upload was already finalized.");
        }
        job.status = "FINALIZING";
        jobs.saveAndFlush(job);
        String snapshotKey = "private/" + user.id + "/" + job.id + "/source";
        try {
            long size = storage.getSize(job.incomingKey);
            if (size <= 0 || size > DocumentStorage.MAX_FILE_BYTES) {
                job.status = "FAILED";
                job.errorCode = "FILE_VALIDATION_FAILED";
                jobs.save(job);
                throw invalid("File size or MIME type is outside allowed limits.");
            }
            storage.verifyUploadedContentType(job.incomingKey, job.mimeType);
            storage.copy(job.incomingKey, snapshotKey);
            job.snapshotKey = snapshotKey;
            job.sizeBytes = (int) size;
            job.status = "QUEUED";
            jobs.save(job);
            audit.record("document.upload_finalized", user.id, job.id);
            try {
                storage.delete(job.incomingKey);
            } catch (RuntimeException cleanupFailure) {
                org.slf4j.LoggerFactory.getLogger(DocumentApplicationService.class).warn(
                        "Temporary source cleanup deferred for job {}", job.id, cleanupFailure);
            }
            return org.springframework.http.ResponseEntity.status(HttpStatus.ACCEPTED).body(
                    new DocumentQueuedResponse(job.id, "QUEUED"));
        } catch (ApiException exception) {
            throw exception;
        } catch (RuntimeException exception) {
            org.slf4j.LoggerFactory.getLogger(DocumentApplicationService.class).error(
                    "Document upload finalization failed for job {}", job.id, exception);
            job.status = "FAILED";
            job.errorCode = "UPLOAD_VERIFY_FAILED";
            jobs.save(job);
            if (job.snapshotKey != null) storage.delete(job.snapshotKey);
            throw new ApiException(HttpStatus.BAD_GATEWAY, "UPLOAD_FINALIZATION_FAILED",
                    "Uploaded file could not be queued for processing.");
        }
    }
    public DocumentStatusResponse status(HttpServletRequest request, String id) {
        UserEntity user = auth.requireUser(request);
        DocumentJobEntity job = findOwnedJob(id, user.id);
        return new DocumentStatusResponse(job.id, job.filename, job.status, job.progress,
                job.errorCode, iso(job.createdAt), job.targetLanguage);
    }
    public DocumentResultResponse result(HttpServletRequest request, String id) {
        UserEntity user = auth.requireUser(request);
        DocumentJobEntity job = jobs.findByIdAndUserIdAndDeletedAtIsNull(id, user.id)
                .filter(value -> value.status.equals("COMPLETED") && value.resultKey != null)
                .orElseThrow(DocumentApplicationService::notFound);
        String extension = job.mimeType.equals(XLSX_MIME) ? "xlsx"
                : job.mimeType.equals(PDF_MIME) ? "pdf" : "docx";
        String contentType = job.mimeType.equals(XLSX_MIME) ? XLSX_MIME
                : job.mimeType.equals(PDF_MIME) ? PDF_MIME : DOCX_MIME;
        return new DocumentResultResponse(storage.presignedDownload(
                job.resultKey, "translated-" + job.id + "." + extension, contentType), 120);
    }
    @Transactional
    public OkResponse delete(HttpServletRequest request, String id) {
        UserEntity user = auth.requireUser(request);
        DocumentJobEntity job = jobs.findByIdAndUserIdAndDeletedAtIsNull(id, user.id)
                .orElseThrow(DocumentApplicationService::notFound);
        audit.record("document.deleted", user.id, job.id);
        storage.deleteJob(job);
        processor.cancel(job.id);
        return new OkResponse(true);
    }

    private DocumentJobEntity findOwnedJob(String id, String userId) {
        return jobs.findByIdAndUserIdAndDeletedAtIsNull(id, userId).orElseThrow(DocumentApplicationService::notFound);
    }

    private static String iso(LocalDateTime value) {
        return value.toInstant(ZoneOffset.UTC).toString();
    }

    private static ApiException invalid(String message) {
        return new ApiException(HttpStatus.BAD_REQUEST, "INVALID_INPUT", message);
    }

    private static ApiException notFound() {
        return new ApiException(HttpStatus.NOT_FOUND, "NOT_FOUND", "Document job not found.");
    }
}
