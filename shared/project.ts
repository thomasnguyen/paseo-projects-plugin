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
  /**
   * The question the agent's latest reply asks the user, or absent. Set after each turn. On a
   * thread, any question counts; on a coordinator, only a `Question for you:` line does.
   */
  question: "projects.question",
  /** Coordinator: made a coordinator mid-turn, so it still needs a reload to get its tools. */
  pendingReload: "projects.pendingReload",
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

/**
 * The metadata patch for the "Project coordinator" toggle in a new agent's composer. Paseo stores
 * a draft's metadata on the agent it creates, so the agent opens as a coordinator from its first
 * message. Turning it off removes the role and any name. A thread's role is never touched.
 */
export function coordinatorDraftPatch(
  metadata: Readonly<Record<string, unknown>>,
  enabled: boolean,
): Record<string, string | null> | null {
  if (metadata[KEY.role] === "thread") return null;
  return enabled ? { [KEY.role]: "coordinator" } : { [KEY.role]: null, [KEY.name]: null };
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
 * resolving it by hand moves it to resolved. A week without activity resolves a thread only when
 * it asks nothing, so a question is never put away unanswered.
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
  // An open question outlives the week: it leaves "Waiting on you" only when answered or resolved.
  if (typeof input.question === "string" && input.question.trim()) return "waiting";
  const last = Date.parse(input.lastActivityAt);
  if (Number.isFinite(last) && now - last > AUTO_RESOLVE_MS) return "resolved";
  return "idle";
}

/** Threads end a reply with this line when they need an answer or a decision from the user. */
export const QUESTION_MARKER = "Question for you:";

// Everything below reads model-written markdown, which can be huge or hostile. Every helper runs in
// linear time: plain string scans, and regexes that are anchored or can't backtrack across a line.

/** `Question for you:` as its own line, optionally a list item or bold. Not in a quote or heading. */
const MARKER_LINE = /^[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)?[*_]*question[ \t]+for[ \t]+you[*_]*[ \t]*:[*_]*[ \t]*([^]*)$/i;
const LIST_ITEM = /^[ \t]*(?:[-*+]|\d{1,9}[.)]|[a-z][.)])[ \t]+\S/i;
const LIST_PREFIX = /^[ \t]*(?:[-*+]|\d{1,9}[.)]|[a-z][.)])[ \t]+/i;
const HEADING = /^ {0,3}#{1,6}(?:[ \t]|$)/;
const QUOTE = /^[ \t]*>/;
const FENCE = /^[ \t]*(`{3,}|~{3,})([^]*)$/;
/** Characters that end a sentence only when followed by a space or the end of the text. */
const SENTENCE_END = ".!?…";
/** Full-width terminators end a sentence on their own: CJK text has no spaces after them. */
const WIDE_SENTENCE_END = "。！？";
const CLOSERS = "\"'”’)]」』";
const EMOJI = /^[\p{Extended_Pictographic}\p{Emoji_Modifier}‍️⃣]$/u;

/** How much of the end of a reply detectQuestion() reads. See detectQuestion(). */
export const QUESTION_SCAN_CHARS = 32 * 1024;

/**
 * Replaces markdown links `[text](url)` with their text, and images `![alt](src)` with their alt
 * text, or with nothing when `images` is "drop". A linked image `[![alt](src)](url)` collapses too.
 * Same matches as `/!?\[([^\]]*)\]\([^)]*\)/g`, in linear time instead of quadratic.
 */
export function stripLinks(text: string, images: "alt" | "drop" = "alt"): string {
  if (!text.includes("](")) return text;
  return replaceLinks(replaceLinks(text, true, images), false, images);
}

function replaceLinks(text: string, imagesOnly: boolean, images: "alt" | "drop"): string {
  let out = "";
  let from = 0;
  // The first "]" after the current "[" and the first ")" after that. Both only move forward,
  // so each part of the text is searched once.
  let close = -1;
  let paren = -1;
  let open = text.indexOf("[");
  while (open !== -1) {
    const image = open > from && text[open - 1] === "!";
    if (imagesOnly && !image) {
      open = text.indexOf("[", open + 1);
      continue;
    }
    if (close <= open) {
      close = text.indexOf("]", open + 1);
      if (close === -1) break;
    }
    if (text[close + 1] !== "(") {
      open = text.indexOf("[", open + 1);
      continue;
    }
    if (paren <= close + 1) {
      paren = text.indexOf(")", close + 2);
      if (paren === -1) break;
    }
    const start = image ? open - 1 : open;
    out += text.slice(from, start) + (image && images === "drop" ? "" : text.slice(open + 1, close));
    from = paren + 1;
    open = text.indexOf("[", from);
  }
  return from === 0 ? text : out + text.slice(from);
}

/**
 * Replaces each inline code span with `replace(content)`. A run of n backticks opens a span that
 * closes at the next run of exactly n backticks, as in CommonMark; a run with no partner is literal.
 */
function replaceCodeSpans(line: string, replace: (content: string) => string): string {
  if (!line.includes("`")) return line;
  const runs: Array<[start: number, length: number]> = [];
  for (let i = 0; i < line.length; ) {
    if (line[i] !== "`") {
      i++;
      continue;
    }
    let j = i;
    while (line[j] === "`") j++;
    runs.push([i, j - i]);
    i = j;
  }
  // nextSame[r]: the next run with the same length as run r, or -1.
  const nextSame = new Array<number>(runs.length);
  const lastOfLength = new Map<number, number>();
  for (let r = runs.length - 1; r >= 0; r--) {
    nextSame[r] = lastOfLength.get(runs[r][1]) ?? -1;
    lastOfLength.set(runs[r][1], r);
  }
  let out = "";
  let from = 0;
  for (let r = 0; r < runs.length; ) {
    const s = nextSame[r];
    if (s === -1) {
      r++;
      continue;
    }
    const [start, length] = runs[r];
    out += line.slice(from, start) + replace(line.slice(start + length, runs[s][0]));
    from = runs[s][0] + runs[s][1];
    r = s + 1;
  }
  return out + line.slice(from);
}

