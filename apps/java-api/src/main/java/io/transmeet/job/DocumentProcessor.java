package io.transmeet.job;

import io.transmeet.service.*;

import io.transmeet.entity.*;
import io.transmeet.repository.*;
import io.transmeet.service.*;
import io.transmeet.config.TransMeetProperties;
import io.transmeet.repository.*;

import io.transmeet.config.TransMeetProperties;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.net.Socket;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import org.apache.poi.ss.usermodel.Cell;
import org.apache.poi.ss.usermodel.CellType;
import org.apache.poi.ss.usermodel.DataFormatter;
import org.apache.poi.ss.usermodel.Row;
import org.apache.poi.ss.usermodel.Workbook;
import org.apache.poi.ss.usermodel.WorkbookFactory;
import org.apache.poi.xwpf.usermodel.ParagraphAlignment;
import org.apache.poi.xwpf.usermodel.XWPFDocument;
import org.apache.poi.xwpf.usermodel.XWPFParagraph;
import org.springframework.core.ParameterizedTypeReference;
import org.springframework.http.MediaType;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.scheduling.concurrent.ThreadPoolTaskExecutor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.client.RestClient;

@Service
public class DocumentProcessor {
    private static final int MAX_CELLS = 5000;
    private static final int MAX_CELL_CHARACTERS = 8000;
    private static final int MAX_EXTRACTED_TEXT = 5 * 1024 * 1024;
    private final DocumentJobRepository jobs;
    private final DocumentJobClaimer claimer;
    private final DocumentStorage storage;
    private final TranslationService translator;
    private final TransMeetProperties.Documents settings;
    private final RestClient restClient;
    private final ThreadPoolTaskExecutor jobExecutor;

