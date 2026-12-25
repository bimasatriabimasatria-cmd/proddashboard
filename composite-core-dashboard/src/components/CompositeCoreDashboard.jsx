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
  AlertTriangle,
  CheckCircle2,
  Clock,
  Download,
  Edit3,
  Factory,
  Gauge,
  RefreshCw,
  RotateCcw,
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
  Zap,
  Radio,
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
    return `Nomor MO "${moNumber.trim()}" sedang aktif digunakan di line ${activeConflict.id}.`;
  }

  const historyConflict = moHistory.find(
    (h) => normalizeMo(h.mo_number) === targetNorm
  );
  if (historyConflict) {
    return `Nomor MO "${moNumber.trim()}" sudah pernah tercatat di Riwayat MO Selesai (${historyConflict.unit_label}).`;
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
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}`;
}

function formatDateTimeId(dateInput) {
  if (!dateInput) return "-";
  const d = new Date(dateInput);
  if (Number.isNaN(d.getTime())) return "-";
  return new Intl.DateTimeFormat("id-ID", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(d);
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
      diagnosticType: line.status,
      diagnosticLabel:
        line.status === "COMPLETED"
          ? "Selesai • Menunggu MO"
          : line.status === "MAINTENANCE"
          ? "Pit Stop / Maintenance"
          : "Idle • Siap Tempur",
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

  let diagnosticType = "NORMAL";
  let diagnosticLabel = "Locked In • Normal";
  let diagnosticSeverity = "ok";

  const absVar = Math.abs(variancePct);
  if (absVar >= 12) {
    if (variancePct > 0) {
      diagnosticType = "COUNTER_CALIBRATION";
      diagnosticLabel = "Over-Counter! Cek Kalibrasi";
      diagnosticSeverity = "alert";
    } else {
      diagnosticType = "SPEED_DRIFT";
      diagnosticLabel = "Ngedrop! Slip / Drift Speed";
      diagnosticSeverity = "alert";
    }
  } else if (absVar >= 5) {
    if (variancePct > 0) {
      diagnosticType = "COUNTER_WARN";
      diagnosticLabel = "Waspada Counter (+)";
      diagnosticSeverity = "warn";
    } else {
      diagnosticType = "SPEED_WARN";
      diagnosticLabel = "Waspada Drift (-)";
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
    diagnosticType,
    diagnosticLabel,
    diagnosticSeverity,
  };
}

// ============================================================================
// KOMPONEN GRAFIK SVG
// ============================================================================
function EtaComparisonChart({ rows, nowTick }) {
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
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
        <div>
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Countdown Finish Line — ETA Aktual vs Set
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Sisa jam menuju finish berdasarkan pace aktual vs target konvensional
          </p>
        </div>
        <div className="flex items-center gap-4 text-xs">
          <span className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-300">
            <span className="w-2.5 h-2.5 rounded-full bg-indigo-600" />
            ETA Aktual
          </span>
          <span className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-300">
            <span className="w-2.5 h-2.5 rounded-full bg-slate-400" />
            ETA Set
          </span>
        </div>
      </div>

      {chartData.length === 0 ? (
        <div className="py-10 text-center text-xs text-slate-400">
          Sunyi senyap — belum ada MO yang sedang ngegas.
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
                  <span className="font-mono font-semibold text-slate-700 dark:text-slate-200">
                    {d.id}
                    {d.moNumber ? (
                      <span className="ml-1.5 font-sans font-normal text-indigo-600 dark:text-indigo-400">
                        ({d.moNumber})
                      </span>
                    ) : null}
                  </span>
                  <span className="text-slate-500 dark:text-slate-400">
                    Aktual:{" "}
                    <strong
                      className={
                        isDelayed
                          ? "text-rose-600 dark:text-rose-400"
                          : "text-indigo-600 dark:text-indigo-400"
                      }
                    >
                      {d.actualHoursFromNow.toFixed(1)}j
                    </strong>{" "}
                    / Set: {d.setHoursFromNow.toFixed(1)}j
                  </span>
                </div>
                <div className="relative h-4 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
                  <div
                    className="absolute top-0 left-0 h-full bg-slate-400/50 dark:bg-slate-500/40 rounded-full"
                    style={{ width: `${setPct}%` }}
                  />
                  <div
                    className={`relative h-full rounded-full transition-all ${
                      isDelayed ? "bg-rose-500" : "bg-indigo-600"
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

function MachineVarianceChart({ rows }) {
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
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-sm">
      <div className="mb-4">
        <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
          Drift & Over-Counter Radar per Mesin (%)
        </h3>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          (+) indikasi counter liar / over-meter; (-) indikasi slip atau ngedrop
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
                <span className="font-semibold text-slate-800 dark:text-slate-200">
                  Mesin {s.machine}{" "}
                  <span className="text-slate-400 font-normal">
                    ({s.count} line aktif)
                  </span>
                </span>
                <span className="font-mono text-slate-600 dark:text-slate-300">
                  Avg:{" "}
                  <strong
                    className={
                      Math.abs(s.avgVar) >= 10
                        ? "text-amber-600 dark:text-amber-400"
                        : "text-emerald-600 dark:text-emerald-400"
                    }
                  >
                    {s.avgVar >= 0 ? "+" : ""}
                    {s.avgVar.toFixed(1)}%
                  </strong>{" "}
                  <span className="text-slate-400">
                    [{s.minVar.toFixed(1)}% .. {s.maxVar >= 0 ? "+" : ""}
                    {s.maxVar.toFixed(1)}%]
                  </span>
                </span>
              </div>

              <div className="relative h-5 bg-slate-100 dark:bg-slate-800 rounded-lg overflow-hidden border border-slate-200/70 dark:border-slate-700/70">
                <div
                  className="absolute top-0 bottom-0 w-px bg-slate-400 dark:bg-slate-500 z-10"
                  style={{ left: `${halfWidth}%` }}
                />
                <div
                  className={`absolute top-1 bottom-1 rounded transition-all ${
                    isPositive ? "bg-amber-500/85" : "bg-sky-600/85"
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

      <div className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
        <span>← Slip / Drift</span>
        <span>0% Lock</span>
        <span>Over-Counter →</span>
      </div>
    </div>
  );
}

// ============================================================================
// KOMPONEN MODAL EDIT LINE
// ============================================================================
function EditLineModal({ line, lines, moHistory, isSaving, onClose, onSave }) {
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
    <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-xl shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 dark:border-slate-800">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              Tune & Override — {line.id}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Mesin {line.machine} • Line {line.line} • Winder {line.winderId}
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
            aria-label="Tutup modal"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {error && (
            <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs">
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Nomor MO Aktif Line Ini
              </label>
              <input
                type="text"
                value={form.moNumber}
                onChange={(e) => {
                  setError("");
                  setForm({ ...form, moNumber: e.target.value });
                }}
                placeholder="Contoh: MO-2026-014"
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Status Line
              </label>
              <select
                value={form.status}
                onChange={(e) => setForm({ ...form, status: e.target.value })}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
              >
                <option value="RUNNING">RUNNING (24 Jam Non-Stop)</option>
                <option value="STANDBY">STANDBY</option>
                <option value="PAUSED">PAUSED</option>
                <option value="MAINTENANCE">MAINTENANCE</option>
                <option value="COMPLETED">COMPLETED</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Kecepatan Set Konvensional
              </label>
              <select
                value={form.speedSetInch}
                onChange={(e) =>
                  setForm({ ...form, speedSetInch: Number(e.target.value) })
                }
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
              >
                {SPEED_OPTIONS.map((sp) => (
                  <option key={sp} value={sp}>
                    {sp} inch/menit ({inchPerMinToMeterPerMin(sp).toFixed(3)} m/min)
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Waktu Start (Meter 0)
              </label>
              <input
                type="datetime-local"
                value={form.startTimeLocal}
                onChange={(e) =>
                  setForm({ ...form, startTimeLocal: e.target.value })
                }
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
                required
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Waktu Cek Saat Ini
              </label>
              <input
                type="datetime-local"
                value={form.checkTimeLocal}
                onChange={(e) =>
                  setForm({ ...form, checkTimeLocal: e.target.value })
                }
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
                required
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Meter Saat Ini (m)
              </label>
              <input
                type="number"
                step="1"
                min="0"
                value={form.currentMeter}
                onChange={(e) =>
                  setForm({ ...form, currentMeter: e.target.value })
                }
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
                required
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Meter Target Normal (m)
              </label>
              <input
                type="number"
                step="1"
                min="1"
                value={form.targetMeter}
                onChange={(e) =>
                  setForm({ ...form, targetMeter: e.target.value })
                }
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
                required
              />
            </div>
          </div>

          <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-3">
            <label className="flex items-center gap-2.5 text-sm font-medium cursor-pointer">
              <input
                type="checkbox"
                checked={form.extendEnabled}
                onChange={(e) =>
                  setForm({ ...form, extendEnabled: e.target.checked })
                }
                className="w-4 h-4 rounded accent-indigo-600"
              />
              Extend Target Produksi (Tambah Meter)
            </label>

            {form.extendEnabled && (
              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                  Nilai Extend Target (meter tambahan)
                </label>
                <input
                  type="number"
                  step="1"
                  min="0"
                  value={form.extendMeters}
                  onChange={(e) =>
                    setForm({ ...form, extendMeters: e.target.value })
                  }
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm"
                  placeholder="Contoh: 1200"
                />
              </div>
            )}
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              Catatan Operator / Engineer
            </label>
            <input
              type="text"
              value={form.notes}
              onChange={(e) => setForm({ ...form, notes: e.target.value })}
              placeholder="Contoh: cek tension winder, ganti bobbin..."
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              disabled={isSaving}
              className="px-4 py-2 rounded-xl text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={isSaving}
              className="px-5 py-2 rounded-xl text-sm font-semibold bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white shadow-sm"
            >
              {isSaving ? "Menyimpan..." : "Simpan ke Supabase"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ============================================================================
// KOMPONEN MODAL INPUT MO BARU (PER LINE: L1, L2, L3)
// ============================================================================
function NewMoModal({
  lines,
  moHistory,
  initialLineId,
  isSaving,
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
      setError("Target meter harus lebih besar dari 0.");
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
    <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-lg shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 dark:border-slate-800">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              Launch MO Baru
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Nomor MO wajib unik — tidak boleh bentrok dengan MO aktif maupun riwayat
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
            aria-label="Tutup modal MO baru"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {error && (
            <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs">
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold mb-1">Line</label>
              <select
                value={form.lineCode}
                onChange={(e) => {
                  setError("");
                  setForm({ ...form, lineCode: e.target.value });
                }}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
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
              <label className="block text-xs font-semibold mb-1">
                Nomor MO
              </label>
              <input
                type="text"
                value={form.moNumber}
                onChange={(e) => {
                  setError("");
                  setForm({ ...form, moNumber: e.target.value });
                }}
                placeholder="Contoh: MO-2026-015"
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
                required
              />
            </div>

            <div>
              <label className="block text-xs font-semibold mb-1">
                Target Meter (m)
              </label>
              <input
                type="number"
                min="1"
                step="1"
                value={form.targetMeter}
                onChange={(e) =>
                  setForm({ ...form, targetMeter: e.target.value })
                }
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
                required
              />
            </div>

            <div>
              <label className="block text-xs font-semibold mb-1">
                Speed Set (in/min)
              </label>
              <select
                value={form.speedSetInch}
                onChange={(e) =>
                  setForm({ ...form, speedSetInch: Number(e.target.value) })
                }
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
              >
                {SPEED_OPTIONS.map((sp) => (
                  <option key={sp} value={sp}>
                    {sp} inch/menit
                  </option>
                ))}
              </select>
            </div>

            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold mb-1">
                Waktu Start
              </label>
              <input
                type="datetime-local"
                value={form.startTimeLocal}
                onChange={(e) =>
                  setForm({ ...form, startTimeLocal: e.target.value })
                }
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
                required
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold mb-1">
                Catatan
              </label>
              <input
                type="text"
                value={form.notes}
                onChange={(e) => setForm({ ...form, notes: e.target.value })}
                placeholder="Opsional: spesifikasi kabel / shift"
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              disabled={isSaving}
              className="px-4 py-2 rounded-xl text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={isSaving}
              className="px-5 py-2 rounded-xl text-sm font-semibold bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white shadow-sm"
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

  const [lines, setLines] = useState(() => createSeedData());
  const [moHistory, setMoHistory] = useState([]);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [realtimeStatus, setRealtimeStatus] = useState("CONNECTING");
  const [machineFilter, setMachineFilter] = useState("ALL");
  const [diagFilter, setDiagFilter] = useState("ALL");
  const [searchQuery, setSearchQuery] = useState("");
  const [editingLine, setEditingLine] = useState(null);
  const [showNewMoModal, setShowNewMoModal] = useState(false);
  const [newMoLineId, setNewMoLineId] = useState("M1-L1");
  const [toast, setToast] = useState(null);

  const showToast = useCallback((message, type = "ok") => {
    setToast({ message, type });
    window.clearTimeout(window.__prodToastTimer);
    window.__prodToastTimer = window.setTimeout(() => setToast(null), 4500);
  }, []);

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

    const standbyCount = enrichedLines.length - activeLines.length;

    return {
      activeCount: activeLines.length,
      standbyCount,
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

  const handleSaveLine = async (updated) => {
    if (!canEdit) {
      showToast("Akun viewer (bos) hanya memiliki akses baca.", "error");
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
      showToast(`Data ${updated.id} tersimpan ke Supabase.`);
    } catch (err) {
      console.error("Gagal simpan ke Supabase:", formatSupabaseError(err), err);
      const msg =
        err?.code === "23505"
          ? "Nomor MO sudah digunakan (ditolak database)."
          : formatSupabaseError(err);
      showToast(`Gagal simpan: ${msg}`, "error");
    } finally {
      setSaving(false);
    }
  };

  const handleCompleteMo = async (row) => {
    if (!canEdit) return;
    const labelMo = row.moNumber || "(tanpa nomor MO)";

    if (row.moNumber) {
      const dupErr = findDuplicateMoError({
        moNumber: row.moNumber,
        currentLineId: row.id,
        lines: [],
        moHistory,
      });
      if (dupErr) {
        showToast(`Dibatalkan: ${dupErr}`, "error");
        return;
      }
    }

    const ok = window.confirm(
      `Tandai MO ${labelMo} pada ${row.id} (${row.winderId}) sebagai SELESAI?\nLine lain pada winder yang sama tidak akan diubah.`
    );
    if (!ok) return;

    const nowIso = new Date().toISOString();
    try {
      setSaving(true);
      await recordMoHistory({
        mo_number: row.moNumber ? row.moNumber.trim() : `MO-${row.id}-${Date.now()}`,
        unit_label: row.id,
        linked_codes: [row.id],
        winder_id: row.winderId,
        set_speed_ipm: row.speedSetInch ? Number(row.speedSetInch) : null,
        total_meter: Number(row.currentMeter || 0),
        target_meter: Number(row.metrics.finalTargetMeter || DEFAULT_TARGET_METERS),
        started_at: row.startTime || nowIso,
        finished_at: nowIso,
        notes: row.notes || "MO selesai",
      });

      const resetPayload = {
        mo_number: null,
        started_at: nowIso,
        last_checked_at: nowIso,
        set_speed_ipm: 54,
        current_meter: 0,
        is_extended: false,
        extend_meters: 0,
        extend_reason: null,
      };

      try {
        await updateProductionLine(row.id, {
          ...resetPayload,
          status: "STANDBY",
        });
      } catch (standbyErr) {
        if (standbyErr?.code === "23514" || /status_check/i.test(standbyErr?.message || "")) {
          await updateProductionLine(row.id, {
            ...resetPayload,
            status: "PAUSED",
          });
        } else {
          throw standbyErr;
        }
      }

      await loadLines({ silent: true });
      showToast(`MO pada ${row.id} finish & masuk brankas riwayat.`);
    } catch (err) {
      console.error("Gagal selesaikan MO:", formatSupabaseError(err), err);
      const msg =
        err?.code === "23505"
          ? `Nomor MO "${labelMo}" sudah ada di Riwayat MO Selesai (arsip dibatalkan).`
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
      showToast(`MO ${moNumber} gaspol di ${lineCode}.`);
    } catch (err) {
      console.error("Gagal mulai MO baru:", formatSupabaseError(err), err);
      const msg =
        err?.code === "23505"
          ? "Nomor MO sudah digunakan (ditolak database)."
          : formatSupabaseError(err);
      showToast(`Gagal mulai MO: ${msg}`, "error");
    } finally {
      setSaving(false);
    }
  };

  const handleSimulateDrift = async () => {
    if (!canEdit) return;
    const nowIso = new Date().toISOString();
    try {
      setSaving(true);
      for (let i = 0; i < lines.length; i += 1) {
        const l = lines[i];
        if (!hasActiveMo(l)) continue;
        let nextMeter = l.currentMeter;
        let nextNote = l.notes || "";
        if (i % 3 === 0) {
          nextMeter = Math.round(l.currentMeter * 1.16);
          nextNote = "Simulasi lonjakan counter winder (+16%)";
        } else if (i % 4 === 0) {
          nextMeter = Math.round(l.currentMeter * 0.84);
          nextNote = "Simulasi slip / drift speed (-16%)";
        }
        await updateProductionLine(l.id, {
          last_checked_at: nowIso,
          current_meter: nextMeter,
          extend_reason: nextNote,
        });
      }
      await loadLines({ silent: true });
      showToast("Simulasi anomali tersimpan ke Supabase.");
    } catch (err) {
      showToast(`Gagal simulasi: ${formatSupabaseError(err)}`, "error");
    } finally {
      setSaving(false);
    }
  };

  const handleResetTargets = async () => {
    if (!canEdit) return;
    try {
      setSaving(true);
      await Promise.all(
        lines.map((l) =>
          updateProductionLine(l.id, {
            target_meter: DEFAULT_TARGET_METERS,
            is_extended: false,
            extend_meters: 0,
            extend_reason: "Reset target normal",
          })
        )
      );
      await loadLines({ silent: true });
      showToast("Target 15 line di-reset ke 7360 m di Supabase.");
    } catch (err) {
      showToast(`Gagal reset: ${formatSupabaseError(err)}`, "error");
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
      "ETA_Aktual",
      "ETA_Set",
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
        active && m.etaActualMs ? new Date(m.etaActualMs).toISOString() : "-",
        active && m.etaSetMs ? new Date(m.etaSetMs).toISOString() : "-",
        `"${m.diagnosticLabel}"`,
        `"${(r.notes || "").replace(/"/g, '""')}"`,
      ].join(",");
    });

    const csvContent = [headers.join(","), ...rowsCsv].join("\n");
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `jadwal-produksi-composite-core-${new Date()
      .toISOString()
      .slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    showToast("File CSV berhasil diunduh.");
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 selection:bg-indigo-500/30">
      <header className="sticky top-0 z-30 bg-slate-950/85 backdrop-blur-xl border-b border-slate-800/90">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-3.5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div className="flex items-start sm:items-center gap-3">
            <div className="p-2.5 rounded-xl bg-gradient-to-br from-indigo-500 via-violet-600 to-fuchsia-600 text-white shadow-lg shadow-indigo-950/60">
              <Factory className="w-6 h-6" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-lg sm:text-xl font-black tracking-tight bg-gradient-to-r from-white via-slate-100 to-indigo-300 bg-clip-text text-transparent">
                  COMPOSITE CORE COMMAND DECK
                </h1>
                <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                  <Radio className="w-3 h-3" />
                  {realtimeStatus}
                </span>
                <span
                  className={`px-2 py-0.5 text-[11px] font-bold rounded-full uppercase tracking-wider ${
                    canEdit
                      ? "bg-indigo-500/20 text-indigo-300 border border-indigo-400/30"
                      : "bg-slate-800 text-slate-300 border border-slate-700"
                  }`}
                >
                  {userRole}
                </span>
              </div>
              <p className="text-xs text-slate-400">
                {userEmail ? `${userEmail} • ` : ""}5 Mesin • 15 Line • Winder W1–W10 • Live Tick 60s
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => loadLines({ silent: false })}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-slate-900 hover:bg-slate-800 text-slate-200 border border-slate-700 transition"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`}
              />
              Sync
            </button>
            {canEdit && (
              <>
                <button
                  onClick={() => {
                    setNewMoLineId(lines[0]?.id || "M1-L1");
                    setShowNewMoModal(true);
                  }}
                  disabled={saving}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-emerald-500 hover:bg-emerald-400 text-slate-950 shadow-sm disabled:opacity-50 transition"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Launch MO
                </button>
                <button
                  onClick={handleSimulateDrift}
                  disabled={saving}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/30 disabled:opacity-50 transition"
                >
                  <Zap className="w-3.5 h-3.5" />
                  Drill Anomali
                </button>
                <button
                  onClick={handleResetTargets}
                  disabled={saving}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-slate-900 hover:bg-slate-800 text-slate-200 border border-slate-700 disabled:opacity-50 transition"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Reset Target
                </button>
              </>
            )}
            <button
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-indigo-600 hover:bg-indigo-500 text-white shadow-sm transition"
            >
              <Download className="w-3.5 h-3.5" />
              Dump CSV
            </button>
            {typeof onLogout === "function" && (
              <button
                onClick={onLogout}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-rose-500/15 hover:bg-rose-600 text-rose-300 hover:text-white border border-rose-500/30 transition"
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
          className={`fixed bottom-5 right-5 z-50 text-white text-xs font-medium px-4 py-3 rounded-xl shadow-xl flex items-center gap-2 max-w-md border ${
            toast.type === "error"
              ? "bg-rose-950 border-rose-500/50 text-rose-200"
              : "bg-slate-900 border-indigo-500/40"
          }`}
        >
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>{toast.message}</span>
        </div>
      )}

      <main className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-6">
        <section className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-5 shadow-sm relative overflow-hidden">
            <div className="flex items-center justify-between text-slate-400 text-xs font-medium mb-2">
              <span>Line Ngegas / Standby</span>
              <Activity className="w-4 h-4 text-emerald-400" />
            </div>
            <div className="text-2xl font-black text-white">
              {kpis.activeCount}{" "}
              <span className="text-sm font-normal text-slate-400">
                / {kpis.totalCount} aktif
              </span>
            </div>
            <p className="text-xs text-slate-400 mt-1">
              {kpis.standbyCount} line standby menunggu MO
            </p>
          </div>

          <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-5 shadow-sm">
            <div className="flex items-center justify-between text-slate-400 text-xs font-medium mb-2">
              <span>Window Finish Terdekat</span>
              <Clock className="w-4 h-4 text-indigo-400" />
            </div>
            <div className="text-sm font-bold text-white">
              {kpis.earliest
                ? `${kpis.earliest.id}: ${formatDateTimeId(kpis.earliest.eta)}`
                : "Belum ada MO aktif"}
            </div>
            <div className="text-xs text-slate-400 mt-1">
              Ekor:{" "}
              {kpis.latest
                ? `${kpis.latest.id} (${formatDateTimeId(kpis.latest.eta)})`
                : "-"}
            </div>
          </div>

          <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-5 shadow-sm">
            <div className="flex items-center justify-between text-slate-400 text-xs font-medium mb-2">
              <span>Avg Deviasi Pace</span>
              <Gauge className="w-4 h-4 text-amber-400" />
            </div>
            <div className="text-2xl font-black text-white">
              {kpis.avgVariance >= 0 ? "+" : ""}
              {kpis.avgVariance.toFixed(1)}%
            </div>
            <p className="text-xs text-slate-400 mt-1">
              VS kecepatan set konvensional
            </p>
          </div>

          <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-5 shadow-sm">
            <div className="flex items-center justify-between text-slate-400 text-xs font-medium mb-2">
              <span>Red Alert Winder</span>
              <AlertTriangle className="w-4 h-4 text-rose-400" />
            </div>
            <div className="text-2xl font-black text-rose-400">
              {kpis.anomalyCount} Alert
            </div>
            <p className="text-xs text-slate-400 mt-1">
              Deviasi ≥12% pada line yang jalan
            </p>
          </div>
        </section>

        {/* RADAR UTAMA: MONITORING DETAIL 5 MESIN × 3 LINE */}
        <section className="bg-slate-900/95 border border-slate-800 rounded-2xl shadow-xl overflow-hidden">
          <div className="p-4 sm:p-5 border-b border-slate-800 bg-gradient-to-r from-slate-900 via-slate-900 to-indigo-950/50 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <span className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse" />
                <h2 className="text-base font-extrabold tracking-tight text-white">
                  Radar Line — 5 Mesin × 3 Line (15 Line)
                </h2>
              </div>
              <p className="text-xs text-slate-400 mt-0.5">
                {canEdit
                  ? "Tiap line pegang MO sendiri (L2 & L3 boleh beda MO, dilarang kembar). Line STANDBY terkunci untuk Edit—langsung gas + MO."
                  : "Mode Intip Eksekutif: live feed baca saja tanpa intervensi."}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Filter MO, M1-L1, W1..."
                  className="pl-9 pr-3 py-1.5 rounded-xl border border-slate-700 bg-slate-950 text-slate-100 placeholder:text-slate-500 text-xs w-48 focus:outline-none focus:border-indigo-500"
                />
              </div>

              <div className="inline-flex items-center gap-1 bg-slate-950 border border-slate-800 p-1 rounded-xl">
                {["ALL", ...MACHINES].map((m) => (
                  <button
                    key={m}
                    onClick={() => setMachineFilter(m)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition ${
                      machineFilter === m
                        ? "bg-indigo-600 text-white shadow-xs"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {m === "ALL" ? "All" : m}
                  </button>
                ))}
              </div>

              <select
                value={diagFilter}
                onChange={(e) => setDiagFilter(e.target.value)}
                className="rounded-xl border border-slate-700 bg-slate-950 text-slate-200 px-3 py-1.5 text-xs font-medium"
              >
                <option value="ALL">Semua Sinyal</option>
                <option value="ALERT">Red Alert Saja</option>
                <option value="EXTEND">Extend Target Saja</option>
              </select>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-950/70 text-slate-400 border-b border-slate-800 uppercase tracking-wider text-[10px]">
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
              <tbody className="divide-y divide-slate-800/80">
                {filteredLines.map((row) => {
                  const active = hasActiveMo(row);
                  const m = row.metrics;
                  const statusLabel = row.status === "PAUSED" ? "STANDBY" : row.status;

                  return (
                    <tr
                      key={row.id}
                      className={`transition ${
                        active
                          ? "hover:bg-slate-800/50"
                          : "bg-slate-950/35 hover:bg-slate-800/30"
                      }`}
                    >
                      <td className="py-3 px-3 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono font-bold text-white">
                            {row.id}
                          </span>
                          {row.isSharedWinder && (
                            <span className="px-1.5 py-0.5 text-[10px] font-semibold rounded bg-amber-500/15 text-amber-300 border border-amber-500/30">
                              Twin Winder
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] font-mono text-indigo-400 font-medium mt-0.5">
                          {active ? row.moNumber : "NO-MO • IDLE"}
                        </div>
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`w-2 h-2 rounded-full ${
                              active
                                ? "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]"
                                : "bg-slate-600"
                            }`}
                          />
                          <span className="font-semibold text-slate-100">
                            {statusLabel}
                          </span>
                        </div>
                        <div className="text-[11px] font-mono text-slate-400">
                          {row.winderId}
                        </div>
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap text-slate-300">
                        {active ? (
                          <>
                            <div>Start: {formatDateTimeId(row.startTime)}</div>
                            <div className="text-[11px] text-slate-500">
                              Cek: {formatDateTimeId(row.checkTime)}
                            </div>
                          </>
                        ) : (
                          <span className="text-slate-600">-</span>
                        )}
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <div className="font-bold text-white">
                          {Number(row.currentMeter || 0).toLocaleString("id-ID")} m
                        </div>
                        <div className="text-[11px] text-slate-400">
                          Target: {m.finalTargetMeter.toLocaleString("id-ID")} m
                          {active && row.extendEnabled && (
                            <span className="ml-1 text-indigo-400 font-semibold">
                              (+{row.extendMeters})
                            </span>
                          )}
                        </div>
                        <div className="w-24 h-1.5 bg-slate-800 rounded-full mt-1 overflow-hidden">
                          <div
                            className="h-full bg-gradient-to-r from-indigo-500 to-emerald-400 rounded-full"
                            style={{ width: `${active ? m.progressPct : 0}%` }}
                          />
                        </div>
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        {active && m.liveMeterEstimate !== null ? (
                          <>
                            <div className="font-bold text-emerald-300">
                              {Math.round(m.liveMeterEstimate).toLocaleString("id-ID")} m
                            </div>
                            <div className="text-[11px] text-slate-500">
                              Set: {Math.round(m.expectedMeterAtCheck).toLocaleString("id-ID")} m
                            </div>
                          </>
                        ) : (
                          <span className="text-slate-600">-</span>
                        )}
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap font-mono">
                        {active && row.speedSetInch ? (
                          <>
                            <div className="text-slate-200">{row.speedSetInch} in/m</div>
                            <div className="text-[11px] text-slate-500">
                              {m.speedSetMpm?.toFixed(3)} m/m
                            </div>
                          </>
                        ) : (
                          <span className="text-slate-600">-</span>
                        )}
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap font-mono">
                        {active && m.actualIpm !== null ? (
                          <>
                            <div className="text-slate-200">{m.actualIpm.toFixed(1)} in/m</div>
                            <div className="text-[11px] text-slate-500">
                              {m.actualMpm?.toFixed(3)} m/m
                            </div>
                          </>
                        ) : (
                          <span className="text-slate-600">-</span>
                        )}
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap font-mono">
                        {active ? (
                          <span
                            className={`inline-flex items-center gap-0.5 font-bold ${
                              m.variancePct >= 0
                                ? "text-amber-400"
                                : "text-sky-400"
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
                          <span className="text-slate-600">-</span>
                        )}
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        {active && m.etaActualMs ? (
                          <>
                            <div className="font-semibold text-white">
                              {formatDateTimeId(m.etaActualMs)}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              Set: {m.etaSetMs ? formatDateTimeId(m.etaSetMs) : "-"}
                            </div>
                          </>
                        ) : (
                          <span className="text-slate-600">-</span>
                        )}
                      </td>
                      <td className="py-3 px-3 max-w-[210px]">
                        <span
                          className={`inline-flex items-center px-2 py-1 rounded-lg text-[11px] font-semibold border ${
                            !active
                              ? "bg-slate-800/80 text-slate-400 border-slate-700"
                              : m.diagnosticSeverity === "alert"
                              ? "bg-rose-500/15 text-rose-300 border-rose-500/30"
                              : m.diagnosticSeverity === "warn"
                              ? "bg-amber-500/15 text-amber-300 border-amber-500/30"
                              : "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                          }`}
                        >
                          {m.diagnosticLabel}
                        </span>
                        {active && row.notes && (
                          <div className="text-[11px] text-slate-400 mt-1 truncate">
                            {row.notes}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3 text-right whitespace-nowrap space-x-1">
                        {canEdit ? (
                          active ? (
                            <>
                              <button
                                onClick={() => setEditingLine(row)}
                                disabled={saving}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-indigo-600 text-slate-200 hover:text-white text-xs font-semibold transition"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                                Edit
                              </button>
                              <button
                                onClick={() => handleCompleteMo(row)}
                                disabled={saving}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500 text-emerald-300 hover:text-slate-950 border border-emerald-500/30 text-xs font-semibold transition"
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
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-indigo-500/15 hover:bg-indigo-500 text-indigo-300 hover:text-white border border-indigo-500/30 text-xs font-semibold transition"
                            >
                              <Plus className="w-3.5 h-3.5" />
                              + MO
                            </button>
                          )
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 text-slate-500 text-xs font-medium">
                            <Lock className="w-3.5 h-3.5" />
                            Locked
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <EtaComparisonChart rows={enrichedLines} nowTick={nowTick} />
          <MachineVarianceChart rows={enrichedLines} />
        </section>

        <section className="bg-slate-900/95 border border-slate-800 rounded-2xl shadow-sm overflow-hidden">
          <div className="p-4 sm:p-5 border-b border-slate-800 flex items-center gap-2">
            <History className="w-5 h-5 text-indigo-400" />
            <div>
              <h2 className="text-base font-bold text-white">
                Brankas MO Selesai
              </h2>
              <p className="text-xs text-slate-400">
                Arsip permanen dari <code>mo_history</code> — satu MO, satu rekor.
              </p>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-950/70 text-slate-400 border-b border-slate-800 uppercase tracking-wider text-[10px]">
                  <th className="py-2.5 px-3 font-semibold">No. MO</th>
                  <th className="py-2.5 px-3 font-semibold">Line</th>
                  <th className="py-2.5 px-3 font-semibold">Winder</th>
                  <th className="py-2.5 px-3 font-semibold">Meter / Target</th>
                  <th className="py-2.5 px-3 font-semibold">Speed Set</th>
                  <th className="py-2.5 px-3 font-semibold">Finish</th>
                  <th className="py-2.5 px-3 font-semibold">Catatan</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {moHistory.length === 0 ? (
                  <tr>
                    <td
                      colSpan={7}
                      className="py-6 px-4 text-center text-slate-500"
                    >
                      Belum ada MO yang masuk brankas riwayat.
                    </td>
                  </tr>
                ) : (
                  moHistory.map((h) => (
                    <tr key={h.id} className="hover:bg-slate-800/40">
                      <td className="py-2.5 px-3 font-mono font-semibold text-indigo-300">
                        {h.mo_number}
                      </td>
                      <td className="py-2.5 px-3 font-mono text-slate-200">
                        {h.unit_label}
                      </td>
                      <td className="py-2.5 px-3 font-mono text-slate-400">
                        {h.winder_id
                          ? String(h.winder_id).match(/^W(10|[1-9])/i)?.[0]?.toUpperCase() || h.winder_id
                          : "-"}
                      </td>
                      <td className="py-2.5 px-3 text-slate-200">
                        {Number(h.total_meter || 0).toLocaleString("id-ID")} /{" "}
                        {Number(h.target_meter || 0).toLocaleString("id-ID")} m
                      </td>
                      <td className="py-2.5 px-3 font-mono text-slate-300">
                        {h.set_speed_ipm ? `${h.set_speed_ipm} in/m` : "-"}
                      </td>
                      <td className="py-2.5 px-3 text-slate-300">
                        {formatDateTimeId(h.finished_at)}
                      </td>
                      <td className="py-2.5 px-3 text-slate-400">
                        {h.notes || "-"}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>

        <footer className="bg-slate-900/80 border border-slate-800 rounded-2xl p-4 text-xs text-slate-400 flex items-start gap-2.5">
          <Info className="w-4 h-4 text-indigo-400 shrink-0 mt-0.5" />
          <div>
            <strong className="text-slate-200">Telemetry Note:</strong>{" "}
            Sinkronisasi realtime via Supabase <code>production_lines</code>, tick kalkulasi <code>Meter Live/Set</code> tiap 60 detik, dan proteksi MO unik di UI + PostgreSQL.
          </div>
        </footer>
      </main>

      {editingLine && canEdit && (
        <EditLineModal
          line={editingLine}
          lines={lines}
          moHistory={moHistory}
          isSaving={saving}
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
          onClose={() => setShowNewMoModal(false)}
          onSubmit={handleStartNewMo}
        />
      )}
    </div>
  );
}