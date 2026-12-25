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
  LayoutGrid,
  Table2,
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
      diagnosticLabel: "STANDBY",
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
  let diagnosticLabel = "OK";
  let diagnosticSeverity = "ok";

  const absVar = Math.abs(variancePct);
  if (absVar >= 12) {
    diagnosticType = variancePct > 0 ? "COUNTER_CALIBRATION" : "SPEED_DRIFT";
    diagnosticLabel = variancePct > 0 ? "Counter +" : "Drift -";
    diagnosticSeverity = "alert";
  } else if (absVar >= 5) {
    diagnosticType = variancePct > 0 ? "COUNTER_WARN" : "SPEED_WARN";
    diagnosticLabel = variancePct > 0 ? "Cek Winder +" : "Cek Speed -";
    diagnosticSeverity = "warn";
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
        <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
          Sisa ETA (Jam)
        </h3>
        <div className="flex items-center gap-3 text-[11px] text-slate-500">
          <span className="inline-flex items-center gap-1">
            <span className="w-2 h-2 rounded-full bg-indigo-600" />
            Aktual
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-2 h-2 rounded-full bg-slate-400" />
            Set
          </span>
        </div>
      </div>

      {chartData.length === 0 ? (
        <div className="py-10 text-center text-xs text-slate-400">-</div>
      ) : (
        <div className="space-y-2.5 max-h-[320px] overflow-y-auto pr-1">
          {chartData.map((d) => {
            const actualPct = Math.min(100, (d.actualHoursFromNow / maxHours) * 100);
            const setPct = Math.min(100, (d.setHoursFromNow / maxHours) * 100);
            const isDelayed = d.actualHoursFromNow > d.setHoursFromNow + 1.5;

            return (
              <div key={d.id} className="text-xs">
                <div className="flex items-center justify-between mb-1">
                  <span className="font-mono font-semibold text-slate-700 dark:text-slate-200">
                    {d.id}
                  </span>
                  <span className="font-mono text-[11px] text-slate-500">
                    <strong className={isDelayed ? "text-rose-600" : "text-indigo-600"}>
                      {d.actualHoursFromNow.toFixed(1)}j
                    </strong>{" "}
                    / {d.setHoursFromNow.toFixed(1)}j
                  </span>
                </div>
                <div className="relative h-3.5 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
                  <div
                    className="absolute top-0 left-0 h-full bg-slate-400/50 rounded-full"
                    style={{ width: `${setPct}%` }}
                  />
                  <div
                    className={`relative h-full rounded-full ${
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
          Variansi Meter / Speed per Mesin
        </h3>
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
                  {s.machine}{" "}
                  <span className="text-slate-400 font-normal">({s.count})</span>
                </span>
                <span className="font-mono text-slate-600 dark:text-slate-300">
                  <strong
                    className={
                      Math.abs(s.avgVar) >= 10
                        ? "text-amber-600"
                        : "text-emerald-600"
                    }
                  >
                    {s.avgVar >= 0 ? "+" : ""}
                    {s.avgVar.toFixed(1)}%
                  </strong>
                </span>
              </div>

              <div className="relative h-4 bg-slate-100 dark:bg-slate-800 rounded-lg overflow-hidden">
                <div
                  className="absolute top-0 bottom-0 w-px bg-slate-400 z-10"
                  style={{ left: `${halfWidth}%` }}
                />
                <div
                  className={`absolute top-1 bottom-1 rounded ${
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
      setError("Format waktu tidak valid.");
      return;
    }
    if (checkMs <= startMs) {
      setError("Waktu cek harus > waktu start.");
      return;
    }
    if (meter < 0 || target <= 0 || (form.extendEnabled && extMeters < 0)) {
      setError("Nilai meter tidak valid.");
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
            <h2 className="text-base font-bold">{line.id} • {line.winderId}</h2>
            <p className="text-xs text-slate-500">Update MO & meter</p>
          </div>
          <button onClick={onClose} className="p-2 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800">
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {error && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs">
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold mb-1">No. MO</label>
              <input
                type="text"
                value={form.moNumber}
                onChange={(e) => {
                  setError("");
                  setForm({ ...form, moNumber: e.target.value });
                }}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold mb-1">Status</label>
              <select
                value={form.status}
                onChange={(e) => setForm({ ...form, status: e.target.value })}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
              >
                <option value="RUNNING">RUNNING</option>
                <option value="STANDBY">STANDBY</option>
                <option value="PAUSED">PAUSED</option>
                <option value="MAINTENANCE">MAINTENANCE</option>
                <option value="COMPLETED">COMPLETED</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold mb-1">Speed Set (in/m)</label>
              <select
                value={form.speedSetInch}
                onChange={(e) => setForm({ ...form, speedSetInch: Number(e.target.value) })}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
              >
                {SPEED_OPTIONS.map((sp) => (
                  <option key={sp} value={sp}>{sp} in/m</option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold mb-1">Meter Saat Ini (m)</label>
              <input
                type="number"
                min="0"
                value={form.currentMeter}
                onChange={(e) => setForm({ ...form, currentMeter: e.target.value })}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
                required
              />
            </div>

            <div>
              <label className="block text-xs font-semibold mb-1">Start</label>
              <input
                type="datetime-local"
                value={form.startTimeLocal}
                onChange={(e) => setForm({ ...form, startTimeLocal: e.target.value })}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
                required
              />
            </div>

            <div>
              <label className="block text-xs font-semibold mb-1">Cek</label>
              <input
                type="datetime-local"
                value={form.checkTimeLocal}
                onChange={(e) => setForm({ ...form, checkTimeLocal: e.target.value })}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
                required
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold mb-1">Target Meter (m)</label>
              <input
                type="number"
                min="1"
                value={form.targetMeter}
                onChange={(e) => setForm({ ...form, targetMeter: e.target.value })}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
                required
              />
            </div>
          </div>

          <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-2.5">
            <label className="flex items-center gap-2 text-sm font-medium cursor-pointer">
              <input
                type="checkbox"
                checked={form.extendEnabled}
                onChange={(e) => setForm({ ...form, extendEnabled: e.target.checked })}
                className="w-4 h-4 accent-indigo-600"
              />
              Extend Target
            </label>
            {form.extendEnabled && (
              <input
                type="number"
                min="0"
                value={form.extendMeters}
                onChange={(e) => setForm({ ...form, extendMeters: e.target.value })}
                placeholder="Tambah meter"
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm"
              />
            )}
          </div>

          <input
            type="text"
            value={form.notes}
            onChange={(e) => setForm({ ...form, notes: e.target.value })}
            placeholder="Catatan (opsional)"
            className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
          />

          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={onClose} disabled={isSaving} className="px-4 py-2 rounded-xl text-sm">
              Batal
            </button>
            <button
              type="submit"
              disabled={isSaving}
              className="px-5 py-2 rounded-xl text-sm font-semibold bg-indigo-600 hover:bg-indigo-700 text-white"
            >
              {isSaving ? "Menyimpan..." : "Simpan"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ============================================================================
// KOMPONEN MODAL INPUT MO BARU
// ============================================================================
function NewMoModal({ lines, moHistory, initialLineId, isSaving, onClose, onSubmit }) {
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
      setError("No. MO wajib diisi.");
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
      targetMeter: Number(form.targetMeter),
      speedSetInch: Number(form.speedSetInch),
      startTime: new Date(form.startTimeLocal).toISOString(),
      notes: form.notes.trim(),
    });
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-lg shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 dark:border-slate-800">
          <h2 className="text-base font-bold">MO Baru</h2>
          <button onClick={onClose} className="p-2 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800">
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {error && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs">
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
                    {l.id} ({l.winderId})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold mb-1">No. MO</label>
              <input
                type="text"
                value={form.moNumber}
                onChange={(e) => {
                  setError("");
                  setForm({ ...form, moNumber: e.target.value });
                }}
                placeholder="MO-2026-..."
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
                required
              />
            </div>

            <div>
              <label className="block text-xs font-semibold mb-1">Target (m)</label>
              <input
                type="number"
                min="1"
                value={form.targetMeter}
                onChange={(e) => setForm({ ...form, targetMeter: e.target.value })}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
                required
              />
            </div>

            <div>
              <label className="block text-xs font-semibold mb-1">Speed (in/m)</label>
              <select
                value={form.speedSetInch}
                onChange={(e) => setForm({ ...form, speedSetInch: Number(e.target.value) })}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
              >
                {SPEED_OPTIONS.map((sp) => (
                  <option key={sp} value={sp}>{sp} in/m</option>
                ))}
              </select>
            </div>

            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold mb-1">Start</label>
              <input
                type="datetime-local"
                value={form.startTimeLocal}
                onChange={(e) => setForm({ ...form, startTimeLocal: e.target.value })}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
                required
              />
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={onClose} disabled={isSaving} className="px-4 py-2 rounded-xl text-sm">
              Batal
            </button>
            <button
              type="submit"
              disabled={isSaving}
              className="px-5 py-2 rounded-xl text-sm font-semibold bg-emerald-600 hover:bg-emerald-700 text-white"
            >
              {isSaving ? "Memulai..." : "Mulai"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ============================================================================
// KARTU RINGKAS PER LINE (GRID VIEW)
// ============================================================================
function LineCard({ row, canEdit, saving, onEdit, onComplete, onNewMo }) {
  const active = hasActiveMo(row);
  const m = row.metrics;
  const statusLabel = row.status === "PAUSED" ? "STANDBY" : row.status;

  return (
    <div
      className={`rounded-2xl border p-4 transition shadow-xs ${
        active
          ? "bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800"
          : "bg-slate-50/80 dark:bg-slate-900/50 border-slate-200/80 dark:border-slate-800/80"
      }`}
    >
      <div className="flex items-start justify-between gap-2 mb-3">
        <div>
          <div className="flex items-center gap-1.5">
            <span className="font-mono text-sm font-bold">{row.id}</span>
            <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-mono text-[10px] font-semibold text-slate-600 dark:text-slate-300">
              {row.winderId}
            </span>
            {row.isSharedWinder && (
              <span className="px-1.5 py-0.5 rounded bg-indigo-50 dark:bg-indigo-950/60 text-[10px] font-medium text-indigo-600 dark:text-indigo-300">
                Share
              </span>
            )}
          </div>
          <div className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 mt-0.5 truncate max-w-[175px]">
            {active ? row.moNumber : "STANDBY"}
          </div>
        </div>

        <span
          className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
            active
              ? m.diagnosticSeverity === "alert"
                ? "bg-rose-100 text-rose-700"
                : m.diagnosticSeverity === "warn"
                ? "bg-amber-100 text-amber-800"
                : "bg-emerald-100 text-emerald-700"
              : "bg-slate-200 dark:bg-slate-800 text-slate-500"
          }`}
        >
          {active ? `${m.variancePct >= 0 ? "+" : ""}${m.variancePct.toFixed(1)}%` : statusLabel}
        </span>
      </div>

      {/* Progress */}
      <div className="mb-3">
        <div className="flex items-baseline justify-between text-xs mb-1">
          <span className="font-bold">
            {Number(row.currentMeter || 0).toLocaleString("id-ID")} m
          </span>
          <span className="text-[11px] text-slate-400">
            / {m.finalTargetMeter.toLocaleString("id-ID")} m
          </span>
        </div>
        <div className="h-2 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
          <div
            className={`h-full rounded-full transition-all ${
              active ? "bg-indigo-600" : "bg-slate-300 dark:bg-slate-700"
            }`}
            style={{ width: `${active ? m.progressPct : 0}%` }}
          />
        </div>
      </div>

      {/* Metrik 2x2 ringkas */}
      <div className="grid grid-cols-2 gap-2 text-[11px] mb-3">
        <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 px-2.5 py-1.5">
          <div className="text-slate-400">Live / Set</div>
          <div className="font-mono font-semibold truncate">
            {active && m.liveMeterEstimate !== null
              ? `${Math.round(m.liveMeterEstimate).toLocaleString("id-ID")} / ${Math.round(m.expectedMeterAtCheck).toLocaleString("id-ID")}`
              : "-"}
          </div>
        </div>
        <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 px-2.5 py-1.5">
          <div className="text-slate-400">ETA / Set</div>
          <div className="font-mono font-semibold truncate">
            {active && m.etaActualMs
              ? `${formatDateTimeId(m.etaActualMs)}`
              : "-"}
          </div>
        </div>
        <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 px-2.5 py-1.5">
          <div className="text-slate-400">Speed</div>
          <div className="font-mono font-semibold">
            {active && row.speedSetInch ? `${row.speedSetInch} in/m` : "-"}
          </div>
        </div>
        <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 px-2.5 py-1.5">
          <div className="text-slate-400">Start</div>
          <div className="font-mono font-semibold truncate">
            {active ? formatDateTimeId(row.startTime) : "-"}
          </div>
        </div>
      </div>

      {/* Aksi */}
      <div className="flex items-center justify-end gap-1.5 pt-2 border-t border-slate-100 dark:border-slate-800">
        {canEdit ? (
          active ? (
            <>
              <button
                onClick={() => onEdit(row)}
                disabled={saving}
                className="flex-1 inline-flex items-center justify-center gap-1 py-1.5 rounded-lg bg-slate-100 hover:bg-indigo-600 hover:text-white text-slate-700 dark:bg-slate-800 dark:text-slate-200 text-xs font-semibold transition"
              >
                <Edit3 className="w-3.5 h-3.5" />
                Edit
              </button>
              <button
                onClick={() => onComplete(row)}
                disabled={saving}
                className="flex-1 inline-flex items-center justify-center gap-1 py-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-600 hover:text-white text-emerald-700 text-xs font-semibold transition"
              >
                <CheckSquare className="w-3.5 h-3.5" />
                Selesai
              </button>
            </>
          ) : (
            <button
              onClick={() => onNewMo(row.id)}
              disabled={saving}
              className="w-full inline-flex items-center justify-center gap-1 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold transition"
            >
              <Plus className="w-3.5 h-3.5" />
              MO
            </button>
          )
        ) : (
          <span className="w-full inline-flex items-center justify-center gap-1 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-400 text-xs">
            <Lock className="w-3.5 h-3.5" />
            Read-only
          </span>
        )}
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
  const [viewMode, setViewMode] = useState("GRID"); // GRID | TABLE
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
          r.winderId.toLowerCase().includes(q);
        if (!match) return false;
      }
      return true;
    });
  }, [enrichedLines, machineFilter, diagFilter, searchQuery]);

  const groupedByMachine = useMemo(() => {
    const targetMachines = machineFilter === "ALL" ? MACHINES : [machineFilter];
    return targetMachines.map((m) => ({
      machine: m,
      rows: filteredLines.filter((r) => r.machine === m),
    }));
  }, [filteredLines, machineFilter]);

  const handleSaveLine = async (updated) => {
    if (!canEdit) return;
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
      showToast(`${updated.id} tersimpan.`);
    } catch (err) {
      showToast(`Gagal simpan: ${formatSupabaseError(err)}`, "error");
    } finally {
      setSaving(false);
    }
  };

  const handleCompleteMo = async (row) => {
    if (!canEdit) return;
    const labelMo = row.moNumber || "(tanpa MO)";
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

    if (!window.confirm(`Selesaikan MO ${labelMo} di ${row.id}?`)) return;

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
        await updateProductionLine(row.id, { ...resetPayload, status: "STANDBY" });
      } catch (standbyErr) {
        if (standbyErr?.code === "23514" || /status_check/i.test(standbyErr?.message || "")) {
          await updateProductionLine(row.id, { ...resetPayload, status: "PAUSED" });
        } else {
          throw standbyErr;
        }
      }

      await loadLines({ silent: true });
      showToast(`${row.id} selesai & diarsipkan.`);
    } catch (err) {
      showToast(`Gagal selesaikan MO: ${formatSupabaseError(err)}`, "error");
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
        extend_reason: notes || null,
      });
      await loadLines({ silent: true });
      setShowNewMoModal(false);
      showToast(`MO ${moNumber} aktif di ${lineCode}.`);
    } catch (err) {
      showToast(`Gagal mulai MO: ${formatSupabaseError(err)}`, "error");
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
        if (i % 3 === 0) nextMeter = Math.round(l.currentMeter * 1.16);
        else if (i % 4 === 0) nextMeter = Math.round(l.currentMeter * 0.84);
        await updateProductionLine(l.id, {
          last_checked_at: nowIso,
          current_meter: nextMeter,
        });
      }
      await loadLines({ silent: true });
      showToast("Simulasi selesai.");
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
          })
        )
      );
      await loadLines({ silent: true });
      showToast("Target di-reset.");
    } catch (err) {
      showToast(`Gagal reset: ${formatSupabaseError(err)}`, "error");
    } finally {
      setSaving(false);
    }
  };

  const handleExportCsv = () => {
    const headers = [
      "Line",
      "MO",
      "Winder",
      "Status",
      "Meter",
      "Live_Est",
      "Target",
      "Speed",
      "Variansi_Pct",
      "ETA_Aktual",
      "ETA_Set",
    ];
    const rowsCsv = enrichedLines.map((r) => {
      const active = hasActiveMo(r);
      const m = r.metrics;
      return [
        r.id,
        `"${(r.moNumber || "").replace(/"/g, '""')}"`,
        r.winderId,
        r.status,
        r.currentMeter,
        active && m.liveMeterEstimate !== null ? Math.round(m.liveMeterEstimate) : "-",
        m.finalTargetMeter,
        active && r.speedSetInch ? r.speedSetInch : "-",
        active ? m.variancePct.toFixed(1) : "-",
        active && m.etaActualMs ? new Date(m.etaActualMs).toISOString() : "-",
        active && m.etaSetMs ? new Date(m.etaSetMs).toISOString() : "-",
      ].join(",");
    });
    const blob = new Blob([[headers.join(","), ...rowsCsv].join("\n")], {
      type: "text/csv;charset=utf-8;",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `composite-core-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      <header className="sticky top-0 z-30 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-b border-slate-200 dark:border-slate-800">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-3 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-xl bg-indigo-600 text-white">
              <Factory className="w-5 h-5" />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-lg font-bold tracking-tight">Composite Core</h1>
              <span className="px-2 py-0.5 text-[11px] font-semibold rounded-full bg-emerald-100 text-emerald-800">
                {realtimeStatus}
              </span>
              <span className="px-2 py-0.5 text-[11px] font-semibold rounded-full uppercase bg-indigo-100 text-indigo-800">
                {userRole}
              </span>
              {userEmail && (
                <span className="text-xs text-slate-400 hidden sm:inline">
                  {userEmail}
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => loadLines({ silent: false })}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-white border border-slate-300 dark:bg-slate-800 dark:border-slate-700"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
              Refresh
            </button>
            {canEdit && (
              <>
                <button
                  onClick={() => {
                    setNewMoLineId(lines[0]?.id || "M1-L1");
                    setShowNewMoModal(true);
                  }}
                  disabled={saving}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white"
                >
                  <Plus className="w-3.5 h-3.5" />
                  MO Baru
                </button>
                <button
                  onClick={handleSimulateDrift}
                  disabled={saving}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-amber-50 text-amber-800 border border-amber-200"
                >
                  <AlertTriangle className="w-3.5 h-3.5" />
                  Simulasi
                </button>
                <button
                  onClick={handleResetTargets}
                  disabled={saving}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-white border border-slate-300 dark:bg-slate-800 dark:border-slate-700"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Reset
                </button>
              </>
            )}
            <button
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 text-white"
            >
              <Download className="w-3.5 h-3.5" />
              CSV
            </button>
            {typeof onLogout === "function" && (
              <button
                onClick={onLogout}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-rose-50 text-rose-700 border border-rose-200"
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
          className={`fixed bottom-5 right-5 z-50 text-white text-xs font-medium px-4 py-3 rounded-xl shadow-lg flex items-center gap-2 ${
            toast.type === "error" ? "bg-rose-700" : "bg-slate-900"
          }`}
        >
          <CheckCircle2 className="w-4 h-4 text-emerald-400" />
          <span>{toast.message}</span>
        </div>
      )}

      <main className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-6">
        {/* KPI */}
        <section className="grid grid-cols-2 xl:grid-cols-4 gap-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-xs">
            <div className="flex items-center justify-between text-slate-400 text-xs mb-1">
              <span>Aktif</span>
              <Activity className="w-4 h-4 text-indigo-600" />
            </div>
            <div className="text-2xl font-bold">
              {kpis.activeCount}/{kpis.totalCount}
            </div>
          </div>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-xs">
            <div className="flex items-center justify-between text-slate-400 text-xs mb-1">
              <span>ETA Terdekat / Terjauh</span>
              <Clock className="w-4 h-4 text-emerald-600" />
            </div>
            <div className="text-sm font-bold truncate">
              {kpis.earliest ? `${kpis.earliest.id} • ${formatDateTimeId(kpis.earliest.eta)}` : "-"}
            </div>
            <div className="text-[11px] text-slate-400 truncate">
              {kpis.latest ? `${kpis.latest.id} • ${formatDateTimeId(kpis.latest.eta)}` : "-"}
            </div>
          </div>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-xs">
            <div className="flex items-center justify-between text-slate-400 text-xs mb-1">
              <span>Avg Variansi</span>
              <Gauge className="w-4 h-4 text-amber-500" />
            </div>
            <div className="text-2xl font-bold">
              {kpis.avgVariance >= 0 ? "+" : ""}
              {kpis.avgVariance.toFixed(1)}%
            </div>
          </div>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-xs">
            <div className="flex items-center justify-between text-slate-400 text-xs mb-1">
              <span>Alert</span>
              <AlertTriangle className="w-4 h-4 text-rose-600" />
            </div>
            <div className="text-2xl font-bold text-rose-600">{kpis.anomalyCount}</div>
          </div>
        </section>

        {/* MONITORING DETAIL 5 MESIN x 3 LINE */}
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-sm overflow-hidden">
          <div className="p-4 sm:p-5 border-b border-slate-200 dark:border-slate-800 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
            <h2 className="text-base font-bold">
              Monitoring Detail 5 Mesin × 3 Line (15 Line)
            </h2>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="MO / Line / W..."
                  className="pl-9 pr-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs w-40"
                />
              </div>

              <div className="inline-flex bg-slate-100 dark:bg-slate-800 p-1 rounded-xl">
                {["ALL", ...MACHINES].map((m) => (
                  <button
                    key={m}
                    onClick={() => setMachineFilter(m)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-semibold ${
                      machineFilter === m
                        ? "bg-white dark:bg-slate-900 text-indigo-600 shadow-xs"
                        : "text-slate-500"
                    }`}
                  >
                    {m === "ALL" ? "All" : m}
                  </button>
                ))}
              </div>

              <select
                value={diagFilter}
                onChange={(e) => setDiagFilter(e.target.value)}
                className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs"
              >
                <option value="ALL">All Status</option>
                <option value="ALERT">Alert</option>
                <option value="EXTEND">Extend</option>
              </select>

              <div className="inline-flex bg-slate-100 dark:bg-slate-800 p-1 rounded-xl">
                <button
                  onClick={() => setViewMode("GRID")}
                  className={`p-1.5 rounded-lg ${
                    viewMode === "GRID"
                      ? "bg-white dark:bg-slate-900 text-indigo-600 shadow-xs"
                      : "text-slate-500"
                  }`}
                  aria-label="Tampilan Grid"
                >
                  <LayoutGrid className="w-4 h-4" />
                </button>
                <button
                  onClick={() => setViewMode("TABLE")}
                  className={`p-1.5 rounded-lg ${
                    viewMode === "TABLE"
                      ? "bg-white dark:bg-slate-900 text-indigo-600 shadow-xs"
                      : "text-slate-500"
                  }`}
                  aria-label="Tampilan Tabel"
                >
                  <Table2 className="w-4 h-4" />
                </button>
              </div>
            </div>
          </div>

          {viewMode === "GRID" ? (
            <div className="p-4 sm:p-5 space-y-5">
              {groupedByMachine.map(({ machine, rows }) => (
                <div key={machine} className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
                      Mesin {machine}
                    </span>
                    <span className="text-[11px] font-mono text-slate-400">
                      {rows.filter((r) => hasActiveMo(r)).length}/{rows.length} aktif
                    </span>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    {rows.map((row) => (
                      <LineCard
                        key={row.id}
                        row={row}
                        canEdit={canEdit}
                        saving={saving}
                        onEdit={(r) => setEditingLine(r)}
                        onComplete={handleCompleteMo}
                        onNewMo={(lineId) => {
                          setNewMoLineId(lineId);
                          setShowNewMoModal(true);
                        }}
                      />
                    ))}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                    <th className="py-3 px-3 font-semibold">Line & MO</th>
                    <th className="py-3 px-3 font-semibold">Status & Winder</th>
                    <th className="py-3 px-3 font-semibold">Start / Cek</th>
                    <th className="py-3 px-3 font-semibold">Meter / Target</th>
                    <th className="py-3 px-3 font-semibold">Meter Live/Set</th>
                    <th className="py-3 px-3 font-semibold">Speed Set</th>
                    <th className="py-3 px-3 font-semibold">Speed Aktual</th>
                    <th className="py-3 px-3 font-semibold">Variansi</th>
                    <th className="py-3 px-3 font-semibold">ETA Aktual / Set</th>
                    <th className="py-3 px-3 font-semibold">Flag</th>
                    <th className="py-3 px-3 font-semibold text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredLines.map((row) => {
                    const active = hasActiveMo(row);
                    const m = row.metrics;
                    const statusLabel = row.status === "PAUSED" ? "STANDBY" : row.status;

                    return (
                      <tr key={row.id} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40">
                        <td className="py-3 px-3 whitespace-nowrap">
                          <div className="font-mono font-bold">{row.id}</div>
                          <div className="text-[11px] text-indigo-600">
                            {active ? row.moNumber : "-"}
                          </div>
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <div className="font-medium">{statusLabel}</div>
                          <div className="text-[11px] font-mono text-slate-400">
                            {row.winderId} {row.isSharedWinder ? "• Share" : ""}
                          </div>
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap font-mono text-[11px]">
                          {active ? (
                            <>
                              <div>{formatDateTimeId(row.startTime)}</div>
                              <div className="text-slate-400">{formatDateTimeId(row.checkTime)}</div>
                            </>
                          ) : (
                            "-"
                          )}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <div className="font-semibold">
                            {Number(row.currentMeter || 0).toLocaleString("id-ID")} m
                          </div>
                          <div className="text-[11px] text-slate-400">
                            / {m.finalTargetMeter.toLocaleString("id-ID")} m
                          </div>
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap font-mono">
                          {active && m.liveMeterEstimate !== null ? (
                            <>
                              <div className="font-semibold">
                                {Math.round(m.liveMeterEstimate).toLocaleString("id-ID")} m
                              </div>
                              <div className="text-[11px] text-slate-400">
                                Set: {Math.round(m.expectedMeterAtCheck).toLocaleString("id-ID")} m
                              </div>
                            </>
                          ) : (
                            "-"
                          )}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap font-mono">
                          {active && row.speedSetInch ? `${row.speedSetInch} in/m` : "-"}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap font-mono">
                          {active && m.actualIpm !== null ? `${m.actualIpm.toFixed(1)} in/m` : "-"}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap font-mono">
                          {active ? (
                            <span className={m.variancePct >= 0 ? "text-amber-600" : "text-sky-600"}>
                              {m.variancePct >= 0 ? "+" : ""}
                              {m.variancePct.toFixed(1)}%
                            </span>
                          ) : (
                            "-"
                          )}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap font-mono">
                          {active && m.etaActualMs ? (
                            <>
                              <div className="font-semibold">{formatDateTimeId(m.etaActualMs)}</div>
                              <div className="text-[11px] text-slate-400">
                                Set: {m.etaSetMs ? formatDateTimeId(m.etaSetMs) : "-"}
                              </div>
                            </>
                          ) : (
                            "-"
                          )}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 dark:bg-slate-800">
                            {m.diagnosticLabel}
                          </span>
                        </td>
                        <td className="py-3 px-3 text-right whitespace-nowrap space-x-1">
                          {canEdit ? (
                            active ? (
                              <>
                                <button
                                  onClick={() => setEditingLine(row)}
                                  disabled={saving}
                                  className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-indigo-600 hover:text-white text-xs font-semibold"
                                >
                                  Edit
                                </button>
                                <button
                                  onClick={() => handleCompleteMo(row)}
                                  disabled={saving}
                                  className="px-2.5 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-600 hover:text-white text-emerald-700 text-xs font-semibold"
                                >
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
                                className="px-2.5 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-600 hover:text-white text-indigo-700 text-xs font-semibold"
                              >
                                MO
                              </button>
                            )
                          ) : (
                            <Lock className="w-3.5 h-3.5 inline text-slate-400" />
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

        {/* GRAFIK */}
        <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <EtaComparisonChart rows={enrichedLines} nowTick={nowTick} />
          <MachineVarianceChart rows={enrichedLines} />
        </section>

        {/* RIWAYAT MO SELESAI */}
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-sm overflow-hidden">
          <div className="p-4 sm:p-5 border-b border-slate-200 dark:border-slate-800 flex items-center gap-2">
            <History className="w-4 h-4 text-indigo-600" />
            <h2 className="text-base font-bold">Riwayat MO</h2>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                  <th className="py-2.5 px-3 font-semibold">MO</th>
                  <th className="py-2.5 px-3 font-semibold">Line</th>
                  <th className="py-2.5 px-3 font-semibold">Winder</th>
                  <th className="py-2.5 px-3 font-semibold">Meter / Target</th>
                  <th className="py-2.5 px-3 font-semibold">Speed</th>
                  <th className="py-2.5 px-3 font-semibold">Selesai</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {moHistory.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-6 px-4 text-center text-slate-400">
                      -
                    </td>
                  </tr>
                ) : (
                  moHistory.map((h) => (
                    <tr key={h.id}>
                      <td className="py-2.5 px-3 font-mono font-semibold">{h.mo_number}</td>
                      <td className="py-2.5 px-3 font-mono">{h.unit_label}</td>
                      <td className="py-2.5 px-3 font-mono">
                        {h.winder_id
                          ? String(h.winder_id).match(/^W(10|[1-9])/i)?.[0]?.toUpperCase() || h.winder_id
                          : "-"}
                      </td>
                      <td className="py-2.5 px-3">
                        {Number(h.total_meter || 0).toLocaleString("id-ID")} /{" "}
                        {Number(h.target_meter || 0).toLocaleString("id-ID")} m
                      </td>
                      <td className="py-2.5 px-3 font-mono">
                        {h.set_speed_ipm ? `${h.set_speed_ipm} in/m` : "-"}
                      </td>
                      <td className="py-2.5 px-3">{formatDateTimeId(h.finished_at)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>

        <footer className="text-[11px] text-slate-400 flex items-center gap-2 px-1">
          <Info className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
          <span>Realtime Supabase • Tick 60s • W1–W10</span>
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