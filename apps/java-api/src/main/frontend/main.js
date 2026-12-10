import { downsampleToPcm16k } from "./speech-capture.js";

const API = "/api/v1";
const ACTIVE_ROOM_SESSION_KEY = "trans-meet.active-room-id";
const state = {
  user: null, csrf: "", page: "translate", sourceLanguages: [], targetLanguages: [], provider: "gemini",
  sourceLanguage: "auto", targetLanguage: "vi", room: null, roomDetails: null, rooms: [], messages: [],
  speechDrafts: new Map(), sessions: [], history: [], socket: null, socketTimer: null, liveRoom: null,
  mediaTracks: new Set(), systemCapture: null, speechCapture: new Map(), callConnected: false,
  microphoneEnabled: false, cameraEnabled: false, sttConsent: false, systemAudioConsent: false,
  pendingMembers: [], memberList: [], chatStatus: "disconnected", waitingTimer: null, inviteLink: ""
};
const $ = (selector, root = document) => root.querySelector(selector);
const escape = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
})[char]);
const languages = () => state.sourceLanguages.filter((item) => item.code !== "auto");
const languageName = (code) => [...state.sourceLanguages, ...state.targetLanguages].find((item) => item.code === code)?.name || code || "Tự phát hiện";
const notice = (text) => {
  const element = $("#notice");
  if (!element) return;
  element.textContent = text;
  element.hidden = !text;
  if (text) window.setTimeout(() => { if (element.textContent === text) element.hidden = true; }, 5500);
};
async function readJson(response) {
  if (response.status === 204) return null;
  try {
    return await response.json();
  } catch (error) {
    if (!response.ok) return null;
    throw new Error("Máy chủ trả về phản hồi không hợp lệ.");
  }
}

async function refreshCsrf() {
  const response = await fetch(`${API}/auth/csrf`, { credentials: "include" });
  const data = await readJson(response);
  if (!response.ok || !data.csrfToken) throw new Error(data.error?.message || "Không thể làm mới CSRF token.");
  state.csrf = data.csrfToken;
  return state.csrf;
}

async function request(path, init = {}) {
  const method = (init.method || "GET").toUpperCase();
  const mutating = ["POST", "PATCH", "DELETE", "PUT"].includes(method);
  const send = (csrf) => {
    const headers = new Headers(init.headers || {});
    if (init.body && !(init.body instanceof FormData)) headers.set("Content-Type", "application/json");
    if (mutating && csrf) headers.set("X-CSRF-Token", csrf);
    return fetch(`${API}${path}`, { ...init, headers, credentials: "include" });
  };
  let response = await send(state.csrf);
  let data = await readJson(response);
  if (!response.ok && mutating && data.error?.code === "FORBIDDEN"
      && data.error.message === "CSRF token is missing or invalid.") {
    response = await send(await refreshCsrf());
    data = await readJson(response);
  }
  if (!response.ok) throw new Error(data.error?.message || `Yêu cầu thất bại (${response.status}).`);
  return data;
}

function renderAuth() {
  const title = $("#auth-title");
  const password = $("#auth-password-field");
  const submit = $("#auth-submit");
  const mode = $("#auth-form").dataset.mode || "login";
  title.textContent = mode === "login" ? "Chào mừng trở lại" : mode === "register" ? "Tạo tài khoản của bạn" : "Khôi phục mật khẩu";
  password.hidden = mode === "forgot";
  $("#auth-password").required = mode !== "forgot";
  submit.textContent = mode === "login" ? "Đăng nhập →" : mode === "register" ? "Tạo tài khoản →" : "Gửi hướng dẫn →";
  $("#auth-mode-toggle").textContent = mode === "login" ? "Chưa có tài khoản? Đăng ký" : "Quay lại đăng nhập";
  $("#auth-forgot").hidden = mode !== "login";
}

function showAuthMessage(text) {
  const element = $("#auth-message");
  element.textContent = text;
  element.hidden = !text;
}

async function onAuthSubmit(event) {
  event.preventDefault();
  const form = $("#auth-form");
  const mode = form.dataset.mode || "login";
  const email = $("#auth-email").value.trim();
  const password = $("#auth-password").value;
  const button = $("#auth-submit");
  button.disabled = true;
  showAuthMessage("");
  try {
    if (mode === "forgot") {
      await request("/auth/forgot-password", { method: "POST", body: JSON.stringify({ email }) });
      showAuthMessage("Nếu tài khoản tồn tại, hướng dẫn khôi phục đã được gửi tới email.");
    } else {
      const result = await request(`/auth/${mode}`, { method: "POST", body: JSON.stringify({ email, password }) });
      if (mode === "register") {
        showAuthMessage("Nếu có thể tạo tài khoản, hướng dẫn xác minh đã được gửi tới email.");
      } else {
        if (!result.user || !result.csrfToken) throw new Error("Đăng nhập trả về dữ liệu không hợp lệ.");
        window.location.assign("/");
      }
    }
  } catch (error) {
    showAuthMessage(error.message || "Không thể hoàn tất yêu cầu.");
  } finally {
    button.disabled = false;
  }
}

async function handleActionLink() {
  const path = window.location.pathname;
  if (!["/verify-email", "/reset-password"].includes(path)) return false;
  $("#auth-panel")?.setAttribute("hidden", "");
  $("#workspace")?.setAttribute("hidden", "");
  const panel = $("#action-panel");
  panel.hidden = false;
  const token = new URLSearchParams(window.location.hash.slice(1)).get("token") || "";
  if (path === "/verify-email") {
    $("#action-title").textContent = "Xác minh email";
    try {
      await request("/auth/verify-email", { method: "POST", body: JSON.stringify({ token }) });
      $("#action-message").textContent = "Email đã được xác minh. Bạn có thể đăng nhập.";
    } catch (error) {
      $("#action-message").textContent = error.message || "Liên kết xác minh không hợp lệ hoặc đã hết hạn.";
    }
  } else {
    $("#action-title").textContent = "Đặt lại mật khẩu";
    $("#action-message").textContent = "Nhập mật khẩu mới để tiếp tục.";
    $("#reset-form").hidden = false;
    $("#reset-form").addEventListener("submit", async (event) => {
      event.preventDefault();
      try {
        await request("/auth/reset-password", {
          method: "POST",
          body: JSON.stringify({ token, password: $("#reset-password").value })
        });
        $("#action-message").textContent = "Mật khẩu đã được cập nhật. Hãy đăng nhập lại.";
        $("#reset-form").hidden = true;
      } catch (error) {
        $("#action-message").textContent = error.message || "Không thể đặt lại mật khẩu.";
      }
    });
  }
  return true;
}

