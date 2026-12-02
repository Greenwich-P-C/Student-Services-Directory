import type { Metadata } from "next";
import Link from "next/link";
import { ListingEditor } from "@/components/listing-editor";
import { listCategories } from "@/lib/admin/categories";
import { isFreeListingsMode } from "@/lib/config";
import { WWCC_CONDITION_TEXT } from "@/lib/copy";
import { TIER_PRICES_AUD } from "@/lib/payments/pay-url";
import { requireEmailSignedIn } from "@/lib/page";

export const metadata: Metadata = { title: "Add a listing" };

export default async function NewListingPage() {
  const { db } = await requireEmailSignedIn("/business/listings/new");
  const categories = await listCategories(db);
  const freeMode = isFreeListingsMode();
  return (
    <div className="page page-narrow">
      <p>
        <Link href="/business">← Your listings</Link>
      </p>
      <h1>Add a listing</h1>
      <p className="lede">
        {freeMode
          ? "Listings are free for the current school year. It stays hidden until a P&C admin approves it."
          : "It stays hidden until a P&C admin approves it and it is paid for (not-for-profits are free)."}
      </p>
      <ListingEditor
        listingId={null}
        categories={categories}
        wwccText={WWCC_CONDITION_TEXT}
        prices={TIER_PRICES_AUD}
        freeMode={freeMode}
        initial={{
          name: "",
          categoryId: null,
          description: "",
          area: "",
          contactEmail: null,
          contactPhone: null,
          website: null,
          logoId: null,
          logoMediaId: null,
          bannerMediaId: null,
          tileMediaId: null,
          abn: null,
          notForProfit: false,
          tier: "standard",
          yearMin: null,
          yearMax: null,
          byAppointment: false,
          wwccConditionAccepted: false,
          sessions: [],
        }}
      />
    </div>
  );
}
