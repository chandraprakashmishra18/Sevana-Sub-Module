import Badge from "../common/Badge";
import SafeImage from "../../../../shared/SafeImage";
import { campImageFallback } from "../../utils/campImageFallback";
import "./CampHeader.css";

function CampHeader({ camp }) {
  const {
    title,
    type,
    targetBeneficiary,
    organizer,
    organizerVerified,
    image,
    status,
    description,
  } = camp;

  return (
    <div className="camp-header">
      <div className="camp-header__image-wrap">
        <SafeImage src={image} alt={title} className="camp-header__image" fallbackSrc={campImageFallback(camp)} />
      </div>

      <div className="camp-header__badges">
        {status === "past" && <Badge tone="neutral">Completed</Badge>}
        <Badge tone={type === "Medical" ? "medical" : "educational"}>{type}</Badge>
        {targetBeneficiary && (
          <Badge tone="info">
            {targetBeneficiary === "Orphanage"
              ? "🏠 Orphanage"
              : targetBeneficiary === "Old Age Home"
              ? "👴 Old Age Home"
              : targetBeneficiary === "NGO"
              ? "🤝 NGO"
              : "🌍 Community"}
          </Badge>
        )}
      </div>

      <h1 className="camp-header__title">{title}</h1>

      <p className="camp-header__meta">
        Organised by <strong>{organizer}</strong>
        {organizerVerified && <span className="camp-header__verified"> ✔ Verified Organizer</span>}
      </p>

      <div className="camp-header__story">
        <h2>About This Camp</h2>
        <p>{description}</p>
      </div>
    </div>
  );
}

export default CampHeader;
