# Kế hoạch và đặc tả triển khai Trans Meet

> Tài liệu này vừa là kiến trúc vừa là yêu cầu triển khai cho agent. Khi có lựa chọn mở, ưu tiên các quyết định cố định trong mục 14; không dừng lại để hỏi lại những lựa chọn đã chốt.

## 1. Mục tiêu và giả định

Xây dựng ứng dụng web để:

- Dịch tin nhắn/văn bản do người dùng nhập hoặc dán và dịch tài liệu tải lên.
- Tổ chức phòng họp trực tuyến có phụ đề và bản dịch gần thời gian thực.
- Quản lý tài khoản, thành viên và quyền truy cập phòng.
- Dùng Gemini làm nhà cung cấp dịch ban đầu; có thể bổ sung Google Cloud Translation mà không buộc thay đổi giao diện hay luồng nghiệp vụ.

Trong MVP, “dịch tin nhắn” là dịch văn bản người dùng chủ động nhập/dán vào ứng dụng; không đồng nghĩa tích hợp, đọc hoặc đồng bộ tin nhắn từ WhatsApp, Telegram, email hay nền tảng bên thứ ba.

**Đánh giá tổng quan:** đặc tả này phù hợp để agent triển khai một MVP web có đủ ba luồng dịch tin nhắn/văn bản, tài liệu và cuộc họp, vì đã chốt stack, luồng dữ liệu, bảo mật, Docker và tiêu chí nghiệm thu. Đây không phải đặc tả production-ready: MVP không tích hợp nền tảng chat ngoài, không giữ nguyên layout PDF, cuộc gọi không có E2EE và việc dịch giọng nói phụ thuộc khả năng/model/quota thực tế của Gemini. Các giới hạn này phải được thể hiện trong giao diện/README, không được che bằng mock hoặc lời hứa chất lượng.

**Trạng thái mã nguồn hiện tại:** ứng dụng triển khai dịch văn bản, tài liệu PDF/DOCX, tài khoản, quản lý phiên, chat phòng họp dịch theo ngôn ngữ mỗi thành viên và cuộc gọi audio/video tùy chọn. Phòng mở ở chế độ chat-only, không kết nối mic/camera cho đến khi thành viên bật. Tin nhắn chat được lưu trong database. Nhận dạng micro chỉ bật được trong cuộc gọi đã kết nối khi mic đang bật; tắt mic sẽ thu hồi consent. Nhận dạng âm thanh hệ thống là lựa chọn riêng, dùng browser display capture và chỉ publish audio track; consent audio từ bất kỳ thành viên nào tự bật xử lý realtime cho phòng, host vẫn có thể tắt toàn phòng trong settings. Từng nguồn cần consent riêng và tin nhắn được gắn nhãn `microphone` hoặc `system_audio`; âm thanh hệ thống có thể trộn nhiều người/nguồn và được quy về người chia sẻ, không suy ra người nói gốc. Chưa xác minh tích hợp đầu-cuối với LiveKit/Gemini thật trong môi trường triển khai; không coi typecheck/unit tests là bằng chứng provider thật hoạt động.

Tài liệu này đề xuất kiến trúc MVP, chưa phải cam kết rằng dịch vụ bên thứ ba có thể xử lý dữ liệu theo chính sách lưu giữ mong muốn. Cần xác minh chính sách dữ liệu, khu vực xử lý và điều khoản của từng nhà cung cấp trước khi đưa dữ liệu nhạy cảm vào hệ thống.

## 2. Nguyên tắc thiết kế

1. **Máy chủ giữ bí mật**: API key, khóa ký token và thông tin kết nối cơ sở dữ liệu chỉ nằm trong secret manager hoặc biến môi trường phía máy chủ. Không gửi khóa nhà cung cấp xuống trình duyệt.
2. **Tối thiểu hóa dữ liệu**: không lưu âm thanh hoặc transcript/phụ đề cuộc họp trong MVP; lịch sử dịch văn bản và file kết quả chỉ được giữ theo lựa chọn/retention đã nêu.
3. **Mặc định riêng tư**: phòng họp riêng, mã tham gia khó đoán, thời hạn rõ ràng, quyền của host và cơ chế thu hồi.
4. **Tách nghiệp vụ khỏi nhà cung cấp**: API và giao diện chỉ gọi các hợp đồng nội bộ; adapter chịu trách nhiệm chuyển đổi yêu cầu/kết quả của Gemini hoặc Google.
5. **Không hạ cấp âm thầm**: lỗi nhà cung cấp hoặc thiếu tính năng phải báo rõ; chỉ chuyển nhà cung cấp nếu chính sách và người dùng cho phép.
6. **Bảo mật theo từng lớp**: xác thực, phân quyền, mã hóa, giới hạn tốc độ, kiểm toán và kiểm thử đều cần thiết; không có một tính năng đơn lẻ nào bảo đảm an toàn tuyệt đối.

## 3. Kiến trúc tổng thể

```text
Trình duyệt
  ├─ Web app: đăng nhập, tài liệu, phòng họp, phụ đề/bản dịch
  ├─ HTTPS API ───────────────────────────┐
  └─ WebRTC (âm thanh/hình ảnh)            │
                                             ▼
                                      Backend API
  ┌──────────────────────────────────────────┼─────────────────────────────┐
  │ Auth & Users │ Rooms & Membership │ Translation │ Documents │ Realtime │
  └──────────────────────────────────────────┼─────────────────────────────┘
                                             │
                    ┌────────────────────────┼───────────────────────┐
                    ▼                        ▼                       ▼
              PostgreSQL               Redis/queue              Object storage
         users, rooms, audit      rate limit, jobs, presence   tài liệu mã hóa
                                             │
                                             ▼
                                    Provider adapters
                             ┌───────────────┴──────────────┐
                             ▼                              ▼
                       Gemini adapter              Google Translate adapter
```

### Thành phần được chọn cho MVP

- **Web**: TypeScript + React + Vite. The current implementation is a browser SPA served by Nginx; do not describe it as Next.js or rely on Next-specific server rendering.
- **Backend hiện tại**: Java 21 + Spring Boot 3; REST cho nghiệp vụ, WebSocket cho sự kiện realtime.
- **Database/ORM**: PostgreSQL + Spring Data JPA/Flyway cho API Java.
- **Queue/cache**: PostgreSQL-backed document queue được Java poll với `FOR UPDATE SKIP LOCKED`; Redis cho pub/sub realtime.
- **File storage**: MinIO trong Docker Compose, bucket private.
- **Cuộc gọi**: LiveKit self-hosted qua WebRTC; backend phát hành token giới hạn phòng/vai trò.
- **Dịch**: Gemini, Google Cloud Translation và Google Apps Script `LanguageApp` qua shared server-side adapter; chọn bằng `TRANSLATION_PROVIDER`. Cùng hợp đồng được dùng cho văn bản và tài liệu, không tự động fallback.
- **Realtime audio**: worker xử lý audio tạm thời qua hợp đồng `SpeechToTextProvider`; không phụ thuộc trực tiếp UI vào Gemini. MVP chọn Gemini cho STT theo đoạn ngắn, cấu hình model riêng khỏi `TranslationProvider`. Nếu model/API thực tế không hỗ trợ đầu vào audio đã kiểm chứng, không được đánh dấu tính năng họp dịch trực tiếp là hoàn thành.
- **Giới hạn bảo mật cuộc gọi**: do server-side STT, audio được xử lý bởi LiveKit/SFU và Gemini; MVP không cung cấp end-to-end encryption (E2EE). Giao diện và README phải nói rõ điều này, xin consent trước khi bật dịch giọng nói, và không tuyên bố cuộc gọi không thể bị máy chủ/provider truy cập.
- **Tổ chức mã**: npm workspaces cho các ứng dụng Node còn dùng; backend Java modular monolith, agent realtime chạy riêng. Không tách thêm service độc lập nếu chưa có lý do vận hành.

