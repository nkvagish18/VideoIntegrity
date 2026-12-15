import React, { useMemo } from 'react';
import {
  AreaChart,
  Area,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
  Cell,
} from 'recharts';
import { BarChart3, Activity, ShieldAlert, CheckCircle2 } from 'lucide-react';
import { useTheme } from '../context/ThemeContext';
import { DashboardPanel, EmptyState, StatusIndicator } from './ui/DashboardPrimitives';

export function MetricsCharts({
  performanceHistory = [],
  verificationHistory = [],
  incidents = [],
  fps = null,
}) {
  const { resolvedTheme } = useTheme();
  const isDark = resolvedTheme === 'dark';

  const palette = useMemo(
    () => ({
      grid: isDark ? '#252C3B' : '#D9E2EF',
      axis: isDark ? '#9CA7B8' : '#4A5568',
      cyan: isDark ? '#39D8E8' : '#087F91',
      blue: isDark ? '#55A6FF' : '#2879D8',
      green: isDark ? '#43D69B' : '#16875C',
      amber: isDark ? '#FFB454' : '#A96512',
      red: isDark ? '#FF5364' : '#D9364A',
    }),
    [isDark]
  );

  const formattedData = useMemo(
    () =>
      (performanceHistory || []).map((d) => ({
        ...d,
        kb_size: Number(((d.byte_size || 0) / 1024).toFixed(2)),
      })),
    [performanceHistory]
  );

  const verificationStats = useMemo(() => {
    const counts = { verified: 0, tampered: 0, unverified: 0 };
    (verificationHistory || []).forEach((item) => {
      if (item.verdict === 'INTEGRITY_VERIFIED') counts.verified += 1;
      else if (item.verdict === 'TAMPERING_DETECTED') counts.tampered += 1;
      else counts.unverified += 1;
    });
    return counts;
  }, [verificationHistory]);

  const incidentDist = useMemo(() => {
    const map = new Map();
    (incidents || []).forEach((inc) => {
      const key = String(inc.incident_type || 'UNKNOWN').replace(/_/g, ' ');
      map.set(key, (map.get(key) || 0) + 1);
    });
    return Array.from(map.entries())
      .slice(0, 5)
      .map(([name, count]) => ({
        name: name.length > 18 ? `${name.slice(0, 16)}..` : name,
        fullName: name,
        count,
      }));
  }, [incidents]);

  const avgKb = useMemo(() => {
    if (!formattedData.length) return null;
    const sum = formattedData.reduce((acc, d) => acc + d.kb_size, 0);
    return (sum / formattedData.length).toFixed(1);
  }, [formattedData]);

  const CustomThroughputTooltip = ({ active, payload }) => {
    if (!active || !payload?.length) return null;
    const row = payload[0].payload;
    return (
      <div
        className="p-3 rounded-xl border text-xs font-mono"
        style={{
          backgroundColor: 'var(--fs-surface)',
          borderColor: 'var(--fs-border-strong)',
          boxShadow: 'var(--fs-shadow-elevated)',
        }}
      >
        <p className="font-bold" style={{ color: 'var(--fs-cyan)' }}>
          Frame #{row.frame_id}
        </p>
        <p className="fs-text-muted">Time: {row.timestamp || '—'}</p>
        <p className="font-semibold mt-0.5" style={{ color: 'var(--fs-green)' }}>
          Payload: {payload[0].value} KB ({(row.byte_size || 0).toLocaleString()} bytes)
        </p>
      </div>
    );
  };

  return (
    <DashboardPanel
      title="Performance Analytics & Telemetry Distribution"
      subtitle="Real frame throughput, capture rate, verification runs, and incident breakdown"
      icon={BarChart3}
      status={
        formattedData.length > 0
          ? { label: `${formattedData.length} SAMPLES`, tone: 'cyan' }
          : { label: 'AWAITING DATA', tone: 'neutral' }
      }
      className="h-full flex flex-col"
      bodyClassName="flex-1 flex flex-col gap-4"
    >
      {/* Real Numeric Metrics Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 font-mono text-xs">
        <div className="p-3 rounded-xl fs-surface-2">
          <div className="text-[10px] fs-text-subtle uppercase">Capture Rate</div>
          <div className="font-bold text-sm mt-1" style={{ color: 'var(--fs-cyan)' }}>
            {fps !== null && fps !== undefined ? `${Number(fps).toFixed(1)} FPS` : '—'}
          </div>
        </div>
        <div className="p-3 rounded-xl fs-surface-2">
          <div className="text-[10px] fs-text-subtle uppercase">Avg Frame Size</div>
          <div className="font-bold text-sm mt-1">
            {avgKb !== null ? `${avgKb} KB` : '—'}
          </div>
        </div>
        <div className="p-3 rounded-xl fs-surface-2">
          <div className="text-[10px] fs-text-subtle uppercase">Upload Audits</div>
          <div className="font-bold text-sm mt-1" style={{ color: 'var(--fs-green)' }}>
            {verificationHistory.length > 0
              ? `${verificationStats.verified}/${verificationHistory.length} Intact`
              : '0 Audits'}
          </div>
        </div>
        <div className="p-3 rounded-xl fs-surface-2">
          <div className="text-[10px] fs-text-subtle uppercase">Incident Types</div>
          <div
            className="font-bold text-sm mt-1"
            style={{ color: incidents.length > 0 ? 'var(--fs-red)' : 'var(--fs-text-muted)' }}
          >
            {incidents.length > 0 ? `${incidentDist.length} Category` : '0 Incidents'}
          </div>
        </div>
      </div>

      {/* Main Frame Throughput Chart or Honest Empty State */}
      <div className="flex-1 grid grid-cols-1 xl:grid-cols-12 gap-4 min-h-[195px]">
        <div className="xl:col-span-8 flex flex-col min-h-[195px]">
          <div className="flex items-center justify-between text-[11px] font-mono fs-text-muted mb-2">
            <span className="flex items-center gap-1.5 font-semibold">
              <Activity className="w-3.5 h-3.5" style={{ color: 'var(--fs-cyan)' }} />
              <span>Frame Payload Throughput (KB)</span>
            </span>
            {formattedData.length > 0 && (
              <StatusIndicator size="xs" label="LIVE STREAM TELEMETRY" tone="cyan" />
            )}
          </div>

          {formattedData.length === 0 ? (
            <div className="flex-1 flex items-center justify-center">
              <EmptyState
                compact
                icon={BarChart3}
                title="No Frame Throughput Data Yet"
                description="Start live monitoring, pair a mobile camera, or analyze a video to plot real frame payload sizes."
              />
            </div>
          ) : (
            <div className="flex-1 min-h-[175px]">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={formattedData} margin={{ top: 8, right: 12, left: -16, bottom: 0 }}>
                  <defs>
                    <linearGradient id="fsChartFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor={palette.cyan} stopOpacity={isDark ? 0.35 : 0.25} />
                      <stop offset="95%" stopColor={palette.cyan} stopOpacity={0.0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke={palette.grid} vertical={false} />
                  <XAxis
                    dataKey="timestamp"
                    stroke={palette.axis}
                    fontSize={10}
                    tickLine={false}
                    axisLine={{ stroke: palette.grid }}
                    fontFamily="JetBrains Mono"
                  />
                  <YAxis
                    stroke={palette.axis}
                    fontSize={10}
                    tickLine={false}
                    axisLine={false}
                    domain={['auto', 'auto']}
                    unit=" KB"
                    fontFamily="JetBrains Mono"
                  />
                  <Tooltip content={<CustomThroughputTooltip />} />
                  <Area
                    type="monotone"
                    dataKey="kb_size"
                    stroke={palette.cyan}
                    strokeWidth={2}
                    fillOpacity={1}
                    fill="url(#fsChartFill)"
                    isAnimationActive={false}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        {/* Incident Distribution / Verification History Breakdown */}
        <div className="xl:col-span-4 flex flex-col min-h-[195px]">
          <div className="text-[11px] font-mono fs-text-muted font-semibold mb-2 flex items-center gap-1.5">
            {incidentDist.length > 0 ? (
              <ShieldAlert className="w-3.5 h-3.5" style={{ color: 'var(--fs-red)' }} />
            ) : (
              <CheckCircle2 className="w-3.5 h-3.5" style={{ color: 'var(--fs-green)' }} />
            )}
            <span>
              {incidentDist.length > 0 ? 'Incident Distribution' : 'Verification Breakdown'}
            </span>
          </div>

          {incidentDist.length > 0 ? (
            <div className="flex-1 min-h-[175px] p-2.5 rounded-xl fs-surface-2">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={incidentDist} layout="vertical" margin={{ top: 4, right: 12, left: 4, bottom: 4 }}>
                  <XAxis type="number" hide allowDecimals={false} />
                  <YAxis
                    dataKey="name"
                    type="category"
                    width={96}
                    tick={{ fill: palette.axis, fontSize: 10, fontFamily: 'JetBrains Mono' }}
                    tickLine={false}
                    axisLine={false}
                  />
                  <Tooltip
                    cursor={{ fill: 'rgba(85, 166, 255, 0.08)' }}
                    contentStyle={{
                      backgroundColor: 'var(--fs-surface)',
                      borderColor: 'var(--fs-border-strong)',
                      borderRadius: '0.75rem',
                      fontSize: '11px',
                      fontFamily: 'JetBrains Mono',
                    }}
                  />
                  <Bar dataKey="count" radius={[0, 6, 6, 0]} isAnimationActive={false}>
                    {incidentDist.map((_, idx) => (
                      <Cell key={idx} fill={idx === 0 ? palette.red : palette.amber} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : verificationHistory.length > 0 ? (
            <div className="flex-1 p-3.5 rounded-xl fs-surface-2 font-mono text-xs flex flex-col justify-center gap-2.5">
              <div className="flex items-center justify-between">
                <span className="fs-text-muted">Verified</span>
                <span className="font-bold" style={{ color: 'var(--fs-green)' }}>
                  {verificationStats.verified}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="fs-text-muted">Tampered</span>
                <span className="font-bold" style={{ color: 'var(--fs-red)' }}>
                  {verificationStats.tampered}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="fs-text-muted">Unreferenced</span>
                <span className="font-bold" style={{ color: 'var(--fs-amber)' }}>
                  {verificationStats.unverified}
                </span>
              </div>
            </div>
          ) : (
            <div className="flex-1 flex items-center justify-center">
              <EmptyState
                compact
                title="No Incidents Recorded"
                description="Zero integrity incidents or completed video audits yet."
              />
            </div>
          )}
        </div>
      </div>
    </DashboardPanel>
  );
}
