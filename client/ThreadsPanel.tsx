import type { PluginAgentSnapshot, PluginTheme } from "@getpaseo/plugin";
import {
  type AgentRef,
  type PluginWorkspacePanelProps,
  useAgent,
  useAgents,
  usePaseo,
  useWorkspace,
  useWorkspaceLayout,
} from "@getpaseo/plugin/client";
import { AgentChat, Icon, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { KEY, THREAD_LABEL, type ThreadGroup, roleOf, threadGroup } from "../shared/project";
import { makeCoordinator, relativeTime } from "./actions";
import { ContextTab } from "./ContextTab";
import { ThreadStatusIcon } from "./ThreadStatusIcon";

export interface ThreadsPanelParams {
  coordinatorId?: string;
}

interface TabState {
  coordinatorId?: string;
  threadId?: string;
  view?: "threads" | "context";
  collapsed?: ThreadGroup[];
}

const GROUP_ORDER: ThreadGroup[] = ["waiting", "working", "idle", "resolved"];
const GROUP_TITLE: Record<ThreadGroup, string> = {
  waiting: "Waiting on you",
  working: "Working",
  idle: "Idle",
  resolved: "Resolved",
};

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

export function groupOf(agent: PluginAgentSnapshot): ThreadGroup {
  return threadGroup({
    status: agent.status,
    requiresAttention: agent.requiresAttention,
    attentionReason: agent.attentionReason,
    backgroundWorkCount: agent.backgroundWork?.count ?? 0,
    lastActivityAt: agent.lastActivityAt,
    resolvedAt: agent.metadata[KEY.resolvedAt],
    question: agent.metadata[KEY.question],
  });
}

/** What the coordinator itself is waiting on the user for, while it sits idle. */
export function coordinatorQuestion(agent: PluginAgentSnapshot): string | null {
  if (agent.status === "running" || agent.status === "initializing") return null;
  return str(agent.metadata[KEY.question]);
}

export function ThreadsPanel(props: PluginWorkspacePanelProps<ThreadsPanelParams>) {
  const { theme, layout, workspaceId, params, tab } = props;
  const { setTitle, setState } = tab;
  const state = (tab.state ?? {}) as TabState;
  const update = (patch: Partial<TabState>) => setState({ ...state, ...patch } as Record<string, never>);

  const coordinators = useAgents({
    where: (a) => a.workspaceId === workspaceId && roleOf(a) === "coordinator",
    orderBy: ["lastActivityAt", "desc"],
  });
  const requested = params.coordinatorId ?? state.coordinatorId;
  const coordinatorRef = coordinators.find((ref) => ref.id === requested) ?? coordinators[0] ?? null;

  // A coordinator sent by a caller (composer pill, command) becomes the remembered one.
  useEffect(() => {
    if (params.coordinatorId && params.coordinatorId !== state.coordinatorId) {
      update({ coordinatorId: params.coordinatorId, threadId: undefined });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.coordinatorId, props.revision]);

  const projectName = useAgent(coordinatorRef?.id ?? "", (a) => str(a.metadata[KEY.name]) ?? str(a.labels[KEY.name]) ?? a.title);
  useEffect(() => {
    setTitle(projectName ? `Threads · ${projectName}` : null);
  }, [projectName, setTitle]);

  const pad = layout.compact ? 12 : 16;
  const root = { flex: 1, backgroundColor: theme.colors.surface0 };

  if (!coordinatorRef) {
    return (
      <View style={root}>
        <NoProject {...props} />
      </View>
    );
  }

  if (state.threadId) {
    return (
      <View style={root}>
        <ThreadView
          theme={theme}
          workspaceId={workspaceId}
          threadId={state.threadId}
          onBack={() => update({ threadId: undefined })}
        />
      </View>
    );
  }

  const view = state.view ?? "threads";
  return (
    <View style={root}>
      <Header
        theme={theme}
        pad={pad}
        workspaceId={workspaceId}
        coordinatorRef={coordinatorRef}
        coordinators={coordinators}
        view={view}
        onView={(next) => update({ view: next })}
        onCoordinator={(id) => update({ coordinatorId: id, threadId: undefined })}
      />
      {view === "threads" ? (
        <ThreadList
          theme={theme}
          pad={pad}
          workspaceId={workspaceId}
          coordinatorId={coordinatorRef.id}
          collapsed={state.collapsed ?? ["resolved"]}
          onCollapsed={(collapsed) => update({ collapsed })}
          onOpen={(threadId) => update({ threadId })}
        />
      ) : (
        <ContextTab theme={theme} pad={pad} workspaceId={workspaceId} coordinatorId={coordinatorRef.id} />
      )}
    </View>
  );
}

function Header(props: {
  theme: PluginTheme;
  pad: number;
  workspaceId: string;
  coordinatorRef: AgentRef;
  coordinators: readonly AgentRef[];
  view: "threads" | "context";
  onView(view: "threads" | "context"): void;
  onCoordinator(id: string): void;
}) {
  const { theme, pad, coordinatorRef, view } = props;
  const layout = useWorkspaceLayout(props.workspaceId);
  const asks = useAgent(coordinatorRef, (a) => coordinatorQuestion(a) !== null) ? 1 : 0;
  const waiting =
    useAgents({
      where: (a) => a.labels[THREAD_LABEL] === coordinatorRef.id && groupOf(a) === "waiting",
    }).length + asks;
  const tabStyle = (active: boolean) => ({
    flexDirection: "row" as const,
    alignItems: "center" as const,
    gap: 6,
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: active ? theme.colors.border : "transparent",
    backgroundColor: active ? theme.colors.surface1 : "transparent",
  });
  return (
    <View style={{ paddingHorizontal: pad, paddingTop: pad, gap: 10 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Pressable accessibilityRole="tab" style={tabStyle(view === "threads")} onPress={() => props.onView("threads")}>
          <Icon name="ListTodo" size={15} color={theme.colors.foreground} />
          <Text style={{ color: theme.colors.foreground, fontSize: 14 }}>Threads</Text>
          {waiting > 0 ? (
            <View
              style={{
                minWidth: 18,
                height: 18,
                borderRadius: 9,
                paddingHorizontal: 5,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: theme.colors.accent,
              }}
            >
              <Text style={{ color: theme.colors.accentForeground, fontSize: 11, fontWeight: "600" }}>{waiting}</Text>
            </View>
          ) : null}
        </Pressable>
        <Pressable accessibilityRole="tab" style={tabStyle(view === "context")} onPress={() => props.onView("context")}>
          <Icon name="BookOpen" size={15} color={theme.colors.foreground} />
          <Text style={{ color: theme.colors.foreground, fontSize: 14 }}>Context</Text>
        </Pressable>
        <View style={{ flex: 1 }} />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Open the coordinator chat"
          style={{ padding: 6 }}
          onPress={() => layout.open({ panelId: "paseo/agent", params: { agentId: coordinatorRef.id } })}
        >
          <Icon name="MessageSquare" size={16} color={theme.colors.foregroundMuted} />
        </Pressable>
      </View>
      {props.coordinators.length > 1 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
          {props.coordinators.map((ref) => (
            <ProjectChip
              key={ref.key}
              theme={theme}
              agentRef={ref}
              active={ref.id === coordinatorRef.id}
              onPress={() => props.onCoordinator(ref.id)}
            />
          ))}
        </ScrollView>
      ) : null}
    </View>
  );
}

function ProjectChip(props: { theme: PluginTheme; agentRef: AgentRef; active: boolean; onPress(): void }) {
  const { theme } = props;
  const name = useAgent(props.agentRef, (a) => str(a.metadata[KEY.name]) ?? str(a.labels[KEY.name]) ?? a.title ?? "Project");
  return (
    <Pressable
      accessibilityRole="button"
      onPress={props.onPress}
      style={{
        paddingVertical: 4,
        paddingHorizontal: 10,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: props.active ? theme.colors.accent : theme.colors.border,
      }}
    >
      <Text style={{ color: props.active ? theme.colors.foreground : theme.colors.foregroundMuted, fontSize: 12 }}>
        {name}
      </Text>
    </Pressable>
  );
}

function ThreadList(props: {
  theme: PluginTheme;
  pad: number;
  workspaceId: string;
  coordinatorId: string;
  collapsed: ThreadGroup[];
  onCollapsed(collapsed: ThreadGroup[]): void;
  onOpen(threadId: string): void;
}) {
  const { theme, pad, coordinatorId } = props;
  const layout = useWorkspaceLayout(props.workspaceId);
  const asked = useAgent(coordinatorId, (a) => coordinatorQuestion(a));
  const [search, setSearch] = useState("");
  const needle = search.trim().toLowerCase();
  const groups = useAgents({
    where: (a) => {
      if (a.labels[THREAD_LABEL] !== coordinatorId) return false;
      if (!needle) return true;
      const haystack = `${a.title ?? ""} ${str(a.metadata[KEY.summary]) ?? ""} ${str(a.metadata[KEY.question]) ?? ""} ${str(a.metadata[KEY.task]) ?? ""}`;
      return haystack.toLowerCase().includes(needle);
    },
    orderBy: ["lastActivityAt", "desc"],
    groupBy: (a) => groupOf(a),
  });
  const ordered = GROUP_ORDER.map((key) => ({ key, items: groups.find((g) => g.key === key)?.items ?? [] })).filter(
    (g) => g.items.length > 0,
  );
  const coordinatorAsks = asked && (!needle || asked.toLowerCase().includes(needle)) ? asked : null;
  const total = ordered.reduce((n, g) => n + g.items.length, 0) + (coordinatorAsks ? 1 : 0);
  const waitingShown = ordered.some((g) => g.key === "waiting");

  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <View
        style={{
          marginHorizontal: pad,
          marginTop: 12,
          marginBottom: 4,
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          paddingHorizontal: 10,
          borderRadius: 8,
          backgroundColor: theme.colors.surface1,
          borderWidth: 1,
          borderColor: theme.colors.border,
        }}
      >
        <Icon name="Search" size={15} color={theme.colors.foregroundMuted} />
        <TextInput
          value={search}
          onChangeText={setSearch}
          placeholder="Search threads"
          placeholderTextColor={theme.colors.foregroundMuted}
          accessibilityLabel="Search threads"
          style={{ flex: 1, color: theme.colors.foreground, paddingVertical: 8, fontSize: 14 }}
        />
      </View>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: pad }}>
        {total === 0 ? (
          <Text style={{ color: theme.colors.foregroundMuted, padding: pad, lineHeight: 20 }}>
            {needle
              ? "No threads match."
              : "No threads yet. Ask the coordinator for something that takes a while, or several things at once, and it will start threads here."}
          </Text>
        ) : null}
        {coordinatorAsks && !waitingShown ? (
          <View style={{ marginTop: 10 }}>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13, paddingHorizontal: pad, paddingVertical: 6 }}>
              {GROUP_TITLE.waiting} · 1
            </Text>
            <CoordinatorAsksRow theme={theme} pad={pad} question={coordinatorAsks} onOpen={() => layout.open({ panelId: "paseo/agent", params: { agentId: coordinatorId } })} />
          </View>
        ) : null}
        {ordered.map((group) => {
          const isCollapsed = props.collapsed.includes(group.key);
          const extra = group.key === "waiting" && coordinatorAsks ? 1 : 0;
          return (
            <View key={group.key} style={{ marginTop: 10 }}>
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: !isCollapsed }}
                onPress={() =>
                  props.onCollapsed(
                    isCollapsed ? props.collapsed.filter((k) => k !== group.key) : [...props.collapsed, group.key],
                  )
                }
                style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: pad, paddingVertical: 6 }}
              >
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>
                  {GROUP_TITLE[group.key]} · {group.items.length + extra}
                </Text>
                <Icon
                  name={isCollapsed ? "ChevronRight" : "ChevronDown"}
                  size={14}
                  color={theme.colors.foregroundMuted}
                />
              </Pressable>
              {extra && !isCollapsed ? (
                <CoordinatorAsksRow theme={theme} pad={pad} question={coordinatorAsks ?? ""} onOpen={() => layout.open({ panelId: "paseo/agent", params: { agentId: coordinatorId } })} />
              ) : null}
              {isCollapsed
                ? null
                : group.items.map((ref) => (
                    <ThreadRow key={ref.key} theme={theme} pad={pad} agentRef={ref} onOpen={props.onOpen} />
                  ))}
            </View>
          );
        })}
      </ScrollView>
    </View>
  );
}

