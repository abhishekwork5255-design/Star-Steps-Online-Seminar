import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  RefreshCw,
  Search,
  Users,
  UserCheck,
  Clock,
  XCircle,
} from "lucide-react";

const API_URL = import.meta.env.VITE_API_URL || "http://localhost:5001/api/v1";

type Registration = {
  _id: string;
  studentName: string;
  parentName?: string;
  phone: string;
  email: string;
  age?: number;
  grade?: string;
  seminarSlot: string;
  status: "registered" | "pending" | "cancelled";
  createdAt: string;
};

export default function AdminDashboard() {
  const [registrations, setRegistrations] = useState<Registration[]>([]);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const fetchRegistrations = async () => {
    setLoading(true);
    setError("");

    try {
      const response = await fetch(`${API_URL}/registrations`);
      const data = await response.json();

      if (!response.ok) throw new Error(data.message || "Unable to load registrations");
      setRegistrations(data.registrations || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchRegistrations();
  }, []);

  const filtered = useMemo(() => {
    const q = search.toLowerCase().trim();

    if (!q) return registrations;

    return registrations.filter((r) =>
      [r.studentName, r.parentName, r.phone, r.email, r.grade, r.seminarSlot]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(q))
    );
  }, [registrations, search]);

  const registered = registrations.filter((r) => r.status === "registered").length;
  const pending = registrations.filter((r) => r.status === "pending").length;
  const cancelled = registrations.filter((r) => r.status === "cancelled").length;

  return (
    <div className="admin-shell">
      <aside className="admin-sidebar">
        <div className="admin-logo">
          <img src="/logo.png" alt="Star Steps" />
        </div>

        <div className="admin-side-label">MANAGEMENT</div>
        <a className="admin-side-link active" href="/admin">
          <Users size={18} /> Registrations
        </a>

        <a className="admin-back-link" href="/">
          <ArrowLeft size={18} /> Back to website
        </a>
      </aside>

      <main className="admin-main">
        <div className="admin-topbar">
          <div>
            <span className="admin-eyebrow">STAR STEPS ADMIN</span>
            <h1>Registrations</h1>
            <p>Manage and review seminar registrations.</p>
          </div>

          <button className="admin-refresh" onClick={fetchRegistrations}>
            <RefreshCw size={16} /> Refresh
          </button>
        </div>

        <div className="admin-stats">
          <div className="admin-stat-card">
            <div className="admin-stat-icon total"><Users /></div>
            <div><span>Total registrations</span><strong>{registrations.length}</strong></div>
          </div>

          <div className="admin-stat-card">
            <div className="admin-stat-icon registered"><UserCheck /></div>
            <div><span>Registered</span><strong>{registered}</strong></div>
          </div>

          <div className="admin-stat-card">
            <div className="admin-stat-icon pending"><Clock /></div>
            <div><span>Pending</span><strong>{pending}</strong></div>
          </div>

          <div className="admin-stat-card">
            <div className="admin-stat-icon cancelled"><XCircle /></div>
            <div><span>Cancelled</span><strong>{cancelled}</strong></div>
          </div>
        </div>

        <section className="admin-table-card">
          <div className="admin-table-heading">
            <div>
              <h2>All students</h2>
              <p>{filtered.length} registration(s) found</p>
            </div>

            <div className="admin-search">
              <Search size={18} />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search name, phone, email..."
              />
            </div>
          </div>

          {error && <div className="admin-error">{error}</div>}

          {loading ? (
            <div className="admin-empty">Loading registrations...</div>
          ) : filtered.length === 0 ? (
            <div className="admin-empty">
              {search ? "No matching registrations found." : "No registrations yet."}
            </div>
          ) : (
            <div className="admin-table-wrap">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th>Student</th>
                    <th>Parent</th>
                    <th>Contact</th>
                    <th>Grade / Age</th>
                    <th>Seminar</th>
                    <th>Status</th>
                    <th>Date</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((r) => (
                    <tr key={r._id}>
                      <td>
                        <strong>{r.studentName}</strong>
                        <small>{r.email}</small>
                      </td>
                      <td>{r.parentName || "—"}</td>
                      <td>{r.phone}<small>{r.email}</small></td>
                      <td>{r.grade || "—"}{r.age ? ` / ${r.age} yrs` : ""}</td>
                      <td>{r.seminarSlot}</td>
                      <td>
                        <span className={`admin-status ${r.status}`}>
                          {r.status}
                        </span>
                      </td>
                      <td>{new Date(r.createdAt).toLocaleDateString()}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
