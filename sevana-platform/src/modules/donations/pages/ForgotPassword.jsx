import { useState } from "react";
import { Link } from "react-router-dom";
import Button from "../components/common/Button";
import "./Login.css";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default function ForgotPassword() {
  const [email, setEmail] = useState("");
  const [error, setError] = useState("");
  const [checked, setChecked] = useState(false);

  const handleSubmit = (event) => {
    event.preventDefault();
    setError("");
    setChecked(false);

    if (!EMAIL_PATTERN.test(email.trim())) {
      setError("Enter a valid email address.");
      return;
    }

    setChecked(true);
  };

  return (
    <section className="auth-page">
      <div className="container auth-page__container">
        <div className="auth-card">
          <div className="auth-card__header">
            <span className="auth-card__icon" aria-hidden="true">✉</span>
            <h1>Forgot your password?</h1>
            <p>Enter the email address associated with your Sevana account.</p>
          </div>

          {error && <div id="reset-email-error" className="auth-card__alert auth-card__alert--error" role="alert">{error}</div>}
          {checked && (
            <div className="auth-card__alert auth-reset-info" role="status">
              Password recovery is currently unavailable in this demonstration environment. Please contact your Sevana administrator for account assistance.
            </div>
          )}

          <form onSubmit={handleSubmit} className="auth-form" noValidate>
            <label className="auth-form__field" htmlFor="reset-email">
              <span>Email Address</span>
              <input
                id="reset-email"
                type="email"
                placeholder="name@example.com"
                value={email}
                onChange={(event) => { setEmail(event.target.value); setChecked(false); setError(""); }}
                autoComplete="email"
                aria-invalid={Boolean(error)}
                aria-describedby={error ? "reset-email-error" : undefined}
                required
              />
            </label>

            <Button type="submit" variant="accent" size="lg" fullWidth>
              Check reset availability
            </Button>
          </form>

          <div className="auth-card__footer">
            <p><Link to="/login">← Back to login</Link></p>
          </div>
        </div>
      </div>
    </section>
  );
}
