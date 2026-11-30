import { getViewer } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db/pool";
import { json, route } from "@/lib/http";

export const GET = route(async (request: Request) => {
  const viewer = await getViewer(getDb(), request.headers);
  // List the fields: the email hash is a database identifier, not account data.
  return json({
    viewer: viewer && {
      email: viewer.email,
      isAdmin: viewer.isAdmin,
      isApprovedParent: viewer.isApprovedParent,
      businessId: viewer.businessId,
    },
  });
});
