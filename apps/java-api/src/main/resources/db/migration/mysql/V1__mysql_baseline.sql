CREATE TABLE `User` (
    `id` VARCHAR(255) NOT NULL,
    `email` VARCHAR(255) NOT NULL,
    `passwordHash` VARCHAR(255) NOT NULL,
    `emailVerified` BOOLEAN NOT NULL DEFAULT FALSE,
    `role` VARCHAR(255) NOT NULL DEFAULT 'USER',
    `locked` BOOLEAN NOT NULL DEFAULT FALSE,
    `preferredLanguage` VARCHAR(255),
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,
    PRIMARY KEY (`id`),
    UNIQUE KEY `User_email_key` (`email`),
    KEY `User_role_locked_idx` (`role`, `locked`),
    CONSTRAINT `User_role_check` CHECK (`role` IN ('USER', 'ADMIN'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `Session` (
    `id` VARCHAR(255) NOT NULL,
    `userId` VARCHAR(255) NOT NULL,
    `tokenHash` VARCHAR(255) NOT NULL,
    `csrfHash` VARCHAR(255) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `lastSeenAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `idleExpires` DATETIME(3) NOT NULL,
    `expiresAt` DATETIME(3) NOT NULL,
    `revokedAt` DATETIME(3),
    PRIMARY KEY (`id`),
    UNIQUE KEY `Session_tokenHash_key` (`tokenHash`),
    KEY `Session_userId_revokedAt_idx` (`userId`, `revokedAt`),
    CONSTRAINT `Session_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User` (`id`)
        ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `AuthToken` (
    `id` VARCHAR(255) NOT NULL,
    `userId` VARCHAR(255) NOT NULL,
    `tokenHash` VARCHAR(255) NOT NULL,
    `kind` VARCHAR(255) NOT NULL,
    `expiresAt` DATETIME(3) NOT NULL,
    `usedAt` DATETIME(3),
    PRIMARY KEY (`id`),
    UNIQUE KEY `AuthToken_tokenHash_key` (`tokenHash`),
    KEY `AuthToken_userId_kind_idx` (`userId`, `kind`),
    CONSTRAINT `AuthToken_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User` (`id`)
        ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `Room` (
    `id` VARCHAR(255) NOT NULL,
    `code` VARCHAR(255) NOT NULL,
    `hostId` VARCHAR(255) NOT NULL,
    `name` VARCHAR(255) NOT NULL,
    `sourceLanguage` VARCHAR(255) NOT NULL DEFAULT 'vi',
    `targetLanguage` VARCHAR(255) NOT NULL DEFAULT 'ja',
    `passwordHash` VARCHAR(255),
    `lobbyEnabled` BOOLEAN NOT NULL DEFAULT TRUE,
    `locked` BOOLEAN NOT NULL DEFAULT FALSE,
    `realtimeEnabled` BOOLEAN NOT NULL DEFAULT FALSE,
    `realtimeDispatchId` VARCHAR(255),
    `closedAt` DATETIME(3),
    `authVersion` INT NOT NULL DEFAULT 0,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `expiresAt` DATETIME(3) NOT NULL,
    PRIMARY KEY (`id`),
    UNIQUE KEY `Room_code_key` (`code`),
    KEY `Room_hostId_createdAt_idx` (`hostId`, `createdAt`),
    CONSTRAINT `Room_hostId_fkey` FOREIGN KEY (`hostId`) REFERENCES `User` (`id`)
        ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `RoomMember` (
    `id` VARCHAR(255) NOT NULL,
    `roomId` VARCHAR(255) NOT NULL,
    `userId` VARCHAR(255) NOT NULL,
    `role` VARCHAR(255) NOT NULL DEFAULT 'participant',
    `status` VARCHAR(255) NOT NULL DEFAULT 'pending',
    `sttConsent` BOOLEAN NOT NULL DEFAULT FALSE,
    `systemAudioConsent` BOOLEAN NOT NULL DEFAULT FALSE,
    `noiseFilterEnabled` BOOLEAN NOT NULL DEFAULT FALSE,
    `receiveCaptions` BOOLEAN NOT NULL DEFAULT FALSE,
    `sourceLanguage` VARCHAR(255),
    `targetLanguage` VARCHAR(255) NOT NULL DEFAULT 'en',
    `languagePreferencesSet` BOOLEAN NOT NULL DEFAULT FALSE,
    `livekitIdentity` VARCHAR(255) NOT NULL,
    `joinedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `leftAt` DATETIME(3),
    PRIMARY KEY (`id`),
    UNIQUE KEY `RoomMember_roomId_userId_key` (`roomId`, `userId`),
    UNIQUE KEY `RoomMember_livekitIdentity_key` (`livekitIdentity`),
    KEY `RoomMember_roomId_status_idx` (`roomId`, `status`),
    CONSTRAINT `RoomMember_roomId_fkey` FOREIGN KEY (`roomId`) REFERENCES `Room` (`id`)
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `RoomMember_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User` (`id`)
        ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `RoomInvite` (
    `id` VARCHAR(255) NOT NULL,
    `roomId` VARCHAR(255) NOT NULL,
    `tokenHash` VARCHAR(255) NOT NULL,
    `expiresAt` DATETIME(3) NOT NULL,
    `revokedAt` DATETIME(3),
    PRIMARY KEY (`id`),
    UNIQUE KEY `RoomInvite_tokenHash_key` (`tokenHash`),
    CONSTRAINT `RoomInvite_roomId_fkey` FOREIGN KEY (`roomId`) REFERENCES `Room` (`id`)
        ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `RoomChatMessage` (
    `id` VARCHAR(255) NOT NULL,
    `roomId` VARCHAR(255) NOT NULL,
    `senderId` VARCHAR(255),
    `sourceText` TEXT NOT NULL,
    `sourceLanguage` VARCHAR(255),
    `audioSource` VARCHAR(255) NOT NULL DEFAULT 'text',
    `status` VARCHAR(255) NOT NULL DEFAULT 'PENDING',
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (`id`),
    KEY `RoomChatMessage_roomId_createdAt_idx` (`roomId`, `createdAt`),
    CONSTRAINT `RoomChatMessage_roomId_fkey` FOREIGN KEY (`roomId`) REFERENCES `Room` (`id`)
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `RoomChatMessage_senderId_fkey` FOREIGN KEY (`senderId`) REFERENCES `User` (`id`)
        ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `RoomChatTranslation` (
    `id` VARCHAR(255) NOT NULL,
    `messageId` VARCHAR(255) NOT NULL,
    `recipientId` VARCHAR(255) NOT NULL,
    `targetLanguage` VARCHAR(255) NOT NULL,
    `translatedText` TEXT NOT NULL,
    PRIMARY KEY (`id`),
    UNIQUE KEY `RoomChatTranslation_messageId_recipientId_key` (`messageId`, `recipientId`),
    CONSTRAINT `RoomChatTranslation_messageId_fkey` FOREIGN KEY (`messageId`)
        REFERENCES `RoomChatMessage` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT `RoomChatTranslation_recipientId_fkey` FOREIGN KEY (`recipientId`) REFERENCES `User` (`id`)
        ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `TranslationRecord` (
    `id` VARCHAR(255) NOT NULL,
    `userId` VARCHAR(255) NOT NULL,
    `sourceLanguage` VARCHAR(255),
    `targetLanguage` VARCHAR(255) NOT NULL,
    `sourceText` TEXT NOT NULL,
    `translatedText` TEXT NOT NULL,
    `provider` VARCHAR(255) NOT NULL,
    `model` VARCHAR(255) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (`id`),
    KEY `TranslationRecord_userId_createdAt_idx` (`userId`, `createdAt`),
    CONSTRAINT `TranslationRecord_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User` (`id`)
        ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `DocumentJob` (
    `id` VARCHAR(255) NOT NULL,
    `userId` VARCHAR(255) NOT NULL,
    `filename` VARCHAR(255) NOT NULL,
    `incomingKey` VARCHAR(255),
    `snapshotKey` VARCHAR(255),
    `resultKey` VARCHAR(255),
    `status` VARCHAR(255) NOT NULL DEFAULT 'PENDING_UPLOAD',
    `sourceLanguage` VARCHAR(255),
    `targetLanguage` VARCHAR(255) NOT NULL,
    `mimeType` VARCHAR(255) NOT NULL,
    `sizeBytes` INT NOT NULL DEFAULT 0,
    `sha256` VARCHAR(255),
    `progress` INT NOT NULL DEFAULT 0,
    `errorCode` VARCHAR(255),
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `expiresAt` DATETIME(3) NOT NULL,
    `deletedAt` DATETIME(3),
    PRIMARY KEY (`id`),
    KEY `DocumentJob_userId_createdAt_idx` (`userId`, `createdAt`),
    KEY `DocumentJob_status_createdAt_idx` (`status`, `createdAt`),
    CONSTRAINT `DocumentJob_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User` (`id`)
        ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `AuditEvent` (
    `id` VARCHAR(255) NOT NULL,
    `actorId` VARCHAR(255),
    `action` VARCHAR(255) NOT NULL,
    `resourceId` VARCHAR(255),
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (`id`),
    KEY `AuditEvent_createdAt_idx` (`createdAt`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `DeletionTombstone` (
    `id` VARCHAR(255) NOT NULL,
    `subject` VARCHAR(255) NOT NULL,
    `deletedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (`id`),
    UNIQUE KEY `DeletionTombstone_subject_key` (`subject`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `IpPolicy` (
    `id` VARCHAR(255) NOT NULL,
    `policyType` VARCHAR(255) NOT NULL,
    `cidr` VARCHAR(255) NOT NULL,
    `reason` VARCHAR(255) NOT NULL,
    `createdBy` VARCHAR(255),
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `expiresAt` DATETIME(3),
    PRIMARY KEY (`id`),
    KEY `IpPolicy_expiresAt_idx` (`expiresAt`),
    CONSTRAINT `IpPolicy_policyType_check` CHECK (`policyType` IN ('ALLOW', 'BLOCK')),
    CONSTRAINT `IpPolicy_createdBy_fkey` FOREIGN KEY (`createdBy`) REFERENCES `User` (`id`)
        ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `SensitiveTerm` (
    `id` VARCHAR(255) NOT NULL,
    `term` VARCHAR(255) NOT NULL,
    `normalizedTerm` VARCHAR(255) GENERATED ALWAYS AS (LOWER(`term`)) STORED,
    `createdBy` VARCHAR(255),
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (`id`),
    UNIQUE KEY `SensitiveTerm_term_lower_key` (`normalizedTerm`),
    KEY `SensitiveTerm_createdAt_idx` (`createdAt`),
    CONSTRAINT `SensitiveTerm_createdBy_fkey` FOREIGN KEY (`createdBy`) REFERENCES `User` (`id`)
        ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