async function loadCapabilities() {
  const data = await request("/translations/capabilities");
  state.sourceLanguages = data.sourceLanguages || [];
  state.targetLanguages = data.targetLanguages || [];
  state.provider = data.provider || "gemini";
  if (!state.targetLanguages.some((item) => item.code === state.targetLanguage)) {
    state.targetLanguage = state.targetLanguages[0]?.code || "vi";
  }
}

function options(items, selected, omit = "") {
  return items.filter((item) => item.code !== omit)
    .map((item) => `<option value="${escape(item.code)}" ${item.code === selected ? "selected" : ""}>${escape(item.name)}</option>`).join("");
}

function setPage(page) {
  state.page = page;
  document.querySelectorAll(".nav-item[data-page]").forEach((item) => item.classList.toggle("active", item.dataset.page === page));
  const titles = {
    translate: "Dịch tin nhắn", history: "Lịch sử dịch", rooms: "Phòng họp", meeting: "Phòng họp",
    "room-history": "Nội dung cuộc họp", settings: "Tài khoản & bảo mật", language: "Ngôn ngữ mặc định"
  };
  $("#page-title").textContent = titles[page] || "Trans Meet";
  $("#page-subtitle").textContent = ["rooms", "room-history"].includes(page) ? "Quản lý và tạo các cuộc họp trực tuyến của bạn." : "";
  renderPage();
  if (page === "rooms") void loadRooms().catch((error) => notice(error.message));
  if (page === "history") void loadHistory().then(renderPage).catch((error) => notice(error.message));
  if (page === "settings") void loadSessions().then(renderPage).catch((error) => notice(error.message));
}

function renderPage() {
  const root = $("#page-view");
  if (!root) return;
  if (state.page === "translate") root.innerHTML = renderTranslate();
  else if (state.page === "history") root.innerHTML = renderHistory();
  else if (state.page === "rooms") root.innerHTML = renderRooms();
  else if (state.page === "meeting") root.innerHTML = renderMeeting();
  else if (state.page === "room-history") root.innerHTML = renderRoomHistory();
  else if (state.page === "settings") root.innerHTML = renderSettings();
  else root.innerHTML = renderLanguageSettings();
  if (state.page === "meeting") renderMedia();
}

function renderTranslate() {
  return `<section class="content-card">
    <div class="card-intro"><div><span class="section-kicker">DỊCH VĂN BẢN</span><h2>Viết tự nhiên. Hiểu mọi ngôn ngữ.</h2><p>Nội dung chỉ được gửi tới ${escape(state.provider)} khi bạn yêu cầu dịch.</p></div><span class="sparkle">✳</span></div>
    <div class="language-row"><label>Ngôn ngữ nguồn<select id="translation-source">${options(state.sourceLanguages, state.sourceLanguage)}</select></label><span class="swap">→</span><label>Ngôn ngữ đích<select id="translation-target">${options(state.targetLanguages, state.targetLanguage)}</select></label></div>
    <div class="translation-grid"><label class="text-panel"><span>VĂN BẢN GỐC <small id="source-count">0/20.000</small></span><textarea id="translation-input" maxlength="20000" placeholder="Nhập hoặc dán tin nhắn cần dịch..."></textarea><div class="panel-foot">Không tự đồng bộ với ứng dụng chat bên ngoài.</div></label>
    <section class="text-panel result-panel"><span>BẢN DỊCH</span><div id="translation-output" class="result-text"><span class="muted">Bản dịch sẽ xuất hiện ở đây.</span></div><div class="panel-foot"><button id="copy-translation" class="text-button" hidden>Sao chép</button></div></section></div>
    <div class="form-actions"><label class="check"><input id="save-history" type="checkbox"> Lưu lịch sử bản dịch</label><button id="translate-button" class="button primary">Dịch văn bản →</button></div>
  </section>`;
}

function renderHistory() {
  return `<section class="content-card narrow"><span class="section-kicker">BẢN DỊCH ĐÃ LƯU</span><h2>Lịch sử dịch</h2><p>Chỉ lưu các nội dung bạn đã chủ động chọn lưu khi dịch.</p>
  ${state.history.length ? state.history.map((item) => `<article class="history-card"><header><span>${escape(languageName(item.sourceLanguage))} → ${escape(languageName(item.targetLanguage))} · ${escape(new Date(item.createdAt).toLocaleString("vi-VN"))}</span><button class="text-button reject" data-action="delete-translation" data-id="${escape(item.id)}">Xóa</button></header><p>${escape(item.sourceText)}</p><p>${escape(item.translatedText)}</p></article>`).join("") : "<p>Chưa có bản dịch nào được lưu.</p>"}</section>`;
}

function renderRooms() {
  return `<section class="content-card rooms-card">
    <div class="room-actions-grid">
      <section class="room-action-card"><div class="room-action-heading"><div class="room-action-icon">＋</div><div><span class="section-kicker">CUỘC HỌP MỚI</span><h3>Khởi tạo cuộc họp</h3></div></div>
        <form id="create-room-form"><label class="field">Tên phòng<input name="name" value="Cuộc họp" maxlength="100" required></label>
          <div class="room-language-fields"><label class="field">Ngôn ngữ người tạo<select name="sourceLanguage">${options(languages(), "vi")}</select></label><label class="field">Ngôn ngữ thành viên<select name="targetLanguage">${options(state.targetLanguages, "ja", "vi")}</select></label></div>
          <label class="field">Mật khẩu phòng tùy chọn<input name="password" type="password" minlength="10" maxlength="128" placeholder="Ít nhất 10 ký tự"></label>
          <button class="button primary full room-primary-action">Tạo phòng mới ＋</button></form>
      </section>
      <section class="room-action-card"><div class="room-action-heading"><div class="room-action-icon join">↗</div><div><span class="section-kicker">THAM GIA</span><h3>Vào cuộc họp có sẵn</h3></div></div>
        <form id="join-room-form"><label class="field">Mã phòng<input name="code" placeholder="Nhập mã phòng"></label><label class="field">Link hoặc mã lời mời<input name="inviteToken" placeholder="Dán link hoặc mã lời mời"></label><label class="field">Mật khẩu phòng<input name="password" type="password"></label><button class="button secondary full room-primary-action join-action">Tham gia phòng ↗</button></form>
      </section>
    </div>
    <section class="meeting-history"><header class="meeting-history-header"><div><span class="section-kicker">KHÔNG GIAN CỦA BẠN</span><h3>Phòng đã tham gia <span class="room-count">${state.rooms.length}</span></h3><p>Phòng đang hoạt động và nội dung đã lưu.</p></div><button class="toolbar-icon-button" data-action="refresh-rooms" aria-label="Làm mới">↻</button></header>
    <div class="meeting-history-toolbar"><label class="room-search">⌕ <input id="room-search" placeholder="Tìm theo tên hoặc mã phòng"></label><select id="room-filter" class="room-sort"><option value="all">Tất cả</option><option value="active">Đang diễn ra</option><option value="ended">Đã kết thúc</option></select><select id="room-sort" class="room-sort"><option value="newest">Mới nhất</option><option value="oldest">Cũ nhất</option></select></div>
    <div id="room-list" class="meeting-history-list">${renderRoomCards()}</div></section></section>`;
}