/** Removes HTML comments from one line. `state` carries a comment that spans several lines. */
function stripComments(line: string, state: { inComment: boolean }): string {
  let out = "";
  let i = 0;
  for (;;) {
    if (state.inComment) {
      const end = line.indexOf("-->", i);
      if (end === -1) return out;
      i = end + 3;
      state.inComment = false;
    } else {
      const start = line.indexOf("<!--", i);
      if (start === -1) return out + line.slice(i);
      out += line.slice(i, start);
      i = start + 4;
      state.inComment = true;
    }
  }
}

/** `*` and `_` emphasis removed. Underscores inside words, as in snake_case, stay. */
function stripEmphasis(text: string): string {
  const word = (ch: string | undefined) => ch !== undefined && /[\p{L}\p{N}]/u.test(ch);
  return text
    .replace(/\*+/g, "")
    .replace(/_+/g, (run: string, at: number, all: string) => (word(all[at - 1]) && word(all[at + run.length]) ? run : ""));
}

/** Collapse markdown to plain text: no emphasis, links or extra spaces. */
function plain(text: string, images: "alt" | "drop" = "alt"): string {
  return stripEmphasis(stripLinks(text, images)).replace(/\s+/g, " ").trim();
}

/**
 * The new fence state after `line`: a fence opens on ``` or ~~~ (a backtick fence's info string
 * has no backticks) and closes on a run of the same character at least as long, alone on its line.
 */
function fenceAfter(line: string, fence: string | null): string | null {
  const match = FENCE.exec(line);
  if (!match) return fence;
  const [, run, rest] = match;
  if (fence) return run[0] === fence[0] && run.length >= fence.length && !rest.trim() ? null : fence;
  return run[0] === "`" && rest.includes("`") ? null : run;
}

function startsLikeFence(text: string, from: number, to: number): boolean {
  let i = from;
  while (i < to && (text[i] === " " || text[i] === "\t")) i++;
  return text[i] === "`" || text[i] === "~";
}

/** Columns of leading whitespace, with a tab as 4. */
function indentOf(line: string): number {
  let n = 0;
  for (const ch of line) {
    if (ch === " ") n++;
    else if (ch === "\t") n += 4 - (n % 4);
    else break;
  }
  return n;
}

