import Link from "next/link";
import { signOut } from "@/app/actions/auth";
import "@/app/(dynamic)/admin/admin.css";
import { AdminNav, type AdminTab } from "@/components/admin-nav";

const TABS: AdminTab[] = [
  { href: "/admin", label: "Approvals" },
  { href: "/admin/listings", label: "Listings & payments" },
  { href: "/admin/calendar", label: "Calendar" },
  { href: "/admin/categories", label: "Categories" },
  { href: "/admin/allowlist", label: "Parent allowlist" },
  { href: "/admin/admins", label: "Admins" },
];

export function AdminShell({
  current,
  isAdmin,
  title,
  lede,
  pendingCount,
  headerActions,
  flash,
  children,
  returnTo,
}: {
  current: string;
  /** The page to come back to after signing in, when it isn't the tab itself. */
  returnTo?: string;
  isAdmin: boolean;
  title: string;
  lede?: React.ReactNode;
  pendingCount?: number;
  headerActions?: React.ReactNode;
  flash?: { ok?: string; error?: string };
  children: React.ReactNode;
}) {
  if (!isAdmin) {
    return (
      <div className="page page-narrow">
        <div className="admin-denied box">
          <span className="admin-denied-badge" aria-hidden="true">
            P&amp;C Admin
          </span>
          <h1>Admins only</h1>
          <p className="lede">
            This part of the directory is for Greenwich Public School P&amp;C admins. This sign-in isn&rsquo;t on the
            admin list.
          </p>
          <p>
            A P&amp;C admin whose WhatsApp number was just added: sign out, then sign in again with WhatsApp. An
            earlier WhatsApp sign-in doesn&rsquo;t count. You can also{" "}
            <Link href={`/sign-in/email?next=${encodeURIComponent(returnTo ?? current)}`} prefetch={false}>
              sign in with your admin email
            </Link>
            .
          </p>
          <div className="actions-row">
            <Link className="btn" href="/">
              Back to the directory
            </Link>
            <form action={signOut}>
              <button className="btn btn-secondary" type="submit">
                Sign out
              </button>
            </form>
          </div>
        </div>
      </div>
    );
  }

  return (
    <>
      <div className="admin-toolbar">
        <div className="admin-toolbar-inner">
          <div className="admin-toolbar-top">
            <span className="admin-brand-pill">
              <span className="admin-brand-dot" aria-hidden="true" />
              P&amp;C Admin Console
            </span>
            <Link className="admin-back-public" href="/" prefetch={false}>
              View directory <span aria-hidden="true">↗</span>
            </Link>
          </div>
          <AdminNav tabs={TABS} current={current} pendingCount={pendingCount} />
        </div>
      </div>

      <div className="page admin-page">
        <header className="admin-page-head">
          <div className="admin-page-head-text">
            <h1>{title}</h1>
            {lede && <p className="lede">{lede}</p>}
          </div>
          {headerActions && <div className="admin-page-head-actions">{headerActions}</div>}
        </header>

        {flash?.ok && (
          <p className="flash flash-ok" role="status">
            {flash.ok}
          </p>
        )}
        {flash?.error && (
          <p className="flash flash-error" role="alert">
            {flash.error}
          </p>
        )}

        {children}
      </div>
    </>
  );
}

export function flashFrom(params: Record<string, string | string[] | undefined>) {
  return {
    ok: typeof params.ok === "string" ? params.ok : undefined,
    error: typeof params.error === "string" ? params.error : undefined,
  };
}
