'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { apiFetch, type OrgWithRole, type Project } from '../../../lib/api';
import { useAuth } from '../../../lib/auth';

export default function DashboardPage() {
  const { setRole } = useAuth();
  const [orgs, setOrgs] = useState<OrgWithRole[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [orgName, setOrgName] = useState('');
  const [orgSlug, setOrgSlug] = useState('');

  async function load() {
    setLoading(true); setError('');
    try {
      const list = await apiFetch<OrgWithRole[]>('/organizations');
      setOrgs(list);
      if (list[0]) { setRole(list[0].role); const ps = await apiFetch<Project[]>(`/organizations/${list[0].org.id}/projects`); setProjects(ps); }
    } catch (err) { setError(err instanceof Error ? err.message : 'Failed to load'); }
    finally { setLoading(false); }
  }
  useEffect(() => { void load(); }, []);

  async function createOrg(e: React.FormEvent) {
    e.preventDefault();
    await apiFetch('/organizations', { method: 'POST', body: JSON.stringify({ name: orgName, slug: orgSlug }) });
    setOrgName(''); setOrgSlug(''); await load();
  }
  if (loading) return <p>Loading…</p>;
  if (error) return <p role="alert" className="text-red-600">{error}</p>;
  if (orgs.length === 0) {
    return (
      <div>
        <h1 className="text-2xl font-bold">Welcome to WorkSphere</h1>
        <p className="mt-2 text-slate-600">Create your first organisation to get started.</p>
        <form onSubmit={createOrg} className="mt-4 space-y-3 rounded border bg-white p-4">
          <input aria-label="Organisation name" placeholder="Organisation name" value={orgName} onChange={(e) => setOrgName(e.target.value)} required className="w-full rounded border px-3 py-2" />
          <input aria-label="Slug" placeholder="slug-like-this" value={orgSlug} onChange={(e) => setOrgSlug(e.target.value)} required className="w-full rounded border px-3 py-2" />
          <button className="rounded bg-slate-900 px-4 py-2 text-white">Create organisation</button>
        </form>
      </div>
    );
  }
  return (
    <div>
      <h1 className="text-2xl font-bold">Dashboard</h1>
      <p className="mt-1 text-slate-600">Organisations: {orgs.map((o) => `${o.org.name} (${o.role})`).join(', ')}</p>
      <h2 className="mt-6 text-lg font-semibold">Projects</h2>
      {projects.length === 0 ? <p className="mt-2 text-slate-500">No projects yet — create one from the Projects page.</p> : (
        <ul className="mt-2 space-y-2">{projects.map((p) => (
          <li key={p.id} className="rounded border bg-white p-4"><Link href={`/projects/${p.id}`} className="font-medium text-blue-700 underline">{p.name}</Link><p className="text-sm text-slate-600">{p.description ?? ''}</p></li>
        ))}</ul>
      )}
    </div>
  );
}
