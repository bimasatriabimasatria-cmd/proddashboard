import React, { useState, useEffect, useMemo, useCallback } from "react";
import {
  fetchProductionLines,
  updateProductionLine,
  subscribeProductionLines,
  fetchMoHistory,
  recordMoHistory,
} from "../lib/productionApi";
import {
  Activity,
  CheckCircle2,
  Clock,
  Download,
  Edit3,
  Factory,
  Gauge,
  RefreshCw,
  Search,
  TrendingDown,
  TrendingUp,
  X,
  Info,
  Lock,
  LogOut,
  Plus,
  CheckSquare,
  History,
  LayoutGrid,
  Table2,
  ShieldAlert,
  Sun,
  Moon,
  Wrench,
  Copy,
} from "lucide-react";

// ============================================================================
// KONSTANTA & UTILITAS KONVERSI
// ============================================================================
const INCH_TO_METER = 0.0254;
const DEFAULT_TARGET_METERS = 7360;
const SPEED_OPTIONS = [54, 42]; // inch / menit
const STATUS_OPTIONS = ["RUNNING", "STANDBY", "PAUSED", "MAINTENANCE", "COMPLETED"];
const MACHINES = ["M1", "M2", "M3", "M4", "M5"];
const LIVE_TICK_MS = 60_000;
const THEME_STORAGE_KEY = "composite_core_theme";

const RUNDOWN_STEPS = [
  { label: "Sampel", minutes: 30 },
  { label: "Pretelin mesin", minutes: 30 },
  { label: "Tooling pasang die", minutes: 60 },
  { label: "Setup", minutes: 180 },
  { label: "QC cek", minutes: 60 },
  { label: "Manasin mesin", minutes: 60 },
  { label: "Startup dan selesai", minutes: 90 },
  { label: "5S", minutes: 30 },
];

function formatSupabaseError(err) {
  if (!err) return "Error tidak diketahui";
  const parts = [err.message, err.details, err.hint, err.code].filter(Boolean);
  return parts.length > 0 ? parts.join(" — ") : JSON.stringify(err);
}

function hasActiveMo(line) {
  return line.status === "RUNNING" && Boolean(String(line.moNumber || "").trim());
}

function getWinderCode(machineNo, lineNo) {
  const m = Number(machineNo);
  const l = Number(lineNo);
  if (!Number.isFinite(m) || m < 1 || m > 5) return "W1";
  const base = (m - 1) * 2;
  return l === 1 ? `W${base + 1}` : `W${base + 2}`;
}

function normalizeWinderId(rawWinderId, machineNo, lineNo) {
  const fallback = getWinderCode(machineNo, lineNo);
  if (!rawWinderId) return fallback;
  const match = String(rawWinderId).trim().toUpperCase().match(/^W(10|[1-9])\b/);
  return match ? `W${match[1]}` : fallback;
}

function normalizeMo(value) {
  return String(value || "")
    .trim()
    .toLowerCase();
}

function findDuplicateMoError({
  moNumber,
  currentLineId,
  lines,
  moHistory,
}) {
  const targetNorm = normalizeMo(moNumber);
  if (!targetNorm) return "";

  const activeConflict = lines.find(
    (l) =>
      l.id !== currentLineId &&
      l.status === "RUNNING" &&
      normalizeMo(l.moNumber) === targetNorm
  );
  if (activeConflict) {
    return `MO "${moNumber.trim()}" sudah membakar slot di ${activeConflict.id}.`;
  }

  const historyConflict = moHistory.find(
    (h) => normalizeMo(h.mo_number) === targetNorm
  );
  if (historyConflict) {
    return `MO "${moNumber.trim()}" sudah tamat & terkunci di arsip (${historyConflict.unit_label}).`;
  }

  return "";
}

function inchPerMinToMeterPerMin(inchPerMin) {
  return inchPerMin * INCH_TO_METER;
}

function meterPerMinToInchPerMin(meterPerMin) {
  return meterPerMin / INCH_TO_METER;
}

function toDatetimeLocalValue(dateInput) {
  if (!dateInput) return "";
  const d = new Date(dateInput);
  if (Number.isNaN(d.getTime())) return "";
  const parts = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(d);
  return parts.replace(" ", "T");
}

