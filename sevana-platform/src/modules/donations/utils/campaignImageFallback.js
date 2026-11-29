const IMAGE_ROOT = "/images/community/";

export function campaignImageFallback(campaign) {
  const description = `${campaign?.title || ""} ${campaign?.category || ""} ${campaign?.description || ""}`.toLowerCase();

  if (/environment|tree|plant|climate|clean.?up|conservation/.test(description)) return `${IMAGE_ROOT}environment.jpg`;
  if (/medical|health|clinic|doctor|medicine|vaccin|wheelchair/.test(description)) return `${IMAGE_ROOT}healthcare.jpg`;
  if (/food|ration|nutrition|meal|family aid/.test(description)) return `${IMAGE_ROOT}food-assistance.jpg`;
  if (/education|student|school|scholarship|learning|orphanage/.test(description)) return `${IMAGE_ROOT}education.jpg`;
  return `${IMAGE_ROOT}social-impact.jpg`;
}