function renderRoomCards() {
  const query = $("#room-search")?.value.trim().toLowerCase() || "";
  const filter = $("#room-filter")?.value || "all";
  const sort = $("#room-sort")?.value || "newest";
  const rooms = state.rooms.filter((room) => {
    const active = !room.closedAt && Date.parse(room.expiresAt) > Date.now();
    return (filter === "all" || (filter === "active" ? active : !active))
      && (!query || `${room.name} ${room.code}`.toLowerCase().includes(query));
  }).sort((a, b) => sort === "newest" ? Date.parse(b.createdAt) - Date.parse(a.createdAt) : Date.parse(a.createdAt) - Date.parse(b.createdAt));
  if (!rooms.length) return `<div class="room-history-empty"><strong>${state.rooms.length ? "Không tìm thấy phòng phù hợp" : "Chưa có cuộc họp nào"}</strong><p>Tạo cuộc họp đầu tiên để bắt đầu.</p></div>`;
  return rooms.map((room) => {
    const active = !room.closedAt && Date.parse(room.expiresAt) > Date.now();
    const status = !active ? "Đã kết thúc" : room.locked ? "Đang khóa" : room.status === "left" ? "Đã rời" : "Đang diễn ra";
    return `<article class="meeting-history-card"><div class="meeting-history-card-heading"><div class="meeting-card-title"><div class="meeting-card-icon">▣</div><strong>${escape(room.name)}</strong></div><span class="meeting-history-status${active && !room.locked ? " active" : " ended"}"><i></i>${status}</span></div>
      <div class="meeting-card-meta"><span>${room.role === "host" ? "Host" : "Thành viên"}</span><span>${escape(room.roomSourceLanguage)} ⇄ ${escape(room.roomTargetLanguage)}</span></div>
      <button class="meeting-code" data-action="copy" data-copy="${escape(room.code)}"><span>Mã phòng</span><strong>${escape(room.code)}</strong>⧉</button>
      <div class="meeting-card-time">${escape(new Date(room.createdAt).toLocaleString("vi-VN"))}</div><div class="meeting-history-actions">
      <button class="button secondary" data-action="open-room" data-id="${escape(room.id)}">${active && !room.locked ? room.status === "left" ? "Vào lại phòng" : "Vào phòng" : "Xem nội dung"}</button>
      ${room.role === "host" ? `<button class="icon-action danger-icon" data-action="delete-room" data-id="${escape(room.id)}" aria-label="Xóa phòng">⌫</button>` : ""}</div></article>`;
  }).join("");
}

function renderRoomHistory() {
  if (!state.room) return "";
  return `<section class="content-card room-history-view"><div class="room-history-view-heading"><div><span class="section-kicker">LỊCH SỬ PHÒNG HỌP</span><h2>${escape(state.room.name)}</h2><p>Mã ${escape(state.room.code)} · Lời nói đã gửi được lưu như chat; âm thanh và bản nháp chưa gửi không được lưu.</p></div><button class="button secondary" data-action="page" data-page="rooms">Quay lại</button></div>
  <div class="room-history-messages"><button class="button secondary" data-action="older-history">Tải tin nhắn cũ hơn</button>${renderMessages(state.messages, true)}</div></section>`;
}

function renderSettings() {
  return `<section class="content-card narrow"><span class="section-kicker">BẢO MẬT TÀI KHOẢN</span><h2>Phiên đăng nhập đang hoạt động</h2><p>Thu hồi các phiên bạn không nhận ra hoặc không còn sử dụng.</p><button class="button secondary" data-action="refresh-sessions">Làm mới danh sách</button>
    ${state.sessions.length ? state.sessions.map((session) => `<div class="session-card"><div><strong>${session.isCurrent ? "Phiên hiện tại" : "Phiên đăng nhập khác"}</strong><span>Bắt đầu: ${escape(new Date(session.createdAt).toLocaleString("vi-VN"))}</span><span>Hoạt động gần nhất: ${escape(new Date(session.lastSeenAt).toLocaleString("vi-VN"))}</span><span>Hết hạn: ${escape(new Date(session.expiresAt).toLocaleString("vi-VN"))}</span></div><button class="button danger" data-action="revoke-session" data-id="${escape(session.id)}">Thu hồi</button></div>`).join("") : "<p>Đang tải phiên đăng nhập…</p>"}
    <div class="account-delete"><h3>Xóa tài khoản</h3><p>Xóa tài khoản, bản dịch đã lưu và phòng liên quan. Không thể hoàn tác.</p><label class="field">Mật khẩu hiện tại<input id="account-password" type="password" autocomplete="current-password"></label><button class="button danger" data-action="delete-account">Xóa tài khoản và dữ liệu</button></div></section>`;
}

function renderLanguageSettings() {
  const current = state.user?.preferredLanguage || "vi";
  return `<section class="content-card narrow"><span class="section-kicker">TÙY CHỌN TÀI KHOẢN</span><h2>Ngôn ngữ mặc định</h2><p>Dùng làm mặc định cho phòng mới. Lựa chọn riêng của từng phòng vẫn được giữ nguyên.</p><label class="field">Ngôn ngữ tôi sử dụng<select id="preferred-language">${options(languages(), current)}</select></label><button class="button primary" data-action="save-language">Lưu ngôn ngữ</button></section>`;
}

function renderMessages(messages, history = false) {
  if (!messages.length) return "<p class='room-history-empty'>Chưa có tin nhắn chat được lưu.</p>";
  return messages.map((item) => `<article class="${history ? "room-history-message" : "room-chat-message"}${item.senderId === state.user?.id ? " own" : ""}">
    <header><span>${item.senderId === state.user?.id ? "Bạn" : `Thành viên ${escape((item.senderId || "").slice(0, 8))}`}</span><time>${escape(new Date(item.createdAt).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" }))}</time></header>
    <small>${item.audioSource === "system_audio" ? "Âm thanh hệ thống" : item.audioSource === "microphone" ? "Micro" : "Tin nhắn"} · ${escape(languageName(item.sourceLanguage))}</small>
    <p>${escape(item.sourceText)}</p>${item.translatedText ? `<div class="room-chat-copy translated"><small>Bản dịch · ${escape(languageName(item.targetLanguage))}</small><p>${escape(item.translatedText)}</p></div>` : item.translationStatus === "pending" ? "<small>Đang dịch…</small>" : ""}
    ${!history ? `<div class="room-chat-message-actions"><button data-action="speak" data-text="${escape(item.senderId === state.user?.id ? item.sourceText : item.translatedText || item.sourceText)}" aria-label="Nghe phát âm">♫</button><button data-action="copy" data-copy="${escape(item.translatedText || item.sourceText)}" aria-label="Sao chép">⧉</button></div>` : ""}</article>`).join("");
}

