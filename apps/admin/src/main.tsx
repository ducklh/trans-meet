import React, { useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "./style.css";

const API = "/api/v1";
type Admin = { id: string; email: string; role: string };
type Dashboard = { users: number; lockedUsers: number; activeSessions: number; auditEvents: number };
type User = { id: string; email: string; emailVerified: boolean; role: string; locked: boolean; createdAt: string };
type IpPolicy = { id: string; policyType: "ALLOW" | "BLOCK"; cidr: string; reason: string; createdAt: string; expiresAt: string | null };
type SensitiveTerm = { id: string; term: string; createdAt: string };
type AuditEntry = { id: string; actorId: string | null; action: string; resourceId: string | null; createdAt: string };
type ApiError = { error?: { message?: string } };

async function request<T>(path: string, csrf = "", options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  if (csrf) headers.set("X-CSRF-Token", csrf);
  const response = await fetch(`${API}${path}`, { ...options, headers, credentials: "include" });
  const result = await response.json().catch(() => ({})) as T & ApiError;
  if (!response.ok) throw new Error(result.error?.message || `Yêu cầu thất bại (${response.status}).`);
  return result;
}

function App() {
  const [admin, setAdmin] = useState<Admin | null>(null);
  const [csrf, setCsrf] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [page, setPage] = useState("dashboard");
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);
  const [users, setUsers] = useState<User[]>([]);
  const [query, setQuery] = useState("");
  const [policies, setPolicies] = useState<IpPolicy[]>([]);
  const [terms, setTerms] = useState<SensitiveTerm[]>([]);
  const [events, setEvents] = useState<AuditEntry[]>([]);

  const loadAdmin = useCallback(async () => {
    try {
      const current = await request<Admin>("/admin/me");
      const token = await request<{ csrfToken: string }>("/auth/csrf");
      setAdmin(current);
      setCsrf(token.csrfToken);
    } catch {
      setAdmin(null);
      setCsrf("");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void loadAdmin(); }, [loadAdmin]);

  const run = async (action: () => Promise<void>, success?: string) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
      if (success) setNotice(success);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Đã xảy ra lỗi.");
    } finally {
      setBusy(false);
    }
  };

  const refreshPage = async (section = page) => {
    if (section === "dashboard") setDashboard(await request<Dashboard>("/admin/dashboard"));
    if (section === "users" && query.trim().length >= 2) {
      setUsers(await request<User[]>(`/admin/users?q=${encodeURIComponent(query.trim())}`));
    }
    if (section === "ip") setPolicies(await request<IpPolicy[]>("/admin/ip-policies"));
    if (section === "sensitive") setTerms(await request<SensitiveTerm[]>("/admin/sensitive-terms"));
    if (section === "audit") setEvents(await request<AuditEntry[]>("/admin/audit?limit=100"));
  };

  useEffect(() => {
    if (admin) void run(() => refreshPage(), undefined);
  // Loading is intentionally tied to the selected section and authenticated identity.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [admin, page]);

  const login = async (email: string, password: string) => {
    setError("");
    setBusy(true);
    let loginCsrf = "";
    try {
      const result = await request<{ csrfToken: string }>("/auth/login", "", {
        method: "POST",
        body: JSON.stringify({ email, password })
      });
      loginCsrf = result.csrfToken;
      setCsrf(result.csrfToken);
      const current = await request<Admin>("/admin/me");
      setAdmin(current);
      setPasswordField("");
    } catch (reason) {
      try {
        if (loginCsrf) await request("/auth/logout", loginCsrf, { method: "POST" });
      } catch {
        // A non-admin login has no useful admin session to retain.
      }
      setError(reason instanceof Error ? reason.message : "Không thể đăng nhập.");
    } finally {
      setBusy(false);
    }
  };

  const [passwordField, setPasswordField] = useState("");
  const logout = () => run(async () => {
    await request("/auth/logout", csrf, { method: "POST" });
    setAdmin(null);
    setCsrf("");
  });

  if (loading) return <div className="loading">Đang kiểm tra phiên quản trị…</div>;
  if (!admin) return <Login busy={busy} error={error} password={passwordField} setPassword={setPasswordField} onLogin={login} />;

  const sections = [
    ["dashboard", "Tổng quan", "▦"],
    ["users", "Người dùng", "♙"],
    ["ip", "Chính sách IP", "⌘"],
    ["sensitive", "Từ cần che", "◈"],
    ["audit", "Audit log", "≡"]
  ];

  return <div className="admin-shell">
    <aside className="sidebar">
      <a className="brand" href="/" aria-label="Trans Meet Admin"><span className="brand-icon">T</span><span>Trans Meet <small>ADMIN</small></span></a>
      <span className="nav-label">QUẢN TRỊ</span>
      <nav>{sections.map(([key, title, icon]) =>
        <button key={key} className={`nav-item${page === key ? " active" : ""}`} onClick={() => { setError(""); setPage(key); }}>
          <span aria-hidden="true">{icon}</span>{title}
        </button>)}</nav>
      <div className="sidebar-bottom">
        <div className="admin-profile"><span className="avatar">{admin.email.slice(0, 1).toUpperCase()}</span><div><strong>{admin.email}</strong><small>Quản trị viên</small></div></div>
        <button className="logout" onClick={() => void logout()} disabled={busy}>Đăng xuất</button>
      </div>
    </aside>
    <main className="main">
      <header className="topbar"><div><span className="eyebrow">TRANS MEET / ADMIN</span><h1>{sections.find(([key]) => key === page)?.[1]}</h1></div><span className="secure-pill"><i /> Phiên bảo mật</span></header>
      {error && <div role="alert" className="alert error">{error}</div>}
      {notice && <div role="status" className="alert success">{notice}</div>}
      {page === "dashboard" && <DashboardPage dashboard={dashboard} onRefresh={() => void run(() => refreshPage("dashboard"))} />}
      {page === "users" && <UsersPage
        users={users} query={query} setQuery={setQuery} busy={busy}
        onSearch={() => void run(() => refreshPage("users"))}
        onAction={(id, action, success) => void run(async () => {
          await request(`/admin/users/${encodeURIComponent(id)}/${action}`, csrf, { method: "POST" });
          await refreshPage("users");
        }, success)}
      />}
      {page === "ip" && <IpPage policies={policies} busy={busy}
        onCreate={(data) => void run(async () => {
          await request("/admin/ip-policies", csrf, { method: "POST", body: JSON.stringify(data) });
          await refreshPage("ip");
        }, "Đã lưu chính sách IP.")}
        onDelete={(id) => void run(async () => {
          await request(`/admin/ip-policies/${encodeURIComponent(id)}`, csrf, { method: "DELETE" });
          await refreshPage("ip");
        }, "Đã xóa chính sách IP.")}
      />}
      {page === "sensitive" && <SensitivePage terms={terms} busy={busy}
        onCreate={(term) => void run(async () => {
          await request("/admin/sensitive-terms", csrf, { method: "POST", body: JSON.stringify({ term }) });
          await refreshPage("sensitive");
        }, "Đã thêm từ cần che.")}
        onDelete={(id) => void run(async () => {
          await request(`/admin/sensitive-terms/${encodeURIComponent(id)}`, csrf, { method: "DELETE" });
          await refreshPage("sensitive");
        }, "Đã xóa từ cần che.")}
      />}
      {page === "audit" && <AuditPage events={events} />}
    </main>
  </div>;
}

function Login({ busy, error, password, setPassword, onLogin }: {
  busy: boolean; error: string; password: string; setPassword: (value: string) => void;
  onLogin: (email: string, password: string) => Promise<void>;
}) {
  const [email, setEmail] = useState("");
  return <main className="login-screen">
    <section className="login-card">
      <a className="brand login-brand" href="/"><span className="brand-icon">T</span><span>Trans Meet <small>ADMIN</small></span></a>
      <span className="eyebrow">KHU VỰC HẠN CHẾ</span><h1>Đăng nhập quản trị</h1>
      <p>Chỉ tài khoản có role ADMIN mới được truy cập. Không sử dụng mật khẩu mặc định.</p>
      {error && <div role="alert" className="alert error">{error}</div>}
      <form onSubmit={(event) => { event.preventDefault(); void onLogin(email, password); }}>
        <label>Email<input type="email" autoComplete="username" required value={email} onChange={(event) => setEmail(event.target.value)} /></label>
        <label>Mật khẩu<input type="password" autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} /></label>
        <button className="button primary full" disabled={busy}>{busy ? "Đang đăng nhập…" : "Đăng nhập"}</button>
      </form>
      <small className="login-foot">Cookie HttpOnly · CSRF · Kiểm tra quyền phía máy chủ</small>
    </section>
  </main>;
}

