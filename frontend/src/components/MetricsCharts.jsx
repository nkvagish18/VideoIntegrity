import React from 'react';
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
} from 'recharts';
import { BarChart3 } from 'lucide-react';
import { useTheme } from '../context/ThemeContext';

export function MetricsCharts({ performanceHistory = [] }) {
  const { resolvedTheme } = useTheme();
  const isDark = resolvedTheme === 'dark';

  const gridColor = isDark ? '#1e2d4a' : '#e2e8f0';
  const axisColor = isDark ? '#94a3b8' : '#475569';
  const strokeColor = isDark ? '#22d3ee' : '#0284c7';
  const fillStart = isDark ? '#22d3ee' : '#0284c7';

  const formattedData = performanceHistory.map((d) => ({
    ...d,
    kb_size: Number(((d.byte_size || 0) / 1024).toFixed(2)),
  }));

  const CustomTooltip = ({ active, payload }) => {
    if (active && payload && payload.length) {
      return (
        <div className="fs-card p-3 rounded-xl text-xs font-mono shadow-lg">
          <p className="text-sky-600 dark:text-cyan-300 font-bold">
            Frame #{payload[0].payload.frame_id}
          </p>
          <p className="fs-text-muted">Time: {payload[0].payload.timestamp}</p>
          <p className="text-emerald-600 dark:text-emerald-400 font-semibold mt-0.5">
            Payload: {payload[0].value} KB ({(payload[0].payload.byte_size || 0).toLocaleString()} bytes)
          </p>
        </div>
      );
    }
    return null;
  };

  return (
    <div className="fs-card rounded-2xl overflow-hidden p-5 flex flex-col h-full">
      <div className="flex items-center justify-between pb-3 border-b fs-divider mb-4">
        <div className="flex items-center gap-2">
          <BarChart3 className="w-4 h-4 text-sky-600 dark:text-cyan-400" />
          <h3 className="text-xs font-semibold font-mono tracking-wide uppercase">
            Frame Ingestion & Cryptographic Throughput
          </h3>
        </div>
        <div className="flex items-center gap-2 text-[11px] font-mono fs-text-muted">
          <span className="w-2 h-2 rounded-full bg-sky-500 dark:bg-cyan-400" />
          <span>JPEG Size (KB)</span>
        </div>
      </div>

      <div className="flex-1 w-full min-h-[190px] flex items-center justify-center">
        {formattedData.length === 0 ? (
          <div className="text-center space-y-1.5 py-6">
            <BarChart3 className="w-7 h-7 mx-auto opacity-30" />
            <div className="text-xs font-mono fs-text-muted">
              Waiting for live captured or extracted frames to plot ingestion timeline...
            </div>
          </div>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={formattedData} margin={{ top: 8, right: 12, left: -16, bottom: 0 }}>
              <defs>
                <linearGradient id="fsChartFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor={fillStart} stopOpacity={isDark ? 0.35 : 0.25} />
                  <stop offset="95%" stopColor={fillStart} stopOpacity={0.0} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke={gridColor} vertical={false} />
              <XAxis
                dataKey="timestamp"
                stroke={axisColor}
                fontSize={10}
                tickLine={false}
                axisLine={{ stroke: gridColor }}
                fontFamily="JetBrains Mono"
              />
              <YAxis
                stroke={axisColor}
                fontSize={10}
                tickLine={false}
                axisLine={false}
                domain={['auto', 'auto']}
                unit=" KB"
                fontFamily="JetBrains Mono"
              />
              <Tooltip content={<CustomTooltip />} />
              <Area
                type="monotone"
                dataKey="kb_size"
                stroke={strokeColor}
                strokeWidth={2.2}
                fillOpacity={1}
                fill="url(#fsChartFill)"
                isAnimationActive={true}
                animationDuration={350}
              />
            </AreaChart>
          </ResponsiveContainer>
        )}
      </div>
    </div>
  );
}
