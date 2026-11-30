import { useState } from "react";
import {
  ArrowRight,
  CheckCircle2,
  Clock,
  GraduationCap,
  Lightbulb,
  Menu,
  Star,
  Users,
  X,
} from "lucide-react";
import "./App.css";
import AdminDashboard from "./AdminDashboard";

const API_URL = import.meta.env.VITE_API_URL || "http://localhost:5001/api/v1";

function App() {
  if (window.location.pathname === "/admin") return <AdminDashboard />;
  const [menuOpen, setMenuOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");
  const [form, setForm] = useState({
    studentName: "",
    parentName: "",
    phone: "",
    email: "",
    age: "",
    grade: "",
    seminarSlot: "Weekend Seminar",
  });

  const update = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    setForm({ ...form, [e.target.name]: e.target.value });
  };

  const submitRegistration = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setMessage("");

    try {
      const response = await fetch(`${API_URL}/registrations`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...form,
          age: form.age ? Number(form.age) : undefined,
        }),
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.message || "Registration failed");
      }

      setMessage("Registration successful! We'll contact you shortly.");
      setForm({
        studentName: "",
        parentName: "",
        phone: "",
        email: "",
        age: "",
        grade: "",
        seminarSlot: "Weekend Seminar",
      });
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "Something went wrong. Please try again."
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="site">
      <header className="header">
        <a href="#" className="brand">
          <img src="/logo.png" alt="Star Steps" className="brand-logo" />
        </a>

        <nav className={`nav ${menuOpen ? "nav-open" : ""}`}>
          <a href="#about" onClick={() => setMenuOpen(false)}>About</a>
          <a href="#benefits" onClick={() => setMenuOpen(false)}>Benefits</a>
          <a href="#seminar" onClick={() => setMenuOpen(false)}>Seminar</a>
          <a href="#faq" onClick={() => setMenuOpen(false)}>FAQs</a>
          <a href="#register" className="nav-cta" onClick={() => setMenuOpen(false)}>
            Register Now <ArrowRight size={16} />
          </a>
        </nav>

        <button className="menu-toggle" onClick={() => setMenuOpen(!menuOpen)} aria-label="Toggle menu">
          {menuOpen ? <X /> : <Menu />}
        </button>
      </header>

      <main>
        <section className="hero" id="about">
          <div className="hero-bg-shape shape-one" />
          <div className="hero-bg-shape shape-two" />

          <div className="hero-content">
            <div className="eyebrow"><span className="eyebrow-dot" /> STUDENT DEVELOPMENT SEMINAR</div>
            <h1>Your future doesn't <span>wait.</span> Start building it now.</h1>
            <p className="hero-description">
              Build communication skills, confidence, career clarity and the mindset
              to prepare for the opportunities ahead.
            </p>

            <div className="hero-actions">
              <a href="#register" className="primary-btn">
                Reserve Your Seat <ArrowRight size={18} />
              </a>
              <a href="#benefits" className="secondary-btn">Explore the seminar</a>
            </div>

            <div className="hero-trust">
              <div className="trust-avatars">
                <span>S</span><span>T</span><span>A</span><span>R</span>
              </div>
              <div>
                <strong>Designed for ambitious students</strong>
                <p>Skills for your next chapter</p>
              </div>
            </div>
          </div>

          <div className="hero-visual affiliations-hero">
            <div className="affiliations-card">
              <img
                src="/affiliations.png"
                alt="STAR-STEPS affiliations with Skill India, NSDC and Aerospace and Aviation Sector Skill Council"
                className="affiliations-image"
              />
            </div>
          </div>
        </section>

        <section className="stats-strip">
          <div className="stat"><span className="stat-icon orange"><Users /></span><div><strong>Interactive</strong><span>Learning experience</span></div></div>
          <div className="stat"><span className="stat-icon purple"><Lightbulb /></span><div><strong>Practical</strong><span>Skill development</span></div></div>
          <div className="stat"><span className="stat-icon green"><Star /></span><div><strong>Confidence</strong><span>Building activities</span></div></div>
          <div className="stat"><span className="stat-icon blue"><GraduationCap /></span><div><strong>Future ready</strong><span>Students & graduates</span></div></div>
        </section>

        <section className="section benefits-section" id="benefits">
          <div className="section-heading">
            <span className="section-tag">WHY THIS SEMINAR?</span>
            <h2>Skills that help you <span>stand out</span></h2>
            <p>Develop the confidence, communication and clarity to navigate your education, career choices and opportunities.</p>
          </div>

          <div className="benefits-grid">
            <article className="benefit-card">
              <div className="benefit-icon orange"><Users /></div>
              <h3>Communication & Expression</h3>
              <p>Express your ideas clearly, speak with confidence and communicate effectively in academic, personal and professional settings.</p>
              <span className="benefit-number">01</span>
            </article>
            <article className="benefit-card">
              <div className="benefit-icon purple"><Lightbulb /></div>
              <h3>Creative Thinking</h3>
              <p>Explore new ideas, think outside the box and discover different ways to solve problems.</p>
              <span className="benefit-number">02</span>
            </article>
            <article className="benefit-card">
              <div className="benefit-icon green"><Star /></div>
              <h3>Self Confidence</h3>
              <p>Build confidence in presenting, participating and sharing thoughts without hesitation.</p>
              <span className="benefit-number">03</span>
            </article>
          </div>
        </section>

        <section className="seminar-section" id="seminar">
          <div className="seminar-inner">
            <div className="seminar-content">
              <span className="section-tag light-tag">YOUR NEXT STEP</span>
              <h2>Build skills for <span>what's next.</span></h2>
              <p>Explore practical ways to develop communication, confidence, leadership and career clarity for your academic and professional journey.</p>
              <ul className="seminar-list">
                <li><CheckCircle2 /> Practical learning activities</li>
                <li><CheckCircle2 /> Confidence-building exercises</li>
                <li><CheckCircle2 /> Career & personal growth insights</li>
                <li><CheckCircle2 /> Interactive learning environment</li>
              </ul>
              <a href="#register" className="primary-btn white-btn">Book a free seat <ArrowRight /></a>
            </div>
            <div className="seminar-art">
              <div className="art-circle">
                <div className="art-book"><div className="book-page page-left" /><div className="book-page page-right" /></div>
                <div className="art-star star-1">✦</div>
                <div className="art-star star-2">✧</div>
                <div className="art-star star-3">✦</div>
                <div className="art-pencil">✎</div>
              </div>
              <div className="art-note"><Clock /> <span>Time well spent<br /><strong>Growing forward</strong></span></div>
            </div>
          </div>
        </section>

        <section className="section registration-section" id="register">
          <div className="registration-layout">
            <div className="registration-info">
              <span className="section-tag">TAKE THE FIRST STEP</span>
              <h2>Reserve your <span>spot today.</span></h2>
              <p>Register for the seminar and our team will share the details with you.</p>
              <div className="registration-points">
                <div><span className="check-circle"><CheckCircle2 /></span><div><strong>Simple registration</strong><p>Register in just a few steps.</p></div></div>
                <div><span className="check-circle"><CheckCircle2 /></span><div><strong>Confirmation & updates</strong><p>Receive seminar details after registration.</p></div></div>
                <div><span className="check-circle"><CheckCircle2 /></span><div><strong>Student-focused</strong><p>Stay informed about your seminar.</p></div></div>
              </div>
            </div>

            <div className="form-card">
              <div className="form-header">
                <div className="form-icon"><GraduationCap /></div>
                <div><h3>Reserve Your Spot</h3><p>Join our student development seminar</p></div>
              </div>

              <form onSubmit={submitRegistration}>
                <div className="form-row">
                  <div className="field">
                    <label>Full Name *</label>
                    <input name="studentName" value={form.studentName} onChange={update} placeholder="Enter your full name" required />
                  </div>

                </div>

                <div className="form-row">
                  <div className="field">
                    <label>Phone / WhatsApp *</label>
                    <input name="phone" value={form.phone} onChange={update} placeholder="Enter your mobile number" required inputMode="tel" pattern="[0-9+\-\s]{10,15}" />
                  </div>
                  <div className="field">
                    <label>Email Address *</label>
                    <input name="email" type="email" value={form.email} onChange={update} placeholder="Enter your email address" required />
                  </div>
                </div>

                <div className="form-row">
                  <div className="field">
                    <label>Your Age</label>
                    <input name="age" type="number" min="15" max="30" value={form.age} onChange={update} placeholder="Enter your age" />
                  </div>
                  <div className="field">
                    <label>Current Education Level *</label>
                    <select name="grade" value={form.grade} onChange={update} required>
                      <option value="">Select your education level</option>
                      <option>Class 10</option>
                      <option>Class 11</option>
                      <option>Class 12</option>
                      <option>Undergraduate (College)</option>
                      <option>Graduate</option>
                      <option>Postgraduate</option>
                      <option>Other</option>
                    </select>
                  </div>
                </div>

                <div className="field">
                  <label>Choose Seminar Format *</label>
                  <select name="seminarSlot" value={form.seminarSlot} onChange={update} required>
                    <option value="Weekend Seminar">Weekend Seminar</option>
                    <option value="Online Seminar">Online Seminar</option>
                    <option value="Upcoming Seminar">Upcoming Seminar</option>
                  </select>
                </div>

                <button className="submit-btn" type="submit" disabled={loading}>
                  {loading ? "Submitting..." : "Register for Seminar"}
                  {!loading && <ArrowRight />}
                </button>

                {message && (
                  <div className={`form-message ${message.toLowerCase().includes("successful") ? "success" : "error"}`}>
                    {message}
                  </div>
                )}
                <p className="form-disclaimer">By registering, you agree to be contacted regarding this seminar.</p>
              </form>
            </div>
          </div>
        </section>

        <section className="section faq-section" id="faq">
          <div className="section-heading">
            <span className="section-tag">HAVE QUESTIONS?</span>
            <h2>Frequently asked <span>questions</span></h2>
          </div>
          <div className="faq-list">
            <details><summary>Who can attend the seminar?</summary><p>The seminar is designed for students in Class 10 and above, college students and graduates who want to build confidence, communication and career-ready skills.</p></details>
            <details><summary>How do I register?</summary><p>Fill out the registration form on this page. Our team will contact you with further details.</p></details>
            <details><summary>Will I receive confirmation?</summary><p>After successful registration, our team will follow up with confirmation and seminar information.</p></details>
            <details><summary>Is this seminar online or offline?</summary><p>Our team will share the available format and relevant details after your registration.</p></details>
          </div>
        </section>

        <section className="final-cta">
          <div><span className="section-tag light-tag">LET THE JOURNEY BEGIN</span><h2>Every great journey starts with a step.</h2><p>Take the first step toward your future today.</p></div>
          <a href="#register" className="primary-btn white-btn">Register now <ArrowRight /></a>
        </section>
      </main>

      <footer className="footer">
        <a href="#" className="brand footer-brand">
  <img src="/logo.png" alt="Star Steps" className="brand-logo" />
</a>
        <p>Helping students build confidence, communication skills and clarity for their future.</p>
        <span className="copyright">© {new Date().getFullYear()} Star Steps. All rights reserved.</span>
      </footer>
    </div>
  );
}

export default App;
