package io.transmeet.job;

import io.transmeet.entity.*;
import io.transmeet.repository.*;
import io.transmeet.service.*;
import io.transmeet.config.TransMeetProperties;
import java.io.ByteArrayOutputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import org.springframework.core.ParameterizedTypeReference;
import org.springframework.http.MediaType;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.scheduling.concurrent.ThreadPoolTaskExecutor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.client.RestClient;

@Service
public class DocumentProcessor {
    private final DocumentJobRepository jobs;
    private final DocumentJobClaimer claimer;
    private final DocumentStorage storage;
    private final TransMeetProperties.Documents settings;
    private final String internalToken;
    private final RestClient restClient;
    private final ThreadPoolTaskExecutor jobExecutor;

    public DocumentProcessor(
            DocumentJobRepository jobs, DocumentJobClaimer claimer, DocumentStorage storage,
            TransMeetProperties properties, RestClient restClient, ThreadPoolTaskExecutor jobExecutor) {
        this.jobs = jobs;
        this.claimer = claimer;
        this.storage = storage;
        this.settings = properties.documents();
        this.internalToken = properties.internalToken();
        this.restClient = restClient;
        this.jobExecutor = jobExecutor;
    }

    @Scheduled(fixedDelay = 1_000, initialDelay = 5_000)
    void runOneJob() {
        if (jobExecutor.getActiveCount() >= settings.queueConcurrency()) return;
        DocumentJobEntity job = claimer.claimNext();
        if (job != null) jobExecutor.execute(() -> process(job.id));
    }

    @Scheduled(fixedDelay = 3_600_000, initialDelay = 60_000)
    void cleanupExpired() {
        List<DocumentJobEntity> expired = jobs.findTop100ByExpiresAtLessThanEqualAndDeletedAtIsNull(AuthService.utcNow());
        for (DocumentJobEntity job : expired) {
            job.status = "DELETED";
            job.deletedAt = AuthService.utcNow();
            jobs.save(job);
            storage.deleteKeys(job);
            job.incomingKey = null;
            job.snapshotKey = null;
            job.resultKey = null;
            jobs.save(job);
        }
    }

    @Transactional
    public void cancel(String id) {
        jobs.findById(id).ifPresent(job -> {
            if (!job.status.equals("COMPLETED") && !job.status.equals("DELETED")) {
                job.status = "DELETED";
                job.deletedAt = AuthService.utcNow();
                jobs.save(job);
            }
        });
    }

