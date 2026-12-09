package io.transmeet.service;

import io.transmeet.exception.ApiException;

import io.transmeet.entity.*;
import io.transmeet.repository.*;
import io.transmeet.exception.ApiException;
import io.transmeet.repository.*;

import com.fasterxml.jackson.databind.ObjectMapper;
import io.transmeet.config.TransMeetProperties;
import jakarta.annotation.PostConstruct;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import software.amazon.awssdk.auth.credentials.AwsBasicCredentials;
import software.amazon.awssdk.auth.credentials.StaticCredentialsProvider;
import software.amazon.awssdk.core.ResponseInputStream;
import software.amazon.awssdk.core.sync.RequestBody;
import software.amazon.awssdk.regions.Region;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.S3Configuration;
import software.amazon.awssdk.services.s3.model.BucketAlreadyExistsException;
import software.amazon.awssdk.services.s3.model.BucketAlreadyOwnedByYouException;
import software.amazon.awssdk.services.s3.model.CreateBucketRequest;
import software.amazon.awssdk.services.s3.model.DeleteObjectRequest;
import software.amazon.awssdk.services.s3.model.GetObjectRequest;
import software.amazon.awssdk.services.s3.model.HeadBucketRequest;
import software.amazon.awssdk.services.s3.model.HeadObjectRequest;
import software.amazon.awssdk.services.s3.model.NoSuchBucketException;
import software.amazon.awssdk.services.s3.model.PutObjectRequest;
import software.amazon.awssdk.services.s3.model.CopyObjectRequest;
import software.amazon.awssdk.services.s3.presigner.S3Presigner;
import software.amazon.awssdk.services.s3.presigner.model.GetObjectPresignRequest;

@Service
public class DocumentStorage {
    public static final int MAX_FILE_BYTES = 20 * 1024 * 1024;
    public static final String XLSX_MIME =
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    public static final String DOCX_MIME =
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    public static final String PDF_MIME = "application/pdf";

    private static final DateTimeFormatter AWS_DATE = DateTimeFormatter.ofPattern("yyyyMMdd'T'HHmmss'Z'")
            .withZone(ZoneOffset.UTC);
    private static final DateTimeFormatter AWS_SHORT_DATE = DateTimeFormatter.ofPattern("yyyyMMdd")
            .withZone(ZoneOffset.UTC);
    private final TransMeetProperties.Minio settings;
    private final DocumentJobRepository jobs;
    private final S3Client internal;
    private final S3Presigner publicPresigner;

    public DocumentStorage(TransMeetProperties properties, DocumentJobRepository jobs) {
        this.settings = properties.minio();
        this.jobs = jobs;
        this.internal = createClient(settings.endpoint());
        this.publicPresigner = S3Presigner.builder()
                .endpointOverride(URI.create(settings.publicEndpoint()))
                .region(Region.US_EAST_1)
                .credentialsProvider(credentials())
                .serviceConfiguration(S3Configuration.builder().pathStyleAccessEnabled(true).build())
                .build();
    }

    @PostConstruct
    public void ensureBucketExists() {
    for (int attempt = 0; attempt < 30; attempt++) {
            try {
                internal.headBucket(HeadBucketRequest.builder().bucket(settings.bucket()).build());
                return;
            } catch (software.amazon.awssdk.services.s3.model.S3Exception exception) {
    if (exception.statusCode() != 404 && exception.statusCode() != 301) throw exception;
                try {
                    internal.createBucket(CreateBucketRequest.builder().bucket(settings.bucket()).build());
                    return;
                } catch (BucketAlreadyOwnedByYouException | BucketAlreadyExistsException alreadyExists) {
                    return;
                } catch (RuntimeException creationFailure) {
    if (attempt == 29) throw creationFailure;
    sleepForStorage();
                }
            } catch (RuntimeException exception) {
    if (attempt == 29) throw exception;
    sleepForStorage();
            }
        }
    }

    public UploadPlan createUpload(String objectKey, String mimeType) {
        Instant now = Instant.now();
        String date = AWS_DATE.format(now);
        String shortDate = AWS_SHORT_DATE.format(now);
        String scope = shortDate + "/us-east-1/s3/aws4_request";
        String credential = settings.accessKey() + "/" + scope;
        Map<String, Object> policy = new LinkedHashMap<>();
        policy.put("expiration", DateTimeFormatter.ISO_INSTANT.format(now.plusSeconds(300)));
        List<Object> conditions = new ArrayList<>();
        conditions.add(Map.of("bucket", settings.bucket()));
        conditions.add(Map.of("key", objectKey));
        conditions.add(Map.of("Content-Type", mimeType));
        conditions.add(Map.of("x-amz-algorithm", "AWS4-HMAC-SHA256"));
        conditions.add(Map.of("x-amz-credential", credential));
        conditions.add(Map.of("x-amz-date", date));
        conditions.add(List.of("content-length-range", 1, MAX_FILE_BYTES));
        policy.put("conditions", conditions);
        String encodedPolicy = Base64.getEncoder().encodeToString(encodeJson(policy).getBytes(StandardCharsets.UTF_8));
        String signature = java.util.HexFormat.of().formatHex(hmac(signingKey(shortDate), encodedPolicy));
        Map<String, String> fields = new LinkedHashMap<>();
        fields.put("key", objectKey);
        fields.put("Content-Type", mimeType);
        fields.put("x-amz-algorithm", "AWS4-HMAC-SHA256");
        fields.put("x-amz-credential", credential);
        fields.put("x-amz-date", date);
        fields.put("policy", encodedPolicy);
        fields.put("x-amz-signature", signature);
        String uploadUrl = settings.publicEndpoint().replaceAll("/$", "") + "/" + settings.bucket();
    return new UploadPlan(uploadUrl, fields, objectKey, MAX_FILE_BYTES);
    }

