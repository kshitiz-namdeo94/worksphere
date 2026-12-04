'use client';
import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { apiFetch, type Project, type Task } from '../../../../lib/api';
import TaskCard from '../../../../components/TaskCard';

export default function ProjectDetailPage() {
  const params = useParams<{ id: string }>();
  const [project, setProject] = useState<Project | null>(null);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [title, setTitle] = useState('');

  useEffect(() => {
    if (!params.id) return;
    apiFetch<Project>(`/projects/${params.id}`).then(setProject)
      .then(() => apiFetch<Task[]>(`/projects/${params.id}/tasks`)).then(setTasks)
      .catch((err: Error) => setError(err.message)).finally(() => setLoading(false));
  }, [params.id]);

  async function createTask(e: React.FormEvent) {
    e.preventDefault();
    const t = await apiFetch<Task>(`/projects/${params.id}/tasks`, { method: 'POST', body: JSON.stringify({ title }) });
    setTasks((prev) => [...prev, t]); setTitle('');
  }
  if (loading) return <p>Loading…</p>;
  if (error) return <p role="alert" className="text-red-600">{error}</p>;
  if (!project) return <p>Project not found.</p>;
  return (
    <div>
      <h1 className="text-2xl font-bold">{project.name}</h1>
      <p className="mt-1 text-slate-600">{project.description ?? ''}</p>
      <form onSubmit={createTask} className="mt-6 flex gap-2">
        <input aria-label="New task title" placeholder="New task title" value={title} onChange={(e) => setTitle(e.target.value)} required className="flex-1 rounded border px-3 py-2" />
        <button className="rounded bg-slate-900 px-4 py-2 text-white">Add task</button>
      </form>
      <div className="mt-6 grid gap-3 md:grid-cols-2">{tasks.map((t) => <TaskCard key={t.id} task={t} />)}</div>
      {tasks.length === 0 ? <p className="mt-4 text-slate-500">No tasks yet.</p> : null}
    </div>
  );
}
