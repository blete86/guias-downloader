import { useEffect, useMemo, useState } from "react";
import { getCoverImageFallbacks } from "../lib/steamGridDb";

export default function SafeCoverImage({
  src,
  width = 0,
  alt = "",
  className = "",
  onAllFailed,
  ...rest
}) {
  const candidates = useMemo(() => getCoverImageFallbacks(src, { width }), [src, width]);
  const [idx, setIdx] = useState(0);

  useEffect(() => {
    setIdx(0);
  }, [src, width]);

  if (!candidates.length || idx >= candidates.length) {
    return null;
  }

  const activeUrl = candidates[idx];

  return (
    <img
      {...rest}
      src={activeUrl}
      alt={alt}
      referrerPolicy="no-referrer"
      className={className}
      onError={() => {
        if (idx + 1 < candidates.length) {
          setIdx(idx + 1);
        } else {
          setIdx(candidates.length);
          onAllFailed?.(src);
        }
      }}
    />
  );
}
