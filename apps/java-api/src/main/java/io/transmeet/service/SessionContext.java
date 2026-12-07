package io.transmeet.service;

import io.transmeet.entity.SessionEntity;
import io.transmeet.entity.UserEntity;

public record SessionContext(SessionEntity session, UserEntity user) {}
