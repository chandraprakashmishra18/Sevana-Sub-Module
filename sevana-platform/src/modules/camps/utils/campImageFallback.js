const IMAGE_ROOT = "/images/community/";

export function campImageFallback(camp) {
  const description = `${camp?.title || ""} ${camp?.type || ""} ${camp?.description || ""} ${camp?.serviceDetails || ""}`.toLowerCase();

  if (/environment|tree|plant|climate|clean.?up|conservation/.test(description)) return `${IMAGE_ROOT}environment.jpg`;
  if (/food|ration|nutrition|meal/.test(description)) return `${IMAGE_ROOT}food-assistance.jpg`;
  if (/education|student|school|scholarship|literacy/.test(description)) return `${IMAGE_ROOT}education.jpg`;
  if (/medical|health|clinic|doctor|medicine|vaccin/.test(description) || camp?.type === "Medical") return `${IMAGE_ROOT}healthcare.jpg`;
  return `${IMAGE_ROOT}volunteer-outreach.jpg`;
}
