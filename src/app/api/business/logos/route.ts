import { requireEmailViewer } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db/pool";
import { AppError } from "@/lib/errors";
import { json, route } from "@/lib/http";
import { LOGO_MAX_BYTES, uploadLogo } from "@/lib/listings/logos";

/** Upload a logo as the raw request body (PNG, JPEG or WebP, at most 200 KB). */
export const POST = route(async (request: Request) => {
  const db = getDb();
  const viewer = await requireEmailViewer(db, request.headers);
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > LOGO_MAX_BYTES) throw new AppError("bad_request", "Logos can be at most 200 KB.");
  const bytes = new Uint8Array(await request.arrayBuffer());
  const id = await uploadLogo(db, viewer.email, bytes);
  return json({ ok: true, logoId: id }, { status: 201 });
});
