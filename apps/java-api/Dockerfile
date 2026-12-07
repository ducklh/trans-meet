FROM maven:3.9.9-eclipse-temurin-21 AS build
WORKDIR /workspace
COPY apps/java-api/pom.xml ./pom.xml
RUN mvn -B -q dependency:go-offline
COPY apps/java-api/src ./src
RUN mvn -B -q -DskipTests package

FROM eclipse-temurin:21-jre
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends curl \
    && rm -rf /var/lib/apt/lists/*
COPY --from=build /workspace/target/trans-meet-api-1.0.0.jar /app/trans-meet-api.jar
EXPOSE 4000
ENTRYPOINT ["java", "-XX:MaxRAMPercentage=75", "-jar", "/app/trans-meet-api.jar"]