    public DocumentProcessor(
            DocumentJobRepository jobs, DocumentJobClaimer claimer, DocumentStorage storage, TranslationService translator,
            TransMeetProperties properties, RestClient restClient, ThreadPoolTaskExecutor jobExecutor) {
        this.jobs = jobs;
        this.claimer = claimer;
        this.storage = storage;
        this.translator = translator;
        this.settings = properties.documents();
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
            byte[] result;
            String extension;
            String resultMime;
            if (job.mimeType.equals(DocumentStorage.XLSX_MIME)) {
                validateSpreadsheet(data);
                transition(job.id, "EXTRACTING", "TRANSLATING", 25);
                result = translateWorkbook(job, data);
                extension = "xlsx";
                resultMime = DocumentStorage.XLSX_MIME;
            } else {
                String extracted = extractText(data, job.mimeType);
                List<String> blocks = splitBlocks(extracted);
                if (blocks.isEmpty()) throw new DocumentFailure("NO_TEXT");
                if (blocks.size() > 100) throw new DocumentFailure("DOCUMENT_TRANSLATION_LIMIT");
                transition(job.id, "EXTRACTING", "TRANSLATING", 25);
                List<String> translated = new ArrayList<>();
                for (int index = 0; index < blocks.size(); index++) {
                    translated.add(translate(blocks.get(index), job));
                    updateProgress(job.id, 25 + Math.round((index + 1) * 65.0f / blocks.size()));
                }
                result = makeDocx(translated);
                extension = "docx";
                resultMime = DocumentStorage.DOCX_MIME;
            }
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

    private byte[] translateWorkbook(DocumentJobEntity job, byte[] input) throws Exception {
        try (Workbook workbook = WorkbookFactory.create(new ByteArrayInputStream(input))) {
            List<Cell> cells = new ArrayList<>();
            for (int sheetIndex = 0; sheetIndex < workbook.getNumberOfSheets(); sheetIndex++) {
                var sheet = workbook.getSheetAt(sheetIndex);
                for (Row row : sheet) {
                    for (Cell cell : row) {
                        if (cell.getCellType() == CellType.STRING) cells.add(cell);
                    }
                }
            }
            if (cells.isEmpty()) throw new DocumentFailure("NO_TEXT");
            if (cells.size() > MAX_CELLS) throw new DocumentFailure("DOCUMENT_TRANSLATION_LIMIT");
            for (int index = 0; index < cells.size(); index++) {
                Cell cell = cells.get(index);
                String original = cell.getStringCellValue();
                if (!original.isBlank()) {
                    if (original.length() > MAX_CELL_CHARACTERS) throw new DocumentFailure("DOCUMENT_TRANSLATION_LIMIT");
                    int prefixLength = leadingWhitespace(original);
                    int end = trailingWhitespaceStart(original, prefixLength);
                    String translated = translate(original.substring(prefixLength, end), job);
                    cell.setCellValue(original.substring(0, prefixLength) + translated + original.substring(end));
                }
                updateProgress(job.id, 25 + Math.round((index + 1) * 65.0f / cells.size()));
            }
            try (ByteArrayOutputStream output = new ByteArrayOutputStream()) {
                workbook.write(output);
                return output.toByteArray();
            }
        }
    }

    private byte[] makeDocx(List<String> blocks) throws IOException {
        try (XWPFDocument document = new XWPFDocument();
             ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            for (String block : blocks) {
                for (String paragraphText : block.split("\\n{2,}")) {
                    XWPFParagraph paragraph = document.createParagraph();
                    paragraph.setAlignment(ParagraphAlignment.LEFT);
                    paragraph.createRun().setText(paragraphText);
                }
            }
            document.write(output);
            return output.toByteArray();
        }
    }

    private String extractText(byte[] data, String mimeType) {
        Map<String, Object> body = Map.of(
                "data", java.util.Base64.getEncoder().encodeToString(data),
                "mimeType", mimeType
        );
        Map<String, Object> response = restClient.post()
                .uri(settings.parserUrl().replaceAll("/$", "") + "/extract")
                .contentType(MediaType.APPLICATION_JSON)
                .body(body)
                .retrieve()
                .body(new ParameterizedTypeReference<>() {});
        Object text = response == null ? null : response.get("text");
        if (!(text instanceof String value) || value.isBlank()) throw new DocumentFailure("NO_TEXT");
        if (value.length() > MAX_EXTRACTED_TEXT) throw new DocumentFailure("DOCUMENT_TRANSLATION_LIMIT");
        return value;
    }

    private void validateSpreadsheet(byte[] data) {
        try {
            restClient.post()
                    .uri(settings.parserUrl().replaceAll("/$", "") + "/validate-xlsx")
                    .contentType(MediaType.APPLICATION_JSON)
                    .body(Map.of("data", java.util.Base64.getEncoder().encodeToString(data)))
                    .retrieve()
                    .toBodilessEntity();
        } catch (org.springframework.web.client.HttpClientErrorException exception) {
            if (exception.getStatusCode().value() == 413) throw new DocumentFailure("DOCUMENT_TRANSLATION_LIMIT");
            throw new DocumentFailure("DOCUMENT_PARSE_FAILED");
        }
    }

    private String translate(String text, DocumentJobEntity job) {
        try {
            return translator.translate(new TranslationInput(text, job.sourceLanguage, job.targetLanguage)).translatedText();
        } catch (TranslationFailure exception) {
            throw new DocumentFailure(exception.code);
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

    private static List<String> splitBlocks(String text) {
        List<String> blocks = new ArrayList<>();
        String current = "";
        for (String raw : text.split("\\n{2,}")) {
            String paragraph = raw.trim();
            if (paragraph.isEmpty()) continue;
            if (paragraph.length() > 8000) {
                if (!current.isEmpty()) blocks.add(current);
                current = "";
                for (int offset = 0; offset < paragraph.length(); offset += 8000) {
                    blocks.add(paragraph.substring(offset, Math.min(offset + 8000, paragraph.length())));
                }
            } else if ((current.isEmpty() ? paragraph : current + "\n\n" + paragraph).length() > 8000) {
                blocks.add(current);
                current = paragraph;
            } else {
                current = current.isEmpty() ? paragraph : current + "\n\n" + paragraph;
            }
        }
        if (!current.isEmpty()) blocks.add(current);
        return blocks;
    }

    private static int leadingWhitespace(String value) {
        int index = 0;
        while (index < value.length() && Character.isWhitespace(value.charAt(index))) index++;
        return index;
    }

    private static int trailingWhitespaceStart(String value, int start) {
        int index = value.length();
        while (index > start && Character.isWhitespace(value.charAt(index - 1))) index--;
        return index;
    }

    private static final class DocumentFailure extends RuntimeException {
        private final String code;
        private DocumentFailure(String code) {
            super(code);
            this.code = code;
        }
    }
}
