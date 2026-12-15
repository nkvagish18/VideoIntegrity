import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, MotionConfig, motion, useReducedMotion } from 'framer-motion';
import {
  Activity,
  Bell,
  Box,
  ChevronLeft,
  ChevronRight,
  FileText,
  Film,
  FlaskConical,
  Home,
  Images,
  Key,
  LayoutDashboard,
  Lock,
  Menu,
  Radio,
  Server,
  Settings,
  Shield,
  ShieldAlert,
  Upload,
  Video,
  Wifi,
  X,
} from 'lucide-react';
import { ThemeToggle } from '../ThemeToggle';
import { FS_TRANSITIONS, fsPageTransition } from '../ui/CommandSurface';
import { ConnectionBadge, StatusIndicator } from '../ui/DashboardPrimitives';

const NAV_GROUPS = ['COMMAND', 'EVIDENCE', 'SECURITY', 'INVESTIGATION', 'SYSTEM'];

const NAV_ITEMS = [
  {
    id: 'overview',
    group: 'COMMAND',
    label: 'Overview',
    desc: 'Forensic command telemetry, verification status & real-time audit stream',
    icon: LayoutDashboard,
  },
  {
    id: 'live',
    group: 'COMMAND',
    label: 'Live Monitor',
    desc: 'Producer webcam & stream capture with live FS1-LINK sealing',
    icon: Video,
  },
  {
    id: 'multidevice',
    group: 'COMMAND',
    label: 'Multi-Device Wall',
    desc: 'QR mobile camera pairing, WebRTC feeds & multi-source chain state',
    icon: Radio,
  },
  {
    id: 'upload',
    group: 'EVIDENCE',
    label: 'Video Analysis',
    desc: 'Upload video files, create trusted baselines & verify references',
    icon: Upload,
  },
  {
    id: 'explorer',
    group: 'EVIDENCE',
    label: 'Frame Explorer',
    desc: 'Inspect stored vault frames, diffs & derived non-destructive crops',
    icon: Images,
  },
  {
    id: 'replay',
    group: 'EVIDENCE',
    label: 'Forensic Replay',
    desc: 'Synchronized playhead scrubber, incident markers & visual comparisons',
    icon: Film,
  },
  {
    id: 'chain',
    group: 'SECURITY',
    label: 'Hash Chain Explorer',
    desc: 'Interactive 3D R3F hash chain & SHA-256 + FS1-LINK block inspector',
    icon: Box,
  },
  {
    id: 'checkpoints',
    group: 'SECURITY',
    label: 'Signed Checkpoints',
    desc: 'Ed25519 15-frame history checkpoints & producer public-key verifier',
    icon: Key,
  },
  {
    id: 'attack-lab',
    group: 'SECURITY',
    label: 'Attack Lab',
    desc: 'Isolated 7-attack tamper sandbox with cryptographic forensic diffs',
    icon: FlaskConical,
  },
  {
    id: 'incidents',
    group: 'INVESTIGATION',
    label: 'Incident Forensics',
    desc: 'Persisted forensic incident registry & frame violation investigation',
    icon: ShieldAlert,
  },
  {
    id: 'reports',
    group: 'INVESTIGATION',
    label: 'Reports',
    desc: 'Run full vault verification & export signed forensic evidence JSON',
    icon: FileText,
  },
  {
    id: 'settings',
    group: 'SYSTEM',
    label: 'Settings',
    desc: 'Theme mode, REST/WebSocket endpoints & vault management controls',
    icon: Settings,
  },
];

function formatCompactTime(iso) {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleTimeString([], { hour12: false });
  } catch {
    return '';
  }
}