/** A horizontal rule such as `---`, `* * *` or `___`. */
function isRule(line: string): boolean {
  const t = line.trim();
  if (t.length < 3 || indentOf(line) > 3) return false;
  const ch = t[0];
  if (ch !== "-" && ch !== "*" && ch !== "_") return false;
  let count = 0;
  for (const c of t) {
    if (c === ch) count++;
    else if (c !== " " && c !== "\t") return false;
  }
  return count >= 3;
}

/** A GFM table delimiter row such as `|---|:--:|` or `--- | ---`. */
function isTableDelimiter(line: string): boolean {
  const t = line.trim();
  return t.includes("-") && t.includes("|") && /^[|:\- \t]+$/.test(t);
}

type Kind = "blank" | "code" | "heading" | "quote" | "table" | "rule" | "list" | "text";
interface Block {
  kind: Kind;
  text: string;
  indent: number;
}

/**
 * The reply as typed lines. Code becomes one `code` line per block, fenced or indented, so a reply
 * that ends in code never reads as a question; inline code spans become `code`; HTML comments go,
 * also when they span lines. `fence` is the fence still open where `text` starts.
 */
function blocks(text: string, fence: string | null = null): Block[] {
  const out: Block[] = [];
  const comment = { inComment: false };
  /** The last line that was neither blank nor indented: indented lines under a list item are not code. */
  let underList = false;
  for (const raw of text.replace(/\r\n?/g, "\n").split("\n")) {
    if (fence) {
      fence = fenceAfter(raw, fence);
      continue;
    }
    if (!comment.inComment) {
      const opened = fenceAfter(raw, null);
      if (opened) {
        fence = opened;
        out.push({ kind: "code", text: "[code]", indent: 0 });
        continue;
      }
    }
    const line = stripComments(replaceCodeSpans(raw, () => "code"), comment);
    const prev = out[out.length - 1];
    if (!line.trim()) {
      out.push({ kind: "blank", text: "", indent: 0 });
      continue;
    }
    const indent = indentOf(line);
    if (indent >= 4 && !underList && (!prev || prev.kind === "blank" || (prev.kind === "code" && prev.indent >= 4))) {
      // Indented code: needs a blank line (or more code) above it, as it can't interrupt a paragraph.
      if (!(prev?.kind === "code" && prev.indent >= 4)) out.push({ kind: "code", text: "[code]", indent });
      continue;
    }
    let kind: Kind = "text";
    if (HEADING.test(line)) kind = "heading";
    else if (QUOTE.test(line)) kind = "quote";
    else if (line.trimStart().startsWith("|") || isTableDelimiter(line)) kind = "table";
    else if (isRule(line)) kind = "rule";
    else if (LIST_ITEM.test(line)) kind = "list";
    if (indent < 4) underList = kind === "list" || (underList && kind === "text" && prev?.kind !== "blank");
    out.push({ kind, text: line, indent });
  }
  // GFM tables without leading pipes: a row with "|" above a delimiter row, and the rows below it.
  for (let i = 1; i < out.length; i++) {
    if (!isTableDelimiter(out[i].text) || !out[i - 1].text.includes("|")) continue;
    out[i - 1].kind = "table";
    let j = i;
    while (j < out.length && out[j].kind !== "blank" && out[j].kind !== "code") out[j++].kind = "table";
    i = j;
  }
  return out;
}

/** The end of a long reply, at a line start, with the code fence state where it begins. */
function tailOf(text: string): { text: string; fence: string | null } {
  if (text.length <= QUESTION_SCAN_CHARS) return { text, fence: null };
  const newline = text.indexOf("\n", text.length - QUESTION_SCAN_CHARS);
  const cut = newline === -1 ? text.length - QUESTION_SCAN_CHARS : newline + 1;
  // A code fence opened above the cut still applies below it. Only lines that start with ` or ~
  // can open or close one, so the rest are skipped without copying.
  let fence: string | null = null;
  for (let i = 0; i < cut; ) {
    let end = text.indexOf("\n", i);
    if (end === -1 || end > cut) end = cut;
    if (startsLikeFence(text, i, end)) fence = fenceAfter(text.slice(i, end), fence);
    i = end + 1;
  }
  return { text: text.slice(cut), fence };
}

