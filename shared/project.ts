import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/** Agent metadata and label keys this plugin owns. Paseo never reads them. */
export const KEY = {
  /** "coordinator" or "thread". */
  role: "projects.role",
  /** Coordinator: the project's display name. */
  name: "projects.name",
  /** Coordinator: instructions appended for the coordinator and every thread. */
  instructions: "projects.instructions",
  /** Thread: the coordinator that started it. */
  coordinatorId: "projects.coordinatorId",
  /** Thread: the task it was started with. */
  task: "projects.task",
  /** Thread: one-line summary of its latest reply. */
  summary: "projects.summary",
  /** Thread: when it last reported back. */
  reportedAt: "projects.reportedAt",
  /** Thread: when it was marked resolved, or absent. */
  resolvedAt: "projects.resolvedAt",
} as const;

/**
 * The agent's project role. Metadata wins; a `projects.role` label set at creation also works, so
 * `paseo run --label projects.role=coordinator` starts a coordinator from the terminal.
 */
export function roleOf(agent: {
  metadata: Readonly<Record<string, unknown>>;
  labels: Readonly<Record<string, string>>;
}): "coordinator" | "thread" | null {
  const role = agent.metadata[KEY.role] ?? agent.labels[KEY.role];
  return role === "coordinator" || role === "thread" ? role : null;
}

/** Label set at creation on every thread, so the daemon can filter by coordinator. */
export const THREAD_LABEL = "projects.coordinator";

/** An idle thread with no activity for this long counts as resolved. */
export const AUTO_RESOLVE_MS = 7 * 24 * 60 * 60 * 1000;

export const changedFilesRpc = defineRpc({
  name: "projects.changed-files",
  input: z.object({ cwd: z.string() }),
  output: z.object({
    files: z.array(z.object({ path: z.string(), status: z.string() })),
    error: z.string().nullable(),
  }),
});

export type ThreadGroup = "waiting" | "working" | "idle" | "resolved";

export interface ThreadStateInput {
  status: string;
  requiresAttention: boolean;
  attentionReason: string | null;
  backgroundWorkCount: number;
  lastActivityAt: string;
  resolvedAt: unknown;
}

/** Same buckets as Claude Projects: waiting on you, working, idle, resolved. */
export function threadGroup(input: ThreadStateInput, now = Date.now()): ThreadGroup {
  if (input.status === "error") return "waiting";
  if (input.requiresAttention && (input.attentionReason === "permission" || input.attentionReason === "error")) {
    return "waiting";
  }
  if (input.status === "running" || input.status === "initializing" || input.backgroundWorkCount > 0) {
    return "working";
  }
  if (typeof input.resolvedAt === "string") return "resolved";
  const last = Date.parse(input.lastActivityAt);
  if (Number.isFinite(last) && now - last > AUTO_RESOLVE_MS) return "resolved";
  return "idle";
}

/** First meaningful line of a reply, stripped of markdown, for the thread list. */
export function summarize(text: string, max = 140): string {
  const line =
    text
      .split("\n")
      .map((l) =>
        l
          .replace(/^\s*(#{1,6}\s+|[-*+]\s+|>\s+|\d+\.\s+)/, "")
          .replace(/[*_`]/g, "")
          .replace(/^summary:\s*/i, "")
          .trim(),
      )
      .find((l) => l.length > 0) ?? "";
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}
