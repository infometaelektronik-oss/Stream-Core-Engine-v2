import React, { useMemo, useState } from "react";
import { Activity, ChevronRight, Layers, ShieldAlert, Clock } from "lucide-react";

type SparkColor = "blue" | "violet" | "amber" | "emerald";

const SPARK_PALETTE: Record<SparkColor, { stroke: string; fillTop: string; dot: string }> = {
  blue: { stroke: "#38bdf8", fillTop: "rgba(56, 189, 248, 0.34)", dot: "#60a5fa" },
  violet: { stroke: "#a855f7", fillTop: "rgba(168, 85, 247, 0.34)", dot: "#c084fc" },
  amber: { stroke: "#f59e0b", fillTop: "rgba(245, 158, 11, 0.32)", dot: "#fbbf24" },
  emerald: { stroke: "#10b981", fillTop: "rgba(16, 185, 129, 0.32)", dot: "#34d399" },
};

function buildSmoothPath(points: Array<{ x: number; y: number }>): string {
  if (points.length === 0) return "";
  if (points.length === 1) return `M ${points[0].x} ${points[0].y}`;
  let d = `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i];
    const p1 = points[i + 1];
    const midX = (p0.x + p1.x) / 2;
    d += ` C ${midX.toFixed(2)} ${p0.y.toFixed(2)}, ${midX.toFixed(2)} ${p1.y.toFixed(2)}, ${p1.x.toFixed(2)} ${p1.y.toFixed(2)}`;
  }
  return d;
}

export function SparklineSvg({
  values,
  color,
  idSuffix,
}: {
  values: number[];
  color: SparkColor;
  idSuffix: string;
}) {
  const palette = SPARK_PALETTE[color];
  const width = 140;
  const height = 40;
  const padY = 5;

  const series = values.length >= 2 ? values : values.length === 1 ? [values[0], values[0]] : [0, 0];
  const min = Math.min(...series);
  const max = Math.max(...series);
  const span = max - min;

  const pts = series.map((v, idx) => {
    const x = (idx / Math.max(1, series.length - 1)) * width;
    const norm = span === 0 ? 0.45 : (v - min) / span;
    const y = height - padY - norm * (height - padY * 2);
    return { x, y };
  });

  const linePath = buildSmoothPath(pts);
  const areaPath = `${linePath} L ${width} ${height} L 0 ${height} Z`;
  const last = pts[pts.length - 1];
  const gradId = `spark-${idSuffix}`;

  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-10 overflow-visible" preserveAspectRatio="none">
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={palette.fillTop} />
          <stop offset="100%" stopColor="rgba(0, 0, 0, 0)" />
        </linearGradient>
      </defs>
      <path d={areaPath} fill={`url(#${gradId})`} />
      <path d={linePath} fill="none" stroke={palette.stroke} strokeWidth="2" strokeLinecap="round" />
      <circle cx={last.x} cy={last.y} r="3" fill={palette.dot} />
    </svg>
  );
}

export interface EngineMetricPoint {
  requests?: number;
  success?: number;
  failed?: number;
  banned?: number;
  timeouts?: number;
  avg_ms?: number;
  found?: number;
  kind?: string;
  ts?: string;
}

type TelemetryMode = "success" | "found" | "avg_ms";

