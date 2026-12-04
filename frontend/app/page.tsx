import Link from 'next/link';

export default function Home() {
  return (
    <main className="mx-auto max-w-3xl px-6 py-16">
      <h1 className="text-4xl font-bold">WorkSphere</h1>
      <p className="mt-4 text-lg text-slate-600">
        Multi-tenant project management &amp; workflow automation. Plan projects,
        assign work, collaborate, and track delivery — each organisation sees only its own data.
      </p>
      <div className="mt-8 flex gap-4">
        <Link href="/login" className="rounded bg-slate-900 px-4 py-2 text-white">Sign in</Link>
        <Link href="/dashboard" className="rounded border px-4 py-2">Open dashboard</Link>
      </div>
      <p className="mt-8 text-sm text-slate-500">Step 1 foundation: Next.js frontend, Express API, FastAPI analytics, PostgreSQL schema.</p>
    </main>
  );
}