/**
 * Sentences of plain text. A ".", "!", "?" or "…" ends one only before a space or the end, so dots
 * in file names, versions and URLs (`shared/project.ts`, `2.1.0`, `example.com`) don't; "。！？" always do.
 */
export function sentences(text: string): string[] {
  const out: string[] = [];
  let start = 0;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    const wide = WIDE_SENTENCE_END.includes(ch);
    if (!wide && !SENTENCE_END.includes(ch)) {
      i++;
      continue;
    }
    let j = i + 1;
    while (j < text.length && (SENTENCE_END.includes(text[j]) || WIDE_SENTENCE_END.includes(text[j]))) j++;
    while (j < text.length && CLOSERS.includes(text[j])) j++;
    if (wide || j >= text.length || /\s/.test(text[j])) {
      out.push(text.slice(start, j));
      start = j;
    }
    i = j;
  }
  out.push(text.slice(start));
  return out.map((s) => s.trim()).filter(Boolean);
}

/** The text without trailing emoji, such as "Ship it? 🚀" → "Ship it?". */
function trimTrailingEmoji(text: string): string {
  let end = text.length;
  while (end > 0) {
    let start = end - 1;
    const code = text.charCodeAt(start);
    if (code >= 0xdc00 && code <= 0xdfff && start > 0) start--;
    const ch = text.slice(start, end);
    if (ch === " " || EMOJI.test(ch)) end = start;
    else break;
  }
  return text.slice(0, end).trimEnd();
}

/**
 * What the reply asks the user, or null. Two signals, the first one that matches wins:
 * 1. A `Question for you:` line that ends the reply, or is followed only by one list of options.
 * 2. Otherwise, a last paragraph that ends with "?" or "？". Code, quotes, headings, tables and HTML
 *    comments don't count, and neither does a URL that ends in "?".
 * Deliberately conservative: a thread wrongly shown as waiting is worse than one that is missed.
 * With `markerOnly`, only signal 1 counts: a coordinator ends many replies with "?" while it
 * relays a thread's question, and that question is already listed under the thread.
 *
 * Only the last QUESTION_SCAN_CHARS characters are read (code fences above them are tracked), so a
 * huge reply costs no more than a long one. Both signals only look at the last paragraph and the
 * options under the marker, so the cap only matters when those alone are longer than that.
 */
export function detectQuestion(text: string, max = 200, options: { markerOnly?: boolean } = {}): string | null {
  const tail = tailOf(text);
  const lines = blocks(tail.text, tail.fence);
  const clip = (q: string) => (q.length > max ? `${q.slice(0, max - 1).trimEnd()}…` : q);
  const marked = markerQuestion(lines, clip);
  if (options.markerOnly) return marked ?? null;
  return marked ?? fallbackQuestion(lines, clip);
}

/** Signal 1. Returns undefined when there is no valid marker, so the fallback runs. */
function markerQuestion(lines: Block[], clip: (q: string) => string): string | null | undefined {
  let seen = false;
  let inLastParagraph = true;
  let onlyOptionsBelow = true;
  // The list lines below the current line, grouped by the blank lines between them.
  const groups: Block[][] = [];
  let group: Block[] = [];
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (line.kind === "blank") {
      if (seen) inLastParagraph = false;
      if (group.length) groups.push(group);
      group = [];
      continue;
    }
    if (!inLastParagraph && !onlyOptionsBelow) return undefined;
    seen = true;
    const marker = line.kind === "text" || line.kind === "list" ? MARKER_LINE.exec(line.text) : null;
    if (marker) {
      if (group.length) groups.push(group);
      const below = lines.slice(i + 1).filter((l) => l.kind !== "blank");
      if (line.kind === "list") {
        // A marker that is itself a list item counts only with nothing but its own sub-items below;
        // a sibling item below means the list is talking about the marker, not asking.
        if (below.some((l) => l.kind !== "list" || l.indent <= line.indent)) return undefined;
      } else if (!inLastParagraph && !isOneList(groups)) {
        return undefined;
      }
      let question = plain(marker[1]);
      if (!question) {
        // "Question for you:" alone on its line: the question is the text right under it.
        const next: string[] = [];
        for (let j = i + 1; j < lines.length && lines[j].kind === "text"; j++) next.push(lines[j].text);
        question = plain(next.join(" "));
      }
      return question ? clip(question) : null;
    }
    if (line.kind === "list") group.push(line);
    else onlyOptionsBelow = false;
  }
  return undefined;
}

