import { defineAgentTool, type AgentToolContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { KEY, THREAD_LABEL, summarize, threadGroup } from "../shared/project";
import { type TurnItem, formatBrief } from "../shared/relay";

type Paseo = AgentToolContext["paseo"];
type Metadata = Record<string, unknown>;

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

/** The agent's latest turn (or the given turn): its final reply, and the items that say who prompted it. */
export async function latestTurn(paseo: Paseo, agentId: string, turnId?: string | null): Promise<{ reply: string; items: TurnItem[] }> {
  const page = await paseo.agents.ref(agentId).timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true });
  const entries = (page.entries as Array<{ turnId?: string | null; item: unknown }>).filter(
    (entry) => turnId === undefined || entry.turnId === turnId,
  );
  const items = entries.map((entry) => entry.item as TurnItem);
  // Keep the trailing run of assistant text: the reply after the last tool call.
  const tail: string[] = [];
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item.type === "assistant_message" && typeof item.text === "string") tail.unshift(item.text);
    else if (item.type === "reasoning") continue;
    else if (tail.length > 0) break;
  }
  if (tail.length > 0) return { reply: tail.join(""), items };
  const reply = items
    .filter((item) => item.type === "assistant_message" && typeof item.text === "string")
    .map((item) => item.text as string)
    .join("");
  return { reply, items };
}

/** Text of the agent's final reply in its latest turn (or the given turn). */
export async function latestReply(paseo: Paseo, agentId: string, turnId?: string | null): Promise<string> {
  return (await latestTurn(paseo, agentId, turnId)).reply;
}

async function snapshot(paseo: Paseo, agentId: string) {
  const handle = paseo.agents.ref(agentId);
  const result = await handle.refresh();
  return result?.agent ?? null;
}

async function listThreads(paseo: Paseo, coordinatorId: string) {
  const result = await paseo.agents.list({ filter: { labels: { [THREAD_LABEL]: coordinatorId } } });
  return result.entries.map((entry) => entry.agent);
}

async function ownThread(paseo: Paseo, coordinatorId: string, threadId: string) {
  const agent = await snapshot(paseo, threadId);
  const metadata = (agent?.metadata ?? {}) as Metadata;
  if (!agent || metadata[KEY.coordinatorId] !== coordinatorId) {
    throw new Error(`No thread ${threadId} in this project. Call list_threads for valid ids.`);
  }
  return agent;
}

function describe(agent: Awaited<ReturnType<typeof listThreads>>[number]) {
  const metadata = (agent.metadata ?? {}) as Metadata;
  const group = threadGroup({
    status: agent.status,
    requiresAttention: agent.requiresAttention ?? false,
    attentionReason: agent.attentionReason ?? null,
    backgroundWorkCount: 0,
    // The panel groups by lastActivityAt; updatedAt also moves when this plugin writes metadata.
    lastActivityAt: (agent as { lastActivityAt?: string }).lastActivityAt ?? agent.updatedAt,
    resolvedAt: metadata[KEY.resolvedAt],
    question: metadata[KEY.question],
  });
  const question = group === "waiting" ? str(metadata[KEY.question]) : null;
  return {
    thread_id: agent.id,
    title: agent.title,
    state: { waiting: "waiting on user", working: "working", idle: "idle", resolved: "resolved" }[group],
    summary: question ? `Asks: ${question}` : str(metadata[KEY.summary]),
    last_activity: (agent as { lastActivityAt?: string }).lastActivityAt ?? agent.updatedAt,
  };
}

