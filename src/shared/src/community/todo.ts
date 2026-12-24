import { z } from "zod";

export const TodoCreateRequestSchema = z.strictObject({
  title: z.string().trim().min(1).max(500),
  dueAt: z.iso.datetime({ offset: true }).nullable().optional(),
});
export const TodoUpdateRequestSchema = z.strictObject({
  title: z.string().trim().min(1).max(500).optional(),
  dueAt: z.iso.datetime({ offset: true }).nullable().optional(),
  status: z.enum(["done", "open"]).optional(),
}).refine((value) => Object.keys(value).length > 0, "no changes supplied");
export type TodoCreateRequest = z.infer<typeof TodoCreateRequestSchema>;
export type TodoUpdateRequest = z.infer<typeof TodoUpdateRequestSchema>;
export interface CommunityTodo {
  id: string;
  title: string;
  dueAt: string | null;
  doneAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** When the current reminder was delivered. */
  remindedAt: string | null;
}
