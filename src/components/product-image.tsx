"use client";

import { useEffect, useRef, useState } from "react";

type Props = { src: string | null; alt: string; letter: string; imageClassName: string; fallbackClassName: string };

/** Product photo that falls back to the brand's first letter when there is no image or the link is broken. */
export function ProductImage({ src, alt, letter, imageClassName, fallbackClassName }: Props) {
  const [failed, setFailed] = useState(false);
  const ref = useRef<HTMLImageElement>(null);
  // A server-rendered image can fail before React attaches onError, so check once on mount too.
  useEffect(() => {
    const image = ref.current;
    if (image && image.complete && image.naturalWidth === 0) setFailed(true);
  }, [src]);
  if (!src || failed) return <div className={fallbackClassName}>{letter.slice(0, 1) || "?"}</div>;
  return <img ref={ref} src={src} alt={alt} className={imageClassName} onError={() => setFailed(true)} />;
}