function DashboardPage({ dashboard, onRefresh }: { dashboard: Dashboard | null; onRefresh: () => void }) {
  return <section className="page-content">
    <div className="page-heading"><div><h2>Tình trạng hệ thống</h2><p>Chỉ số tổng hợp, không hiển thị nội dung riêng tư.</p></div><button className="button" onClick={onRefresh}>Làm mới</button></div>
    <div className="stats-grid">
      <Stat label="Tổng người dùng" value={dashboard?.users} />
      <Stat label="Tài khoản bị khóa" value={dashboard?.lockedUsers} />
      <Stat label="Phiên còn hiệu lực" value={dashboard?.activeSessions} />
      <Stat label="Sự kiện audit" value={dashboard?.auditEvents} />
    </div>
    <div className="privacy-note"><strong>Quyền riêng tư</strong><span>Trang quản trị không cung cấp mật khẩu, token, nội dung hội thoại, tài liệu hay lịch sử dịch của người dùng.</span></div>
  </section>;
}

function Stat({ label, value }: { label: string; value?: number }) {
  return <article className="stat-card"><span>{label}</span><strong>{value === undefined ? "—" : value.toLocaleString("vi-VN")}</strong></article>;
}

function UsersPage({ users, query, setQuery, busy, onSearch, onAction }: {
  users: User[]; query: string; setQuery: (value: string) => void; busy: boolean; onSearch: () => void;
  onAction: (id: string, action: string, success: string) => void;
}) {
  return <section className="page-content">
    <div className="page-heading"><div><h2>Tìm người dùng</h2><p>Tìm theo email. Kết quả chỉ gồm trạng thái tài khoản và ngày tạo.</p></div></div>
    <form className="search-form" onSubmit={(event) => { event.preventDefault(); onSearch(); }}>
      <input aria-label="Tìm email" placeholder="Nhập ít nhất 2 ký tự email" value={query} onChange={(event) => setQuery(event.target.value)} />
      <button className="button primary" disabled={busy || query.trim().length < 2}>Tìm kiếm</button>
    </form>
    <div className="table-wrap"><table><thead><tr><th>Email</th><th>Trạng thái</th><th>Xác minh</th><th>Role</th><th>Thao tác</th></tr></thead>
      <tbody>{users.length === 0 ? <tr><td className="empty" colSpan={5}>Chưa có kết quả tìm kiếm.</td></tr> : users.map((user) =>
        <tr key={user.id}>
          <td><strong>{user.email}</strong><small>Tạo {formatDate(user.createdAt)}</small></td>
          <td><span className={`status ${user.locked ? "locked" : "active"}`}>{user.locked ? "Đã khóa" : "Hoạt động"}</span></td>
          <td>{user.emailVerified ? "Đã xác minh" : "Chưa xác minh"}</td><td>{user.role}</td>
          <td><div className="row-actions">
            <button disabled={busy || user.role === "ADMIN"} className="table-action" onClick={() => onAction(user.id, user.locked ? "unlock" : "lock", user.locked ? "Đã mở khóa tài khoản." : "Đã khóa tài khoản và thu hồi phiên.")}>{user.locked ? "Mở khóa" : "Khóa"}</button>
            <button disabled={busy} className="table-action" onClick={() => {
              if (window.confirm(`Thu hồi các phiên đang hoạt động của ${user.email}?`)) {
                onAction(user.id, "revoke-sessions", "Đã thu hồi phiên đăng nhập.");
              }
            }}>Thu hồi phiên</button>
          </div></td>
        </tr>)}</tbody></table></div>
  </section>;
}

