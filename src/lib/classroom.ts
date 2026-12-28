export interface ClassroomStatus {
  configured: boolean;
  connected: boolean;
  email: string;
  driveEnabled: boolean;
}
export interface ClassroomCourse {
  id: string;
  name: string;
  section: string;
  description: string;
  state: string;
  url: string;
}
export type ClassroomKind = 'coursework' | 'materials' | 'announcements';
export interface ClassroomAttachment {
  key: string;
  title: string;
  url: string;
  type: 'drive' | 'video' | 'form' | 'link';
  driveId: string | null;
}
export interface ClassroomItem {
  id: string;
  kind: ClassroomKind;
  title: string;
  description: string;
  url: string;
  updatedAt: string;
  dueDate: string;
  dueTime: string;
  maxPoints: number | null;
  materials: ClassroomAttachment[];
  workType: string;
}
export interface ClassroomImportResult {
  created: { todos: number; assignments: number; files: number };
  skipped: number;
  errors: { title: string; message: string }[];
}
export const CLASSROOM_API = '/api/integrations/classroom';
