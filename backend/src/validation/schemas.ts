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
export const projectUpdateSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  description: z.string().max(2000).optional().nullable(),
  status: z.enum(['active', 'archived', 'completed']).optional(),
}).refine((v) => Object.keys(v).length > 0, { message: 'At least one field to update is required' });

/** Attachment metadata only (Step 2). No file bytes are uploaded to the API;
 *  actual object storage is Assessment 08. storageKey, when supplied, must be
 *  a plain key — no absolute paths or parent-directory traversal. */
export const ALLOWED_ATTACHMENT_TYPES = [
  'image/png', 'image/jpeg', 'image/webp',
  'application/pdf', 'text/plain', 'text/csv',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
] as const;
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024; // 10 MB
export const attachmentSchema = z.object({
  fileName: z.string().min(1).max(255)
    .refine((v) => !v.includes('/') && !v.includes('\\') && !v.includes('..'), 'fileName must be a plain file name, not a path'),
  contentType: z.enum(ALLOWED_ATTACHMENT_TYPES),
  sizeBytes: z.number().int().min(1).max(MAX_ATTACHMENT_BYTES, `Attachment must be at most ${MAX_ATTACHMENT_BYTES} bytes`),
  storageKey: z.string().min(1).max(500)
    .refine((v) => !v.startsWith('/') && !v.includes('..'), 'storageKey must be a relative key, not a path')
    .optional(),
});
export type TaskUpdateInput = z.infer<typeof taskUpdateSchema>;
