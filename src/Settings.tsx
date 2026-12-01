import { StrictMode, useState, useEffect, useRef, useCallback } from "react";
import { createRoot } from "react-dom/client";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { Effect, EffectState } from "@tauri-apps/api/window";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Settings, Palette, PanelTop, Monitor, Layers, Info } from "lucide-react";
import { WindowControls } from "./components/WindowControls";
import {
  useSettings,
  GeneralTab,
  AppearanceTab,
  NotchTab,
  CalendarSyncPage,
  DockTab,
  OverlaysTab,
  AboutTab,
} from "./settings/index";
import type { SettingsTab } from "./settings/index";
import { useI18n } from "./i18n";
import { initTheme } from "./theme";
import { resolveSettingsNavigation, type SettingsNavPayload, type SettingsNavState } from "./updater";
import "./Settings.css";

const appWindow = getCurrentWebviewWindow();

const TAB_DEFS: { id: SettingsTab; key: string; icon: typeof Settings }[] = [
  { id: "general", key: "settings.tab.general", icon: Settings },
  { id: "appearance", key: "settings.tab.appearance", icon: Palette },
  { id: "notch", key: "settings.tab.notch", icon: PanelTop },
  { id: "dock", key: "settings.tab.dock", icon: Monitor },
  { id: "overlays", key: "settings.tab.overlays", icon: Layers },
  { id: "about", key: "settings.tab.about", icon: Info },
];

