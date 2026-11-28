"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { LayoutDashboard, LogOut, Moon, Sun } from "lucide-react";
import { toast } from "sonner";
import { errorText, useAuth } from "../lib/auth";
import { Brand, ErrorState, Loading } from "./ui";

export function Shell({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!auth.loading && !auth.error && !auth.user)
      router.replace(
        `/login?next=${encodeURIComponent(pathname + window.location.search)}`,
      );
  }, [auth.loading, auth.error, auth.user, pathname, router]);
  async function end(all: boolean) {
    setBusy(true);
    try {
      await auth.logout(all);
      router.replace("/login");
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setBusy(false);
    }
  }
  if (auth.loading)
    return (
      <div className="center">
        <Loading label="Checking your session…" />
      </div>
    );
  if (auth.error)
    return (
      <div className="center">
        <ErrorState error={auth.error} retry={() => void auth.reload()} />
      </div>
    );
  if (!auth.user)
    return (
      <div className="center">
        <Loading label="Redirecting to sign in…" />
      </div>
    );
  return (
    <div className="app-shell">
      <header className="app-header">
        <Brand />
        <nav>
          <Link href="/dashboard">
            <LayoutDashboard size={16} /> Dashboard
          </Link>
          {pathname.startsWith("/sessions/") && (
            <span className="nav-current">Workspace</span>
          )}
        </nav>
        <div className="header-end">
          <button
            className="icon"
            aria-label="Toggle theme"
            onClick={auth.toggleTheme}
          >
            {auth.light ? <Moon size={17} /> : <Sun size={17} />}
          </button>
          <details className="profile">
            <summary aria-label="Profile actions">
              <span className="avatar">
                {auth.user.displayName.slice(0, 2).toUpperCase()}
              </span>
              <span>{auth.user.displayName}</span>
            </summary>
            <div className="profile-menu">
              <p>{auth.user.email}</p>
              <button disabled={busy} onClick={() => void end(false)}>
                <LogOut size={15} /> Sign out
              </button>
              <button disabled={busy} onClick={() => void end(true)}>
                Sign out everywhere
              </button>
            </div>
          </details>
        </div>
      </header>
      <main>{children}</main>
    </div>
  );
}