export function WorkspaceShell({
  activeTab,
  onSelectTab,
  onBackToLanding,
  streamState,
  wsState,
  backendStatus = 'connecting',
  sources = [],
  devices = [],
  incidents = [],
  activityLogs = [],
  lastUpdatedAt = null,
  isObserverMode = false,
  wsHealth = null,
  errorMessage,
  clearError,
  children,
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [alertsOpen, setAlertsOpen] = useState(false);
  const alertsRef = useRef(null);
  const reducedMotion = useReducedMotion();

  const currentNav = NAV_ITEMS.find((n) => n.id === activeTab) || NAV_ITEMS[0];

  // Close mobile drawer on Escape
  useEffect(() => {
    if (!mobileOpen) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') setMobileOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mobileOpen]);

  // Close notifications popover on outside click / Escape
  useEffect(() => {
    if (!alertsOpen) return undefined;
    const onDocClick = (e) => {
      if (alertsRef.current && !alertsRef.current.contains(e.target)) {
        setAlertsOpen(false);
      }
    };
    const onKey = (e) => {
      if (e.key === 'Escape') setAlertsOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      window.removeEventListener('keydown', onKey);
    };
  }, [alertsOpen]);

  // Honest backend & active source counts (zero inflated states)
  const resolvedBackendState =
    backendStatus === 'connected' && (wsState === 'CONNECTED' || streamState)
      ? 'CONNECTED'
      : backendStatus === 'connecting'
      ? 'CONNECTING'
      : 'UNAVAILABLE';

  const activeSourcesCount = Array.isArray(sources)
    ? sources.filter((s) => ['streaming', 'connected', 'RUNNING'].includes(s.status)).length
    : 0;
  const connectedDevicesCount = Array.isArray(devices)
    ? devices.filter((d) => ['streaming', 'connected', 'paused', 'RUNNING'].includes(d.status)).length
    : 0;
  const displaySourceCount = Math.max(activeSourcesCount, connectedDevicesCount);

  const incidentsBadge = incidents?.length || streamState?.incidents_count || 0;
  const checkpointsBadge = streamState?.checkpoints_count || 0;

  const backendTone =
    resolvedBackendState === 'CONNECTED'
      ? 'green'
      : resolvedBackendState === 'CONNECTING'
      ? 'blue'
      : 'amber';

  const renderNavItem = (item, isMobile = false) => {
    const Icon = item.icon;
    const active = activeTab === item.id;
    const badge =
      item.id === 'incidents' && incidentsBadge > 0
        ? incidentsBadge
        : item.id === 'checkpoints' && checkpointsBadge > 0
        ? checkpointsBadge
        : null;

    return (
      <button
        key={item.id}
        type="button"
        onClick={() => {
          onSelectTab(item.id);
          if (isMobile) setMobileOpen(false);
        }}
        aria-current={active ? 'page' : undefined}
        title={collapsed && !isMobile ? item.label : undefined}
        className={`group relative w-full flex items-center gap-3 px-3 py-2 rounded-xl text-xs font-mono transition-colors focus-visible:outline-none fs-touch-target ${
          collapsed && !isMobile ? 'justify-center px-2' : ''
        }`}
        style={{
          backgroundColor: active ? 'var(--fs-accent-soft)' : 'transparent',
          border: active ? '1px solid var(--fs-glass-border)' : '1px solid transparent',
          color: active ? 'var(--fs-text)' : 'var(--fs-text-muted)',
        }}
      >
        {active && (
          <span
            className="absolute left-0 top-2 bottom-2 w-1 rounded-r-full"
            style={{ backgroundColor: 'var(--fs-cyan)' }}
          />
        )}
        <Icon
          className="w-4 h-4 shrink-0"
          style={{ color: active ? 'var(--fs-cyan)' : 'currentColor' }}
        />
        {(!collapsed || isMobile) && (
          <span className={`flex-1 text-left truncate ${active ? 'font-semibold' : ''}`}>
            {item.label}
          </span>
        )}
        {(!collapsed || isMobile) && badge !== null && (
          <span
            className="px-1.5 py-0.5 rounded-full text-[10px] font-bold border"
            style={
              item.id === 'incidents'
                ? {
                    backgroundColor: 'var(--fs-error-bg)',
                    borderColor: 'var(--fs-error-border)',
                    color: 'var(--fs-error-text)',
                  }
                : {
                    backgroundColor: 'var(--fs-info-bg)',
                    borderColor: 'var(--fs-info-border)',
                    color: 'var(--fs-info-text)',
                  }
            }
          >
            {badge}
          </span>
        )}
        {/* Tooltip when desktop sidebar is collapsed */}
        {collapsed && !isMobile && (
          <span
            role="tooltip"
            className="pointer-events-none opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity absolute left-full ml-2 px-2.5 py-1.5 rounded-lg border text-[11px] font-mono font-semibold whitespace-nowrap z-50"
            style={{
              backgroundColor: 'var(--fs-surface)',
              borderColor: 'var(--fs-border-strong)',
              color: 'var(--fs-text)',
              boxShadow: 'var(--fs-shadow-elevated)',
            }}
          >
            {item.label}
          </span>
        )}
      </button>
    );
  };

  return (
    <MotionConfig reducedMotion="user">
      <div className="min-h-screen flex fs-page">
        {/* DESKTOP COLLAPSIBLE SIDEBAR */}
        <motion.aside
          initial={false}
          animate={{ width: collapsed ? 76 : 264 }}
          transition={reducedMotion ? FS_TRANSITIONS.reduced : FS_TRANSITIONS.fast}
          aria-label="Workspace navigation"
          className="hidden lg:flex flex-col border-r fs-divider fs-page-alt shrink-0 sticky top-0 h-screen z-30 select-none"
        >
          {/* Sidebar Brand Header */}
          <div className="h-16 px-3.5 flex items-center justify-between border-b fs-divider">
            {!collapsed && (
              <button
                type="button"
                onClick={onBackToLanding}
                className="flex items-center gap-2.5 text-left min-w-0 group"
                title="Return to FrameSeal Landing Page"
              >
                <div
                  className="w-8 h-8 rounded-xl border flex items-center justify-center shrink-0"
                  style={{
                    backgroundColor: 'var(--fs-accent-soft)',
                    borderColor: 'var(--fs-glass-border)',
                  }}
                >
                  <Shield className="w-4 h-4" style={{ color: 'var(--fs-cyan)' }} />
                </div>
                <div className="min-w-0">
                  <div className="font-display font-bold text-sm tracking-wider leading-none flex items-center gap-1.5">
                    <span>
                      FRAME<span style={{ color: 'var(--fs-cyan)' }}>SEAL</span>
                    </span>
                    <span
                      className="text-[9px] font-mono px-1 py-0.5 rounded border"
                      style={{
                        backgroundColor: 'var(--fs-accent-soft)',
                        borderColor: 'var(--fs-glass-border)',
                        color: 'var(--fs-cyan)',
                      }}
                    >
                      2.0
                    </span>
                  </div>
                  <div className="text-[9px] font-mono fs-text-muted mt-0.5 truncate">
                    TEAM MINUSZERO
                  </div>
                </div>
              </button>
            )}

            <button
              type="button"
              onClick={() => setCollapsed((c) => !c)}
              className="p-2 rounded-xl fs-text-muted hover:text-[var(--fs-text)] transition-colors fs-touch-target flex items-center justify-center"
              style={{ backgroundColor: collapsed ? 'var(--fs-surface)' : 'transparent' }}
              title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              aria-expanded={!collapsed}
            >
              {collapsed ? <ChevronRight className="w-4 h-4" /> : <ChevronLeft className="w-4 h-4" />}
            </button>
          </div>

          {/* Grouped Navigation Items */}
          <nav className="flex-1 p-2.5 space-y-4 overflow-y-auto overflow-x-hidden">
            {NAV_GROUPS.map((groupName) => (
              <div key={groupName} className="space-y-1">
                {!collapsed ? (
                  <div className="px-3 pb-1 text-[10px] font-mono font-bold uppercase tracking-widest fs-text-subtle">
                    {groupName}
                  </div>
                ) : (
                  <div className="mx-3 my-1 border-t fs-divider" />
                )}
                {NAV_ITEMS.filter((i) => i.group === groupName).map((item) => renderNavItem(item, false))}
              </div>
            ))}
          </nav>

          {/* Sidebar Footer: Actual Backend Status + Return to Landing */}
          <div className="p-3 border-t fs-divider space-y-2.5">
            {!collapsed && (
              <div className="px-2.5 py-2 rounded-xl fs-surface-2 flex items-center justify-between gap-2 text-[10px] font-mono">
                <span className="fs-text-muted flex items-center gap-1.5">
                  <Server className="w-3 h-3" />
                  Backend
                </span>
                <StatusIndicator
                  size="xs"
                  label={resolvedBackendState}
                  tone={backendTone}
                  pulse={resolvedBackendState === 'CONNECTED'}
                />
              </div>
            )}

            <button
              type="button"
              onClick={onBackToLanding}
              title={collapsed ? 'Landing Page' : undefined}
              className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-xl text-xs font-mono fs-text-muted hover:text-[var(--fs-text)] fs-surface-2 transition-colors fs-touch-target"
            >
              <Home className="w-4 h-4 shrink-0" />
              {!collapsed && <span>Landing Page</span>}
            </button>
          </div>
        </motion.aside>

        {/* MOBILE SLIDE-OVER NAVIGATION DRAWER */}
        <AnimatePresence>
          {mobileOpen && (
            <div className="fixed inset-0 z-50 lg:hidden flex" role="dialog" aria-modal="true" aria-label="Workspace menu">
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={FS_TRANSITIONS.fast}
                className="fixed inset-0 bg-black/70 backdrop-blur-sm"
                onClick={() => setMobileOpen(false)}
              />
              <motion.aside
                initial={reducedMotion ? false : { x: -288 }}
                animate={{ x: 0 }}
                exit={reducedMotion ? undefined : { x: -288 }}
                transition={FS_TRANSITIONS.fast}
                className="relative w-72 max-w-[85vw] fs-page-alt h-full p-4 flex flex-col border-r fs-divider shadow-2xl z-10"
              >
                <div className="flex items-center justify-between pb-4 border-b fs-divider">
                  <div className="flex items-center gap-2">
                    <Shield className="w-4 h-4" style={{ color: 'var(--fs-cyan)' }} />
                    <span className="font-display font-bold text-base">
                      FRAME<span style={{ color: 'var(--fs-cyan)' }}>SEAL</span>
                    </span>
                    <span
                      className="text-[9px] font-mono px-1.5 py-0.5 rounded border"
                      style={{
                        backgroundColor: 'var(--fs-accent-soft)',
                        borderColor: 'var(--fs-glass-border)',
                        color: 'var(--fs-cyan)',
                      }}
                    >
                      2.0
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setMobileOpen(false)}
                    className="p-1.5 rounded-lg fs-text-muted fs-touch-target flex items-center justify-center"
                    aria-label="Close navigation menu"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>

                <div className="mt-4 space-y-4 flex-1 overflow-y-auto pr-1">
                  {NAV_GROUPS.map((groupName) => (
                    <div key={groupName} className="space-y-1">
                      <div className="px-3 pb-1 text-[10px] font-mono font-bold uppercase tracking-widest fs-text-subtle">
                        {groupName}
                      </div>
                      {NAV_ITEMS.filter((i) => i.group === groupName).map((item) => renderNavItem(item, true))}
                    </div>
                  ))}
                </div>

                <div className="pt-3 border-t fs-divider space-y-2">
                  <div className="px-3 py-2 rounded-xl fs-surface-2 flex items-center justify-between text-[11px] font-mono">
                    <span className="fs-text-muted">Backend API</span>
                    <StatusIndicator size="xs" label={resolvedBackendState} tone={backendTone} />
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setMobileOpen(false);
                      onBackToLanding();
                    }}
                    className="w-full flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl fs-surface-2 text-xs font-mono fs-touch-target"
                  >
                    <Home className="w-4 h-4" />
                    <span>Return to Landing Page</span>
                  </button>
                </div>
              </motion.aside>
            </div>
          )}
        </AnimatePresence>

        {/* MAIN COMMAND WORKSPACE COLUMN */}
        <div className="flex-1 flex flex-col min-w-0">
          {/* TOP COMMAND & STATUS BAR */}
          <header className="sticky top-0 z-30 min-h-[64px] px-3 sm:px-6 lg:px-8 py-2.5 border-b fs-divider fs-glass flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex items-center gap-3 min-w-0">
              <button
                type="button"
                onClick={() => setMobileOpen(true)}
                className="lg:hidden p-2 rounded-xl fs-surface-2 fs-touch-target flex items-center justify-center"
                aria-label="Open navigation menu"
              >
                <Menu className="w-4 h-4" />
              </button>

              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-[10px] font-mono fs-text-subtle uppercase tracking-wider">
                  <span>{currentNav.group}</span>
                  <span>/</span>
                  <span className="font-semibold truncate" style={{ color: 'var(--fs-cyan)' }}>
                    {currentNav.label}
                  </span>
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

            {/* Right Status Indicators & Controls */}
            <div className="flex items-center gap-2 flex-wrap justify-end">
              {isObserverMode && (
                <StatusIndicator
                  label="LAPTOP 2 · READ-ONLY OBSERVER"
                  tone="cyan"
                  pulse={wsState === 'CONNECTED'}
                  size="sm"
                />
              )}

              {/* Backend Connectivity Indicator */}
              <ConnectionBadge
                label="API"
                state={resolvedBackendState}
                icon={Server}
                className="hidden sm:inline-flex"
              />

              {/* WebSocket Connection Indicator */}
              <ConnectionBadge
                label="WS"
                state={wsState || 'DISCONNECTED'}
                icon={Wifi}
              />

              {/* Active Source / Device Count Pill */}
              <button
                type="button"
                onClick={() => onSelectTab('multidevice')}
                title="View connected camera sources"
                className="hidden md:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl fs-surface-2 hover:border-[var(--fs-card-hover-border)] text-[11px] font-mono transition-colors"
              >
                <Radio
                  className="w-3.5 h-3.5 shrink-0"
                  style={{ color: displaySourceCount > 0 ? 'var(--fs-green)' : 'var(--fs-text-subtle)' }}
                />
                <span className="fs-text-muted">Sources:</span>
                <span className="font-bold">
                  {resolvedBackendState === 'UNAVAILABLE' ? '—' : displaySourceCount}
                </span>
              </button>

              {/* Activity / Incident Notifications Access */}
              <div className="relative" ref={alertsRef}>
                <button
                  type="button"
                  onClick={() => setAlertsOpen((o) => !o)}
                  aria-label="Recent activity & incidents"
                  aria-expanded={alertsOpen}
                  className="relative p-2 rounded-xl fs-surface-2 hover:border-[var(--fs-card-hover-border)] transition-colors fs-touch-target flex items-center justify-center"
                >
                  <Bell
                    className="w-4 h-4"
                    style={{ color: incidentsBadge > 0 ? 'var(--fs-red)' : 'var(--fs-text-muted)' }}
                  />
                  {(incidentsBadge > 0 || activityLogs.length > 0) && (
                    <span
                      className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full text-[10px] font-mono font-bold flex items-center justify-center text-white dark:text-[#0B0D12]"
                      style={{
                        backgroundColor: incidentsBadge > 0 ? 'var(--fs-red)' : 'var(--fs-blue)',
                      }}
                    >
                      {incidentsBadge > 0 ? incidentsBadge : activityLogs.length > 99 ? '99+' : activityLogs.length}
                    </span>
                  )}
                </button>

                {alertsOpen && (
                  <div
                    className="absolute right-0 mt-2 w-80 max-w-[calc(100vw-1.5rem)] rounded-2xl border p-3.5 space-y-3 z-50"
                    style={{
                      backgroundColor: 'var(--fs-surface)',
                      borderColor: 'var(--fs-border-strong)',
                      boxShadow: 'var(--fs-shadow-elevated)',
                    }}
                  >
                    <div className="flex items-center justify-between text-xs font-mono border-b fs-divider pb-2">
                      <span className="font-bold uppercase tracking-wider flex items-center gap-1.5">
                        <Activity className="w-3.5 h-3.5" style={{ color: 'var(--fs-cyan)' }} />
                        <span>Live Console Events</span>
                      </span>
                      <div className="text-right text-[10px] fs-text-subtle">
                        {lastUpdatedAt && <div>{formatCompactTime(lastUpdatedAt)}</div>}
                        {wsHealth?.lastEventName && (
                          <div className="truncate max-w-[110px]">last: {wsHealth.lastEventName}</div>
                        )}
                      </div>
                    </div>

                    {activityLogs.length === 0 ? (
                      <div className="py-4 text-center text-[11px] font-mono fs-text-muted">
                        No live events logged in this browser session yet.
                      </div>
                    ) : (
                      <div className="space-y-1.5 max-h-56 overflow-y-auto">
                        {activityLogs.slice(0, 6).map((log) => (
                          <div key={log.id} className="p-2 rounded-xl fs-surface-2 text-[11px] font-mono space-y-0.5">
                            <div className="flex items-center justify-between gap-2 text-[10px] fs-text-subtle">
                              <span className="font-bold">{log.type}</span>
                              <span>{log.timestamp?.split('T')[1]?.slice(0, 8)}</span>
                            </div>
                            <div className="truncate" title={log.message}>
                              {log.message}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    <div className="flex items-center justify-between gap-2 pt-1 border-t fs-divider text-[11px] font-mono">
                      <button
                        type="button"
                        onClick={() => {
                          setAlertsOpen(false);
                          onSelectTab('incidents');
                        }}
                        className="font-semibold hover:underline"
                        style={{ color: incidentsBadge > 0 ? 'var(--fs-red)' : 'var(--fs-cyan)' }}
                      >
                        Incidents ({incidentsBadge}) →
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setAlertsOpen(false);
                          onSelectTab('overview');
                        }}
                        className="fs-text-muted hover:text-[var(--fs-text)]"
                      >
                        Full Timeline
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Global 3-Way Theme Toggle */}
              <ThemeToggle compact />
            </div>
          </header>

          {/* Read-Only Observer Synchronization Banner (Laptop 2) */}
          {isObserverMode && (
            <div className="mx-3 sm:mx-6 lg:mx-8 mt-4 p-3.5 rounded-2xl border fs-alert-info text-xs font-mono flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <Lock className="w-4 h-4 shrink-0" style={{ color: 'var(--fs-cyan)' }} />
                <span>
                  <strong>Laptop 2 Observer Mode (Read-Only):</strong> Receiving real-time camera feeds, hash chains, checkpoints, and incidents from Host Laptop 1 without creating duplicate records.
                </span>
              </div>
              {lastUpdatedAt && (
                <span className="text-[10px] fs-text-subtle shrink-0">
                  Last event: {wsHealth?.lastEventName || 'sync'} · {formatCompactTime(lastUpdatedAt)}
                </span>
              )}
            </div>
          )}

          {/* Global API Error Banner */}
          {errorMessage && (
            <div className="mx-3 sm:mx-6 lg:mx-8 mt-4 p-3.5 fs-alert-danger text-xs font-mono flex items-center justify-between gap-3">
              <span>{errorMessage}</span>
              <button type="button" onClick={clearError} className="font-bold px-2 hover:opacity-75">
                ✕
              </button>
            </div>
          )}

          {/* Active Page Outlet with Camera-Like Framer Motion Transition */}
          <AnimatePresence mode="wait">
            <motion.main
              key={activeTab}
              initial={reducedMotion ? false : fsPageTransition.initial}
              animate={fsPageTransition.animate}
              exit={reducedMotion ? undefined : fsPageTransition.exit}
              transition={reducedMotion ? FS_TRANSITIONS.reduced : fsPageTransition.transition}
              className="flex-1 p-3.5 sm:p-5 lg:p-7 max-w-[1600px] w-full mx-auto min-w-0"
            >
              {children}
            </motion.main>
          </AnimatePresence>
        </div>
      </div>
    </MotionConfig>
  );
}
