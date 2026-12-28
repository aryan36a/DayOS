export type PageKey =
  | 'overview'
  | 'college'
  | 'assignments'
  | 'resources'
  | 'classroom'
  | 'exams'
  | 'sleep'
  | 'todos'
  | 'goals'
  | 'expenses'
  | 'semesters'
  | 'settings'
  | 'admin';

export type UserRole = 'admin' | 'user';
export type UserStatus = 'pending' | 'approved' | 'rejected' | 'suspended';

export interface AuthUser {
  id: number;
  username: string;
  displayName: string;
  role: UserRole;
  status: UserStatus;
}

export interface AdminUserRecord {
  id: number;
  username: string;
  display_name: string;
  role: UserRole;
  status: UserStatus;
  created_at: string;
  approved_at: string;
  last_login_at: string;
}

export interface AuthStatus {
  authenticated: boolean;
  setupRequired: boolean;
  authDisabled: boolean;
  user: AuthUser | null;
  pendingApprovalsCount?: number;
}

export interface AppSettings {
  userName: string;
  activeSemester: number;
  totalSemesters: number;
  defaultAttendanceTarget: number;
  monthlyBudget: number;
  currencySymbol: string;
  categoryBudgets: Record<string, number>;
  showSunday: boolean;
  priorCgpa: number | null;
  priorCgpaSems: number;
}

export interface AttendanceStats {
  attended: number;
  missed: number;
  cancelled: number;
  conducted: number;
  percentage: number;
  targetPct: number;
  canSkip: number;
  mustAttend: number;
  status: 'safe' | 'warning' | 'danger' | 'neutral';
}

export interface Semester {
  id: number;
  name: string;
  status: 'completed' | 'active' | 'upcoming';
  start_date: string;
  end_date: string;
  sgpa: number | null;
  credits: number | null;
  notes: string;
  isCurrent: boolean;
  subjectCount: number;
  attendance: AttendanceStats;
}

export interface SemestersResponse {
  semesters: Semester[];
  activeSemester: number;
  totalSemesters: number;
  completedCount: number;
  cgpa: number | null;
  priorCgpa: number | null;
  priorCgpaSems: number;
}

export interface Subject {
  id: number;
  semester_id: number;
  code: string;
  name: string;
  instructor: string;
  color: string;
  target_pct: number;
  credits: number;
  weeklySlots: number;
  stats: AttendanceStats;
}

export interface TimetableSlot {
  id: number;
  semester_id: number;
  subject_id: number;
  day_of_week: number;
  start_time: string;
  end_time: string;
  slot_type: 'Lecture' | 'Lab' | 'Tutorial' | string;
  room: string;
  instructor: string;
  subject_name: string;
  subject_code: string;
  subject_color: string;
  subject_instructor: string;
}

export interface DailyScheduleItem {
  slotId: number | null;
  subjectId: number;
  subjectName: string;
  subjectCode: string;
  subjectColor: string;
  instructor: string;
  startTime: string;
  endTime: string;
  slotType: string;
  room: string;
  status: 'unmarked' | 'attended' | 'missed' | 'cancelled';
  logId: number | null;
  note: string;
  isExtra: boolean;
  isExam?: boolean;
  examId?: number;
  examType?: string;
  maxMarks?: number;
  obtainedMarks?: number | null;
  replaceMode?: 'overlap' | 'full_day' | 'none';
}

export interface SleepLog {
  id: number;
  sleep_at: string;
  wake_at: string;
  duration_mins: number;
  wake_date: string;
  source: string;
  quality: number | null;
  notes: string;
  created_at: string;
}

export interface SleepSummaryResponse {
  activeSession: SleepLog | null;
  logs: SleepLog[];
  targetHours: number;
  webhookToken: string;
  stats: {
    avgDurationMins: number;
    avgBedtimeMinutesFromMidnight: number | null;
    avgWakeMinutesFromMidnight: number | null;
    sleepDebtMins: number;
    totalNights: number;
  };
  morningCorrelation: {
    shortSleepDays: number;
    shortSleepMissedMorning: number;
    goodSleepDays: number;
    goodSleepMissedMorning: number;
    recentImpacted: {
      date: string;
      sleepHours: number;
      missedMorningClasses: string[];
    }[];
  };
}

export interface Exam {
  id: number;
  semester_id: number;
  subject_id: number;
  exam_type: string;
  title: string;
  date: string;
  start_time: string;
  end_time: string;
  room: string;
  max_marks: number;
  obtained_marks: number | null;
  replace_mode: 'overlap' | 'full_day' | 'none';
  notes: string;
  subject_name: string;
  subject_code: string;
  subject_color: string;
}

export interface TimetableDayOverride {
  id: number;
  date: string;
  source_day_of_week: number;
  note: string;
  created_at?: string;
}

