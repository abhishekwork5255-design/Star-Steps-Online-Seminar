import { useState } from "react";
import {
  ArrowRight,
  CheckCircle2,
  GraduationCap,
  Lightbulb,
  Menu,
  Star,
  Users,
  X,
} from "lucide-react";
import PhoneInput from "react-phone-number-input";
import "react-phone-number-input/style.css";
import "./App.css";
import AdminDashboard from "./AdminDashboard";
import SeminarAccess from "./components/seminar/SeminarAccess";

interface PaymentConfirmation {
  registrationId: string;
  studentId: string;
  studentName: string;
  email: string;
  phone: string;
  seminarSlot: string;
  amount: number;
  currency: string;
  paymentId: string;
  status: string;
}

interface PaymentOrder {
  success: true;
  orderId: string;
  amount: number;
  currency: string;
  keyId: string;
}

interface ResumePaymentOrder extends PaymentOrder {
  student: {
    name: string;
    email: string;
    phone: string;
  };
}

interface RazorpayPaymentResponse {
  razorpay_payment_id: string;
  razorpay_order_id: string;
  razorpay_signature: string;
}

interface RazorpayFailureResponse {
  error?: {
    code?: string;
    description?: string;
    source?: string;
    step?: string;
    reason?: string;
    metadata?: {
      order_id?: string;
      payment_id?: string;
    };
  };
}

interface RazorpayOptions {
  key: string;
  amount: number;
  currency: string;
  name: string;
  description: string;
  order_id: string;
  prefill: {
    name: string;
    email: string;
    contact: string;
  };
  theme: { color: string };
  handler: (response: RazorpayPaymentResponse) => void | Promise<void>;
  modal: { ondismiss: () => void };
}

interface RazorpayInstance {
  on: (
    event: "payment.failed",
    handler: (response: RazorpayFailureResponse) => void
  ) => void;
  open: () => void;
}

interface RazorpayConstructor {
  new (options: RazorpayOptions): RazorpayInstance;
}

declare global {
  interface Window {
    Razorpay?: RazorpayConstructor;
  }
}

const API_URL = import.meta.env.VITE_API_URL || "https://star-steps-online-seminar.onrender.com/api/v1";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function responseMessage(value: unknown, fallback: string): string {
  return isRecord(value) && isNonEmptyString(value.message)
    ? value.message
    : fallback;
}

async function readJson(response: Response): Promise<unknown> {
  try {
    const data: unknown = await response.json();
    return data;
  } catch {
    return null;
  }
}

function isPaymentOrder(value: unknown): value is PaymentOrder {
  return (
    isRecord(value) &&
    value.success === true &&
    isNonEmptyString(value.orderId) &&
    typeof value.amount === "number" &&
    Number.isFinite(value.amount) &&
    isNonEmptyString(value.currency) &&
    isNonEmptyString(value.keyId)
  );
}

function isResumePaymentOrder(value: unknown): value is ResumePaymentOrder {
  if (!isRecord(value)) return false;
  const student = value.student;

  return (
    isPaymentOrder(value) &&
    isRecord(student) &&
    typeof student.name === "string" &&
    typeof student.email === "string" &&
    typeof student.phone === "string"
  );
}

function isPaymentConfirmation(value: unknown): value is PaymentConfirmation {
  return (
    isRecord(value) &&
    isNonEmptyString(value.registrationId) &&
    typeof value.studentId === "string" &&
    typeof value.studentName === "string" &&
    typeof value.email === "string" &&
    typeof value.phone === "string" &&
    typeof value.seminarSlot === "string" &&
    typeof value.amount === "number" &&
    Number.isFinite(value.amount) &&
    isNonEmptyString(value.currency) &&
    isNonEmptyString(value.paymentId) &&
    isNonEmptyString(value.status)
  );
}

function isPaymentVerificationResponse(
  value: unknown
): value is { success: true; confirmation: PaymentConfirmation } {
  return (
    isRecord(value) &&
    value.success === true &&
    isPaymentConfirmation(value.confirmation)
  );
}

interface RegistrationResponse {
  success: true;
  registration: { _id?: string; id?: string };
}

