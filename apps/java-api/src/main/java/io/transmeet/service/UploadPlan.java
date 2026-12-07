package io.transmeet.service;

import java.util.Map;

public record UploadPlan(String uploadUrl, Map<String, String> uploadFields, String objectKey, int maxBytes) {}
