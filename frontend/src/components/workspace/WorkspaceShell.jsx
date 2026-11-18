import React, { useState } from 'react';
import {
  LayoutDashboard,
  Video,
  Upload,
  Images,
  Link2,
  Key,
  ShieldAlert,
  FileText,
  Settings,
  Shield,
  ShieldCheck,
  ChevronLeft,
  ChevronRight,
  Home,
  HeartPulse,
  Menu,
  X,
} from 'lucide-react';
import { ThemeToggle } from '../ThemeToggle';

const NAV_ITEMS = [
  {
    id: 'overview',
    label: 'Overview',
    desc: 'Real-time forensic telemetry, integrity timeline & audit stream',
    icon: LayoutDashboard,
  },
  {
    id: 'live',
    label: 'Live Monitor',
    desc: 'Trusted producer webcam & stream capture with live FS1-LINK sealing',
    icon: Video,
  },
  {
    id: 'upload',
    label: 'Verify Video',
    desc: 'Upload a video, verify against a trusted reference, or create a FrameSeal baseline',
    icon: Upload,
  },
  {
    id: 'explorer',
    label: 'Frame Explorer',
    desc: 'Inspect vault frames, compare original vs received & save derived crops',
    icon: Images,
  },
  {
    id: 'chain',
    label: 'Hash Chain',
    desc: 'Interactive SHA-256 + dHash FS1-LINK cryptographic block explorer',
    icon: Link2,
  },
  {
    id: 'checkpoints',
    label: 'Signed Checkpoints',
    desc: 'Ed25519 15-frame checkpoints & trusted producer public-key verification',
    icon: Key,
  },
  {
    id: 'incidents',
    label: 'Incident Forensics',
    desc: 'Seven controlled isolated attack scenarios & persisted incident timeline',
    icon: ShieldAlert,
  },
  {
    id: 'reports',
    label: 'Verification Reports',
    desc: 'Run full cryptographic verification & export forensic evidence reports',
    icon: FileText,
  },
  {
    id: 'settings',
    label: 'Settings',
    desc: 'Theme preference, backend endpoints & session vault controls',
    icon: Settings,
  },
];