export function TelemetryAreaChart({ metrics }: { metrics: EngineMetricPoint[] }) {
  const [mode, setMode] = useState<TelemetryMode>("success");
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const ordered = useMemo(() => [...(metrics || [])].reverse(), [metrics]);

  const width = 680;
  const height = 228;
  const padL = 44;
  const padR = 16;
  const padT = 18;
  const padB = 28;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const getValue = (m: EngineMetricPoint) => {
    if (mode === "found") return Number(m.found || 0);
    if (mode === "avg_ms") return Number(m.avg_ms || 0);
    return Number(m.success || 0);
  };

  const values = ordered.map(getValue);
  const maxVal = Math.max(10, ...values);
  const yTicks = [0, Math.round(maxVal * 0.33), Math.round(maxVal * 0.66), maxVal];

  const points = ordered.map((m, idx) => {
    const x = ordered.length === 1 ? padL + plotW / 2 : padL + (idx / Math.max(1, ordered.length - 1)) * plotW;
    const val = getValue(m);
    const y = padT + plotH - (val / Math.max(1, maxVal)) * plotH;
    return { x, y, val, m };
  });

  const activeIdx = hoverIdx !== null && points[hoverIdx] ? hoverIdx : points.length > 0 ? points.length - 1 : null;
  const activePoint = activeIdx !== null ? points[activeIdx] : null;

  const linePath = buildSmoothPath(points);
  const areaPath =
    points.length >= 2
      ? `${linePath} L ${points[points.length - 1].x.toFixed(2)} ${(padT + plotH).toFixed(2)} L ${points[0].x.toFixed(2)} ${(padT + plotH).toFixed(2)} Z`
      : "";

  const modeMeta: Record<TelemetryMode, { label: string; unit: string; stroke: string }> = {
    success: { label: "Başarılı Akış", unit: "başarılı", stroke: "#60a5fa" },
    found: { label: "Yeni Kayıt", unit: "keşif", stroke: "#a855f7" },
    avg_ms: { label: "Ortalama Yanıt", unit: "ms", stroke: "#34d399" },
  };

  return (
    <section className="glass-panel rounded-2xl p-6 flex flex-col justify-between">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div>
          <h2 className="text-sm font-bold text-white flex items-center gap-2">
            <Activity className="w-4 h-4 text-blue-400" />
            <span>Motor Telemetrisi &amp; Tarama Akışı</span>
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Son {ordered.length} doğrulama ve kazıma turunun gerçek zamanlı performansı
          </p>
        </div>

        <div className="inline-flex rounded-xl bg-black/60 p-0.5 border border-white/12 text-xs">
          {(
            [
              ["success", "Başarılı"],
              ["found", "Yeni Kayıt"],
              ["avg_ms", "Yanıt (ms)"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setMode(key)}
              className={`px-3 py-1.5 rounded-lg font-medium transition-all whitespace-nowrap ${
                mode === key
                  ? "bg-gradient-to-r from-blue-600/80 to-violet-600/80 text-white shadow-sm"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {ordered.length === 0 ? (
        <div className="h-56 rounded-xl border border-white/12 bg-black/55 backdrop-blur-md flex flex-col items-center justify-center text-center px-4">
          <Activity className="w-7 h-7 text-indigo-400/70 mb-2" />
          <p className="text-xs font-semibold text-slate-200">Henüz telemetri turu kaydedilmedi</p>
          <p className="text-[11px] text-slate-400 mt-1 max-w-sm">
            Otonom işçi veya sağlık taraması bir tur tamamladığında gerçek zamanlı grafik burada görünür.
          </p>
        </div>
      ) : (
        <div className="relative">
          <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-56 overflow-visible select-none">
            <defs>
              <linearGradient id="telemetryAreaGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={modeMeta[mode].stroke} stopOpacity="0.38" />
                <stop offset="65%" stopColor="#6366f1" stopOpacity="0.12" />
                <stop offset="100%" stopColor="#000000" stopOpacity="0" />
              </linearGradient>
              <linearGradient id="telemetryLineGrad" x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stopColor="#3b82f6" />
                <stop offset="55%" stopColor="#6366f1" />
                <stop offset="100%" stopColor="#a855f7" />
              </linearGradient>
            </defs>

            {yTicks.map((tick, i) => {
              const y = padT + plotH - (tick / Math.max(1, maxVal)) * plotH;
              return (
                <g key={i}>
                  <line
                    x1={padL}
                    x2={width - padR}
                    y1={y}
                    y2={y}
                    stroke="rgba(148, 163, 184, 0.1)"
                    strokeDasharray="3 4"
                  />
                  <text
                    x={padL - 8}
                    y={y + 3}
                    textAnchor="end"
                    className="fill-slate-500 text-[10px] font-mono tabular-nums"
                  >
                    {tick.toLocaleString("tr-TR")}
                  </text>
                </g>
              );
            })}

            {areaPath && <path d={areaPath} fill="url(#telemetryAreaGrad)" />}
            {points.length >= 2 && (
              <path
                d={linePath}
                fill="none"
                stroke="url(#telemetryLineGrad)"
                strokeWidth="2.5"
                strokeLinecap="round"
              />
            )}

            {activePoint && (
              <line
                x1={activePoint.x}
                x2={activePoint.x}
                y1={padT}
                y2={padT + plotH}
                stroke="rgba(129, 140, 248, 0.38)"
                strokeDasharray="3 3"
              />
            )}

            {points.map((pt, idx) => {
              const isSelected = idx === activeIdx;
              const tsLabel = pt.m.ts
                ? new Date(pt.m.ts).toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit" })
                : `#${idx + 1}`;
              const showLabel =
                points.length <= 7 ||
                idx === 0 ||
                idx === points.length - 1 ||
                idx % Math.ceil(points.length / 6) === 0;

              return (
                <g key={idx}>
                  {showLabel && (
                    <text
                      x={pt.x}
                      y={height - 6}
                      textAnchor="middle"
                      className="fill-slate-500 text-[10px] font-mono"
                    >
                      {tsLabel}
                    </text>
                  )}
                  <circle
                    cx={pt.x}
                    cy={pt.y}
                    r={isSelected ? 5.5 : 3.2}
                    fill={isSelected ? "#e0e7ff" : "#60a5fa"}
                    stroke={isSelected ? "#6366f1" : "#09090b"}
                    strokeWidth={isSelected ? 2.5 : 1.5}
                    className="cursor-pointer transition-all"
                    onMouseEnter={() => setHoverIdx(idx)}
                  />
                  <rect
                    x={pt.x - Math.max(12, plotW / Math.max(2, points.length) / 2)}
                    y={padT}
                    width={Math.max(24, plotW / Math.max(2, points.length))}
                    height={plotH}
                    fill="transparent"
                    className="cursor-pointer"
                    onMouseEnter={() => setHoverIdx(idx)}
                  />
                </g>
              );
            })}
          </svg>

          {activePoint && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/12 bg-black/60 backdrop-blur-md px-3.5 py-2 text-xs font-mono">
              <div className="flex items-center gap-2 text-slate-300">
                <span className="w-2 h-2 rounded-full bg-blue-400" />
                <span className="text-slate-400">Tur:</span>
                <span className="text-white font-semibold">
                  {activePoint.m.ts
                    ? new Date(activePoint.m.ts).toLocaleTimeString("tr-TR")
                    : "Güncel"}
                </span>
                {activePoint.m.kind && (
                  <span className="px-2 py-0.5 rounded bg-indigo-500/15 text-indigo-300 border border-indigo-400/25 text-[10px]">
                    {activePoint.m.kind}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-4 tabular-nums">
                <span className="text-blue-300">
                  İstek: <strong>{Number(activePoint.m.requests || 0).toLocaleString("tr-TR")}</strong>
                </span>
                <span className="text-emerald-300">
                  Başarılı: <strong>{Number(activePoint.m.success || 0).toLocaleString("tr-TR")}</strong>
                </span>
                <span className="text-violet-300">
                  Yeni: <strong>{Number(activePoint.m.found || 0).toLocaleString("tr-TR")}</strong>
                </span>
                <span className="text-amber-300">
                  Yanıt: <strong>{Number(activePoint.m.avg_ms || 0)} ms</strong>
                </span>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

export function PoolStatusDonut({
  total,
  active,
  pending,
  quarantined,
  dead,
  onSelectStatus,
}: {
  total: number;
  active: number;
  pending: number;
  quarantined: number;
  dead: number;
  onSelectStatus: (status: "active" | "pending" | "quarantined" | "dead") => void;
}) {
  const [hoveredKey, setHoveredKey] = useState<"active" | "pending" | "quarantined" | "dead" | null>(null);

  const safeTotal = Math.max(1, total || active + pending + quarantined + dead);
  const slices: Array<{
    key: "active" | "pending" | "quarantined" | "dead";
    label: string;
    value: number;
    color: string;
    dotClass: string;
    hint: string;
  }> = [
    {
      key: "active",
      label: "Aktif Yayınlar",
      value: active,
      color: "#3b82f6",
      dotClass: "bg-blue-500",
      hint: "Canlı & oynatılabilir",
    },
    {
      key: "pending",
      label: "Bekleyen (Test Sırası)",
      value: pending,
      color: "#8b5cf6",
      dotClass: "bg-violet-500",
      hint: "Yeni keşif / prob bekliyor",
    },
    {
      key: "quarantined",
      label: "Karantina",
      value: quarantined,
      color: "#f59e0b",
      dotClass: "bg-amber-500",
      hint: "Geçici arıza / onarım",
    },
    {
      key: "dead",
      label: "Ölü / Pasif",
      value: dead,
      color: "#64748b",
      dotClass: "bg-slate-500",
      hint: "Kapanmış veya pasif",
    },
  ];

  const radius = 58;
  const circumference = 2 * Math.PI * radius;
  let runningOffset = 0;

  const focusSlice =
    slices.find((s) => s.key === hoveredKey) ||
    slices[0];
  const focusPct = Math.round((focusSlice.value / safeTotal) * 100);

  return (
    <section className="glass-panel rounded-2xl p-6 flex flex-col justify-between min-w-0 overflow-hidden">
      <div className="flex items-center justify-between gap-2 mb-3">
        <div>
          <h2 className="text-sm font-bold text-white flex items-center gap-2">
            <Layers className="w-4 h-4 text-violet-400" />
            <span>Havuz Durum Dağılımı</span>
          </h2>
          <p className="text-xs text-slate-400 mt-0.5 tabular-nums">
            Toplam {total.toLocaleString("tr-TR")} kaydın tam dökümü
          </p>
        </div>
      </div>

      <div className="flex flex-col sm:flex-row lg:flex-col 2xl:flex-row items-center gap-5 my-2 min-w-0">
        {/* Donut SVG */}
        <div className="relative w-32 h-32 shrink-0 flex items-center justify-center">
          <svg viewBox="0 0 150 150" className="w-full h-full -rotate-90">
            <circle
              cx="75"
              cy="75"
              r={radius}
              fill="none"
              stroke="rgba(148, 163, 184, 0.1)"
              strokeWidth="16"
            />
            {slices.map((slice) => {
              const frac = slice.value / safeTotal;
              const len = Math.max(0, frac * circumference);
              const dashArray = `${len} ${circumference}`;
              const dashOffset = -runningOffset;
              runningOffset += len;
              if (slice.value <= 0) return null;
              const isFocused = hoveredKey === slice.key;
              return (
                <circle
                  key={slice.key}
                  cx="75"
                  cy="75"
                  r={radius}
                  fill="none"
                  stroke={slice.color}
                  strokeWidth={isFocused ? 19 : 16}
                  strokeDasharray={dashArray}
                  strokeDashoffset={dashOffset}
                  strokeLinecap="butt"
                  className="cursor-pointer transition-all duration-200"
                  onMouseEnter={() => setHoveredKey(slice.key)}
                  onMouseLeave={() => setHoveredKey(null)}
                  onClick={() => onSelectStatus(slice.key)}
                />
              );
            })}
          </svg>
          <div className="absolute inset-0 flex flex-col items-center justify-center text-center pointer-events-none">
            <span className="text-2xl font-black text-white font-mono tabular-nums leading-none">
              %{focusPct}
            </span>
            <span className="text-[10px] text-slate-400 font-medium mt-1 max-w-[82px] truncate">
              {focusSlice.key === "active" ? "Aktif" : focusSlice.key === "pending" ? "Bekleyen" : focusSlice.key === "quarantined" ? "Karantina" : "Ölü/Pasif"}
            </span>
          </div>
        </div>

        {/* Clickable Legend */}
        <div className="flex-1 min-w-0 w-full space-y-2">
          {slices.map((slice) => {
            const pct = Math.round((slice.value / safeTotal) * 100);
            return (
              <button
                key={slice.key}
                type="button"
                onMouseEnter={() => setHoveredKey(slice.key)}
                onMouseLeave={() => setHoveredKey(null)}
                onClick={() => onSelectStatus(slice.key)}
                className="w-full flex items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-left hover:bg-indigo-500/10 border border-transparent hover:border-indigo-400/20 transition-all group"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${slice.dotClass}`} />
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-200 truncate">{slice.label}</div>
                    <div className="text-[10px] text-slate-500 truncate">{slice.hint}</div>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0 font-mono tabular-nums">
                  <span className="text-xs font-bold text-white">
                    {slice.value.toLocaleString("tr-TR")}
                  </span>
                  <span className="text-[11px] text-slate-400">({pct}%)</span>
                  <ChevronRight className="w-3 h-3 text-slate-500 group-hover:text-indigo-300 transition-colors" />
                </div>
              </button>
            );
          })}
        </div>
      </div>

      <div className="mt-3 pt-3 border-t border-white/10 flex items-start gap-2 text-[11px] text-slate-400 leading-relaxed">
        {pending > 0 ? (
          <>
            <Clock className="w-3.5 h-3.5 text-violet-400 shrink-0 mt-0.5" />
            <span>
              <strong className="text-violet-300 tabular-nums">{pending.toLocaleString("tr-TR")}</strong> kayıt yeni keşif olarak{" "}
              <span className="text-slate-200 font-medium">Bekleyen</span> havuzunda; işçi doğruladıkça{" "}
              <span className="text-blue-300 font-medium">Aktif</span> listeye geçer. Satıra tıklayarak inceleyin.
            </span>
          </>
        ) : (
          <>
            <ShieldAlert className="w-3.5 h-3.5 text-indigo-400 shrink-0 mt-0.5" />
            <span>
              Tüm havuz kategorilerine tıklayarak doğrudan ilgili filtrelenmiş yayın listesini açabilirsiniz.
            </span>
          </>
        )}
      </div>
    </section>
  );
}
