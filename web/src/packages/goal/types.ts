export type GoalMode = "focus" | "team" | "compare";
export interface Assignment {
  id: string;
  task_id: string;
  title: string;
  role: string;
  tier: "routine" | "standard" | "complex" | "";
  model?: string;
  reason?: string;
  review_of?: string;
  reworks?: number;
  outcome?: string;
  tokens?: number;
}
export interface AssistantGoal {
  started_at?: number;
  first_report?: number;
  finished_at?: number;
  assignments?: Assignment[];
  lesson_review?: string;
  id: string;
  mode: GoalMode;
  target: string;
  state: "active" | "paused" | "done" | "ended" | "candidate";
  receipt?: { version: string; entry: string; result: string; recovery: string };
  turns: number;
  limit: number;
  reason?: string;
  notes?: string[];
  evidence?: string;
  lesson?: string;
  winner?: string;
}

export type GoalCommand = "resume" | "pause" | "end";
export interface GoalItem {
  reworks?: number;
  id: string;
  title: string;
  status: string;
  open?: () => void;
}