function IpPage({ policies, busy, onCreate, onDelete }: {
  policies: IpPolicy[]; busy: boolean;
  onCreate: (data: { policyType: string; cidr: string; reason: string; expiresAt: string | null }) => void;
  onDelete: (id: string) => void;
}) {
  const [policyType, setPolicyType] = useState<"ALLOW" | "BLOCK">("BLOCK");
  const [cidr, setCidr] = useState("");
  const [reason, setReason] = useState("");
  const [expires, setExpires] = useState("");
  return <section className="page-content">
    <div className="page-heading"><div><h2>Allowlist / Blocklist</h2><p>Block có ưu tiên cao hơn allow. Nếu có allowlist, IP khác danh sách sẽ bị chặn.</p></div></div>
    <form className="editor-form ip-form" onSubmit={(event) => {
      event.preventDefault();
      onCreate({ policyType, cidr, reason, expiresAt: expires ? new Date(expires).toISOString() : null });
      setCidr(""); setReason(""); setExpires("");
    }}>
      <label>Loại<select value={policyType} onChange={(event) => setPolicyType(event.target.value as "ALLOW" | "BLOCK")}><option value="BLOCK">Blocklist</option><option value="ALLOW">Allowlist</option></select></label>
      <label>IP hoặc CIDR<input required placeholder="203.0.113.8 hoặc 203.0.113.0/24" value={cidr} onChange={(event) => setCidr(event.target.value)} /></label>
      <label>Lý do<input required minLength={3} maxLength={500} placeholder="Lý do áp dụng chính sách" value={reason} onChange={(event) => setReason(event.target.value)} /></label>
      <label>Hết hạn (không bắt buộc)<input type="datetime-local" value={expires} onChange={(event) => setExpires(event.target.value)} /></label>
      <button className="button primary" disabled={busy}>Thêm chính sách</button>
    </form>
    <div className="table-wrap"><table><thead><tr><th>Loại</th><th>IP / CIDR</th><th>Lý do</th><th>Hết hạn</th><th></th></tr></thead>
      <tbody>{policies.length === 0 ? <tr><td className="empty" colSpan={5}>Chưa có chính sách IP.</td></tr> : policies.map((policy) => {
        const expired = policy.expiresAt !== null && Date.parse(policy.expiresAt) <= Date.now();
        return <tr key={policy.id} className={expired ? "expired-row" : ""}>
          <td><span className={`status ${policy.policyType === "ALLOW" ? "allow" : "locked"}`}>{policy.policyType}</span></td>
          <td><code>{policy.cidr}</code></td><td>{policy.reason}</td><td>{policy.expiresAt ? formatDate(policy.expiresAt) : "Không hết hạn"}{expired && <small>Đã hết hạn</small>}</td>
          <td><button className="table-action danger-text" disabled={busy} onClick={() => onDelete(policy.id)}>Xóa</button></td>
        </tr>;
      })}</tbody></table></div>
    <p className="footnote">Máy chủ chỉ tin X-Forwarded-For khi địa chỉ proxy trực tiếp nằm trong TRUSTED_PROXY_CIDRS.</p>
  </section>;
}

