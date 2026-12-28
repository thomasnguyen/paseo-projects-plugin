// What passes between the coordinator and its threads, decided in code rather than by a model:
// the brief a thread starts from, who started a thread's turn, and how much of its reply the
// coordinator is woken with. Pure, so `npm test` covers it.

export interface Brief {
  /** The one outcome wanted. */
  goal: string;
  /** What the thread needs to know and cannot see: paths, branches, decisions already made. */
  background?: string;
  /** How the thread, and the user, can tell it is finished. */
  done_when: string;
  /** What must be left alone, or needs the user's say first. */
  dont_touch?: string;
  /** What the final reply must cover besides the standard shape. */
  report?: string;
}

function part(heading: string, body: string | undefined): string | null {
  const text = body?.trim();
  return text ? `${heading}\n${text}` : null;
}

/** The first message a thread receives: the brief's fields under fixed headings, empty ones left out. */
export function formatBrief(brief: Brief): string {
  return [
    part("GOAL", brief.goal),
    part("BACKGROUND", brief.background),
    part("DONE WHEN", brief.done_when),
    part("DO NOT TOUCH", brief.dont_touch),
    part("REPORT BACK", brief.report),
  ]
    .filter((p): p is string => p !== null)
    .join("\n\n");
}

/** Who a thread's turn answers: the user typing in the thread, its coordinator, or anything else. */
export type TurnSource = "user" | "coordinator" | "other";

/** The parts of a timeline item that say who prompted a turn. */
export interface TurnItem {
  type?: string;
  text?: unknown;
  agentMessage?: { sender?: { id?: unknown } } | null;
}

/**
 * Who started the turn these items belong to. The thread's first prompt is the coordinator's brief
 * stored as a user message, so a user message that equals `task` is the coordinator's. A helper the
 * thread started itself reports as an agent message from another sender: "other".
 */
export function turnSource(items: readonly TurnItem[], coordinatorId: string | null, task: string | null): TurnSource {
  let source: TurnSource = "other";
  const brief = task?.trim() ?? null;
  for (const item of items) {
    if (item.type === "user_message" && typeof item.text === "string") {
      if (brief !== null && item.text.trim() === brief) source = "coordinator";
      // The user's own words outrank everything else in the turn.
      else return "user";
    } else if (coordinatorId !== null && item.agentMessage?.sender?.id === coordinatorId) {
      source = "coordinator";
    }
  }
  return source;
}

/** How much of a thread's reply wakes the coordinator. */
export type ReportMode = "full" | "brief" | "skip";

function sameQuestion(a: string, b: string): boolean {
  const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  return norm(a) === norm(b);
}

/**
 * - A failure is always reported in full.
 * - A reply that only repeats the question the thread already asked is not reported again, unless
 *   the coordinator itself prompted the turn and so is waiting for the answer.
 * - A turn the user started by typing in the thread sends one line: the user has read the reply.
 */
export function reportMode(input: {
  outcome: "completed" | "failed";
  source: TurnSource;
  question: string | null;
  /** The question stored from the thread's previous turn. */
  previousQuestion: string | null;
}): ReportMode {
  if (input.outcome === "failed") return "full";
  if (input.source !== "coordinator" && input.question && input.previousQuestion && sameQuestion(input.question, input.previousQuestion)) {
    return "skip";
  }
  return input.source === "user" ? "brief" : "full";
}
