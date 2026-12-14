import React from "react";
import ReactDOM from "react-dom/client";
import { TooltipProvider } from "@/components/ui/tooltip";
import { hydrateCommandOverrides, watchCommandOverrides } from "@/lib/shortcutOverrides";
import { applyTheme, getStoredTheme } from "@/lib/themeMode";
import { installMotionLevel } from "@/lib/motion";
import { installMotionInput } from "@/lib/motionInput";
import { installFocusRingLog } from "@/lib/focusRingLog";
import { followWindowLiveResize } from "@/lib/windowLiveResize";
import { applyElementRadius, getStoredElementRadius } from "@/lib/elementRadius";
import { applyTopRowMaterial, getStoredTopRowMaterial } from "@/lib/topRowMaterial";
import { installReduceTransparency } from "@/lib/reduceTransparency";
import { applyDensity, getStoredDensity } from "@/lib/density";
import { followWindowButtonStyle } from "@/lib/buttonStyle";
import {
  applyContentFont,
  applyInterfaceFont,
  getStoredContentFont,
  getStoredInterfaceFont,
} from "@/lib/fontChoice";
import { App } from "./App";
import { getVaultPath, recordStartupMilestone, reportNativeShellSmoke, tabPainted } from "@/lib/commands";
import { installControlCharGuard } from "@/lib/controlCharGuard";
import { startElementPictureVersions } from "@/lib/pictureVersions";
import { answerSwipeQuestion } from "@/lib/horizontalScroller";
import { scheduleAfterNextPaint } from "@/lib/startup";
import { followMenuPanel } from "@/lib/menuPanelSource";
import { followOutsideWindow } from "@/lib/outsidePreviewSource";
import { afterTwoFrames } from "@/lib/tabPage";
import "./styles/global.css";
import { installPageStyleNonce } from "@/lib/pageStyleNonce";

// Libraries that insert a `<style>` carry the page's nonce, or the CSP
// refuses it (ARCHITECTURE.md, 078).
installPageStyleNonce();

// The page's script runs: its own first frame shows the tab (SPEC_TABS.md,
// В26), and `public/tab-first-frame.js` stands aside.
document.documentElement.dataset.appStarted = "";

// A tab is a child page of its window, where the arrow keys can type stray
// control characters into fields (SPEC_TABS.md, В80): one guard for the page.
installControlCharGuard();

// Every picture made from an element takes a new address once the element's
// pictures are written again, before the page draws one
// (SPEC_THUMBNAILS.md, «Адрес картинки»).
void startElementPictureVersions();

// The two-finger swipe asks the page what stands under the pointer
// (SPEC_NARROW_WINDOW.md, У17).
answerSwipeQuestion();

// Apply the stored theme before first paint (the settings window owns the
// controls; this window re-applies on "settings-changed").
applyTheme(getStoredTheme());
// The motion level on the root before the first frame, the system followed
// while no level is chosen (SPEC_MOTION_LEVELS.md, НС5).
installMotionLevel();
// The last input, a key or the pointer: what a key opened lands at once
// (SPEC_MOTION_LEVELS.md, УД4).
installMotionInput();
// The browser's focus ring, where it still shows, named in Mine's log
// (DESIGN_SYSTEM.md, «Своя рамка фокуса у каждого элемента»).
installFocusRingLog();
// The debug copy only: each action's frame cost in the dev server's output
// (SPEC_GLASS_ROW.md, СР19).
if (import.meta.env.DEV) {
  void import("@/dev/frameCostProbe").then(({ installFrameCostProbe }) => installFrameCostProbe("tab"));
}
// The person holding the window's edge: the sidebar crosses its threshold
// on the spring at every level (SPEC_MOTION_LEVELS.md, С3).
followWindowLiveResize();
applyElementRadius(getStoredElementRadius());
// The row's material before the first frame (SPEC_GLASS_ROW.md, СР13).
applyTopRowMaterial(getStoredTopRowMaterial());
// «Reduce transparency» of the system: the glass row is solid under it
// (SPEC_GLASS_ROW.md, СР11).
installReduceTransparency();
applyDensity(getStoredDensity());
applyInterfaceFont(getStoredInterfaceFont());
applyContentFont(getStoredContentFont());
// Dev button styles (src/lib/buttonStyle.ts): this window's style, then what
// the window's bar sends.
followWindowButtonStyle();
void recordStartupMilestone("frontend_entry").catch(() => {});

