package io.transmeet.job;

import io.transmeet.service.*;

import io.transmeet.entity.*;
import io.transmeet.repository.*;
import io.transmeet.service.*;
import io.transmeet.config.TransMeetProperties;
import io.transmeet.repository.*;

import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class DocumentJobClaimer {
    private final DocumentJobRepository jobs;

    public DocumentJobClaimer(DocumentJobRepository jobs) {
        this.jobs = jobs;
    }

    @Transactional
    public DocumentJobEntity claimNext() {
        DocumentJobEntity job = jobs.claimNextQueued().orElse(null);
        if (job == null || job.deletedAt != null) return null;
        job.status = "SCANNING";
        job.progress = 5;
        return jobs.save(job);
    }
}
