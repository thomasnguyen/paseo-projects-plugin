import { execCommand, type PluginServerContext } from "@getpaseo/plugin/server";
import { coordinatorPrompt, reportMessage, threadPrompt } from "./server/prompts";
import { coordinatorTools, latestReply, threadSummary } from "./server/threads";
import { logError } from "./server/log";
import { KEY, changedFilesRpc, detectQuestion, roleOf } from "./shared/project";

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

export default function contribute(server: PluginServerContext) {
  const tools = coordinatorTools();

  // Give coordinators their tools and role; give threads their role and the project instructions.
  server.addHook("agent.open.before", async ({ request }, { paseo }) => {
    const role = roleOf(request);
    if (role === "coordinator") {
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

  // When a thread ends a turn: store its one-line summary and any question it asks the user, and
  // report its reply to the coordinator. A canceled turn only drops the earlier question.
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
      const text = outcome.kind === "completed" ? await latestReply(paseo, agent.id, turnId) : "";
      const summary = outcome.kind === "completed" ? threadSummary(text) : `Failed: ${outcome.error.message}`;
      // Detected once, on the full reply: the panel stores it and the report header carries it, so
      // the Threads panel and the coordinator's card always agree.
      const question = outcome.kind === "completed" ? detectQuestion(text) : null;
      await paseo.agents.ref(agent.id).setMetadata({
        [KEY.summary]: summary || null,
        [KEY.question]: question,
        [KEY.reportedAt]: new Date().toISOString(),
        [KEY.resolvedAt]: null,
      });
      if (!coordinatorId) return;
      await paseo.agents.ref(coordinatorId).send(
        reportMessage({
          title: agent.title,
          threadId: agent.id,
          outcome: outcome.kind,
          text,
          error: outcome.kind === "failed" ? outcome.error.message : undefined,
          question,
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