function renderMeeting() {
  const room = state.room;
  return `<section class="meeting-wrap"><div class="meeting-info"><div><strong>${escape(room.name)}</strong><small> Mã ${escape(room.code)} · ${escape(room.roomSourceLanguage)} ⇄ ${escape(room.roomTargetLanguage)}</small></div><div class="meeting-actions"><span class="room-chat-status ${state.chatStatus}"><i></i>${state.chatStatus === "connected" ? "Đã kết nối" : state.chatStatus === "connecting" ? "Đang kết nối…" : "Mất kết nối"}</span><button class="button secondary" data-action="settings-room">Cài đặt</button><button class="button danger" data-action="leave-room">${state.roomDetails.role === "host" ? "Kết thúc" : "Rời phòng"}</button></div></div>
    ${state.roomDetails.role === "host" ? `<section class="room-admin"><div class="room-realtime-setting"><strong>Quản lý nhận dạng giọng nói</strong><p>Chỉ âm thanh từ thành viên đã đồng ý mới được xử lý. Gemini: ${state.roomDetails.realtimeAvailable ? "đã cấu hình" : "chưa cấu hình"}.</p><button class="button secondary" data-action="toggle-realtime">${room.realtimeEnabled ? "Tắt nhận dạng cho phòng" : "Bật nhận dạng cho phòng"}</button></div><div class="room-realtime-setting"><strong>Yêu cầu đang chờ (${state.pendingMembers.length})</strong>${state.pendingMembers.map((member) => `<div class="room-member"><span>${escape(member.userId.slice(0, 12))}</span><button class="text-button" data-action="approve" data-id="${escape(member.userId)}">Duyệt</button><button class="text-button reject" data-action="reject" data-id="${escape(member.userId)}">Từ chối</button></div>`).join("")}</div></section>` : ""}
    <div class="meeting-call-layout"><section class="meeting-call-panel"><div id="media-stage" class="meeting-livekit"></div><div class="meeting-controls"><button class="button secondary" data-action="connect-call">${state.callConnected ? "Đã kết nối" : "Bắt đầu video call"}</button><button class="button secondary" data-action="toggle-mic">${state.microphoneEnabled ? "Tắt mic" : "Bật mic"}</button><button class="button secondary" data-action="toggle-camera">${state.cameraEnabled ? "Tắt camera" : "Bật camera"}</button><button class="button secondary" data-action="toggle-system-audio">${state.systemAudioConsent ? "Tắt âm thanh hệ thống" : "Chia sẻ âm thanh hệ thống"}</button><button class="button secondary" data-action="toggle-stt">${state.sttConsent ? "Tắt nhận dạng mic" : "Bật nhận dạng mic"}</button></div></section>
    <section class="room-chat"><header><span class="room-chat-language">Dịch tự động: ${escape(state.roomDetails.sourceLanguage || "auto")} ⇄ ${escape(state.roomDetails.targetLanguage)}</span><button class="text-button" data-action="retry-chat">Thử kết nối lại</button></header>
      <div id="chat-feed" class="room-chat-feed" aria-live="polite">${state.messages.length ? renderMessages(state.messages) : `<div class="room-chat-empty"><strong>Phòng họp đã sẵn sàng</strong><span>Bắt đầu cuộc trò chuyện bằng lời chào.</span></div>`}<div id="speech-drafts"></div></div>
      <form id="chat-form" class="room-chat-compose"><textarea id="chat-draft" maxlength="2000" placeholder="Nhập tin nhắn…" required></textarea><button class="button primary" ${state.chatStatus !== "connected" ? "disabled" : ""}>Gửi tin nhắn</button></form>
      <div class="room-settings-body"><label class="field">Ngôn ngữ của tôi<select id="meeting-source">${options(state.sourceLanguages, state.roomDetails.sourceLanguage || "auto")}</select></label><label class="field">Dịch sang<select id="meeting-target">${options(state.targetLanguages, state.roomDetails.targetLanguage)}</select></label><button class="button secondary" data-action="save-room-language">Lưu ngôn ngữ phòng</button></div>
    </section></div>
    <div class="room-settings-body">${state.roomDetails.role === "host" ? `<label class="field">Tên phòng<input id="room-name" maxlength="100" value="${escape(room.name)}"></label><button class="button secondary" data-action="rename-room">Đổi tên phòng</button><button class="button secondary" data-action="invite-room">Tạo link mời</button><button class="button secondary" data-action="toggle-lock">${state.roomDetails.locked ? "Mở khóa phòng" : "Khóa phòng"}</button><button class="button danger" data-action="delete-room" data-id="${escape(room.id)}">Xóa vĩnh viễn phòng</button><section class="room-admin"><strong>Thành viên (${state.memberList.length})</strong>${state.memberList.filter((item) => item.role !== "host").map((item) => `<div class="room-member"><span>${escape(item.userId.slice(0, 12))}</span><button class="text-button reject" data-action="kick" data-id="${escape(item.userId)}">Loại</button></div>`).join("")}</section>` : ""}
      <p class="privacy-warning">Media cuộc gọi đi qua LiveKit; cuộc gọi không có mã hóa đầu cuối. Âm thanh chỉ được gửi tới Gemini khi bạn bật consent tương ứng.</p></div>
  </section>`;
}

function renderDrafts() {
  const root = $("#speech-drafts");
  if (!root) return;
  root.innerHTML = [...state.speechDrafts.values()].map((item) => `<article class="room-chat-message speech-draft"><strong>${item.speakerId === state.user?.id ? "Bạn" : `Thành viên ${escape(item.speakerId.slice(0, 8))}`}</strong><small>${item.audioSource === "system_audio" ? "Âm thanh hệ thống" : "Micro"} · ${item.isFinal ? "đang gửi" : "đang nghe"}</small><p>${escape(item.sourceText)}</p></article>`).join("");
}

function renderMedia() {
  const stage = $("#media-stage");
  if (!stage || !state.liveRoom) return;
  stage.innerHTML = "";
  for (const participant of state.liveRoom.remoteParticipants.values()) {
    const tile = document.createElement("div");
    tile.className = "meeting-participant";
    tile.dataset.identity = participant.identity;
    tile.innerHTML = `<span>${escape(participant.identity.slice(0, 12))}</span>`;
    stage.append(tile);
    for (const publication of participant.trackPublications.values()) {
      if (!publication.track) continue;
      const element = publication.track.attach();
      element.classList.add(publication.kind === "video" ? "participant-video" : "participant-audio");
      tile.append(element);
    }
  }
}