function isRegistrationResponse(value: unknown): value is RegistrationResponse {
  if (!isRecord(value) || value.success !== true || !isRecord(value.registration)) {
    return false;
  }

  return (
    isNonEmptyString(value.registration._id) ||
    isNonEmptyString(value.registration.id)
  );
}

function isRazorpayPaymentResponse(
  value: unknown
): value is RazorpayPaymentResponse {
  return (
    isRecord(value) &&
    isNonEmptyString(value.razorpay_payment_id) &&
    isNonEmptyString(value.razorpay_order_id) &&
    isNonEmptyString(value.razorpay_signature)
  );
}

const SEMINAR_DETAILS = {
  courseName: "Airline Customer Care Executive / Ground Staff",
  shortName: "Airline & Airport Careers",
  introduction:
    "Discover how the airline and airport industry works, understand the responsibilities of ground staff, and explore the skills needed to build a career in passenger services.",
  learn: [
    {
      title: "Airport & Airline Industry",
      description: "Understand airport operations, airline departments and the different career opportunities available in the aviation sector."
    },
    {
      title: "Passenger Handling",
      description: "Get introduced to passenger assistance, check-in procedures, boarding support and the passenger journey at an airport."
    },
    {
      title: "Customer Service Skills",
      description: "Learn the importance of professional communication, handling passenger queries and creating a positive customer experience."
    },
    {
      title: "Professional Grooming",
      description: "Understand workplace etiquette, presentation, confidence and the professional standards expected in customer-facing roles."
    },
    {
      title: "Communication & Teamwork",
      description: "Explore how clear communication, coordination and teamwork support smooth airport operations."
    },
    {
      title: "Career & Interview Readiness",
      description: "Understand the skills employers look for and learn how to prepare for aviation-related interviews."
    }
  ],
  benefits: [
    {
      title: "Explore a Career Path",
      description: "Understand the role of airline customer care executives and airport ground staff before choosing your next step."
    },
    {
      title: "Know the Skills Required",
      description: "Discover why communication, confidence, customer service and professional presentation matter in aviation."
    },
    {
      title: "Learn Through Real Situations",
      description: "Get familiar with common passenger-service situations and how airport professionals respond to them."
    },
    {
      title: "Get Career Clarity",
      description: "Understand the nature of airport roles, workplace expectations and the preparation involved."
    }
  ],
  agenda: [
    "Introduction to the airline and airport industry",
    "Understanding Airline Customer Care Executive and Ground Staff roles",
    "Passenger handling, check-in and boarding overview",
    "Customer service and professional communication",
    "Grooming, confidence and workplace etiquette",
    "Career guidance and interview preparation",
    "Questions, discussion and next steps"
  ]
};



function MessageCircleIcon() { return <Users />; }


function PaymentSuccessPage() {
  const [confirmation] = useState<PaymentConfirmation | null>(() => {
    try {
      const stored: unknown = JSON.parse(
        sessionStorage.getItem("starsteps_payment_confirmation") || "null"
      );
      return isPaymentConfirmation(stored) ? stored : null;
    } catch {
      return null;
    }
  });

  if (!confirmation) {
    return (
      <div className="payment-success-empty">
        <h2>Confirmation not available</h2>
        <p>Please check your payment confirmation email or contact support.</p>
        <a href="/">Back to Website</a>
      </div>
    );
  }

  return (
    <main className="payment-success-page">
      <div className="payment-confirmation-card">
        <div className="confirmation-top">
          <div className="confirmation-brand">
            <span className="confirmation-brand-mark">S</span>
            <div><strong>STAR-STEPS</strong><small>SEMINAR REGISTRATION</small></div>
          </div>
          <span className="confirmation-paid"><CheckCircle2 size={16} /> PAYMENT SUCCESSFUL</span>
        </div>

        <div className="confirmation-welcome">
          <div className="confirmation-check"><CheckCircle2 size={30} /></div>
          <h2>You're officially registered!</h2>
          <p>Your seminar seat has been confirmed. We look forward to seeing you.</p>
        </div>

        <div className="confirmation-course">
          <span>YOUR SEMINAR</span>
          <h3>{SEMINAR_DETAILS.courseName}</h3>
          <p>{confirmation.seminarSlot}</p>
        </div>

        <div className="confirmation-details">
          <div><span>STUDENT NAME</span><strong>{confirmation.studentName}</strong></div>
          <div><span>STUDENT ID</span><strong>{confirmation.studentId || "Not assigned"}</strong></div>
          <div><span>EMAIL ADDRESS</span><strong>{confirmation.email}</strong></div>
          <div><span>REGISTRATION ID</span><strong>{confirmation.registrationId}</strong></div>
          <div><span>PAYMENT ID</span><strong className="confirmation-reference">{confirmation.paymentId}</strong></div>
          <div><span>PAYMENT STATUS</span><strong className="confirmation-status">Paid · Confirmed</strong></div>
          <div>
            <span>AMOUNT PAID</span>
            <strong className="confirmation-amount">
              {new Intl.NumberFormat("en-IN", {
                style: "currency",
                currency: confirmation.currency || "INR",
                maximumFractionDigits: 2
              }).format(confirmation.amount)}
            </strong>
          </div>
        </div>

        <div className="confirmation-email-note">
          <CheckCircle2 size={18} />
          <p>Your payment confirmation is recorded for <strong>{confirmation.email}</strong>. Receipt delivery is handled separately; please check your inbox or contact support if you need help.</p>
        </div>

        <div className="confirmation-actions">
          <button type="button" onClick={() => window.print()} className="confirmation-print-btn">Print / Save Confirmation</button>
          <a href="/" className="confirmation-home-btn">Back to Website</a>
        </div>
      </div>
    </main>
  );
}


