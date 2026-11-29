import { useState } from "react";
import { Link } from "react-router-dom";
import { createOrganization } from "../services/organizationService";
import { apiRequest, setActiveOrganizationId } from "../../../shared/apiClient";
import OrganizationOnboardingPanel from "../../../shared/OrganizationOnboardingPanel";
import { useAuth } from "../context/useAuth";
import "./Dashboard.css";
import "./Workflow.css";

export default function OrganizationRegistration() {
  const { user, refreshIdentity } = useAuth();
  const [created, setCreated] = useState(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({ name: "", type: "NGO", email: user?.email || "", phone: "", location: "", mission: "" });
  const change = (key, value) => setForm((current) => ({ ...current, [key]: value }));
  const send = async (event) => {
    event.preventDefault(); setSaving(true); setError("");
    try {
      const organization = await createOrganization(form);
      setActiveOrganizationId(organization.id);
      await apiRequest(`/organizations/${encodeURIComponent(organization.id)}/onboarding`, { method: "PATCH", body: { description: form.mission } });
      await refreshIdentity(); setCreated(organization);
    } catch (requestError) { setError(requestError.message || "Unable to create organization."); }
    finally { setSaving(false); }
  };
  return <section className="workspace-dashboard"><div className="container"><div className="workspace-dashboard__top"><div><span className="workspace-dashboard__eyebrow">ORGANIZATION ONBOARDING</span><h1>Register your organization</h1><p>Create an organization draft, then complete the legal profile and submit its documents for review.</p></div></div><div className="workspace-dashboard__notice">Sevana approval is separate from external payment provider approval. Payments remain disabled until provider certification is complete.</div>{created ? <><section className="workspace-dashboard__panel"><h2>Organization draft created</h2><p>{created.name} is saved. Its current onboarding status is DRAFT. The organization has not been submitted or approved.</p><Link className="workspace-dashboard__link" to="/organization">Open organization workspace →</Link></section><OrganizationOnboardingPanel organizationId={created.id} /></> : <form className="workspace-dashboard__panel" onSubmit={send}><div className="campaign-manager__form"><label>Organization name<input required minLength="2" maxLength="180" value={form.name} onChange={(e) => change("name", e.target.value)} /></label><label>Organization type<select value={form.type} onChange={(e) => change("type", e.target.value)}>{[["NGO", "NGO"], ["School", "SCHOOL"], ["College", "COLLEGE"], ["NSS/NCC", "NSS"], ["Company", "COMPANY"], ["Community organization", "COMMUNITY_GROUP"], ["Other", "OTHER"]].map(([label, value]) => <option key={value} value={value}>{label}</option>)}</select></label><label>Contact email<input required type="email" value={form.email} onChange={(e) => change("email", e.target.value)} /></label><label>Contact phone<input required type="tel" maxLength="20" value={form.phone} onChange={(e) => change("phone", e.target.value)} /></label><label className="campaign-manager__wide">Address / city<input value={form.location} onChange={(e) => change("location", e.target.value)} /></label><label className="campaign-manager__wide">Mission<textarea required minLength="20" maxLength="10000" rows="4" value={form.mission} onChange={(e) => change("mission", e.target.value)} /></label></div>{error && <p role="alert">{error}</p>}<button className="workspace-dashboard__primary" disabled={saving} type="submit">{saving ? "Saving draft…" : "Create organization draft"}</button></form>}</div></section>;
}