Mọi dependency phải được khóa bằng lockfile. Phiên bản image/container cần cố định; tránh `latest` trong cấu hình dùng chung.

Đây là ranh giới logic; backend nghiệp vụ dùng modular monolith, kèm worker riêng cho queue và realtime. Chỉ tách thêm service độc lập khi tải, đội ngũ hoặc yêu cầu triển khai thực tế chứng minh điều đó cần thiết.

## 4. Cấu trúc dự án mục tiêu

The current repository is an implementation in progress and does not yet match every module shown below: the React/Vite entry point is `apps/web/src/main.tsx`, Java API routes are in `apps/java-api/src/main/java/io/transmeet`, and `apps/agent/src/index.ts` handles realtime captioning. The architecture tree below is a target organization, not a claim that every listed module exists.

```text
trans-meet/
├── apps/
│   ├── web/
│   │   └── src/
│   │       ├── app/                 # route và layout
│   │       ├── components/          # thành phần giao diện dùng chung
│   │       ├── features/
│   │       │   ├── auth/
│   │       │   ├── documents/
│   │       │   ├── translation/
│   │       │   └── meetings/
│   │       └── lib/                 # client API, validation, UI helpers
│   ├── api/
│       └── src/
│           ├── modules/
│           │   ├── auth/
│           │   ├── users/
│           │   ├── rooms/
│           │   ├── translation/
│           │   ├── documents/
│           │   ├── realtime/
│           │   └── audit/
│           ├── providers/
│           │   ├── translation/
│           │   │   ├── contracts/
│           │   │   ├── gemini/
│           │   │   └── google-translate/
│           │   ├── speech/          # STT adapters
│           │   └── storage/
│           └── common/              # config, auth guards, errors, logging
│   └── worker/
│       └── src/
│           ├── jobs/                 # job tài liệu
│           ├── realtime/             # audio tạm thời và phụ đề
│           └── providers/            # adapter STT dùng server-side
├── packages/
│   ├── shared-types/                # DTO/schema dùng chung an toàn
│   ├── ui/                          # design system nếu cần
│   └── config/                      # lint, TypeScript, test config
├── infra/
│   ├── docker/                      # Dockerfile và cấu hình LiveKit
│   └── scripts/                     # bootstrap/health-check hỗ trợ local
├── docker-compose.yml
├── .env.example
├── docs/
│   └── architecture-plan.md
└── README.md
```

Không chia sẻ mã backend nhạy cảm với bundle frontend. DTO dùng chung chỉ chứa kiểu dữ liệu/schema, không chứa secret, quyền nội bộ hoặc logic tin cậy.

## 5. Ranh giới service và khả năng đổi nhà cung cấp

### Hợp đồng dịch văn bản

Tạo hợp đồng nội bộ trung lập, ví dụ:

```ts
interface TranslationProvider {
  translateText(input: {
    text: string;
    sourceLanguage?: string;
    targetLanguage: string;
  }): Promise<{
    translatedText: string;
    detectedSourceLanguage?: string;
    provider: string;
  }>;
  getCapabilities(): Promise<{
    sourceLanguages: string[];
    targetLanguages: string[];
    supportsAutoDetect: boolean;
    maxInputCharacters: number;
  }>;
}
```

Hợp đồng thực tế cần thêm timeout, hủy tác vụ, giới hạn kích thước, định dạng lỗi chuẩn hóa và metadata cần thiết. Ngôn ngữ nguồn có thể để trống chỉ khi capability báo hỗ trợ auto-detect; ngôn ngữ đích luôn bắt buộc. Giao diện chỉ cho chọn ngôn ngữ provider hỗ trợ và báo lỗi rõ nếu provider đang chọn không hỗ trợ. Không để kiểu dữ liệu SDK của Gemini/Google lọt ra ngoài adapter. Glossary/thuật ngữ tùy chỉnh để ngoài MVP.

### Các năng lực cần tách riêng

Không ép mọi tính năng vào một interface duy nhất. Xác định các năng lực riêng:

- `TranslationProvider`: dịch văn bản.
- `SpeechToTextProvider`: nhận dạng giọng nói; công bố source languages và khả năng auto-detect để UI không cho chọn cấu hình không được hỗ trợ.
- `TextToSpeechProvider`: đọc bản dịch thành tiếng, nếu được bật.
- `DocumentExtractor`: trích xuất văn bản từ PDF/DOCX và các định dạng được hỗ trợ.
- `RealtimeTransport`: truyền sự kiện phòng họp; độc lập với việc dịch.

`GeminiTranslationProvider` xử lý dịch văn bản; `GeminiSpeechToTextProvider` xử lý audio ngắn theo đoạn để tạo phụ đề cuộc gọi. Worker gửi audio trực tiếp tới Gemini từ server-side, không qua trình duyệt và không lưu audio. Dùng SDK/API chính thức hiện hành, cấu hình model STT riêng, kiểm thử định dạng audio được hỗ trợ và giới hạn độ dài/chi phí. Nếu model đã cấu hình không hỗ trợ audio, đó là lỗi cấu hình khiến kiểm thử nghiệm thu realtime thất bại, không được âm thầm bỏ phụ đề.

Google Cloud Translation có adapter riêng cho dịch văn bản. Không giả định Google Translate thay thế được nhận dạng giọng nói, tóm tắt hoặc mọi chức năng của Gemini; ứng dụng phải kiểm tra năng lực trước khi cung cấp tính năng.

### Chọn nhà cung cấp và xử lý lỗi

