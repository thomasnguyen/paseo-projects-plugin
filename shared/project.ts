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
  /** Thread: the question its latest reply asks the user, or absent. Set after each turn. */
  question: "projects.question",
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
  /** The `KEY.question` metadata: what the latest reply asks the user, if anything. */
  question: unknown;
}

/**
 * Same buckets as Claude Projects: waiting on you, working, idle, resolved.
 * A blocked thread (error, permission prompt) is always waiting. A thread whose latest reply asks
 * the user something is waiting only while it sits idle: a new turn moves it to working, and
 * resolving it, by hand or after a week without activity, moves it to resolved.
 */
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
  if (typeof input.question === "string" && input.question.trim()) return "waiting";
  return "idle";
}

/** Threads end a reply with this line when they need an answer or a decision from the user. */
export const QUESTION_MARKER = "Question for you:";

const MARKER_LINE = /^\s*(?:(?:[-*+>]|\d+\.)\s+)?[*_]*question for you:[*_]*\s*(.*)$/i;
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)]|[a-z][.)])\s+\S/i;
const NOT_PROSE = /^\s*(?:#{1,6}\s|>|\|)/;

/** Collapse a line of markdown to plain text: no emphasis, links or extra spaces. */
function plain(text: string): string {
  return text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * The reply as lines with code removed: each fenced block becomes a `[code]` paragraph, so a reply
 * that ends in code never reads as a question, and each inline code span becomes `code`.
 */
function proseLines(text: string): string[] {
  const out: string[] = [];
  let fence: string | null = null;
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    const open = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (open && open[1][0] === fence[0] && open[1].length >= fence.length && !line.trim().slice(open[1].length).trim()) {
        fence = null;
      }
      continue;
    }
    if (open) {
      fence = open[1];
      out.push("", "[code]", "");
      continue;
    }
    out.push(line.replace(/(`+)[^`]*?\1/g, "code").replace(/<!--[\s\S]*?-->/g, ""));
  }
  return out;
}

/**
 * What the reply asks the user, or null. Two signals, the first one that matches wins:
 * 1. A `Question for you:` line that ends the reply, or is followed only by a list of options.
 * 2. Otherwise, a last paragraph that ends with "?". Code, quotes, headings and tables don't count.
 * Deliberately conservative: a thread wrongly shown as waiting is worse than one that is missed.
 */
export function detectQuestion(text: string, max = 200): string | null {
  const lines = proseLines(text);
  const clip = (q: string) => (q.length > max ? `${q.slice(0, max - 1).trimEnd()}…` : q);

  // 1. Explicit marker: in the last paragraph, or followed only by a list of options.
  let seen = false;
  let inLastParagraph = true;
  let onlyOptionsBelow = true;
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line.trim()) {
      if (seen) inLastParagraph = false;
      continue;
    }
    if (!inLastParagraph && !onlyOptionsBelow) break;
    seen = true;
    const marker = MARKER_LINE.exec(line);
    if (marker) {
      let question = plain(marker[1]);
      if (!question) {
        // "Question for you:" alone on its line: the question is what follows.
        question = plain(lines.slice(i + 1).join(" "));
      }
      return question ? clip(question) : null;
    }
    if (!LIST_ITEM.test(line)) onlyOptionsBelow = false;
  }

  // 2. Fallback: the last paragraph ends with a question mark.
  let end = lines.length - 1;
  while (end >= 0 && !lines[end].trim()) end--;
  if (end < 0) return null;
  let start = end;
  while (start > 0 && lines[start - 1].trim()) start--;
  const paragraph = lines.slice(start, end + 1);
  const last = paragraph[paragraph.length - 1];
  if (NOT_PROSE.test(last)) return null;
  const flat = plain(paragraph.join(" "));
  if (!/\?["'”’)\]]*$/.test(flat)) return null;
  // Show the sentence that asks, with the one before it when it is too short to stand alone.
  const sentences = flat.match(/[^.!?]+(?:[.!?]+["'”’)\]]*|$)/g)?.map((s) => s.trim()).filter(Boolean) ?? [flat];
  let question = sentences[sentences.length - 1];
  if (question.length < 25 && sentences.length > 1) question = `${sentences[sentences.length - 2]} ${question}`;
  return clip(question);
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
