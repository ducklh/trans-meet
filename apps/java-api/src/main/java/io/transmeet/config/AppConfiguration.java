package io.transmeet.config;

import java.net.URI;
import java.util.List;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.cache.annotation.EnableCaching;
import org.springframework.data.redis.connection.RedisConnectionFactory;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.web.client.RestClient;
import org.springframework.web.servlet.config.annotation.CorsRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

@Configuration
@EnableConfigurationProperties(TransMeetProperties.class)
@EnableCaching
public class AppConfiguration {
    @Bean
    RestClient restClient() {
        return RestClient.builder().build();
    }

    @Bean
    StringRedisTemplate stringRedisTemplate(RedisConnectionFactory connectionFactory) {
        return new StringRedisTemplate(connectionFactory);
    }

    @Bean
    WebMvcConfigurer corsConfigurer(TransMeetProperties properties) {
        List<String> origins = allowedOrigins(properties);
        return new WebMvcConfigurer() {
            @Override
            public void addCorsMappings(CorsRegistry registry) {
                registry.addMapping("/api/**")
                        .allowedOrigins(origins.toArray(String[]::new))
                        .allowedMethods("GET", "POST", "PATCH", "DELETE", "OPTIONS")
                        .allowedHeaders("Content-Type", "X-CSRF-Token", "X-Internal-Token")
                        .allowCredentials(true)
                        .maxAge(600);
            }
        };
    }

    public static List<String> allowedOrigins(TransMeetProperties properties) {
        if (properties.codespaces() != null
                && properties.codespaces().name() != null
                && properties.codespaces().name().matches("[a-z0-9-]+")
                && properties.codespaces().domain() != null
                && properties.codespaces().domain().matches("[a-z0-9.-]+")) {
            return List.of(
                    "https://" + properties.codespaces().name() + "-3000." + properties.codespaces().domain(),
                    "https://" + properties.codespaces().name() + "-3001." + properties.codespaces().domain());
        }
        return java.util.stream.Stream.of(properties.appBaseUrl(), properties.adminBaseUrl())
                .filter(value -> value != null && !value.isBlank())
                .map(value -> URI.create(value).resolve("/").toString().replaceAll("/$", ""))
                .distinct()
                .toList();
    }
}
