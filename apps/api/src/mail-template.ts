const escapeHtml = (value: string) => value
  .replaceAll("&", "&amp;")
  .replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;")
  .replaceAll("'", "&#039;");

function layout(title: string, eyebrow: string, description: string, actionText: string, actionUrl: string, footnote: string) {
  const safeTitle = escapeHtml(title);
  const safeEyebrow = escapeHtml(eyebrow);
  const safeDescription = escapeHtml(description);
  const safeActionText = escapeHtml(actionText);
  const safeUrl = escapeHtml(actionUrl);
  const safeFootnote = escapeHtml(footnote);

  return `<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${safeTitle}</title>
</head>
<body style="margin:0;background:#f4f7f5;font-family:Arial,'Helvetica Neue',sans-serif;color:#17211c;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f4f7f5;padding:32px 16px;">
    <tr><td align="center">
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background:#ffffff;border:1px solid #dde6df;border-radius:12px;overflow:hidden;">
        <tr><td style="background:#18392b;padding:24px 32px;color:#ffffff;">
          <div style="font-size:20px;font-weight:700;">Trans Meet</div>
        </td></tr>
        <tr><td style="padding:36px 32px 32px;">
          <div style="color:#397258;font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:1px;">${safeEyebrow}</div>
          <h1 style="margin:10px 0 14px;font-size:28px;line-height:36px;color:#17211c;">${safeTitle}</h1>
          <p style="margin:0 0 24px;font-size:16px;line-height:26px;color:#526158;">${safeDescription}</p>
          <table role="presentation" cellspacing="0" cellpadding="0"><tr><td style="border-radius:8px;background:#e7f56b;">
            <a href="${safeUrl}" style="display:inline-block;padding:14px 22px;color:#18392b;font-size:15px;font-weight:700;text-decoration:none;border-radius:8px;">${safeActionText}</a>
          </td></tr></table>
          <p style="margin:24px 0 0;font-size:13px;line-height:21px;color:#718077;">${safeFootnote}</p>
          <p style="margin:18px 0 0;font-size:12px;line-height:20px;color:#718077;word-break:break-all;">Nếu nút không hoạt động, mở liên kết này:<br><a href="${safeUrl}" style="color:#397258;">${safeUrl}</a></p>
        </td></tr>
      </table>
      <p style="margin:18px 0 0;font-size:12px;color:#718077;">&copy; Trans Meet</p>
    </td></tr>
  </table>
</body>
</html>`;
}

export function verificationEmail(actionUrl: string) {
  return layout(
    "Xác minh tài khoản",
    "Chào mừng đến với Trans Meet",
    "Cảm ơn bạn đã đăng ký. Hãy xác minh địa chỉ email để hoàn tất thiết lập tài khoản và bắt đầu sử dụng ứng dụng.",
    "Xác minh email",
    actionUrl,
    "Liên kết xác minh có hiệu lực trong 24 giờ. Nếu bạn không tạo tài khoản này, hãy bỏ qua email."
  );
}

export function passwordResetEmail(actionUrl: string) {
  return layout(
    "Đặt lại mật khẩu",
    "Yêu cầu khôi phục tài khoản",
    "Chúng tôi đã nhận được yêu cầu đặt lại mật khẩu cho tài khoản Trans Meet của bạn.",
    "Tạo mật khẩu mới",
    actionUrl,
    "Liên kết đặt lại mật khẩu có hiệu lực trong 30 phút. Nếu bạn không yêu cầu, hãy bỏ qua email và mật khẩu hiện tại của bạn sẽ không thay đổi."
  );
}