- Chọn provider qua cấu hình phía máy chủ, ví dụ `TRANSLATION_PROVIDER=gemini`; không cho client gửi tên provider tùy ý để gọi dịch vụ.
- Validate cấu hình khi khởi động. Thiếu API key hoặc cấu hình sai phải làm health check/khởi động báo lỗi rõ.
- Chuẩn hóa lỗi thành các nhóm như `INVALID_INPUT`, `RATE_LIMITED`, `PROVIDER_UNAVAILABLE`, `TIMEOUT`; không trả nguyên văn lỗi/provider response cho người dùng.
- Retry có giới hạn chỉ với lỗi tạm thời, có backoff và idempotency phù hợp; không retry vô hạn hoặc retry với nội dung không an toàn.
- Fallback chỉ khi được cấu hình và cùng chính sách dữ liệu. Trước khi gửi nội dung sang provider khác, phải bảo đảm người dùng/quản trị viên đã cho phép luồng xử lý đó.
- Ghi nhận provider/model, thời gian, mã lỗi và lượng dùng cần thiết cho vận hành; tránh ghi nội dung văn bản, tài liệu, token hay API key vào log.
- Viết contract test cho từng adapter và test chung đảm bảo mọi adapter tuân thủ hợp đồng.

## 6. Xác thực và quản lý người dùng

### Phương án MVP

- MVP tự quản lý đăng ký email/mật khẩu để chạy độc lập trong Docker, không phụ thuộc IdP bên ngoài.
- Băm mật khẩu bằng Argon2id; xác minh email và đặt lại mật khẩu qua SMTP. Docker Compose phát email development vào Mailpit; production phải cấu hình SMTP thật.
- Không tiết lộ việc email đã đăng ký trong phản hồi đăng nhập/đăng ký/khôi phục.
- Passkey/OIDC/MFA là giai đoạn sau; không giả định đã được triển khai nếu chưa có màn hình, API, test và tài liệu vận hành tương ứng.

### Phiên đăng nhập và quyền

- Dùng opaque session cookie, không dùng bearer token dài hạn trong `localStorage`. Token phiên sinh bằng CSPRNG tối thiểu 256 bit; database chỉ lưu hash token. Cookie production bắt buộc `HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`, không đặt `Domain`; local HTTP chỉ được phép `Secure=false` trong development.
- MVP không dùng refresh token: session hết hạn thì đăng nhập lại. Session có idle timeout 2 giờ và absolute lifetime 12 giờ; cookie hết hạn không muộn hơn session server-side. Xoay token khi đăng nhập và thay đổi thông tin xác thực/quyền.
- Mọi request tra session server-side; logout hiện tại thu hồi session ngay. Đổi/reset mật khẩu thu hồi mọi session của tài khoản. Thu hồi session ghi outbox event để mọi API instance đóng WebSocket và gọi LiveKit loại participant tương ứng; socket cũng phải revalidate session định kỳ tối đa mỗi 30 giây để phòng event bị mất. Không chỉ xóa cookie phía client.
- CSRF cho REST: mọi phương thức làm thay đổi trạng thái ngoài `GET`, `HEAD`, `OPTIONS` phải có synchronizer token gắn với session trong header `X-CSRF-Token`; so sánh constant-time. Chỉ cho phép `Origin` chính xác nằm trong allowlist cấu hình; nếu thiếu Origin, dùng Referer cùng origin làm kiểm tra phụ, nếu không xác minh được thì từ chối. `SameSite` chỉ là lớp phòng vệ bổ sung.
- CSRF cho WebSocket: chỉ chấp nhận handshake có session hợp lệ và `Origin` khớp chính xác allowlist; không nhận session/bearer token trong query string. Kiểm tra membership cho từng sự kiện nhạy cảm, đóng socket ngay khi session hoặc quyền bị thu hồi. Không cho phép wildcard CORS với credentials.
- Kiểm tra quyền ở backend cho mọi tài nguyên theo nguyên tắc deny-by-default. Không tin `userId`, `role`, `roomId` hay quyền do client gửi.
- Có vai trò tối thiểu: `owner`, `admin`, `member`; quyền theo phòng riêng gồm `host`, `participant`, `viewer` nếu sản phẩm cần.
- Ghi audit cho sự kiện quan trọng: đăng nhập thất bại/thành công, đổi quyền, tạo/thu hồi link, vào/ra phòng, xuất/xóa dữ liệu. Không ghi bí mật xác thực.

## 7. Phòng họp và cơ chế tham gia

### Tạo phòng và mã tham gia

- Mỗi phòng có ID nội bộ ngẫu nhiên, không tuần tự; ID này không thay thế quyền truy cập.
- Sinh mã tham gia bằng bộ sinh số ngẫu nhiên an toàn, đủ entropy, có thời hạn và được phép thu hồi. Không dùng timestamp, số tăng dần hay mã ngắn làm credential duy nhất.
- Có thể dùng URL mời chứa token ngẫu nhiên đủ mạnh. Chỉ lưu hash của token ở server nếu phù hợp; không ghi token vào log/analytics.
- Mã phòng thân thiện dễ đọc chỉ là định danh để tìm phòng, không phải mật khẩu. Với phòng riêng, cần đăng nhập hoặc thêm mật khẩu/PIN phòng.
- Mật khẩu phòng lưu dưới dạng hash bằng thuật toán chuyên cho mật khẩu; không gửi lại mật khẩu sau khi tạo. Dùng rate limit và giới hạn thử sai.
- Host có thể tạo lại mã/link, đổi mật khẩu phòng, bật/tắt lobby, khóa phòng và loại người tham dự.

### Luồng tham gia đề xuất

1. Người tham gia mở link hoặc nhập mã phòng.
2. Backend xác minh phòng còn hiệu lực và giới hạn số lần thử.
3. Bắt buộc xác thực user; backend kiểm tra mật khẩu phòng (nếu bật), không lưu mật khẩu rõ và ghi nhận xác minh ngắn hạn gắn với user/phòng để cấp join grant.
4. Với lobby, trạng thái thành viên phải là `approved` trước khi cấp token media; biết room ID hoặc invite link không đồng nghĩa đã được vào phòng.
5. Người tham gia vào phòng ở chế độ chat-only; backend chỉ cấp LiveKit token TTL tối đa 60 giây khi họ chủ động bật mic hoặc camera. Grant dùng identity ổn định gắn user, đúng room và quyền publish/subscribe tối thiểu theo role. Cấp token và đổi trạng thái quyền phải khóa cùng bản ghi phòng/membership trong transaction tuần tự hóa; token chỉ cấp sau khi kiểm tra room state, membership, lobby approval, join grant/mật khẩu đã xác minh và session còn hiệu lực.
6. `Lock room` có nghĩa đóng cửa tham gia và loại mọi participant trừ host; `close room` kết thúc phòng và loại tất cả. Khi khóa phòng, kick, leave, đổi mật khẩu, thu hồi invite hoặc đóng phòng: transaction ghi trạng thái/authorization version mới và outbox event trước. Đổi mật khẩu thu hồi invite và join grant cũ. Sau commit, token mới bị từ chối, WebSocket bị đóng và backend gửi LiveKit remove/update permissions cho participant hiện hữu; retry outbox có giới hạn và cảnh báo vận hành nếu LiveKit tạm lỗi.
7. LiveKit JWT không được coi là có thể thu hồi tức thì trước khi kết nối. Token vừa cấp có hiệu lực tối đa 60 giây; giao diện chỉ xin token sát thời điểm kết nối. Khi quyền bị thu hồi, participant đã kết nối phải bị loại ngay; token chưa dùng chỉ còn hiệu lực tối đa TTL nêu trên. Không khẳng định khóa phòng thu hồi tức thì một JWT đã phát hành.

