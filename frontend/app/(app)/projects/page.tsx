'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { apiFetch, type OrgWithRole, type Project } from '../../../lib/api';
import ProjectForm, { type ProjectFormValues } from '../../../components/ProjectForm';

export default function ProjectsPage() {
  const [org, setOrg] = useState<OrgWithRole | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    apiFetch<OrgWithRole[]>('/organizations').then(async (list) => {
      if (!list[0]) { setLoading(false); return; }
      setOrg(list[0]);
      setProjects(await apiFetch<Project[]>(`/organizations/${list[0].org.id}/projects`));
    }).catch((err: Error) => setError(err.message)).finally(() => setLoading(false));
  }, []);

  async function create(v: ProjectFormValues) {
    if (!org) return;
    setSubmitting(true);
    try {
      const p = await apiFetch<Project>(`/organizations/${org.org.id}/projects`, { method: 'POST', body: JSON.stringify(v) });
      setProjects((prev) => [p, ...prev]);
    } catch (err) { setError(err instanceof Error ? err.message : 'Failed to create project'); }
    finally { setSubmitting(false); }
  }
  if (loading) return <p>Loading…</p>;
  if (!org) return <p>No organisation yet. Create one from the <Link href="/dashboard" className="text-blue-700 underline">dashboard</Link>.</p>;
  return (
    <div>
      <h1 className="text-2xl font-bold">Projects</h1>
      {error ? <p role="alert" className="mt-2 text-red-600">{error}</p> : null}
      <div className="mt-4"><ProjectForm onSubmit={create} submitting={submitting} /></div>
      <ul className="mt-6 space-y-2">{projects.map((p) => (
        <li key={p.id} className="rounded border bg-white p-4"><Link href={`/projects/${p.id}`} className="font-medium text-blue-700 underline">{p.name}</Link></li>
      ))}</ul>
      {projects.length === 0 ? <p className="mt-4 text-slate-500">No projects yet.</p> : null}
    </div>
  );
}
