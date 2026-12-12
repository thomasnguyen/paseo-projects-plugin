import type { PluginTheme } from "@getpaseo/plugin";
import { useAgent, usePaseo, useRpc, useWorkspace, useWorkspaceLayout } from "@getpaseo/plugin/client";
import { Icon, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { KEY, changedFilesRpc } from "../shared/project";
import { reloadIfIdle } from "./actions";

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

const STATUS_LABEL: Record<string, string> = { M: "Modified", A: "Added", D: "Deleted", R: "Renamed", "??": "New" };

export function ContextTab(props: { theme: PluginTheme; pad: number; workspaceId: string; coordinatorId: string }) {
  const { theme, pad, workspaceId, coordinatorId } = props;
  const paseo = usePaseo();
  const toast = useToast();
  const layout = useWorkspaceLayout(workspaceId);
  const directory = useWorkspace(workspaceId, (w) => w.directory);
  const coordinator = useAgent(coordinatorId, (a) => ({
    status: a.status,
    name: str(a.metadata[KEY.name]) ?? a.title ?? "",
    instructions: str(a.metadata[KEY.instructions]) ?? "",
  }));

  const [name, setName] = useState(coordinator?.name ?? "");
  const [instructions, setInstructions] = useState(coordinator?.instructions ?? "");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    setName(coordinator?.name ?? "");
    setInstructions(coordinator?.instructions ?? "");
  }, [coordinatorId, coordinator?.name, coordinator?.instructions]);
  const dirty = coordinator != null && (name !== coordinator.name || instructions !== coordinator.instructions);

  const changedFiles = useRpc(changedFilesRpc);
  const files = useQuery({
    queryKey: ["projects.changed-files", directory],
    queryFn: () => changedFiles({ cwd: directory ?? "" }),
    enabled: !!directory,
    refetchInterval: 10_000,
  });

  const save = async () => {
    if (!coordinator) return;
    setSaving(true);
    try {
      await paseo.agents.ref(coordinatorId).setMetadata({
        [KEY.name]: name.trim() || null,
        [KEY.instructions]: instructions.trim() || null,
      });
      const reloaded = await reloadIfIdle(paseo, { id: coordinatorId, status: coordinator.status });
      toast.show(
        reloaded
          ? "Saved. The coordinator has the new instructions; threads get them when they next start."
          : "Saved. The coordinator picks them up after its current turn when it is reloaded.",
        { variant: "success" },
      );
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save");
    } finally {
      setSaving(false);
    }
  };

  const section = { color: theme.colors.foregroundMuted, fontSize: 13, marginBottom: 6 };
  const field = {
    color: theme.colors.foreground,
    backgroundColor: theme.colors.surface1,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 14,
  };
  const linkButton = {
    flexDirection: "row" as const,
    alignItems: "center" as const,
    gap: 6,
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: theme.colors.border,
  };

  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: pad, gap: 20 }}>
      <View>
        <Text style={section}>Project name</Text>
        <TextInput
          value={name}
          onChangeText={setName}
          placeholder="Untitled project"
          placeholderTextColor={theme.colors.foregroundMuted}
          accessibilityLabel="Project name"
          style={field}
        />
      </View>
      <View>
        <Text style={section}>Instructions</Text>
        <TextInput
          value={instructions}
          onChangeText={setInstructions}
          multiline
          placeholder="Goals, conventions, what to avoid. The coordinator and every thread see these."
          placeholderTextColor={theme.colors.foregroundMuted}
          accessibilityLabel="Project instructions"
          style={{ ...field, minHeight: 120, textAlignVertical: "top" }}
        />
        <View style={{ flexDirection: "row", justifyContent: "flex-end", marginTop: 8 }}>
          <Pressable
            accessibilityRole="button"
            disabled={!dirty || saving}
            onPress={save}
            style={{
              paddingVertical: 6,
              paddingHorizontal: 12,
              borderRadius: 6,
              backgroundColor: dirty ? theme.colors.accent : theme.colors.surface2,
            }}
          >
            <Text style={{ color: dirty ? theme.colors.accentForeground : theme.colors.foregroundMuted, fontSize: 13 }}>
              {saving ? "Saving…" : "Save"}
            </Text>
          </Pressable>
        </View>
      </View>
      <View>
        <View style={{ flexDirection: "row", alignItems: "center", marginBottom: 6 }}>
          <Text style={[section, { flex: 1, marginBottom: 0 }]}>Changed files</Text>
          <View style={{ flexDirection: "row", gap: 6 }}>
            <Pressable
              accessibilityRole="button"
              style={linkButton}
              onPress={() => layout.open({ panelId: "paseo/files" }, { placement: { type: "explorer" } })}
            >
              <Icon name="FolderOpen" size={14} color={theme.colors.foregroundMuted} />
              <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>Files</Text>
            </Pressable>
            <Pressable accessibilityRole="button" style={linkButton} onPress={() => layout.open({ panelId: "paseo/diff" })}>
              <Icon name="GitCompare" size={14} color={theme.colors.foregroundMuted} />
              <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>Diff</Text>
            </Pressable>
          </View>
        </View>
        {files.data?.error ? (
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>Not a git folder, so changes are not tracked.</Text>
        ) : files.data && files.data.files.length === 0 ? (
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>No uncommitted changes.</Text>
        ) : null}
        {files.data?.files.map((file) => (
          <Pressable
            key={file.path}
            accessibilityRole="button"
            accessibilityLabel={`Open ${file.path}`}
            onPress={() => layout.open({ panelId: "paseo/file", params: { path: file.path } })}
            style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 6 }}
          >
            <Icon name="FileText" size={14} color={theme.colors.foregroundMuted} />
            <Text numberOfLines={1} style={{ flex: 1, color: theme.colors.foreground, fontSize: 13 }}>
              {file.path}
            </Text>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>{STATUS_LABEL[file.status] ?? file.status}</Text>
          </Pressable>
        ))}
      </View>
    </ScrollView>
  );
}
