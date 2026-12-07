package io.transmeet.controller;

import io.transmeet.entity.*;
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
import static io.transmeet.dto.ApiDtos.*;
import io.transmeet.service.DocumentApplicationService;

@RestController
@RequestMapping("/api/v1/documents")
public class DocumentController {
    private final DocumentApplicationService service;

    public DocumentController(DocumentApplicationService service) {
        this.service = service;
    }

    @PostMapping
    org.springframework.http.ResponseEntity<CreateDocumentResponse> create(
            HttpServletRequest request, @RequestBody(required = false) CreateDocumentRequest body) {
        return service.create(request, body);
    }
    @PostMapping("/{id}/complete-upload")
    org.springframework.http.ResponseEntity<DocumentQueuedResponse> completeUpload(
            HttpServletRequest request, @PathVariable String id) {
        return service.completeUpload(request, id);
    }
    @GetMapping("/{id}")
    DocumentStatusResponse status(HttpServletRequest request, @PathVariable String id) {
        return service.status(request, id);
    }
    @GetMapping("/{id}/result")
    DocumentResultResponse result(HttpServletRequest request, @PathVariable String id) {
        return service.result(request, id);
    }
    @DeleteMapping("/{id}")
    OkResponse delete(HttpServletRequest request, @PathVariable String id) {
        return service.delete(request, id);
    }
}
