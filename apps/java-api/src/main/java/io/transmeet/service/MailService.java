package io.transmeet.service;

import io.transmeet.exception.ApiException;

import io.transmeet.entity.*;
import io.transmeet.repository.*;
import io.transmeet.exception.ApiException;
import io.transmeet.repository.*;

import io.transmeet.config.TransMeetProperties;
import org.springframework.mail.javamail.JavaMailSender;
import org.springframework.mail.javamail.MimeMessageHelper;
import org.springframework.stereotype.Service;

import jakarta.mail.internet.MimeMessage;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;

@Service
public class MailService {
    private final JavaMailSender mailSender;
    private final TransMeetProperties properties;

    public MailService(JavaMailSender mailSender, TransMeetProperties properties) {
        this.mailSender = mailSender;
        this.properties = properties;
    }

    public void send(String recipient, String subject, String body) {
        try {
            MimeMessage message = mailSender.createMimeMessage();
            MimeMessageHelper helper = new MimeMessageHelper(message, true, StandardCharsets.UTF_8.name());
            helper.setFrom("noreply@trans-meet.local", "Trans Meet");
            helper.setTo(recipient);
            helper.setSubject(subject);
            helper.setText(body, body);
            mailSender.send(message);
        } catch (Exception exception) {
            throw new RuntimeException("Could not create email message", exception);
        }
    }

    public void sendActionEmail(String recipient, String subject, String title, String eyebrow,
                                String description, String actionText, String actionUrl,
                                String footnote, String plainText) {
        try {
            String html = loadTemplate()
                    .replace("{{title}}", escapeHtml(title))
                    .replace("{{eyebrow}}", escapeHtml(eyebrow))
                    .replace("{{description}}", escapeHtml(description))
                    .replace("{{actionText}}", escapeHtml(actionText))
                    .replace("{{actionUrl}}", escapeHtml(actionUrl))
                    .replace("{{footnote}}", escapeHtml(footnote));

            MimeMessage message = mailSender.createMimeMessage();
            MimeMessageHelper helper = new MimeMessageHelper(message, true, StandardCharsets.UTF_8.name());
            helper.setFrom("noreply@trans-meet.local", "Trans Meet");
            helper.setTo(recipient);
            helper.setSubject(subject);
            helper.setText(plainText, html);
            mailSender.send(message);
        } catch (Exception exception) {
            throw new RuntimeException("Could not send email", exception);
        }
    }

    private String loadTemplate() throws Exception {
        try (InputStream stream = getClass().getResourceAsStream("/templates/trans-meet-email.html")) {
            if (stream == null) throw new IllegalStateException("Email template not found");
            return new String(stream.readAllBytes(), StandardCharsets.UTF_8);
        }
    }

    private String escapeHtml(String value) {
        return value.replace("&", "&amp;")
                .replace("<", "&lt;")
                .replace(">", "&gt;")
                .replace("\"", "&quot;")
                .replace("'", "&#39;");
    }

    public String actionUrl(String action, String token) {
        return properties.appBaseUrl() + "/" + action + "#token="
                + java.net.URLEncoder.encode(token, java.nio.charset.StandardCharsets.UTF_8);
    }
}
