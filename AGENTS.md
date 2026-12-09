# Trans Meet: coding map

Start here before changing code. This map is an index, not a substitute for checking the source files that implement the affected behavior. Read the relevant path end-to-end; do not reread unrelated subsystems.

## Required maintenance for coding assistants

After **every task that changes source code**, update this file before finishing, whether or not the user asks. Keep the system map accurate and add one concise dated entry to the change log. For implementation-only changes that do not alter the map, still add a short entry. Do not copy diffs or sensitive values into this file. Keep only the latest 10 change-log entries.

For documentation-only changes, update the map only if its guidance or system facts changed. If code was not changed, do not add a code-change log entry.

## Repository map

- The root is an npm-workspaces monorepo. The canonical scripts are in [package.json](./package.json).
- **Web meeting and user UI:** [apps/web/src/main.tsx](./apps/web/src/main.tsx), styles in [apps/web/src/style.css](./apps/web/src/style.css). The Vite dev server proxies `/api` to the API on port 4000; see [apps/web/vite.config.ts](./apps/web/vite.config.ts). Keep meeting-room chat/media UI isolated from workspace homepage changes.
- **Admin UI:** [apps/admin/src/main.tsx](./apps/admin/src/main.tsx), styles in [apps/admin/src/style.css](./apps/admin/src/style.css). It uses the same `/api/v1` API, with admin-specific routes.
- **Java API (current backend):** controllers under [apps/java-api/src/main/java/io/transmeet/controller](./apps/java-api/src/main/java/io/transmeet/controller), business operations under `service/`, DTOs in `dto/ApiDtos.java`, persistence entities/repositories under `entity/` and `repository/`. Security and WebSocket setup live in `SecurityConfiguration.java`, `SecurityIpPolicyFilter.java`, and `RoomWebSocketConfiguration.java`.
- **Database:** PostgreSQL schema changes use Flyway migrations in [apps/java-api/src/main/resources/db/migration](./apps/java-api/src/main/resources/db/migration). Add a new migration for schema changes; do not edit an already-applied migration.
- **LiveKit speech agent:** [apps/agent/src/index.ts](./apps/agent/src/index.ts) consumes microphone/system-audio tracks, checks per-member consent through the Java internal API, publishes realtime events through Redis, and sends finalized speech chat to the API. Per-member noise filtering is an opt-in STT-only RNNoise stage in [apps/agent/src/noise-filter.ts](./apps/agent/src/noise-filter.ts); it does not alter call audio. Transcript buffering, chunking, and silence timing are in [apps/agent/src/speech-chat.ts](./apps/agent/src/speech-chat.ts).
- **Document services:** Java document API/job handling is in `DocumentController`, `DocumentApplicationService`, `DocumentJobClaimer`, and `DocumentProcessor`. The isolated Node validation/extraction service is [apps/parser/src/server.ts](./apps/parser/src/server.ts); the Python document translation/OCR service is [apps/python-document-translator/app/main.py](./apps/python-document-translator/app/main.py). Check the relevant file-type path before changing document behavior.
- **Translation:** Java provider selection, translation adapters (Gemini, Google, and LM Studio), masking, and glossary handling are in [apps/java-api/src/main/java/io/transmeet/service/TranslationService.java](./apps/java-api/src/main/java/io/transmeet/service/TranslationService.java). Provider settings are bound in [apps/java-api/src/main/java/io/transmeet/config/TransMeetProperties.java](./apps/java-api/src/main/java/io/transmeet/config/TransMeetProperties.java); shared language/types are in [packages/shared/src/index.ts](./packages/shared/src/index.ts).
- **Runtime topology/config:** [docker-compose.yml](./docker-compose.yml) defines web, admin, Java API, agent, parser, Python document translator, database, Redis, LiveKit, and supporting services. Environment variable names/defaults are documented in [.env.example](./.env.example). Never put secrets in this guide or source control.

## Main request flows

### Meetings, chat, and speech

1. The web client calls `/api/v1/rooms/...` and opens the room event WebSocket. The Java `RoomController` delegates room behavior to `RoomApplicationService`; WebSocket setup/tickets are in `RoomWebSocketConfiguration` and the room service.
2. LiveKit media is client-to-LiveKit. Microphone and system-audio recognition have separate consent fields; inspect the web controls, Java room preferences/internal agent service, and agent reconciliation together when changing consent or recognition.
3. The agent publishes transcript/translation events through Redis. Finalized spoken text is submitted to the internal Java API and then follows the room chat persistence/translation flow. Audio itself is not the chat record; check current consent, retention, and UI claims before changing this path.
4. The web meeting UI, room state, and styling are concentrated in `apps/web/src/main.tsx` and `style.css`; avoid broad edits to this large file when a focused component/helper change is enough.
5. A host can permanently delete a room; ending a room also deletes it when it has no saved chat messages. Room-row locking coordinates chat writes and membership changes with cleanup.
6. Room hosts select a language pair at creation. Hosts start in the selected direction, new members start in the reverse direction, and the room API only accepts those two languages.

### Documents and translations

- User-facing API routes are in the Java controllers; validation and business rules are in the corresponding service. Follow upload → storage/job → processor → parser/translator → status/download before changing document behavior.
- Translation providers are shared across text/chat/document flows where configured. Preserve masking/error behavior in the translation provider; do not add success-shaped fallbacks.

## Change and validation checklist

1. Read this map, then inspect the touched implementation, its callers, and any DTO/API contract or migration it depends on.
2. Search for an existing helper/pattern before adding a duplicate. Preserve explicit errors, consent checks, authentication, and authorization.
3. Run the smallest relevant test/build first. Common repository commands:
   - `npm run build` — JavaScript/TypeScript workspaces.
   - `npm test` — workspace Node tests.
   - `npm run lint` / `npm run typecheck` — workspace checks.
   - `npm run test:java` / `npm run build:java` — Java API tests/package.
   - Target one npm workspace when possible, e.g. `npm run typecheck --workspace @trans-meet/web`.
4. Check `git diff --check`, review the final diff, and update this file and the change log after any source-code change.
5. Do not run destructive data/volume commands such as `docker compose down -v` unless explicitly requested and confirmed.

## Change log

- 2026-12-09: Redesigned the meeting workspace homepage with a dark premium SaaS layout, Lucide icons, filters, skeletons, and confirmation modal; room chat remained unchanged.
- 2026-12-09: Added configurable OpenAI-compatible LM Studio translation for text, chat, and documents.
- 2026-12-09: Added host-selected room language pairs, reverse defaults for members, and API enforcement.
- 2026-12-09: Pruned development dependencies from the agent runtime image.
- 2026-12-09: Increased npm download concurrency for the agent image build.
- 2026-12-09: Configured Compose to limit concurrent engine operations for sequential service builds.
- 2026-12-09: Added opt-in STT noise filtering and host/automatic room deletion behavior.
- 2026-12-09: Added this repository map and persistent maintenance guidance; no source code changed.