### Chat dịch trực tiếp

- Chat là chế độ mặc định của phòng; kết nối LiveKit và xin quyền microphone/camera chỉ xảy ra sau thao tác bật media riêng.
- Tin nhắn văn bản được dịch server-side qua `TranslationProvider`, một lần cho mỗi ngôn ngữ đích khác nhau của thành viên đang ở trong phòng. WebSocket chỉ chuyển bản dịch phù hợp với ngôn ngữ đích của người nhận.
- Chat, nội dung nguồn và bản dịch chỉ tồn tại trong bộ nhớ của phiên hiện tại; không ghi vào database, lịch sử dịch, log hoặc file. Khi provider dịch lỗi, API báo lỗi rõ và không phát một thông điệp thành công giả.
- Người dùng có thể bật mic/camera trong khi chat vẫn hoạt động. Xử lý giọng nói để tạo phụ đề vẫn là tính năng riêng, mặc định tắt và yêu cầu consent STT của từng người cùng thao tác bật của host.

Phòng không hoạt động nên tự đóng theo chính sách rõ ràng. Mã phòng và link mời không nên xuất hiện trong log truy cập đầy đủ hoặc URL referrer của bên thứ ba.

## 8. Bảo vệ tài liệu và nội dung dịch

- Chỉ chấp nhận PDF có text layer và DOCX. Giới hạn upload 20 MiB, PDF tối đa 200 trang, DOCX giải nén tối đa 100 MiB và text trích xuất tối đa 5 MiB. Kiểm tra magic bytes/định dạng thực tế, không tin tên file hoặc MIME từ client; từ chối file mã hóa, archive lồng nhau, macro/định dạng không hỗ trợ, PDF scan cần OCR và file vượt giới hạn.
- `POST /documents` tạo job `PENDING_UPLOAD` theo user đã xác thực và trả presigned POST thời hạn tối đa 5 phút, chỉ cho đúng object key ngẫu nhiên, MIME/size range được phép. Presigned request có thể bị replay trong thời gian hiệu lực nên không được coi URL là one-time credential; không dùng object key do client chọn.
- `complete-upload` kiểm tra owner/key/size/định dạng, sau đó server tạo snapshot mới dưới object key nội bộ bất biến mà client không thể ghi. Scan, SHA-256, parse và translation phải dùng đúng snapshot đó; không đọc lại object incoming có thể bị thay thế. Chỉ một lần finalize được phép cho mỗi job; incoming object bị xóa sau khi snapshot thành công hoặc hết hạn.
- Quét malware bằng ClamAV trước khi parse. Job chỉ được chuyển tiếp khi scan sạch; lỗi/timeout/virus đưa job vào `QUARANTINED` hoặc `FAILED`, không parse, không retry vô hạn và không cấp URL tải. Không dùng trạng thái fail-open khi scanner không khả dụng.
- Parse trong worker/container riêng, non-root, filesystem read-only ngoại trừ thư mục tạm riêng, không mount Docker socket/host paths/secrets, không có egress Internet, có giới hạn CPU/RAM/thời gian và xóa vùng tạm sau job. Tắt macro, external entity, external resource/network fetch và mọi khả năng thực thi nội dung nhúng. Nếu không thể áp dụng sandbox/giới hạn ở runtime đang dùng, không xử lý tài liệu ở môi trường đó.
- Queue chỉ chứa `jobId`/metadata tối thiểu, không chứa file hoặc nội dung tài liệu. Worker tải object theo quyền service tối thiểu, tính SHA-256 phía server, ghi hash/size vào job rồi mới parse; mọi bước xác minh object phải ràng buộc với cùng job, owner và hash.
- Bucket private, object key ngẫu nhiên, không public ACL. Link tải kết quả chỉ được cấp sau khi backend xác minh owner/job; URL GET ký số cho đúng object, thời hạn tối đa 2 phút và có `Content-Disposition` an toàn. Production phải bật mã hóa lưu trữ bằng KMS/server-side encryption hoặc mã hóa volume; named volume MinIO local không được coi là đã mã hóa.
- Gửi nội dung tới provider chỉ sau thao tác rõ ràng của người dùng, với thông báo dữ liệu được xử lý bởi dịch vụ bên ngoài.
- Xóa source/result object và nội dung trích xuất tối đa 24 giờ sau khi hoàn tất, trừ khi user chủ động lưu kết quả; user có thể xóa ngay. Khi xóa job, đánh dấu job đã xóa trước, hủy queue/retry, thu hồi URL chưa hết hạn nếu có thể, xóa object/temp và từ chối mọi status/result/download request tiếp theo.
- Khi xóa tài khoản, hủy job đang chạy, xóa dữ liệu/object do user sở hữu, thu hồi sessions/invites và đóng kết nối phòng. Backup mã hóa theo vòng đời tối đa 30 ngày; restore phải chạy quy trình xóa tombstone trước khi mở dịch vụ. Audit metadata không chứa nội dung, được pseudonymize khi xóa tài khoản và giữ tối đa 90 ngày.
- Không gửi nội dung tới provider nếu chưa công bố provider, phạm vi dữ liệu và retention theo điều khoản hiện hành. Nếu không xác minh được việc xử lý/lưu giữ của provider, cảnh báo rõ và không bật chế độ xử lý dữ liệu nhạy cảm; không cam kết provider đã xóa bản sao nếu API/điều khoản không cung cấp bảo đảm đó.
- Không đưa nội dung tài liệu vào telemetry. Hạn chế nội dung nhạy cảm trong lỗi, trace và báo cáo hỗ trợ.

## 9. Layout giao diện

### Điều hướng chính

- Sidebar: **Tổng quan**, **Dịch tin nhắn/văn bản**, **Tài liệu**, **Phòng họp**, **Lịch sử** (nếu bật lưu), **Cài đặt**.
- Header: tên trang, lựa chọn ngôn ngữ/tuỳ chọn nhanh, trạng thái dịch vụ và menu tài khoản.
- Responsive: trên màn nhỏ, sidebar thành bottom navigation hoặc drawer; ưu tiên điều khiển cuộc họp và phụ đề.

### Các màn hình

