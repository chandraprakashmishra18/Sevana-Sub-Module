import { useState } from "react";
import { useDonation } from "../../context/useDonation";
import { createDonationPaymentSession, submitDonation } from "../../services/donationService";
import Button from "../common/Button";
import "./PaymentMethodStep.css";

function PaymentMethodStep() {
  const { donation, updateDonation, nextStep, prevStep } = useDonation();
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState("");

  const handlePayClick = async () => {
    setProcessing(true);
    setError("");

    try {
      const result = await submitDonation(donation);

      if (result.success) {
        updateDonation({
          donationIntentId: result.donationIntentId,
          donationStatus: result.status,
          paymentStatus: "PENDING",
        });
        try {
          const session = await createDonationPaymentSession(result.donationIntentId);
          if (!window.Cashfree) {
            await new Promise((resolve, reject) => {
              const script = document.createElement("script");
              script.src = "https://sdk.cashfree.com/js/v3/cashfree.js";
              script.async = true; script.onload = resolve; script.onerror = () => reject(new Error("Cashfree checkout could not be loaded."));
              document.head.appendChild(script);
            });
          }
          if (typeof window.Cashfree !== "function") throw new Error("Cashfree checkout is unavailable.");
          const cashfree = window.Cashfree({ mode: "sandbox" });
          await cashfree.checkout({ paymentSessionId: session.paymentSessionId });
          updateDonation({ paymentStatus: "PENDING", paymentMessage: "Checkout returned. Payment remains pending until a verified provider webhook is processed." });
        } catch {
          updateDonation({ paymentStatus: "PENDING", paymentMessage: "The donation intent was saved, but sandbox checkout did not complete. No payment is confirmed." });
        }
        nextStep();
      } else {
        setError(result.error || "Unable to record donation intent.");
      }
    } catch (requestError) {
      setError(requestError.message || "Unable to record donation intent.");
    } finally {
      setProcessing(false);
    }
  };

  return (
    <div className="donation-step">
      <h2>Step 3 of 4 — Donation intent</h2>

      <div className="payment-summary">
        <span>Intent amount</span>
        <strong>₹{donation.amount.toLocaleString("en-IN")}</strong>
      </div>

      <p className="payment-note">Donation checkout is separate from marketplace purchases. Sandbox payments remain pending until a verified provider webhook is processed.</p>

      {error && <p className="payment-error">{error}</p>}

      <p className="payment-note">
        Payment remains pending until an approved payment provider confirms it.
      </p>

      <div className="donation-step__actions">
        <Button variant="ghost" onClick={prevStep} disabled={processing}>← Back</Button>
        <Button variant="accent" size="lg" onClick={handlePayClick} disabled={processing}>
          {processing ? "Preparing sandbox checkout..." : "Continue to sandbox checkout"}
        </Button>
      </div>
    </div>
  );
}

export default PaymentMethodStep;
