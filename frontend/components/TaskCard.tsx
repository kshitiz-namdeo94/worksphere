import type { Task } from '../lib/api';

const statusStyles: Record<string, string> = {
  todo: 'bg-slate-100 text-slate-700',
  in_progress: 'bg-blue-100 text-blue-800',
  in_review: 'bg-amber-100 text-amber-800',
  done: 'bg-green-100 text-green-800',
  blocked: 'bg-red-100 text-red-800',
};

export default function TaskCard({ task }: { task: Task }) {
  return (
    <article className="rounded border bg-white p-4 shadow-sm">
      <div className="flex items-start justify-between gap-2">
        <h3 className="font-medium">{task.title}</h3>
        <span className={`rounded px-2 py-0.5 text-xs ${statusStyles[task.status] ?? 'bg-slate-100'}`}>{task.status.replace('_', ' ')}</span>
      </div>
      {task.description ? <p className="mt-1 text-sm text-slate-600">{task.description}</p> : null}
      <p className="mt-2 text-xs text-slate-500">Priority: {task.priority} · Version: {task.version}{task.dueDate ? ` · Due: ${task.dueDate}` : ''}</p>
    </article>
  );
}
