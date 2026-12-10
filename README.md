# Trans Meet

Trans Meet is a Java 17 / Spring Boot application with a Thymeleaf user interface. It supports account management, text translation, multilingual meeting rooms, chat, and independently consented microphone/system-audio speech recognition. The only browser UI is the user application; Java admin APIs and authorization remain, but the separate admin UI has been retired. Document translation and its parser services are out of scope.

## Chạy bằng Docker

Yêu cầu Docker Engine và Docker Compose plugin.

```sh
cp .env.example .env
docker compose up --build -d
```

The Java service serves Thymeleaf pages, static assets, and `/api/v1` on the same origin. The local Compose stack provides Aurora-compatible MySQL, Redis, Mailpit, and LiveKit. The AWS profile targets Aurora MySQL and ElastiCache Redis; configure credentials and endpoints only through environment variables.

- User application and API health: http://localhost:3000 and http://localhost:3000/health/ready
- Mailpit: http://localhost:8025
- LiveKit signaling: ws://localhost:7880

In GitHub Codespaces, open the forwarded port `3000` URL (usually `https://<CODESPACE_NAME>-3000.<GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN>`). API requests and WebSockets use the same origin. Chat realtime uses short-lived, single-use tickets bound to the session and room to handle proxy-modified WebSocket origins.

For AWS + Nginx, set `LIVEKIT_URL=wss://chat.duclh.io.vn` so browsers use HTTPS/WSS for signaling. LiveKit advertises its public IP for ICE candidates; do not set `LIVEKIT_NODE_IP` to a loopback or Docker/private address. The EC2 security group must allow inbound TCP `7881` and UDP `7882-7883` in addition to HTTPS `443`. Nginx proxies signaling only; WebRTC media travels directly between the browser and the server's public IP. A TURN/TLS relay is needed for networks that block UDP.

Register through the user UI. Local email verification and password-reset links are available in Mailpit. Configure a translation provider in `.env`: `TRANSLATION_PROVIDER=gemini` with `GEMINI_API_KEY`, `google-cloud-translation` with `GOOGLE_TRANSLATE_API_KEY`, or `google-apps-script` with `GOOGLE_APPS_SCRIPT_URL` and `GOOGLE_APPS_SCRIPT_TOKEN`. Restart the service after changing provider settings. Translation settings apply to text and room chat. Google Apps Script uses the account's `LanguageApp` quota; see [the setup guide](#dùng-google-apps-script-languageapp) and [sample script](./docs/google-apps-script-translation.gs).

Before content is sent to a provider, the server masks values matching patterns for emails, phone numbers, long digit sequences, identifiers, and labeled names/accounts/addresses/cards. Original values are restored only within the server process. This pattern-based masking cannot identify every sensitive value. Configure a glossary with `TRANSLATION_GLOSSARY`, for example `[{"source":"AUTH_FAILED","targetLanguage":"vi","translation":"Lỗi xác thực"}]`. Provider credentials remain server-side. If a provider is not configured, translation returns an explicit configuration error rather than a fabricated result.

### Dùng Google Apps Script (`LanguageApp`)

