package io.transmeet.controller;

import io.transmeet.entity.*;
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
import static io.transmeet.dto.ApiDtos.*;
import io.transmeet.service.TranslationApplicationService;

@RestController
@RequestMapping("/api/v1/translations")
public class TranslationController {
    private final TranslationApplicationService service;

    public TranslationController(TranslationApplicationService service) {
        this.service = service;
    }

    @GetMapping("/capabilities")
    TranslationCapabilitiesResponse capabilities() {
        return service.capabilities();
    }
    @PostMapping
    TranslationResponse translate(HttpServletRequest request, @RequestBody(required = false) TranslateRequest body) {
        return service.translate(request, body);
    }
    @GetMapping
    TranslationHistoryResponse history(HttpServletRequest request) {
        return service.history(request);
    }
    @DeleteMapping("/{id}")
    OkResponse delete(HttpServletRequest request, @PathVariable String id) {
        return service.delete(request, id);
    }
}