async function loadRooms() {
  const result = await request("/rooms");
  state.rooms = result.rooms || [];
  if (state.page === "rooms") renderPage();
}

async function enterRoom(roomId) {
  const details = await request(`/rooms/${encodeURIComponent(roomId)}`);
  if (!details.languagePreferencesSet && !details.preferredLanguage) {
    const suggested = navigator.language.toLowerCase().split("-")[0];
    const chosen = languages().find((item) => item.code === suggested)?.code || "vi";
    if (confirm(`Chọn ${languageName(chosen)} làm ngôn ngữ mặc định của bạn?`)) {
      await request("/auth/preferences", { method: "PATCH", body: JSON.stringify({ preferredLanguage: chosen }) });
    } else return;
  }
  await request(`/rooms/${roomId}/preferences`, { method: "PATCH", body: JSON.stringify({ sttConsent: false, systemAudioConsent: false }) });
  state.roomDetails = details;
  state.room = {
    id: details.id, code: details.code, name: details.name,
    roomSourceLanguage: details.roomSourceLanguage, roomTargetLanguage: details.roomTargetLanguage,
    realtimeEnabled: details.realtimeEnabled
  };
  state.sttConsent = false;
  state.systemAudioConsent = false;
  state.messages = (await request(`/rooms/${roomId}/chat`)).messages || [];
  state.memberList = details.members || [];
  state.pendingMembers = details.role === "host" ? (await request(`/rooms/${roomId}/pending`)).members || [] : [];
  sessionStorage.setItem(ACTIVE_ROOM_SESSION_KEY, roomId);
  setPage("meeting");
  connectEvents();
  if (details.role === "host") state.waitingTimer = window.setInterval(loadPendingMembers, 3000);
}

async function openRoom(item) {
  const active = !item.closedAt && Date.parse(item.expiresAt) > Date.now();
  if (active && !item.locked && item.status === "left") {
    const result = await request(`/rooms/${item.id}/rejoin`, { method: "POST" });
    if (result.status === "pending") return notice("Đang chờ host duyệt yêu cầu vào lại phòng.");
    return enterRoom(result.roomId);
  }
  if (active && !item.locked && item.status === "approved") return enterRoom(item.id);
  state.room = item;
  state.messages = (await request(`/rooms/${item.id}/chat`)).messages || [];
  setPage("room-history");
}

async function connectEvents() {
  if (!state.room) return;
  state.socket?.close();
  state.chatStatus = "connecting";
  try {
    const { ticket } = await request(`/rooms/${state.room.id}/events-ticket`, { method: "POST" });
    const endpoint = new URL(`${API}/rooms/${encodeURIComponent(state.room.id)}/events`, location.origin);
    endpoint.protocol = location.protocol === "https:" ? "wss:" : "ws:";
    const socket = new WebSocket(endpoint, ["trans-meet", `trans-meet-ticket.${ticket}`]);
    state.socket = socket;
    socket.onopen = () => { state.socketTimer = setInterval(() => socket.readyState === WebSocket.OPEN && socket.send("ping"), 20_000); };
    socket.onmessage = ({ data }) => {
      if (data === "pong") return;
      let event;
      try { event = JSON.parse(data); } catch { return; }
      if (event.type === "room-ready") { state.chatStatus = "connected"; renderPage(); return; }
      if (event.type === "room-closed" || event.type === "room-deleted" || event.type === "member-kicked") {
        void leaveRoom(true).then(() => notice(event.type === "member-kicked" ? "Bạn đã bị host đưa khỏi phòng." : "Phòng họp đã kết thúc."));
        return;
      }
      if (event.type === "realtime-enabled" || event.type === "realtime-disabled") {
        state.room.realtimeEnabled = event.type === "realtime-enabled";
        if (!state.room.realtimeEnabled) {
          state.speechDrafts.clear();
          void stopSpeech("microphone", false);
          void stopSpeech("system_audio", false);
        }
        renderPage();
        return;
      }
      if (event.type === "chat-message" && event.messageId) {
        state.messages = [...state.messages.filter((item) => item.messageId !== event.messageId), event].slice(-100);
        if (event.utteranceId) state.speechDrafts.delete(event.utteranceId);
        renderPage();
      } else if (event.type === "speech-transcript" && event.utteranceId) {
        const old = state.speechDrafts.get(event.utteranceId);
        if (!old || old.revision < event.revision) state.speechDrafts.set(event.utteranceId, event);
        renderDrafts();
      } else if (event.type === "speech-translation" && event.utteranceId) {
        state.speechDrafts.set(event.utteranceId, { ...event, isFinal: true });
        renderDrafts();
      } else if (event.type === "speech-error") {
        if (event.utteranceId) state.speechDrafts.delete(event.utteranceId);
        renderDrafts();
        if (event.speakerId === state.user?.id) notice(event.code === "PROVIDER_NOT_CONFIGURED" ? "Chưa cấu hình Gemini để nhận dạng giọng nói." : "Không thể gửi tin nhắn nhận dạng giọng nói.");
      } else if (event.type === "member-preferences-updated") {
        void refreshRoomDetails();
      }
    };
    socket.onclose = () => {
      clearInterval(state.socketTimer);
      if (state.room) {
        state.chatStatus = "disconnected";
        renderPage();
      }
    };
    socket.onerror = () => { state.chatStatus = "disconnected"; };
  } catch (error) {
    state.chatStatus = "disconnected";
    notice(error.message || "Không thể kết nối chat.");
  }
}

async function refreshRoomDetails() {
  if (!state.room) return;
  state.roomDetails = await request(`/rooms/${state.room.id}`);
  state.memberList = state.roomDetails.members || [];
  if (state.roomDetails.role === "host") await loadPendingMembers();
  renderPage();
}

async function loadPendingMembers() {
  if (!state.room || state.roomDetails?.role !== "host") return;
  try {
    state.pendingMembers = (await request(`/rooms/${state.room.id}/pending`)).members || [];
    renderPage();
  } catch (error) {
    notice(error.message || "Không thể tải danh sách đang chờ.");
  }
}

async function createRoom(form) {
  const data = new FormData(form);
  const sourceLanguage = data.get("sourceLanguage");
  const targetLanguage = data.get("targetLanguage");
  if (sourceLanguage === targetLanguage) throw new Error("Chọn hai ngôn ngữ phòng khác nhau.");
  const created = await request("/rooms", { method: "POST", body: JSON.stringify({
    name: data.get("name"), password: data.get("password") || undefined, lobbyEnabled: true,
    sourceLanguage, targetLanguage
  }) });
  await enterRoom(created.id);
}

