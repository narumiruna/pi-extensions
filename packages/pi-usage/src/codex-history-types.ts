export type HistoryFamily = "consumer" | "business" | "enterprise";
export type DailyKind = "daily" | "credits" | "messages" | "plugins" | "skills" | "tokens";
export type Grouping =
  "surface" | "model" | "feature" | "trigger" | "speed" | "reasoning_effort" | "token_type" | "plugin" | "skill";

export interface DailyRequest {
  family: HistoryFamily;
  kind: DailyKind;
  group: Grouping;
  start: string;
  end: string;
}

export interface DailyReport {
  unit: "relative usage" | "credits" | "turns" | "invocations" | "tokens";
  group: Grouping;
  days: { date: string; total: number; values: { label: string; value: number }[] }[];
  updatedAt?: number;
}