    public long getSize(String key) {
        return internal.headObject(HeadObjectRequest.builder().bucket(settings.bucket()).key(key).build())
                .contentLength();
    }

    public String getContentType(String key) {
        return internal.headObject(HeadObjectRequest.builder().bucket(settings.bucket()).key(key).build())
                .contentType();
    }

    public void copy(String sourceKey, String targetKey) {
        internal.copyObject(CopyObjectRequest.builder()
                .sourceBucket(settings.bucket())
                .sourceKey(sourceKey)
                .destinationBucket(settings.bucket())
                .destinationKey(targetKey)
                .build());
    }

    public byte[] read(String key) {
    try (ResponseInputStream<?> stream = internal.getObject(
                GetObjectRequest.builder().bucket(settings.bucket()).key(key).build())) {
            return stream.readAllBytes();
        } catch (java.io.IOException exception) {
    throw new IllegalStateException("Stored document could not be read.", exception);
        }
    }

    public void put(String key, byte[] bytes, String contentType) {
        internal.putObject(PutObjectRequest.builder()
                        .bucket(settings.bucket()).key(key).contentType(contentType).contentLength((long) bytes.length).build(),
                RequestBody.fromBytes(bytes));
    }

    public void delete(String key) {
        internal.deleteObject(DeleteObjectRequest.builder().bucket(settings.bucket()).key(key).build());
    }

    public String presignedDownload(String key, String filename, String contentType) {
        GetObjectRequest request = GetObjectRequest.builder()
                .bucket(settings.bucket())
                .key(key)
                .responseContentDisposition("attachment; filename=\"" + filename.replace("\"", "") + "\"")
                .responseContentType(contentType)
                .build();
        return publicPresigner.presignGetObject(GetObjectPresignRequest.builder()
                .signatureDuration(java.time.Duration.ofSeconds(120))
                .getObjectRequest(request)
                .build()).url().toString();
    }

    public void verifyUploadedContentType(String key, String expected) {
    if (!expected.equals(getContentType(key))) {
    throw new ApiException(HttpStatus.BAD_REQUEST, "INVALID_INPUT", "File size or MIME type is outside allowed limits.");
        }
    }

    @Transactional
    public void deleteJob(DocumentJobEntity job) {
        job.deletedAt = AuthService.utcNow();
        job.status = "DELETED";
        jobs.save(job);
    deleteKeys(job);
    }

    @Transactional
    public void deleteForUser(String userId) {
        LocalDateTime now = AuthService.utcNow();
    for (DocumentJobEntity job : jobs.findByUserId(userId)) {
            job.deletedAt = now;
            job.status = "DELETED";
            jobs.save(job);
    deleteKeys(job);
        }
    }

    public void deleteKeys(DocumentJobEntity job) {
    for (String key : java.util.stream.Stream.of(job.incomingKey, job.snapshotKey, job.resultKey)
                .filter(value -> value != null && !value.isBlank()).toList()) {
    delete(key);
        }
    }

    private S3Client createClient(String endpoint) {
        return S3Client.builder()
                .endpointOverride(URI.create(endpoint))
                .region(Region.US_EAST_1)
                .credentialsProvider(credentials())
                .serviceConfiguration(S3Configuration.builder().pathStyleAccessEnabled(true).build())
                .build();
    }

    private StaticCredentialsProvider credentials() {
        return StaticCredentialsProvider.create(AwsBasicCredentials.create(settings.accessKey(), settings.secretKey()));
    }

    private byte[] signingKey(String shortDate) {
        byte[] dateKey = hmac(("AWS4" + settings.secretKey()).getBytes(StandardCharsets.UTF_8), shortDate);
        byte[] regionKey = hmac(dateKey, "us-east-1");
        byte[] serviceKey = hmac(regionKey, "s3");
    return hmac(serviceKey, "aws4_request");
    }

    private static byte[] hmac(byte[] key, String value) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(key, "HmacSHA256"));
            return mac.doFinal(value.getBytes(StandardCharsets.UTF_8));
        } catch (Exception exception) {
    throw new IllegalStateException("Unable to sign object storage request.", exception);
        }
    }

    private static String encodeJson(Object value) {
        try {
    return new ObjectMapper().writeValueAsString(value);
        } catch (Exception exception) {
    throw new IllegalStateException("Unable to create object storage policy.", exception);
        }
    }

    private static void sleepForStorage() {
        try {
            Thread.sleep(2_000);
        } catch (InterruptedException exception) {
            Thread.currentThread().interrupt();
    throw new IllegalStateException("Interrupted while waiting for object storage.", exception);
        }
    }
}