function SettingsApp() {
  const [activeTab, setActiveTab] = useState<SettingsTab>("general");
  const settings = useSettings();
  const { t } = useI18n();

  useEffect(() => {
    return initTheme();
  }, []);

  const activeTabRef = useRef<SettingsTab>(activeTab);
  activeTabRef.current = activeTab;

  const lastNavSeqRef = useRef(0);
  const userSelectedRef = useRef(false);

  const switchTab = useCallback((tab: SettingsTab) => {
    userSelectedRef.current = true;
    activeTabRef.current = tab;
    setActiveTab(tab);
  }, []);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;

    const handleNavigation = (nav: SettingsNavPayload | null | undefined, source: "pending" | "event") => {
      const current: SettingsNavState = {
        activeTab: activeTabRef.current,
        lastSeq: lastNavSeqRef.current,
        userSelected: userSelectedRef.current,
      };
      const resolved = resolveSettingsNavigation(current, nav, source);
      if (resolved.activeTab !== activeTabRef.current) {
        activeTabRef.current = resolved.activeTab as SettingsTab;
        setActiveTab(resolved.activeTab as SettingsTab);
      }
      lastNavSeqRef.current = resolved.lastSeq;
      userSelectedRef.current = resolved.userSelected;
    };

    // Sequential registration: Register event listener FIRST, then consume pending cold-launch tab.
    // Listener remains stable for component lifetime without re-registering on tab changes.
    listen<SettingsNavPayload>("settings-navigate", (e) => {
      if (disposed || !e.payload) return;
      handleNavigation(e.payload, "event");
    })
      .then((fn) => {
        if (disposed) {
          fn();
          return;
        }
        unlisten = fn;
        return invoke<SettingsNavPayload | null>("get_pending_settings_tab");
      })
      .then((pending) => {
        if (disposed || !pending) return;
        handleNavigation(pending, "pending");
      })
      .catch((e) => console.error("Settings navigation error:", e));

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    const preventContext = (e: MouseEvent) => e.preventDefault();
    document.addEventListener("contextmenu", preventContext as any);

    appWindow.setEffects({ effects: [Effect.Acrylic], state: EffectState.Active, color: [10, 10, 15, 20] }).catch(() => {});

    return () => {
      document.removeEventListener("contextmenu", preventContext as any);
    };
  }, []);

  useEffect(() => {
    // Normalize settings window to standard 620x480 logical size if previously scaled
    invoke("resize_settings_window", { width: 620, height: 480 }).catch(() => {});
  }, []);

  return (
    <div className="settings-container">
      <div className="title-bar" data-tauri-drag-region>
        <span className="title-text" data-tauri-drag-region>
          {t("settings.title")}
        </span>
        <WindowControls />
      </div>

      <div className="settings-body">
        <div className="settings-sidebar">
          {TAB_DEFS.map(({ id, key, icon: Icon }) => (
            <button
              key={id}
              className={`sidebar-tab ${activeTab === id || (id === "notch" && activeTab === "calendar-sync") ? "active" : ""}`}
              onClick={() => switchTab(id)}
            >
              <div className="sidebar-tab-icon">
                <Icon size={14} strokeWidth={1.5} />
              </div>
              <span>{t(key)}</span>
            </button>
          ))}
        </div>

        <div className="settings-content">
          {activeTab === "general" && (
            <GeneralTab
              language={settings.language}
              handleLanguageChange={settings.handleLanguageChange}
              autostart={settings.autostart}
              toggleAutostart={settings.toggleAutostart}
              timeFormat24h={settings.timeFormat24h}
              toggleTimeFormat24h={settings.toggleTimeFormat24h}
              showUpdateIndicator={settings.showUpdateIndicator}
              toggleUpdateIndicator={settings.toggleUpdateIndicator}
              lowBatteryThreshold={settings.lowBatteryThreshold}
              handleThresholdChange={settings.handleThresholdChange}
              restartNectar={settings.restartNectar}
              quitNectar={settings.quitNectar}
            />
          )}
          {activeTab === "appearance" && (
            <AppearanceTab
              themeMode={settings.themeMode}
              handleThemeModeChange={settings.handleThemeModeChange}
              themeColor={settings.themeColor}
              handleThemeColorChange={settings.handleThemeColorChange}
              themeOpacity={settings.themeOpacity}
              handleOpacityChange={settings.handleOpacityChange}
              themeSaturation={settings.themeSaturation}
              handleSaturationChange={settings.handleSaturationChange}
              themeBrightness={settings.themeBrightness}
              handleBrightnessChange={settings.handleBrightnessChange}
              cornersEnabled={settings.cornersEnabled}
              toggleCorners={settings.toggleCorners}
              scale={settings.scale}
              handleScaleChange={settings.handleScaleChange}
            />
          )}
          {activeTab === "calendar-sync" && <CalendarSyncPage onBack={() => switchTab("notch")} />}
          {activeTab === "notch" && (
            <NotchTab
              onOpenCalendarSync={() => switchTab("calendar-sync")}
              notchMode={settings.notchMode}
              setNotchModeValue={settings.setNotchModeValue}
              monitors={settings.monitors}
              notchMonitorMode={settings.notchMonitorMode}
              setNotchMonitorModeValue={settings.setNotchMonitorModeValue}
              notchMonitorId={settings.notchMonitorId}
              setNotchMonitorIdValue={settings.setNotchMonitorIdValue}
              notchModeByMonitor={settings.notchModeByMonitor}
              setNotchModeForMonitor={settings.setNotchModeForMonitor}
              replaceNotchModes={settings.replaceNotchModesByMonitor}
              calendarEnabled={settings.calendarEnabled}
              toggleCalendar={settings.toggleCalendar}
              timerEnabled={settings.timerEnabled}
              toggleTimerEnabled={settings.toggleTimerEnabled}
              timerSoundEnabled={settings.timerSoundEnabled}
              toggleTimerSound={settings.toggleTimerSound}
              stopwatchEnabled={settings.stopwatchEnabled}
              toggleStopwatchEnabled={settings.toggleStopwatchEnabled}
              dualClockEnabled={settings.dualClockEnabled}
              toggleDualClockEnabled={settings.toggleDualClockEnabled}
              dualClockTimezone={settings.dualClockTimezone}
              handleDualClockTimezoneChange={settings.handleDualClockTimezoneChange}
              musicModeEnabled={settings.musicModeEnabled}
              toggleMusicMode={settings.toggleMusicMode}
              musicCompactNotch={settings.musicCompactNotch}
              toggleMusicCompactNotch={settings.toggleMusicCompactNotch}
              mediaLayout={settings.mediaLayout}
              toggleMediaLayout={settings.toggleMediaLayout}
              mediaAmbienceEnabled={settings.mediaAmbienceEnabled}
              toggleAmbience={settings.toggleAmbience}
              mediaCompactGlowEnabled={settings.mediaCompactGlowEnabled}
              toggleCompactGlow={settings.toggleCompactGlow}
              weatherEnabled={settings.weatherEnabled}
              toggleWeather={settings.toggleWeather}
              tempUnitFahrenheit={settings.tempUnitFahrenheit}
              toggleTempUnit={settings.toggleTempUnit}
              cityName={settings.cityName}
              setCityName={settings.setCityName}
              citySearchResults={settings.citySearchResults}
              showCityDropdown={settings.showCityDropdown}
              setShowCityDropdown={settings.setShowCityDropdown}
              selectCity={settings.selectCity}
              handleCityClear={settings.handleCityClear}
              statusWidgets={settings.statusWidgets}
              handleWidgetsChange={settings.handleWidgetsChange}
              panelOrderMode={settings.panelOrderMode}
              panelOrder={settings.panelOrder}
              handlePanelOrderModeChange={settings.handlePanelOrderModeChange}
              handlePanelOrderChange={settings.handlePanelOrderChange}
              resetPanelOrder={settings.resetPanelOrder}
              hasBattery={settings.hasBattery}
              notchExpandOnHover={settings.notchExpandOnHover}
              toggleNotchExpandOnHover={settings.toggleNotchExpandOnHover}
              notchHoverDelay={settings.notchHoverDelay}
              handleNotchHoverDelayChange={settings.handleNotchHoverDelayChange}
              notchCollapseDelay={settings.notchCollapseDelay}
              handleNotchCollapseDelayChange={settings.handleNotchCollapseDelayChange}
              notchHitboxMargin={settings.notchHitboxMargin}
              handleNotchHitboxMarginChange={settings.handleNotchHitboxMarginChange}
              notchScrollSensitivity={settings.notchScrollSensitivity}
              handleNotchScrollSensitivityChange={settings.handleNotchScrollSensitivityChange}
              notchCollapsedWidth={settings.notchCollapsedWidth}
              handleNotchCollapsedWidthChange={settings.handleNotchCollapsedWidthChange}
              notchSpringBounciness={settings.notchSpringBounciness}
              handleNotchSpringBouncinessChange={settings.handleNotchSpringBouncinessChange}
              notchAnimationSpeed={settings.notchAnimationSpeed}
              handleNotchAnimationSpeedChange={settings.handleNotchAnimationSpeedChange}
              notchReduceMotion={settings.notchReduceMotion}
              toggleNotchReduceMotion={settings.toggleNotchReduceMotion}
              resetNotchInteractionSettings={settings.resetNotchInteractionSettings}
            />
          )}
          {activeTab === "dock" && (
            <DockTab
              dockEnabled={settings.dockEnabled}
              toggleDock={settings.toggleDock}
              dockMode={settings.dockMode}
              setDockModeValue={settings.setDockModeValue}
              dockPreviewEnabled={settings.dockPreviewEnabled}
              toggleDockPreview={settings.toggleDockPreview}
              dockSearchEnabled={settings.dockSearchEnabled}
              toggleDockSearch={settings.toggleDockSearch}
              dockCalendarEnabled={settings.dockCalendarEnabled}
              toggleDockCalendar={settings.toggleDockCalendar}
              dockIconOnly={settings.dockIconOnly}
              toggleDockIconOnly={settings.toggleDockIconOnly}
              dockAdaptive={settings.dockAdaptive}
              toggleDockAdaptive={settings.toggleDockAdaptive}
              startIcon={settings.startIcon}
              handleStartIconChange={settings.handleStartIconChange}
              dockWinNumberEnabled={settings.dockWinNumberEnabled}
              toggleDockWinNumber={settings.toggleDockWinNumber}
              dockMixedReorder={settings.dockMixedReorder}
              toggleDockMixedReorder={settings.toggleDockMixedReorder}
              monitors={settings.monitors}
              dockMonitorMode={settings.dockMonitorMode}
              setDockMonitorModeValue={settings.setDockMonitorModeValue}
              dockMonitorId={settings.dockMonitorId}
              setDockMonitorIdValue={settings.setDockMonitorIdValue}
              dockModeByMonitor={settings.dockModeByMonitor}
              setDockModeForMonitor={settings.setDockModeForMonitor}
              replaceDockModes={settings.replaceDockModesByMonitor}
            />
          )}
          {activeTab === "overlays" && (
            <OverlaysTab
              volumeOverlayEnabled={settings.volumeOverlayEnabled}
              toggleVolumeOverlay={settings.toggleVolumeOverlay}
              volumeEdgeEnabled={settings.volumeEdgeEnabled}
              toggleVolumeEdge={settings.toggleVolumeEdge}
              brightnessOverlayEnabled={settings.brightnessOverlayEnabled}
              toggleBrightnessOverlay={settings.toggleBrightnessOverlay}
              brightnessEdgeEnabled={settings.brightnessEdgeEnabled}
              toggleBrightnessEdge={settings.toggleBrightnessEdge}
              mouseWheelEnabled={settings.mouseWheelEnabled}
              toggleMouseWheel={settings.toggleMouseWheel}
              swapHudSides={settings.swapHudSides}
              toggleSwapHudSides={settings.toggleSwapHudSides}
            />
          )}
          {activeTab === "about" && (
            <AboutTab
              appVersion={settings.appVersion}
              autoUpdate={settings.autoUpdate}
              toggleAutoUpdate={settings.toggleAutoUpdate}
              updateStatus={settings.updateStatus}
              updateVersion={settings.updateVersion}
              checkForUpdates={settings.checkForUpdates}
              installUpdate={settings.installUpdate}
              exportStatus={settings.exportStatus}
              importStatus={settings.importStatus}
              handleExportSettings={settings.handleExportSettings}
              handleImportSettings={settings.handleImportSettings}
              resetStatus={settings.resetStatus}
              handleResetSettings={settings.handleResetSettings}
              uninstallStatus={settings.uninstallStatus}
              uninstallError={settings.uninstallError}
              handleUninstallNectar={settings.handleUninstallNectar}
            />
          )}
        </div>
      </div>

      <div id="settings-portal-root" />
    </div>
  );
}

createRoot(document.getElementById("root") as HTMLElement).render(
  <StrictMode>
    <SettingsApp />
  </StrictMode>
);
