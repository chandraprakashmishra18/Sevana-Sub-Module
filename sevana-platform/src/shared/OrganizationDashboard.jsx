import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { apiRequest } from "./apiClient";
import { getMyOrganizations } from "../modules/donations/services/organizationService";
import { getOrganizationCampaigns } from "../modules/donations/services/campaignService";
import { getOrganizationCamps } from "../modules/camps/services/campService";
import { useAuth } from "./useAuth";
import OrganizationOnboardingPanel from "./OrganizationOnboardingPanel";

const managedRoles = ["ADMIN", "COORDINATOR", "MEMBER"];

export default function OrganizationDashboard() {
  const { activeOrganizationId } = useAuth();
  return <OrganizationDashboardForOrganization key={activeOrganizationId || "none"} activeOrganizationId={activeOrganizationId} />;
}

function OrganizationDashboardForOrganization({ activeOrganizationId }) {
  const { user, refreshIdentity } = useAuth();
  const [items, setItems] = useState({ organizations: [], campaigns: [], camps: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [team, setTeam] = useState({ members: [], invitations: [] });
  const [teamLoading, setTeamLoading] = useState(true);
  const [teamError, setTeamError] = useState("");
  const [teamNotice, setTeamNotice] = useState("");
  const [working, setWorking] = useState(false);
  const [inviteReceipt, setInviteReceipt] = useState(null);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState("MEMBER");
  const [acceptOrganizationId, setAcceptOrganizationId] = useState("");
  const [acceptToken, setAcceptToken] = useState("");
  const activeRole = useMemo(() => user?.memberships?.find((membership) => membership.organization?.id === activeOrganizationId)?.role || "", [user, activeOrganizationId]);
  const canManageTeam = activeRole === "OWNER" || activeRole === "ADMIN";

  async function refreshTeam() {
    if (!activeOrganizationId) { setTeam({ members: [], invitations: [] }); return; }
    setTeamLoading(true); setTeamError("");
    try {
      const membersResponse = await apiRequest(`/organizations/${encodeURIComponent(activeOrganizationId)}/members`);
      let invitations = [];
      if (canManageTeam) invitations = (await apiRequest(`/organizations/${encodeURIComponent(activeOrganizationId)}/invitations`)).data || [];
      setTeam({ members: membersResponse.data || [], invitations });
    } catch (e) { setTeamError(e.message || "Unable to load organization team."); }
    finally { setTeamLoading(false); }
  }

  useEffect(() => {
    let active = true;
    Promise.all([getMyOrganizations(), activeOrganizationId ? getOrganizationCampaigns() : Promise.resolve([]), activeOrganizationId ? getOrganizationCamps() : Promise.resolve([])])
      .then(([organizations, campaigns, camps]) => { if (active) setItems({ organizations, campaigns, camps }); })
      .catch((e) => { if (active) setError(e.message || "Unable to load organization data."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [activeOrganizationId]);

  useEffect(() => {
    if (!activeOrganizationId) return undefined;
    let active = true;
    Promise.all([
      apiRequest(`/organizations/${encodeURIComponent(activeOrganizationId)}/members`),
      canManageTeam ? apiRequest(`/organizations/${encodeURIComponent(activeOrganizationId)}/invitations`) : Promise.resolve({ data: [] }),
    ]).then(([members, invitations]) => {
      if (active) setTeam({ members: members.data || [], invitations: invitations.data || [] });
    }).catch((e) => {
      if (active) setTeamError(e.message || "Unable to load organization team.");
    }).finally(() => {
      if (active) setTeamLoading(false);
    });
    return () => { active = false; };
  }, [activeOrganizationId, canManageTeam]);

  async function submitInvite(event) {
    event.preventDefault(); if (!activeOrganizationId) return;
    setWorking(true); setTeamError(""); setTeamNotice(""); setInviteReceipt(null);
    try {
      const response = await apiRequest(`/organizations/${encodeURIComponent(activeOrganizationId)}/invitations`, { method: "POST", body: { email: inviteEmail, role: inviteRole } });
      setInviteReceipt(response.data); setInviteEmail(""); setTeamNotice("Invitation created. Share the token with the registered account owner; it is shown only in this response.");
      await refreshTeam();
    } catch (e) { setTeamError(e.message || "Unable to invite this account."); }
    finally { setWorking(false); }
  }

  async function revokeInvitation(invitationId) {
    setWorking(true); setTeamError(""); setTeamNotice("");
    try {
      await apiRequest(`/organizations/${encodeURIComponent(activeOrganizationId)}/invitations/${encodeURIComponent(invitationId)}`, { method: "DELETE" });
      setTeamNotice("Invitation revoked."); await refreshTeam();
    } catch (e) { setTeamError(e.message || "Unable to revoke invitation."); }
    finally { setWorking(false); }
  }

  async function changeRole(memberId, role) {
    setWorking(true); setTeamError(""); setTeamNotice("");
    try {
      await apiRequest(`/organizations/${encodeURIComponent(activeOrganizationId)}/members/${encodeURIComponent(memberId)}`, { method: "PATCH", body: { role } });
      setTeamNotice("Member role updated."); await refreshTeam();
    } catch (e) { setTeamError(e.message || "Unable to update member role."); }
    finally { setWorking(false); }
  }

  async function removeMember(member) {
    if (!window.confirm(`Remove ${member.fullName} from this organization? Their access will end immediately.`)) return;
    setWorking(true); setTeamError(""); setTeamNotice("");
    try {
      await apiRequest(`/organizations/${encodeURIComponent(activeOrganizationId)}/members/${encodeURIComponent(member.id)}`, { method: "DELETE" });
      setTeamNotice("Member removed. Their access to this organization has ended."); await refreshTeam();
    } catch (e) { setTeamError(e.message || "Unable to remove member."); }
    finally { setWorking(false); }
  }

  async function finishInvite(event, action) {
    event.preventDefault(); setWorking(true); setTeamError(""); setTeamNotice("");
    try {
      await apiRequest(`/organizations/invitations/${action}`, { method: "POST", body: { token: acceptToken }, headers: { "X-Organization-Id": acceptOrganizationId.trim() } });
      setAcceptToken(""); setTeamNotice(action === "accept" ? "Invitation accepted. Switch to the organization in your account menu to open its workspace." : "Invitation declined.");
      await refreshIdentity();
    } catch (e) { setTeamError(e.message || "Unable to process this invitation."); }
    finally { setWorking(false); }
  }

  return <section className="unified-workspace"><div className="container">
    <header className="unified-workspace__header"><div><span className="unified-workspace__eyebrow">ORGANIZATION WORKSPACE</span><h1>Coordinate community work</h1><p>Organization, campaign and camp records loaded from Sevana.</p></div><div className="unified-workspace__dashboard-actions"><Link className="unified-workspace__secondary" to="/marketplace/products">My products · demo</Link><Link className="unified-workspace__primary" to="/register-organization">Register organization</Link></div></header>
    {error && <p role="alert" className="unified-workspace__notice">{error}</p>}
    {loading ? <p role="status">Loading organization data…</p> : items.organizations.length === 0 ? <section className="unified-workspace__panel"><h2>No organization access yet</h2><p>Register an organization to create campaigns and manage camps. Verification is handled by the platform.</p><Link to="/register-organization">Start organization registration</Link></section> : <>
      <div className="unified-workspace__grid">{items.organizations.map((org) => <article className="unified-workspace__card" key={org.id}><span>{org.name}</span><strong>{String(org.verificationStatus || "PENDING").toLowerCase()}</strong><small>{org.type}</small></article>)}<article className="unified-workspace__card"><span>Active organization campaigns</span><strong>{activeOrganizationId ? items.campaigns.length : "—"}</strong><small>{activeOrganizationId ? "For the selected organization" : "Choose an organization in the account menu"}</small></article><article className="unified-workspace__card"><span>Active organization camps</span><strong>{activeOrganizationId ? items.camps.length : "—"}</strong><small>{activeOrganizationId ? "For the selected organization" : "Choose an organization in the account menu"}</small></article></div>
      <div className="unified-workspace__columns"><section className="unified-workspace__panel"><h2>Donations & Aid</h2><div className="unified-workspace__actions"><Link to="/manage-campaigns">Create and manage campaigns</Link><Link to="/impact">Impact reporting</Link></div></section><section className="unified-workspace__panel"><h2>Educational & Medical Camps</h2><div className="unified-workspace__actions"><Link to="/organize">Create a camp</Link><Link to="/manage-camps">Manage registrations and attendance</Link></div></section></div>
    </>}

    <section className="unified-workspace__panel" style={{ marginTop: 16 }}>
      <h2>Organization team</h2>{activeOrganizationId && <p><small>Organization ID for staff invitations: <code>{activeOrganizationId}</code></small></p>}
      {!activeOrganizationId ? <p>Select an organization in your account menu to manage its team.</p> : <>
        {teamError && <p role="alert" className="unified-workspace__notice">{teamError}</p>}{teamNotice && <p role="status" className="unified-workspace__notice">{teamNotice}</p>}
        {teamLoading ? <p role="status">Loading team members…</p> : team.members.length ? <div className="unified-workspace__rows">{team.members.map((member) => <article className="unified-workspace__row" key={member.id}><div><strong>{member.fullName}</strong><small>{member.email} · {member.isActive ? "active account" : "inactive account"}{member.userId === user?.id ? " · you" : ""}</small></div><div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}><span>{member.role}</span>{canManageTeam && member.role !== "OWNER" && member.userId !== user?.id && <><label><span className="sr-only">Role for {member.fullName}</span><select value={member.role} disabled={working} onChange={(event) => changeRole(member.id, event.target.value)}>{managedRoles.map((role) => <option key={role} value={role}>{role}</option>)}</select></label><button className="unified-workspace__secondary" disabled={working} onClick={() => removeMember(member)}>Remove</button></>}</div></article>)}</div> : !teamError && <p>No members found for this organization.</p>}
        {canManageTeam && <>
          <h3>Invite registered staff</h3><form className="unified-workspace__form" onSubmit={submitInvite}><label>Email address<input type="email" autoComplete="email" required maxLength={255} value={inviteEmail} onChange={(event) => setInviteEmail(event.target.value)} /></label><label>Organization role<select value={inviteRole} onChange={(event) => setInviteRole(event.target.value)}>{managedRoles.map((role) => <option key={role} value={role}>{role}</option>)}</select></label><div className="unified-workspace__form-wide"><button className="unified-workspace__primary" disabled={working}>{working ? "Working…" : "Create invitation"}</button></div></form>
          {inviteReceipt?.invitationToken && <div className="unified-workspace__notice"><strong>Copy this one-time invitation token now:</strong><p><code>{inviteReceipt.invitationToken}</code></p><small>It will not appear in the pending invitation list. Share it only with {inviteReceipt.email}; the user must enter this organization's ID to accept.</small><button className="unified-workspace__secondary" type="button" onClick={() => navigator.clipboard?.writeText(inviteReceipt.invitationToken)}>Copy token</button></div>}
          <h3>Pending invitations</h3>{team.invitations.length ? <div className="unified-workspace__rows">{team.invitations.map((invitation) => <article className="unified-workspace__row" key={invitation.id}><div><strong>{invitation.email}</strong><small>{invitation.role} · expires {new Date(invitation.expiresAt).toLocaleDateString()}</small></div><button className="unified-workspace__secondary" disabled={working} onClick={() => revokeInvitation(invitation.id)}>Revoke</button></article>)}</div> : <p>No pending invitations.</p>}
        </>}
      </>}
    </section>

    {activeOrganizationId && canManageTeam && <OrganizationOnboardingPanel organizationId={activeOrganizationId} />}

    <section className="unified-workspace__panel" style={{ marginTop: 16 }}><h2>Use a staff invitation</h2><p>Enter the organization ID and one-time token shared by its administrator. Sign in with the invited email account.</p><form className="unified-workspace__form" onSubmit={(event) => finishInvite(event, "accept")}><label>Organization ID<input required value={acceptOrganizationId} onChange={(event) => setAcceptOrganizationId(event.target.value)} /></label><label>Invitation token<input required autoComplete="off" value={acceptToken} onChange={(event) => setAcceptToken(event.target.value)} /></label><div className="unified-workspace__form-wide" style={{ display: "flex", gap: 10, flexWrap: "wrap" }}><button className="unified-workspace__primary" disabled={working}>{working ? "Working…" : "Accept invitation"}</button><button type="button" className="unified-workspace__secondary" disabled={working || !acceptToken || !acceptOrganizationId} onClick={(event) => finishInvite(event, "reject")}>Decline invitation</button></div></form></section>
  </div></section>;
}