async function joinRoom(form) {
  const data = new FormData(form);
  const rawInvite = String(data.get("inviteToken") || "").trim();
  const inviteToken = rawInvite.includes("#") ? new URLSearchParams(rawInvite.split("#").at(-1)).get("invite") : rawInvite;
  const joined = await request("/rooms/join", { method: "POST", body: JSON.stringify({
    code: String(data.get("code") || "").trim() || undefined, inviteToken: inviteToken || undefined,
    password: data.get("password") || undefined
  }) });
  if (joined.status === "pending") {
    notice("Đang chờ host duyệt yêu cầu tham gia.");
    state.waitingTimer = window.setInterval(async () => {
      try {
        const membership = await request(`/rooms/${joined.roomId}/membership`);
        if (membership.status === "approved") {
          clearInterval(state.waitingTimer);
          await enterRoom(joined.roomId);
        }
      } catch (error) {
        clearInterval(state.waitingTimer);
        notice(error.message || "Không thể kiểm tra trạng thái yêu cầu.");
      }
    }, 2500);
  } else await enterRoom(joined.roomId);
}

async function sendChat(event) {
  event.preventDefault();
  const input = $("#chat-draft");
  const text = input.value.trim();
  if (!text || !state.room || state.chatStatus !== "connected") return;
  input.disabled = true;
  const pendingId = `pending-${crypto.randomUUID()}`;
  const pending = { messageId: pendingId, senderId: state.user.id, sourceText: text, translationStatus: "pending", createdAt: new Date().toISOString() };
  state.messages.push(pending);
  renderPage();
  try {
    const result = await request(`/rooms/${state.room.id}/chat`, { method: "POST", body: JSON.stringify({
      text, sourceLanguage: state.roomDetails.sourceLanguage || undefined
    }) });
    state.messages = state.messages.map((item) => item.messageId === pendingId ? {
      ...item, ...result, messageId: result.messageId, translatedText: result.translatedText, translationStatus: "complete"
    } : item);
    input.value = "";
  } catch (error) {
    state.messages = state.messages.map((item) => item.messageId === pendingId ? { ...item, translationStatus: "failed" } : item);
    notice(error.message || "Không thể gửi tin nhắn.");
  } finally {
    renderPage();
  }
}

async function getTicket() {
  return (await request(`/rooms/${state.room.id}/events-ticket`, { method: "POST" })).ticket;
}

async function startCall() {
  if (!state.room || state.liveRoom) return;
  const { Room, RoomEvent } = await import("livekit-client");
  const { token, url } = await request(`/rooms/${state.room.id}/livekit-token`, { method: "POST" });
  const room = new Room({ adaptiveStream: true, dynacast: true });
  state.liveRoom = room;
  room.on(RoomEvent.TrackSubscribed, () => renderMedia());
  room.on(RoomEvent.TrackUnsubscribed, (track) => track.detach().forEach((element) => element.remove()));
  room.on(RoomEvent.ParticipantConnected, () => renderMedia());
  room.on(RoomEvent.ParticipantDisconnected, () => renderMedia());
  room.on(RoomEvent.Disconnected, () => { void callDisconnected(); });
  await room.connect(url, token);
  state.callConnected = true;
  renderPage();
}

async function toggleMic() {
  if (!state.liveRoom) return notice("Bắt đầu cuộc gọi trước khi bật mic.");
  const enabled = !state.microphoneEnabled;
  await state.liveRoom.localParticipant.setMicrophoneEnabled(enabled);
  state.microphoneEnabled = enabled;
  if (!enabled && state.sttConsent) {
    await stopSpeech("microphone");
    await savePreferences({ sttConsent: false });
    state.sttConsent = false;
  }
  renderPage();
}

async function toggleCamera() {
  if (!state.liveRoom) return notice("Bắt đầu cuộc gọi trước khi bật camera.");
  state.cameraEnabled = !state.cameraEnabled;
  await state.liveRoom.localParticipant.setCameraEnabled(state.cameraEnabled);
  renderMedia();
  renderPage();
}

async function callDisconnected() {
  await stopSpeech("microphone");
  await stopSpeech("system_audio");
  await stopSystemCapture();
  state.liveRoom = null;
  state.callConnected = false;
  state.microphoneEnabled = false;
  state.cameraEnabled = false;
  state.sttConsent = false;
  state.systemAudioConsent = false;
  if (state.room) {
    try { await savePreferences({ sttConsent: false, systemAudioConsent: false }); }
    catch (error) { notice(error.message || "Không thể thu hồi consent nhận dạng giọng nói."); }
  }
  renderPage();
}

async function startSpeech(audioSource, track) {
  await stopSpeech(audioSource);
  if (!track || !state.room) throw new Error("Không có track âm thanh để nhận dạng.");
  const context = new AudioContext();
  let record;
  try {
    await context.resume();
    const ticket = await getTicket();
    const endpoint = new URL(`${API}/rooms/${encodeURIComponent(state.room.id)}/speech`, location.origin);
    endpoint.protocol = location.protocol === "https:" ? "wss:" : "ws:";
    const socket = new WebSocket(endpoint, ["trans-meet", `trans-meet-ticket.${ticket}`]);
    socket.binaryType = "arraybuffer";
    record = { context, socket, track };
    state.speechCapture.set(audioSource, record);
    await new Promise((resolve, reject) => {
      let ready = false;
      const timeout = setTimeout(() => reject(new Error("Speech connection timed out.")), 20_000);
      socket.onopen = () => socket.send(JSON.stringify({ type: "start", audioSource }));
      socket.onmessage = (event) => {
        if (typeof event.data !== "string") return;
        let response;
        try { response = JSON.parse(event.data); }
        catch {
          clearTimeout(timeout);
          reject(new Error("Máy chủ nhận dạng giọng nói trả về phản hồi không hợp lệ."));
          return;
        }
        if (response.type === "speech-ready") {
          ready = true;
          clearTimeout(timeout);
          resolve();
        }
        if (response.type === "speech-error") {
          clearTimeout(timeout);
          reject(new Error(response.code === "PROVIDER_NOT_CONFIGURED" ? "Chưa cấu hình Gemini." : "Không thể kết nối nhận dạng giọng nói."));
        }
      };
      socket.onerror = () => { clearTimeout(timeout); reject(new Error("Không thể kết nối nhận dạng giọng nói.")); };
      socket.onclose = () => {
        if (!record.intentionalClose) notice("Kết nối nhận dạng giọng nói đã đóng.");
        if (!ready) {
          clearTimeout(timeout);
          reject(new Error("Kết nối nhận dạng giọng nói đã đóng."));
        }
      };
    });
    const source = context.createMediaStreamSource(new MediaStream([track]));
    const processor = context.createScriptProcessor(4096, 1, 1);
    const gain = context.createGain();
    gain.gain.value = 0;
    processor.onaudioprocess = (event) => {
      if (socket.readyState !== WebSocket.OPEN) return;
      if (socket.bufferedAmount > 128_000) {
        notice("Mạng không thể theo kịp luồng nhận dạng.");
        void stopSpeech(audioSource);
        return;
      }
      const channels = Array.from({ length: event.inputBuffer.numberOfChannels }, (_, index) => event.inputBuffer.getChannelData(index));
      const pcm = downsampleToPcm16k(channels, context.sampleRate);
      if (pcm.length) socket.send(pcm);
    };
    source.connect(processor);
    processor.connect(gain);
    gain.connect(context.destination);
    Object.assign(record, { source, processor, gain });
  } catch (error) {
    if (record) await stopSpeech(audioSource);
    else await context.close().catch((closeError) => console.error("Could not close speech audio context", closeError));
    throw error;
  }
}

