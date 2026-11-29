import { useEffect, useState } from "react";
import { useDonation } from "../../context/useDonation";
import { apiRequest } from "../../../../shared/apiClient";
import Button from "../common/Button";
import { DONATION_PRESET_AMOUNTS } from "../../utils/constants";
import SafeImage from "../../../../shared/SafeImage";
import { campaignImageFallback } from "../../utils/campaignImageFallback";
import "./AmountSelector.css";

const MIN_AMOUNT = 1;
const MAX_AMOUNT = 100000;

function AmountSelector({ campaign }) {
  const { donation, updateDonation, nextStep } = useDonation();
  const amount = Number(donation.amount) || 0;
  const [organizations, setOrganizations] = useState([]);
  const [organizationsLoading, setOrganizationsLoading] = useState(false);
  const [organizationError, setOrganizationError] = useState("");

  useEffect(() => {
    if (campaign || donation.organizationId) return undefined;
    let active = true;
    apiRequest("/organizations").then((response) => { if (active) setOrganizations(response.data || []); })
      .catch((error) => { if (active) setOrganizationError(error.message || "Unable to load verified NGOs."); })
      .finally(() => { if (active) setOrganizationsLoading(false); });
    return () => { active = false; };
  }, [campaign, donation.organizationId]);

  let amountError = "";
  if (amount < MIN_AMOUNT) {
    amountError = `Enter an amount of at least ₹${MIN_AMOUNT}.`;
  } else if (amount > MAX_AMOUNT) {
    amountError = `Maximum ₹${MAX_AMOUNT.toLocaleString("en-IN")} per donation intent.`;
  }

  const handleCustomChange = (e) => {
    const digitsOnly = e.target.value.replace(/\D/g, "");
    updateDonation({ amount: digitsOnly ? Number(digitsOnly) : 0 });
  };

  return (
    <div className="donation-step">
      <h2>Step 1 of 4 — Confirm Your Amount</h2>

      {campaign && (
        <div className="donation-step__campaign-summary">
          <SafeImage src={campaign.image} alt={campaign.title} className="donation-step__campaign-image" fallbackSrc={campaignImageFallback(campaign)} />
          <div>
            <p className="donation-step__campaign-title">{campaign.title}</p>
            <p className="donation-step__campaign-ngo">{campaign.ngo}</p>
          </div>
        </div>
      )}

      {!campaign && <label className="donation-step__label">Verified NGO recipient
        <select value={donation.organizationId || ""} onChange={(event) => updateDonation({ organizationId: event.target.value || null })}>
          <option value="">Choose an NGO</option>
          {organizations.filter((organization) => organization.type === "NGO" && organization.verificationStatus === "VERIFIED").map((organization) => <option key={organization.id} value={organization.id}>{organization.name}</option>)}
        </select>
        {organizationsLoading && <small role="status">Loading verified NGOs…</small>}
        {organizationError && <small role="alert">{organizationError}</small>}
      </label>}

      <p className="donation-step__label">Select amount</p>
      <div className="amount-selector__presets">
        {DONATION_PRESET_AMOUNTS.map((amt) => (
          <button
            key={amt}
            type="button"
            aria-pressed={amount === amt}
            className={`amount-pill ${amount === amt ? "amount-pill--active" : ""}`}
            onClick={() => updateDonation({ amount: amt })}
          >
            ₹{amt.toLocaleString("en-IN")}
          </button>
        ))}
      </div>

      <input
        type="text"
        inputMode="numeric"
        maxLength={7}
        className="donation-step__input"
        placeholder="Or enter a custom amount"
        aria-label="Custom donation amount in rupees"
        aria-invalid={Boolean(amountError)}
        value={donation.amount || ""}
        onChange={handleCustomChange}
      />

      {amountError && <p className="donation-step__error" role="alert">{amountError}</p>}

      <Button
        variant="accent"
        size="lg"
        fullWidth
        disabled={Boolean(amountError) || (!campaign && !donation.organizationId) || organizationsLoading}
        onClick={() => { if (campaign?.organizationId) updateDonation({ organizationId: campaign.organizationId }); nextStep(); }}
      >
        Continue with ₹{amount.toLocaleString("en-IN")}
      </Button>
    </div>
  );
}

export default AmountSelector;
