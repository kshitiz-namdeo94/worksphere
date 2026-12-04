'use client';
import { zodResolver } from '@hookform/resolvers/zod';
import { useForm } from 'react-hook-form';
import { z } from 'zod';

const schema = z.object({
  name: z.string().min(1, 'Project name is required').max(200),
  description: z.string().max(2000).optional(),
});
export type ProjectFormValues = z.infer<typeof schema>;

export default function ProjectForm({ onSubmit, submitting }: { onSubmit: (v: ProjectFormValues) => Promise<void>; submitting?: boolean }) {
  const { register, handleSubmit, formState: { errors } } = useForm<ProjectFormValues>({ resolver: zodResolver(schema) });
  return (
    <form onSubmit={handleSubmit(onSubmit)} className="space-y-3 rounded border bg-white p-4" aria-label="Create project">
      <div>
        <label htmlFor="name" className="block text-sm font-medium">Project name</label>
        <input id="name" {...register('name')} className="mt-1 w-full rounded border px-3 py-2" />
        {errors.name ? <p role="alert" className="mt-1 text-sm text-red-600">{errors.name.message}</p> : null}
      </div>
      <div>
        <label htmlFor="description" className="block text-sm font-medium">Description</label>
        <textarea id="description" {...register('description')} className="mt-1 w-full rounded border px-3 py-2" />
        {errors.description ? <p role="alert" className="mt-1 text-sm text-red-600">{errors.description.message}</p> : null}
      </div>
      <button type="submit" disabled={submitting} className="rounded bg-slate-900 px-4 py-2 text-white disabled:opacity-50">
        {submitting ? 'Creating…' : 'Create project'}
      </button>
    </form>
  );
}
