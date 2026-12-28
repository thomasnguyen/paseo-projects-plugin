import {
  type PluginClientContext,
  type PluginComposerPillItemProps,
  useAgent,
  useAgents,
  useComposer,
  useWorkspaceLayout,
} from "@getpaseo/plugin/client";
import { ComposerPill, Toggle } from "@getpaseo/plugin/client/ui";
import { z } from "zod";
import { KEY, THREAD_LABEL, coordinatorDraftPatch, roleOf } from "./shared/project";
import { PANEL_ID, makeCoordinator, openThreadsPanel } from "./client/actions";
import { ThreadsPanel, coordinatorQuestion, groupOf } from "./client/ThreadsPanel";
import { registerThreadReportCards } from "./client/ThreadReportCard";

/** On a coordinator's composer: "Threads" with how many are waiting on you. Opens the panel. */
function ThreadsPill({ workspaceId, agentId }: PluginComposerPillItemProps) {
  const isCoordinator = useAgent(agentId, (a) => roleOf(a) === "coordinator");
  const threads = useAgents({ where: (a) => a.labels[THREAD_LABEL] === agentId });
  const asks = useAgent(agentId, (a) => coordinatorQuestion(a) !== null) ? 1 : 0;
  const waiting = useAgents({ where: (a) => a.labels[THREAD_LABEL] === agentId && groupOf(a) === "waiting" }).length + asks;
  const layout = useWorkspaceLayout(workspaceId);
  if (!isCoordinator) return null;
  const label = waiting > 0 ? `Threads · ${waiting} waiting` : `Threads · ${threads.length}`;
  return <ComposerPill icon="ListTodo" label={label} title="Open the Threads panel" onPress={() => openThreadsPanel(layout, agentId)} />;
}

/**
 * In a new agent's composer (a draft, or the New workspace screen): makes the agent a coordinator
 * when it is created. `/project` cannot do this, because Paseo only offers agent commands once the
 * agent exists; typed into a draft, `/project` is sent to the model as the first message.
 * Running agents use `/project` or the Command Center instead, so the toggle hides there.
 */
function CoordinatorToggle() {
  const composer = useComposer();
  if (composer.context === "agent") return null;
  const metadata = composer.agent.metadata;
  if (metadata[KEY.role] === "thread") return null;
  return (
    <Toggle
      title="Project coordinator"
      icon="Network"
      value={metadata[KEY.role] === "coordinator"}
      onValueChange={async ({ value }) => {
        const patch = coordinatorDraftPatch(metadata, value);
        if (patch) await composer.setMetadata(patch);
      }}
    />
  );
}

export default function contribute(client: PluginClientContext) {
  const cleanups: Array<() => void> = [];

  cleanups.push(
    client.addWorkspacePanel({
      id: PANEL_ID,
      title: "Threads",
      icon: "ListTodo",
      minWidth: 320,
      params: z.object({ coordinatorId: z.string().optional() }),
      Component: ThreadsPanel,
    }),
  );

  cleanups.push(
    client.addCommandCenterItem({
      id: "open-threads",
      title: "Open project threads",
      icon: "ListTodo",
      keywords: ["project", "threads", "coordinator"],
      context: "workspace",
      onSelect({ workspaceLayout }) {
        openThreadsPanel(workspaceLayout);
      },
    }),
  );

  const convert = async (
    ctx: { paseo: PluginClientContext["paseo"]; workspaceLayout: Parameters<typeof openThreadsPanel>[0] },
    agent: {
      id: string;
      status: string;
      title: string | null;
      metadata: Readonly<Record<string, unknown>>;
      labels: Readonly<Record<string, string>>;
    },
    name: string,
  ) => {
    if (agent.metadata[KEY.role] === "thread" || agent.labels[THREAD_LABEL]) return;
    await makeCoordinator(ctx.paseo, agent, name);
    openThreadsPanel(ctx.workspaceLayout, agent.id);
  };

  cleanups.push(
    client.addCommandCenterItem({
      id: "make-coordinator",
      title: "Make this agent a project coordinator",
      icon: "Network",
      keywords: ["project", "threads", "coordinator"],
      context: "agent",
      async onSelect(ctx) {
        await convert(ctx, ctx.agent, ctx.workspace.title ?? ctx.workspace.name);
      },
    }),
  );

  cleanups.push(
    client.addSlashCommand({
      name: "project",
      description: "Make this agent a project coordinator that runs work in threads",
      argumentHint: "[project name]",
      context: "agent",
      async onSubmit(ctx) {
        const existing = ctx.agent.metadata[KEY.name];
        const name =
          ctx.args.trim() || (typeof existing === "string" ? existing : "") || ctx.workspace.title || ctx.workspace.name;
        await convert(ctx, ctx.agent, name);
      },
    }),
  );

  if (client.addComposerItem) {
    cleanups.push(client.addComposerItem({ id: "coordinator", Component: CoordinatorToggle }));
  }

  if (client.addComposerPillItem) {
    cleanups.push(client.addComposerPillItem({ id: "threads", title: "Threads", Component: ThreadsPill }));
  }

  // Thread reports in the coordinator chat: a compact card instead of the raw message bubble.
  cleanups.push(registerThreadReportCards(client));

  return () => {
    for (const cleanup of cleanups.reverse()) cleanup();
  };
}
