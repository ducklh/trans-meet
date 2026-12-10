# syntax=docker/dockerfile:1
FROM node:24.11.1-alpine AS ui-build
WORKDIR /workspace
COPY package.json package-lock.json ./
COPY apps/java-api/frontend ./apps/java-api/frontend
COPY apps/java-api/src/main/frontend ./apps/java-api/src/main/frontend
RUN npm ci --no-audit --no-fund
RUN npm run build:ui

FROM maven:3.9.9-eclipse-temurin-17 AS build
WORKDIR /workspace
COPY apps/java-api/pom.xml ./pom.xml
COPY apps/java-api/src ./src
COPY --from=ui-build /workspace/apps/java-api/src/main/resources/static/js ./src/main/resources/static/js
RUN --mount=type=cache,target=/root/.m2/repository mvn -B -q -DskipTests package

FROM eclipse-temurin:17-jre
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends curl \
    && rm -rf /var/lib/apt/lists/*
COPY --from=build /workspace/target/trans-meet-api-1.0.0.jar /app/trans-meet-api.jar
EXPOSE 4000
ENTRYPOINT ["java", "-XX:MaxRAMPercentage=75", "-jar", "/app/trans-meet-api.jar"]
