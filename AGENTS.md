# Trans Meet: coding map

Start here before changing code. This map is an index, not a substitute for checking the source files that implement the affected behavior. Read the relevant path end-to-end; do not reread unrelated subsystems.

## Required maintenance for coding assistants

After **every task that changes source code**, update this file before finishing, whether or not the user asks. Keep the system map accurate and add one concise dated entry to the change log. For implementation-only changes that do not alter the map, still add a short entry. Do not copy diffs or sensitive values into this file. Keep only the latest 10 change-log entries.

For documentation-only changes, update the map only if its guidance or system facts changed. If code was not changed, do not add a code-change log entry.

## Repository map

- The repository contains a Java 17 / Spring Boot application and a small npm build toolchain for browser assets. The user-facing UI is Thymeleaf; React apps, the standalone agent/parser services, and document translation have been removed. The canonical UI build scripts are in [package.json](./package.json).
- **User UI:** [UserPageController.java](./apps/java-api/src/main/java/io/transmeet/controller/UserPageController.java) serves [workspace.html](./apps/java-api/src/main/resources/templates/workspace.html); interactive behavior is in [main.js](./apps/java-api/src/main/frontend/main.js) with PCM conversion in [speech-capture.js](./apps/java-api/src/main/frontend/speech-capture.js). Styles are in [workspace.css](./apps/java-api/src/main/resources/static/css/workspace.css). Bundle with `npm run build:ui`; Vite config is [vite.config.js](./apps/java-api/frontend/vite.config.js). Admin has no browser UI; its Java APIs, services, authorization, roles, and bootstrap remain.
- **Java application:** [apps/java-api](./apps/java-api) is Spring Boot 3.5 on Java 17, with Thymeleaf, Spring Security, Redis Cache, JPA, and WebSocket dependencies. MVC pages and API controllers coexist; business operations remain under `controller/` and `service/`. Preserve the existing custom origin/CSRF/session filters and service-level authorization.
- **Database:** the active local/AWS profiles use MySQL-compatible Aurora settings and Flyway migrations in [apps/java-api/src/main/resources/db/migration/mysql](./apps/java-api/src/main/resources/db/migration/mysql). PostgreSQL migrations in [apps/java-api/src/main/resources/db/migration](./apps/java-api/src/main/resources/db/migration) are historical and are not loaded by the MySQL profiles. Do not edit applied migrations.
- **Speech recognition:** [speech-capture.js](./apps/java-api/src/main/frontend/speech-capture.js) converts independently consented microphone or system audio to 16 kHz PCM for the authenticated room speech socket. [RoomSpeechWebSocketHandler.java](./apps/java-api/src/main/java/io/transmeet/RoomSpeechWebSocketHandler.java) enforces session/consent checks, and [SpeechRecognitionService.java](./apps/java-api/src/main/java/io/transmeet/service/SpeechRecognitionService.java) streams to Gemini Live, publishes transcript events through Redis, and persists finalized speech through the room chat flow.
- **Documents:** Document upload/translation was removed as an approved scope decision. The MySQL baseline's legacy `DocumentJob` table is dropped by `V3__remove_document_jobs.sql`; PostgreSQL migration history remains untouched.
- **Translation:** Java provider selection, adapters (Gemini, Google, and LM Studio), masking, and glossary handling are in [TranslationService.java](./apps/java-api/src/main/java/io/transmeet/service/TranslationService.java). Provider settings are bound in [TransMeetProperties.java](./apps/java-api/src/main/java/io/transmeet/config/TransMeetProperties.java).
- **Runtime topology/config:** [docker-compose.yml](./docker-compose.yml) runs the Java UI/API, local MySQL/Redis, LiveKit, and supporting services. The same Java origin serves Thymeleaf and `/api/v1`. Environment variable names/defaults are documented in [.env.example](./.env.example). Never put secrets in this guide or source control.

## Main request flows

### Meetings, chat, and speech

1. The web client calls `/api/v1/rooms/...` and opens the room event WebSocket. The Java `RoomController` delegates room behavior to `RoomApplicationService`; WebSocket setup/tickets are in `RoomWebSocketConfiguration` and the room service.
2. LiveKit carries call media. Microphone and system-audio recognition have separate consent fields; opted-in audio is separately captured by the browser and sent as PCM to the Java speech WebSocket. The Java handler revalidates session and consent while streaming; do not merge the consent fields or treat the speech stream as call media.
3. Java streams authorized audio to Gemini Live and publishes transcript/translation events through Redis. Finalized spoken text follows the room chat persistence/translation flow. Audio itself is not the chat record; check current consent, retention, and UI claims before changing this path.
4. The user workspace and meeting UI are implemented in `apps/java-api/src/main/frontend/main.js` and `workspace.html`; keep meeting/chat/media changes isolated from the workspace views where possible.
5. A host can permanently delete a room; ending a room also deletes it when it has no saved chat messages. Room-row locking coordinates chat writes and membership changes with cleanup.
6. Room hosts select a language pair at creation. Hosts start in the selected direction, new members start in the reverse direction, and the room API only accepts those two languages.

### Translation

- Translation providers serve text and meeting chat. Preserve masking/error behavior in the translation provider; do not add success-shaped fallbacks.

## Change and validation checklist

1. Read this map, then inspect the touched implementation, its callers, and any DTO/API contract or migration it depends on.
2. Search for an existing helper/pattern before adding a duplicate. Preserve explicit errors, consent checks, authentication, and authorization.
3. Run the smallest relevant test/build first. Common repository commands:
   - `npm run build:ui` — browser asset bundle.
   - `npm run test:java` / `npm run build:java` — Java API tests/package.
4. Check `git diff --check`, review the final diff, and update this file and the change log after any source-code change.
5. Do not run destructive data/volume commands such as `docker compose down -v` unless explicitly requested and confirmed.

## Change log

- 2026-12-10: Replaced React user/admin frontends with a same-origin Thymeleaf user UI and removed obsolete web packages/specification.
- 2026-12-10: Added browser-to-Java consented PCM speech streaming through Gemini Live while retaining LiveKit for call media.
- 2026-12-10: Removed the legacy LiveKit speech agent/internal API and unsupported RNNoise preference; Java owns consented speech streaming.
- 2026-12-10: Moved custom auth sessions to Redis and removed document translation, its UI, and parser/translator services.
- 2026-12-10: Established Java 17, Spring Security/Thymeleaf/Cache dependencies, local/AWS MySQL+Redis profiles, and a MySQL Flyway baseline; legacy UI and workers remain during migration.
- 2026-12-09: Redesigned the meeting workspace homepage with a dark premium SaaS layout, Lucide icons, filters, skeletons, and confirmation modal; room chat remained unchanged.
- 2026-12-09: Added configurable OpenAI-compatible LM Studio translation for text, chat, and documents.
- 2026-12-09: Added host-selected room language pairs, reverse defaults for members, and API enforcement.
- 2026-12-09: Pruned development dependencies from the agent runtime image.
- 2026-12-09: Increased npm download concurrency for the agent image build.
