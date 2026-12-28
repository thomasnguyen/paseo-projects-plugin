import type { PluginPaseoApi, PluginWorkspaceLayout } from "@getpaseo/plugin/client";
import { KEY } from "../shared/project";

export const PANEL_ID = "threads";

/** Turns an agent into a project coordinator and reopens it so it gets the thread tools. */
export async function makeCoordinator(
  paseo: PluginPaseoApi,
  agent: { id: string; status: string },
  name: string,
): Promise<{ reloaded: boolean }> {
  const handle = paseo.agents.ref(agent.id);
  // Reload reopens the session so agent.open.before attaches the tools. It would interrupt a
  // running turn, so a busy agent is flagged instead and the server reloads it when the turn ends.
  const busy = agent.status === "running";
  await handle.setMetadata({ [KEY.role]: "coordinator", [KEY.name]: name, [KEY.pendingReload]: busy ? true : null });
  if (busy) return { reloaded: false };
  await handle.reload();
  return { reloaded: true };
}

/** Reloads a coordinator so new instructions apply: now when idle, else when its turn ends. */
export async function reloadIfIdle(paseo: PluginPaseoApi, agent: { id: string; status: string }): Promise<boolean> {
  const handle = paseo.agents.ref(agent.id);
  if (agent.status === "running") {
    await handle.setMetadata({ [KEY.pendingReload]: true });
    return false;
  }
  await handle.reload();
  return true;
}

/** Opens the Threads panel to the right of the focused pane, or reveals it if already open. */
export function openThreadsPanel(layout: PluginWorkspaceLayout, coordinatorId?: string) {
  const state = layout.get();
  const params = coordinatorId ? { coordinatorId } : {};
  const open = state.tabs.find((tab) => tab.panelId.endsWith(`/${PANEL_ID}`));
  if (open) {
    layout.open({ panelId: PANEL_ID, params });
    return;
  }
  const paneId = state.focusedPaneId;
  layout.open(
    { panelId: PANEL_ID, params },
    paneId ? { placement: { type: "split", paneId, side: "right", size: 0.38 } } : undefined,
  );
}

export function relativeTime(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "";
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return "";
  const s = Math.max(0, Math.round((now - then) / 1000));
  if (s < 60) return "now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h`;
  const d = Math.round(h / 24);
  if (d < 7) return `${d}d`;
  const date = new Date(then);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${months[date.getMonth()]} ${date.getDate()}`;
}