/** Option lists under a marker form one list: one block, or a loose list of one item per block. */
function isOneList(groups: Block[][]): boolean {
  if (groups.length <= 1) return true;
  return groups.every((g) => {
    const top = g.reduce((min, l) => Math.min(min, l.indent), Infinity);
    return g.filter((l) => l.indent === top).length === 1;
  });
}

/** Signal 2: the last paragraph ends with a question mark. */
function fallbackQuestion(lines: Block[], clip: (q: string) => string): string | null {
  let end = lines.length - 1;
  while (end >= 0 && lines[end].kind === "blank") end--;
  if (end < 0 || (lines[end].kind !== "text" && lines[end].kind !== "list")) return null;
  // Headings, rules and code are blocks of their own, so they end the paragraph above them.
  let start = end;
  while (start > 0 && ["text", "list", "quote", "table"].includes(lines[start - 1].kind)) start--;
  const paragraph = lines.slice(start, end + 1);
  // A quote swallows the lines under it (lazy continuation), and a table its rows.
  if (paragraph.some((l) => l.kind === "quote" || l.kind === "table")) return null;
  const flat = trimTrailingEmoji(plain(paragraph.map((l) => l.text.replace(LIST_PREFIX, "")).join(" ")));
  if (!/[?？]["'”’)\]」』]*$/.test(flat)) return null;
  // A URL that ends in "?" is not a question.
  const lastWord = flat.slice(flat.lastIndexOf(" ") + 1);
  if (/^[("'<]*(?:[a-z][a-z0-9+.-]*:\/\/|www\.)/i.test(lastWord)) return null;
  // Show the sentence that asks, with the one before it when it is too short to stand alone.
  const parts = sentences(flat);
  let question = parts[parts.length - 1] ?? flat;
  if (question.length < 25 && parts.length > 1) question = `${parts[parts.length - 2]} ${question}`;
  return clip(question);
}

/** Leading markdown block markers: heading, quote, list bullet or number, task box. */
const LINE_PREFIX = /^[ \t]*(?:#{1,6}[ \t]+|>[ \t]?|[-*+][ \t]+|\d{1,9}[.)][ \t]+|\[[ xX]\][ \t]+)/;

/**
 * The first line of a reply that reads as prose, stripped of markdown, with its index in
 * `text.split("\n")` (after CRLF becomes LF). Skips code blocks, tables, rules, HTML comments and
 * lines that hold only images. Null when there is no such line.
 */
export function headline(text: string): { line: number; text: string } | null {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const comment = { inComment: false };
  let fence: string | null = null;
  let inTable = false;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (!raw.trim()) inTable = false;
    if (fence) {
      fence = fenceAfter(raw, fence);
      continue;
    }
    if (!comment.inComment) {
      fence = fenceAfter(raw, null);
      if (fence) continue;
    }
    // Keep the text of code spans, but hide "<" in it from the comment scan.
    let line = stripComments(replaceCodeSpans(raw, (code) => code.trim().replace(/</g, "")), comment);
    line = line.replace(//g, "<");
    if (!line.trim() || isRule(line)) continue;
    const t = line.trimStart();
    if (isTableDelimiter(line) || (line.includes("|") && isTableDelimiter(lines[i + 1] ?? ""))) inTable = true;
    if (inTable || t.startsWith("|")) continue;
    for (let before = ""; before !== line; ) {
      before = line;
      line = line.replace(LINE_PREFIX, "");
    }
    const result = plain(line, "drop").replace(/^summary:\s*/i, "");
    if (result) return { line: i, text: result };
  }
  return null;
}

/** First meaningful line of a reply, stripped of markdown, for the thread list. */
export function summarize(text: string, max = 140): string {
  const line = headline(text)?.text ?? "";
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}