export function WorkspaceShell({
  activeTab,
  onSelectTab,
  onBackToLanding,
  streamState,
  wsState,
  errorMessage,
  clearError,
  children,
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);

  const isIntact = streamState.integrity_status === 'INTACT';
  const isCompromised = streamState.integrity_status === 'COMPROMISED';
  const currentNav = NAV_ITEMS.find((n) => n.id === activeTab) || NAV_ITEMS[0];

  return (
    <div className="min-h-screen flex fs-page">
      {/* Desktop Collapsible Sidebar */}
      <aside
        className={`hidden lg:flex flex-col border-r fs-divider bg-white dark:bg-[#081020] transition-all duration-200 ${
          collapsed ? 'w-[74px]' : 'w-64'
        } shrink-0 sticky top-0 h-screen`}
      >
        <div className="h-16 px-4 flex items-center justify-between border-b fs-divider">
          {!collapsed && (
            <button
              onClick={onBackToLanding}
              className="flex items-center gap-2.5 text-left group"
              title="Return to FrameSeal Landing Page"
            >
              <div className="w-8 h-8 rounded-xl bg-sky-500/15 border border-sky-500/40 flex items-center justify-center">
                <Shield className="w-4 h-4 text-sky-600 dark:text-cyan-400" />
              </div>
              <div>
                <div className="font-display font-bold text-sm tracking-wider">
                  FRAME<span className="text-sky-600 dark:text-cyan-400">SEAL</span>
                </div>
                <div className="text-[9px] font-mono fs-text-muted">TEAM MINUSZERO</div>
              </div>
            </button>
          )}
          <button
            onClick={() => setCollapsed(!collapsed)}
            className="p-1.5 rounded-lg fs-text-muted hover:text-sky-600 dark:hover:text-cyan-400 hover:bg-slate-100 dark:hover:bg-slate-800/70 transition-colors"
            title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            {collapsed ? <ChevronRight className="w-4 h-4" /> : <ChevronLeft className="w-4 h-4" />}
          </button>
        </div>

        <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            const badge =
              item.id === 'incidents' && (streamState.incidents_count || 0) > 0
                ? streamState.incidents_count
                : item.id === 'checkpoints' && (streamState.checkpoints_count || 0) > 0
                ? streamState.checkpoints_count
                : null;
            return (
              <button
                key={item.id}
                onClick={() => onSelectTab(item.id)}
                className={`relative w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-xs font-mono transition-all ${
                  active
                    ? 'bg-sky-500/12 dark:bg-cyan-500/15 text-sky-700 dark:text-cyan-300 border border-sky-500/35 dark:border-cyan-400/35 font-semibold shadow-sm'
                    : 'fs-text-muted hover:bg-slate-100 dark:hover:bg-slate-800/60 hover:text-slate-900 dark:hover:text-slate-100 border border-transparent'
                }`}
                title={collapsed ? item.label : undefined}
              >
                {active && (
                  <span className="absolute left-0 top-2 bottom-2 w-1 rounded-r-full bg-sky-600 dark:bg-cyan-400" />
                )}
                <Icon className="w-4 h-4 shrink-0" />
                {!collapsed && <span className="flex-1 text-left truncate">{item.label}</span>}
                {!collapsed && badge !== null && (
                  <span
                    className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold ${
                      item.id === 'incidents'
                        ? 'bg-rose-500/15 text-rose-600 dark:text-rose-400'
                        : 'bg-sky-500/15 text-sky-700 dark:text-cyan-300'
                    }`}
                  >
                    {badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="p-3 border-t fs-divider">
          <button
            onClick={onBackToLanding}
            className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-xl text-xs font-mono fs-text-muted hover:text-sky-600 dark:hover:text-cyan-400 hover:bg-slate-100 dark:hover:bg-slate-800/70 transition-colors"
          >
            <Home className="w-4 h-4" />
            {!collapsed && <span>Landing Page</span>}
          </button>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="fixed inset-0 bg-slate-950/70 backdrop-blur-sm" onClick={() => setMobileOpen(false)} />
          <div className="relative w-72 bg-white dark:bg-[#081020] h-full p-4 flex flex-col border-r fs-divider shadow-2xl">
            <div className="flex items-center justify-between pb-4 border-b fs-divider">
              <span className="font-display font-bold text-base">
                FRAME<span className="text-sky-600 dark:text-cyan-400">SEAL</span>
              </span>
              <button onClick={() => setMobileOpen(false)} className="p-1 rounded-lg fs-text-muted">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="mt-4 space-y-1 flex-1 overflow-y-auto">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    onClick={() => {
                      onSelectTab(item.id);
                      setMobileOpen(false);
                    }}
                    className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-xs font-mono ${
                      activeTab === item.id
                        ? 'bg-sky-500/15 text-sky-700 dark:text-cyan-300 border border-sky-500/35 font-semibold'
                        : 'fs-text-muted'
                    }`}
                  >
                    <Icon className="w-4 h-4" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>
            <button
              onClick={() => {
                setMobileOpen(false);
                onBackToLanding();
              }}
              className="mt-3 w-full flex items-center justify-center gap-2 px-3 py-2 rounded-xl fs-surface-2 text-xs font-mono"
            >
              <Home className="w-4 h-4" />
              <span>Landing Page</span>
            </button>
          </div>
        </div>
      )}

      {/* Main Content Column */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Bar with Breadcrumb, Status Pills & Theme Selector */}
        <header className="sticky top-0 z-30 min-h-[68px] px-4 lg:px-8 py-2.5 border-b fs-divider bg-white/90 dark:bg-[#081020]/90 backdrop-blur-md flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button
              onClick={() => setMobileOpen(true)}
              className="lg:hidden p-2 rounded-xl fs-surface-2"
              aria-label="Open menu"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-[10px] font-mono fs-text-subtle uppercase tracking-wider">
                <span>FrameSeal</span>
                <span>/</span>
                <span className="text-sky-600 dark:text-cyan-400 font-semibold">{currentNav.label}</span>
              </div>
              <div className="flex items-baseline gap-3">
                <h1 className="font-display font-bold text-base sm:text-lg truncate">
                  {currentNav.label}
                </h1>
                <p className="text-xs font-mono fs-text-muted hidden xl:block truncate">
                  {currentNav.desc}
                </p>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap justify-end">
            {/* Integrity Status Pill */}
            <div
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-mono font-semibold border ${
                isIntact
                  ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/35'
                  : isCompromised
                  ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/50 animate-pulse'
                  : 'fs-surface-2 fs-text-muted'
              }`}
            >
              {isIntact ? <ShieldCheck className="w-3.5 h-3.5" /> : <ShieldAlert className="w-3.5 h-3.5" />}
              <span>{streamState.integrity_status}</span>
            </div>

            {/* Heartbeat Pill */}
            <div
              className={`hidden md:flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs font-mono border ${
                streamState.heartbeat_ok
                  ? 'fs-surface-2 text-teal-700 dark:text-teal-300'
                  : 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/50 animate-pulse'
              }`}
            >
              <HeartPulse className="w-3.5 h-3.5" />
              <span>{streamState.heartbeat_ok ? 'HB OK' : 'STREAM CUT'}</span>
            </div>

            {/* WebSocket Status Pill */}
            <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs font-mono fs-surface-2">
              <span
                className={`w-2 h-2 rounded-full ${
                  wsState === 'CONNECTED'
                    ? 'bg-emerald-500 animate-pulse'
                    : wsState === 'CONNECTING'
                    ? 'bg-amber-500'
                    : 'bg-rose-500'
                }`}
              />
              <span className="hidden sm:inline fs-text-muted">WS:</span>
              <span className="font-semibold">{wsState}</span>
            </div>

            {/* Global 3-Way Theme Toggle */}
            <ThemeToggle />
          </div>
        </header>

        {/* Global Error Banner */}
        {errorMessage && (
          <div className="mx-4 lg:mx-8 mt-4 p-3.5 fs-alert-danger text-xs font-mono flex items-center justify-between gap-3">
            <span>{errorMessage}</span>
            <button onClick={clearError} className="font-bold px-2 hover:opacity-75">
              ✕
            </button>
          </div>
        )}

        {/* Active Page Canvas */}
        <main
          key={activeTab}
          className="flex-1 p-4 lg:p-7 max-w-[1600px] w-full mx-auto animate-fs-fade"
        >
          {children}
        </main>
      </div>
    </div>
  );
}