1. **Đăng nhập/đăng ký**: ít trường, thông báo lỗi không tiết lộ tài khoản tồn tại hay không; liên kết khôi phục an toàn.
2. **Tổng quan**: nút “Tạo phòng”, “Tham gia phòng”, “Dịch tin nhắn”, “Dịch tài liệu”; hiển thị hoạt động gần đây chỉ khi người dùng cho phép lưu.
3. **Dịch tin nhắn/văn bản**: vùng nhập/dán và kết quả song song, chọn ngôn ngữ nguồn/đích, nút sao chép, trạng thái đang xử lý/lỗi; cảnh báo nội dung gửi tới provider ngoài. Không tự gửi hoặc đồng bộ sang ứng dụng nhắn tin khác.
4. **Dịch tài liệu**: tải tệp, xác nhận định dạng/kích thước, chọn ngôn ngữ, tiến độ theo trạng thái, xem/tải file kết quả, hành động xóa; giải thích rõ giới hạn định dạng và việc không giữ nguyên layout PDF.
5. **Tạo/tham gia phòng**: tạo phòng riêng, đặt mật khẩu tùy chọn/khuyến nghị, lobby, thời lượng; tham gia bằng link/mã và yêu cầu mật khẩu nếu bật.
6. **Phòng họp**: chat và bản dịch theo ngôn ngữ người nhận là nội dung chính; mic/camera mặc định tắt và chỉ kết nối sau khi người dùng bật riêng. Có thể chat đồng thời với cuộc gọi audio/video. Phụ đề giọng nói yêu cầu consent STT mặc định tắt; consent cho bất kỳ nguồn audio nào tự bật xử lý realtime, host vẫn có thể tắt toàn phòng. Có lựa chọn nhận phụ đề, ngôn ngữ nguồn/đích, danh sách thành viên và nút rời phòng. Nêu rõ media không có E2EE.
7. **Cài đặt bảo mật**: phiên đăng nhập, MFA/passkey, thiết bị, dữ liệu đã lưu, xóa tài khoản và quyền riêng tư.

Luôn có trạng thái rõ ràng cho kết nối, nhận dạng giọng nói, dịch và lỗi từng bước; không hiển thị kết quả cũ như thể đó là kết quả mới.

## 10. Các luồng dữ liệu chính

### Dịch văn bản

```text
Web → API (xác thực, validate, quota) → TranslationService
    → provider adapter đã cấu hình → provider bên ngoài
    ← kết quả đã chuẩn hóa ←
```

API giới hạn input tối đa 20.000 ký tự hoặc giới hạn nhỏ hơn mà provider công bố, xác thực ngôn ngữ theo capability của provider, timeout và quota theo user/IP. Source language có thể auto-detect nếu provider hỗ trợ; target language bắt buộc. Kết quả chỉ tồn tại trong response trừ khi user chủ động chọn lưu lịch sử.

### Dịch tài liệu

```text
Web → API xin quyền tải lên → upload URL ngắn hạn → private storage
    → job queue → kiểm tra tệp/trích xuất → dịch → lưu kết quả theo retention
    → Web nhận trạng thái job và tải kết quả có quyền
```

MVP nhận DOCX và PDF có text layer. Kết quả DOCX nguồn là DOCX đã dịch; kết quả PDF nguồn là DOCX chứa nội dung đã trích xuất/dịch. Giữ cấu trúc ngữ nghĩa cơ bản (đoạn, heading, danh sách, bảng) ở mức khả thi, nhưng không cam kết giữ bố cục trang, font, vị trí ảnh/biểu đồ hoặc hình ảnh scan giống hệt bản gốc. Từ chối file scan/mã hóa/định dạng vượt giới hạn và hiển thị lý do cụ thể. Không báo job thành công nếu còn chunk chưa dịch hoặc output không hợp lệ.

Trích xuất thành các block có thứ tự; dịch theo ranh giới đoạn/câu, ghép đúng thứ tự và bảo vệ placeholder cho URL, email, số liệu, mã định danh và nội dung không nên dịch. Giới hạn concurrency/quota và cho phép hủy job. Trước khi tải file kết quả, người dùng có thể xem ngôn ngữ nguồn/đích và trạng thái hoàn tất; bản dịch tự động cần được người dùng rà soát trước khi dùng cho mục đích pháp lý/y tế/chính thức.

### Dịch trong cuộc gọi

```text
Thiết bị → WebRTC/SFU (media)
       → worker realtime đã xác thực, chỉ subscribe track có consent STT
       → audio segment ngắn → STT → transcript segment
       → TranslationService theo target language của từng người nhận
       → event phụ đề scoped theo room/member
```

Mỗi người tham gia tự chọn ngôn ngữ nguồn (hoặc auto-detect nếu STT hỗ trợ) và ngôn ngữ phụ đề đích; consent xử lý giọng nói và consent nhận phụ đề là hai lựa chọn độc lập, cả hai mặc định tắt. Consent xử lý audio của bất kỳ thành viên nào tự bật realtime cho phòng; host có thể tắt xử lý toàn phòng. Nếu một người rút consent, worker dừng xử lý audio track của người đó nhưng cuộc gọi vẫn tiếp tục. Chỉ gửi bản dịch tới thành viên đã bật nhận phụ đề; dịch một lần cho mỗi target language khác nhau trong segment và chỉ cache trong bộ nhớ ngắn hạn. Audio segment tối đa 4 giây, xử lý/loại bỏ trong bộ nhớ, không ghi âm mặc định.

Mỗi sự kiện phụ đề gồm tối thiểu `segmentId`, `speakerId`, `sourceLanguage`, `targetLanguage`, `sourceText`, `translatedText`, `isFinal`, `sequence` và timestamp. Dùng LiveKit identity cho speaker attribution; không suy luận danh tính bằng giọng nói. Phụ đề chỉ phát tới thành viên đang ở đúng room và có quyền. Consent gửi audio để xử lý và lựa chọn nhận phụ đề là hai lựa chọn độc lập. MVP không có tính năng lưu transcript/phụ đề cuộc họp: chúng chỉ tồn tại tạm thời trong bộ nhớ và kết nối realtime. Đo độ trễ từ khi kết thúc segment tới phụ đề cuối: mục tiêu p50 ≤ 4 giây, p95 ≤ 8 giây khi provider khả dụng; nếu không đạt phải báo đúng trạng thái, không giả lập kết quả.

## 11. Bảo mật, vận hành và kiểm thử

- TLS mọi kết nối; mã hóa dữ liệu lưu trữ và quản lý key riêng khỏi dữ liệu.
- CSP, bảo vệ XSS/CSRF, CORS allowlist, validate đầu vào phía server, tránh SSRF khi xử lý URL/tệp.
- Rate limit đăng nhập, nhập mã phòng, gửi yêu cầu dịch, tạo link và tải tài liệu.
- Secret manager, xoay vòng API key, phân quyền IAM tối thiểu; không đưa secret vào git, image, log hoặc client bundle.
- Log có cấu trúc với request ID; lọc PII và nội dung; thiết lập retention và quyền truy cập log.
- Health/readiness check, metrics về độ trễ/lỗi/quota theo provider, cảnh báo khi có bất thường.
- Backup mã hóa, kiểm thử khôi phục, quy trình ứng phó sự cố và thông báo vi phạm dữ liệu.
- Kiểm thử: quyền truy cập chéo user/phòng, token hết hạn/thu hồi, brute force mã phòng, file quá cỡ/định dạng sai, lỗi provider/timeouts, quota, xóa dữ liệu và contract test adapter.

