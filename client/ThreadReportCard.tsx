import type { PluginTheme } from "@getpaseo/plugin";
import {
  type PluginClientContext,
  type PluginTimelineItemProps,
  useAgent,
  useWorkspaceLayout,
} from "@getpaseo/plugin/client";
import { Icon, Markdown } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { z } from "zod";
import { type Report, parseReport, stripMarkdown } from "../shared/report";

// A thread's report reaches the coordinator as an `agent_message` tool call whose text starts with
// the header written by formatReport() in shared/report.ts. This file only changes how that item
// is drawn in the chat; the coordinator model still receives the full text. The card's state
// ("asks you" or not) comes from the header, which the server derived from the full reply with the
// same detectQuestion() the Threads panel uses. The card never re-detects.

const KIND = "thread-report";
const VERSION = 2;

const reportSchema = z.object({
  threadId: z.string(),
  title: z.string(),
  state: z.enum(["finished", "failed", "asks"]),
  question: z.string().nullable(),
  headline: z.string(),
  details: z.string(),
}) satisfies z.ZodType<Report>;

const STATE_LABEL: Record<Report["state"], string> = { finished: "finished", failed: "failed", asks: "asks you" };
const STATE_ICON: Record<Report["state"], string> = { finished: "CircleCheck", failed: "CircleX", asks: "CircleAlert" };

function stateColor(theme: PluginTheme, state: Report["state"]): string {
  return { finished: theme.colors.statusSuccess, failed: theme.colors.statusDanger, asks: theme.colors.statusWarning }[state];
}

function OpenThreadLink(props: { theme: PluginTheme; workspaceId: string; threadId: string }) {
  const layout = useWorkspaceLayout(props.workspaceId);
  const exists = useAgent(props.threadId, (agent) => agent.id) != null;
  if (!exists) return null;
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel="Open this thread in a tab"
      onPress={() => layout.open({ panelId: "paseo/agent", params: { agentId: props.threadId } })}
      style={{ flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start", paddingVertical: 4 }}
    >
      <Icon name="ExternalLink" size={13} color={props.theme.colors.accent} />
      <Text style={{ color: props.theme.colors.accent, fontSize: 13 }}>Open thread</Text>
    </Pressable>
  );
}

function ThreadReportCard({ theme, agentId, item }: PluginTimelineItemProps<Report>) {
  const report = item.data;
  const [expanded, setExpanded] = useState(false);
  const [hover, setHover] = useState(false);
  const workspaceId = useAgent(agentId, (agent) => agent.workspaceId);
  const color = stateColor(theme, report.state);
  // A title can hold line breaks; the header row is one line.
  const title = report.title.replace(/\s+/g, " ").trim();
  const question = report.state === "asks" && report.question && report.question !== report.headline ? report.question : null;
  const indent = 14 + 8;

  return (
    <View
      style={{
        borderWidth: 1,
        borderColor: theme.colors.border,
        borderRadius: 8,
        backgroundColor: hover ? theme.colors.surface1 : "transparent",
        marginVertical: 4,
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        accessibilityLabel={`${title}, ${STATE_LABEL[report.state]}: ${report.headline}${question ? ` ${question}` : ""}. ${expanded ? "Collapse" : "Expand"} report`}
        onPress={() => setExpanded((value) => !value)}
        onHoverIn={() => setHover(true)}
        onHoverOut={() => setHover(false)}
        style={{ paddingHorizontal: 10, paddingVertical: 8, gap: 2 }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Icon name={STATE_ICON[report.state]} size={14} color={color} />
          <Text numberOfLines={1} style={{ flexShrink: 1, color: theme.colors.foreground, fontSize: 13, fontWeight: "600" }}>
            {title}
          </Text>
          <Text style={{ color, fontSize: 12 }}>{STATE_LABEL[report.state]}</Text>
          <View style={{ flex: 1 }} />
          <Icon name={expanded ? "ChevronUp" : "ChevronDown"} size={14} color={theme.colors.foregroundMuted} />
        </View>
        <Text
          numberOfLines={expanded ? undefined : 1}
          style={{ marginLeft: indent, color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 19 }}
        >
          {report.headline}
        </Text>
        {question ? (
          <Text
            numberOfLines={expanded ? undefined : 1}
            style={{ marginLeft: indent, color: theme.colors.foreground, fontSize: 13, lineHeight: 19 }}
          >
            {question}
          </Text>
        ) : null}
      </Pressable>
      {expanded ? (
        <View
          style={{
            borderTopWidth: 1,
            borderTopColor: theme.colors.border,
            paddingHorizontal: 10,
            paddingTop: 6,
            paddingBottom: 8,
            gap: 6,
          }}
        >
          {report.details ? (
            Markdown ? (
              <Markdown>{report.details}</Markdown>
            ) : (
              <Text selectable style={{ color: theme.colors.foreground, fontSize: 14, lineHeight: 20 }}>
                {stripMarkdown(report.details)}
              </Text>
            )
          ) : null}
          {workspaceId ? <OpenThreadLink theme={theme} workspaceId={workspaceId} threadId={report.threadId} /> : null}
        </View>
      ) : null}
    </View>
  );
}

/** Draws thread reports in the coordinator chat as compact cards. Returns one cleanup. */
export function registerThreadReportCards(client: PluginClientContext): () => void {
  if (typeof client.addTimelineTransformer !== "function" || typeof client.addTimelineRenderer !== "function") {
    return () => {};
  }
  const removeRenderer = client.addTimelineRenderer({
    kind: KIND,
    version: VERSION,
    schema: reportSchema,
    Component: ThreadReportCard,
  });
  const removeTransformer = client.addTimelineTransformer({
    id: KIND,
    query: { itemType: "tool_call" },
    transform({ item }) {
      const message = item.agentMessage;
      if (!message || typeof message.text !== "string" || !message.text.startsWith("[Thread update]")) return undefined;
      const report = parseReport(message.text, message.sender?.title);
      if (!report) return undefined;
      return { items: [{ type: "plugin", kind: KIND, version: VERSION, data: report }] };
    },
  });
  return () => {
    removeTransformer();
    removeRenderer();
  };
}
