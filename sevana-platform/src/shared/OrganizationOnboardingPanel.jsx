import { useEffect, useState } from "react";
import { apiRequest } from "./apiClient";

const statusText = (value) => String(value || "NOT_SUBMITTED").replaceAll("_", " ").toLowerCase().replace(/\b\w/g, (letter) => letter.toUpperCase());

export default function OrganizationOnboardingPanel({ organizationId }) {
  const [record, setRecord] = useState(null);
  const [readiness, setReadiness] = useState(null);
  const [profile, setProfile] = useState({ legalOrganizationName: "", legalForm: "", registrationReference: "", registrationAuthority: "", authorizedContactName: "", authorizedContactEmail: "", authorizedContactPhone: "", description: "", areasOfWork: "", operatingLocations: "" });
  const [file, setFile] = useState(null);
  const [documentType, setDocumentType] = useState("REGISTRATION_PROOF");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function load() {
    const [onboarding, status] = await Promise.all([
      apiRequest(`/organizations/${encodeURIComponent(organizationId)}/onboarding`),
      apiRequest(`/organizations/${encodeURIComponent(organizationId)}/readiness`),
    ]);
    const data = onboarding.data;
    setRecord(data); setReadiness(status.data);
    setProfile({
      legalOrganizationName: data.legalOrganizationName || "", legalForm: data.legalForm || "", registrationReference: data.registrationReference || "", registrationAuthority: data.registrationAuthority || "",
      authorizedContactName: data.authorizedContactName || "", authorizedContactEmail: data.authorizedContactEmail || "", authorizedContactPhone: data.authorizedContactPhone || "", description: data.description || "",
      areasOfWork: (data.areasOfWork || []).join(", "), operatingLocations: (data.operatingLocations || []).join(", "),
    });
  }
  useEffect(() => { let active = true; Promise.all([apiRequest(`/organizations/${encodeURIComponent(organizationId)}/onboarding`), apiRequest(`/organizations/${encodeURIComponent(organizationId)}/readiness`)]).then(([onboarding, status]) => { if (!active) return; setRecord(onboarding.data); setReadiness(status.data); const data = onboarding.data; setProfile({ legalOrganizationName: data.legalOrganizationName || "", legalForm: data.legalForm || "", registrationReference: data.registrationReference || "", registrationAuthority: data.registrationAuthority || "", authorizedContactName: data.authorizedContactName || "", authorizedContactEmail: data.authorizedContactEmail || "", authorizedContactPhone: data.authorizedContactPhone || "", description: data.description || "", areasOfWork: (data.areasOfWork || []).join(", "), operatingLocations: (data.operatingLocations || []).join(", ") }); }).catch((e) => { if (active) setError(e.message || "Unable to load onboarding status."); }); return () => { active = false; }; }, [organizationId]);

  function setField(name, value) { setProfile((current) => ({ ...current, [name]: value })); }
  async function saveProfile(event) {
    event.preventDefault(); setBusy(true); setError(""); setNotice("");
    try {
      await apiRequest(`/organizations/${encodeURIComponent(organizationId)}/onboarding`, { method: "PATCH", body: { ...profile, areasOfWork: profile.areasOfWork.split(",").map((x) => x.trim()).filter(Boolean), operatingLocations: profile.operatingLocations.split(",").map((x) => x.trim()).filter(Boolean) } });
      await load(); setNotice("Profile saved as an auditable draft.");
    } catch (e) { setError(e.message || "Unable to save organization profile."); }
    finally { setBusy(false); }
  }
  async function uploadDocument() {
    if (!file) return; setBusy(true); setError(""); setNotice("");
    try {
      const response = await apiRequest(`/organizations/${encodeURIComponent(organizationId)}/onboarding/documents`, { method: "POST", headers: { "Content-Type": "application/octet-stream", "X-Document-Type": documentType }, body: file });
      setFile(null); await load(); setNotice(response.message || `Private document status: ${statusText(response.data.lifecycleStatus)}.`);
    } catch (e) { setError(e.message || "Unable to upload private document."); }
    finally { setBusy(false); }
  }
  async function submitApplication() {
    setBusy(true); setError(""); setNotice("");
    try { await apiRequest(`/organizations/${encodeURIComponent(organizationId)}/onboarding/submit`, { method: "POST", body: {} }); await load(); setNotice("Application submitted for Sevana review."); }
    catch (e) { setError(e.message || "Unable to submit application."); }
    finally { setBusy(false); }
  }

  if (!record && !error) return <section className="unified-workspace__panel"><h2>NGO verification</h2><p role="status">Loading organization onboarding…</p></section>;
  return <section className="unified-workspace__panel" style={{ marginTop: 16 }}>
    <h2>NGO verification and operational readiness</h2>
    {error && <p role="alert" className="unified-workspace__notice">{error}</p>}{notice && <p role="status" className="unified-workspace__notice">{notice}</p>}
    <p>Sevana status: <strong>{statusText(record?.onboardingStatus)}</strong> · External payment provider: <strong>Pending verification</strong> · Payment activation: <strong>Disabled</strong></p>
    {readiness?.requirements?.length > 0 && <ul>{readiness.requirements.map((item) => <li key={item.id}><strong>{item.label}: {statusText(item.status)}</strong>{item.action && ` — ${item.action}`}</li>)}</ul>}
    <form className="unified-workspace__form" onSubmit={saveProfile}>
      {[["legalOrganizationName", "Legal organization name"], ["legalForm", "Legal form"], ["registrationReference", "Registration identifier"], ["registrationAuthority", "Registration authority"], ["authorizedContactName", "Authorized contact name"], ["authorizedContactEmail", "Authorized contact email"], ["authorizedContactPhone", "Authorized contact phone"], ["areasOfWork", "Areas of work (comma separated)"], ["operatingLocations", "Operating locations (comma separated)" ]].map(([key, label]) => <label key={key}>{label}<input value={profile[key]} onChange={(event) => setField(key, event.target.value)} maxLength={key === "registrationReference" ? 200 : 180} /></label>)}
      <label className="unified-workspace__form-wide">Mission<textarea rows="4" maxLength="10000" value={profile.description} onChange={(event) => setField("description", event.target.value)} /></label>
      <div className="unified-workspace__form-wide"><button className="unified-workspace__primary" disabled={busy || !["NOT_SUBMITTED", "DRAFT", "ACTION_REQUIRED"].includes(record?.onboardingStatus)}>{busy ? "Saving…" : "Save profile draft"}</button></div>
    </form>
    <div className="unified-workspace__form" style={{ marginTop: 16 }}><label>Verification document type<select value={documentType} onChange={(event) => setDocumentType(event.target.value)}><option value="REGISTRATION_PROOF">Registration proof</option><option value="SUPPORTING_DOCUMENT">Supporting document</option></select></label><label>PDF, JPEG, PNG or WEBP · max 10 MiB<input type="file" accept="application/pdf,image/jpeg,image/png,image/webp" onChange={(event) => setFile(event.target.files?.[0] || null)} /></label><div><button type="button" className="unified-workspace__secondary" disabled={busy || !file} onClick={uploadDocument}>Upload private document</button></div></div>
    <p>New files stay quarantined until ClamAV returns a clean result. Sevana does not certify legal status merely because a file was uploaded. Submission requires configured private storage and a successfully scanned registration proof.</p>
    <div className="unified-workspace__rows">{(record?.documents || []).map((doc) => <article className="unified-workspace__row" key={doc.id}><div><strong>{statusText(doc.documentType)} · v{doc.version} · {statusText(doc.lifecycleStatus)}</strong><small>Malware scan: {statusText(doc.scanStatus)}{doc.scanFailureCode ? ` (${statusText(doc.scanFailureCode)})` : ""}{doc.reviewReason ? ` · ${doc.reviewReason}` : ""}</small></div><time dateTime={doc.uploadedAt}>{new Date(doc.uploadedAt).toLocaleString()}</time></article>)}</div>
    <h3>Verification history</h3><div className="unified-workspace__rows">{(record?.history || []).map((event) => <article className="unified-workspace__row" key={event.id}><div><strong>{statusText(event.action)} · {statusText(event.toStatus)}</strong><small>{event.reason || "No decision reason"} · {event.actor?.fullName || "System"}</small></div><time dateTime={event.createdAt}>{new Date(event.createdAt).toLocaleString()}</time></article>)}</div>
    <button type="button" className="unified-workspace__primary" disabled={busy || !["DRAFT", "ACTION_REQUIRED"].includes(record?.onboardingStatus)} onClick={submitApplication}>Submit for Sevana review</button>
  </section>;
}