## 12. Kế hoạch triển khai theo giai đoạn

### Giai đoạn 1 — Nền tảng an toàn

- Chốt mô hình triển khai, cấu hình SMTP, retention và dữ liệu nào được phép gửi ra ngoài; MVP không phụ thuộc nhà cung cấp danh tính ngoài.
- Thiết lập monorepo, môi trường, CI, lint/typecheck/test, secret management và logging không chứa nội dung.
- Xây đăng nhập, phiên, hồ sơ người dùng, phân quyền và audit cơ bản.

### Giai đoạn 2 — Dịch văn bản

- Định nghĩa contract `TranslationProvider`, adapter Gemini, cấu hình server-side và lỗi chuẩn hóa.
- Làm UI dịch văn bản; giới hạn input, quota, timeout và kiểm thử adapter.
- Thêm Google Cloud Translation adapter sau khi xác minh chênh lệch tính năng và chính sách dữ liệu.

### Giai đoạn 3 — Dịch tài liệu

- Upload riêng tư, kiểm tra tệp, hàng đợi job, trích xuất văn bản và xử lý xóa/retention.
- Bắt đầu với định dạng có thể trích xuất văn bản; OCR là năng lực riêng cho giai đoạn sau.
- Kiểm thử file bất thường, giới hạn dung lượng và quyền tải kết quả.

### Giai đoạn 4 — Phòng họp và dịch trực tiếp

- Tạo/tham gia phòng, mã mời có hạn, lobby, quyền host và token media ngắn hạn.
- WebRTC/SFU và trạng thái phòng; chưa bật ghi âm mặc định.
- Tích hợp nhận dạng giọng nói, dịch theo đoạn, phụ đề realtime và kiểm soát consent.
- Đo độ trễ/chi phí, thử tải và kiểm thử việc ngắt kết nối/thu hồi quyền.

### Giai đoạn 5 — Củng cố trước phát hành

- Threat modeling, kiểm tra cấu hình cloud/IAM, kiểm thử xâm nhập có ủy quyền và rà soát phụ thuộc.
- Kiểm thử khôi phục backup, quy trình xóa dữ liệu, sự cố provider và xoay vòng secret.
- Hoàn thiện chính sách quyền riêng tư, điều khoản sử dụng, retention và hướng dẫn người dùng.

## 13. Các quyết định đã chốt

- MVP là web app responsive, không làm ứng dụng native trong phạm vi này.
- Dùng email/mật khẩu do backend quản lý, Argon2id, session cookie an toàn; Mailpit dùng riêng cho email local.
- Lịch sử dịch mặc định không lưu. Người dùng có thể chủ động lưu nội dung/kết quả; có thể xóa bản lưu.
- Có phòng audio/video qua LiveKit, có lobby, mật khẩu tùy chọn nhưng được khuyến nghị cho phòng riêng, link/mã tham gia có thể thu hồi. MVP chỉ cho user đã đăng nhập tham gia.
- Phòng bắt đầu chat-only: không xin hoặc kết nối microphone/camera cho đến khi thành viên bật; tin nhắn được dịch trực tiếp tới đúng ngôn ngữ đích, không lưu vào lịch sử hoặc database.
- Bản dịch trong cuộc gọi dùng pipeline LiveKit audio track → agent → Gemini STT → tin nhắn chat theo target language của từng thành viên. Consent micro và âm thanh hệ thống mặc định tắt, được thành viên bật riêng; mic consent bị thu hồi khi mic tắt. Host có quyền tắt xử lý toàn phòng. Âm thanh hệ thống được lấy qua browser display capture, chỉ audio track được publish; audio chỉ ở bộ nhớ trong lúc xử lý và không ghi âm mặc định.
- Cuộc gọi có server-side processing và không có E2EE trong MVP; không được mô tả là cuộc gọi mà máy chủ/provider không thể truy cập nội dung.
- Provider mặc định là Gemini. Có thể chọn Google Cloud Translation hoặc Google Apps Script `LanguageApp` cho cả văn bản và tài liệu qua cấu hình server-side; Apps Script dùng URL Web App và token, chịu quota tài khoản Google. Thiếu thông tin cấu hình thì ứng dụng vẫn chạy và các màn hình không phụ thuộc provider vẫn dùng được; thao tác dịch trả lỗi cấu hình rõ ràng. Chế độ mock chỉ được bật tường minh trong môi trường development/test. Tiêu chí nghiệm thu realtime phải chạy với Gemini thật hoặc fixture test xác định cho adapter, không được coi mock là chứng minh provider thật hoạt động.
- Giao diện lấy source/target language từ capability provider, không hard-code giả định mọi provider hỗ trợ cùng ngôn ngữ. Provider dịch văn bản/tài liệu độc lập với STT cuộc gọi.
- Không tự động fallback từ Gemini sang Google hoặc provider khác.
- MVP chỉ hỗ trợ PDF có text layer và DOCX; OCR ảnh/PDF scan, TTS, MFA/passkey và OIDC để ngoài phạm vi.
- Docker Compose là cách chạy local chuẩn. Tài liệu phải hướng dẫn rõ khác biệt cấu hình local và production; Compose local không được mô tả là triển khai production an toàn.

## 14. Đặc tả triển khai cho agent

### 14.1 Phạm vi hoàn thành

Agent cần triển khai end-to-end các luồng sau, không chỉ dựng giao diện tĩnh:

1. Đăng ký, đăng nhập, đăng xuất, xác minh email/khôi phục mật khẩu trong môi trường local, xem và thu hồi phiên đăng nhập.
2. Dịch tin nhắn/văn bản người dùng nhập hoặc dán qua Gemini adapter; chọn ngôn ngữ, trạng thái loading/lỗi, giới hạn đầu vào và thông báo khi dữ liệu được gửi tới provider. Không tích hợp/sync các nền tảng chat ngoài.
3. Tải PDF/DOCX, đưa vào queue, trích xuất text, dịch theo đoạn, tạo DOCX kết quả, xem trạng thái và tải kết quả; chỉ user sở hữu job mới được đọc/xóa. PDF nguồn tạo DOCX nội dung đã dịch, không giữ nguyên layout trang.
4. Tạo phòng, tham gia bằng link/mã, mật khẩu phòng nếu bật, lobby, quyền host/participant, khóa phòng và rời phòng.
5. Chat trong phòng mặc định, dịch mỗi tin nhắn theo ngôn ngữ của người nhận; tin nhắn chỉ tồn tại trong phiên hiện tại, không ghi vào database/log/file. Nếu provider lỗi, báo lỗi rõ.
6. Mic/camera có thể bật trong khi chat tiếp tục. Worker realtime đã xác thực chỉ subscribe audio track có consent STT, xử lý theo đoạn ngắn, dịch qua `TranslationProvider`, rồi phát phụ đề tới đúng thành viên đã bật nhận captions. Consent mặc định tắt; audio/transcript/phụ đề không ghi ra disk, database hoặc log.
7. Trang tổng quan, lịch sử chỉ gồm nội dung được người dùng chủ động lưu, cài đặt tài khoản và xóa dữ liệu người dùng.
8. Trạng thái lỗi dễ hiểu; mọi thao tác nhạy cảm được xác thực/phân quyền ở backend.