async function stopSpeech(sourceName, keepContext = false) {
  const record = state.speechCapture.get(sourceName);
  if (!record) return;
  record.intentionalClose = true;
  if (record.processor) { record.processor.onaudioprocess = null; record.processor.disconnect(); }
  record.source?.disconnect();
  record.gain?.disconnect();
  if (record.socket?.readyState === WebSocket.OPEN) {
    record.socket.send(JSON.stringify({ type: "stop" }));
  }
  if (record.socket?.readyState === WebSocket.CONNECTING || record.socket?.readyState === WebSocket.OPEN) record.socket.close();
  if (!keepContext) {
    await record.context.close().catch((error) => console.error("Could not close speech audio context", error));
    state.speechCapture.delete(sourceName);
  }
}

async function savePreferences(changes) {
  const data = await request(`/rooms/${state.room.id}/preferences`, { method: "PATCH", body: JSON.stringify(changes) });
  state.room.realtimeEnabled = data.realtimeEnabled;
  state.roomDetails.sourceLanguage = data.sourceLanguage;
  state.roomDetails.targetLanguage = data.targetLanguage;
  return data;
}

async function toggleSpeech() {
  if (!state.liveRoom || !state.callConnected || !state.microphoneEnabled) return notice("Bật cuộc gọi và mic trước khi bật nhận dạng.");
  if (state.sttConsent) {
    await stopSpeech("microphone");
    await savePreferences({ sttConsent: false });
    state.sttConsent = false;
  } else {
    const publication = state.liveRoom.localParticipant.getTrackPublication("microphone");
    const track = publication?.track?.mediaStreamTrack;
    if (!track) throw new Error("Không thể lấy track mic.");
    await request(`/rooms/${state.room.id}/preferences`, { method: "PATCH", body: JSON.stringify({ sttConsent: true }) });
    try {
      await startSpeech("microphone", track);
      state.sttConsent = true;
    } catch (error) {
      await savePreferences({ sttConsent: false });
      throw error;
    }
  }
  renderPage();
}

async function toggleSystemAudio() {
  if (!state.liveRoom || !state.callConnected) return notice("Bắt đầu cuộc gọi trước khi chia sẻ âm thanh.");
  if (state.systemAudioConsent) {
    await stopSpeech("system_audio");
    await savePreferences({ systemAudioConsent: false });
    await stopSystemCapture();
    state.systemAudioConsent = false;
  } else {
    const capture = await navigator.mediaDevices.getDisplayMedia({ audio: true, video: true });
    capture.getVideoTracks().forEach((track) => { track.enabled = false; });
    const audio = capture.getAudioTracks()[0];
    if (!audio) {
      capture.getTracks().forEach((track) => track.stop());
      throw new Error("Nguồn đã chọn không cung cấp âm thanh.");
    }
    state.systemCapture = capture;
    audio.addEventListener("ended", () => { void toggleSystemAudio().catch((error) => notice(error.message)); }, { once: true });
    await request(`/rooms/${state.room.id}/preferences`, { method: "PATCH", body: JSON.stringify({ systemAudioConsent: true }) });
    try {
      await startSpeech("system_audio", audio);
      state.systemAudioConsent = true;
    } catch (error) {
      await savePreferences({ systemAudioConsent: false });
      await stopSystemCapture();
      throw error;
    }
  }
  renderPage();
}

async function stopSystemCapture() {
  state.systemCapture?.getTracks().forEach((track) => track.stop());
  state.systemCapture = null;
}

async function leaveRoom(skipServer = false) {
  if (!state.room) return;
  await stopSpeech("microphone");
  await stopSpeech("system_audio");
  await stopSystemCapture();
  state.socket?.close();
  clearInterval(state.waitingTimer);
  if (state.liveRoom) await state.liveRoom.disconnect();
  const roomId = state.room.id;
  if (!skipServer) {
    await request(`/rooms/${roomId}/${state.roomDetails.role === "host" ? "close" : "leave"}`, { method: "POST" });
  }
  state.room = null;
  state.roomDetails = null;
  state.liveRoom = null;
  state.messages = [];
  state.speechDrafts.clear();
  sessionStorage.removeItem(ACTIVE_ROOM_SESSION_KEY);
  await loadRooms();
  setPage("rooms");
}

async function loadHistory() {
  state.history = (await request("/translations")).translations || [];
}

async function loadSessions() {
  state.sessions = (await request("/auth/sessions")).sessions || [];
}

