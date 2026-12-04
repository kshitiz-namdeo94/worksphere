import { z } from 'zod';

export const registerSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8, 'Password must be at least 8 characters'),
  fullName: z.string().min(1).max(100),
});
export const loginSchema = z.object({ email: z.string().email(), password: z.string().min(1) });
export const refreshSchema = z.object({ refreshToken: z.string().min(1) });
export const orgSchema = z.object({ name: z.string().min(1).max(100), slug: z.string().min(1).max(100).regex(/^[a-z0-9-]+$/, 'Slug must be lowercase letters, numbers and hyphens') });
export const invitationSchema = z.object({ email: z.string().email(), role: z.enum(['org_owner', 'project_manager', 'member', 'auditor']).default('member') });
export const projectSchema = z.object({ name: z.string().min(1).max(200), description: z.string().max(2000).optional() });
export const milestoneSchema = z.object({ title: z.string().min(1).max(200), dueDate: z.string().date().optional() });
const taskStatus = z.enum(['todo', 'in_progress', 'in_review', 'done', 'blocked']);
export const taskSchema = z.object({
  title: z.string().min(1).max(300),
  description: z.string().max(5000).optional(),
  status: taskStatus.optional(),
  priority: z.enum(['low', 'medium', 'high', 'urgent']).optional(),
  assigneeId: z.string().uuid().optional().nullable(),
  dueDate: z.string().date().optional().nullable(),
  parentTaskId: z.string().uuid().optional().nullable(),
});
export const taskUpdateSchema = z.object({
  title: z.string().min(1).max(300).optional(),
  description: z.string().max(5000).optional(),
  status: taskStatus.optional(),
  priority: z.enum(['low', 'medium', 'high', 'urgent']).optional(),
  assigneeId: z.string().uuid().optional().nullable(),
  dueDate: z.string().date().optional().nullable(),
  /** The version the client read. Required — stale versions are rejected with 409. */
  version: z.number().int().min(1),
});
export const commentSchema = z.object({ body: z.string().min(1).max(5000) });
export type TaskUpdateInput = z.infer<typeof taskUpdateSchema>;