function PaymentResumePage() {
  const token = window.location.pathname.split("/")[2] || "";
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState(
    "Continue securely to complete your seminar registration payment."
  );
  const [orderData, setOrderData] = useState<ResumePaymentOrder | null>(null);

  const startResumePayment = async () => {
    if (!/^[a-f0-9]{64}$/i.test(token)) {
      setMessage("This payment link is invalid. Please contact Star Steps for assistance.");
      return;
    }

    setLoading(true);
    setMessage("Preparing your secure payment...");

    try {
      let currentOrder = orderData;

      if (!currentOrder) {
        const loaded = await new Promise<boolean>((resolve) => {
          if (window.Razorpay) {
            resolve(true);
            return;
          }

          const script = document.createElement("script");
          script.src = "https://checkout.razorpay.com/v1/checkout.js";
          script.onload = () => resolve(Boolean(window.Razorpay));
          script.onerror = () => resolve(false);
          document.body.appendChild(script);
        });

        if (!loaded) {
          throw new Error("Unable to load payment checkout. Please try again.");
        }

        const response = await fetch(
          `${API_URL}/payments/resume/${encodeURIComponent(token)}/create-order`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
          }
        );

        const data = await readJson(response);

        if (!response.ok) {
          throw new Error(responseMessage(data, "Unable to resume payment."));
        }

        if (!isResumePaymentOrder(data)) {
          throw new Error("The payment service returned an invalid order.");
        }

        currentOrder = data;
        setOrderData(data);
      } else {
        if (!window.Razorpay) {
          const loaded = await new Promise<boolean>((resolve) => {
            const script = document.createElement("script");
            script.src = "https://checkout.razorpay.com/v1/checkout.js";
            script.onload = () => resolve(Boolean(window.Razorpay));
            script.onerror = () => resolve(false);
            document.body.appendChild(script);
          });

          if (!loaded) {
            throw new Error("Unable to load payment checkout. Please try again.");
          }
        }
      }

      const RazorpayCheckout = window.Razorpay;
      if (!RazorpayCheckout) {
        throw new Error("Unable to load payment checkout. Please try again.");
      }

      const options: RazorpayOptions = {
        key: currentOrder.keyId,
        amount: currentOrder.amount,
        currency: currentOrder.currency,
        name: "STAR STEPS",
        description: "Student Development Seminar Registration",
        order_id: currentOrder.orderId,
        prefill: {
          name: currentOrder.student?.name || "",
          email: currentOrder.student?.email || "",
          contact: currentOrder.student?.phone || "",
        },
        theme: { color: "#1677d2" },
        handler: async (paymentResponse) => {
          if (!isRazorpayPaymentResponse(paymentResponse)) {
            setMessage("The payment service returned an invalid payment response.");
            return;
          }

          setLoading(true);
          setMessage("Verifying your payment...");

          try {
            const verifyResponse = await fetch(`${API_URL}/payments/verify`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(paymentResponse),
            });

            const verifyData = await readJson(verifyResponse);

            if (!verifyResponse.ok) {
              throw new Error(
                responseMessage(verifyData, "Payment verification failed.")
              );
            }

            if (!isPaymentVerificationResponse(verifyData)) {
              throw new Error(
                "Payment was verified, but confirmation details could not be loaded. Please contact support."
              );
            }

            sessionStorage.setItem(
              "starsteps_payment_confirmation",
              JSON.stringify(verifyData.confirmation)
            );

            window.location.href = "/payment-success";
          } catch (error) {
            setMessage(
              error instanceof Error
                ? error.message
                : "Payment verification could not be completed. Please contact support."
            );
          } finally {
            setLoading(false);
          }
        },
        modal: {
          ondismiss: () => {
            setMessage("Checkout closed. You can continue using the button below.");
            setLoading(false);
          },
        },
      };
      const checkout = new RazorpayCheckout(options);

      checkout.on("payment.failed", (response) => {
        setMessage(
          response?.error?.description ||
            "Payment failed. Please try again."
        );
      });

      checkout.open();
      setMessage("Complete your payment in the secure Razorpay checkout.");
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "Unable to resume payment. Please contact Star Steps."
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <main
      style={{
        minHeight: "100vh",
        display: "grid",
        placeItems: "center",
        padding: "24px",
        background: "#f5f7fb",
      }}
    >
      <section
        style={{
          width: "100%",
          maxWidth: "480px",
          padding: "36px",
          borderRadius: "18px",
          background: "#fff",
          boxShadow: "0 12px 40px rgba(20, 35, 60, 0.09)",
          textAlign: "center",
        }}
      >
        <div style={{ fontSize: "13px", fontWeight: 700, letterSpacing: "2px", color: "#1677d2" }}>
          STAR STEPS
        </div>
        <h1 style={{ margin: "18px 0 10px", fontSize: "26px", color: "#172033" }}>
          Complete Your Payment
        </h1>
        <p style={{ color: "#64748b", lineHeight: 1.7 }}>{message}</p>

        <button
          type="button"
          onClick={startResumePayment}
          disabled={loading}
          style={{
            width: "100%",
            marginTop: "22px",
            padding: "15px 20px",
            border: 0,
            borderRadius: "10px",
            background: loading ? "#94a3b8" : "#1677d2",
            color: "#fff",
            fontSize: "16px",
            fontWeight: 700,
            cursor: loading ? "not-allowed" : "pointer",
          }}
        >
          {loading ? "Please wait..." : orderData ? "Reopen Secure Checkout" : "Pay Now"}
        </button>

        <a href="/" style={{ display: "inline-block", marginTop: "20px", color: "#64748b" }}>
          Back to Star Steps
        </a>
      </section>
    </main>
  );
}

