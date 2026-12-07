# Trans Meet

Ứng dụng web MVP để dịch văn bản/tin nhắn người dùng nhập, dịch tài liệu PDF/DOCX và tạo phòng họp. Đặc tả: [docs/architecture-plan.md](./docs/architecture-plan.md).

## Chạy bằng Docker

Yêu cầu Docker Engine và Docker Compose plugin.

Image ClamAV hiện chỉ có bản `linux/amd64`; trên máy Apple Silicon, Docker Desktop sẽ chạy image này qua giả lập amd64.

```sh
cp .env.example .env
docker compose up --build
```

- Backend API mặc định là Java 21 + Spring Boot 3; persistence dùng Spring Data JPA và Flyway. Flyway baseline database Prisma hiện tại, không xóa hoặc sửa dữ liệu cũ.
- Fastify vẫn được giữ để rollback. Chuyển tạm sang Node bằng `docker compose stop api` rồi `docker compose --profile rollback up --build api-node worker`. Java và Node không nên chạy đồng thời; quay lại Java bằng `docker compose --profile rollback stop api-node worker` rồi `docker compose up --build api`.
- Java thay BullMQ bằng hàng đợi tài liệu lưu trong PostgreSQL và worker poll có khóa `SKIP LOCKED`; worker Node chỉ khởi động trong profile rollback.
- LiveKit agent vẫn là tiến trình Node riêng, nhưng đọc consent/trạng thái thành viên qua internal API được bảo vệ bằng `INTERNAL_API_TOKEN`, không truy cập PostgreSQL/Prisma trực tiếp.

- Web: http://localhost:3000
- API: http://localhost:4000/health/ready
- Mailpit: http://localhost:8025
- MinIO console (local only): http://localhost:9001
- LiveKit signaling: ws://localhost:7880

Khi dùng GitHub Codespaces, truy cập URL được forward của port `3000` (thường là `https://<CODESPACE_NAME>-3000.<GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN>`); URL `https://<CODESPACE_NAME>.github.dev` mở Codespaces/IDE, không phải web app. API được reverse-proxy cùng origin dưới `/api`, nên trình duyệt không gọi `localhost:4000`. Compose tự nhận domain Codespaces để xác thực origin/CSRF; chat realtime dùng vé WebSocket ngắn hạn, chỉ dùng một lần, gắn với phiên và phòng để xử lý handshake bị proxy đổi Origin. Nếu dùng cuộc gọi LiveKit, cần forward thêm port `7880` và để visibility phù hợp; WebRTC media còn tùy thuộc khả năng mạng/UDP của Codespaces.

Đăng ký user trong web. Email xác minh/đặt lại mật khẩu local được xem trong Mailpit. Để dịch, đặt `TRANSLATION_PROVIDER=gemini` và điền `GEMINI_API_KEY`, hoặc đặt `TRANSLATION_PROVIDER=google-cloud-translation` và điền `GOOGLE_TRANSLATE_API_KEY` trong `.env`; sau đó khởi động lại API. Cùng một adapter được dùng cho dịch văn bản, chat phòng họp, phụ đề và tài liệu. Trước khi gọi provider, hệ thống thay email, số điện thoại, chuỗi số dài, mã định danh và giá trị có nhãn tên/tài khoản/địa chỉ/thẻ bằng placeholder; giá trị gốc chỉ được khôi phục trong tiến trình server/worker. Đây là masking theo mẫu, không thể nhận diện mọi dạng dữ liệu nhạy cảm. Có thể cấu hình glossary cố định qua `TRANSLATION_GLOSSARY`, ví dụ `[{"source":"AUTH_FAILED","targetLanguage":"vi","translation":"Lỗi xác thực"}]`. Provider key chỉ được đọc phía server. Không có key thì ứng dụng chạy bình thường, nhưng thao tác dịch trả lỗi cấu hình rõ.

Chỉ dùng credential trong `.env.example` ở máy local. Đây không phải cấu hình production. `docker compose down` giữ dữ liệu; xóa toàn bộ dữ liệu local bằng `docker compose down -v` (thao tác này không thể hoàn tác).

## Phạm vi MVP và giới hạn

- Tài khoản email/mật khẩu có xác minh email, khôi phục mật khẩu và màn hình xem/thu hồi phiên đăng nhập.
- Dịch văn bản/tin nhắn bằng thao tác nhập/dán; không đọc hoặc đồng bộ từ ứng dụng chat bên ngoài.
- Lịch sử dịch chỉ lưu khi người dùng bật tùy chọn; có thể xem và xóa từng bản ghi.
- Nhận PDF có text layer, DOCX và XLSX (tối đa 20 MiB). XLSX được dịch trực tiếp trong workbook để giữ sheet, công thức và định dạng ô; PDF/DOCX xuất thành DOCX và không giữ nguyên layout PDF. PDF scan/OCR chưa hỗ trợ.
- Tài khoản có thể xóa bằng cách xác nhận mật khẩu; thao tác xóa dữ liệu không thể hoàn tác.
- Phòng họp mặc định ở chế độ chat: mic/camera không được kết nối. Tin nhắn được lưu trong database; thành viên đã được duyệt có thể xem lịch sử kể cả sau khi rời phòng hoặc phòng kết thúc, nhưng người bị host kick không thể xem hoặc vào lại phòng đó. Danh sách phòng hiển thị phòng do host tạo và phòng người dùng đã tham gia; phòng còn mở có thể vào lại (và vẫn tuân theo lobby/khóa), còn phòng đã kết thúc chỉ cho xem lịch sử chat. Host có thể đổi tên phòng trong cài đặt. Màn hình tải 100 tin nhắn mỗi trang và có thể tải các tin cũ hơn. Lần đầu vào phòng, thành viên chọn ngôn ngữ mặc định của mình; có thể đổi lại từ menu bên trái. Mặc định dịch từ tiếng Việt sang tiếng Nhật, các ngôn ngữ khác dịch sang tiếng Việt. Mỗi phòng vẫn lưu riêng “Ngôn ngữ của tôi” và “Ngôn ngữ dịch ra (Đối phương)” trên server, khôi phục khi vào lại phòng và không bị ghi đè bởi mặc định tài khoản. Tin nhắn xuất hiện ngay với bản gốc, sau đó hiển thị trạng thái dịch và bản dịch bên dưới. Phụ đề giọng nói cũng được dịch về ngôn ngữ của người nhận. Có thể bật mic/camera riêng khi muốn; phụ đề giọng nói cần consent riêng của thành viên và host bật xử lý cho phòng. Agent chỉ subscribe microphone của người đã đồng ý. Audio/transcript/phụ đề không được lưu; media đi qua LiveKit, còn audio được gửi tới Gemini khi bật consent STT nên cuộc gọi không có E2EE. Tích hợp realtime chưa được xác minh đầu-cuối với credential/provider thực.
- Kiểm tra cấu hình dịch/health và trạng thái job trên giao diện; không dùng nội dung giả làm kết quả provider.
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

`npm run build`, `npm run dev`, Prisma và Node worker vẫn phục vụ backend cũ khi cần rollback. Để chạy Java từ host với các dịch vụ Docker đang bật, đặt `SPRING_DATASOURCE_URL=jdbc:postgresql://localhost:5432/transmeet` rồi chạy `mvn -f apps/java-api/pom.xml spring-boot:run`. Cần PostgreSQL, Redis, MinIO, mail server, LiveKit, ClamAV và document-parser tương ứng với `.env`.
