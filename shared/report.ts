// The message a thread's report sends to its coordinator, and the parser that turns it back into a
// card. The server writes it with formatReport() (server/prompts.ts); the client parses it with
// parseReport() (client/ThreadReportCard.tsx). The coordinator model reads the same text, so the
// header stays plain English:
//
//   [Thread update] "Fix login" (thread_id 1a2b) finished a turn and asks you.
//   [Question] Should I deploy to staging now?
//
//   <the thread's reply>
//
// The state comes from detectQuestion() run on the thread's FULL reply, the same value the Threads
// panel stores, so the card and the panel always agree. The card never re-detects.
// This module is pure, so `npm test` covers it without React Native.
import { detectQuestion, headline, stripLinks } from "./project.ts";

export const REPORT_PREFIX = "[Thread update] ";
/** In an "asks you" report, the line right under the header holds the question. */
export const QUESTION_PREFIX = "[Question] ";
/** Longest reply body sent to the coordinator; read_thread has the rest. */
export const REPORT_BODY_MAX = 6000;
/** Ends the body of a brief report, sent when the user spoke to the thread directly. */
export const BRIEF_NOTE = "(The user spoke to this thread directly and has read its reply. No summary is needed; call read_thread for the full text.)";

export type ReportState = "finished" | "failed" | "asks";

export type Report = {
  threadId: string;
  title: string;
  state: ReportState;
  /** What the thread asks the user, when `state` is "asks" and the report names it. */
  question: string | null;
  headline: string;
  details: string;
};

const VERB: Record<ReportState, string> = {
  finished: "finished a turn",
  asks: "finished a turn and asks you",
  failed: "failed",
};

/**
 * The title as a JSON string: quotes and backslashes are escaped, and so is every line break,
 * including U+2028, U+2029 and U+0085, so a title can never break the header onto two lines.
 */
function quoteTitle(title: string): string {
  return JSON.stringify(title).replace(/[\u2028\u2029\u0085]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

function unquoteTitle(raw: string): string {
  if (!raw.includes("\\")) return raw;
  try {
    const value: unknown = JSON.parse(`"${raw}"`);
    return typeof value === "string" ? value : raw;
  } catch {
    // Reports from before titles were escaped: a title with a raw quote or backslash.
    return raw;
  }
}

/** One line of plain text. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

export function formatReport(input: {
  title: string | null;
  threadId: string;
  outcome: "completed" | "failed";
  /** The thread's full reply. */
  text: string;
  error?: string;
  /** detectQuestion(text), when the caller already has it. Computed here when undefined. */
  question?: string | null;
  /** "brief" sends the reply's first line only. Failures are always sent in full. */
  mode?: "full" | "brief";
}): string {
  const question = input.outcome === "completed" ? (input.question !== undefined ? input.question : detectQuestion(input.text)) : null;
  const state: ReportState = input.outcome === "failed" ? "failed" : question ? "asks" : "finished";
  let head = `[Thread update] ${quoteTitle(input.title ?? input.threadId)} (thread_id ${input.threadId}) ${VERB[state]}.`;
  if (question) head += `\n${QUESTION_PREFIX}${oneLine(question)}`;
  let body = input.outcome === "failed" ? `Error: ${input.error ?? "unknown"}` : input.text.trim() || "(no reply text)";
  if (input.mode === "brief" && input.outcome === "completed") {
    const first = headline(input.text)?.text;
    body = first ? `${first}\n\n${BRIEF_NOTE}` : BRIEF_NOTE;
  }
  const max = REPORT_BODY_MAX;
  return `${head}\n\n${body.length > max ? `${body.slice(0, max)}\n…(truncated; call read_thread for the rest)` : body}`;
}

const HEADER_TAIL = /^\(thread_id ([^)\s]+)\) (finished a turn and asks you|finished a turn|failed)\.[ \t]*$/;

/**
 * Splits a report into its header fields, a one-line headline and the rest of the body, or null
 * when `text` is not a report. Linear time.
 *
 * Reports written before the header carried the state ("… finished a turn." with a
 * `Question for you:` line in the body) render as "finished": a finished report looks the same in
 * both formats, so re-detecting from the body would bring back the disagreements this fixes.
 */
export function parseReport(text: string, senderTitle?: string): Report | null {
  if (!text.startsWith(REPORT_PREFIX) || text[REPORT_PREFIX.length] !== '"') return null;
  let newline = text.indexOf("\n");
  if (newline === -1) newline = text.length;
  const first = text.slice(0, newline).replace(/\r$/, "");
  // The title is everything up to the LAST `" (thread_id `, so a title can't fake the fields after it.
  const sep = first.lastIndexOf('" (thread_id ');
  if (sep <= REPORT_PREFIX.length) return null;
  const tail = HEADER_TAIL.exec(first.slice(sep + 2));
  if (!tail) return null;
  const [, threadId, verb] = tail;
  const title = unquoteTitle(first.slice(REPORT_PREFIX.length + 1, sep));
  const state: ReportState = verb === "failed" ? "failed" : verb === "finished a turn" ? "finished" : "asks";

  let rest = text.slice(newline + 1);
  let question: string | null = null;
  if (state === "asks" && rest.startsWith(QUESTION_PREFIX)) {
    let end = rest.indexOf("\n");
    if (end === -1) end = rest.length;
    question = oneLine(rest.slice(QUESTION_PREFIX.length, end)) || null;
    rest = rest.slice(end + 1);
  }

  const lines = rest.replace(/\r\n?/g, "\n").split("\n");
  // Blank lines around the body don't count.
  let from = 0;
  while (from < lines.length && !lines[from].trim()) from++;
  let to = lines.length;
  while (to > from && !lines[to - 1].trim()) to--;
  const body = lines.slice(from, to);
  const head = headline(body.join("\n"));
  const clip = (s: string) => (s.length > 160 ? `${s.slice(0, 159).trimEnd()}…` : s);
  const details = (head ? [...body.slice(0, head.line), ...body.slice(head.line + 1)] : body).join("\n").trim();
  let fallback = "(no reply text)";
  if (state === "failed") fallback = "Failed";
  else if (details) fallback = "(see details)";
  return {
    threadId,
    title: title || senderTitle || "Thread",
    state,
    question,
    headline: head ? clip(head.text) : fallback,
    details,
  };
}

/** Plain-text version of report details, for apps without the Markdown component. Linear time. */
export function stripMarkdown(text: string): string {
  return stripLinks(text)
    .replace(/^[ \t]*(`{3,}|~{3,}).*$/gm, "")
    .replace(/`([^`\n]*)`/g, "$1")
    .replace(/\*\*([^*\n]+)\*\*|__([^_\n]+)__/g, "$1$2")
    .replace(/(^|[^*\w])[*_]([^*_\n]+)[*_](?=[^*\w]|$)/gm, "$1$2")
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, "");
}
