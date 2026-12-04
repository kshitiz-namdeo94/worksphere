'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';
import { useAuth } from '../../lib/auth';

/** Role-based layout: protects pages (redirects to /login when signed out)
 *  and shows different navigation per role. This is UI only — the API
 *  enforces authorisation on every request. */
export default function AppLayout({ children }: { children: ReactNode }) {
  const { user, role, logout, loading } = useAuth();
  const router = useRouter();
  useEffect(() => { if (!loading && !user) router.push('/login'); }, [loading, user, router]);
  if (loading || !user) return <main className="p-6">Loading…</main>;
  const isAdmin = role === 'platform_admin' || role === 'org_owner';
  return (
    <div className="min-h-screen">
      <header className="border-b bg-white">
        <nav className="mx-auto flex max-w-5xl items-center gap-6 px-6 py-3" aria-label="Main">
          <Link href="/dashboard" className="font-bold">WorkSphere</Link>
          <Link href="/dashboard">Dashboard</Link>
          <Link href="/projects">Projects</Link>
          {isAdmin ? <Link href="/dashboard">Admin</Link> : null}
          <span className="ml-auto text-sm text-slate-600">{user.email} · {role}</span>
          <button onClick={() => { logout(); router.push('/login'); }} className="text-sm text-blue-700 underline">Sign out</button>
        </nav>
      </header>
      <main className="mx-auto max-w-5xl px-6 py-8">{children}</main>
    </div>
  );
}