Các màn hình hoặc năng lực chưa thực hiện phải được đánh dấu rõ là chưa hỗ trợ, không hiển thị nút giả hoặc dữ liệu demo như dữ liệu thật.

### 14.2 API tối thiểu

Prefix `/api/v1`; JSON cho REST. Dùng schema validation phía server và response lỗi chuẩn `{ "error": { "code": "...", "message": "...", "requestId": "..." } }`.

| Nhóm | Endpoint | Mục đích |
|---|---|---|
| Auth | `POST /auth/register`, `/auth/login`, `/auth/logout` | Tài khoản và session |
| Auth | `GET /auth/me`, `GET /auth/csrf`, `GET /auth/sessions`, `DELETE /auth/sessions/:id` | Hồ sơ, CSRF token và thu hồi phiên |
| Auth | `POST /auth/verify-email`, `/auth/forgot-password`, `/auth/reset-password` | Xác minh email và khôi phục |
| Auth | `DELETE /auth/account` | Xóa tài khoản, hủy job và thu hồi phiên |
| Translation | `POST /translations` | Dịch văn bản/tin nhắn do user nhập hoặc dán; `saveHistory` phải mặc định false |
| Translation | `GET /translations`, `DELETE /translations/:id` | Chỉ lịch sử người dùng chủ động lưu |
| Documents | `POST /documents`, `POST /documents/:id/complete-upload` | Tạo job và xác nhận upload để kiểm tra/scan |
| Documents | `GET /documents/:id`, `GET /documents/:id/result`, `DELETE /documents/:id` | Trạng thái, tải DOCX kết quả và xóa job; mọi thao tác kiểm tra owner |
| Rooms | `POST /rooms`, `GET /rooms/:id`, `POST /rooms/join`, `POST /rooms/:id/leave` | Tạo/tham gia/rời phòng; join xác thực mật khẩu và tạo join grant |
| Rooms | `POST /rooms/:id/approve`, `/lock`, `/rotate-invite`, `/kick` | Quyền host/lobby/quản lý thành viên |
| Rooms | `PATCH /rooms/:id/preferences` | Cập nhật consent STT, nhận phụ đề và ngôn ngữ riêng của thành viên |
| Rooms | `POST /rooms/:id/chat` | Dịch và gửi tin nhắn tạm thời tới thành viên phòng, giới hạn tốc độ và độ dài |
| Rooms | `POST /rooms/:id/livekit-token` | Chỉ gọi khi bật media; cấp token tối đa 60 giây sau khi kiểm tra session, room state, membership, lobby và password |
| Realtime | `WS /api/v1/rooms/:id/events` | Chat đã dịch, phụ đề, lobby và sự kiện; bắt buộc xác thực membership và lọc theo ngôn ngữ/quyền |
| Health | `GET /health/live`, `GET /health/ready` | Liveness và trạng thái dependency |

Không bắt buộc giữ nguyên chính xác tên endpoint nếu framework cần khác biệt, nhưng mọi use case phải có API tương đương, được tài liệu hóa và kiểm thử quyền truy cập.

### 14.3 Mô hình dữ liệu tối thiểu

- `User`: id, email chuẩn hóa/unique, password hash, email verified, created/updated.
- `Session`: user id, hash của token ngẫu nhiên 256-bit, hash CSRF synchronizer token, created/last activity, idle expiry, absolute expiry (tối đa 12 giờ), revoked time, thông tin thiết bị tối thiểu.
- `PasswordResetToken` và `EmailVerificationToken`: chỉ lưu hash, expiry, dùng một lần.
- `Room`: id ngẫu nhiên, host user id, trạng thái, password hash tùy chọn, lobby flag, authorization version, created/expiry/closed.
- `RoomMember`: room id, user id, role, trạng thái lobby, consent nhận dạng micro (`sttConsent`) và âm thanh hệ thống (`systemAudioConsent`, cả hai mặc định `false`), `receiveCaptions` (mặc định `false`), source language (null nếu auto-detect), target language, join grant/password verification expiry, joined/left, LiveKit identity. Guest không đăng nhập nằm ngoài MVP.
- `RoomInvite`: token hash, expiry, revoke time, room id.
- `TranslationRecord`: user id, input/output, ngôn ngữ, provider/model, created; chỉ tạo khi user yêu cầu lưu. Không lưu meeting transcript trong MVP.
- `DocumentJob`: user id, incoming object key, immutable snapshot key private do server tạo, trạng thái upload/scan/parse/translate, source/target language, allowed MIME, size, SHA-256 của snapshot, output format/object key, chunk progress, normalized error, created/expiry/deleted time.
- `AuditEvent`: actor, hành động, resource id, timestamp, metadata đã lọc PII/secrets.
- `DeletionTombstone`: pseudonymous user id và thời điểm xóa, lưu ngoài vòng đời database restore hoặc bảo đảm tồn tại lâu hơn mọi backup; không lưu email/nội dung.

Thiết lập foreign key, unique constraint và index phù hợp. Mọi truy vấn theo id tài nguyên phải giới hạn theo quyền sở hữu/membership ở server, không dựa vào việc id khó đoán.

### 14.4 Docker Compose và local developer experience

`docker-compose.yml` chạy `web`, Java `api`, `agent`, `document-parser`, `clamav`, `postgres`, `redis`, `minio`, `mailpit` và `livekit`. Yêu cầu:

