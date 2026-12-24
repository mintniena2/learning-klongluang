export type CourseLevel = 'm-ton' | 'm-ปลาย';

export type LessonGameMode = 'matching' | 'flip' | 'sequence' | 'category';

export interface LessonPage {
  title: string;
  content: string;
  infographicUrl: string;
}

export interface QuizQuestion {
  q: string;
  options: string[];
  ans: number;
}

export interface MatchingPair {
  id: string;
  term: string;
  match: string;
}

export interface SequenceStep {
  id: string;
  text: string;
}

export interface CategoryGameItem {
  id: string;
  text: string;
  categoryIndex: number;
}

export interface CategoryGameConfig {
  categories: string[];
  items: CategoryGameItem[];
}

export interface AssignmentRubricItem {
  keywords: string[];
  guide?: string;
}

export interface PerTaskGradeResult {
  taskIndex: number;
  score: number;
  maxScore: number;
  matchedKeywords: string[];
  missingKeywords: string[];
  comment: string;
}

export interface AiGradeResult {
  score: number;
  maxScore: number;
  mode: 'ai-hybrid' | 'keyword-only';
  submissionTiming: 'on-time' | 'late' | 'unknown';
  matchedKeywords: string[];
  missingKeywords: string[];
  feedback: string;
  confidence: 'high' | 'medium' | 'low';
  note?: string;
  perTask: PerTaskGradeResult[];
}

export interface Lesson {
  id: string;
  code: string;
  title: string;
  session: string;
  isLocked: boolean;
  pages: LessonPage[];
  assignmentTasks: string[];
  assignmentRubrics?: AssignmentRubricItem[];
  dueDate?: string;
  questions: QuizQuestion[];
  gameMode?: LessonGameMode;
  customMatchingPairs?: MatchingPair[];
  sequenceSteps?: SequenceStep[];
  categoryGame?: CategoryGameConfig;
  isCustom?: boolean;
}

export type CoursesByLevel = Record<CourseLevel, Lesson[]>;

export interface StudentRecord {
  stdId: string;
  stdName: string;
  level: string;
  lessonId: string;
  courseCode?: string;
  session: string;
  lessonTitle: string;
  attendedAt: string;
  quizAttempts: number;
  bestQuizScore: number;
  quizPassed: boolean | string;
  assignmentAnswers: Record<string, unknown> | string;
  assignmentScore: number | string | null;
  teacherFeedback: string;
  termAttendanceScore?: number | string;
  stdid?: string;
  stdname?: string;
  lessonid?: string;
  coursecode?: string;
  lessontitle?: string;
  attendedat?: string;
  quizattempts?: number;
  bestquizscore?: number;
  quizpassed?: boolean | string;
  assignmentanswers?: Record<string, unknown> | string;
  assignmentscore?: number | string | null;
  teacherfeedback?: string;
  termattendancescore?: number | string;
}

export interface RosterColumnDef {
  key: string;
  label: string;
  required?: boolean;
}

export interface RosterStudentEntry {
  stdId: string;
  stdName: string;
  level: CourseLevel;
  term: string;
  groupName?: string;
  extraFields?: Record<string, string>;
  manualStatus?: string;
  teacherNote?: string;
}

export interface TrashedRecord {
  trashKey: string;
  deletedAt: string;
  deletedReason?: string;
  record: StudentRecord;
}

export interface CmsSettings {
  newsHeading: string;
  newsBody: string;
  newsImageUrl: string;
  coverImageUrl: string;
  kpcEnabled: boolean;
  kpcTitle: string;
  kpcMessage: string;
  readSecondsPerPage: number;
  deletedLessonIds: string[];
  aiAutoGradeOnSubmit?: boolean;
  aiStylePrompt?: string;
  updatedAt?: string;
}

export interface MaintenanceState {
  enabled: boolean;
  message: string;
  updatedAt?: string;
}

export interface TermAttendanceEntry {
  stdId: string;
  stdName: string;
  score: number;
}

export type ViewId =
  | 'view-home'
  | 'view-lessons'
  | 'view-lesson-login'
  | 'view-step-read'
  | 'view-step-matching'
  | 'view-step-assignment'
  | 'view-step-quiz'
  | 'view-student-login'
  | 'view-student-result'
  | 'view-teacher-login'
  | 'view-teacher-dashboard';
