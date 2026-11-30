import { getViewer } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db/pool";
import { AppError } from "@/lib/errors";
import { idRoute } from "@/lib/http";
import { getLogo } from "@/lib/listings/logos";

export const GET = idRoute(async (request: Request, id: string) => {
  const db = getDb();
  const logo = await getLogo(db, id, await getViewer(db, request.headers));
  if (!logo) throw new AppError("not_found", "Logo not found.");
  return new Response(new Uint8Array(logo.bytes), {
    headers: {
      "content-type": logo.contentType,
      // Caches must come back to the origin every time, so a logo stops being
      // served as soon as its listing is hidden. Owner/admin previews are
      // never stored at all.
      "cache-control": logo.isPublic ? "no-cache" : "private, no-store",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'",
    },
  });
});