1. Create a project at [script.google.com](https://script.google.com) and replace `Code.gs` with the contents of [google-apps-script-translation.gs](./docs/google-apps-script-translation.gs).
2. In **Project Settings → Script Properties**, add `TRANSLATION_API_TOKEN` using a random string of at least 32 characters. Set the same value as `GOOGLE_APPS_SCRIPT_TOKEN` in `.env`; do not commit the token.
3. Choose **Deploy → New deployment → Web app**. Set **Execute as** to your account and **Who has access** to **Anyone**, then deploy and authorize. The endpoint must be reachable by the server without a Google login; it accepts requests only with the token. Keep the URL and token private, and redeploy after script changes.
4. Copy the `/exec` URL to `GOOGLE_APPS_SCRIPT_URL`, set `TRANSLATION_PROVIDER=google-apps-script`, then restart the API (for example `docker compose up -d --force-recreate api`).
5. Test a short translation. If it fails, check the URL, token, deployment access, and Apps Script quota. Rotate the token immediately if it is exposed.

Apps Script limits each `LanguageApp.translate` call to 4,500 characters, so longer text is split into chunks and may lose context. Pattern-based masking still runs before the request, but the remaining text is sent to Google.

### Quản trị

There is no separate admin web application. Admin APIs, roles, bootstrap, authorization, and auditing remain in Java. To create the first admin, set `ADMIN_BOOTSTRAP_EMAIL` and a unique `ADMIN_BOOTSTRAP_PASSWORD` of at least 16 characters in `.env`, start the API once, then remove both values. If the email already exists, the configured password must match the current password to promote the account; the API does not overwrite passwords. There is no default admin credential.

Admin APIs support user search/status/session revocation, IP allow/block policies, audit history, and management of masked terms. They do not expose passwords, tokens, conversations, documents, or translation history. Keep administrative credentials private and put any external access behind an authenticated VPN or access proxy. Forwarded IP headers are not trusted unless the directly trusted proxy CIDRs are configured.

The credentials in `.env.example` are local-development examples, not production settings. `docker compose down` preserves data. Do not use `docker compose down -v` unless you intend to irreversibly delete all local database and Redis volumes.

## Phạm vi MVP và giới hạn

- Email/password accounts support email verification, password reset, and session review/revocation.
- Text translation accepts entered or pasted content; it does not read or synchronize external chat applications.
- Translation history is saved only when the user enables it; individual records can be viewed and deleted.
- Document upload and translation are not available.
- Account deletion requires password confirmation and is irreversible.
- Meetings start in chat mode; microphone and camera are not connected by default. Saved messages remain available to approved members after leaving or room closure, but kicked members cannot rejoin or view that room. Room lists include rooms hosted or joined by the user. Open rooms can be re-entered subject to lobby/lock rules; ended rooms allow chat history only.
- Hosts choose the room language pair. The host starts in the selected direction and new members in the reverse direction; the API accepts only those two languages. Members choose their own language preference on first entry. Account defaults do not overwrite room-specific preferences.
- Hosts can rename, lock, close, or permanently delete a room. Closing deletes the room if it contains no saved messages. Room locking coordinates chat writes, membership changes, and cleanup.
- Microphone speech recognition requires an active call and microphone, and disabling the microphone revokes its recognition consent. System-audio sharing uses the browser's share picker, streams only the audio track, and has independent consent. Hosts can disable realtime processing for a room.
- Consented PCM is streamed separately from LiveKit to the authenticated Java WebSocket and Gemini; speech audio is not the chat record. After 3.5 seconds of silence, recognized speech is saved as a message with its source. Audio and unsent drafts are not persisted. System audio can mix multiple sources and is attributed to the sharing member; original speakers cannot be identified. Consented speech processing sends audio to Gemini, so calls are not end-to-end encrypted.
- Realtime speech has not been validated end-to-end with production credentials, providers, browsers, and audio hardware.
- Local Compose is not hardened for production or public access. Remote use requires TLS, firewall/NAT configuration, and a public LiveKit address.

## Phát triển và kiểm tra

Requirements: Node.js for the browser asset bundle, Java 17, Maven, MySQL, Redis, mail server, and LiveKit as needed.

```sh
npm ci
npm run build:ui
mvn -f apps/java-api/pom.xml test
mvn -f apps/java-api/pom.xml package
```

`npm run build:java` bundles the browser UI and packages the Java app; `npm run test:java` runs Java tests. For local Spring Boot development, build the UI assets first, then run `npm run dev:java`. Configure local MySQL with `SPRING_DATASOURCE_URL=jdbc:mysql://localhost:3306/transmeet?useUnicode=true&characterEncoding=utf8&connectionTimeZone=UTC`; Redis and other provider endpoints are set in `.env`.