function HomePage() {
  const [menuOpen, setMenuOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");
  const [pendingRegistrationId, setPendingRegistrationId] = useState<string | null>(null);
  const [paymentLoading, setPaymentLoading] = useState(false);
  const [form, setForm] = useState({
    studentName: "",
    parentName: "",
    phone: "",
    email: "",
    age: "",
    grade: "",
    seminarName: "Airline Customer Care Executive / Ground Staff Seminar",
    seminarDate: "",
    seminarTime: "",
    seminarSlot: "Weekend Seminar",
  });

  const update = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    setForm({ ...form, [e.target.name]: e.target.value });
  };

  const loadRazorpayScript = (): Promise<boolean> => {
    return new Promise((resolve) => {
      if (window.Razorpay) {
        resolve(true);
        return;
      }

      const script = document.createElement("script");
      script.src = "https://checkout.razorpay.com/v1/checkout.js";
      script.onload = () => resolve(Boolean(window.Razorpay));
      script.onerror = () => resolve(false);
      document.body.appendChild(script);
    });
  };

  const startPayment = async (registrationId: string) => {
    setPaymentLoading(true);
    setMessage("");

    try {
      const loaded = await loadRazorpayScript();

      if (!loaded) {
        throw new Error("Unable to load payment checkout. Please try again.");
      }

      const orderResponse = await fetch(`${API_URL}/payments/create-order`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ registrationId }),
      });

      const orderData = await readJson(orderResponse);

      if (!orderResponse.ok) {
        throw new Error(
          responseMessage(orderData, "Unable to create payment order")
        );
      }

      if (!isPaymentOrder(orderData)) {
        throw new Error("The payment service returned an invalid order.");
      }

      const options: RazorpayOptions = {
        key: orderData.keyId,
        amount: orderData.amount,
        currency: orderData.currency,
        name: "STAR STEPS",
        description: "Student Development Seminar Registration",
        order_id: orderData.orderId,
        prefill: {
          name: form.studentName,
          email: form.email,
          contact: form.phone,
        },
        theme: { color: "#1677d2" },
        handler: async (response) => {
          if (!isRazorpayPaymentResponse(response)) {
            setMessage("The payment service returned an invalid payment response.");
            return;
          }

          try {
            const verifyResponse = await fetch(`${API_URL}/payments/verify`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(response),
            });

            const verifyData = await readJson(verifyResponse);

            if (!verifyResponse.ok) {
              throw new Error(
                responseMessage(verifyData, "Payment verification failed")
              );
            }

            if (!isPaymentVerificationResponse(verifyData)) {
              throw new Error("Payment verified, but confirmation details could not be loaded. Please contact support.");
            }

            sessionStorage.setItem("starsteps_payment_confirmation", JSON.stringify(verifyData.confirmation));
            window.location.href = "/payment-success";
            setMessage("");
            setPendingRegistrationId(null);
          } catch (verificationError) {
            setMessage(
              verificationError instanceof Error
                ? verificationError.message
                : "Payment verification could not be completed. Please contact us."
            );
          }
        },
        modal: {
          ondismiss: () => {
            setMessage("Registration saved. You can complete your payment using Pay Now.");
          },
        },
      };

      const RazorpayCheckout = window.Razorpay;
      if (!RazorpayCheckout) {
        throw new Error("Unable to load payment checkout. Please try again.");
      }
      const checkout = new RazorpayCheckout(options);

      checkout.on("payment.failed", (response) => {
        setMessage(
          response?.error?.description ||
            "Payment failed. You can try again using Pay Now."
        );
      });

      checkout.open();
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "Unable to start payment. Please try again."
      );
    } finally {
      setPaymentLoading(false);
    }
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

      const data = await readJson(response);

      if (!response.ok) {
        throw new Error(responseMessage(data, "Registration failed"));
      }

      if (!isRegistrationResponse(data)) {
        throw new Error("Registration was successful, but its ID was not returned.");
      }

      const registrationId =
        data.registration._id || data.registration.id;
      if (!registrationId) {
        throw new Error("Registration was successful, but its ID was not returned.");
      }

      setPendingRegistrationId(registrationId);
      setMessage("Registration successful! Please complete your payment.");

      setForm({
        studentName: "",
        parentName: "",
        phone: "",
        email: "",
        age: "",
        grade: "",
        seminarName: "Airline Customer Care Executive / Ground Staff Seminar",
        seminarDate: "",
        seminarTime: "",
        seminarSlot: "Weekend Seminar",
      });

      await startPayment(registrationId);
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
          <a href="#about" onClick={() => setMenuOpen(false)}>Home</a>
          <a href="#our-story" onClick={() => setMenuOpen(false)}>Our Story</a>
          <a href="#founders" onClick={() => setMenuOpen(false)}>Founders</a>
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
            <h1>Your aviation career <span>starts here.</span></h1>
            <p className="hero-description">
              Build communication skills, confidence, career clarity and the mindset
              to prepare for the opportunities ahead.
            </p>

            <div className="hero-actions">
              <a href="#register" className="primary-btn">
                Register for Seminar <ArrowRight size={18} />
              </a>
              <a href="#course-details" className="secondary-btn">Explore the course</a>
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
        <section className="section course-overview-section" id="course-details">
          <div className="course-overview-layout">
            <div className="course-overview-copy">
              <span className="section-tag">YOUR AVIATION CAREER INTRODUCTION</span>
              <h2>Explore the role of an <span>Airline Customer Care Executive / Ground Staff.</span></h2>
              <p>{SEMINAR_DETAILS.introduction}</p>
              <p>
                This seminar is designed to introduce students and aspiring professionals
                to the world of airport customer service, passenger assistance and ground operations.
              </p>
              <a href="#register" className="primary-btn">
                Register for the Seminar <ArrowRight size={18} />
              </a>
            </div>

            <div className="course-highlight-card">
              <span className="course-highlight-icon"><GraduationCap size={30} /></span>
              <span className="course-highlight-label">SEMINAR FOCUS</span>
              <h3>{SEMINAR_DETAILS.courseName}</h3>
              <p>Understand the role, discover the skills and explore your next career step.</p>
              <div className="course-highlight-bottom">
                <span><CheckCircle2 size={17} /> Industry introduction</span>
                <span><CheckCircle2 size={17} /> Role awareness</span>
                <span><CheckCircle2 size={17} /> Career guidance</span>
              </div>
            </div>
          </div>
        </section>


        <section className="our-story-section" id="our-story">
          <div className="our-story-inner">
            <div className="our-story-heading">
              <span className="section-tag">ABOUT STAR-STEPS</span>
              <h2>Every journey begins with <span>the right direction.</span></h2>
              <p>
                Helping students discover their potential, build confidence
                and take informed steps towards their future careers.
              </p>
            </div>

            <div className="our-story-content">
              <div className="our-story-highlight">
                <span className="story-label">OUR BELIEF</span>
                <h3>Every student deserves an opportunity to move forward.</h3>
                <div className="story-pills">
                  <span>Career awareness</span>
                  <span>Confidence</span>
                  <span>Practical guidance</span>
                </div>
              </div>

              <div className="our-story-copy">
                <span className="story-copy-label">WHO WE ARE</span>
                <h3>Building clarity. Creating possibilities.</h3>
                <p>
                  STAR-STEPS is focused on helping students discover their
                  potential, build confidence and understand the opportunities
                  available for their future careers.
                </p>
                <p>
                  Through student development seminars, career awareness and
                  practical guidance, we aim to help students take informed
                  steps towards their goals.
                </p>
                <a href="#founders" className="story-link">
                  Meet the people behind Star-Steps <ArrowRight size={17} />
                </a>
              </div>
            </div>
          </div>
        </section>

        <section className="founders-section" id="founders">
          <div className="founders-inner">
            <div className="section-heading founders-heading">
              <span className="section-tag">THE PEOPLE BEHIND STAR-STEPS</span>
              <h2>Meet the <span>founders.</span></h2>
              <p>
                The people behind the vision and journey of STAR-STEPS.
              </p>
            </div>

            <div className="founders-grid">
              <article className="founder-card">
                <div className="founder-photo-wrap">
                  <img
                    src="/images/about/founders/meenakshi-mathur.jpg"
                    alt="Meenakshi Mathur"
                    className="founder-photo"
                    loading="lazy"
                  />
                </div>
                <div className="founder-info">
                  <span className="founder-role">FOUNDER</span>
                  <h3>Meenakshi Mathur</h3>
                  <p>Working towards creating meaningful learning opportunities and helping students move forward with confidence.</p>
                </div>
              </article>

              <article className="founder-card">
                <div className="founder-photo-wrap">
                  <img
                    src="/images/about/founders/rohit-sharma.jpg"
                    alt="Rohit Sharma"
                    className="founder-photo"
                    loading="lazy"
                  />
                </div>
                <div className="founder-info">
                  <span className="founder-role">FOUNDER</span>
                  <h3>Rohit Sharma</h3>
                  <p>Working towards creating meaningful learning opportunities and helping students move forward with confidence.</p>
                </div>
              </article>
            </div>
          </div>
        </section>

        <section className="section benefits-section airline-learn-section" id="benefits">
          <div className="section-heading">
            <span className="section-tag">WHAT WILL YOU EXPLORE?</span>
            <h2>Get introduced to the world of <span>airport operations.</span></h2>
            <p>
              Explore the key responsibilities and professional skills connected
              with airline customer care and airport ground staff roles.
            </p>
          </div>

          <div className="benefits-grid airline-learn-grid">
            {SEMINAR_DETAILS.learn.map((item, index) => (
              <article className="benefit-card airline-topic-card" key={item.title}>
                <div className={`benefit-icon ${["orange", "purple", "green", "blue"][index % 4]}`}>
                  {index === 0 ? <GraduationCap /> : index === 1 ? <Users /> : index === 2 ? <MessageCircleIcon /> : index === 3 ? <Star /> : index === 4 ? <Lightbulb /> : <CheckCircle2 />}
                </div>
                <h3>{item.title}</h3>
                <p>{item.description}</p>
              </article>
            ))}
          </div>

          <div className="inline-register-cta">
            <div>
              <strong>Curious about a career in aviation?</strong>
              <p>Take the first step. Register for the seminar and explore the opportunities.</p>
            </div>
            <a href="#register" className="primary-btn">
              Reserve My Seat <ArrowRight size={18} />
            </a>
          </div>
        </section>

        <section className="section seminar-benefits-section" id="seminar-benefits">
          <div className="section-heading">
            <span className="section-tag">WHY ATTEND THIS SEMINAR?</span>
            <h2>Make your next career decision with <span>more clarity.</span></h2>
            <p>
              A focused introduction to the aviation workplace and the skills
              that matter in passenger-facing airport roles.
            </p>
          </div>

          <div className="seminar-benefits-grid">
            {SEMINAR_DETAILS.benefits.map((item, index) => (
              <article className="seminar-benefit-card" key={item.title}>
                <span className="seminar-benefit-count">{String(index + 1).padStart(2, "0")}</span>
                <h3>{item.title}</h3>
                <p>{item.description}</p>
              </article>
            ))}
          </div>

          <div className="inline-register-cta">
            <div>
              <strong>Want to know whether aviation is the right path for you?</strong>
              <p>Join the seminar to understand the roles, skills and career expectations.</p>
            </div>
            <a href="#register" className="primary-btn">
              Register Now <ArrowRight size={18} />
            </a>
          </div>
        </section>

        <section className="seminar-section airline-agenda-section" id="seminar">
          <div className="seminar-inner">
            <div className="seminar-content">
              <span className="section-tag light-tag">INSIDE THE SEMINAR</span>
              <h2>What will we <span>cover?</span></h2>
              <p>
                Get a guided introduction to airline customer care and airport
                ground staff responsibilities, from passenger assistance to
                professional readiness.
              </p>
              <ul className="seminar-list">
                {SEMINAR_DETAILS.agenda.map((topic) => (
                  <li key={topic}><CheckCircle2 /> {topic}</li>
                ))}
              </ul>
              <a href="#register" className="primary-btn white-btn">
                Book Your Seminar Seat <ArrowRight />
              </a>
            </div>

            <div className="airline-agenda-card">
              <span className="airline-agenda-icon"><Users size={30} /></span>
              <span className="airline-agenda-kicker">LEARN • EXPLORE • ASK</span>
              <h3>A clearer view of your future in aviation.</h3>
              <p>
                Understand the industry, get familiar with the role and ask
                questions to help you plan your next step.
              </p>
              <a href="#register">I want to attend <ArrowRight size={16} /></a>
            </div>
          </div>
        </section>

        <section className="section registration-section" id="register">
          <div className="registration-layout">
            <div className="registration-info">
              <span className="section-tag">TAKE THE FIRST STEP</span>
              <h2>Register for the <span>aviation seminar.</span></h2>
              <p>Interested in Airline Customer Care Executive / Ground Staff roles? Complete the form to register your interest in the seminar.</p>
              <div className="registration-points">
                <div><span className="check-circle"><CheckCircle2 /></span><div><strong>Simple registration</strong><p>Register in just a few steps.</p></div></div>
                <div><span className="check-circle"><CheckCircle2 /></span><div><strong>Confirmation & updates</strong><p>Receive seminar details after registration.</p></div></div>
                <div><span className="check-circle"><CheckCircle2 /></span><div><strong>Student-focused</strong><p>Stay informed about your seminar.</p></div></div>
              </div>
            </div>

            <div className="form-card">
              <div className="form-header">
                <div className="form-icon"><GraduationCap /></div>
                <div><h3>Reserve Your Spot</h3><p>Airline Customer Care Executive / Ground Staff Seminar</p></div>
              </div>

              <form onSubmit={submitRegistration}>
                <div className="form-row">
                  <div className="field">
                    <label>Full Name *</label>
                    <input name="studentName" value={form.studentName} onChange={update} placeholder="Enter your full name" required />
                  </div>

                </div>

                <div className="form-row">
                  <div className="field phone-field">
  <label>Phone / WhatsApp *</label>

  <PhoneInput
    international
    countryCallingCodeEditable={false}
    defaultCountry="IN"
    value={form.phone || undefined}
    onChange={(value) =>
      setForm((prev) => ({ ...prev, phone: value || "" }))
    }
    placeholder="Enter your mobile number"
    className="starsteps-phone-input"
  />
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
                  <label>Seminar Name *</label>
                  <input name="seminarName" value={form.seminarName} onChange={update} required />
                </div>

                <div className="form-row">
                  <div className="field">
                    <label>Seminar Date *</label>
                    <input type="date" name="seminarDate" value={form.seminarDate} onChange={update} min={new Date().toISOString().split("T")[0]} required />
                  </div>
                  <div className="field">
                    <label>Seminar Time *</label>
                    <input type="time" name="seminarTime" value={form.seminarTime} onChange={update} required />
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

                {pendingRegistrationId ? (
                  <button
                    className="submit-btn"
                    type="button"
                    disabled={paymentLoading}
                    onClick={() => startPayment(pendingRegistrationId)}
                  >
                    {paymentLoading ? "Opening Payment..." : "Pay Now"}
                    {!paymentLoading && <ArrowRight />}
                  </button>
                ) : (
                  <button className="submit-btn" type="submit" disabled={loading}>
                    {loading ? "Submitting..." : "Register & Pay"}
                    {!loading && <ArrowRight />}
                  </button>
                )}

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
        <div className="footer-main">
          <div className="footer-logo-column">
            <a href="#" className="footer-logo-circle">
              <img src="/logo.png" alt="Star Steps" className="footer-logo-image" />
            </a>
          </div>

          <div className="footer-links-column">
            <h3>IMPORTANT LINKS</h3>
            <a href="#course-details">Courses</a>
            <a href="#register">Contact</a>
            <a href="/privacy-policy">Privacy Policy</a>
          </div>

          <div className="footer-contact-column">
            <h3>GET IN TOUCH</h3>
            <p className="footer-address"><strong>Gwalior-</strong> 3rd Floor, 13-C, Kailash Vihar, City Center,<br /> Gwalior – 474011, MP, India</p>

            <div className="footer-contact-details">
              <div>
                <strong>Contact:</strong>
                <a href="tel:+917974641197">+91 7974641197</a>
                <a href="tel:+918871796227">+91 8871796227</a>
              </div>
              <div>
                <strong>Email:</strong>
                <a href="mailto:starsteps.in@gmail.com">starsteps.in@gmail.com</a>
              </div>
            </div>
          </div>
        </div>

        <div className="footer-bottom">
          <a className="footer-whatsapp" href="https://wa.me/917974641197" target="_blank" rel="noopener noreferrer">
            <span className="footer-whatsapp-icon">◉</span>
            <span className="footer-whatsapp-text">Chat with us</span>
          </a>

          <p className="footer-copyright">© {new Date().getFullYear()} Starsteps™ | All Rights Reserved.</p>

          <div className="footer-socials">
            <a href="https://www.youtube.com/" target="_blank" rel="noopener noreferrer" aria-label="YouTube">YT</a>
            <a href="https://www.instagram.com/" target="_blank" rel="noopener noreferrer" aria-label="Instagram">IG</a>
            <a href="https://www.facebook.com/" target="_blank" rel="noopener noreferrer" aria-label="Facebook">f</a>
            <a href="https://www.linkedin.com/" target="_blank" rel="noopener noreferrer" aria-label="LinkedIn">in</a>
          </div>
        </div>
      </footer>
    </div>
  );
}

function App() {
  const path = window.location.pathname;
  if (path === "/seminar/access") return <SeminarAccess />;
  if (path === "/admin") return <AdminDashboard />;
  if (path === "/payment-success") return <PaymentSuccessPage />;
  if (/^\/pay\/[^/]+\/?$/.test(path)) return <PaymentResumePage />;
  return <HomePage />;
}

export default App;
