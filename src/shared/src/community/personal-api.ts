import type { ScreenAction, ScreenLocateRequest, ScreenStepRequest } from "./screen-model";
import type { NoteAddRequest, NoteDetail, NoteListRequest, NotePage, NoteTag, NoteUpdateRequest } from "./note";
import type { CommunityTodo, TodoCreateRequest, TodoUpdateRequest } from "./todo";
import type { ScheduleCreateRequest, ScheduleEvent, ScheduleListResponse, ScheduleUpdateRequest } from "./schedule";

export interface PhoneTargetMachine {
  id: string;
  displayName: string;
  hostname: string;
  platform: string;
  status: string;
  daemonVersion: string;
}

export interface PersonalServerApi {
  todoList?(req: { completed?: boolean; cursor?: string }): Promise<{ todos: CommunityTodo[]; hasMore: boolean; nextCursor: string | null }>;
  todoAdd?(req: TodoCreateRequest): Promise<{ todo: CommunityTodo }>;
  todoUpdate?(req: { id: string; patch: TodoUpdateRequest }): Promise<{ todo: CommunityTodo }>;
  noteList?(req: NoteListRequest): Promise<NotePage>;
  noteTags?(): Promise<{ tags: NoteTag[] }>;
  noteGet?(req: { id: string }): Promise<{ note: NoteDetail }>;
  noteAdd?(req: NoteAddRequest): Promise<{ note: NoteDetail }>;
  noteUpdate?(req: { id: string; patch: NoteUpdateRequest }): Promise<{ note: NoteDetail }>;
  scheduleList?(req: { from?: string; to?: string; creatorHandle?: string }): Promise<ScheduleListResponse>;
  scheduleCreate?(req: ScheduleCreateRequest): Promise<{ event: ScheduleEvent }>;
  scheduleUpdate?(req: { id: string; patch: ScheduleUpdateRequest }): Promise<{ event: ScheduleEvent }>;
  scheduleDelete?(req: { id: string }): Promise<{ deleted: true }>;
  phoneTargets?(): Promise<{ machines: PhoneTargetMachine[] }>;
  phoneToolCall?(req: {
    machineId: string;
    tool: string;
    arguments?: Record<string, unknown>;
    callId?: string;
    unattended?: boolean;
  }): Promise<{ callId: string; result: Record<string, unknown> }>;
  screenStep?(req: { machineId: string; request: ScreenStepRequest }): Promise<{ action: ScreenAction | null }>;
  screenLocate?(req: { machineId: string; request: ScreenLocateRequest }): Promise<{ point: { x: number; y: number } | null }>;
}
