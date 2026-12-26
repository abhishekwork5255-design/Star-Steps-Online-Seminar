import { useState } from "react";
import { AlertTriangle, ArrowRight } from "lucide-react";
import { readPaymentProblem } from "./paymentProblem";

export default function PaymentFailedPage() {
  const [problem] = useState(readPaymentProblem);
  const unconfirmed = problem?.kind === "unconfirmed";

  return (
    <main className="payment-success-page">
      <div className="payment-confirmation-card">
        <div className="confirmation-top">
          <div className="confirmation-brand">
            <span className="confirmation-brand-mark">S</span>
            <div><strong>STAR-STEPS</strong><small>SEMINAR REGISTRATION</small></div>
          </div>
          <span className="confirmation-paid payment-problem">
            <AlertTriangle size={16} /> {unconfirmed ? "CONFIRMATION PENDING" : "PAYMENT NOT COMPLETED"}
          </span>
        </div>

        <div className="confirmation-welcome">
          <div className="confirmation-check payment-problem"><AlertTriangle size={30} /></div>
          <h2>{unconfirmed ? "We are confirming your payment" : "Your payment did not go through"}</h2>
          <p>
            {unconfirmed
              ? "Razorpay accepted your payment, but we could not confirm it yet. Please do not pay again. We check it automatically and email your receipt."
              : "Your registration is saved, but it is not paid yet. If money left your account, please contact Star Steps before you pay again."}
          </p>
        </div>

        {problem?.seminarName && (
          <div className="confirmation-course">
            <span>YOUR SEMINAR</span>
            <h3>{problem.seminarName}</h3>
          </div>
        )}

        {(problem?.reason || problem?.paymentId) && (
          <div className="confirmation-details">
            {problem.reason && <div><span>REASON</span><strong>{problem.reason}</strong></div>}
            {problem.paymentId && <div><span>PAYMENT ID</span><strong className="confirmation-reference">{problem.paymentId}</strong></div>}
          </div>
        )}

        <div className="confirmation-actions">
          {!unconfirmed && problem?.registrationId && (
            <a href="/#register" className="confirmation-print-btn payment-retry-btn">Try payment again <ArrowRight size={16} /></a>
          )}
          <a href="/" className="confirmation-home-btn">Back to Website</a>
        </div>
      </div>
    </main>
  );
}
