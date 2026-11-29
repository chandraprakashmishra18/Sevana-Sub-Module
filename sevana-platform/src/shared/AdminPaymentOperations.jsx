import { useState } from "react";
import { apiRequest } from "./apiClient";

const statusLabel = (value) => String(value || "").replaceAll("_", " ").toLowerCase().replace(/\b\w/g, (letter) => letter.toUpperCase());
const dateLabel = (value) => value ? new Date(value).toLocaleString() : "—";

function Rows({ rows, empty, children }) {
  if (!rows?.length) return <p>{empty}</p>;
  return <div className="admin-list">{rows.map((row) => <article key={row.id} className="admin-item admin-item--stack"><div>{children(row)}</div></article>)}</div>;
}

export default function AdminPaymentOperations({ data }) {
  const [editId, setEditId] = useState("");
  const [intake, setIntake] = useState({});
  const [savedIds, setSavedIds] = useState({});
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);
  async function saveReadiness(event, row) {
    event.preventDefault(); setSaving(true); setFormError("");
    try {
      await apiRequest(`/admin/payments/ngo-onboarding/${encodeURIComponent(row.organizationId)}`, { method: "PATCH", body: intake });
      setSavedIds((old) => ({ ...old, [row.organizationId]: true })); setEditId("");
    } catch (error) { setFormError(error.message || "Unable to save the private onboarding intake."); }
    finally { setSaving(false); }
  }
  return <>
    <section className="unified-workspace__panel admin-panel"><h2>Provider configuration</h2>
      <p>Provider: <strong>{data.provider.provider || "Not selected"}</strong> · Mode: <strong>{statusLabel(data.provider.mode)}</strong> · Payments enabled: <strong>{data.provider.paymentsEnabled ? "Yes" : "No"}</strong></p>
      <p>Integration path: {statusLabel(data.provider.integrationPath)} · Sandbox connection: {statusLabel(data.provider.sandboxConnectionStatus)} · Simulator: {statusLabel(data.provider.simulatorAvailability)}</p>
      <p>Sandbox credentials: {data.provider.sandboxCredentialsConfigured ? "Configured" : "Missing"} · Sandbox webhook secret: {data.provider.sandboxWebhookSecretConfigured ? "Configured" : "Missing"} · Live payments enabled: {data.provider.livePaymentsEnabled ? "Yes" : "No"}</p>
      <small>Credentials present means configuration only. A provider connection is reported only after an actual sandbox health or transaction check. Simulator results are test-only; they are never presented as provider connectivity.</small>
    </section>
    <section className="unified-workspace__panel admin-panel"><h2>NGO seller onboarding</h2>
      {!data.onboarding?.length ? <p>No payment readiness records.</p> : <div className="admin-list">{data.onboarding.map((row) => <article key={row.organizationId} className="admin-item admin-item--stack"><div><strong>{row.legalOrganizationName || row.organization?.name || row.organizationId}</strong><p>{row.legalForm || "Legal form pending"} · Provider: {row.provider || "Not selected"} · Onboarding {statusLabel(row.onboardingStatus)} · KYC {statusLabel(row.kycStatus)} · Bank {statusLabel(row.bankVerificationStatus)} · Settlement eligible {row.settlementEligible ? "Yes" : "No"}</p><small>Evidence present: registration {row.hasRegistrationEvidence ? "yes" : "no"}, PAN {row.hasPanEvidence ? "yes" : "no"}, bank {row.hasBankEvidence ? "yes" : "no"}. Provider confirmation: {dateLabel(row.providerConfirmedAt)}</small><div className="admin-actions"><button className="unified-workspace__secondary" onClick={() => { setEditId(editId === row.organizationId ? "" : row.organizationId); setIntake({ legalOrganizationName: row.legalOrganizationName || "", legalForm: row.legalForm || "", registrationReference: row.registrationReference || "", ...(row.authorizedRepresentativeUserId ? { authorizedRepresentativeUserId: row.authorizedRepresentativeUserId } : {}) }); setFormError(""); }}>Update private intake details</button>{savedIds[row.organizationId] && <small>Saved and audited.</small>}</div>{editId === row.organizationId && <form className="admin-search" onSubmit={(event) => saveReadiness(event, row)}><label>Legal organization name<input required maxLength={180} value={intake.legalOrganizationName || ""} onChange={(event) => setIntake({ ...intake, legalOrganizationName: event.target.value })} /></label><label>Legal form<input required maxLength={80} value={intake.legalForm || ""} onChange={(event) => setIntake({ ...intake, legalForm: event.target.value })} /></label><label>Registration reference<input required maxLength={200} value={intake.registrationReference || ""} onChange={(event) => setIntake({ ...intake, registrationReference: event.target.value })} /></label><label>Authorized representative user ID<input type="text" value={intake.authorizedRepresentativeUserId || ""} onChange={(event) => setIntake({ ...intake, authorizedRepresentativeUserId: event.target.value || null })} /></label><small>Document contents are not accepted here. Add only opaque references from an approved secure vault through the protected backend workflow. This form cannot mark KYC, provider approval or settlement eligibility.</small><div className="admin-actions"><button type="button" className="unified-workspace__secondary" onClick={() => setEditId("")}>Cancel</button><button className="unified-workspace__primary" disabled={saving}>{saving ? "Saving…" : "Save intake"}</button></div>{formError && <p role="alert">{formError}</p>}</form>}</div></article>)}</div>}
    </section>
    <section className="unified-workspace__panel admin-panel"><h2>Transactions</h2>
      <Rows rows={data.transactions} empty="No payment transactions." >{(row) => <><strong>{row.workflow} · {row.status} · {row.amount} {row.currency}</strong><p>Sevana payment {row.id} · Cashfree order {row.providerOrderId || "—"} · payment reference {row.providerPaymentId || "—"}</p><small>{dateLabel(row.createdAt)}</small></>}</Rows>
    </section>
    <section className="unified-workspace__panel admin-panel"><h2>Webhook event history</h2>
      <Rows rows={data.events} empty="No webhook events." >{(row) => <><strong>{row.provider} · {row.eventType} · {statusLabel(row.status)}</strong><p>Event {row.providerEventId} · signature verified {row.signatureVerified ? "yes" : "no"} · payment {row.paymentTransactionId || "unmatched"}</p><small>Payload digest {row.payloadHash} · received {dateLabel(row.receivedAt)}</small></>}</Rows>
    </section>
    <section className="unified-workspace__panel admin-panel"><h2>Refunds</h2>
      <Rows rows={data.refunds} empty="No refund records." >{(row) => <><strong>{row.amount} {row.currency} · {statusLabel(row.status)}</strong><p>Payment {row.paymentTransactionId} · seller order {row.sellerOrderId || "donation / order-level"} · provider refund {row.providerRefundId || "—"}</p><small>{row.reason || "No reason recorded"} · {dateLabel(row.createdAt)}</small></>}</Rows>
    </section>
    <section className="unified-workspace__panel admin-panel"><h2>Seller settlements</h2>
      <Rows rows={data.settlements} empty="No seller settlement records." >{(row) => <><strong>{row.amount} {row.currency} · {statusLabel(row.status)}</strong><p>Seller order {row.sellerOrderId} · provider reference {row.providerSettlementId || "not confirmed"}</p><small>Updated {dateLabel(row.updatedAt)}</small></>}</Rows>
    </section>
    <section className="unified-workspace__panel admin-panel"><h2>Reconciliation exceptions</h2>
      <Rows rows={data.exceptions} empty="No current reconciliation exceptions." >{(row) => <><strong>{row.provider} · {row.recordType} · {row.discrepancyCode || statusLabel(row.status)}</strong><p>External reference {row.externalReference} · local reference {row.localReference || "unmatched"} · {row.amount || "—"} {row.currency || ""}</p><small>{dateLabel(row.createdAt)}</small></>}</Rows>
    </section>
  </>;
}

