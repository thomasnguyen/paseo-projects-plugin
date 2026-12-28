import { execCommand, type PluginServerContext } from "@getpaseo/plugin/server";
import { coordinatorPrompt, reportMessage, threadPrompt } from "./server/prompts";
import { coordinatorTools, latestTurn, threadSummary } from "./server/threads";
import { logError } from "./server/log";
import { KEY, changedFilesRpc, detectQuestion, roleOf } from "./shared/project";
import { reportMode, turnSource } from "./shared/relay";

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

export default function contribute(server: PluginServerContext) {
  const tools = coordinatorTools();

  // Give coordinators their tools and role; give threads their role and the project instructions.
  server.addHook("agent.open.before", async ({ request }, { paseo }) => {
    const role = roleOf(request);
    if (role === "coordinator") {
      // A coordinator started with a `projects.role` label has no role in its metadata, and the
      // turn hooks only see metadata. Copy it over; not awaited, since a write waits for this open.
      if (request.metadata[KEY.role] !== "coordinator") {
        void paseo.agents
          .ref(request.agentId)
          .setMetadata({ [KEY.role]: "coordinator" })
          .catch((error) => logError("could not store coordinator role", request.agentId, error));
      }
      return {
        ...request,
        tools: [...request.tools, ...tools],
        appendSystemPrompt: [
          ...(request.appendSystemPrompt ?? []),
          coordinatorPrompt(str(request.metadata[KEY.name]) ?? str(request.labels[KEY.name]), str(request.metadata[KEY.instructions])),
        ],
      };
    }
    if (role === "thread") {
      const coordinatorId = str(request.metadata[KEY.coordinatorId]);
      let name: string | null = null;
      let instructions: string | null = null;
      if (coordinatorId) {
        try {
          const result = await paseo.agents.ref(coordinatorId).refresh();
          const metadata = (result?.agent.metadata ?? {}) as Record<string, unknown>;
          name = str(metadata[KEY.name]);
          instructions = str(metadata[KEY.instructions]);
        } catch (error) {
          logError("could not read coordinator", coordinatorId, error);
        }
      }
      return {
        ...request,
        appendSystemPrompt: [...(request.appendSystemPrompt ?? []), threadPrompt(name, request.title, instructions)],
      };
    }
    return undefined;
  });

  // When a coordinator ends a turn: store the question its reply asks the user, so the Threads
  // panel lists it under "Waiting on you", and finish a `/project` that ran while it was busy.
  server.addHook("agent.turn.after", async ({ agent, turnId, outcome }, { paseo }) => {
    if (agent.metadata[KEY.role] !== "coordinator") return;
    const handle = paseo.agents.ref(agent.id);
    try {
      if (outcome.kind === "completed") {
        const turn = await latestTurn(paseo, agent.id, turnId);
        // Only a `Question for you:` line counts: a coordinator that relays a thread's question also
        // ends with "?", and that question is already listed under the thread.
        const asked = detectQuestion(turn.reply, 200, { markerOnly: true });
        // The user's message answers the open question. A turn a thread report started does not, so
        // a reply to one that asks nothing leaves the question open.
        const userSpoke = turn.items.some((item) => item.type === "user_message");
        const previous = str(agent.metadata[KEY.question]);
        const question = asked ?? (userSpoke ? null : previous);
        if (question !== previous) await handle.setMetadata({ [KEY.question]: question });
      }
    } catch (error) {
      logError("could not store coordinator question", agent.id, error);
    }
    if (agent.metadata[KEY.pendingReload] !== true) return;
    try {
      // A reload interrupts a running turn, so wait for a turn end with nothing queued behind it.
      const current = (await handle.refresh())?.agent;
      if (!current || current.status === "running" || current.status === "initializing") return;
      await handle.setMetadata({ [KEY.pendingReload]: null });
      await handle.reload();
    } catch (error) {
      logError("could not reload coordinator", agent.id, error);
    }
  });

  // When a thread ends a turn: store its one-line summary and any question it asks the user, and
  // report its reply to the coordinator. How much is reported depends on who started the turn and
  // whether it says anything new (shared/relay.ts). A canceled turn only drops the earlier question.
  server.addHook("agent.turn.after", async ({ agent, turnId, outcome }, { paseo }) => {
    if (agent.metadata[KEY.role] !== "thread") return;
    if (outcome.kind === "canceled") {
      if (agent.metadata[KEY.question] != null) {
        await paseo.agents.ref(agent.id).setMetadata({ [KEY.question]: null }).catch((error) => logError("could not clear question", agent.id, error));
      }
      return;
    }
    const coordinatorId = str(agent.metadata[KEY.coordinatorId]);
    try {
      const turn = outcome.kind === "completed" ? await latestTurn(paseo, agent.id, turnId) : { reply: "", items: [] };
      const text = turn.reply;
      const summary = outcome.kind === "completed" ? threadSummary(text) : `Failed: ${outcome.error.message}`;
      // Detected once, on the full reply: the panel stores it and the report header carries it, so
      // the Threads panel and the coordinator's card always agree.
      const question = outcome.kind === "completed" ? detectQuestion(text) : null;
      const mode = reportMode({
        outcome: outcome.kind,
        source: turnSource(turn.items, coordinatorId, str(agent.metadata[KEY.task])),
        question,
        previousQuestion: str(agent.metadata[KEY.question]),
      });
      await paseo.agents.ref(agent.id).setMetadata({
        [KEY.summary]: summary || null,
        [KEY.question]: question,
        [KEY.reportedAt]: new Date().toISOString(),
        [KEY.resolvedAt]: null,
      });
      if (!coordinatorId || mode === "skip") return;
      await paseo.agents.ref(coordinatorId).send(
        reportMessage({
          title: agent.title,
          threadId: agent.id,
          outcome: outcome.kind,
          text,
          error: outcome.kind === "failed" ? outcome.error.message : undefined,
          question,
          mode,
        }),
        { activeTurnBehavior: "queue", sourceAgentId: agent.id },
      );
    } catch (error) {
      logError("thread report failed", agent.id, error);
    }
  });

  // Context tab: files changed in the workspace, from git.
  server.handle(changedFilesRpc, async ({ cwd }) => {
    try {
      const { stdout } = await execCommand("git", ["status", "--porcelain=v1", "--untracked-files=all"], {
        cwd,
        timeout: 10_000,
      });
      const files = stdout
        .split("\n")
        .filter((line) => line.length > 3)
        .map((line) => {
          const status = line.slice(0, 2).trim() || "M";
          let path = line.slice(3);
          if (path.includes(" -> ")) path = path.split(" -> ")[1];
          return { path: path.replace(/^"|"$/g, ""), status };
        })
        .slice(0, 200);
      return { files, error: null };
    } catch (error) {
      return { files: [], error: error instanceof Error ? error.message.split("\n")[0] : String(error) };
    }
  });

  return () => {};
}