function SensitivePage({ terms, busy, onCreate, onDelete }: {
  terms: SensitiveTerm[]; busy: boolean; onCreate: (term: string) => void; onDelete: (id: string) => void;
}) {
  const [term, setTerm] = useState("");
  return <section className="page-content">
    <div className="page-heading"><div><h2>Từ / cụm từ cần che</h2><p>Thay bằng placeholder trước khi gửi nội dung tới translation provider. Glossary dịch thuật được quản lý riêng.</p></div></div>
    <form className="search-form term-form" onSubmit={(event) => { event.preventDefault(); onCreate(term); setTerm(""); }}>
      <input required maxLength={120} placeholder="Nhập từ hoặc cụm từ" value={term} onChange={(event) => setTerm(event.target.value)} />
      <button className="button primary" disabled={busy}>Thêm từ</button>
    </form>
    <div className="table-wrap"><table><thead><tr><th>Từ / cụm từ</th><th>Ngày thêm</th><th></th></tr></thead>
      <tbody>{terms.length === 0 ? <tr><td className="empty" colSpan={3}>Danh sách chưa có mục nào.</td></tr> : terms.map((entry) =>
        <tr key={entry.id}><td><strong>{entry.term}</strong></td><td>{formatDate(entry.createdAt)}</td><td><button disabled={busy} className="table-action danger-text" onClick={() => onDelete(entry.id)}>Xóa</button></td></tr>)}</tbody></table></div>
    <div className="privacy-note"><strong>Cách hoạt động</strong><span>So khớp không phân biệt hoa thường; nội dung gốc được khôi phục trong server sau khi dịch. Từ nhạy cảm không được ghi vào audit log.</span></div>
  </section>;
}

function AuditPage({ events }: { events: AuditEntry[] }) {
  return <section className="page-content">
    <div className="page-heading"><div><h2>Audit log</h2><p>100 sự kiện mới nhất. Nhật ký không chứa mật khẩu, token hoặc nội dung riêng tư.</p></div></div>
    <div className="table-wrap"><table><thead><tr><th>Thời gian</th><th>Hành động</th><th>Actor ID</th><th>Resource ID</th></tr></thead>
      <tbody>{events.length === 0 ? <tr><td className="empty" colSpan={4}>Chưa có sự kiện audit.</td></tr> : events.map((event) =>
        <tr key={event.id}><td>{formatDate(event.createdAt)}</td><td><code>{event.action}</code></td><td><code>{event.actorId || "—"}</code></td><td><code>{event.resourceId || "—"}</code></td></tr>)}</tbody></table></div>
  </section>;
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat("vi-VN", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}

createRoot(document.getElementById("root")!).render(<React.StrictMode><App /></React.StrictMode>);