- Lệnh khởi chạy chuẩn: `cp .env.example .env`, sau đó `docker compose up --build`; lệnh dừng: `docker compose down`. Không yêu cầu cài Node/Python/PostgreSQL/Redis trên host.
- `.env.example` phải có giá trị local development đầy đủ để Compose khởi động ngay; mọi credential tĩnh trong đó phải được ghi rõ là local-only, không dùng được production. Chỉ API key Gemini để trống vì người dùng tự cung cấp; thiếu key không được làm hỏng liveness hoặc toàn bộ giao diện.
- Các URL kết nối nội bộ của container phải dùng DNS service trong Compose; URL dùng trong trình duyệt phải là địa chỉ host có thể truy cập. Nêu rõ port/URL của web, API, LiveKit và Mailpit trong README.
- Có healthcheck và `depends_on` theo trạng thái healthy cho dependency phù hợp; API chạy migration theo lệnh rõ ràng/entrypoint idempotent trước khi nhận request.
- `clamav` phải dùng signature database được cập nhật; lỗi/timeout scanner làm job fail-closed. `document-parser` chạy non-root, read-only root filesystem, `no-new-privileges`, giới hạn CPU/RAM/PID/thời gian, không có network, không mount Docker socket/host path/secret. Worker chuyển file qua staging volume riêng; parser chỉ đọc input read-only và chỉ ghi output vào volume kết quả riêng.
- Staging volume chỉ chứa job đang xử lý, không có tên/email user; xóa theo job khi xử lý xong hoặc thất bại. Parser không được tự fetch URL hoặc đọc file ngoài staging.
- Dùng named volumes cho PostgreSQL, Redis nếu cần, và MinIO; có hướng dẫn xóa dữ liệu local bằng lệnh cụ thể và cảnh báo trước khi xóa.
- Chỉ publish các cổng cần truy cập từ host. Database, Redis và MinIO không được expose công khai mặc định. Bật console MinIO chỉ cho local development.
- Có `.env.example` đầy đủ biến bắt buộc/tùy chọn, không chứa API key thật. Secret development phải được ghi rõ là local-only; production phải yêu cầu secret riêng và fail fast với placeholder.
- `GEMINI_API_KEY` không được đưa vào Docker build args, frontend env công khai, browser storage hoặc log; chỉ `api`/`worker` được nhận secret cần thiết.
- Có `README.md` với prerequisites (Docker Compose), khởi động, URL local, tạo tài khoản, lấy link phòng, cấu hình Gemini, xem email trong Mailpit, migration, test, logs và troubleshooting.
- LiveKit local phải có cấu hình key/secret development thống nhất với backend và worker, URL signaling, TCP/UDP media ports được tài liệu hóa. Ghi rõ gọi từ máy khác/LAN cần điều chỉnh địa chỉ quảng bá, firewall và UDP; không khẳng định cấu hình local mặc định dùng được trên internet.
- Có profile hoặc hướng dẫn riêng để chạy dịch vụ tùy chọn nếu cần, nhưng luồng chuẩn ở trên phải chạy được sạch từ đầu.

### 14.5 Cấu hình môi trường

Tối thiểu khai báo và validate:

```dotenv
NODE_ENV=development
APP_BASE_URL=http://localhost:3000
SPRING_DATASOURCE_URL=
REDIS_URL=
COOKIE_SECURE=false
TRANSLATION_PROVIDER=gemini
GEMINI_API_KEY=
GEMINI_MODEL=
SPEECH_TO_TEXT_PROVIDER=gemini
GEMINI_STT_MODEL=
GOOGLE_TRANSLATE_API_KEY=
GOOGLE_APPS_SCRIPT_URL=
GOOGLE_APPS_SCRIPT_TOKEN=
MINIO_ENDPOINT=
MINIO_ACCESS_KEY=
MINIO_SECRET_KEY=
LIVEKIT_URL=
LIVEKIT_PUBLIC_URL=
LIVEKIT_API_KEY=
LIVEKIT_API_SECRET=
SMTP_HOST=
SMTP_PORT=
SMTP_USER=
SMTP_PASSWORD=
```

Không cần mọi biến đều có giá trị khi khởi động local nếu tính năng tương ứng chưa dùng. Khi yêu cầu một tính năng, thiếu cấu hình phải trả lỗi có mã rõ ràng. Production phải từ chối cấu hình yếu như secret mặc định, cookie không Secure khi chạy HTTPS hoặc mock provider.

### 14.6 Kiểm thử và điều kiện nghiệm thu

Agent phải chạy và báo kết quả các kiểm tra sau:

- `docker compose config` hợp lệ; build thành công và toàn bộ service cần thiết healthy.
- Từ trạng thái sạch, chạy đúng hướng dẫn README để khởi động; web và health endpoints truy cập được.
- Unit/integration test cho đăng nhập, quyền sở hữu tài liệu, membership phòng, session/token hết hạn, provider timeout/lỗi và validation input.
- Test dịch tin nhắn với source language chọn thủ công/auto-detect, target language không được hỗ trợ, input vượt giới hạn và `saveHistory` mặc định false.
- Test tài liệu DOCX/PDF cho thứ tự block/chunk, placeholder, chunk lỗi/hủy, output DOCX mở được; job không được báo thành công nếu thiếu chunk hoặc output lỗi.
- Test CSRF cho mọi unsafe REST method (token thiếu/sai, Origin sai) và WebSocket handshake (Origin sai, session hết hạn/thu hồi, không nhận token trong URL).
- Test logout/reset password thu hồi session server-side, đóng WebSocket và loại participant LiveKit; test room lock/kick/leave chặn token mới, loại thành viên đã kết nối và giới hạn token chưa dùng theo TTL.
- Test hai user không thể hoàn tất upload, đọc trạng thái, tải kết quả, xóa job hoặc đoán object của nhau; presigned upload sai key/MIME/size/hết hạn phải bị từ chối, hash được tính phía server.
- Test ClamAV phát hiện fixture độc hại thì job bị quarantine, parser không chạy; scanner timeout cũng fail-closed. Test parser timeout/giới hạn tài nguyên, file mã hóa/định dạng sai và không có truy cập mạng.
- Test xóa job/tài khoản hủy queue retries, xóa source/result/temp, thu hồi sessions/invites và chặn mọi lần truy cập tiếp theo; kiểm thử restore áp dụng tombstone trước khi phục vụ dữ liệu.
- Contract test cho Gemini adapter và mock adapter; khi không có API key thật, test dùng mock tường minh và không gọi mạng ra Gemini.
- E2E tối thiểu: tạo user → dịch (mock hoặc Gemini) → tạo phòng → tham gia bằng thành viên thứ hai → quyền host/lobby → upload/tải file → xóa dữ liệu.
- Test realtime có thể kiểm chứng rằng sự kiện/phụ đề chỉ đến thành viên cùng phòng; audio không được ghi vào log hoặc file.
- Test chat được dịch một lần theo mỗi ngôn ngữ đích khác nhau, chỉ phát trong đúng phòng và đúng thành viên/ngôn ngữ; chat không được lưu và mic/camera không được kết nối mặc định.
- Test consent STT và nhận phụ đề mặc định off; opt-in/opt-out theo từng speaker; consent nguồn audio tự bật realtime và host có thể tắt toàn phòng; source language chọn/auto-detect và người nhận chỉ nhận target language mình chọn; không gửi phụ đề cho thành viên không opt-in; xóa audio sau xử lý.
- E2E realtime đo p50/p95 từ cuối audio segment tới phụ đề cuối bằng provider thật trong môi trường có API key; mock chỉ kiểm tra logic và không tính là kiểm chứng độ trễ provider.
- `npm run lint`, `npm run typecheck`, `npm test` (hoặc các lệnh tương ứng được ghi trong README) đều chạy được.
- Không commit `.env`, API key, mật khẩu thật, token hoặc dữ liệu test cá nhân. Không bỏ qua lỗi build/test; nếu có giới hạn môi trường, ghi chính xác lệnh và lý do.

Hoàn thành MVP nghĩa là các luồng trong 14.1 hoạt động trong môi trường được hỗ trợ, Docker có thể khởi chạy theo README, các tiêu chí 14.6 đã được kiểm tra và mọi giới hạn còn lại được ghi rõ. Không đồng nghĩa với chứng nhận bảo mật hay sẵn sàng production.
