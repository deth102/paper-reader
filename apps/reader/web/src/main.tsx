/*
 * Khung app: cột icon sát trái (Đọc báo, Đồ thị, Cài đặt), thanh tab (Thư viện + mỗi bài một tab),
 * và các màn hình. Tab đọc ẩn đi vẫn giữ nguyên chỗ đang đọc (tối đa vài tab gần nhất trong bộ nhớ).
 */
import "@fontsource/be-vietnam-pro/400.css";
import "@fontsource/be-vietnam-pro/500.css";
import "@fontsource/be-vietnam-pro/600.css";
import "@fontsource/be-vietnam-pro/700.css";
import { render } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { t } from "../../shared/i18n.ts";
import { connection, connectEvents, onServerEvent } from "./events.ts";
import { GraphView } from "./graph/GraphView.tsx";
import { rich, syncUiLanguage } from "./i18n.tsx";
import { Icon } from "./Icon.tsx";
import type { IconName } from "./icons.ts";
import { LibraryTab } from "./library/LibraryTab.tsx";
import { folderColor, folderColors, library, paperById, refreshLibrary, scheduleLibraryRefresh } from "./library/libraryStore.ts";
import { Reader } from "./reader/Reader.tsx";
import { SettingsPage } from "./settings/SettingsPage.tsx";
import { appStatus, dismissToast, refreshStatus, toasts, useRemote, useStore } from "./store.ts";
import "./styles.css";
import { applyAppearance, appearanceOf } from "./theme.ts";
import { stopIosFocusZoom } from "./touch.ts";
import { Spinner } from "./ui.tsx";
import { activateTab, answering, applyRoute, closeTab, cycleTab, mountedReaders, moveTab, showLibrary, showView, type View, workspace } from "./workspace.ts";