export function coordinatorTools() {
  const startThread = defineAgentTool({
    name: "start_thread",
    title: "Start thread",
    description:
      "Start a new thread: a separate agent in this workspace that works on one task and reports back here when it finishes each turn. The thread cannot see this conversation; the brief fields are all it knows, so make them complete.",
    input: z.object({
      title: z.string().min(1).max(80).describe("Short title, under 50 characters, shown in the Threads panel"),
      goal: z.string().min(1).describe("The one outcome wanted, in a sentence or two"),
      background: z
        .string()
        .optional()
        .describe("What the thread needs and cannot see: absolute paths, branches, decisions the user already made, what was tried"),
      done_when: z.string().min(1).describe("How the thread can tell it is finished: the check that must pass or the thing that must exist"),
      dont_touch: z
        .string()
        .optional()
        .describe("What to leave alone, and what needs the user's say first (paid calls, pushing, deploying, anything public)"),
      report: z.string().optional().describe("What you need in its final reply besides outcome, changes and checks"),
      model: z
        .string()
        .optional()
        .describe('Model for this thread as "provider/model", as Paseo\'s model picker names it. Omit to use your own model.'),
    }),
    async execute({ title, model, ...brief }, { agent, paseo }) {
      const coordinator = await snapshot(paseo, agent.id);
      if (!coordinator) throw new Error("Could not read this coordinator's settings.");
      const own = coordinator.model ? `${coordinator.provider}/${coordinator.model}` : coordinator.provider;
      const provider = model?.trim() || own;
      // A mode belongs to its provider and a thinking option to its model, so only matching ones carry over.
      const sameProvider = provider.split("/")[0] === coordinator.provider;
      const task = formatBrief(brief);
      const options = {
        config: {
          provider,
          ...(sameProvider && coordinator.currentModeId ? { modeId: coordinator.currentModeId } : {}),
          ...(provider === own && coordinator.thinkingOptionId ? { thinkingOptionId: coordinator.thinkingOptionId } : {}),
        },
        title,
        prompt: task,
        labels: { [THREAD_LABEL]: agent.id },
        metadata: {
          [KEY.role]: "thread",
          [KEY.coordinatorId]: agent.id,
          [KEY.task]: task,
        },
      };
      const thread = agent.workspaceId
        ? await paseo.workspaces.ref(agent.workspaceId).agents.create(options)
        : await paseo.agents.create({ ...options, cwd: agent.cwd });
      return {
        text: `Started thread "${title}" (thread_id ${thread.id}) on ${provider}. It will report back here when it finishes a turn.`,
        structuredContent: { thread_id: thread.id },
      };
    },
  });

  const listThreadsTool = defineAgentTool({
    name: "list_threads",
    title: "List threads",
    description: "List every thread in this project with its state (waiting on user, working, idle, resolved) and latest summary.",
    input: z.object({}),
    async execute(_input, { agent, paseo }) {
      const threads = (await listThreads(paseo, agent.id)).map(describe);
      if (threads.length === 0) return { text: "No threads yet.", structuredContent: { threads } };
      return {
        text: threads
          .map((t) => `- ${t.title ?? "(untitled)"} [${t.state}] thread_id ${t.thread_id}${t.summary ? `: ${t.summary}` : ""}`)
          .join("\n"),
        structuredContent: { threads },
      };
    },
  });

  const readThread = defineAgentTool({
    name: "read_thread",
    title: "Read thread",
    description: "Read a thread's brief, state, and its latest reply in full.",
    input: z.object({ thread_id: z.string() }),
    async execute({ thread_id }, { agent, paseo }) {
      const thread = await ownThread(paseo, agent.id, thread_id);
      const info = describe(thread);
      const reply = await latestReply(paseo, thread_id);
      const metadata = (thread.metadata ?? {}) as Metadata;
      return {
        text: [
          `Title: ${info.title ?? "(untitled)"}`,
          `State: ${info.state}`,
          "",
          "Brief:",
          str(metadata[KEY.task]) ?? "(unknown)",
          "",
          "Latest reply:",
          reply.trim() || "(no reply yet)",
        ].join("\n"),
      };
    },
  });

  const messageThread = defineAgentTool({
    name: "message_thread",
    title: "Message thread",
    description: "Send a follow-up message to an existing thread. If it is busy, the message waits until its current turn ends.",
    input: z.object({ thread_id: z.string(), message: z.string().min(1) }),
    async execute({ thread_id, message }, { agent, paseo }) {
      await ownThread(paseo, agent.id, thread_id);
      const handle = paseo.agents.ref(thread_id);
      await handle.setMetadata({ [KEY.resolvedAt]: null });
      await handle.send(message, { activeTurnBehavior: "queue", sourceAgentId: agent.id });
      return { text: `Sent to thread ${thread_id}. It will report back when it finishes.` };
    },
  });

  const resolveThread = defineAgentTool({
    name: "resolve_thread",
    title: "Resolve thread",
    description: "Mark a thread resolved (done), or reopen it with resolved=false.",
    input: z.object({ thread_id: z.string(), resolved: z.boolean().default(true) }),
    async execute({ thread_id, resolved }, { agent, paseo }) {
      await ownThread(paseo, agent.id, thread_id);
      await paseo.agents.ref(thread_id).setMetadata({ [KEY.resolvedAt]: resolved ? new Date().toISOString() : null });
      return { text: resolved ? `Resolved thread ${thread_id}.` : `Reopened thread ${thread_id}.` };
    },
  });

  return [startThread, listThreadsTool, readThread, messageThread, resolveThread];
}

export function threadSummary(text: string): string {
  return summarize(text);
}