function bindPageActions() {
  document.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-action], [data-page]");
    if (!button) return;
    const { page, id } = button.dataset;
    const action = button.dataset.action || (page ? "page" : "");
    try {
      if (action === "page") setPage(page);
      else if (action === "language") { await loadCapabilities(); setPage("language"); }
      else if (action === "logout") { await request("/auth/logout", { method: "POST" }); location.assign("/"); }
      else if (action === "refresh-rooms") { await loadRooms(); renderPage(); }
      else if (action === "open-room") await openRoom(state.rooms.find((room) => room.id === id));
      else if (action === "delete-room") {
        if (!confirm("Xóa phòng và toàn bộ nội dung? Thao tác này không thể hoàn tác.")) return;
        await request(`/rooms/${id}`, { method: "DELETE" });
        if (state.room?.id === id) await leaveRoom(true);
        state.rooms = state.rooms.filter((room) => room.id !== id);
        renderPage();
      } else if (action === "delete-translation") {
        await request(`/translations/${id}`, { method: "DELETE" });
        state.history = state.history.filter((item) => item.id !== id);
        renderPage();
      } else if (action === "refresh-sessions") { await loadSessions(); renderPage(); }
      else if (action === "revoke-session") {
        await request(`/auth/sessions/${id}`, { method: "DELETE" });
        if (state.sessions.find((item) => item.id === id)?.isCurrent) return location.assign("/");
        await loadSessions(); renderPage();
      } else if (action === "delete-account") {
        if (!confirm("Xóa tài khoản và dữ liệu? Thao tác này không thể hoàn tác.")) return;
        await request("/auth/account", { method: "DELETE", body: JSON.stringify({ password: $("#account-password").value }) });
        location.assign("/");
      } else if (action === "save-language") {
        const result = await request("/auth/preferences", { method: "PATCH", body: JSON.stringify({ preferredLanguage: $("#preferred-language").value }) });
        state.user.preferredLanguage = result.preferredLanguage;
        notice("Đã lưu ngôn ngữ mặc định.");
      } else if (action === "connect-call") await startCall();
      else if (action === "toggle-mic") await toggleMic();
      else if (action === "toggle-camera") await toggleCamera();
      else if (action === "toggle-stt") await toggleSpeech();
      else if (action === "toggle-system-audio") await toggleSystemAudio();
      else if (action === "leave-room") await leaveRoom();
      else if (action === "settings-room") renderPage();
      else if (action === "retry-chat") await connectEvents();
      else if (action === "toggle-realtime") {
        const result = await request(`/rooms/${state.room.id}/realtime`, { method: "PATCH", body: JSON.stringify({ enabled: !state.room.realtimeEnabled }) });
        state.room.realtimeEnabled = result.enabled; renderPage();
      } else if (action === "approve" || action === "reject") {
        await request(`/rooms/${state.room.id}/approve`, { method: "POST", body: JSON.stringify({ userId: id, action: action === "approve" ? "approve" : "reject" }) });
        await refreshRoomDetails();
      } else if (action === "kick") {
        await request(`/rooms/${state.room.id}/kick`, { method: "POST", body: JSON.stringify({ userId: id }) });
        await refreshRoomDetails();
      } else if (action === "rename-room") {
        await request(`/rooms/${state.room.id}`, { method: "PATCH", body: JSON.stringify({ name: $("#room-name").value }) });
        state.room.name = $("#room-name").value; renderPage();
      } else if (action === "invite-room") {
        const { token } = await request(`/rooms/${state.room.id}/rotate-invite`, { method: "POST" });
        const link = `${location.origin}/#invite=${encodeURIComponent(token)}`;
        await navigator.clipboard.writeText(link); notice("Đã tạo link mời và sao chép.");
      } else if (action === "toggle-lock") {
        const result = await request(`/rooms/${state.room.id}/lock`, { method: "POST", body: JSON.stringify({ locked: !state.roomDetails.locked }) });
        state.roomDetails.locked = result.locked; await refreshRoomDetails();
      } else if (action === "save-room-language") {
        await savePreferences({ sourceLanguage: $("#meeting-source").value, targetLanguage: $("#meeting-target").value });
        renderPage(); notice("Đã lưu ngôn ngữ của phòng.");
      } else if (action === "copy") {
        await navigator.clipboard.writeText(button.dataset.copy); notice("Đã sao chép.");
      } else if (action === "speak") {
        const speech = new SpeechSynthesisUtterance(button.dataset.text);
        speech.lang = state.roomDetails?.sourceLanguage || navigator.language;
        speechSynthesis.speak(speech);
      } else if (action === "older-history") {
        const first = state.messages[0]?.messageId;
        if (first) {
          const history = await request(`/rooms/${state.room.id}/chat?before=${encodeURIComponent(first)}`);
          state.messages = [...history.messages, ...state.messages]; renderPage();
        }
      }
    } catch (error) { notice(error.message || "Không thể hoàn tất thao tác."); }
  });
  document.addEventListener("submit", async (event) => {
    if (event.target.id === "create-room-form") {
      event.preventDefault();
      try { await createRoom(event.target); } catch (error) { notice(error.message); }
    } else if (event.target.id === "join-room-form") {
      event.preventDefault();
      try { await joinRoom(event.target); } catch (error) { notice(error.message); }
    } else if (event.target.id === "chat-form") {
      await sendChat(event);
    }
  });
  document.addEventListener("input", (event) => {
    if (["room-search"].includes(event.target.id)) {
      const list = $("#room-list");
      if (list) list.innerHTML = renderRoomCards();
    }
    if (event.target.id === "translation-input") $("#source-count").textContent = `${event.target.value.length}/20.000`;
  });
  document.addEventListener("change", (event) => {
    if (["room-filter", "room-sort"].includes(event.target.id)) {
      const list = $("#room-list");
      if (list) list.innerHTML = renderRoomCards();
    }
  });
  $("#auth-form")?.addEventListener("submit", onAuthSubmit);
  $("#auth-mode-toggle")?.addEventListener("click", () => {
    const form = $("#auth-form");
    form.dataset.mode = form.dataset.mode === "register" ? "login" : "register";
    renderAuth(); showAuthMessage("");
  });
  $("#auth-forgot")?.addEventListener("click", () => {
    $("#auth-form").dataset.mode = "forgot"; renderAuth(); showAuthMessage("");
  });
}

async function init() {
  if (await handleActionLink()) return;
  bindPageActions();
  const authenticated = Boolean($("#workspace"));
  if (!authenticated) {
    renderAuth();
    return;
  }
  try {
    const { user } = await request("/auth/me");
    state.user = user;
    $("#user-email").textContent = user.email;
    $("#user-verification").textContent = user.emailVerified ? "Tài khoản đã xác minh" : "Chưa xác minh email";
    await refreshCsrf();
    await loadCapabilities();
    $("#translate-button")?.addEventListener("click", async () => {
      const text = $("#translation-input").value;
      const output = $("#translation-output");
      output.textContent = "";
      try {
        const result = await request("/translations", { method: "POST", body: JSON.stringify({
          text, sourceLanguage: $("#translation-source").value, targetLanguage: $("#translation-target").value,
          saveHistory: $("#save-history").checked
        }) });
        output.textContent = result.translatedText;
        $("#copy-translation").hidden = false;
        $("#copy-translation").onclick = () => navigator.clipboard.writeText(result.translatedText).then(() => notice("Đã sao chép bản dịch."));
      } catch (error) { notice(error.message || "Dịch thất bại."); }
    });
    const activeRoomId = sessionStorage.getItem(ACTIVE_ROOM_SESSION_KEY);
    if (activeRoomId) {
      try { await enterRoom(activeRoomId); return; }
      catch (error) {
        console.error("Could not restore active room", error);
        sessionStorage.removeItem(ACTIVE_ROOM_SESSION_KEY);
        notice("Không thể khôi phục phòng họp; hãy kiểm tra danh sách phòng.");
      }
    }
    await loadRooms();
    setPage("translate");
  } catch (error) {
    console.error("Could not restore user session", error);
    location.assign("/login");
  }
}

window.addEventListener("beforeunload", () => {
  state.socket?.close();
  state.liveRoom?.disconnect();
  for (const capture of state.systemCapture?.getTracks() || []) capture.stop();
});

void init().catch((error) => {
  console.error("Could not initialize Trans Meet UI", error);
  notice(error.message || "Không thể khởi động Trans Meet.");
});