class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error("[ErrorBoundary] React render crashed:", error, info.componentStack);
    // A new tab waits unseen for its first frame (SPEC_TABS.md, В26): the
    // error it shows instead is that frame.
    afterTwoFrames(() => {
      void tabPainted().catch(() => {});
    });
  }

  render() {
    if (this.state.error) {
      return (
        <div style={{ padding: 40, color: "var(--foreground)", background: "var(--background)", minHeight: "100vh", fontFamily: "monospace" }}>
          <h1 style={{ color: "var(--destructive)", marginBottom: 16 }}>Render Error</h1>
          <pre style={{ whiteSpace: "pre-wrap", fontSize: 13, lineHeight: 1.5 }}>
            {this.state.error.message}
          </pre>
          <pre style={{ whiteSpace: "pre-wrap", fontSize: 11, opacity: 0.6, marginTop: 16 }}>
            {this.state.error.stack}
          </pre>
          <button
            onClick={() => { this.setState({ error: null }); window.location.reload(); }}
            style={{ marginTop: 24, padding: "8px 16px", cursor: "pointer", background: "#333", color: "#fff", border: "1px solid #555", borderRadius: 3 }}
          >
            Reload
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

function StartupPaintReporter() {
  React.useEffect(() => scheduleAfterNextPaint(() => {
    void recordStartupMilestone("window_shell_painted").catch(() => {});
    // The menu panel, made after the first frame and only when the menus
    // are drawn there: the menu mode `window`, the default
    // (SPEC_MENU_WINDOW.md, МО33).
    followMenuPanel();
    // The outside window, for what does not fit in this window
    // (SPEC_OUTSIDE_WINDOW.md, НО1): made after the first frame.
    followOutsideWindow();
  }), []);
  return null;
}

// Shortcut overrides must be in place before the first keydown handler runs.
void hydrateCommandOverrides();
watchCommandOverrides();

const rootNode = document.getElementById("root");
if (!rootNode) {
  throw new Error("Root element not found. Check index.html for div#root.");
}

const feedScrollAuditRoute =
  import.meta.env.DEV && window.location.pathname === "/__feed-scroll-audit";
const graphAuditRoute =
  import.meta.env.DEV && window.location.pathname === "/__graph-audit";
const coldSpaceAuditRoute =
  import.meta.env.DEV && window.location.pathname === "/__cold-space-audit";
const sidebarReorderAuditRoute =
  import.meta.env.DEV && window.location.pathname === "/__sidebar-reorder-audit";
// Buttons as they are and adapted to shadcn's secondary, outline and ghost.
const buttonsRoute = import.meta.env.DEV && window.location.pathname === "/__buttons";
// Approaches to button volume side by side in both themes.
const buttonDepthRoute = import.meta.env.DEV && window.location.pathname === "/__button-depth";
// Every button and icon the interface draws today, in both themes.
const uiInventoryRoute = import.meta.env.DEV && window.location.pathname === "/__ui-inventory";
// Icon candidates for the Connect buttons in their places, in both themes.
const connectIconsRoute = import.meta.env.DEV && window.location.pathname === "/__connect-icons";
// The signal ladder of the dark theme, measured.
const textLadderRoute = import.meta.env.DEV && window.location.pathname === "/__text-ladder";
// One slice of the window with macOS buttons and with the retro tile, in both themes.
const buttonsDecisionRoute = import.meta.env.DEV && window.location.pathname === "/__buttons-decision";
// The first opening of a space from iCloud: notice, elements and feed, for acceptance.
const cloudOpenRoute = import.meta.env.DEV && window.location.pathname === "/__cloud-open";
// The onboarding screen by screen: first launch, opening a folder, an empty one.
const onboardingRoute = import.meta.env.DEV && window.location.pathname === "/__onboarding";
// Every modal window of the app open at once, one frame each.
const popupsRoute = import.meta.env.DEV && window.location.pathname === "/__popups";
// The open element in the editor over a made-up backend (SPEC_EDITING.md, Л17).
const editingRoute = import.meta.env.DEV && window.location.pathname === "/__editing";
const nativeShellSmokeRoute = new URLSearchParams(window.location.search)
  .has("mine-native-shell-smoke");
const auditRoute = feedScrollAuditRoute
  ? "feed"
  : graphAuditRoute
    ? "graph"
    : coldSpaceAuditRoute
      ? "cold-space"
      : sidebarReorderAuditRoute
        ? "sidebar-reorder"
        : null;

type AuditTauriWindow = Window & {
  __TAURI_INTERNALS__?: {
    convertFileSrc?: (filePath: string, protocol?: string) => string;
  };
};

function installAuditTauriMocks() {
  const tauriWindow = window as AuditTauriWindow;
  tauriWindow.__TAURI_INTERNALS__ = tauriWindow.__TAURI_INTERNALS__ ?? {};
  tauriWindow.__TAURI_INTERNALS__.convertFileSrc = (filePath, protocol = "asset") => {
    const normalizedPath = filePath.startsWith("//") ? filePath.slice(1) : filePath;
    if (normalizedPath.startsWith("/feed-scroll-audit/")) {
      return normalizedPath;
    }
    const graphElementMatch = normalizedPath.match(/\/graph-audit\/thumbs\/graph-element-(\d+)(?:\.(?:micro|zoom|preview-\d+))?\.jpg$/);
    if (graphElementMatch) {
      const assetIndex = Number(graphElementMatch[1]) % 6;
      return `/feed-scroll-audit/audit-${assetIndex}.svg`;
    }
    if (auditRoute === "cold-space") {
      return `/__cold-space-asset?path=${encodeURIComponent(normalizedPath)}`;
    }
    return `${protocol}://localhost/${encodeURIComponent(normalizedPath)}`;
  };
}

function Root() {
  const [AuditRoute, setAuditRoute] =
    React.useState<React.ComponentType | null>(null);

  React.useEffect(() => {
    if (!auditRoute) return;
    let cancelled = false;
    void (async () => {
      installAuditTauriMocks();
      const module = auditRoute === "feed"
        ? await import("./dev/FeedScrollAuditRoute")
        : auditRoute === "graph"
          ? await import("./dev/GraphAuditRoute")
          : auditRoute === "sidebar-reorder"
            ? await import("./dev/SidebarReorderAuditRoute")
            : await import("./dev/ColdSpaceAuditRoute");
      if (!cancelled) {
        setAuditRoute(() => (
          "FeedScrollAuditRoute" in module
            ? module.FeedScrollAuditRoute
            : "GraphAuditRoute" in module
              ? module.GraphAuditRoute
              : "SidebarReorderAuditRoute" in module
                ? module.SidebarReorderAuditRoute
                : module.ColdSpaceAuditRoute
        ));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  if (nativeShellSmokeRoute) {
    return <NativeShellSmokeRoute />;
  }

  if (buttonsRoute) {
    return (
      <React.Suspense fallback={null}>
        <ButtonAdaptationPage />
      </React.Suspense>
    );
  }

  if (buttonDepthRoute) {
    return (
      <React.Suspense fallback={null}>
        <ButtonDepthPage />
      </React.Suspense>
    );
  }

  if (uiInventoryRoute) {
    return (
      <React.Suspense fallback={null}>
        <UiInventoryPage />
      </React.Suspense>
    );
  }

  if (connectIconsRoute) {
    return (
      <React.Suspense fallback={null}>
        <ConnectIconsPage />
      </React.Suspense>
    );
  }

  if (textLadderRoute) {
    return (
      <React.Suspense fallback={null}>
        <TextLadderPage />
      </React.Suspense>
    );
  }

  if (buttonsDecisionRoute) {
    return (
      <React.Suspense fallback={null}>
        <ButtonsDecisionPage />
      </React.Suspense>
    );
  }

  if (cloudOpenRoute) {
    installAuditTauriMocks();
    return (
      <React.Suspense fallback={null}>
        <CloudOpenPage />
      </React.Suspense>
    );
  }

  if (onboardingRoute) {
    installAuditTauriMocks();
    return (
      <React.Suspense fallback={null}>
        <OnboardingPage />
      </React.Suspense>
    );
  }

  if (popupsRoute) {
    return (
      <React.Suspense fallback={null}>
        <PopupsPage />
      </React.Suspense>
    );
  }

  if (editingRoute) {
    return (
      <React.Suspense fallback={null}>
        <EditingPage />
      </React.Suspense>
    );
  }

  if (auditRoute) {
    return AuditRoute ? <AuditRoute /> : null;
  }

  return <App />;
}

const ButtonAdaptationPage = React.lazy(async () => {
  const mod = await import("./dev/ButtonAdaptationPage");
  return { default: mod.ButtonAdaptationPage };
});

const ButtonDepthPage = React.lazy(async () => {
  const mod = await import("./dev/ButtonDepthPage");
  return { default: mod.ButtonDepthPage };
});

const UiInventoryPage = React.lazy(async () => {
  const mod = await import("./dev/UiInventoryPage");
  return { default: mod.UiInventoryPage };
});

const ConnectIconsPage = React.lazy(async () => {
  const mod = await import("./dev/ConnectIconsPage");
  return { default: mod.ConnectIconsPage };
});

const TextLadderPage = React.lazy(async () => {
  const mod = await import("./dev/TextLadderPage");
  return { default: mod.TextLadderPage };
});

const ButtonsDecisionPage = React.lazy(async () => {
  const mod = await import("./dev/ButtonsDecisionPage");
  return { default: mod.ButtonsDecisionPage };
});

const CloudOpenPage = React.lazy(async () => {
  const mod = await import("./dev/CloudOpenPage");
  return { default: mod.CloudOpenPage };
});

const OnboardingPage = React.lazy(async () => {
  const mod = await import("./dev/OnboardingPage");
  return { default: mod.OnboardingPage };
});

const PopupsPage = React.lazy(async () => {
  const mod = await import("./dev/PopupsPage");
  return { default: mod.PopupsPage };
});

const EditingPage = React.lazy(async () => {
  const mod = await import("./dev/EditingPage");
  return { default: mod.EditingPage };
});

function NativeShellSmokeRoute() {
  const [status, setStatus] = React.useState("running");

  React.useEffect(() => {
    let cancelled = false;
    void (async () => {
      let vaultPath: string | null = null;
      let reportStatus = "ok";
      try {
        vaultPath = await getVaultPath();
      } catch (error) {
        reportStatus = `get_vault_path failed: ${String(error)}`;
      }
      await reportNativeShellSmoke({
        status: reportStatus,
        vault_path: vaultPath,
        location: window.location.href,
        user_agent: window.navigator.userAgent,
        timestamp_ms: Date.now(),
      });
      if (!cancelled) setStatus(reportStatus);
    })().catch((error) => {
      if (!cancelled) setStatus(`failed: ${String(error)}`);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  return <div data-native-shell-smoke={status}>{status}</div>;
}

ReactDOM.createRoot(rootNode).render(
  <React.StrictMode>
    <ErrorBoundary>
      <TooltipProvider>
        <StartupPaintReporter />
        <Root />
      </TooltipProvider>
    </ErrorBoundary>
  </React.StrictMode>,
);
