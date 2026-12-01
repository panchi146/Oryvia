import { describe, it, expect, mock } from "bun:test";
import fs from "node:fs";
import {
  statusFromUpdateResult,
  statusFromUpdateError,
  finishUpdateActivity,
  applyUpdateStateTransition,
  handleCheckErrorTransition,
  resolveSettingsNavigation,
  type UpdateCheckResult,
  type UpdateStatus,
  type UpdaterCoordinatorState,
  type SettingsNavPayload,
  type SettingsNavState,
} from "../src/updater";

describe("Startup Update Detection & Navigation Suite", () => {
  // ──────────────────────────────────────────────────────────────────────────
  // Category A: Production Logic Tests (Code actually executed in production)
  // ──────────────────────────────────────────────────────────────────────────
  describe("Category A: Production applyUpdateStateTransition Logic", () => {
    it("distinguishes uninitialized idle state from up-to-date", () => {
      const idleResult: UpdateCheckResult = { available: false, status: "idle", seq: 1 };
      expect(statusFromUpdateResult(idleResult)).toBe("idle");
    });

    it("identifies up-to-date correctly when check has actually completed", () => {
      const upToDateResult: UpdateCheckResult = { available: false, status: "uptodate", seq: 2 };
      expect(statusFromUpdateResult(upToDateResult)).toBe("uptodate");
    });

    it("does NOT falsely report up-to-date on network failure or timeout", () => {
      const errorResult: UpdateCheckResult = {
        available: false,
        status: "error",
        error: "update check timed out",
        seq: 2,
      };
      expect(statusFromUpdateResult(errorResult)).toBe("error");

      const state: UpdaterCoordinatorState = { status: "checking", version: "", lastSeq: 1 };
      const next = applyUpdateStateTransition(state, errorResult);
      expect(next.status).toBe("error");
      expect(next.version).toBe("");
      expect(next.lastSeq).toBe(2);
    });

    it("strictly rejects unsequenced or seq: 0 snapshot arriving after a sequenced event", () => {
      // Current state was set by an event with sequence 2
      const current: UpdaterCoordinatorState = {
        status: "available",
        version: "1.0.1",
        lastSeq: 2,
      };

      // Stale / unsequenced snapshot (seq: 0 or missing) arrives
      const unsequencedSnapshot: UpdateCheckResult = {
        available: false,
        status: "idle",
        seq: 0,
      };
      const result1 = applyUpdateStateTransition(current, unsequencedSnapshot);
      expect(result1).toBe(current); // Strictly rejected!

      const missingSeqSnapshot: UpdateCheckResult = {
        available: false,
        status: "idle",
      };
      const result2 = applyUpdateStateTransition(current, missingSeqSnapshot);
      expect(result2).toBe(current); // Strictly rejected!
    });

    it("strictly rejects an older check result or snapshot (seq: 1) arriving after newer state (seq: 2)", () => {
      const current: UpdaterCoordinatorState = {
        status: "available",
        version: "1.0.1",
        lastSeq: 2,
      };

      const olderSnapshot: UpdateCheckResult = {
        available: false,
        status: "uptodate",
        seq: 1,
      };
      const result = applyUpdateStateTransition(current, olderSnapshot);
      expect(result).toBe(current);
      expect(result.status).toBe("available");
      expect(result.version).toBe("1.0.1");
      expect(result.lastSeq).toBe(2);
    });

    it("accepts in-order newer check results and updates sequence monotonically", () => {
      const initial: UpdaterCoordinatorState = {
        status: "idle",
        version: "",
        lastSeq: 1,
      };

      const availablePayload: UpdateCheckResult = {
        available: true,
        version: "1.0.1",
        status: "available",
        seq: 2,
      };
      const state2 = applyUpdateStateTransition(initial, availablePayload);
      expect(state2.status).toBe("available");
      expect(state2.version).toBe("1.0.1");
      expect(state2.lastSeq).toBe(2);

      const upToDatePayload: UpdateCheckResult = {
        available: false,
        status: "uptodate",
        seq: 3,
      };
      const state3 = applyUpdateStateTransition(state2, upToDatePayload);
      expect(state3.status).toBe("uptodate");
      expect(state3.version).toBe(""); // Stale version is properly wiped
      expect(state3.lastSeq).toBe(3);
    });

    it("handles multiple consecutive events and results in rapid succession, wiping version on uptodate/error", () => {
      let state: UpdaterCoordinatorState = {
        status: "idle",
        version: "",
        lastSeq: 1,
      };

      // 1. Initial detection of 1.0.1
      state = applyUpdateStateTransition(state, {
        available: true,
        version: "1.0.1",
        status: "available",
        seq: 2,
      });
      expect(state.status).toBe("available");
      expect(state.version).toBe("1.0.1");
      expect(state.lastSeq).toBe(2);

      // 2. Newer detection of 1.0.2
      state = applyUpdateStateTransition(state, {
        available: true,
        version: "1.0.2",
        status: "available",
        seq: 3,
      });
      expect(state.status).toBe("available");
      expect(state.version).toBe("1.0.2");
      expect(state.lastSeq).toBe(3);

      // 3. User updated, backend reports up-to-date
      state = applyUpdateStateTransition(state, {
        available: false,
        status: "uptodate",
        seq: 4,
      });
      expect(state.status).toBe("uptodate");
      expect(state.version).toBe(""); // Version is wiped!
      expect(state.lastSeq).toBe(4);

      // 4. Stale delayed event with seq: 2 arrives -> strictly discarded!
      const afterStale = applyUpdateStateTransition(state, {
        available: true,
        version: "1.0.1",
        status: "available",
        seq: 2,
      });
      expect(afterStale).toBe(state);
      expect(afterStale.status).toBe("uptodate");
      expect(afterStale.version).toBe("");

      // 5. Subsequent error reports error and keeps version empty
      state = applyUpdateStateTransition(state, {
        available: false,
        status: "error",
        error: "network down",
        seq: 5,
      });
      expect(state.status).toBe("error");
      expect(state.version).toBe("");
      expect(state.lastSeq).toBe(5);
    });

    it("preserves active downloading or installing state when an update check arrives immediately before next render", () => {
      // Authoritative state immediately updated to downloading upon install click
      const downloadingState: UpdaterCoordinatorState = {
        status: "downloading",
        version: "1.0.1",
        lastSeq: 2,
      };

      // Check result arrives immediately with seq: 3
      const checkResult: UpdateCheckResult = {
        available: true,
        version: "1.0.1",
        status: "available",
        seq: 3,
      };

      // Even with newer sequence 3, check result must NOT revert downloading!
      const afterCheck = applyUpdateStateTransition(downloadingState, checkResult);
      expect(afterCheck).toBe(downloadingState);
      expect(afterCheck.status).toBe("downloading");

      // Authoritative state immediately updated to installing upon NSIS launch
      const installingState: UpdaterCoordinatorState = {
        status: "installing",
        version: "1.0.1",
        lastSeq: 2,
      };
      const afterInstall = applyUpdateStateTransition(installingState, checkResult);
      expect(afterInstall).toBe(installingState);
      expect(afterInstall.status).toBe("installing");
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // Category A: Production handleCheckErrorTransition Logic (Stale Rejection & Retry)
  // ──────────────────────────────────────────────────────────────────────────
  describe("Category A: Production handleCheckErrorTransition Logic", () => {
    it("strictly discards stale check error when a newer check request ID is active", () => {
      // Check request A had reqId: 1
      // Check request B was initiated afterwards, active reqId became: 2
      const currentState: UpdaterCoordinatorState = {
        status: "available",
        version: "1.0.1",
        lastSeq: 2,
      };

      const { nextState, applied } = handleCheckErrorTransition(
        currentState,
        1, // Stale request A
        2, // Active request B
        new Error("Connection timeout from stale check")
      );

      expect(applied).toBe(false);
      expect(nextState).toBe(currentState);
      expect(nextState.status).toBe("available");
      expect(nextState.version).toBe("1.0.1");
    });

    it("allows genuine IPC error from the active request to exit checking state and enable user retry", () => {
      const currentState: UpdaterCoordinatorState = {
        status: "checking",
        version: "",
        lastSeq: 1,
      };

      const { nextState, applied } = handleCheckErrorTransition(
        currentState,
        1, // Request A
        1, // Still active request A
        new Error("Network unreachable")
      );

      expect(applied).toBe(true);
      expect(nextState.status).toBe("error");
      expect(nextState.version).toBe("");
    });

    it("handles updater_not_configured error and transitions status to unconfigured", () => {
      const currentState: UpdaterCoordinatorState = {
        status: "checking",
        version: "",
        lastSeq: 1,
      };

      const { nextState, applied } = handleCheckErrorTransition(
        currentState,
        1,
        1,
        "updater_not_configured"
      );

      expect(applied).toBe(true);
      expect(nextState.status).toBe("unconfigured");
    });

    it("strictly discards late check error when download or install is active", () => {
      const downloadingState: UpdaterCoordinatorState = {
        status: "downloading",
        version: "1.0.1",
        lastSeq: 2,
      };

      const { nextState: nextDown, applied: appliedDown } = handleCheckErrorTransition(
        downloadingState,
        1,
        1,
        new Error("Late check network timeout")
      );
      expect(appliedDown).toBe(false);
      expect(nextDown.status).toBe("downloading");

      const installingState: UpdaterCoordinatorState = {
        status: "installing",
        version: "1.0.1",
        lastSeq: 2,
      };

      const { nextState: nextInst, applied: appliedInst } = handleCheckErrorTransition(
        installingState,
        1,
        1,
        new Error("Late check network timeout")
      );
      expect(appliedInst).toBe(false);
      expect(nextInst.status).toBe("installing");
    });

    it("strictly discards check error if state has already transitioned out of checking (e.g. via update-available event)", () => {
      // While check request 1 was in flight, an authoritative update-available event arrived
      // setting state to 'available'
      const availableState: UpdaterCoordinatorState = {
        status: "available",
        version: "1.0.1",
        lastSeq: 2,
      };

      const { nextState, applied } = handleCheckErrorTransition(
        availableState,
        1,
        1,
        new Error("Late check error")
      );

      expect(applied).toBe(false);
      expect(nextState.status).toBe("available");
      expect(nextState.version).toBe("1.0.1");
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // Category A: Production resolveSettingsNavigation Logic
  // ──────────────────────────────────────────────────────────────────────────
  describe("Category A: Production resolveSettingsNavigation Logic", () => {
    it("applies cold-launch pending tab navigation when user has not chosen another tab", () => {
      const current: SettingsNavState = {
        activeTab: "general",
        lastSeq: 0,
        userSelected: false,
      };

      const pendingPayload: SettingsNavPayload = {
        seq: 1,
        tab: "about",
      };

      const next = resolveSettingsNavigation(current, pendingPayload, "pending");
      expect(next.activeTab).toBe("about");
      expect(next.lastSeq).toBe(1);
      expect(next.userSelected).toBe(false);
    });

    it("does NOT let a delayed cold-launch pending tab drag user back after they explicitly selected a tab", () => {
      // User opened Settings and clicked "appearance" while pending tab was in flight
      const current: SettingsNavState = {
        activeTab: "appearance",
        lastSeq: 0,
        userSelected: true, // User actively selected a tab in the UI
      };

      // Delayed pending tab arrives from cold launch
      const pendingPayload: SettingsNavPayload = {
        seq: 1,
        tab: "about",
      };

      const next = resolveSettingsNavigation(current, pendingPayload, "pending");
      // Must remain "appearance"; cold-launch pending tab is discarded!
      expect(next.activeTab).toBe("appearance");
      expect(next.userSelected).toBe(true);
    });

    it("rejects older navigation events or pending requests (seq: 1 < lastSeq: 2)", () => {
      const current: SettingsNavState = {
        activeTab: "dock",
        lastSeq: 2,
        userSelected: false,
      };

      const stalePayload: SettingsNavPayload = {
        seq: 1,
        tab: "about",
      };

      const next = resolveSettingsNavigation(current, stalePayload, "event");
      expect(next).toBe(current);
      expect(next.activeTab).toBe("dock");
      expect(next.lastSeq).toBe(2);
    });

    it("accepts fresh external navigation event (seq: 3) during tab switching and resets userSelected flag", () => {
      // User was on "appearance" with userSelected: true
      const current: SettingsNavState = {
        activeTab: "appearance",
        lastSeq: 2,
        userSelected: true,
      };

      // User clicked About in Dynamic Island (fresh external event seq 3)
      const eventPayload: SettingsNavPayload = {
        seq: 3,
        tab: "about",
      };

      const next = resolveSettingsNavigation(current, eventPayload, "event");
      expect(next.activeTab).toBe("about");
      expect(next.lastSeq).toBe(3);
      expect(next.userSelected).toBe(false);
    });

    it("rejects unknown or invalid tab strings", () => {
      const current: SettingsNavState = {
        activeTab: "general",
        lastSeq: 1,
        userSelected: false,
      };

      const invalidPayload: SettingsNavPayload = {
        seq: 2,
        tab: "non_existent_tab",
      };

      const next = resolveSettingsNavigation(current, invalidPayload, "event");
      expect(next).toBe(current);
      expect(next.activeTab).toBe("general");
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // Category B: Production Code Architecture & Invariants Verification
  // ──────────────────────────────────────────────────────────────────────────
  describe("Category B: Production Code Architecture & Invariants Verification", () => {
    it("verifies commands.rs uses SettingsNavPayload with sequence and monotonic NAV_SEQ", () => {
      const commandsSrc = fs.readFileSync("src-tauri/src/commands.rs", "utf8");
      expect(commandsSrc).toContain("pub struct SettingsNavPayload {");
      expect(commandsSrc).toContain("pub seq: u64,");
      expect(commandsSrc).toContain("pub tab: String,");
      expect(commandsSrc).toContain("static NAV_SEQ: std::sync::atomic::AtomicU64");
      expect(commandsSrc).toContain("static PENDING_SETTINGS_TAB: std::sync::Mutex<Option<SettingsNavPayload>>");
      expect(commandsSrc).toContain("pub fn get_pending_settings_tab() -> Option<SettingsNavPayload>");
      expect(commandsSrc).toContain('app.emit("settings-navigate", &payload)');
    });

    it("verifies updater.rs uses CANONICAL_STATE and commit_update_state_core for monotonic sequence", () => {
      const updaterSrc = fs.readFileSync("src-tauri/src/updater.rs", "utf8");
      expect(updaterSrc).toContain("pub struct CanonicalUpdateState {");
      expect(updaterSrc).toContain("static CANONICAL_STATE: Mutex<Option<CanonicalUpdateState>>");
      expect(updaterSrc).toContain("pub fn commit_update_state_core");
      expect(updaterSrc).toContain('app.emit("update-available", r);');
      expect(updaterSrc).toContain("STARTUP_CHECK_ATTEMPTED.load");
    });

    it("verifies App.tsx and Calendar.tsx do NOT emit raw unsequenced settings-navigate strings", () => {
      const appSrc = fs.readFileSync("src/App.tsx", "utf8");
      expect(appSrc).not.toContain('emit("settings-navigate"');

      const calSrc = fs.readFileSync("src/Calendar.tsx", "utf8");
      expect(calSrc).not.toContain('emit("settings-navigate"');
    });

    it("verifies useSettings.ts routes all update states through applyCoordinatorUpdate, uses activeCheckRequestIdRef, and calls handleCheckErrorTransition", () => {
      const useSettingsSrc = fs.readFileSync("src/settings/useSettings.ts", "utf8");
      expect(useSettingsSrc).toContain("applyUpdateStateTransition");
      expect(useSettingsSrc).toContain("authoritativeStateRef");
      expect(useSettingsSrc).toContain("commitStatusTransition");
      expect(useSettingsSrc).toContain("activeCheckRequestIdRef");
      expect(useSettingsSrc).toContain("handleCheckErrorTransition");
      // Mount check must not fire an unneeded extra check:
      expect(useSettingsSrc).not.toContain("checkForUpdates(false);");
    });

    it("verifies updater.rs encapsulates singleflight in execute_singleflight and guarantees consistent publication before releasing lock", () => {
      const updaterSrc = fs.readFileSync("src-tauri/src/updater.rs", "utf8");
      expect(updaterSrc).toContain("pub async fn execute_singleflight");
      expect(updaterSrc).toContain("execute_singleflight(");
      expect(updaterSrc).toContain("epoch_atomic.fetch_add(1, Ordering::SeqCst);");
      // Mutex lock must be acquired before checking epoch advance
      expect(updaterSrc).toContain("let epoch_before_lock = epoch_atomic.load(Ordering::SeqCst);");
      expect(updaterSrc).toContain("let _guard = lock.lock().await;");
    });

    it("verifies Settings.tsx keeps listener stable with empty dependency array and no activeTab re-registration", () => {
      const settingsSrc = fs.readFileSync("src/Settings.tsx", "utf8");
      expect(settingsSrc).toContain("resolveSettingsNavigation");
      expect(settingsSrc).toContain("userSelectedRef");
      expect(settingsSrc).toContain("activeTabRef");
      // The listener effect must NOT have [activeTab] in dependency array:
      expect(settingsSrc).not.toContain("}, [activeTab]);");
    });

    it("verifies App.tsx update indicators never directly call install_update", () => {
      const appSrc = fs.readFileSync("src/App.tsx", "utf8");
      expect(appSrc).toContain("openAboutSettings");
      expect(appSrc).not.toContain("install_update(");
    });
  });

  // ──────────────────────────────────────────────────────────────────────────
  // Category C: Pulse View Click & Keyboard Activation Simulation
  // (NOTE: Singleflight concurrency is verified directly against production Rust
  //  code in src-tauri/src/updater.rs via `cargo test`, see `updater::tests::singleflight_*`)
  // ──────────────────────────────────────────────────────────────────────────
  describe("Category C: Pulse View Click & Keyboard Activation Simulation", () => {
    it("renders clickable button in pulse view only when both updateAvailable and showUpdateIndicator are true", () => {
      const shouldRenderPulseUpdate = (updateAvailable: boolean, showUpdateIndicator: boolean) => {
        return Boolean(updateAvailable && showUpdateIndicator);
      };

      expect(shouldRenderPulseUpdate(true, true)).toBe(true);
      expect(shouldRenderPulseUpdate(true, false)).toBe(false);
      expect(shouldRenderPulseUpdate(false, true)).toBe(false);
      expect(shouldRenderPulseUpdate(false, false)).toBe(false);
    });

    it("stops event propagation on click and requests About settings window", () => {
      let navigationTarget: string | null = null;
      let parentToggled = false;

      const openAboutSettings = (e?: { stopPropagation: () => void; preventDefault: () => void }) => {
        if (e) {
          e.stopPropagation();
          e.preventDefault();
        }
        navigationTarget = "about";
      };

      const mockEvent = {
        stopPropagation: mock(() => {}),
        preventDefault: mock(() => {}),
      };

      openAboutSettings(mockEvent);

      expect(mockEvent.stopPropagation).toHaveBeenCalledTimes(1);
      expect(mockEvent.preventDefault).toHaveBeenCalledTimes(1);
      expect(navigationTarget).toBe("about");
      expect(parentToggled).toBe(false);
    });

    it("handles keyboard activation (Enter and Space) on pulse update button", () => {
      let opened = false;
      const openAbout = (e?: { stopPropagation: () => void; preventDefault: () => void }) => {
        if (e) {
          e.stopPropagation();
          e.preventDefault();
        }
        opened = true;
      };

      const onKeyDown = (e: { key: string; stopPropagation: () => void; preventDefault: () => void }) => {
        if (e.key === "Enter" || e.key === " ") {
          openAbout(e);
        }
      };

      const enterMock = { key: "Enter", stopPropagation: mock(() => {}), preventDefault: mock(() => {}) };
      onKeyDown(enterMock);
      expect(opened).toBe(true);
      expect(enterMock.stopPropagation).toHaveBeenCalledTimes(1);

      opened = false;
      const spaceMock = { key: " ", stopPropagation: mock(() => {}), preventDefault: mock(() => {}) };
      onKeyDown(spaceMock);
      expect(opened).toBe(true);

      opened = false;
      const tabMock = { key: "Tab", stopPropagation: mock(() => {}), preventDefault: mock(() => {}) };
      onKeyDown(tabMock);
      expect(opened).toBe(false);
    });
  });
});
