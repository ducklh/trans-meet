# Trans Meet

Trans Meet supports text translation and multilingual meeting rooms with chat and consented speech recognition. Document translation has been retired during the Java migration. The original product specification is archived in [docs/architecture-plan.md](./docs/architecture-plan.md).

The migration is phased: the API now targets Java 17, Spring Boot 3, MySQL/Aurora-compatible Flyway migrations, and Redis. The React web/admin apps remain pending the Thymeleaf phase. Consented speech streams from the browser to the Java API and Gemini Live.

## Chạy bằng Docker

Yêu cầu Docker Engine và Docker Compose plugin.

```sh
cp .env.example .env
docker compose up --build -d
```

- `COMPOSE_PARALLEL_LIMIT=1` limits Compose to one concurrent engine operation, so service builds are submitted sequentially. Compose reads it from `.env`; if `.env` already exists, add this setting there.
- Backend API targets Java 17 + Spring Boot 3; persistence uses Spring Data JPA and MySQL Flyway migrations. The AWS profile is configured for Aurora MySQL and ElastiCache Redis.
- Authentication sessions are stored in Redis; relational room, user, and chat data is stored in MySQL.
- LiveKit remains the call-media transport. For speech recognition, the browser separately streams only consented microphone or system-audio PCM to the authenticated Java room WebSocket; Java streams it to Gemini Live and persists finalized transcripts through the room chat flow.

- Web: http://localhost:3000
- Admin UI: http://localhost:3001 (Docker Compose chỉ bind vào `127.0.0.1`)
- API: http://localhost:4000/health/ready
- Mailpit: http://localhost:8025
- LiveKit signaling: ws://localhost:7880

Khi dùng GitHub Codespaces, truy cập URL được forward của port `3000` (thường là `https://<CODESPACE_NAME>-3000.<GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN>`); URL `https://<CODESPACE_NAME>.github.dev` mở Codespaces/IDE, không phải web app. API được reverse-proxy cùng origin dưới `/api`, nên trình duyệt không gọi `localhost:4000`. Compose tự nhận domain Codespaces để xác thực origin/CSRF; chat realtime dùng vé WebSocket ngắn hạn, chỉ dùng một lần, gắn với phiên và phòng để xử lý handshake bị proxy đổi Origin.

Với AWS + Nginx, đặt `LIVEKIT_URL=wss://chat.duclh.io.vn` trong `.env` để trình duyệt dùng HTTPS/WSS qua Nginx cho signaling. Compose cấu hình LiveKit tự phát hiện public IP để quảng bá ICE candidate; không đặt `LIVEKIT_NODE_IP` thành `127.0.0.1` hoặc IP Docker/private. Security Group của EC2 phải cho phép inbound TCP `7881` và UDP `7882-7883` tới instance (ngoài HTTPS `443` cho Nginx). Nginx chỉ proxy signaling `/rtc`; media WebRTC UDP đi trực tiếp giữa trình duyệt và public IP của EC2, không đi qua HTTP reverse proxy. Sau khi đổi cấu hình, chạy `docker compose up -d --force-recreate livekit` trên server. Nếu mạng người dùng chặn UDP, cần triển khai TURN/TLS để có đường dự phòng.

