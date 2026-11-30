import { getViewer } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db/pool";
import { AppError } from "@/lib/errors";
import { idRoute } from "@/lib/http";
import { getMedia } from "@/lib/listings/media";

/**
 * Serve optimised WebP listing media.
 *
 * Visibility is checked on every request BEFORE ETag comparison so a deleted
 * or expired listing's media returns 404 immediately even if a client sends a
 * warmed If-None-Match header.
 */
export const GET = idRoute(async (request: Request, id: string) => {
  const db = getDb();
  const viewer = await getViewer(db, request.headers);
  const media = await getMedia(db, id, viewer);
  if (!media) throw new AppError("not_found", "Image not found.");

  const securityHeaders = {
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'",
  };

  if (!media.isPublic) {
    return new Response(new Uint8Array(media.bytes), {
      headers: {
        "content-type": media.contentType,
        "cache-control": "private, no-store",
        ...securityHeaders,
      },
    });
  }

  const etag = `"${media.sha256}"`;
  const ifNoneMatch = request.headers.get("if-none-match");
  if (ifNoneMatch && ifNoneMatch.split(",").some((t) => t.trim() === etag || t.trim() === `W/${etag}`)) {
    return new Response(null, {
      status: 304,
      headers: {
        etag,
        "cache-control": "public, max-age=0, must-revalidate",
        ...securityHeaders,
      },
    });
  }

  return new Response(new Uint8Array(media.bytes), {
    headers: {
      "content-type": media.contentType,
      etag,
      "cache-control": "public, max-age=0, must-revalidate",
      ...securityHeaders,
    },
  });
});
