export type NavSection =
  | 'overview'
  | 'monitor'
  | 'chapters'
  | 'lessons'
  | 'assistant'
  | 'history'
  | 'progress'
  | 'browser'
  | 'settings';

export type AgentStatus =
  | 'idle'
  | 'running'
  | 'paused'
  | 'stopped'
  | 'waiting_for_extension';

export interface AppSettings {
  startingChapter: number;
  stoppingChapter: number | null;
  startingLesson: number;
  currentChapter: number;
  currentLesson: number;
  browser: string;
  aiProvider: string;
  aiConnected: boolean;
  hasApiKey: boolean;
  hasGeminiEnvKey?: boolean;
  apiKeyMasked: string;
  secretStorageMode?: string;
  selectedModel: string;
  freeModelsOnly: boolean;
  dailyRequestLimit: number;
  requestsToday: number;
  tokensToday: number;
}

export interface AgentState {
  status: AgentStatus;
  currentStep: string;
  currentChapter: number;
  currentLesson: number;
  extensionConnected: boolean;
  extensionPaused: boolean;
  activeTabUrl: string;
  activeTabTitle: string;
  activeTabIsQureo: boolean;
  examDetected: boolean;
  detectedLanguage?: string;
  awaitingNextConfirmation?: boolean;
  pendingNextUrl?: string;
  pendingNextLabel?: string;
  lastQuestionId?: number | null;
  lastError: string;
  updatedAt: string;
}

export interface ChapterItem {
  id: number;
  chapterNumber: number;
  title: string | null;
  isCustomTitle: boolean;
  status: string;
  createdAt: string;
}

export interface LessonItem {
  id: number;
  chapterNumber: number;
  lessonNumber: number;
  title: string | null;
  sourceUrl: string;
  status: 'pending' | 'in_progress' | 'completed';
  lastPosition: boolean;
  updatedAt: string;
}

export interface QuestionRecord {
  id: number;
  chapterNumber: number;
  lessonNumber: number;
  sourceUrl: string;
  questionText: string;
  extractedRequirements: string;
  suggestedSolution: string;
  language: 'python' | 'javascript';
  explanation: string;
  testPassed: boolean | null;
  testOutput: string;
  aiProviderStatus: string;
  status: string;
  createdAt: string;
}

export interface CompletedActivity {
  id: number;
  chapterNumber: number;
  lessonNumber: number;
  questionId: number | null;
  summary: string;
  completedAt: string;
}

export interface ActivityLog {
  id: number;
  eventType: string;
  message: string;
  details: string;
  level: string;
  createdAt: string;
}

export interface DashboardState {
  settings: AppSettings;
  agent: AgentState;
  chapters: ChapterItem[];
  lessons: LessonItem[];
  questions: QuestionRecord[];
  completedActivities: CompletedActivity[];
  activityLogs: ActivityLog[];
}

export interface AIModelOption {
  id: string;
  name: string;
  isFree: boolean;
}

export interface SandboxResult {
  executed: boolean;
  disabled: boolean;
  syntaxValid: boolean;
  passed: boolean | null;
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
  reason?: string;
}