/** The coordinator's own open question, first under "Waiting on you". Opens the coordinator chat. */
function CoordinatorAsksRow(props: { theme: PluginTheme; pad: number; question: string; onOpen(): void }) {
  const { theme, pad } = props;
  const [hover, setHover] = useState(false);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`The coordinator asks: ${props.question}. Open the coordinator chat`}
      onPress={props.onOpen}
      onHoverIn={() => setHover(true)}
      onHoverOut={() => setHover(false)}
      style={{
        flexDirection: "row",
        gap: 10,
        paddingHorizontal: pad,
        paddingVertical: 10,
        marginHorizontal: 4,
        borderRadius: 10,
        backgroundColor: hover ? theme.colors.surface1 : "transparent",
      }}
    >
      <View style={{ paddingTop: 2 }}>
        <ThreadStatusIcon group="waiting" />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
        <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "500" }}>
          Coordinator
        </Text>
        <Text numberOfLines={2} style={{ color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 18 }}>
          {props.question}
        </Text>
      </View>
    </Pressable>
  );
}

function ThreadRow(props: { theme: PluginTheme; pad: number; agentRef: AgentRef; onOpen(threadId: string): void }) {
  const { theme, pad } = props;
  const row = useAgent(props.agentRef, (a) => {
    const group = groupOf(a);
    // A thread waiting on a question shows the question itself, like Claude Projects.
    const question = group === "waiting" ? str(a.metadata[KEY.question]) : null;
    return {
      title: a.title,
      summary: question ?? str(a.metadata[KEY.summary]) ?? str(a.metadata[KEY.task]),
      group,
      unread: a.requiresAttention && a.attentionReason === "finished",
      lastActivityAt: a.lastActivityAt,
      status: a.status,
    };
  });
  const [hover, setHover] = useState(false);
  if (!row) return null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${row.title ?? "Thread"}, ${GROUP_TITLE[row.group]}`}
      onPress={() => props.onOpen(props.agentRef.id)}
      onHoverIn={() => setHover(true)}
      onHoverOut={() => setHover(false)}
      style={{
        flexDirection: "row",
        gap: 10,
        paddingHorizontal: pad,
        paddingVertical: 10,
        marginHorizontal: 4,
        borderRadius: 10,
        backgroundColor: hover ? theme.colors.surface1 : "transparent",
      }}
    >
      <View style={{ paddingTop: 2 }}>
        <ThreadStatusIcon group={row.group} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text numberOfLines={1} style={{ flex: 1, color: theme.colors.foreground, fontSize: 14, fontWeight: "500" }}>
            {row.title ?? "Untitled thread"}
          </Text>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{relativeTime(row.lastActivityAt)}</Text>
          {row.unread ? (
            <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: theme.colors.accent }} />
          ) : null}
        </View>
        {row.summary ? (
          <Text numberOfLines={2} style={{ color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 18 }}>
            {row.summary}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}

function ThreadView(props: { theme: PluginTheme; workspaceId: string; threadId: string; onBack(): void }) {
  const { theme, threadId } = props;
  const paseo = usePaseo();
  const toast = useToast();
  const layout = useWorkspaceLayout(props.workspaceId);
  const thread = useAgent(threadId, (a) => ({ title: a.title, group: groupOf(a), resolved: typeof a.metadata[KEY.resolvedAt] === "string" }));
  const button = { flexDirection: "row" as const, alignItems: "center" as const, gap: 5, padding: 6, borderRadius: 6 };
  const label = { color: theme.colors.foregroundMuted, fontSize: 12 };

  if (!thread) {
    return (
      <View style={{ padding: 16, gap: 12 }}>
        <Text style={{ color: theme.colors.foregroundMuted }}>This thread is no longer available.</Text>
        <Pressable accessibilityRole="button" onPress={props.onBack}>
          <Text style={{ color: theme.colors.accent }}>Back to threads</Text>
        </Pressable>
      </View>
    );
  }

  const setResolved = async (resolved: boolean) => {
    try {
      await paseo.agents.ref(threadId).setMetadata({ [KEY.resolvedAt]: resolved ? new Date().toISOString() : null });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not update the thread");
    }
  };

  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 4,
          paddingHorizontal: 8,
          paddingVertical: 8,
          borderBottomWidth: 1,
          borderBottomColor: theme.colors.border,
        }}
      >
        <Pressable accessibilityRole="button" accessibilityLabel="Back to threads" onPress={props.onBack} style={button}>
          <Icon name="ArrowLeft" size={16} color={theme.colors.foreground} />
        </Pressable>
        <ThreadStatusIcon group={thread.group} />
        <Text numberOfLines={1} style={{ flex: 1, color: theme.colors.foreground, fontSize: 14, fontWeight: "500" }}>
          {thread.title ?? "Untitled thread"}
        </Text>
        <Pressable
          accessibilityRole="button"
          onPress={() => setResolved(!thread.resolved)}
          style={button}
        >
          <Icon name={thread.resolved ? "RotateCcw" : "Check"} size={14} color={theme.colors.foregroundMuted} />
          <Text style={label}>{thread.resolved ? "Reopen" : "Resolve"}</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Open thread in a tab"
          onPress={() => layout.open({ panelId: "paseo/agent", params: { agentId: threadId } })}
          style={button}
        >
          <Icon name="ExternalLink" size={14} color={theme.colors.foregroundMuted} />
        </Pressable>
      </View>
      {typeof AgentChat === "function" ? (
        <View style={{ flex: 1, minHeight: 0 }}>
          <AgentChat agentId={threadId} composer={{ controls: "none", placeholder: "Reply to this thread" }} />
        </View>
      ) : (
        <Pressable
          accessibilityRole="button"
          style={{ padding: 16 }}
          onPress={() => layout.open({ panelId: "paseo/agent", params: { agentId: threadId } })}
        >
          <Text style={{ color: theme.colors.accent }}>Open this thread in a tab</Text>
        </Pressable>
      )}
    </View>
  );
}

function NoProject({ theme, layout, workspaceId }: PluginWorkspacePanelProps<ThreadsPanelParams>) {
  const paseo = usePaseo();
  const toast = useToast();
  const workspaceName = useWorkspace(workspaceId, (w) => w.title ?? w.name);
  const candidates = useAgents({
    where: (a) =>
      a.workspaceId === workspaceId && !a.background && !a.labels[THREAD_LABEL] && roleOf(a) === null,
    orderBy: ["lastActivityAt", "desc"],
  });
  const pad = layout.compact ? 16 : 20;
  return (
    <ScrollView contentContainerStyle={{ padding: pad, gap: 14 }}>
      <Text style={{ color: theme.colors.foreground, fontSize: 17, fontWeight: "600" }}>No project here yet</Text>
      <Text style={{ color: theme.colors.foregroundMuted, lineHeight: 20 }}>
        A project is one coordinator chat that hands work to threads. Each thread is its own agent that runs in this
        workspace and reports back to the coordinator. Pick an agent to be the coordinator, or type /project in any
        agent's composer.
      </Text>
      {candidates.length === 0 ? (
        <Text style={{ color: theme.colors.foregroundMuted }}>Start an agent in this workspace first.</Text>
      ) : null}
      {candidates.slice(0, 8).map((ref) => (
        <CandidateRow
          key={ref.key}
          theme={theme}
          agentRef={ref}
          onPick={async (agent) => {
            try {
              const { reloaded } = await makeCoordinator(paseo, agent, workspaceName ?? agent.title ?? "Project");
              toast.show(
                reloaded
                  ? "Coordinator ready. Ask it for work and it will start threads."
                  : "Saved. The thread tools attach when this agent's current turn ends.",
                { variant: "success" },
              );
            } catch (error) {
              toast.error(error instanceof Error ? error.message : "Could not make this agent a coordinator");
            }
          }}
        />
      ))}
    </ScrollView>
  );
}

function CandidateRow(props: {
  theme: PluginTheme;
  agentRef: AgentRef;
  onPick(agent: { id: string; status: string; title: string | null }): void;
}) {
  const { theme } = props;
  const agent = useAgent(props.agentRef, (a) => ({ id: a.id, status: a.status, title: a.title, provider: a.provider }));
  if (!agent) return null;
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        padding: 12,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
      }}
    >
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: 14 }}>
          {agent.title ?? "Untitled agent"}
        </Text>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{agent.provider}</Text>
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Make ${agent.title ?? "this agent"} the coordinator`}
        onPress={() => props.onPick(agent)}
        style={{ paddingVertical: 6, paddingHorizontal: 10, borderRadius: 6, backgroundColor: theme.colors.accent }}
      >
        <Text style={{ color: theme.colors.accentForeground, fontSize: 13 }}>Make coordinator</Text>
      </Pressable>
    </View>
  );
}
