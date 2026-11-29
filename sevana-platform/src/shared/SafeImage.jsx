import { useState } from "react";
import { hasImageSource } from "./imageSource";

export default function SafeImage({ src, alt = "", className = "", fallbackSrc = "" }) {
  const [failedSource, setFailedSource] = useState(null);
  const normalizedSource = hasImageSource(src) ? src.trim() : "";
  const normalizedFallback = hasImageSource(fallbackSrc) ? fallbackSrc.trim() : "";
  const activeSource = normalizedSource && failedSource !== normalizedSource
    ? normalizedSource
    : normalizedFallback && failedSource !== normalizedFallback
      ? normalizedFallback
      : "";

  if (!activeSource) {
    return (
      <div
        className={`safe-image-placeholder ${className}`.trim()}
        role={alt ? "img" : undefined}
        aria-label={alt || undefined}
        aria-hidden={alt ? undefined : true}
        style={{ backgroundColor: "var(--color-border, #e5e7eb)" }}
      />
    );
  }

  return (
    <img
      src={activeSource}
      alt={alt}
      className={className}
      onError={() => setFailedSource(activeSource)}
    />
  );
}