    void process(String id) {
        DocumentJobEntity job = jobs.findById(id).orElse(null);
        if (job == null || job.deletedAt != null || job.snapshotKey == null || !job.status.equals("SCANNING")) return;
        String sourceKey = job.snapshotKey;
        try {
            byte[] data = storage.read(sourceKey);
            if (data.length == 0 || data.length > DocumentStorage.MAX_FILE_BYTES) {
                throw new DocumentFailure("FILE_TOO_LARGE");
            }
            String sha256 = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(data));
            if (jobs.recordScan(job.id, sha256, data.length) == 0) throw new DocumentFailure("DOCUMENT_CANCELLED");
            scanWithClamAv(data);
            transition(job.id, "SCANNING", "EXTRACTING", 20);
            transition(job.id, "EXTRACTING", "TRANSLATING", 25);
            byte[] result = translateDocument(job, data);
            String extension = job.mimeType.equals(DocumentStorage.XLSX_MIME) ? "xlsx" : "docx";
            String resultMime = job.mimeType.equals(DocumentStorage.XLSX_MIME)
                    ? DocumentStorage.XLSX_MIME
                    : DocumentStorage.DOCX_MIME;
            DocumentJobEntity current = jobs.findById(id).orElse(null);
            if (current == null || current.deletedAt != null || !current.status.equals("TRANSLATING")) return;
            String resultKey = "private/" + job.userId + "/" + job.id + "/result-" + UUID.randomUUID() + "." + extension;
            storage.put(resultKey, result, resultMime);
            current = jobs.findById(id).orElseThrow();
            if (current.deletedAt != null || !current.status.equals("TRANSLATING")) {
                storage.delete(resultKey);
                return;
            }
            if (jobs.complete(id, resultKey) == 0) {
                storage.delete(resultKey);
                return;
            }
            try {
                storage.delete(sourceKey);
            } catch (RuntimeException exception) {
                org.slf4j.LoggerFactory.getLogger(DocumentProcessor.class).error(
                        "Source object cleanup failed for document job {}", id, exception);
            }
        } catch (Exception exception) {
            failJob(id, errorCode(exception));
        }
    }

    private byte[] translateDocument(DocumentJobEntity job, byte[] input) {
        Map<String, Object> body = Map.of(
                "data", java.util.Base64.getEncoder().encodeToString(input),
                "filename", job.filename,
                "mimeType", job.mimeType,
                "sourceLanguage", job.sourceLanguage == null ? "" : job.sourceLanguage,
                "targetLanguage", job.targetLanguage
        );
        try {
            Map<String, Object> response = restClient.post()
                    .uri(settings.translatorUrl().replaceAll("/$", "") + "/translate")
                    .header("X-Internal-Token", internalToken == null ? "" : internalToken)
                    .contentType(MediaType.APPLICATION_JSON)
                    .body(body)
                    .retrieve()
                    .body(new ParameterizedTypeReference<>() {});
            Object encoded = response == null ? null : response.get("data");
            if (!(encoded instanceof String value) || value.isBlank()) {
                throw new DocumentFailure("DOCUMENT_FAILED");
            }
            updateProgress(job.id, 90);
            return java.util.Base64.getDecoder().decode(value);
        } catch (org.springframework.web.client.HttpClientErrorException exception) {
            int status = exception.getStatusCode().value();
            String responseBody = exception.getResponseBodyAsString();
            if (status == 413) throw new DocumentFailure("DOCUMENT_TRANSLATION_LIMIT");
            if (status == 503) throw new DocumentFailure("PROVIDER_NOT_CONFIGURED");
            if (responseBody != null) {
                String detail = responseBody.toLowerCase();
                if (detail.contains("no_text") || detail.contains("no text")) throw new DocumentFailure("NO_TEXT");
                if (detail.contains("document_translation_limit")) throw new DocumentFailure("DOCUMENT_TRANSLATION_LIMIT");
                if (detail.contains("provider_not_configured")) throw new DocumentFailure("PROVIDER_NOT_CONFIGURED");
            }
            org.slf4j.LoggerFactory.getLogger(DocumentProcessor.class).warn(
                    "Document translator rejected job {} with status {}: {}",
                    job.id, status, responseBody);
            throw new DocumentFailure("DOCUMENT_PARSE_FAILED");
        } catch (org.springframework.web.client.HttpServerErrorException exception) {
            org.slf4j.LoggerFactory.getLogger(DocumentProcessor.class).warn(
                    "Document translator failed job {} with status {}: {}",
                    job.id, exception.getStatusCode().value(), exception.getResponseBodyAsString());
            throw new DocumentFailure("DOCUMENT_TRANSLATION_FAILED");
        } catch (org.springframework.web.client.ResourceAccessException exception) {
            throw new DocumentFailure("DOCUMENT_FAILED");
        }
    }

    private void scanWithClamAv(byte[] data) throws IOException {
        try (Socket socket = new Socket(settings.clamavHost(), settings.clamavPort());
             DataOutputStream output = new DataOutputStream(socket.getOutputStream());
             var input = socket.getInputStream()) {
            socket.setSoTimeout(20_000);
            output.write("zINSTREAM\0".getBytes(StandardCharsets.UTF_8));
            for (int offset = 0; offset < data.length; offset += 64 * 1024) {
                int length = Math.min(64 * 1024, data.length - offset);
                output.writeInt(length);
                output.write(data, offset, length);
            }
            output.writeInt(0);
            output.flush();
            ByteArrayOutputStream response = new ByteArrayOutputStream();
            int current;
            while ((current = input.read()) != -1) {
                if (current == 0) break;
                response.write(current);
            }
            String result = response.toString(StandardCharsets.UTF_8);
            if (result.contains("FOUND")) throw new DocumentFailure("MALWARE_DETECTED");
            if (!result.contains("OK")) throw new DocumentFailure("CLAMAV_SCAN_FAILED");
        }
    }

    private void transition(String id, String expected, String next, int progress) {
        if (jobs.transition(id, expected, next, progress) == 0) throw new DocumentFailure("DOCUMENT_CANCELLED");
    }

    private void updateProgress(String id, int progress) {
        if (jobs.updateProgress(id, Math.min(90, progress)) == 0) throw new DocumentFailure("DOCUMENT_CANCELLED");
    }

    private void failJob(String id, String errorCode) {
        jobs.fail(id, errorCode.equals("MALWARE_DETECTED") ? "QUARANTINED" : "FAILED", errorCode);
    }

    private static String errorCode(Exception exception) {
        if (exception instanceof DocumentFailure failure) return failure.code;
        if (exception instanceof TranslationFailure failure) return failure.code;
        String message = exception.getMessage();
        if (message != null && message.matches("[A-Z_]{1,48}")) return message;
        return "DOCUMENT_FAILED";
    }

    private static final class DocumentFailure extends RuntimeException {
        private final String code;
        private DocumentFailure(String code) {
            super(code);
            this.code = code;
        }
    }
}