export interface DayOverrideInfo {
  sourceDayOfWeek: number;
  note: string;
}

export interface WeekAttendanceResponse {
  startDate: string;
  endDate: string;
  days: {
    date: string;
    dayOfWeek: number;
    override?: DayOverrideInfo | null;
    items: DailyScheduleItem[];
  }[];
}

export interface AttendanceLog {
  id: number;
  semester_id: number;
  subject_id: number;
  slot_id: number | null;
  date: string;
  start_time: string;
  end_time?: string;
  slot_type: string;
  room?: string;
  status: 'scheduled' | 'attended' | 'missed' | 'cancelled';
  is_extra: number;
  note: string;
  subject_name: string;
  subject_code: string;
  subject_color: string;
}

export interface TodoItem {
  id: number;
  title: string;
  notes: string;
  due_date: string;
  due_time: string;
  priority: 'urgent' | 'high' | 'medium' | 'low';
  category: string;
  semester_id: number | null;
  subject_id: number | null;
  assignment_id?: number | null;
  assignment_title?: string | null;
  resource_url?: string;
  subject_name?: string | null;
  subject_code?: string | null;
  subject_color?: string | null;
  completed: number;
  completed_at: string;
  created_at: string;
}

export interface Habit {
  id: number;
  title: string;
  color: string;
  target_per_week: number;
  dates: string[];
  completedToday: boolean;
  streak: number;
}

export interface GoalMilestone {
  id: number;
  goal_id: number;
  title: string;
  completed: number;
  sort_order: number;
}

export interface Goal {
  id: number;
  title: string;
  description: string;
  horizon: 'short' | 'mid' | 'long';
  category: string;
  semester_id: number | null;
  target_date: string;
  progress: number;
  status: 'active' | 'completed' | 'paused';
  pinned: number;
  milestones: GoalMilestone[];
}

export interface Transaction {
  id: number;
  type: 'expense' | 'income';
  amount: number;
  category: string;
  title: string;
  payment_mode: string;
  date: string;
  notes: string;
}

export interface TransactionsResponse {
  transactions: Transaction[];
  summary: {
    totalExpense: number;
    totalIncome: number;
    byCategory: Record<string, number>;
    byDay: Record<string, number>;
  };
}

export type AssignmentStatus = 'pending' | 'in_progress' | 'submitted' | 'graded';
export type AssignmentPriority = 'urgent' | 'high' | 'medium' | 'low';
export type SubjectFileKind = 'brief' | 'submission' | 'resource' | 'notes';

export interface SubjectFile {
  source_url?: string;
  classroom_key?: string;
  id: number;
  semester_id: number;
  subject_id: number;
  assignment_id: number | null;
  folder_path: string;
  original_name: string;
  stored_path: string;
  mime_type: string;
  size_bytes: number;
  kind: SubjectFileKind;
  notes: string;
  created_at: string;
  subject_name?: string;
  subject_code?: string;
  subject_color?: string;
  assignment_title?: string | null;
}

export interface SubjectFolder {
  id: number;
  semester_id: number;
  subject_id: number;
  folder_path: string;
  created_at: string;
  subject_name?: string;
  subject_code?: string;
  subject_color?: string;
}

export interface Assignment {
  source_url?: string;
  classroom_key?: string;
  id: number;
  semester_id: number;
  subject_id: number;
  title: string;
  description: string;
  assignment_type: string;
  status: AssignmentStatus;
  priority: AssignmentPriority;
  due_date: string;
  due_time: string;
  max_marks: number | null;
  obtained_marks: number | null;
  submission_url: string;
  submitted_at: string;
  notes: string;
  syllabus_ps?: string;
  is_selected?: number;
  created_at: string;
  updated_at: string;
  subject_name: string;
  subject_code: string;
  subject_color: string;
  files: SubjectFile[];
  fileCount: number;
}

export interface SubjectFilesResponse {
  storageMode?: 's3' | 'turso' | 'local';
  rootPath: string;
  files: SubjectFile[];
  folders: SubjectFolder[];
}

export interface BootstrapResponse {
  auth: AuthStatus;
  settings: AppSettings | null;
  semesters: SemestersResponse | null;
}

export interface OverviewResponse {
  daily: { items: DailyScheduleItem[]; override?: DayOverrideInfo | null };
  subjects: Subject[];
  todos: TodoItem[];
  habits: Habit[];
  goals: Goal[];
  transactions: TransactionsResponse;
  sleep: SleepSummaryResponse;
  assignments: Assignment[];
}

export interface CollegeResponse {
  subjects: Subject[];
  slots: TimetableSlot[];
  daily: { items: DailyScheduleItem[]; override?: DayOverrideInfo | null };
  week: WeekAttendanceResponse;
  logs: AttendanceLog[];
  dayOverrides?: TimetableDayOverride[];
}
