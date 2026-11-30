import Link from "next/link";

const TABS = [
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
  flash,
  children,
}: {
  current: string;
  isAdmin: boolean;
  title: string;
  flash?: { ok?: string; error?: string };
  children: React.ReactNode;
}) {
  if (!isAdmin) {
    return (
      <div className="page page-narrow">
        <h1>Admins only</h1>
        <p className="lede">This part of the directory is for P&amp;C admins. Your email isn&rsquo;t on the admin list.</p>
        <p>
          <Link href="/">Back to the directory</Link>
        </p>
      </div>
    );
  }
  return (
    <div className="page">
      <p className="kicker muted">P&amp;C admin</p>
      <h1>{title}</h1>
      <nav aria-label="Admin sections">
        <ul className="tabs">
          {TABS.map((t) => (
            <li key={t.href}>
              <Link href={t.href} aria-current={t.href === current ? "page" : undefined}>
                {t.label}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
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
  );
}

export function flashFrom(params: Record<string, string | string[] | undefined>) {
  return {
    ok: typeof params.ok === "string" ? params.ok : undefined,
    error: typeof params.error === "string" ? params.error : undefined,
  };
}
