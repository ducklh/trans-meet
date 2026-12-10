package io.transmeet.service;

import io.transmeet.entity.UserEntity;

public record SessionContext(AuthSession session, UserEntity user) {}
