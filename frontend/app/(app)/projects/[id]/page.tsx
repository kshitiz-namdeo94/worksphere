'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from 'next/navigation';
import { io, type Socket } from 'socket.io-client';
import { ApiError, API_ORIGIN, apiFetch, downloadAttachment, uploadAttachment, type Attachment, type CycleTime, type Delivery, type Project, type ProjectHealth, type Task, type Workload } from '../../../../lib/api';
import TaskCard from '../../../../components/TaskCard';

/** Payload broadcast by the API over Socket.IO (see openapi.yaml realtime section). */
interface RealtimePayload {
  organizationId: string;
  projectId: string;
  taskId?: string;
  actorId: string;
  version?: number;
  at: string;
}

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
  // Task edit (Step 8): title + status, saved with optimistic locking —
  // the task's current version is sent, so a stale edit is rejected 409
  // instead of silently overwriting someone else's change (capstone rule).
  const [editTitle, setEditTitle] = useState('');
  const [editStatus, setEditStatus] = useState('');
  const [editMessage, setEditMessage] = useState('');
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [fileName, setFileName] = useState('');
  const [contentType, setContentType] = useState<string>(ATTACHMENT_TYPES[3]);
  const [sizeBytes, setSizeBytes] = useState('');
  // Attachment file bytes (Step 5): upload/download per attachment, with
  // the API's size/type errors shown inline.
  const [attachmentMessage, setAttachmentMessage] = useState('');
  const [uploadingId, setUploadingId] = useState('');
  const [downloadingId, setDownloadingId] = useState('');
  // Analytics (Step 3): org-scoped, fetched once the project (and its org id) is known.
  const [analytics, setAnalytics] = useState<{ health: ProjectHealth; workload: Workload; cycleTime: CycleTime; delivery: Delivery } | null>(null);
  const [analyticsLoading, setAnalyticsLoading] = useState(false);
  const [analyticsError, setAnalyticsError] = useState('');
  // Live updates (Step 4): Socket.IO connection state + transient notice.
  const [liveStatus, setLiveStatus] = useState<'connecting' | 'live' | 'offline'>('connecting');
  const [liveNotice, setLiveNotice] = useState('');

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

  // Analytics: all four org-scoped endpoints in parallel, once the project is loaded.
  // A failure (e.g. 503 ANALYTICS_UNAVAILABLE when the analytics service is down)
  // only shows a friendly note here — the rest of the page keeps working.
  useEffect(() => {
    if (!project) return;
    let cancelled = false;
    setAnalyticsLoading(true);
    setAnalyticsError('');
    setAnalytics(null);
    Promise.all([
      apiFetch<ProjectHealth>(`/organizations/${project.organizationId}/analytics/project-health`),
      apiFetch<Workload>(`/organizations/${project.organizationId}/analytics/workload`),
      apiFetch<CycleTime>(`/organizations/${project.organizationId}/analytics/cycle-time`),
      apiFetch<Delivery>(`/organizations/${project.organizationId}/analytics/delivery`),
    ]).then(([health, workload, cycleTime, delivery]) => {
      if (!cancelled) setAnalytics({ health, workload, cycleTime, delivery });
    }).catch((err: Error) => {
      if (!cancelled) setAnalyticsError(err instanceof ApiError && err.status === 503 ? 'Analytics is currently unavailable — please try again later.' : err.message);
    }).finally(() => { if (!cancelled) setAnalyticsLoading(false); });
    return () => { cancelled = true; };
  }, [project]);

  async function loadSelected(taskId: string) {
    setSelectedId(taskId);
    if (!taskId) { setSelected(null); setAttachments([]); return; }
    const detail = await apiFetch<Task>(`/tasks/${taskId}`);
    setSelected(detail);
    setEditTitle(detail.title);
    setEditStatus(detail.status);
    setEditMessage('');
    setAttachments(await apiFetch<Attachment[]>(`/tasks/${taskId}/attachments`));
  }

  async function saveTaskEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!selected) return;
    setEditMessage('');
    try {
      const updated = await apiFetch<Task>(`/tasks/${selected.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ title: editTitle, status: editStatus, version: selected.version }),
      });
      setSelected(updated);
      setTasks((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
      setEditMessage('Task updated.');
    } catch (err) {
      // 409 STALE_TASK_VERSION: someone else changed the task first.
      // The edit is rejected, not silently applied over their change.
      setEditMessage(err instanceof ApiError && err.status === 409
        ? 'This task was changed by someone else — reload the page and try again.'
        : err instanceof Error ? err.message : 'Could not save this task.');
    }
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
  async function uploadFile(attachmentId: string, file: File | undefined) {
    if (!selectedId || !file) return;
    setAttachmentMessage('');
    setUploadingId(attachmentId);
    try {
      const updated = await uploadAttachment(selectedId, attachmentId, file);
      setAttachments((prev) => prev.map((a) => (a.id === attachmentId ? updated : a)));
      setAttachmentMessage(`Uploaded ${file.name}.`);
    } catch (err) {
      setAttachmentMessage(err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setUploadingId('');
    }
  }
  async function downloadFile(a: Attachment) {
    if (!selectedId) return;
    setAttachmentMessage('');
    setDownloadingId(a.id);
    try {
      const blob = await downloadAttachment(selectedId, a.id);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = a.fileName;
      link.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      // 404 here means the attachment is metadata-only so far — no bytes stored yet.
      setAttachmentMessage(err instanceof ApiError && err.status === 404
        ? `No file stored for ${a.fileName} yet — upload a file first.`
        : err instanceof Error ? err.message : 'Download failed.');
    } finally {
      setDownloadingId('');
    }
  }

  // Refs so the socket handlers below always call the latest loaders
  // without re-creating the socket connection on every render.
  const loadTasksRef = useRef(loadTasks);
  loadTasksRef.current = loadTasks;
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;
  const loadSelectedRef = useRef(loadSelected);
  loadSelectedRef.current = loadSelected;

  // Live updates (Step 4): join the project room and refresh on task events.
  // Best-effort only — if the realtime server is unreachable the page keeps
  // working exactly as before via normal fetching. Reconnects use the
  // socket.io-client defaults; only the indicator reflects the state.
  useEffect(() => {
    if (!project) return;
    const token = typeof window !== 'undefined' ? localStorage.getItem('ws-access-token') : null;
    if (!token) { setLiveStatus('offline'); return; }
    let socket: Socket;
    let noticeTimer: ReturnType<typeof setTimeout> | null = null;
    const showNotice = (message: string) => {
      setLiveNotice(message);
      if (noticeTimer) clearTimeout(noticeTimer);
      noticeTimer = setTimeout(() => setLiveNotice(''), 4000);
    };
    try {
      socket = io(API_ORIGIN, { auth: { token } });
    } catch {
      setLiveStatus('offline');
      return;
    }
    socket.on('connect', () => {
      setLiveStatus('live');
      socket.emit('join-project', { projectId: params.id });
    });
    socket.on('disconnect', () => setLiveStatus('offline'));
    socket.on('connect_error', () => setLiveStatus('offline'));
    const onTaskEvent = (label: string) => (payload: RealtimePayload) => {
      if (payload.projectId && payload.projectId !== params.id) return;
      showNotice(`${label} — refreshing…`);
      loadTasksRef.current().catch(() => { /* the page already shows its own error state */ });
      if (label === 'Task deleted' && payload.taskId && payload.taskId === selectedIdRef.current) {
        setSelectedId(''); setSelected(null); setAttachments([]);
      }
    };
    socket.on('task:created', onTaskEvent('Task created'));
    socket.on('task:updated', onTaskEvent('Task updated'));
    socket.on('task:deleted', onTaskEvent('Task deleted'));
    socket.on('comment:added', (payload: RealtimePayload) => {
      if (payload.taskId && payload.taskId === selectedIdRef.current) {
        showNotice('New comment — refreshing…');
        loadSelectedRef.current(payload.taskId).catch(() => undefined);
      }
    });
    socket.on('project:updated', (payload: RealtimePayload) => {
      if (payload.projectId && payload.projectId !== params.id) return;
      showNotice('Project updated — refreshing…');
      apiFetch<Project>(`/projects/${params.id}`).then(setProject).catch(() => undefined);
    });
    return () => {
      if (noticeTimer) clearTimeout(noticeTimer);
      socket.disconnect();
    };
    // Only the project identity (org) matters here: re-fetching the project
    // after a project:updated event must not tear the socket down.
  }, [project?.organizationId, params.id]);

  if (loading) return <p>Loading…</p>;
  if (error) return <p role="alert" className="text-red-600">{error}</p>;
  if (!project) return <p>Project not found.</p>;
  return (
    <div>
      <div className="flex items-center gap-3">
        <h1 className="text-2xl font-bold">{project.name}</h1>
        <span
          title={liveStatus === 'live' ? 'Connected — task changes appear automatically' : liveStatus === 'connecting' ? 'Connecting to live updates…' : 'Live updates unavailable — this page still refreshes normally'}
          className="inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs text-slate-600"
        >
          <span className={`h-2 w-2 rounded-full ${liveStatus === 'live' ? 'bg-green-500' : liveStatus === 'connecting' ? 'bg-amber-500' : 'bg-slate-400'}`} />
          {liveStatus === 'live' ? 'Live' : liveStatus === 'connecting' ? 'Connecting…' : 'Offline'}
        </span>
      </div>
      <p className="mt-1 text-slate-600">{project.description ?? ''}</p>
      {liveNotice ? <p role="status" className="mt-2 text-sm text-slate-600">{liveNotice}</p> : null}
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

      <section className="mt-8 rounded border bg-white p-4">
        <h2 className="text-lg font-semibold">Analytics</h2>
        {analyticsLoading ? <p className="mt-2 text-sm text-slate-500">Loading analytics…</p> : null}
        {analyticsError ? <p role="alert" className="mt-2 text-sm text-red-600">{analyticsError} The rest of this page still works.</p> : null}
        {!analyticsLoading && !analyticsError && analytics ? (
          <div className="mt-3 space-y-4">
            <div>
              <h3 className="font-medium">Project health: {analytics.health.health}</h3>
              {analytics.health.total_tasks === 0 ? (
                <p className="mt-1 text-sm text-slate-500">No tasks yet — analytics will appear once tasks are added.</p>
              ) : (
                <p className="mt-1 text-sm text-slate-600">
                  {analytics.health.done_tasks} of {analytics.health.total_tasks} tasks done ({Math.round(analytics.health.completion_rate * 100)}% complete) · {analytics.health.overdue_tasks} overdue
                </p>
              )}
            </div>
            <div>
              <h3 className="font-medium">Workload by assignee</h3>
              {Object.keys(analytics.workload.by_assignee).length === 0 ? (
                <p className="mt-1 text-sm text-slate-500">No tasks assigned yet.</p>
              ) : (
                <ul className="mt-1 space-y-1 text-sm">
                  {Object.entries(analytics.workload.by_assignee).map(([assignee, w]) => (
                    <li key={assignee}>{assignee}: {w.total} tasks · {w.done} done · {w.overdue} overdue</li>
                  ))}
                </ul>
              )}
            </div>
            <div>
              <h3 className="font-medium">Cycle time</h3>
              {analytics.cycleTime.count === 0 ? (
                <p className="mt-1 text-sm text-slate-500">No completed tasks yet — cycle time will appear once tasks are completed.</p>
              ) : (
                <p className="mt-1 text-sm text-slate-600">
                  Average {analytics.cycleTime.average_days ?? '—'} days · median {analytics.cycleTime.median_days ?? '—'} days · {analytics.cycleTime.count} completed tasks
                </p>
              )}
            </div>
            <div>
              <h3 className="font-medium">Delivery</h3>
              {analytics.delivery.total === 0 ? (
                <p className="mt-1 text-sm text-slate-500">No tasks yet — delivery stats will appear once tasks are added.</p>
              ) : (
                <p className="mt-1 text-sm text-slate-600">
                  On-time rate {Math.round(analytics.delivery.on_time_rate * 100)}% · {analytics.delivery.completed} completed · {analytics.delivery.late} late · throughput {analytics.delivery.throughput.last_7_days} in the last 7 days, {analytics.delivery.throughput.last_28_days} in the last 28 days
                </p>
              )}
            </div>
          </div>
        ) : null}
      </section>

      {selected ? (
        <section className="mt-8 rounded border bg-white p-4">
          <h2 className="text-lg font-semibold">Task: {selected.title}</h2>
          <form onSubmit={saveTaskEdit} className="mt-3 flex flex-wrap gap-2">
            <input aria-label="Edit task title" value={editTitle} onChange={(e) => setEditTitle(e.target.value)} required className="flex-1 rounded border px-3 py-2" />
            <select aria-label="Edit task status" value={editStatus} onChange={(e) => setEditStatus(e.target.value)} className="rounded border px-3 py-2">
              <option value="todo">To do</option>
              <option value="in_progress">In progress</option>
              <option value="in_review">In review</option>
              <option value="done">Done</option>
              <option value="blocked">Blocked</option>
            </select>
            <button className="rounded bg-slate-900 px-4 py-2 text-white">Save changes</button>
          </form>
          {editMessage ? <p role="status" className="mt-2 text-sm text-slate-600">{editMessage}</p> : null}
          {selected.subtasks && selected.subtasks.length > 0 ? (
            <div className="mt-2">
              <h3 className="font-medium">Subtasks</h3>
              <ul className="list-disc pl-5 text-sm">{selected.subtasks.map((s) => <li key={s.id}>{s.title} — {s.status}</li>)}</ul>
            </div>
          ) : <p className="mt-2 text-sm text-slate-500">No subtasks.</p>}
          <h3 className="mt-4 font-medium">Attachments</h3>
          <p className="mt-1 text-sm text-slate-500">Add an attachment below, then upload its file. PNG, JPEG, WebP, PDF, TXT, CSV or DOCX, up to 10 MB.</p>
          {attachmentMessage ? <p role="status" className="mt-2 text-sm text-slate-600">{attachmentMessage}</p> : null}
          {attachments.length === 0 ? <p className="mt-1 text-sm text-slate-500">No attachments yet.</p> : (
            <ul className="mt-1 space-y-1 text-sm">
              {attachments.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center gap-2">
                  <span>{a.fileName} ({a.contentType ?? 'unknown type'}{a.sizeBytes ? `, ${a.sizeBytes} bytes` : ''})</span>
                  <label className="cursor-pointer text-blue-700 underline">
                    {uploadingId === a.id ? 'Uploading…' : 'Upload file'}
                    <input
                      type="file"
                      className="hidden"
                      disabled={uploadingId === a.id}
                      onChange={(e) => { void uploadFile(a.id, e.target.files?.[0]); e.target.value = ''; }}
                    />
                  </label>
                  <button onClick={() => downloadFile(a)} disabled={downloadingId === a.id} className="text-blue-700 underline disabled:text-slate-400">
                    {downloadingId === a.id ? 'Downloading…' : 'Download'}
                  </button>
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