function Toasts() {
  const list = useStore(toasts);
  return (
    <div class="toasts" role="status" aria-live="polite">
      {list.map((toast) => (
        <div key={toast.id} class={`toast${toast.kind === "error" ? " is-error" : ""}`}>
          <Icon name={toast.kind === "error" ? "circle-exclamation-point" : "circle-check"} size={16} />
          <span>{toast.message}</span>
          {toast.action && (
            <button
              class="toast-action"
              onClick={() => {
                toast.action!.run();
                dismissToast(toast.id);
              }}
            >
              {toast.action.label}
            </button>
          )}
          <button class="toast-x" aria-label={t("Đóng thông báo")} onClick={() => dismissToast(toast.id)}>
            <Icon name="x" size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}

/** Dùng trên iPad: máy tính tắt, ngủ hay mất mạng. Tự ẩn khi nối lại được. */
function ConnectionBanner() {
  const state = useStore(connection);
  const remote = useRemote();
  if (!remote || state !== "lost") return null;
  return (
    <div class="conn-banner" role="alert">
      <Icon name="wifi-off" size={16} />
      <span>
        {rich(t("<b>Mất kết nối với máy tính.</b> Kiểm tra máy tính còn bật, và Tailscale đang bật trên cả hai máy. Đang thử kết nối lại…"))}
      </span>
    </div>
  );
}

const RAIL: { view: View; icon: IconName; label: string }[] = [
  { view: "read", icon: "book-open", label: t("Đọc báo") },
  { view: "graph", icon: "waypoints", label: t("Đồ thị") },
];

function Rail() {
  const { view } = useStore(workspace);
  const item = (v: View, icon: IconName, label: string) => (
    <button
      key={v}
      class={`rail-btn${view === v ? " is-active" : ""}`}
      title={label}
      aria-label={label}
      aria-current={view === v ? "page" : undefined}
      onClick={() => showView(v)}
    >
      <Icon name={icon} size={v === "settings" ? 21 : 22} />
    </button>
  );
  return (
    <nav class="rail" aria-label={t("Màn hình")}>
      <div class="rail-group">{RAIL.map((r) => item(r.view, r.icon, r.label))}</div>
      <div class="rail-group">{item("settings", "settings", t("Cài đặt"))}</div>
    </nav>
  );
}

function TabBar() {
  const w = useStore(workspace);
  const busy = useStore(answering);
  useStore(library);
  useStore(folderColors);
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  // Tab đang mở luôn nằm trong tầm nhìn.
  useEffect(() => {
    scrollRef.current?.querySelector<HTMLElement>(".tab.is-active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [w.active, w.tabs.length]);

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    const tabs = [...(scrollRef.current?.querySelectorAll<HTMLElement>("[role=tab]") ?? [])];
    const index = tabs.indexOf(document.activeElement as HTMLElement);
    if (index < 0) return;
    e.preventDefault();
    tabs[(index + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length]?.focus();
  };

  return (
    <div class="tabs" ref={scrollRef} role="tablist" aria-label={t("Tab đọc báo")} onKeyDown={onKeyDown}>
      <button
        role="tab"
        aria-selected={w.active === null}
        tabIndex={w.active === null ? 0 : -1}
        class={`tab is-home${w.active === null ? " is-active" : ""}`}
        onClick={showLibrary}
      >
        <Icon name="library" size={16} />
        <span class="tab-title">{t("Thư viện")}</span>
      </button>
      {w.tabs.map((tab, index) => {
        const paper = paperById(tab.id);
        const title = paper?.title ?? tab.title ?? t("Đang mở…");
        const active = w.active === tab.id;
        const color = paper ? folderColor(paper.folder) : "transparent";
        return (
          <div
            key={tab.id}
            data-id={tab.id}
            class={`tab${active ? " is-active" : ""}${dragId === tab.id ? " is-dragging" : ""}${dropIndex === index && dragId !== tab.id ? " is-drop" : ""}`}
            style={{ "--c": color }}
            draggable
            onDragStart={(e) => {
              setDragId(tab.id);
              e.dataTransfer?.setData("text/plain", title);
              if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
            }}
            onDragOver={(e) => {
              if (!dragId) return;
              e.preventDefault();
              setDropIndex(index);
            }}
            onDrop={(e) => {
              e.preventDefault();
              if (dragId) moveTab(dragId, index);
              setDragId(null);
              setDropIndex(null);
            }}
            onDragEnd={() => {
              setDragId(null);
              setDropIndex(null);
            }}
            onMouseDown={(e) => {
              // Bấm chuột giữa để đóng tab.
              if (e.button === 1) e.preventDefault();
            }}
            onAuxClick={(e) => {
              if (e.button === 1) closeTab(tab.id);
            }}
          >
            {paper && <span class="flag-top" aria-hidden="true" />}
            <button role="tab" aria-selected={active} tabIndex={active ? 0 : -1} class="tab-main" title={title} onClick={() => activateTab(tab.id)}>
              {busy.has(tab.id) && <Spinner label={t("AI đang trả lời")} />}
              <span class="tab-title">{title || t("Đang mở…")}</span>
            </button>
            <button class="tab-x" title={t("Đóng tab (bấm chuột giữa)")} aria-label={t("Đóng tab {title}", { title })} onClick={() => closeTab(tab.id)}>
              <Icon name="x" size={14} />
            </button>
          </div>
        );
      })}
    </div>
  );
}

function ViewHeader({ title, icon }: { title: string; icon: IconName }) {
  return (
    <div class="tabs is-header">
      <div class="view-title">
        <Icon name={icon} size={16} />
        <span>{title}</span>
      </div>
    </div>
  );
}

function App() {
  const w = useStore(workspace);
  const mounted = useStore(mountedReaders);
  const [graphMounted, setGraphMounted] = useState(w.view === "graph");

  useEffect(() => {
    void refreshStatus();
    void refreshLibrary();
    connectEvents(() => {
      void refreshStatus();
      void refreshLibrary();
    });
    const off = onServerEvent((event) => {
      // "remote": chỉ mục Dùng trên iPad trong Cài đặt cần (tự nghe riêng).
      if (event.type === "remote") return;
      if (event.type === "settings") {
        void refreshStatus();
        scheduleLibraryRefresh(100);
      } else scheduleLibraryRefresh(event.type === "graph" ? 400 : 200);
    });
    applyRoute(location.hash, true);
    const onHash = () => applyRoute(location.hash);
    window.addEventListener("hashchange", onHash);
    // Ctrl+Tab / Ctrl+Shift+Tab, Ctrl+PageDown / Ctrl+PageUp: chuyển tab.
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.altKey || e.metaKey) return;
      if (e.key === "Tab" || e.key === "PageDown" || e.key === "PageUp") {
        e.preventDefault();
        cycleTab(e.key === "PageUp" || (e.key === "Tab" && e.shiftKey) ? -1 : 1);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      off();
      window.removeEventListener("hashchange", onHash);
      document.removeEventListener("keydown", onKey);
    };
  }, []);

  useEffect(() => {
    if (w.view === "graph") setGraphMounted(true);
    if (w.view === "read" && w.active === null) document.title = t("Thư viện · Paper Reader");
  }, [w.view, w.active]);

  // Tab đang mở luôn được giữ trong bộ nhớ. Vẽ theo thứ tự cố định (theo id) để đổi tab không làm
  // trình duyệt di chuyển khung PDF (di chuyển thì mất vị trí cuộn).
  const keep = new Set(mounted);
  if (w.active) keep.add(w.active);
  const readers = w.tabs
    .map((t) => t.id)
    .filter((id) => keep.has(id))
    .sort();

  return (
    <div class="app">
      <Rail />
      <div class="main">
        <ConnectionBanner />
        {w.view === "read" ? <TabBar /> : w.view === "graph" ? <ViewHeader title={t("Đồ thị")} icon="waypoints" /> : <ViewHeader title={t("Cài đặt")} icon="settings" />}
        <div class="views">
          <div class={`view${w.view === "read" && w.active === null ? "" : " is-hidden"}`}>
            <LibraryTab visible={w.view === "read" && w.active === null} />
          </div>
          {readers.map((id) => {
              const active = w.view === "read" && w.active === id;
              return (
                <div key={id} class={`view${active ? "" : " is-hidden"}`}>
                  <Reader paperId={id} active={active} />
                </div>
              );
            })}
          {graphMounted && (
            <div class={`view${w.view === "graph" ? "" : " is-hidden"}`}>
              <GraphView visible={w.view === "graph"} />
            </div>
          )}
          {w.view === "settings" && (
            <div class="view">
              <SettingsPage />
            </div>
          )}
        </div>
      </div>
      <Toasts />
    </div>
  );
}

// Cài đặt giao diện (đổi ở đây hay ở máy khác, ví dụ iPad): theme đổi ngay; ngôn ngữ đổi thì tải lại trang.
appStatus.subscribe(() => {
  const settings = appStatus.get()?.settings;
  if (!settings) return;
  applyAppearance(appearanceOf(settings));
  syncUiLanguage(settings.uiLanguage);
});

stopIosFocusZoom();
render(<App />, document.getElementById("app")!);
