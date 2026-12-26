import { useState } from "react";
import { CheckCircle2 } from "lucide-react";
import { isPaymentConfirmation, type PaymentConfirmation } from "./paymentConfirmation";

export default function PaymentSuccessPage() {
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

  const cancelled = confirmation.registrationCancelled === true;
  const withoutSeat = !cancelled && confirmation.seatConfirmed === false;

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
          <h2>{cancelled || withoutSeat ? "Payment received" : "You're officially registered!"}</h2>
          <p>
            {cancelled
              ? "This seminar was cancelled before your payment arrived. Please contact Star Steps about your payment."
              : withoutSeat
              ? "Your seat was released before your payment arrived, and the seminar is full now. Please do not pay again. Star Steps will contact you about your payment."
              : "Your seminar seat has been confirmed. We look forward to seeing you."}
          </p>
        </div>

        <div className="confirmation-course">
          <span>YOUR SEMINAR</span>
          <h3>{confirmation.seminarName || "Star Steps Seminar"}</h3>
          <p>{confirmation.seminarSlot}</p>
        </div>

        <div className="confirmation-details">
          <div><span>STUDENT NAME</span><strong>{confirmation.studentName}</strong></div>
          <div><span>STUDENT ID</span><strong>{confirmation.studentId || "Not assigned"}</strong></div>
          <div><span>EMAIL ADDRESS</span><strong>{confirmation.email}</strong></div>
          <div><span>REGISTRATION ID</span><strong>{confirmation.registrationId}</strong></div>
          <div><span>PAYMENT ID</span><strong className="confirmation-reference">{confirmation.paymentId}</strong></div>
          <div><span>PAYMENT STATUS</span><strong className="confirmation-status">{cancelled ? "Paid · Seminar cancelled" : withoutSeat ? "Paid · Seat not confirmed" : "Paid · Confirmed"}</strong></div>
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
