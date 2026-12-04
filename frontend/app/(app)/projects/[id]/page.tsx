'use client';
import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { apiFetch, type Attachment, type Project, type Task } from '../../../../lib/api';
import TaskCard from '../../../../components/TaskCard';

const ATTACHMENT_TYPES = [
  'image/png', 'image/jpeg', 'image/webp',
  'application/pdf', 'text/plain', 'text/csv',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
] as const;

export default function ProjectDetailPage() {
  const params = useParams<{ id: string }>();
  const [project, setProject] = useState<Project | null>(null);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [title, setTitle] = useState('');
  // Step 2 filters/search/sort, wired to GET /projects/:id/tasks
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [priority, setPriority] = useState('');
  const [sort, setSort] = useState('created_at:asc');
  // Selected task: subtasks + attachments (Step 2)
  const [selectedId, setSelectedId] = useState('');
  const [selected, setSelected] = useState<Task | null>(null);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [fileName, setFileName] = useState('');
  const [contentType, setContentType] = useState<string>(ATTACHMENT_TYPES[3]);
  const [sizeBytes, setSizeBytes] = useState('');

  const loadTasks = useCallback(async () => {
    if (!params.id) return;
    const q = new URLSearchParams();
    if (search) q.set('search', search);
    if (status) q.set('status', status);
    if (priority) q.set('priority', priority);
    const [sortBy, sortOrder] = sort.split(':');
    q.set('sortBy', sortBy); q.set('sortOrder', sortOrder);
    const qs = q.toString();
    setTasks(await apiFetch<Task[]>(`/projects/${params.id}/tasks${qs ? `?${qs}` : ''}`));
  }, [params.id, search, status, priority, sort]);

  useEffect(() => {
    if (!params.id) return;
    setLoading(true);
    apiFetch<Project>(`/projects/${params.id}`).then(setProject)
      .catch((err: Error) => setError(err.message)).finally(() => setLoading(false));
  }, [params.id]);

  // Tasks load once the project is known, and again whenever a filter changes.
  useEffect(() => { if (project) loadTasks().catch((err: Error) => setError(err.message)); }, [loadTasks, project]);

  async function loadSelected(taskId: string) {
    setSelectedId(taskId);
    if (!taskId) { setSelected(null); setAttachments([]); return; }
    const detail = await apiFetch<Task>(`/tasks/${taskId}`);
    setSelected(detail);
    setAttachments(await apiFetch<Attachment[]>(`/tasks/${taskId}/attachments`));
  }

  async function createTask(e: React.FormEvent) {
    e.preventDefault();
    const t = await apiFetch<Task>(`/projects/${params.id}/tasks`, { method: 'POST', body: JSON.stringify({ title }) });
    setTasks((prev) => [...prev, t]); setTitle('');
  }
  async function deleteTask(taskId: string) {
    if (!window.confirm('Delete this task and its subtasks?')) return;
    await apiFetch(`/tasks/${taskId}`, { method: 'DELETE' });
    setTasks((prev) => prev.filter((t) => t.id !== taskId));
    if (selectedId === taskId) { setSelectedId(''); setSelected(null); setAttachments([]); }
  }
  async function addAttachment(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedId) return;
    const a = await apiFetch<Attachment>(`/tasks/${selectedId}/attachments`, {
      method: 'POST',
      body: JSON.stringify({ fileName, contentType, sizeBytes: Number(sizeBytes) }),
    });
    setAttachments((prev) => [...prev, a]); setFileName(''); setSizeBytes('');
  }
  async function deleteAttachment(attachmentId: string) {
    if (!selectedId) return;
    await apiFetch(`/tasks/${selectedId}/attachments/${attachmentId}`, { method: 'DELETE' });
    setAttachments((prev) => prev.filter((a) => a.id !== attachmentId));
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

      <div className="mt-6 flex flex-wrap gap-2">
        <input aria-label="Search tasks" placeholder="Search tasks…" value={search} onChange={(e) => setSearch(e.target.value)} className="rounded border px-3 py-2" />
        <select aria-label="Filter by status" value={status} onChange={(e) => setStatus(e.target.value)} className="rounded border px-3 py-2">
          <option value="">All statuses</option>
          <option value="todo">To do</option>
          <option value="in_progress">In progress</option>
          <option value="in_review">In review</option>
          <option value="done">Done</option>
          <option value="blocked">Blocked</option>
        </select>
        <select aria-label="Filter by priority" value={priority} onChange={(e) => setPriority(e.target.value)} className="rounded border px-3 py-2">
          <option value="">All priorities</option>
          <option value="low">Low</option>
          <option value="medium">Medium</option>
          <option value="high">High</option>
          <option value="urgent">Urgent</option>
        </select>
        <select aria-label="Sort tasks" value={sort} onChange={(e) => setSort(e.target.value)} className="rounded border px-3 py-2">
          <option value="created_at:asc">Oldest first</option>
          <option value="created_at:desc">Newest first</option>
          <option value="due_date:asc">Due date (earliest)</option>
          <option value="due_date:desc">Due date (latest)</option>
        </select>
      </div>

      <div className="mt-6 grid gap-3 md:grid-cols-2">
        {tasks.map((t) => (
          <div key={t.id}>
            <TaskCard task={t} />
            <div className="mt-1 flex gap-2">
              <button onClick={() => loadSelected(t.id)} className="text-sm text-blue-700 underline">Details &amp; attachments</button>
              <button onClick={() => deleteTask(t.id)} className="text-sm text-red-700 underline">Delete</button>
            </div>
          </div>
        ))}
      </div>
      {tasks.length === 0 ? <p className="mt-4 text-slate-500">No tasks match these filters.</p> : null}

      {selected ? (
        <section className="mt-8 rounded border bg-white p-4">
          <h2 className="text-lg font-semibold">Task: {selected.title}</h2>
          {selected.subtasks && selected.subtasks.length > 0 ? (
            <div className="mt-2">
              <h3 className="font-medium">Subtasks</h3>
              <ul className="list-disc pl-5 text-sm">{selected.subtasks.map((s) => <li key={s.id}>{s.title} — {s.status}</li>)}</ul>
            </div>
          ) : <p className="mt-2 text-sm text-slate-500">No subtasks.</p>}
          <h3 className="mt-4 font-medium">Attachments (metadata only — files themselves are stored in a later step)</h3>
          {attachments.length === 0 ? <p className="mt-1 text-sm text-slate-500">No attachments yet.</p> : (
            <ul className="mt-1 space-y-1 text-sm">
              {attachments.map((a) => (
                <li key={a.id} className="flex items-center gap-2">
                  <span>{a.fileName} ({a.contentType ?? 'unknown type'}{a.sizeBytes ? `, ${a.sizeBytes} bytes` : ''})</span>
                  <button onClick={() => deleteAttachment(a.id)} className="text-red-700 underline">Delete</button>
                </li>
              ))}
            </ul>
          )}
          <form onSubmit={addAttachment} className="mt-3 flex flex-wrap gap-2">
            <input aria-label="Attachment file name" placeholder="File name, e.g. brief.pdf" value={fileName} onChange={(e) => setFileName(e.target.value)} required className="flex-1 rounded border px-3 py-2" />
            <select aria-label="Attachment type" value={contentType} onChange={(e) => setContentType(e.target.value)} className="rounded border px-3 py-2">
              {ATTACHMENT_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
            <input aria-label="Attachment size in bytes" type="number" min={1} max={10485760} placeholder="Size (bytes)" value={sizeBytes} onChange={(e) => setSizeBytes(e.target.value)} required className="w-36 rounded border px-3 py-2" />
            <button className="rounded bg-slate-900 px-4 py-2 text-white">Add attachment</button>
          </form>
        </section>
      ) : null}
    </div>
  );
}