function formatDateTimeId(dateInput) {
  if (!dateInput) return "-";
  const d = new Date(dateInput);
  if (Number.isNaN(d.getTime())) return "-";
  return new Intl.DateTimeFormat("id-ID", {
    timeZone: "Asia/Jakarta",
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(d);
}

function formatHmWib(dateInput) {
  if (!dateInput) return "--:--";
  const d = new Date(dateInput);
  if (Number.isNaN(d.getTime())) return "--:--";
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Jakarta",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(d);
}

function formatCsvDateTimeWib(dateInput) {
  if (!dateInput) return "-";
  const d = new Date(dateInput);
  if (Number.isNaN(d.getTime())) return "-";
  const parts = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(d);
  return `"${parts} WIB"`;
}

function formatEtaDeltaHours(deltaHours) {
  if (!Number.isFinite(deltaHours)) return null;
  const absHours = Math.abs(deltaHours);
  const totalMinutes = Math.round(absHours * 60);
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  const clock = h > 0 ? `${h}j ${m}m` : `${m}m`;

  if (totalMinutes <= 5) {
    return { label: "ON-TIME", tone: "ok" };
  }
  if (deltaHours > 0) {
    return { label: `+${clock} TELAT`, tone: "late" };
  }
  return { label: `-${clock} CEPAT`, tone: "early" };
}

function buildRundownSchedule(baseMs) {
  let cursor = baseMs;
  const items = RUNDOWN_STEPS.map((step) => {
    const startMs = cursor;
    const endMs = cursor + step.minutes * 60 * 1000;
    cursor = endMs;
    return {
      ...step,
      startMs,
      endMs,
      rangeLabel: `${formatHmWib(startMs)} - ${formatHmWib(endMs)}`,
    };
  });
  return {
    completeMs: baseMs,
    nextStartMs: cursor,
    items,
  };
}

// ============================================================================
// MAPPER SUPABASE <-> STATE UI
// ============================================================================
function mapDbRowToUiLine(row) {
  const lineNo = Number(row.line_no ?? 1);
  const rawMachine = String(row.machine_no ?? "").replace(/^M/i, "");
  const machineNum = Number(rawMachine) || 1;
  const machine = `M${machineNum}`;
  const isSharedWinder = lineNo === 2 || lineNo === 3;
  const rawStatus = String(row.status || "STANDBY").toUpperCase();
  const status = STATUS_OPTIONS.includes(rawStatus) ? rawStatus : "STANDBY";
  const moNumber = row.mo_number || "";
  const active = status === "RUNNING" && Boolean(moNumber.trim());

  return {
    id: row.line_code,
    machine,
    line: lineNo,
    winderId: normalizeWinderId(row.winder_id, machineNum, lineNo),
    isSharedWinder,
    moNumber,
    status,
    speedSetInch: active ? Number(row.set_speed_ipm ?? 54) : null,
    startTime: active ? row.started_at || null : null,
    checkTime: active ? row.last_checked_at || null : null,
    currentMeter: active ? Number(row.current_meter ?? 0) : 0,
    targetMeter: Number(row.target_meter ?? DEFAULT_TARGET_METERS),
    extendEnabled: active ? Boolean(row.is_extended) : false,
    extendMeters: active ? Number(row.extend_meters ?? 0) : 0,
    notes: active ? row.extend_reason || row.notes || "" : "",
    updatedAt: row.updated_at || null,
  };
}

function mapUiLineToDbPayload(updated) {
  const rawStatus = String(updated.status || "RUNNING").toUpperCase();
  const status = STATUS_OPTIONS.includes(rawStatus) ? rawStatus : "RUNNING";
  const machineNum = Number(String(updated.machine || "M1").replace(/^M/i, "")) || 1;

  return {
    mo_number: updated.moNumber ? updated.moNumber.trim() : null,
    winder_id: normalizeWinderId(updated.winderId, machineNum, updated.line),
    status,
    set_speed_ipm: updated.speedSetInch ? Number(updated.speedSetInch) : 54,
    started_at: updated.startTime || new Date().toISOString(),
    last_checked_at: updated.checkTime || new Date().toISOString(),
    current_meter: Number(updated.currentMeter ?? 0),
    target_meter: Number(updated.targetMeter ?? DEFAULT_TARGET_METERS),
    is_extended: Boolean(updated.extendEnabled),
    extend_meters: updated.extendEnabled ? Number(updated.extendMeters || 0) : 0,
    extend_reason: updated.notes || null,
  };
}

function createSeedData() {
  const rows = [];

  MACHINES.forEach((machine, mIdx) => {
    const machineNum = mIdx + 1;
    for (let line = 1; line <= 3; line += 1) {
      const isSharedWinder = line === 2 || line === 3;
      rows.push({
        id: `${machine}-L${line}`,
        machine,
        line,
        winderId: getWinderCode(machineNum, line),
        isSharedWinder,
        moNumber: "",
        status: "STANDBY",
        speedSetInch: null,
        startTime: null,
        checkTime: null,
        currentMeter: 0,
        targetMeter: DEFAULT_TARGET_METERS,
        extendEnabled: false,
        extendMeters: 0,
        notes: "",
        updatedAt: null,
      });
    }
  });

  return rows;
}

// ============================================================================
// PERHITUNGAN METRIK PRODUKSI PER LINE
// ============================================================================
function computeLineMetrics(line, nowMs = Date.now()) {
  const active = hasActiveMo(line);
  const finalTargetMeter =
    Number(line.targetMeter || DEFAULT_TARGET_METERS) +
    (line.extendEnabled ? Number(line.extendMeters || 0) : 0);
  const remainingMeter = Math.max(0, finalTargetMeter - Number(line.currentMeter || 0));
  const progressPct =
    finalTargetMeter > 0
      ? Math.min(100, (Number(line.currentMeter || 0) / finalTargetMeter) * 100)
      : 0;

  if (!active || !line.startTime || !line.checkTime || !line.speedSetInch) {
    return {
      elapsedHours: 0,
      speedSetMpm: null,
      expectedMeterAtCheck: 0,
      liveMeterEstimate: null,
      actualMpm: null,
      actualIpm: null,
      variancePct: 0,
      finalTargetMeter,
      remainingMeter,
      progressPct,
      etaActualMs: null,
      etaSetMs: null,
      etaDeltaHours: null,
      diagnosticType: line.status,
      diagnosticLabel:
        line.status === "COMPLETED"
          ? "LOCKED / SELESAI"
          : line.status === "MAINTENANCE"
          ? "WRENCH TIME"
          : "COLD STANDBY",
      diagnosticSeverity: "neutral",
    };
  }

  const startMs = new Date(line.startTime).getTime();
  const checkMs = new Date(line.checkTime).getTime();
  const elapsedMinutes = Math.max(1, (checkMs - startMs) / (1000 * 60));

  const speedSetMpm = inchPerMinToMeterPerMin(line.speedSetInch);
  const expectedMeterAtCheck = speedSetMpm * elapsedMinutes;

  const actualMpm = line.currentMeter / elapsedMinutes;
  const actualIpm = meterPerMinToInchPerMin(actualMpm);

  const nowElapsedMinutes = Math.max(1, (nowMs - startMs) / (1000 * 60));
  const liveMeterEstimate = actualMpm * nowElapsedMinutes;

  const variancePct =
    expectedMeterAtCheck > 0
      ? ((line.currentMeter - expectedMeterAtCheck) / expectedMeterAtCheck) * 100
      : 0;

  const remainingMinutesActual =
    actualMpm > 0 ? remainingMeter / actualMpm : Infinity;
  const etaActualMs = Number.isFinite(remainingMinutesActual)
    ? checkMs + remainingMinutesActual * 60 * 1000
    : null;

  const remainingMinutesSet =
    speedSetMpm > 0 ? remainingMeter / speedSetMpm : Infinity;
  const etaSetMs = Number.isFinite(remainingMinutesSet)
    ? checkMs + remainingMinutesSet * 60 * 1000
    : null;

  const etaDeltaHours =
    etaActualMs && etaSetMs ? (etaActualMs - etaSetMs) / (1000 * 3600) : null;

  let diagnosticType = "NORMAL";
  let diagnosticLabel = "ON RAIL";
  let diagnosticSeverity = "ok";

  const absVar = Math.abs(variancePct);
  if (absVar >= 12) {
    if (variancePct > 0) {
      diagnosticType = "COUNTER_CALIBRATION";
      diagnosticLabel = "COUNTER OVER-HOT (+)";
      diagnosticSeverity = "alert";
    } else {
      diagnosticType = "SPEED_DRIFT";
      diagnosticLabel = "SLIP / DRIFT (-)";
      diagnosticSeverity = "alert";
    }
  } else if (absVar >= 5) {
    if (variancePct > 0) {
      diagnosticType = "COUNTER_WARN";
      diagnosticLabel = "WATCH COUNTER (+)";
      diagnosticSeverity = "warn";
    } else {
      diagnosticType = "SPEED_WARN";
      diagnosticLabel = "WATCH DRIFT (-)";
      diagnosticSeverity = "warn";
    }
  }

  return {
    elapsedHours: elapsedMinutes / 60,
    speedSetMpm,
    expectedMeterAtCheck,
    liveMeterEstimate,
    actualMpm,
    actualIpm,
    variancePct,
    finalTargetMeter,
    remainingMeter,
    progressPct,
    etaActualMs,
    etaSetMs,
    etaDeltaHours,
    diagnosticType,
    diagnosticLabel,
    diagnosticSeverity,
  };
}

// ============================================================================
// KOMPONEN GRAFIK SVG
// ============================================================================
function EtaComparisonChart({ rows, nowTick, isDark }) {
  const activeRows = rows.filter(
    (r) => hasActiveMo(r) && r.metrics.etaActualMs && r.metrics.etaSetMs
  );

  const chartData = activeRows.map((r) => ({
    id: r.id,
    moNumber: r.moNumber,
    actualHoursFromNow: Math.max(
      0,
      (r.metrics.etaActualMs - nowTick) / (1000 * 3600)
    ),
    setHoursFromNow: Math.max(0, (r.metrics.etaSetMs - nowTick) / (1000 * 3600)),
  }));

  const maxHours = Math.max(
    24,
    ...chartData.map((d) => Math.max(d.actualHoursFromNow, d.setHoursFromNow))
  );

  return (
    <div
      className={`border rounded-2xl p-5 shadow-sm ${
        isDark ? "bg-slate-900 border-slate-800" : "bg-white border-slate-200"
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
        <div>
          <h3
            className={`text-sm font-bold tracking-wide uppercase ${
              isDark ? "text-slate-100" : "text-slate-900"
            }`}
          >
            ETA Burn Radar (Jam dari Sekarang)
          </h3>
          <p className={`text-xs ${isDark ? "text-slate-400" : "text-slate-500"}`}>
            Aktual vs Setpoint — merah artinya nyeret jadwal
          </p>
        </div>
        <div className="flex items-center gap-4 text-xs">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-cyan-500" />
            ETA Aktual
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-slate-400" />
            ETA Set
          </span>
        </div>
      </div>

      {chartData.length === 0 ? (
        <div className="py-10 text-center text-xs text-slate-500 font-mono">
          NO ACTIVE MO ON RADAR
        </div>
      ) : (
        <div className="space-y-2.5 max-h-[340px] overflow-y-auto pr-1">
          {chartData.map((d) => {
            const actualPct = Math.min(100, (d.actualHoursFromNow / maxHours) * 100);
            const setPct = Math.min(100, (d.setHoursFromNow / maxHours) * 100);
            const isDelayed = d.actualHoursFromNow > d.setHoursFromNow + 1.5;

            return (
              <div key={d.id} className="text-xs">
                <div className="flex items-center justify-between mb-1">
                  <span className="font-mono font-semibold">
                    {d.id}
                    {d.moNumber ? (
                      <span className="ml-1.5 font-sans font-normal text-cyan-500">
                        {d.moNumber}
                      </span>
                    ) : null}
                  </span>
                  <span className="text-slate-400 font-mono">
                    <strong className={isDelayed ? "text-rose-500" : "text-cyan-500"}>
                      {d.actualHoursFromNow.toFixed(1)}h
                    </strong>{" "}
                    / {d.setHoursFromNow.toFixed(1)}h
                  </span>
                </div>
                <div
                  className={`relative h-3.5 rounded-full overflow-hidden ${
                    isDark ? "bg-slate-800" : "bg-slate-100"
                  }`}
                >
                  <div
                    className="absolute top-0 left-0 h-full bg-slate-500/40 rounded-full"
                    style={{ width: `${setPct}%` }}
                  />
                  <div
                    className={`relative h-full rounded-full transition-all ${
                      isDelayed ? "bg-rose-500" : "bg-cyan-500"
                    }`}
                    style={{ width: `${actualPct}%` }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function MachineVarianceChart({ rows, isDark }) {
  const stats = MACHINES.map((m) => {
    const mRows = rows.filter((r) => r.machine === m && hasActiveMo(r));
    const avgVar =
      mRows.length > 0
        ? mRows.reduce((acc, r) => acc + r.metrics.variancePct, 0) / mRows.length
        : 0;
    const minVar =
      mRows.length > 0
        ? Math.min(...mRows.map((r) => r.metrics.variancePct))
        : 0;
    const maxVar =
      mRows.length > 0
        ? Math.max(...mRows.map((r) => r.metrics.variancePct))
        : 0;
    return { machine: m, avgVar, minVar, maxVar, count: mRows.length };
  });

  const maxAbs = Math.max(
    15,
    ...stats.map((s) => Math.max(Math.abs(s.minVar), Math.abs(s.maxVar)))
  );

  return (
    <div
      className={`border rounded-2xl p-5 shadow-sm ${
        isDark ? "bg-slate-900 border-slate-800" : "bg-white border-slate-200"
      }`}
    >
      <div className="mb-4">
        <h3
          className={`text-sm font-bold tracking-wide uppercase ${
            isDark ? "text-slate-100" : "text-slate-900"
          }`}
        >
          Variance Pulse per Mesin (%)
        </h3>
        <p className={`text-xs ${isDark ? "text-slate-400" : "text-slate-500"}`}>
          Kiri = slip / drift (-), Kanan = over-counter (+)
        </p>
      </div>

      <div className="space-y-4">
        {stats.map((s) => {
          const halfWidth = 50;
          const avgOffset = (s.avgVar / maxAbs) * 45;
          const isPositive = s.avgVar >= 0;

          return (
            <div key={s.machine} className="space-y-1">
              <div className="flex items-center justify-between text-xs">
                <span className="font-mono font-bold">
                  {s.machine}{" "}
                  <span className="text-slate-500 font-normal">
                    ({s.count} live)
                  </span>
                </span>
                <span className="font-mono">
                  <strong
                    className={
                      Math.abs(s.avgVar) >= 10 ? "text-amber-500" : "text-emerald-500"
                    }
                  >
                    {s.avgVar >= 0 ? "+" : ""}
                    {s.avgVar.toFixed(1)}%
                  </strong>{" "}
                  <span className="text-slate-500">
                    [{s.minVar.toFixed(1)}..{s.maxVar >= 0 ? "+" : ""}
                    {s.maxVar.toFixed(1)}]
                  </span>
                </span>
              </div>

              <div
                className={`relative h-5 rounded-lg overflow-hidden border ${
                  isDark
                    ? "bg-slate-800 border-slate-700/80"
                    : "bg-slate-100 border-slate-200"
                }`}
              >
                <div
                  className="absolute top-0 bottom-0 w-px bg-slate-500 z-10"
                  style={{ left: `${halfWidth}%` }}
                />
                <div
                  className={`absolute top-1 bottom-1 rounded transition-all ${
                    isPositive ? "bg-amber-400/90" : "bg-cyan-400/90"
                  }`}
                  style={{
                    left: isPositive
                      ? `${halfWidth}%`
                      : `${Math.max(0, halfWidth + avgOffset)}%`,
                    width: `${Math.min(50, Math.abs(avgOffset))}%`,
                  }}
                />
              </div>
            </div>
          );
        })}
      </div>

      <div className="mt-4 pt-3 border-t border-slate-800/30 flex items-center justify-between text-[11px] font-mono text-slate-500">
        <span>← SLIP</span>
        <span>0% PAR</span>
        <span>OVER-RUN →</span>
      </div>
    </div>
  );
}

// ============================================================================
// RUNDOWN ESTIMASI NEXT START MESIN
// ============================================================================
function NextStartRundownSection({ lines, nowTick, isDark, onCopyText }) {
  const [sourceMode, setSourceMode] = useState("eta"); // "eta" | "custom"
  const [customCompletes, setCustomCompletes] = useState(() => ({
    M1: "2026-12-26T12:20",
    M2: "2026-12-26T09:25",
    M3: "2026-12-26T13:05",
    M4: "2026-12-26T16:00",
    M5: "2026-12-26T18:10",
  }));

  const cards = useMemo(() => {
    return MACHINES.map((machine, idx) => {
      const mLines = lines.filter((r) => r.machine === machine && hasActiveMo(r));
      const etaCandidates = mLines
        .map((r) => r.metrics.etaActualMs)
        .filter((v) => typeof v === "number" && Number.isFinite(v));
      const maxEtaMs = etaCandidates.length > 0 ? Math.max(...etaCandidates) : null;

      let baseMs = maxEtaMs || nowTick;
      let isFallback = !maxEtaMs;

      if (sourceMode === "custom") {
        const parsed = new Date(customCompletes[machine]).getTime();
        baseMs = Number.isNaN(parsed) ? nowTick : parsed;
        isFallback = false;
      }

      const schedule = buildRundownSchedule(baseMs);
      return {
        machine,
        orderNo: idx + 1,
        hasActiveEta: Boolean(maxEtaMs),
        isFallback,
        ...schedule,
      };
    });
  }, [lines, nowTick, sourceMode, customCompletes]);

  const handleCopyAll = () => {
    const text = cards
      .map((c) => {
        const header = `*MESIN ${c.machine.replace("M", "")} - job complete ${formatHmWib(c.completeMs)}*`;
        const steps = c.items.map((s) => `- ${s.rangeLabel} ${s.label}`).join("\n");
        return `${header}\n${steps}`;
      })
      .join("\n\n");
    onCopyText(text);
  };

  return (
    <section
      className={`border rounded-2xl shadow-sm overflow-hidden ${
        isDark ? "bg-slate-900/80 border-slate-800" : "bg-white border-slate-200"
      }`}
    >
      <div
        className={`p-4 sm:p-5 border-b flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 ${
          isDark ? "border-slate-800" : "border-slate-200"
        }`}
      >
        <div className="flex items-start gap-2.5">
          <div className="p-2 rounded-xl bg-amber-500/15 text-amber-400 border border-amber-500/30">
            <Wrench className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-black uppercase tracking-wide">
              Rundown Estimasi Next Start Mesin
            </h2>
            <p className={`text-xs ${isDark ? "text-slate-400" : "text-slate-500"}`}>
              Urutan baku 11 jam (Sampel 30m → Pretelin 30m → Tooling 60m → Setup 180m → QC 60m → Manasin 60m → Startup 90m → 5S 30m).
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            className={`inline-flex items-center p-1 rounded-xl border ${
              isDark ? "bg-slate-950 border-slate-800" : "bg-slate-100 border-slate-200"
            }`}
          >
            <button
              onClick={() => setSourceMode("eta")}
              className={`px-2.5 py-1 rounded-lg text-xs font-semibold ${
                sourceMode === "eta"
                  ? "bg-cyan-400 text-slate-950"
                  : isDark
                  ? "text-slate-400 hover:text-white"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              Dari ETA Live
            </button>
            <button
              onClick={() => setSourceMode("custom")}
              className={`px-2.5 py-1 rounded-lg text-xs font-semibold ${
                sourceMode === "custom"
                  ? "bg-cyan-400 text-slate-950"
                  : isDark
                  ? "text-slate-400 hover:text-white"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              Set Manual Job Complete
            </button>
          </div>

          <button
            onClick={handleCopyAll}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold bg-emerald-500/15 hover:bg-emerald-500 hover:text-slate-950 text-emerald-400 border border-emerald-500/30 transition"
          >
            <Copy className="w-3.5 h-3.5" />
            Salin Rundown WA
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 p-4 sm:p-5">
        {cards.map((card) => (
          <div
            key={card.machine}
            className={`rounded-2xl border p-4 space-y-3 ${
              isDark
                ? "bg-slate-950/75 border-slate-800"
                : "bg-slate-50 border-slate-200"
            }`}
          >
            <div className="flex items-start justify-between gap-2 pb-2.5 border-b border-slate-800/30">
              <div>
                <div className="font-mono text-sm font-black text-cyan-400">
                  MESIN {card.machine.replace("M", "")} — job complete{" "}
                  {formatHmWib(card.completeMs)}
                </div>
                <div className="text-[11px] font-mono text-slate-400 mt-0.5">
                  Next start: {formatDateTimeId(card.nextStartMs)}
                  {sourceMode === "eta" && card.isFallback ? " (fallback now)" : ""}
                </div>
              </div>
              <span className="px-2 py-0.5 text-[10px] font-mono font-bold rounded bg-amber-500/15 text-amber-400 border border-amber-500/30">
                11J
              </span>
            </div>

            {sourceMode === "custom" && (
              <div>
                <label className="block text-[10px] font-mono uppercase text-slate-400 mb-1">
                  Job Complete {card.machine}
                </label>
                <input
                  type="datetime-local"
                  value={customCompletes[card.machine] || ""}
                  onChange={(e) =>
                    setCustomCompletes((prev) => ({
                      ...prev,
                      [card.machine]: e.target.value,
                    }))
                  }
                  className={`w-full rounded-lg border px-2.5 py-1.5 text-xs font-mono ${
                    isDark
                      ? "bg-slate-900 border-slate-700 text-slate-100"
                      : "bg-white border-slate-300 text-slate-900"
                  }`}
                />
              </div>
            )}

            <ul className="space-y-1.5 text-xs font-mono">
              {card.items.map((step) => (
                <li
                  key={step.label}
                  className="flex items-center justify-between gap-2"
                >
                  <span className={isDark ? "text-slate-300" : "text-slate-700"}>
                    <span className="text-slate-500 mr-1">-</span>
                    {step.rangeLabel}
                  </span>
                  <span className="font-semibold text-right truncate">
                    {step.label}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
}

// ============================================================================
// MACHINE SCORECARD GRID (M1 - M5)
// ============================================================================
function MachineScorecardGrid({
  groupedMachines,
  canEdit,
  saving,
  isDark,
  onEdit,
  onCompleteMo,
  onOpenNewMo,
}) {
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 p-4 sm:p-5">
      {groupedMachines.map((group) => {
        const activeLines = group.lines.filter((l) => hasActiveMo(l));
        const activeCount = activeLines.length;
        const alertCount = group.lines.filter(
          (l) => l.metrics.diagnosticSeverity === "alert"
        ).length;
        const totalMeter = group.lines.reduce(
          (acc, l) => acc + Number(l.currentMeter || 0),
          0
        );
        const totalTarget = group.lines.reduce(
          (acc, l) => acc + Number(l.metrics.finalTargetMeter || 0),
          0
        );
        const avgProgress =
          totalTarget > 0 ? Math.min(100, (totalMeter / totalTarget) * 100) : 0;

        const rigAvgDelta =
          activeLines.length > 0
            ? activeLines.reduce(
                (acc, l) => acc + Number(l.metrics.etaDeltaHours || 0),
                0
              ) / activeLines.length
            : null;
        const rigDeltaInfo =
          rigAvgDelta !== null ? formatEtaDeltaHours(rigAvgDelta) : null;

        return (
          <div
            key={group.machine}
            className={`rounded-2xl border p-4 flex flex-col justify-between transition ${
              isDark ? "bg-slate-900/90" : "bg-white"
            } ${
              alertCount > 0
                ? "border-rose-500/70 shadow-rose-950/30 shadow-md"
                : activeCount > 0
                ? "border-cyan-500/40"
                : isDark
                ? "border-slate-800"
                : "border-slate-200"
            }`}
          >
            <div>
              <div
                className={`flex items-center justify-between gap-2 pb-3 border-b ${
                  isDark ? "border-slate-800" : "border-slate-200"
                }`}
              >
                <div className="flex items-center gap-2.5">
                  <div
                    className={`w-9 h-9 rounded-xl border flex items-center justify-center font-mono font-black text-sm text-cyan-400 ${
                      isDark
                        ? "bg-slate-800 border-slate-700"
                        : "bg-slate-900 border-slate-800"
                    }`}
                  >
                    {group.machine}
                  </div>
                  <div>
                    <div className="text-sm font-bold flex flex-wrap items-center gap-1.5">
                      <span>Rig {group.machine}</span>
                      {alertCount > 0 && (
                        <span className="px-1.5 py-0.5 text-[10px] font-mono font-bold rounded bg-rose-500/20 text-rose-400 border border-rose-500/40">
                          {alertCount} ALERT
                        </span>
                      )}
                      {rigDeltaInfo && (
                        <span
                          className={`px-1.5 py-0.5 text-[10px] font-mono font-bold rounded border ${
                            rigDeltaInfo.tone === "late"
                              ? "bg-rose-500/15 text-rose-400 border-rose-500/35"
                              : rigDeltaInfo.tone === "early"
                              ? "bg-emerald-500/15 text-emerald-400 border-emerald-500/35"
                              : "bg-slate-800 text-slate-300 border-slate-700"
                          }`}
                        >
                          AVG {rigDeltaInfo.label}
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] font-mono text-slate-400">
                      {activeCount}/3 LIVE • {totalMeter.toLocaleString("id-ID")} m
                    </div>
                  </div>
                </div>
                <div className="text-right font-mono">
                  <div className="text-xs font-bold">{avgProgress.toFixed(0)}%</div>
                  <div className="text-[10px] text-slate-500">LOAD</div>
                </div>
              </div>

              <div className="mt-3 space-y-2.5">
                {group.lines.map((row) => {
                  const active = hasActiveMo(row);
                  const m = row.metrics;
                  const statusLabel = row.status === "PAUSED" ? "STANDBY" : row.status;
                  const deltaInfo =
                    active && m.etaDeltaHours !== null
                      ? formatEtaDeltaHours(m.etaDeltaHours)
                      : null;

                  return (
                    <div
                      key={row.id}
                      className={`rounded-xl border p-3 space-y-2 ${
                        isDark
                          ? "bg-slate-950/70 border-slate-800/90"
                          : "bg-slate-50 border-slate-200"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span
                            className={`w-2 h-2 rounded-full shrink-0 ${
                              active ? "bg-emerald-400 animate-pulse" : "bg-slate-500"
                            }`}
                          />
                          <span className="font-mono font-bold text-xs">{row.id}</span>
                          <span
                            className={`px-1.5 py-0.5 text-[10px] font-mono rounded ${
                              isDark
                                ? "bg-slate-800 text-slate-300"
                                : "bg-slate-200 text-slate-700"
                            }`}
                          >
                            {row.winderId}
                            {row.isSharedWinder ? "·SH" : ""}
                          </span>
                          <span className="text-[11px] font-mono text-cyan-500 truncate">
                            {active ? row.moNumber : "IDLE"}
                          </span>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          {deltaInfo && (
                            <span
                              className={`text-[10px] font-mono font-bold px-1.5 py-0.5 rounded border ${
                                deltaInfo.tone === "late"
                                  ? "bg-rose-500/20 text-rose-400 border-rose-500/40"
                                  : deltaInfo.tone === "early"
                                  ? "bg-emerald-500/20 text-emerald-400 border-emerald-500/40"
                                  : "bg-slate-800 text-slate-300 border-slate-700"
                              }`}
                            >
                              {deltaInfo.label}
                            </span>
                          )}
                          <span
                            className={`text-[10px] font-mono font-bold px-2 py-0.5 rounded-full ${
                              m.diagnosticSeverity === "alert"
                                ? "bg-rose-500/20 text-rose-400"
                                : m.diagnosticSeverity === "warn"
                                ? "bg-amber-500/20 text-amber-400"
                                : active
                                ? "bg-emerald-500/20 text-emerald-400"
                                : isDark
                                ? "bg-slate-800 text-slate-400"
                                : "bg-slate-200 text-slate-600"
                            }`}
                          >
                            {active ? m.diagnosticLabel : statusLabel}
                          </span>
                        </div>
                      </div>

                      {active ? (
                        <>
                          <div className="grid grid-cols-3 gap-2 text-[11px] font-mono">
                            <div>
                              <div className="text-slate-500 text-[10px]">METER</div>
                              <div className="font-semibold">
                                {Number(row.currentMeter || 0).toLocaleString("id-ID")}m
                              </div>
                            </div>
                            <div>
                              <div className="text-slate-500 text-[10px]">LIVE/SET</div>
                              <div className="text-cyan-500 font-semibold">
                                {m.liveMeterEstimate !== null
                                  ? `${Math.round(m.liveMeterEstimate).toLocaleString("id-ID")}m`
                                  : "-"}
                              </div>
                            </div>
                            <div>
                              <div className="text-slate-500 text-[10px]">ETA</div>
                              <div className="font-semibold">
                                {m.etaActualMs ? formatDateTimeId(m.etaActualMs) : "-"}
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center justify-between text-[10px] font-mono text-slate-400">
                            <span>
                              {row.speedSetInch} in/m •{" "}
                              <strong
                                className={
                                  m.variancePct >= 0 ? "text-amber-500" : "text-cyan-500"
                                }
                              >
                                {m.variancePct >= 0 ? "+" : ""}
                                {m.variancePct.toFixed(1)}%
                              </strong>
                            </span>
                            <span>Start {formatDateTimeId(row.startTime)}</span>
                          </div>

                          <div
                            className={`w-full h-1.5 rounded-full overflow-hidden ${
                              isDark ? "bg-slate-800" : "bg-slate-200"
                            }`}
                          >
                            <div
                              className={`h-full rounded-full ${
                                m.diagnosticSeverity === "alert"
                                  ? "bg-rose-500"
                                  : "bg-cyan-500"
                              }`}
                              style={{ width: `${m.progressPct}%` }}
                            />
                          </div>
                        </>
                      ) : (
                        <div className="text-[11px] font-mono text-slate-500 flex items-center justify-between">
                          <span>Slot kosong — siap digas MO baru</span>
                          <span>Target {m.finalTargetMeter.toLocaleString("id-ID")}m</span>
                        </div>
                      )}

                      <div className="flex items-center justify-end gap-1.5 pt-1">
                        {canEdit ? (
                          active ? (
                            <>
                              <button
                                onClick={() => onEdit(row)}
                                disabled={saving}
                                className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold transition ${
                                  isDark
                                    ? "bg-slate-800 hover:bg-cyan-400 hover:text-slate-950 text-slate-200"
                                    : "bg-slate-200 hover:bg-cyan-500 hover:text-slate-950 text-slate-800"
                                }`}
                              >
                                <Edit3 className="w-3 h-3" />
                                Edit
                              </button>
                              <button
                                onClick={() => onCompleteMo(row)}
                                disabled={saving}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500 hover:text-slate-950 text-emerald-400 text-[11px] font-semibold transition"
                              >
                                <CheckSquare className="w-3 h-3" />
                                Selesai
                              </button>
                            </>
                          ) : (
                            <button
                              onClick={() => onOpenNewMo(row.id)}
                              disabled={saving}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-cyan-500/15 hover:bg-cyan-400 hover:text-slate-950 text-cyan-400 text-[11px] font-semibold transition"
                            >
                              <Plus className="w-3 h-3" />
                              + MO
                            </button>
                          )
                        ) : (
                          <span className="inline-flex items-center gap-1 text-[10px] font-mono text-slate-500">
                            <Lock className="w-3 h-3" />
                            READ-ONLY
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ============================================================================
// KOMPONEN MODAL KONFIRMASI SELESAI MO (SCROLLABLE)
// ============================================================================
function CompleteMoModal({ line, isSaving, isDark, onClose, onConfirm }) {
  const [form, setForm] = useState(() => ({
    totalMeter: line.currentMeter ?? 0,
    finishedAtLocal: toDatetimeLocalValue(new Date().toISOString()),
    notes: line.notes || "MO selesai",
  }));
  const [error, setError] = useState("");

  const handleSubmit = (e) => {
    e.preventDefault();
    const meter = Number(form.totalMeter);
    if (!Number.isFinite(meter) || meter < 0) {
      setError("Meter akhir tidak boleh negatif.");
      return;
    }
    const finMs = new Date(form.finishedAtLocal).getTime();
    if (Number.isNaN(finMs)) {
      setError("Waktu selesai tidak valid.");
      return;
    }
    if (line.startTime) {
      const startMs = new Date(line.startTime).getTime();
      if (!Number.isNaN(startMs) && finMs < startMs) {
        setError("Waktu selesai tidak boleh lebih awal dari waktu start.");
        return;
      }
    }

    onConfirm({
      line,
      totalMeter: meter,
      finishedAt: new Date(finMs).toISOString(),
      notes: form.notes.trim() || "MO selesai",
    });
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs overflow-y-auto flex items-start sm:items-center justify-center p-4">
      <div
        className={`border rounded-2xl w-full max-w-md max-h-[calc(100dvh-2rem)] flex flex-col shadow-2xl overflow-hidden ${
          isDark ? "bg-slate-900 border-slate-700 text-slate-100" : "bg-white border-slate-200 text-slate-900"
        }`}
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-800/30 shrink-0">
          <div>
            <h2 className="text-base font-bold font-mono">KONFIRMASI SELESAI MO</h2>
            <p className="text-xs text-slate-400 font-mono">
              {line.id} • {line.winderId} • {line.moNumber || "(tanpa MO)"}
            </p>
          </div>
          <button onClick={onClose} className="p-2 rounded-lg hover:bg-slate-800/20" aria-label="Tutup modal">
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4 overflow-y-auto min-h-0 flex-1">
          {error && (
            <div className="p-3 rounded-xl bg-rose-950/70 border border-rose-700 text-rose-200 text-xs">
              {error}
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold mb-1">Meter Akhir (m)</label>
            <input
              type="number"
              step="1"
              min="0"
              value={form.totalMeter}
              onChange={(e) => {
                setError("");
                setForm({ ...form, totalMeter: e.target.value });
              }}
              className={`w-full rounded-xl border px-3 py-2 text-sm font-mono ${
                isDark ? "border-slate-700 bg-slate-950" : "border-slate-300 bg-slate-50"
              }`}
              required
            />
          </div>

          <div>
            <label className="block text-xs font-semibold mb-1">Waktu Selesai (WIB)</label>
            <input
              type="datetime-local"
              value={form.finishedAtLocal}
              onChange={(e) => {
                setError("");
                setForm({ ...form, finishedAtLocal: e.target.value });
              }}
              className={`w-full rounded-xl border px-3 py-2 text-sm ${
                isDark ? "border-slate-700 bg-slate-950" : "border-slate-300 bg-slate-50"
              }`}
              required
            />
          </div>

          <div>
            <label className="block text-xs font-semibold mb-1">Keterangan / Catatan Arsip</label>
            <textarea
              rows={3}
              value={form.notes}
              onChange={(e) => setForm({ ...form, notes: e.target.value })}
              className={`w-full rounded-xl border px-3 py-2 text-sm ${
                isDark ? "border-slate-700 bg-slate-950" : "border-slate-300 bg-slate-50"
              }`}
            />
          </div>

          <div
            className={`flex items-center justify-end gap-2 pt-3 border-t sticky bottom-0 ${
              isDark ? "bg-slate-900 border-slate-800" : "bg-white border-slate-200"
            }`}
          >
            <button type="button" onClick={onClose} disabled={isSaving} className="px-4 py-2 rounded-xl text-sm font-medium hover:bg-slate-800/20">
              Batal
            </button>
            <button
              type="submit"
              disabled={isSaving}
              className="px-5 py-2 rounded-xl text-sm font-semibold bg-emerald-400 hover:bg-emerald-300 disabled:opacity-50 text-slate-950"
            >
              {isSaving ? "Mengarsipkan..." : "Arsipkan & Selesai"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ============================================================================
// KOMPONEN MODAL EDIT LINE (SCROLLABLE)
// ============================================================================
function EditLineModal({ line, lines, moHistory, isSaving, isDark, onClose, onSave }) {
  const [form, setForm] = useState(() => ({
    moNumber: line.moNumber || "",
    status: STATUS_OPTIONS.includes(line.status) ? line.status : "RUNNING",
    speedSetInch: line.speedSetInch || 54,
    startTimeLocal: toDatetimeLocalValue(line.startTime || new Date().toISOString()),
    checkTimeLocal: toDatetimeLocalValue(new Date().toISOString()),
    currentMeter: line.currentMeter || 0,
    targetMeter: line.targetMeter || DEFAULT_TARGET_METERS,
    extendEnabled: line.extendEnabled,
    extendMeters: line.extendMeters || 0,
    notes: line.notes || "",
  }));

  const [error, setError] = useState("");

  const handleSubmit = (e) => {
    e.preventDefault();
    const startMs = new Date(form.startTimeLocal).getTime();
    const checkMs = new Date(form.checkTimeLocal).getTime();
    const meter = Number(form.currentMeter);
    const target = Number(form.targetMeter);
    const extMeters = Number(form.extendMeters || 0);

    if (Number.isNaN(startMs) || Number.isNaN(checkMs)) {
      setError("Format waktu start atau waktu cek tidak valid.");
      return;
    }
    if (checkMs <= startMs) {
      setError("Waktu cek harus lebih besar dari waktu start.");
      return;
    }
    if (meter < 0 || target <= 0 || (form.extendEnabled && extMeters < 0)) {
      setError("Nilai meter tidak boleh negatif, dan target harus > 0.");
      return;
    }

    const moErr = findDuplicateMoError({
      moNumber: form.moNumber,
      currentLineId: line.id,
      lines,
      moHistory,
    });
    if (moErr) {
      setError(moErr);
      return;
    }

    onSave({
      ...line,
      moNumber: form.moNumber.trim(),
      status: form.status,
      speedSetInch: Number(form.speedSetInch),
      startTime: new Date(startMs).toISOString(),
      checkTime: new Date(checkMs).toISOString(),
      currentMeter: meter,
      targetMeter: target,
      extendEnabled: Boolean(form.extendEnabled),
      extendMeters: form.extendEnabled ? extMeters : 0,
      notes: form.notes.trim(),
    });
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs overflow-y-auto flex items-start sm:items-center justify-center p-4">
      <div
        className={`border rounded-2xl w-full max-w-xl max-h-[calc(100dvh-2rem)] flex flex-col shadow-2xl overflow-hidden ${
          isDark ? "bg-slate-900 border-slate-700 text-slate-100" : "bg-white border-slate-200 text-slate-900"
        }`}
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-800/30 shrink-0">
          <div>
            <h2 className="text-base font-bold font-mono">OVERRIDE TELEMETRY — {line.id}</h2>
            <p className="text-xs text-slate-400 font-mono">
              {line.machine} • WINDER {line.winderId}
            </p>
          </div>
          <button onClick={onClose} className="p-2 rounded-lg hover:bg-slate-800/20" aria-label="Tutup modal">
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4 overflow-y-auto min-h-0 flex-1">
          {error && (
            <div className="p-3 rounded-xl bg-rose-950/70 border border-rose-700 text-rose-200 text-xs">
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold mb-1">Nomor MO Aktif</label>
              <input
                type="text"
                value={form.moNumber}
                onChange={(e) => {
                  setError("");
                  setForm({ ...form, moNumber: e.target.value });
                }}
                className={`w-full rounded-xl border px-3 py-2 text-sm font-mono ${
                  isDark ? "border-slate-700 bg-slate-950" : "border-slate-300 bg-slate-50"
                }`}
              />
            </div>

            <div>
              <label className="block text-xs font-semibold mb-1">Status Line</label>
              <select
                value={form.status}
                onChange={(e) => setForm({ ...form, status: e.target.value })}
                className={`w-full rounded-xl border px-3 py-2 text-sm ${
                  isDark ? "border-slate-700 bg-slate-950" : "border-slate-300 bg-slate-50"
                }`}
              >
                <option value="RUNNING">RUNNING</option>
                <option value="STANDBY">STANDBY</option>
                <option value="PAUSED">PAUSED</option>
                <option value="MAINTENANCE">MAINTENANCE</option>
                <option value="COMPLETED">COMPLETED</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold mb-1">Speed Set (in/min)</label>
              <select
                value={form.speedSetInch}
                onChange={(e) => setForm({ ...form, speedSetInch: Number(e.target.value) })}
                className={`w-full rounded-xl border px-3 py-2 text-sm font-mono ${
                  isDark ? "border-slate-700 bg-slate-950" : "border-slate-300 bg-slate-50"
                }`}
              >
                {SPEED_OPTIONS.map((sp) => (
                  <option key={sp} value={sp}>
                    {sp} in/m ({inchPerMinToMeterPerMin(sp).toFixed(3)} m/m)
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold mb-1">Waktu Start</label>
              <input
                type="datetime-local"
                value={form.startTimeLocal}
                onChange={(e) => setForm({ ...form, startTimeLocal: e.target.value })}
                className={`w-full rounded-xl border px-3 py-2 text-sm ${
                  isDark ? "border-slate-700 bg-slate-950" : "border-slate-300 bg-slate-50"
                }`}
                required
              />
            </div>

            <div>
              <label className="block text-xs font-semibold mb-1">Waktu Cek</label>
              <input
                type="datetime-local"
                value={form.checkTimeLocal}
                onChange={(e) => setForm({ ...form, checkTimeLocal: e.target.value })}
                className={`w-full rounded-xl border px-3 py-2 text-sm ${
                  isDark ? "border-slate-700 bg-slate-950" : "border-slate-300 bg-slate-50"
                }`}
                required
              />
            </div>

            <div>
              <label className="block text-xs font-semibold mb-1">Meter Saat Ini (m)</label>
              <input
                type="number"
                step="1"
                min="0"
                value={form.currentMeter}
                onChange={(e) => setForm({ ...form, currentMeter: e.target.value })}
                className={`w-full rounded-xl border px-3 py-2 text-sm font-mono ${
                  isDark ? "border-slate-700 bg-slate-950" : "border-slate-300 bg-slate-50"
                }`}
                required
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold mb-1">Target Meter (m)</label>
              <input
                type="number"
                step="1"
                min="1"
                value={form.targetMeter}
                onChange={(e) => setForm({ ...form, targetMeter: e.target.value })}
                className={`w-full rounded-xl border px-3 py-2 text-sm font-mono ${
                  isDark ? "border-slate-700 bg-slate-950" : "border-slate-300 bg-slate-50"
                }`}
                required
              />
            </div>
          </div>

          <div className="p-4 rounded-xl border border-slate-800/30 space-y-3">
            <label className="flex items-center gap-2.5 text-sm font-medium cursor-pointer">
              <input
                type="checkbox"
                checked={form.extendEnabled}
                onChange={(e) => setForm({ ...form, extendEnabled: e.target.checked })}
                className="w-4 h-4 rounded accent-cyan-400"
              />
              Extend Target Produksi
            </label>
            {form.extendEnabled && (
              <input
                type="number"
                step="1"
                min="0"
                value={form.extendMeters}
                onChange={(e) => setForm({ ...form, extendMeters: e.target.value })}
                className={`w-full rounded-xl border px-3 py-2 text-sm font-mono ${
                  isDark ? "border-slate-700 bg-slate-950" : "border-slate-300 bg-slate-50"
                }`}
              />
            )}
          </div>

          <div>
            <label className="block text-xs font-semibold mb-1">Catatan Lapangan</label>
            <input
              type="text"
              value={form.notes}
              onChange={(e) => setForm({ ...form, notes: e.target.value })}
              className={`w-full rounded-xl border px-3 py-2 text-sm ${
                isDark ? "border-slate-700 bg-slate-950" : "border-slate-300 bg-slate-50"
              }`}
            />
          </div>

          <div
            className={`flex items-center justify-end gap-2 pt-3 border-t sticky bottom-0 ${
              isDark ? "bg-slate-900 border-slate-800" : "bg-white border-slate-200"
            }`}
          >
            <button type="button" onClick={onClose} disabled={isSaving} className="px-4 py-2 rounded-xl text-sm font-medium hover:bg-slate-800/20">
              Batal
            </button>
            <button
              type="submit"
              disabled={isSaving}
              className="px-5 py-2 rounded-xl text-sm font-semibold bg-cyan-400 hover:bg-cyan-300 disabled:opacity-50 text-slate-950"
            >
              {isSaving ? "Menyimpan..." : "Commit ke Supabase"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ============================================================================
// KOMPONEN MODAL INPUT MO BARU (SCROLLABLE)
// ============================================================================
function NewMoModal({
  lines,
  moHistory,
  initialLineId,
  isSaving,
  isDark,
  onClose,
  onSubmit,
}) {
  const [form, setForm] = useState(() => ({
    lineCode: initialLineId || lines[0]?.id || "M1-L1",
    moNumber: "",
    targetMeter: DEFAULT_TARGET_METERS,
    speedSetInch: 54,
    startTimeLocal: toDatetimeLocalValue(new Date().toISOString()),
    notes: "",
  }));
  const [error, setError] = useState("");

  const handleSubmit = (e) => {
    e.preventDefault();
    if (!form.moNumber.trim()) {
      setError("Nomor MO wajib diisi.");
      return;
    }
    const target = Number(form.targetMeter);
    if (!Number.isFinite(target) || target <= 0) {
      setError("Target meter harus > 0.");
      return;
    }
    const startMs = new Date(form.startTimeLocal).getTime();
    if (Number.isNaN(startMs)) {
      setError("Waktu start tidak valid.");
      return;
    }

    const moErr = findDuplicateMoError({
      moNumber: form.moNumber,
      currentLineId: form.lineCode,
      lines,
      moHistory,
    });
    if (moErr) {
      setError(moErr);
      return;
    }

    onSubmit({
      lineCode: form.lineCode,
      moNumber: form.moNumber.trim(),
      targetMeter: target,
      speedSetInch: Number(form.speedSetInch),
      startTime: new Date(startMs).toISOString(),
      notes: form.notes.trim(),
    });
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs overflow-y-auto flex items-start sm:items-center justify-center p-4">
      <div
        className={`border rounded-2xl w-full max-w-lg max-h-[calc(100dvh-2rem)] flex flex-col shadow-2xl overflow-hidden ${
          isDark ? "bg-slate-900 border-slate-700 text-slate-100" : "bg-white border-slate-200 text-slate-900"
        }`}
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-800/30 shrink-0">
          <div>
            <h2 className="text-base font-bold font-mono">LAUNCH MO BARU</h2>
            <p className="text-xs text-slate-400">
              ID MO harus unik — tidak boleh tabrakan dengan MO aktif atau arsip
            </p>
          </div>
          <button onClick={onClose} className="p-2 rounded-lg hover:bg-slate-800/20" aria-label="Tutup modal">
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4 overflow-y-auto min-h-0 flex-1">
          {error && (
            <div className="p-3 rounded-xl bg-rose-950/70 border border-rose-700 text-rose-200 text-xs">
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold mb-1">Line Target</label>
              <select
                value={form.lineCode}
                onChange={(e) => {
                  setError("");
                  setForm({ ...form, lineCode: e.target.value });
                }}
                className={`w-full rounded-xl border px-3 py-2 text-sm font-mono ${
                  isDark ? "border-slate-700 bg-slate-950" : "border-slate-300 bg-slate-50"
                }`}
              >
                {lines.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.id} ({l.winderId} • {l.status}
                    {l.moNumber ? ` • ${l.moNumber}` : ""})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold mb-1">Nomor MO</label>
              <input
                type="text"
                value={form.moNumber}
                onChange={(e) => {
                  setError("");
                  setForm({ ...form, moNumber: e.target.value });
                }}
                placeholder="MO-2026-015"
                className={`w-full rounded-xl border px-3 py-2 text-sm font-mono ${
                  isDark ? "border-slate-700 bg-slate-950" : "border-slate-300 bg-slate-50"
                }`}
                required
              />
            </div>

            <div>
              <label className="block text-xs font-semibold mb-1">Target Meter (m)</label>
              <input
                type="number"
                min="1"
                step="1"
                value={form.targetMeter}
                onChange={(e) => setForm({ ...form, targetMeter: e.target.value })}
                className={`w-full rounded-xl border px-3 py-2 text-sm font-mono ${
                  isDark ? "border-slate-700 bg-slate-950" : "border-slate-300 bg-slate-50"
                }`}
                required
              />
            </div>

            <div>
              <label className="block text-xs font-semibold mb-1">Speed Set (in/min)</label>
              <select
                value={form.speedSetInch}
                onChange={(e) => setForm({ ...form, speedSetInch: Number(e.target.value) })}
                className={`w-full rounded-xl border px-3 py-2 text-sm font-mono ${
                  isDark ? "border-slate-700 bg-slate-950" : "border-slate-300 bg-slate-50"
                }`}
              >
                {SPEED_OPTIONS.map((sp) => (
                  <option key={sp} value={sp}>
                    {sp} in/m
                  </option>
                ))}
              </select>
            </div>

            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold mb-1">Waktu Start</label>
              <input
                type="datetime-local"
                value={form.startTimeLocal}
                onChange={(e) => setForm({ ...form, startTimeLocal: e.target.value })}
                className={`w-full rounded-xl border px-3 py-2 text-sm ${
                  isDark ? "border-slate-700 bg-slate-950" : "border-slate-300 bg-slate-50"
                }`}
                required
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold mb-1">Catatan</label>
              <input
                type="text"
                value={form.notes}
                onChange={(e) => setForm({ ...form, notes: e.target.value })}
                className={`w-full rounded-xl border px-3 py-2 text-sm ${
                  isDark ? "border-slate-700 bg-slate-950" : "border-slate-300 bg-slate-50"
                }`}
              />
            </div>
          </div>

          <div
            className={`flex items-center justify-end gap-2 pt-3 border-t sticky bottom-0 ${
              isDark ? "bg-slate-900 border-slate-800" : "bg-white border-slate-200"
            }`}
          >
            <button type="button" onClick={onClose} disabled={isSaving} className="px-4 py-2 rounded-xl text-sm font-medium hover:bg-slate-800/20">
              Batal
            </button>
            <button
              type="submit"
              disabled={isSaving}
              className="px-5 py-2 rounded-xl text-sm font-semibold bg-emerald-400 hover:bg-emerald-300 disabled:opacity-50 text-slate-950"
            >
              {isSaving ? "Memulai..." : "Gas MO Baru"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ============================================================================
// KOMPONEN UTAMA DASHBOARD
// ============================================================================
export default function CompositeCoreDashboard({
  userRole = "viewer",
  userEmail = "",
  onLogout,
}) {
  const canEdit = userRole === "operator";

  const [theme, setTheme] = useState(() => {
    try {
      const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
      return saved === "light" ? "light" : "dark";
    } catch {
      return "dark";
    }
  });
  const isDark = theme === "dark";

  const [lines, setLines] = useState(() => createSeedData());
  const [moHistory, setMoHistory] = useState([]);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [viewMode, setViewMode] = useState("scorecard"); // "scorecard" | "table"
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [realtimeStatus, setRealtimeStatus] = useState("CONNECTING");
  const [machineFilter, setMachineFilter] = useState("ALL");
  const [diagFilter, setDiagFilter] = useState("ALL");
  const [searchQuery, setSearchQuery] = useState("");
  const [editingLine, setEditingLine] = useState(null);
  const [completingLine, setCompletingLine] = useState(null);
  const [showNewMoModal, setShowNewMoModal] = useState(false);
  const [newMoLineId, setNewMoLineId] = useState("M1-L1");
  const [toast, setToast] = useState(null);

  const showToast = useCallback((message, type = "ok") => {
    setToast({ message, type });
    window.clearTimeout(window.__prodToastTimer);
    window.__prodToastTimer = window.setTimeout(() => setToast(null), 4500);
  }, []);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => {
      const next = prev === "dark" ? "light" : "dark";
      try {
        window.localStorage.setItem(THEME_STORAGE_KEY, next);
      } catch {
        // ignore storage error
      }
      return next;
    });
  }, []);

  const handleCopyRundown = useCallback(
    async (text) => {
      try {
        await navigator.clipboard.writeText(text);
        showToast("Rundown next start disalin ke clipboard.");
      } catch {
        showToast("Gagal menyalin otomatis, cek izin clipboard.", "error");
      }
    },
    [showToast]
  );

  useEffect(() => {
    const intervalId = window.setInterval(() => {
      setNowTick(Date.now());
    }, LIVE_TICK_MS);
    return () => window.clearInterval(intervalId);
  }, []);

  const loadLines = useCallback(
    async ({ silent = false } = {}) => {
      try {
        if (!silent) setLoading(true);
        const [rows, historyRows] = await Promise.all([
          fetchProductionLines(),
          fetchMoHistory(200).catch(() => []),
        ]);
        if (Array.isArray(rows) && rows.length > 0) {
          setLines(rows.map(mapDbRowToUiLine));
        }
        const dedupedHistory = [];
        const seenMo = new Set();
        for (const item of Array.isArray(historyRows) ? historyRows : []) {
          const key = normalizeMo(item.mo_number) || `id-${item.id}`;
          if (seenMo.has(key)) continue;
          seenMo.add(key);
          dedupedHistory.push(item);
        }
        setMoHistory(dedupedHistory);
        setNowTick(Date.now());
      } catch (err) {
        console.error("Gagal memuat data Supabase:", formatSupabaseError(err), err);
        if (!silent) {
          showToast(`Gagal memuat data Supabase: ${formatSupabaseError(err)}`, "error");
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [showToast]
  );

  useEffect(() => {
    let active = true;
    loadLines({ silent: false });

    const channel = subscribeProductionLines((statusOrPayload) => {
      if (!active) return;
      if (typeof statusOrPayload === "string") {
        setRealtimeStatus(statusOrPayload);
        return;
      }
      loadLines({ silent: true });
    });

    return () => {
      active = false;
      if (channel && typeof channel.unsubscribe === "function") {
        channel.unsubscribe();
      }
    };
  }, [loadLines]);

  const enrichedLines = useMemo(
    () =>
      lines.map((line) => ({
        ...line,
        metrics: computeLineMetrics(line, nowTick),
      })),
    [lines, nowTick]
  );

  const kpis = useMemo(() => {
    const activeLines = enrichedLines.filter((r) => hasActiveMo(r));
    const validEtas = activeLines
      .map((r) => ({ id: r.id, eta: r.metrics.etaActualMs }))
      .filter((x) => x.eta !== null);

    validEtas.sort((a, b) => a.eta - b.eta);
    const earliest = validEtas[0] || null;
    const latest = validEtas[validEtas.length - 1] || null;

    const avgVariance =
      activeLines.length > 0
        ? activeLines.reduce((acc, r) => acc + r.metrics.variancePct, 0) /
          activeLines.length
        : 0;

    const anomalyCount = enrichedLines.filter(
      (r) => r.metrics.diagnosticSeverity === "alert"
    ).length;

    return {
      activeCount: activeLines.length,
      totalCount: enrichedLines.length,
      earliest,
      latest,
      avgVariance,
      anomalyCount,
    };
  }, [enrichedLines]);

  const filteredLines = useMemo(() => {
    return enrichedLines.filter((r) => {
      if (machineFilter !== "ALL" && r.machine !== machineFilter) return false;
      if (diagFilter === "ALERT" && r.metrics.diagnosticSeverity !== "alert")
        return false;
      if (diagFilter === "EXTEND" && !r.extendEnabled) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const match =
          r.id.toLowerCase().includes(q) ||
          (r.moNumber || "").toLowerCase().includes(q) ||
          r.winderId.toLowerCase().includes(q) ||
          (r.notes || "").toLowerCase().includes(q);
        if (!match) return false;
      }
      return true;
    });
  }, [enrichedLines, machineFilter, diagFilter, searchQuery]);

  const groupedMachines = useMemo(() => {
    const targetMachines =
      machineFilter === "ALL" ? MACHINES : [machineFilter];
    return targetMachines.map((m) => ({
      machine: m,
      lines: filteredLines.filter((r) => r.machine === m),
    }));
  }, [filteredLines, machineFilter]);

  const handleSaveLine = async (updated) => {
    if (!canEdit) {
      showToast("Mode viewer: akses baca saja.", "error");
      return;
    }

    if (updated.status === "RUNNING") {
      const moErr = findDuplicateMoError({
        moNumber: updated.moNumber,
        currentLineId: updated.id,
        lines,
        moHistory,
      });
      if (moErr) {
        showToast(moErr, "error");
        return;
      }
    }

    try {
      setSaving(true);
      await updateProductionLine(updated.id, mapUiLineToDbPayload(updated));
      await loadLines({ silent: true });
      setEditingLine(null);
      showToast(`${updated.id} terkunci & tersimpan di Supabase.`);
    } catch (err) {
      console.error("Gagal simpan ke Supabase:", formatSupabaseError(err), err);
      const msg =
        err?.code === "23505"
          ? "MO bentrok di database."
          : formatSupabaseError(err);
      showToast(`Gagal simpan: ${msg}`, "error");
    } finally {
      setSaving(false);
    }
  };

  const handleOpenCompleteMoModal = (row) => {
    if (!canEdit) return;
    if (row.moNumber) {
      const dupErr = findDuplicateMoError({
        moNumber: row.moNumber,
        currentLineId: row.id,
        lines: [],
        moHistory,
      });
      if (dupErr) {
        showToast(`Diblokir: ${dupErr}`, "error");
        return;
      }
    }
    setCompletingLine(row);
  };

  const handleConfirmCompleteMo = async ({ line, totalMeter, finishedAt, notes }) => {
    if (!canEdit) return;
    const labelMo = line.moNumber || "(tanpa nomor MO)";

    try {
      setSaving(true);
      await recordMoHistory({
        mo_number: line.moNumber ? line.moNumber.trim() : `MO-${line.id}-${Date.now()}`,
        unit_label: line.id,
        linked_codes: [line.id],
        winder_id: line.winderId,
        set_speed_ipm: line.speedSetInch ? Number(line.speedSetInch) : null,
        total_meter: Number(totalMeter),
        target_meter: Number(line.metrics?.finalTargetMeter || line.targetMeter || DEFAULT_TARGET_METERS),
        started_at: line.startTime || finishedAt,
        finished_at: finishedAt,
        notes,
      });

      const resetPayload = {
        mo_number: null,
        started_at: finishedAt,
        last_checked_at: finishedAt,
        set_speed_ipm: 54,
        current_meter: 0,
        is_extended: false,
        extend_meters: 0,
        extend_reason: null,
      };

      try {
        await updateProductionLine(line.id, {
          ...resetPayload,
          status: "STANDBY",
        });
      } catch (standbyErr) {
        if (standbyErr?.code === "23514" || /status_check/i.test(standbyErr?.message || "")) {
          await updateProductionLine(line.id, {
            ...resetPayload,
            status: "PAUSED",
          });
        } else {
          throw standbyErr;
        }
      }

      await loadLines({ silent: true });
      setCompletingLine(null);
      showToast(`MO ${labelMo} tamat & masuk arsip.`);
    } catch (err) {
      console.error("Gagal selesaikan MO:", formatSupabaseError(err), err);
      const msg =
        err?.code === "23505"
          ? `MO "${labelMo}" sudah ada di arsip.`
          : formatSupabaseError(err);
      showToast(`Gagal selesaikan MO: ${msg}`, "error");
    } finally {
      setSaving(false);
    }
  };

  const handleStartNewMo = async ({
    lineCode,
    moNumber,
    targetMeter,
    speedSetInch,
    startTime,
    notes,
  }) => {
    if (!canEdit) return;

    const moErr = findDuplicateMoError({
      moNumber,
      currentLineId: lineCode,
      lines,
      moHistory,
    });
    if (moErr) {
      showToast(moErr, "error");
      return;
    }

    try {
      setSaving(true);
      await updateProductionLine(lineCode, {
        status: "RUNNING",
        mo_number: moNumber.trim(),
        set_speed_ipm: Number(speedSetInch),
        started_at: startTime,
        last_checked_at: startTime,
        current_meter: 0,
        target_meter: Number(targetMeter),
        is_extended: false,
        extend_meters: 0,
        extend_reason: notes || `MO ${moNumber.trim()} dimulai`,
      });

      await loadLines({ silent: true });
      setShowNewMoModal(false);
      showToast(`MO ${moNumber} mengunci slot ${lineCode}.`);
    } catch (err) {
      console.error("Gagal mulai MO baru:", formatSupabaseError(err), err);
      const msg =
        err?.code === "23505"
          ? "MO bentrok di database."
          : formatSupabaseError(err);
      showToast(`Gagal mulai MO: ${msg}`, "error");
    } finally {
      setSaving(false);
    }
  };

  const handleExportCsv = () => {
    const headers = [
      "Line_ID",
      "MO_Aktif",
      "Mesin",
      "Line",
      "Winder",
      "Status",
      "Speed_Set_in_min",
      "Actual_Speed_in_min",
      "Variance_Pct",
      "Meter_Saat_Ini",
      "Meter_Live_Est",
      "Target_Normal",
      "Extend_Aktif",
      "Extend_Meter",
      "Target_Akhir",
      "ETA_Aktual_WIB",
      "ETA_Set_WIB",
      "ETA_Delta_Hours",
      "Diagnostik",
      "Catatan",
    ];

    const rowsCsv = enrichedLines.map((r) => {
      const active = hasActiveMo(r);
      const m = r.metrics;
      return [
        r.id,
        `"${(r.moNumber || "").replace(/"/g, '""')}"`,
        r.machine,
        r.line,
        r.winderId,
        r.status,
        active && r.speedSetInch ? r.speedSetInch : "-",
        active && m.actualIpm !== null ? m.actualIpm.toFixed(2) : "-",
        active ? m.variancePct.toFixed(2) : "-",
        r.currentMeter,
        active && m.liveMeterEstimate !== null ? Math.round(m.liveMeterEstimate) : "-",
        r.targetMeter,
        r.extendEnabled ? "YA" : "TIDAK",
        r.extendMeters,
        m.finalTargetMeter,
        active && m.etaActualMs ? formatCsvDateTimeWib(m.etaActualMs) : "-",
        active && m.etaSetMs ? formatCsvDateTimeWib(m.etaSetMs) : "-",
        active && m.etaDeltaHours !== null ? m.etaDeltaHours.toFixed(2) : "-",
        `"${m.diagnosticLabel}"`,
        `"${(r.notes || "").replace(/"/g, '""')}"`,
      ].join(",");
    });

    const csvContent = [headers.join(","), ...rowsCsv].join("\n");
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `composite-core-telemetry-${new Date()
      .toISOString()
      .slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    showToast("CSV siap dianalisis (WIB).");
  };

  return (
    <div
      className={`min-h-screen transition-colors ${
        isDark ? "bg-slate-950 text-slate-100" : "bg-slate-50 text-slate-900"
      }`}
    >
      {/* HEADER */}
      <header
        className={`sticky top-0 z-30 backdrop-blur-md border-b ${
          isDark
            ? "bg-slate-950/90 border-slate-800"
            : "bg-white/95 border-slate-200"
        }`}
      >
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-3.5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div className="flex items-start sm:items-center gap-3">
            <div className="p-2.5 rounded-xl bg-cyan-400 text-slate-950 shadow-lg shadow-cyan-500/20">
              <Factory className="w-6 h-6" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-lg sm:text-xl font-black tracking-tight uppercase">
                  Composite Core // Command Deck
                </h1>
                <span className="px-2 py-0.5 text-[10px] font-mono font-bold rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
                  LIVE: {realtimeStatus}
                </span>
                <span
                  className={`px-2 py-0.5 text-[10px] font-mono font-bold rounded-full uppercase border ${
                    canEdit
                      ? "bg-cyan-500/15 text-cyan-400 border-cyan-500/30"
                      : isDark
                      ? "bg-slate-800 text-slate-300 border-slate-700"
                      : "bg-slate-100 text-slate-700 border-slate-300"
                  }`}
                >
                  {userRole}
                </span>
              </div>
              <p className="text-xs font-mono text-slate-400">
                {userEmail ? `${userEmail} • ` : ""}5 RIGS • 15 LANES • W1–W10 • 60S PULSE • WIB
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={toggleTheme}
              className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold border transition ${
                isDark
                  ? "bg-slate-900 hover:bg-slate-800 text-amber-300 border-slate-700"
                  : "bg-slate-100 hover:bg-slate-200 text-slate-800 border-slate-300"
              }`}
              title="Ganti tema Dark / Light"
            >
              {isDark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
              {isDark ? "Light" : "Dark"}
            </button>
            <button
              onClick={() => loadLines({ silent: false })}
              className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold border ${
                isDark
                  ? "bg-slate-900 hover:bg-slate-800 text-slate-200 border-slate-700"
                  : "bg-white hover:bg-slate-100 text-slate-700 border-slate-300"
              }`}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
              Sync
            </button>
            {canEdit && (
              <button
                onClick={() => {
                  setNewMoLineId(lines[0]?.id || "M1-L1");
                  setShowNewMoModal(true);
                }}
                disabled={saving}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold bg-emerald-400 hover:bg-emerald-300 text-slate-950 disabled:opacity-50"
              >
                <Plus className="w-3.5 h-3.5" />
                Gas MO Baru
              </button>
            )}
            <button
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-cyan-400 hover:bg-cyan-300 text-slate-950"
            >
              <Download className="w-3.5 h-3.5" />
              CSV
            </button>
            {typeof onLogout === "function" && (
              <button
                onClick={onLogout}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-rose-500/15 hover:bg-rose-500 text-rose-400 hover:text-white border border-rose-500/40 transition"
              >
                <LogOut className="w-3.5 h-3.5" />
                Keluar
              </button>
            )}
          </div>
        </div>
      </header>

      {toast && (
        <div
          className={`fixed bottom-5 right-5 z-50 text-xs font-mono font-semibold px-4 py-3 rounded-xl shadow-2xl flex items-center gap-2 max-w-md border ${
            toast.type === "error"
              ? "bg-rose-950 text-rose-200 border-rose-600"
              : "bg-slate-900 text-cyan-200 border-cyan-500/50"
          }`}
        >
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>{toast.message}</span>
        </div>
      )}

      <main className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-6">
        {/* KPI STRIP */}
        <section className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          <div
            className={`border rounded-2xl p-5 ${
              isDark ? "bg-slate-900 border-slate-800" : "bg-white border-slate-200"
            }`}
          >
            <div className="flex items-center justify-between text-slate-400 text-xs font-mono uppercase mb-2">
              <span>Active Lanes</span>
              <Activity className="w-4 h-4 text-cyan-500" />
            </div>
            <div className="text-2xl font-black font-mono">
              {kpis.activeCount} / {kpis.totalCount}
            </div>
            <p className="text-xs text-slate-500 mt-1">
              W1–W10 • L2 & L3 berbagi winder, MO tetap pisah
            </p>
          </div>

          <div
            className={`border rounded-2xl p-5 ${
              isDark ? "bg-slate-900 border-slate-800" : "bg-white border-slate-200"
            }`}
          >
            <div className="flex items-center justify-between text-slate-400 text-xs font-mono uppercase mb-2">
              <span>Finish Window</span>
              <Clock className="w-4 h-4 text-emerald-500" />
            </div>
            <div className="text-sm font-bold font-mono">
              {kpis.earliest
                ? `FIRST ${kpis.earliest.id}: ${formatDateTimeId(kpis.earliest.eta)}`
                : "NO ACTIVE ETA"}
            </div>
            <div className="text-xs font-mono text-slate-400 mt-1">
              TAIL:{" "}
              {kpis.latest
                ? `${kpis.latest.id} (${formatDateTimeId(kpis.latest.eta)})`
                : "-"}
            </div>
          </div>

          <div
            className={`border rounded-2xl p-5 ${
              isDark ? "bg-slate-900 border-slate-800" : "bg-white border-slate-200"
            }`}
          >
            <div className="flex items-center justify-between text-slate-400 text-xs font-mono uppercase mb-2">
              <span>Avg Variance</span>
              <Gauge className="w-4 h-4 text-amber-500" />
            </div>
            <div
              className={`text-2xl font-black font-mono ${
                Math.abs(kpis.avgVariance) >= 10 ? "text-amber-500" : "text-emerald-500"
              }`}
            >
              {kpis.avgVariance >= 0 ? "+" : ""}
              {kpis.avgVariance.toFixed(1)}%
            </div>
            <p className="text-xs text-slate-500 mt-1">
              Selisih aktual vs setpoint konvensional
            </p>
          </div>

          <div
            className={`border rounded-2xl p-5 ${
              isDark ? "bg-slate-900 border-slate-800" : "bg-white border-slate-200"
            }`}
          >
            <div className="flex items-center justify-between text-slate-400 text-xs font-mono uppercase mb-2">
              <span>Heat Alerts</span>
              <ShieldAlert className="w-4 h-4 text-rose-500" />
            </div>
            <div
              className={`text-2xl font-black font-mono ${
                kpis.anomalyCount > 0 ? "text-rose-500" : "text-emerald-500"
              }`}
            >
              {kpis.anomalyCount} FLAG
            </div>
            <p className="text-xs text-slate-500 mt-1">
              Variansi ≥12% butuh inspeksi cepat
            </p>
          </div>
        </section>

        {/* MONITORING 5 MESIN × 3 LINE */}
        <section
          className={`border rounded-2xl shadow-sm overflow-hidden ${
            isDark ? "bg-slate-900/70 border-slate-800" : "bg-white border-slate-200"
          }`}
        >
          <div
            className={`p-4 sm:p-5 border-b flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 ${
              isDark ? "border-slate-800" : "border-slate-200"
            }`}
          >
            <div>
              <h2 className="text-base font-black uppercase tracking-wide">
                Machine Scorecard — 5 Mesin × 3 Line (15 Line)
              </h2>
              <p className={`text-xs ${isDark ? "text-slate-400" : "text-slate-500"}`}>
                {canEdit
                  ? "Setiap lane punya MO unik. Slot STANDBY dikunci dari Edit — langsung Gas + MO."
                  : "Read-only telemetry feed untuk pemantauan pimpinan."}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div
                className={`inline-flex items-center p-1 rounded-xl border ${
                  isDark ? "bg-slate-950 border-slate-800" : "bg-slate-100 border-slate-200"
                }`}
              >
                <button
                  onClick={() => setViewMode("scorecard")}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold ${
                    viewMode === "scorecard"
                      ? "bg-cyan-400 text-slate-950"
                      : "text-slate-400 hover:text-cyan-400"
                  }`}
                >
                  <LayoutGrid className="w-3.5 h-3.5" />
                  Scorecard
                </button>
                <button
                  onClick={() => setViewMode("table")}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold ${
                    viewMode === "table"
                      ? "bg-cyan-400 text-slate-950"
                      : "text-slate-400 hover:text-cyan-400"
                  }`}
                >
                  <Table2 className="w-3.5 h-3.5" />
                  Tabel
                </button>
              </div>

              <div className="relative">
                <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="MO, M1-L1, W1..."
                  className={`pl-9 pr-3 py-1.5 rounded-xl border text-xs w-44 font-mono ${
                    isDark
                      ? "border-slate-700 bg-slate-950 text-slate-100"
                      : "border-slate-300 bg-white text-slate-900"
                  }`}
                />
              </div>

              <div
                className={`inline-flex items-center gap-1 p-1 rounded-xl border ${
                  isDark ? "bg-slate-950 border-slate-800" : "bg-slate-100 border-slate-200"
                }`}
              >
                {["ALL", ...MACHINES].map((m) => (
                  <button
                    key={m}
                    onClick={() => setMachineFilter(m)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-mono font-bold ${
                      machineFilter === m
                        ? isDark
                          ? "bg-slate-800 text-cyan-400"
                          : "bg-white text-cyan-600 shadow-xs"
                        : "text-slate-400"
                    }`}
                  >
                    {m === "ALL" ? "ALL" : m}
                  </button>
                ))}
              </div>

              <select
                value={diagFilter}
                onChange={(e) => setDiagFilter(e.target.value)}
                className={`rounded-xl border px-3 py-1.5 text-xs font-mono ${
                  isDark
                    ? "border-slate-700 bg-slate-950 text-slate-100"
                    : "border-slate-300 bg-white text-slate-900"
                }`}
              >
                <option value="ALL">ALL FLAGS</option>
                <option value="ALERT">ALERT ONLY</option>
                <option value="EXTEND">EXTENDED</option>
              </select>
            </div>
          </div>

          {viewMode === "scorecard" ? (
            <MachineScorecardGrid
              groupedMachines={groupedMachines}
              canEdit={canEdit}
              saving={saving}
              isDark={isDark}
              onEdit={(row) => setEditingLine(row)}
              onCompleteMo={handleOpenCompleteMoModal}
              onOpenNewMo={(lineId) => {
                setNewMoLineId(lineId);
                setShowNewMoModal(true);
              }}
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr
                    className={`font-mono border-b ${
                      isDark
                        ? "bg-slate-950 text-slate-400 border-slate-800"
                        : "bg-slate-50 text-slate-600 border-slate-200"
                    }`}
                  >
                    <th className="py-3 px-3 font-semibold">Line & MO</th>
                    <th className="py-3 px-3 font-semibold">Status & Winder</th>
                    <th className="py-3 px-3 font-semibold">Waktu Start / Cek</th>
                    <th className="py-3 px-3 font-semibold">Meter / Target</th>
                    <th className="py-3 px-3 font-semibold">Meter Live/Set</th>
                    <th className="py-3 px-3 font-semibold">Speed Set</th>
                    <th className="py-3 px-3 font-semibold">Speed Aktual</th>
                    <th className="py-3 px-3 font-semibold">Variansi</th>
                    <th className="py-3 px-3 font-semibold">ETA Aktual / Set</th>
                    <th className="py-3 px-3 font-semibold">Diagnostik</th>
                    <th className="py-3 px-3 font-semibold text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/30">
                  {filteredLines.map((row) => {
                    const active = hasActiveMo(row);
                    const m = row.metrics;
                    const statusLabel = row.status === "PAUSED" ? "STANDBY" : row.status;
                    const deltaInfo =
                      active && m.etaDeltaHours !== null
                        ? formatEtaDeltaHours(m.etaDeltaHours)
                        : null;

                    return (
                      <tr key={row.id} className="hover:bg-cyan-500/5">
                        <td className="py-3 px-3 whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono font-bold">{row.id}</span>
                            {row.isSharedWinder && (
                              <span className="px-1.5 py-0.5 text-[10px] font-mono rounded bg-slate-800 text-slate-400">
                                SH
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] font-mono text-cyan-500">
                            {active ? row.moNumber : "IDLE"}
                          </div>
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`w-2 h-2 rounded-full ${
                                active ? "bg-emerald-400" : "bg-slate-500"
                              }`}
                            />
                            <span className="font-mono font-medium">{statusLabel}</span>
                          </div>
                          <div className="text-[11px] font-mono text-slate-500">
                            {row.winderId}
                          </div>
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap font-mono">
                          {active ? (
                            <>
                              <div>Start: {formatDateTimeId(row.startTime)}</div>
                              <div className="text-[11px] text-slate-500">
                                Cek: {formatDateTimeId(row.checkTime)}
                              </div>
                            </>
                          ) : (
                            <span className="text-slate-500">-</span>
                          )}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap font-mono">
                          <div className="font-semibold">
                            {Number(row.currentMeter || 0).toLocaleString("id-ID")} m
                          </div>
                          <div className="text-[11px] text-slate-400">
                            Target: {m.finalTargetMeter.toLocaleString("id-ID")} m
                            {active && row.extendEnabled && (
                              <span className="ml-1 text-cyan-500 font-semibold">
                                (+{row.extendMeters})
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap font-mono">
                          {active && m.liveMeterEstimate !== null ? (
                            <>
                              <div className="font-semibold text-cyan-500">
                                {Math.round(m.liveMeterEstimate).toLocaleString("id-ID")} m
                              </div>
                              <div className="text-[11px] text-slate-500">
                                Set: {Math.round(m.expectedMeterAtCheck).toLocaleString("id-ID")} m
                              </div>
                            </>
                          ) : (
                            <span className="text-slate-500">-</span>
                          )}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap font-mono">
                          {active && row.speedSetInch ? (
                            <>
                              <div>{row.speedSetInch} in/m</div>
                              <div className="text-[11px] text-slate-500">
                                {m.speedSetMpm?.toFixed(3)} m/m
                              </div>
                            </>
                          ) : (
                            <span className="text-slate-500">-</span>
                          )}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap font-mono">
                          {active && m.actualIpm !== null ? (
                            <>
                              <div>{m.actualIpm.toFixed(1)} in/m</div>
                              <div className="text-[11px] text-slate-500">
                                {m.actualMpm?.toFixed(3)} m/m
                              </div>
                            </>
                          ) : (
                            <span className="text-slate-500">-</span>
                          )}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap font-mono">
                          {active ? (
                            <span
                              className={`inline-flex items-center gap-0.5 font-semibold ${
                                m.variancePct >= 0 ? "text-amber-500" : "text-cyan-500"
                              }`}
                            >
                              {m.variancePct >= 0 ? (
                                <TrendingUp className="w-3.5 h-3.5" />
                              ) : (
                                <TrendingDown className="w-3.5 h-3.5" />
                              )}
                              {m.variancePct >= 0 ? "+" : ""}
                              {m.variancePct.toFixed(1)}%
                            </span>
                          ) : (
                            <span className="text-slate-500">-</span>
                          )}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap font-mono">
                          {active && m.etaActualMs ? (
                            <>
                              <div className="font-semibold">
                                {formatDateTimeId(m.etaActualMs)}
                              </div>
                              <div className="text-[11px] text-slate-500">
                                Set: {m.etaSetMs ? formatDateTimeId(m.etaSetMs) : "-"}
                              </div>
                              {deltaInfo && (
                                <div
                                  className={`text-[10px] font-bold ${
                                    deltaInfo.tone === "late"
                                      ? "text-rose-500"
                                      : deltaInfo.tone === "early"
                                      ? "text-emerald-500"
                                      : "text-slate-400"
                                  }`}
                                >
                                  {deltaInfo.label}
                                </div>
                              )}
                            </>
                          ) : (
                            <span className="text-slate-500">-</span>
                          )}
                        </td>
                        <td className="py-3 px-3 max-w-[210px]">
                          <span
                            className={`inline-flex items-center px-2 py-1 rounded-lg text-[10px] font-mono font-bold ${
                              m.diagnosticSeverity === "alert"
                                ? "bg-rose-500/20 text-rose-400"
                                : m.diagnosticSeverity === "warn"
                                ? "bg-amber-500/20 text-amber-400"
                                : active
                                ? "bg-emerald-500/20 text-emerald-400"
                                : "bg-slate-800 text-slate-400"
                            }`}
                          >
                            {active ? m.diagnosticLabel : "STANDBY"}
                          </span>
                        </td>
                        <td className="py-3 px-3 text-right whitespace-nowrap space-x-1">
                          {canEdit ? (
                            active ? (
                              <>
                                <button
                                  onClick={() => setEditingLine(row)}
                                  disabled={saving}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-cyan-400 hover:text-slate-950 text-slate-100 text-xs font-semibold transition"
                                >
                                  <Edit3 className="w-3.5 h-3.5" />
                                  Edit
                                </button>
                                <button
                                  onClick={() => handleOpenCompleteMoModal(row)}
                                  disabled={saving}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-400 hover:text-slate-950 text-emerald-400 text-xs font-semibold transition"
                                >
                                  <CheckSquare className="w-3.5 h-3.5" />
                                  Selesai
                                </button>
                              </>
                            ) : (
                              <button
                                onClick={() => {
                                  setNewMoLineId(row.id);
                                  setShowNewMoModal(true);
                                }}
                                disabled={saving}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-cyan-500/15 hover:bg-cyan-400 hover:text-slate-950 text-cyan-400 text-xs font-semibold transition"
                              >
                                <Plus className="w-3.5 h-3.5" />
                                MO
                              </button>
                            )
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 text-slate-500 text-xs font-mono">
                              <Lock className="w-3.5 h-3.5" />
                              READ-ONLY
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* RUNDOWN ESTIMASI NEXT START MESIN */}
        <NextStartRundownSection
          lines={enrichedLines}
          nowTick={nowTick}
          isDark={isDark}
          onCopyText={handleCopyRundown}
        />

        {/* GRAFIK */}
        <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <EtaComparisonChart rows={enrichedLines} nowTick={nowTick} isDark={isDark} />
          <MachineVarianceChart rows={enrichedLines} isDark={isDark} />
        </section>

        {/* ARSIP MO SELESAI */}
        <section
          className={`border rounded-2xl shadow-sm overflow-hidden ${
            isDark ? "bg-slate-900 border-slate-800" : "bg-white border-slate-200"
          }`}
        >
          <div className="p-4 sm:p-5 border-b border-slate-800/30 flex items-center gap-2">
            <History className="w-5 h-5 text-cyan-500" />
            <div>
              <h2 className="text-base font-black uppercase tracking-wide">
                Black Box Archive — MO Selesai
              </h2>
              <p className="text-xs text-slate-400 font-mono">
                mo_history • deduplicated • no replay allowed
              </p>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr
                  className={`font-mono border-b ${
                    isDark
                      ? "bg-slate-950 text-slate-400 border-slate-800"
                      : "bg-slate-50 text-slate-600 border-slate-200"
                  }`}
                >
                  <th className="py-2.5 px-3 font-semibold">No. MO</th>
                  <th className="py-2.5 px-3 font-semibold">Line</th>
                  <th className="py-2.5 px-3 font-semibold">Winder</th>
                  <th className="py-2.5 px-3 font-semibold">Meter / Target</th>
                  <th className="py-2.5 px-3 font-semibold">Speed Set</th>
                  <th className="py-2.5 px-3 font-semibold">Selesai</th>
                  <th className="py-2.5 px-3 font-semibold">Catatan</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/30">
                {moHistory.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-6 px-4 text-center text-slate-500 font-mono">
                      ARCHIVE EMPTY
                    </td>
                  </tr>
                ) : (
                  moHistory.map((h) => (
                    <tr key={h.id} className="hover:bg-cyan-500/5">
                      <td className="py-2.5 px-3 font-mono font-bold text-cyan-500">
                        {h.mo_number}
                      </td>
                      <td className="py-2.5 px-3 font-mono">{h.unit_label}</td>
                      <td className="py-2.5 px-3 font-mono">
                        {h.winder_id
                          ? String(h.winder_id).match(/^W(10|[1-9])/i)?.[0]?.toUpperCase() || h.winder_id
                          : "-"}
                      </td>
                      <td className="py-2.5 px-3 font-mono">
                        {Number(h.total_meter || 0).toLocaleString("id-ID")} /{" "}
                        {Number(h.target_meter || 0).toLocaleString("id-ID")} m
                      </td>
                      <td className="py-2.5 px-3 font-mono">
                        {h.set_speed_ipm ? `${h.set_speed_ipm} in/m` : "-"}
                      </td>
                      <td className="py-2.5 px-3 font-mono text-slate-400">
                        {formatDateTimeId(h.finished_at)}
                      </td>
                      <td className="py-2.5 px-3 text-slate-400">{h.notes || "-"}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>

        <footer
          className={`border rounded-2xl p-4 text-xs text-slate-400 flex items-start gap-2.5 ${
            isDark ? "bg-slate-900 border-slate-800" : "bg-white border-slate-200"
          }`}
        >
          <Info className="w-4 h-4 text-cyan-500 shrink-0 mt-0.5" />
          <div className="font-mono">
            <strong className={isDark ? "text-slate-200" : "text-slate-800"}>
              TELEMETRY RULE:
            </strong>{" "}
            Modal scrollable • Dark/Light toggle • Rundown Next Start (11h baku) • Supabase Realtime + 60s pulse • WIB.
          </div>
        </footer>
      </main>

      {completingLine && canEdit && (
        <CompleteMoModal
          line={completingLine}
          isSaving={saving}
          isDark={isDark}
          onClose={() => setCompletingLine(null)}
          onConfirm={handleConfirmCompleteMo}
        />
      )}

      {editingLine && canEdit && (
        <EditLineModal
          line={editingLine}
          lines={lines}
          moHistory={moHistory}
          isSaving={saving}
          isDark={isDark}
          onClose={() => setEditingLine(null)}
          onSave={handleSaveLine}
        />
      )}

      {showNewMoModal && canEdit && (
        <NewMoModal
          lines={lines}
          moHistory={moHistory}
          initialLineId={newMoLineId}
          isSaving={saving}
          isDark={isDark}
          onClose={() => setShowNewMoModal(false)}
          onSubmit={handleStartNewMo}
        />
      )}
    </div>
  );
}