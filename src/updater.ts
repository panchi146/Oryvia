export interface UpdateCheckResult {
  available: boolean;
  configured?: boolean;
  version?: string;
  date?: string;
  body?: string;
  status?: string;
  error?: string;
  seq?: number;
}

export type UpdateStatus = "idle" | "checking" | "available" | "uptodate" | "unconfigured" | "error" | "downloading" | "installing";

export function statusFromUpdateResult(result: UpdateCheckResult): UpdateStatus {
  if (result.configured === false) return "unconfigured";
  if (result.status === "error") return "error";
  if (result.status === "checking") return "checking";
  if (result.status === "idle") return "idle";
  return result.available ? "available" : "uptodate";
}

export function statusFromUpdateError(error: unknown): UpdateStatus {
  return String(error).includes("updater_not_configured") ? "unconfigured" : "error";
}

export function finishUpdateActivity(previous: UpdateStatus): UpdateStatus {
  return ["checking", "downloading", "installing"].includes(previous) ? "idle" : previous;
}

// ── Settings Navigation Interface & Coordinator ──
export interface SettingsNavPayload {
  seq: number;
  tab: string;
}

export interface SettingsNavState {
  activeTab: string;
  lastSeq: number;
  userSelected: boolean;
}

export function resolveSettingsNavigation(
  current: SettingsNavState,
  incoming: SettingsNavPayload | null | undefined,
  source: "pending" | "event"
): SettingsNavState {
  if (!incoming || typeof incoming !== "object") return current;
  const { seq = 0, tab } = incoming;

  // If user has already explicitly chosen a tab inside Settings,
  // do NOT let a delayed cold-launch pending tab drag them back!
  if (source === "pending" && current.userSelected) {
    return current;
  }

  // If incoming sequence is strictly older than what we have already applied, reject it
  if (seq > 0 && seq < current.lastSeq) {
    return current;
  }

  const validTabs = ["general", "appearance", "notch", "dock", "overlays", "about", "calendar-sync"];
  if (!validTabs.includes(tab)) {
    return current;
  }

  const nextSeq = Math.max(current.lastSeq, seq);
  return {
    activeTab: tab,
    lastSeq: nextSeq,
    userSelected: false, // Reset on fresh external navigation
  };
}

// ── Updater Coordinator & Monotonic Transition ──
export interface UpdaterCoordinatorState {
  status: UpdateStatus;
  version: string;
  lastSeq: number;
}

export function handleCheckErrorTransition(
  coordinatorState: UpdaterCoordinatorState,
  requestId: number,
  activeRequestId: number,
  error: unknown
): { nextState: UpdaterCoordinatorState; applied: boolean } {
  // 1. If the request ID does not match the active in-flight request, it is stale - discard!
  if (requestId !== activeRequestId) {
    return { nextState: coordinatorState, applied: false };
  }

  // 2. If we are actively downloading or installing, late errors must not interrupt!
  if (coordinatorState.status === "downloading" || coordinatorState.status === "installing") {
    return { nextState: coordinatorState, applied: false };
  }

  // 3. If state is no longer 'checking' (e.g. an authoritative update-available arrived while in flight),
  // do NOT overwrite the successful or newer state with this check error!
  if (coordinatorState.status !== "checking") {
    return { nextState: coordinatorState, applied: false };
  }

  const errorStatus = statusFromUpdateError(error);
  return {
    nextState: {
      ...coordinatorState,
      status: errorStatus,
    },
    applied: true,
  };
}

export function applyUpdateStateTransition(
  current: UpdaterCoordinatorState,
  incoming: UpdateCheckResult | null | undefined
): UpdaterCoordinatorState {
  if (!incoming) return current;

  // Never overwrite active downloading or installing states with a check result
  if (current.status === "downloading" || current.status === "installing") {
    return current;
  }

  const incomingSeq = incoming.seq ?? 0;
  // If we already have a sequenced state (current.lastSeq > 0):
  // 1. Unsequenced payload (incomingSeq === 0) is rejected as stale/untrustworthy.
  // 2. Older payload (incomingSeq < current.lastSeq) is rejected.
  if (incomingSeq === 0 && current.lastSeq > 0) {
    return current;
  }
  if (incomingSeq > 0 && incomingSeq < current.lastSeq) {
    return current;
  }

  const nextSeq = incomingSeq > 0 ? incomingSeq : current.lastSeq;

  if (incoming.configured === false) {
    return { status: "unconfigured", version: "", lastSeq: nextSeq };
  }
  if (incoming.status === "error") {
    return { status: "error", version: "", lastSeq: nextSeq };
  }
  if (incoming.available && incoming.version) {
    return { status: "available", version: incoming.version, lastSeq: nextSeq };
  }
  if (incoming.status === "uptodate") {
    return { status: "uptodate", version: "", lastSeq: nextSeq };
  }
  if (incoming.status === "checking") {
    return { status: "checking", version: "", lastSeq: nextSeq };
  }
  if (incoming.status === "idle") {
    return { status: "idle", version: "", lastSeq: nextSeq };
  }

  // Fallback using statusFromUpdateResult
  const status = statusFromUpdateResult(incoming);
  const version = incoming.available ? (incoming.version ?? "") : "";
  return { status, version, lastSeq: nextSeq };
}