Đăng ký user trong web. Email xác minh/đặt lại mật khẩu local được xem trong Mailpit. Để dịch, chọn provider trong `.env`: `TRANSLATION_PROVIDER=gemini` với `GEMINI_API_KEY`, `TRANSLATION_PROVIDER=google-cloud-translation` với `GOOGLE_TRANSLATE_API_KEY`, hoặc `TRANSLATION_PROVIDER=google-apps-script` với `GOOGLE_APPS_SCRIPT_URL` và `GOOGLE_APPS_SCRIPT_TOKEN`; sau đó khởi động lại API. Provider được dùng cho dịch văn bản và chat phòng họp. Google Apps Script dùng `LanguageApp` theo quota tài khoản Google; không cần Google Cloud Billing, nhưng quota và giới hạn có thể thay đổi theo chính sách Google. Xem [hướng dẫn tạo Web App Apps Script](#dùng-google-apps-script-languageapp) và [mã mẫu](./docs/google-apps-script-translation.gs).

Trước khi gửi tới provider, hệ thống thay email, số điện thoại, chuỗi số dài, mã định danh và giá trị có nhãn tên/tài khoản/địa chỉ/thẻ bằng placeholder; giá trị gốc chỉ được khôi phục trong tiến trình server/worker. Đây là masking theo mẫu, không thể nhận diện mọi dạng dữ liệu nhạy cảm. Có thể cấu hình glossary cố định qua `TRANSLATION_GLOSSARY`, ví dụ `[{"source":"AUTH_FAILED","targetLanguage":"vi","translation":"Lỗi xác thực"}]`. Token và API key chỉ được đọc phía server. Không có thông tin cấu hình phù hợp thì ứng dụng chạy bình thường, nhưng thao tác dịch trả lỗi cấu hình rõ.

### Dùng Google Apps Script (`LanguageApp`)

1. Mở [script.google.com](https://script.google.com), tạo project mới, rồi thay nội dung `Code.gs` bằng mã trong [google-apps-script-translation.gs](./docs/google-apps-script-translation.gs).
2. Trong **Project Settings → Script Properties**, thêm `TRANSLATION_API_TOKEN` với một chuỗi ngẫu nhiên dài (ít nhất 32 ký tự). Đặt cùng giá trị vào `GOOGLE_APPS_SCRIPT_TOKEN` trong `.env`; không đưa token vào mã nguồn hoặc Git.
3. Chọn **Deploy → New deployment → Web app**. Đặt **Execute as** là tài khoản của bạn và **Who has access** là **Anyone**, rồi Deploy và chấp thuận quyền được yêu cầu. Vì endpoint cần gọi được từ server không đăng nhập Google, chọn **Anyone**; endpoint công khai nhưng chỉ xử lý request có token. Giữ URL Web app bí mật cùng token và triển khai lại phiên bản mới khi cập nhật script.
4. Sao chép URL kết thúc bằng `/exec` vào `GOOGLE_APPS_SCRIPT_URL`, đặt `TRANSLATION_PROVIDER=google-apps-script` trong `.env`, rồi chạy lại API (ví dụ `docker compose up -d --force-recreate api`).
5. Thử dịch một câu ngắn. Nếu không hoạt động, kiểm tra URL `/exec`, token phải trùng chính xác, quyền truy cập deployment và quota Apps Script. Nếu token bị lộ, tạo token mới trong Script Properties và cập nhật `.env`.

Apps Script dịch các đoạn tối đa 4.500 ký tự để nằm dưới giới hạn mỗi lần gọi `LanguageApp.translate`; văn bản dài được tách đoạn và có thể kém liền mạch hơn. Hệ thống vẫn masking dữ liệu theo mẫu trước khi gửi, nhưng phần nội dung còn lại được gửi tới Google; xem [giới hạn bảo vệ dữ liệu](#phạm-vi-mvp-và-giới-hạn).

### Quản trị

Admin UI hiện là service React riêng tại http://localhost:3001, dùng chung API Java qua reverse proxy và không kết nối database trực tiếp. Cổng Compose chỉ bind loopback; để triển khai từ xa, đặt sau VPN/Access hoặc reverse proxy có kiểm soát truy cập, không publish cổng này trực tiếp ra internet. Thymeleaf conversion is pending.

Để tạo admin đầu tiên, đặt `ADMIN_BOOTSTRAP_EMAIL` và một `ADMIN_BOOTSTRAP_PASSWORD` riêng dài ít nhất 16 ký tự trong `.env`, chạy API một lần, rồi xóa cả hai giá trị khỏi `.env` sau khi tạo. Nếu email đã tồn tại, mật khẩu cấu hình phải khớp mật khẩu hiện tại thì account mới được nâng role; API không ghi đè mật khẩu. Không có tài khoản/mật khẩu quản trị mặc định. Đăng nhập bằng account đó tại cổng 3001. Role, trạng thái khóa, IP policies, danh sách từ cần che và audit log được lưu qua Flyway migrations trong MySQL.

Admin có thể tìm user theo email, xem trạng thái, khóa/mở khóa và thu hồi phiên; cập nhật allowlist/blocklist có lý do và thời hạn; xem audit log; quản lý từ/cụm từ bị che trước khi gửi nội dung dịch tới provider. Danh sách từ cần che độc lập với `TRANSLATION_GLOSSARY`. Admin không được xem mật khẩu, token, nội dung hội thoại, tài liệu hoặc lịch sử dịch. Compose gán địa chỉ cố định cho hai proxy UI và API chỉ tin `X-Forwarded-For` từ đúng hai địa chỉ này. Khi đặt thêm reverse proxy phía trước, cấu hình `TRUSTED_PROXY_CIDRS` gồm các CIDR proxy cần tin cậy (bao gồm proxy UI nội bộ); mặc định header forwarding không được tin từ nguồn khác. API từ chối thay đổi policy có thể chặn phiên admin hiện tại.

Chỉ dùng credential trong `.env.example` ở máy local. Đây không phải cấu hình production. `docker compose down` giữ dữ liệu; xóa toàn bộ dữ liệu local bằng `docker compose down -v` (thao tác này không thể hoàn tác).

## Phạm vi MVP và giới hạn

- Tài khoản email/mật khẩu có xác minh email, khôi phục mật khẩu và màn hình xem/thu hồi phiên đăng nhập.
- Dịch văn bản/tin nhắn bằng thao tác nhập/dán; không đọc hoặc đồng bộ từ ứng dụng chat bên ngoài.
- Lịch sử dịch chỉ lưu khi người dùng bật tùy chọn; có thể xem và xóa từng bản ghi.
- Document upload and translation are not available in the migrated application.
- Tài khoản có thể xóa bằng cách xác nhận mật khẩu; thao tác xóa dữ liệu không thể hoàn tác.
- Phòng họp mặc định ở chế độ chat: mic/camera không được kết nối. Tin nhắn được lưu trong database; thành viên đã được duyệt có thể xem lịch sử kể cả sau khi rời phòng hoặc phòng kết thúc, nhưng người bị host kick không thể xem hoặc vào lại phòng đó. Danh sách phòng hiển thị phòng do host tạo và phòng người dùng đã tham gia; phòng còn mở có thể vào lại (và vẫn tuân theo lobby/khóa), còn phòng đã kết thúc chỉ cho xem lịch sử chat. Host có thể đổi tên phòng trong cài đặt. Màn hình tải 100 tin nhắn mỗi trang và có thể tải các tin cũ hơn. Lần đầu vào phòng, thành viên chọn ngôn ngữ mặc định của mình; có thể đổi lại từ menu bên trái. Mặc định dịch từ tiếng Việt sang tiếng Nhật, các ngôn ngữ khác dịch sang tiếng Việt. Mỗi phòng vẫn lưu riêng “Ngôn ngữ của tôi” và “Ngôn ngữ dịch ra (Đối phương)” trên server, khôi phục khi vào lại phòng và không bị ghi đè bởi mặc định tài khoản. Tin nhắn xuất hiện ngay với bản gốc, sau đó hiển thị trạng thái dịch và bản dịch bên dưới. Nhận dạng micro chỉ bật được sau khi cuộc gọi kết nối và mic đang bật; tắt mic sẽ thu hồi consent nhận dạng micro. Nút “Nhận diện âm thanh hệ thống” dùng bộ chọn chia sẻ của trình duyệt; cần chọn tab đang phát tiếng và cho phép chia sẻ audio, chỉ track audio được publish, không publish hình ảnh màn hình. Consent âm thanh hệ thống độc lập với consent micro. Khi thành viên bật consent cho bất kỳ nguồn audio nào, xử lý realtime tự khởi động cho phòng; host có thể tắt xử lý toàn phòng trong cài đặt. Âm thanh nhận dạng được stream riêng từ trình duyệt tới Java và Gemini, không phải qua LiveKit. Sau 3,5 giây im lặng, lời nói được gửi thành tin nhắn và gắn nhãn nguồn “Micro” hoặc “Âm thanh hệ thống”; bản dịch theo ngôn ngữ của từng thành viên. Âm thanh và bản nháp chưa gửi không được lưu, còn tin nhắn giọng nói đã gửi được lưu trong lịch sử. Âm thanh hệ thống có thể là bản trộn nhiều âm thanh đang phát và chỉ được quy về thành viên đang chia sẻ, không xác định được người nói gốc. Audio được gửi tới Gemini khi bật consent STT nên cuộc gọi không có E2EE. Tích hợp realtime chưa được xác minh đầu-cuối với credential/provider thực hoặc trình duyệt/audio device thực.
- Kiểm tra cấu hình dịch và health; không dùng nội dung giả làm kết quả provider.
- Docker Compose local chưa được harden/thiết kế cho production, LAN hoặc internet. Muốn mời người từ xa cần cấu hình TLS, firewall/NAT và địa chỉ quảng bá LiveKit.

## Phát triển và kiểm tra

```sh
npm install
mvn -f apps/java-api/pom.xml test
mvn -f apps/java-api/pom.xml package
npm run build
npm run lint
npm run typecheck
npm test
```

`npm run dev` chạy web frontend; `npm run dev:admin` chạy admin UI trên cổng 3001. Java API local dùng `SPRING_DATASOURCE_URL=jdbc:mysql://localhost:3306/transmeet?useUnicode=true&characterEncoding=utf8&connectionTimeZone=UTC`; chạy bằng `npm run dev:java`. Các lệnh build và test Java có sẵn dưới dạng `npm run build:java` và `npm run test:java`. Cần MySQL, Redis, mail server và LiveKit tương ứng với `.env`; cần Gemini API key để xử lý speech có consent.
