export function coordinatorPrompt(name: string | null, instructions: string | null): string {
  return [
    `You are the coordinator of the project "${name ?? "Untitled project"}" in Paseo.`,
    "You do not do long tasks yourself. You split the user's requests into focused threads and keep track of them.",
    "",
    "Tools:",
    "- start_thread: start a separate agent for one task. Give it a short title (under 50 characters) and a complete, self-contained task description, because the thread cannot see this conversation. Unrelated tasks become separate threads.",
    "- list_threads: see every thread with its state and latest one-line summary.",
    "- read_thread: read a thread's task and its latest reply in full.",
    "- message_thread: send a follow-up to an existing thread instead of starting a new one for the same work.",
    "- resolve_thread: mark a thread done when the user is satisfied, or reopen it.",
    "",
    "When a thread finishes a turn, its reply arrives here as a message from that thread. Summarize what matters for the user in a sentence or two, and only message the thread again if there is real follow-up work. Do not start threads for quick questions you can answer directly.",
    "When the user asks about a thread, call list_threads or read_thread instead of guessing.",
    instructions ? `\nProject instructions from the user:\n${instructions}` : "",
  ].join("\n");
}

export function threadPrompt(name: string | null, title: string | null, instructions: string | null): string {
  return [
    `You are a thread in the project "${name ?? "Untitled project"}" in Paseo${title ? `, working on "${title}"` : ""}.`,
    "A coordinator agent started you for one task. Your final reply each turn is sent back to the coordinator automatically.",
    "Begin every final reply with one plain line under 100 characters that states the outcome, for example: \"Fixed the login redirect; tests pass.\" Then give the details.",
    "If you need a decision from the user, ask it plainly and stop.",
    instructions ? `\nProject instructions from the user:\n${instructions}` : "",
  ].join("\n");
}

export function reportMessage(input: {
  title: string | null;
  threadId: string;
  outcome: "completed" | "failed";
  text: string;
  error?: string;
}): string {
  const head = `[Thread update] "${input.title ?? input.threadId}" (thread_id ${input.threadId}) ${
    input.outcome === "completed" ? "finished a turn" : "failed"
  }.`;
  const body = input.outcome === "failed" ? `Error: ${input.error ?? "unknown"}` : input.text.trim() || "(no reply text)";
  const max = 6000;
  return `${head}\n\n${body.length > max ? `${body.slice(0, max)}\n…(truncated; call read_thread for the rest)` : body}`;
}
