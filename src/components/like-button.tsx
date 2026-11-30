"use client";

import { useFormStatus } from "react-dom";

function Heart({ filled }: { filled: boolean }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"
        fill={filled ? "currentColor" : "none"}
        stroke="currentColor"
        strokeWidth="2"
      />
    </svg>
  );
}

export function LikeSubmitButton({
  liked,
  listingName,
}: {
  liked: boolean;
  listingName: string;
}) {
  const { pending } = useFormStatus();
  return (
    <button
      className={liked ? "like is-liked" : "like"}
      type="submit"
      disabled={pending}
      aria-busy={pending || undefined}
      aria-pressed={liked ? "true" : "false"}
      aria-label={liked ? `Liked. Unlike ${listingName}` : `Like ${listingName}`}
    >
      <Heart filled={liked} />
      {pending ? "Saving…" : liked ? "Liked" : "Like"}
    </button>
  );
}
