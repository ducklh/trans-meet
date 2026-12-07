package io.transmeet;

import io.transmeet.service.*;

import io.transmeet.entity.*;
import io.transmeet.repository.*;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.scheduling.annotation.EnableScheduling;

@SpringBootApplication
@EnableScheduling
public class TransMeetApplication {
    public static void main(String[] args) {
        SpringApplication.run(TransMeetApplication.class, args);
    }
}
