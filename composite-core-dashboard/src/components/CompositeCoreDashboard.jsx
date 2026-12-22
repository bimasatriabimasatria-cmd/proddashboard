import React, { useState, useEffect, useMemo, useCallback } from "react";
import {
  fetchProductionLines,
  updateProductionLine,
  subscribeProductionLines,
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
  Wrench,
  X,
  Layers,
  Info,
  Lock,
  LogOut,
} from "lucide-react";

// ============================================================================
// KONSTANTA & UTILITAS KONVERSI
// ============================================================================
const INCH_TO_METER = 0.0254;
const DEFAULT_TARGET_METERS = 7360;
const SPEED_OPTIONS = [54, 42]; // inch / menit

function inchPerMinToMeterPerMin(inchPerMin) {
  return inchPerMin * INCH_TO_METER;
}

function meterPerMinToInchPerMin(meterPerMin) {
  return meterPerMin / INCH_TO_METER;
}

function toDatetimeLocalValue(dateInput) {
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
  const rawMachine = String(row.machine_no ?? "");
  const machine = rawMachine.startsWith("M") ? rawMachine : `M${rawMachine}`;
  const isSharedWinder = lineNo === 2 || lineNo === 3;

  return {
    id: row.line_code,
    machine,
    line: lineNo,
    winderId: row.winder_id || (lineNo === 1 ? `${machine}-W1` : `${machine}-W23`),
    isSharedWinder,
    status: row.status || "RUNNING",
    speedSetInch: Number(row.set_speed_ipm ?? 54),
    startTime: row.started_at || new Date().toISOString(),
    checkTime: row.last_checked_at || new Date().toISOString(),
    currentMeter: Number(row.current_meter ?? 0),
    targetMeter: Number(row.target_meter ?? DEFAULT_TARGET_METERS),
    extendEnabled: Boolean(row.is_extended),
    extendMeters: Number(row.extend_meters ?? 0),
    notes: row.extend_reason || row.notes || "",
    updatedAt: row.updated_at || null,
  };
}

function mapUiLineToDbPayload(updated) {
  const payload = {
    status: updated.status,
    set_speed_ipm: Number(updated.speedSetInch),
    started_at: updated.startTime,
    last_checked_at: updated.checkTime,
    current_meter: Number(updated.currentMeter),
    target_meter: Number(updated.targetMeter),
    is_extended: Boolean(updated.extendEnabled),
    extend_meters: updated.extendEnabled ? Number(updated.extendMeters || 0) : 0,
    extend_reason: updated.notes || null,
  };
  return payload;
}

function createSeedData() {
  const now = Date.now();
  const hour = 3600 * 1000;
  const machines = ["M1", "M2", "M3", "M4", "M5"];
  const rows = [];

  machines.forEach((machine, mIdx) => {
    for (let line = 1; line <= 3; line += 1) {
      const winderNum = mIdx * 2 + (line === 1 ? 1 : 2);
      const isSharedWinder = line === 2 || line === 3;
      rows.push({
        id: `${machine}-L${line}`,
        machine,
        line,
        winderId: isSharedWinder ? `W${winderNum} (L2+L3)` : `W${winderNum} (L1)`,
        isSharedWinder,
        status: "RUNNING",
        speedSetInch: mIdx % 2 === 0 ? 54 : 42,
        startTime: new Date(now - 60 * hour).toISOString(),
        checkTime: new Date(now - 1 * hour).toISOString(),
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
function computeLineMetrics(line) {
  const startMs = new Date(line.startTime).getTime();
  const checkMs = new Date(line.checkTime).getTime();
  const elapsedMinutes = Math.max(1, (checkMs - startMs) / (1000 * 60));

  const speedSetMpm = inchPerMinToMeterPerMin(line.speedSetInch);
  const expectedMeterAtCheck = speedSetMpm * elapsedMinutes;

  const actualMpm = line.currentMeter / elapsedMinutes;
  const actualIpm = meterPerMinToInchPerMin(actualMpm);

  const variancePct =
    expectedMeterAtCheck > 0
      ? ((line.currentMeter - expectedMeterAtCheck) / expectedMeterAtCheck) * 100
      : 0;

  const finalTargetMeter =
    line.targetMeter + (line.extendEnabled ? Number(line.extendMeters || 0) : 0);
  const remainingMeter = Math.max(0, finalTargetMeter - line.currentMeter);
  const progressPct =
    finalTargetMeter > 0
      ? Math.min(100, (line.currentMeter / finalTargetMeter) * 100)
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
  let diagnosticLabel = "Normal";
  let diagnosticSeverity = "ok";

  const absVar = Math.abs(variancePct);
  if (line.status === "STANDBY") {
    diagnosticType = "STANDBY";
    diagnosticLabel = "Standby";
    diagnosticSeverity = "neutral";
  } else if (absVar >= 12) {
    if (variancePct > 0) {
      diagnosticType = "COUNTER_CALIBRATION";
      diagnosticLabel = "Kemungkinan Salah Kalibrasi Counter Winder";
      diagnosticSeverity = "alert";
    } else {
      diagnosticType = "SPEED_DRIFT";
      diagnosticLabel = "Kemungkinan Slip / Drift Speed";
      diagnosticSeverity = "alert";
    }
  } else if (absVar >= 5) {
    if (variancePct > 0) {
      diagnosticType = "COUNTER_WARN";
      diagnosticLabel = "Cek Kalibrasi Winder (+)";
      diagnosticSeverity = "warn";
    } else {
      diagnosticType = "SPEED_WARN";
      diagnosticLabel = "Cek Drift Speed (-)";
      diagnosticSeverity = "warn";
    }
  }

  return {
    elapsedHours: elapsedMinutes / 60,
    speedSetMpm,
    expectedMeterAtCheck,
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
function EtaComparisonChart({ rows }) {
  const activeRows = rows.filter(
    (r) => r.metrics.etaActualMs && r.metrics.etaSetMs
  );
  const now = Date.now();

  const chartData = activeRows.map((r) => ({
    id: r.id,
    actualHoursFromNow: Math.max(
      0,
      (r.metrics.etaActualMs - now) / (1000 * 3600)
    ),
    setHoursFromNow: Math.max(0, (r.metrics.etaSetMs - now) / (1000 * 3600)),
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
            Perbandingan Sisa Waktu ETA (Jam dari Sekarang)
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            ETA Aktual (kecepatan rata-rata meter) vs ETA Set (54 / 42 in/min)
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

      <div className="space-y-2.5 max-h-[340px] overflow-y-auto pr-1">
        {chartData.map((d) => {
          const actualPct = Math.min(100, (d.actualHoursFromNow / maxHours) * 100);
          const setPct = Math.min(100, (d.setHoursFromNow / maxHours) * 100);
          const isDelayed = d.actualHoursFromNow > d.setHoursFromNow + 1.5;

          return (
            <div key={d.id} className="text-xs">
              <div className="flex items-center justify-between mb-1">
                <span className="font-mono font-semibold text-slate-700 dark:text-slate-200 w-16">
                  {d.id}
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
    </div>
  );
}

function MachineVarianceChart({ rows }) {
  const machines = ["M1", "M2", "M3", "M4", "M5"];
  const stats = machines.map((m) => {
    const mRows = rows.filter((r) => r.machine === m && r.status === "RUNNING");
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
          Distribusi Variansi Meter / Speed per Mesin (%)
        </h3>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Positif (+) indikasi counter/meter lebih tinggi dari set; Negatif (-) indikasi slip/drift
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
        <span>← Negatif (Slip / Drift)</span>
        <span>0% (Sesuai Set)</span>
        <span>Positif (Over-meter / Counter) →</span>
      </div>
    </div>
  );
}

// ============================================================================
// KOMPONEN MODAL EDIT LINE
// ============================================================================
function EditLineModal({ line, isSaving, onClose, onSave }) {
  const [form, setForm] = useState(() => ({
    status: line.status,
    speedSetInch: line.speedSetInch,
    startTimeLocal: toDatetimeLocalValue(line.startTime),
    checkTimeLocal: toDatetimeLocalValue(new Date().toISOString()),
    currentMeter: line.currentMeter,
    targetMeter: line.targetMeter,
    extendEnabled: line.extendEnabled,
    extendMeters: line.extendMeters,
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

    onSave({
      ...line,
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
              Update Data Produksi — {line.id}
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
                Status Line
              </label>
              <select
                value={form.status}
                onChange={(e) => setForm({ ...form, status: e.target.value })}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm"
              >
                <option value="RUNNING">RUNNING (24 Jam Non-Stop)</option>
                <option value="STANDBY">STANDBY</option>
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

            <div>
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
// KOMPONEN UTAMA DASHBOARD
// ============================================================================
export default function CompositeCoreDashboard({
  userRole = "viewer",
  userEmail = "",
  onLogout,
}) {
  const canEdit = userRole === "operator";

  const [lines, setLines] = useState(() => createSeedData());
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [realtimeStatus, setRealtimeStatus] = useState("CONNECTING");
  const [machineFilter, setMachineFilter] = useState("ALL");
  const [diagFilter, setDiagFilter] = useState("ALL");
  const [searchQuery, setSearchQuery] = useState("");
  const [editingLine, setEditingLine] = useState(null);
  const [toast, setToast] = useState(null);

  const showToast = useCallback((message, type = "ok") => {
    setToast({ message, type });
    window.clearTimeout(window.__prodToastTimer);
    window.__prodToastTimer = window.setTimeout(() => setToast(null), 3500);
  }, []);

  const loadLines = useCallback(
    async ({ silent = false } = {}) => {
      try {
        if (!silent) setLoading(true);
        const rows = await fetchProductionLines();
        if (Array.isArray(rows) && rows.length > 0) {
          setLines(rows.map(mapDbRowToUiLine));
        }
      } catch (err) {
        console.error("Gagal memuat production_lines:", err);
        if (!silent) {
          showToast(`Gagal memuat data Supabase: ${err.message}`, "error");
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
    () => lines.map((line) => ({ ...line, metrics: computeLineMetrics(line) })),
    [lines]
  );

  const sharedWinderDiagnostics = useMemo(() => {
    const machines = ["M1", "M2", "M3", "M4", "M5"];
    return machines.map((m) => {
      const l2 = enrichedLines.find((r) => r.machine === m && r.line === 2);
      const l3 = enrichedLines.find((r) => r.machine === m && r.line === 3);
      const diffMeters = Math.abs(
        (l2?.currentMeter || 0) - (l3?.currentMeter || 0)
      );
      const maxMeter = Math.max(l2?.currentMeter || 1, l3?.currentMeter || 1);
      const diffPct = (diffMeters / maxMeter) * 100;
      const sameSpeed = l2?.speedSetInch === l3?.speedSetInch;
      const isAlert = sameSpeed && (diffMeters >= 500 || diffPct >= 10);

      return {
        machine: m,
        winderId: l2?.winderId || "W-Shared",
        l2,
        l3,
        diffMeters,
        diffPct,
        sameSpeed,
        isAlert,
      };
    });
  }, [enrichedLines]);

  const kpis = useMemo(() => {
    const activeLines = enrichedLines.filter((r) => r.status === "RUNNING");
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

    const lineAnomalies = enrichedLines.filter(
      (r) => r.metrics.diagnosticSeverity === "alert"
    ).length;
    const sharedAlerts = sharedWinderDiagnostics.filter((d) => d.isAlert).length;

    return {
      activeCount: activeLines.length,
      totalCount: enrichedLines.length,
      earliest,
      latest,
      avgVariance,
      anomalyCount: lineAnomalies + sharedAlerts,
      lineAnomalies,
      sharedAlerts,
    };
  }, [enrichedLines, sharedWinderDiagnostics]);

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

    try {
      setSaving(true);
      const savedRow = await updateProductionLine(
        updated.id,
        mapUiLineToDbPayload(updated)
      );
      const mapped = mapDbRowToUiLine(savedRow);
      setLines((prev) => prev.map((l) => (l.id === mapped.id ? mapped : l)));
      setEditingLine(null);
      showToast(`Data ${mapped.id} tersimpan ke Supabase.`);
    } catch (err) {
      console.error("Gagal simpan ke Supabase:", err);
      showToast(`Gagal simpan: ${err.message}`, "error");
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
      showToast(`Gagal simulasi: ${err.message}`, "error");
    } finally {
      setSaving(false);
    }
  };

  const handleResetTargets = async () => {
    if (!canEdit) return;
    try {
      setSaving(true);
      for (const l of lines) {
        await updateProductionLine(l.id, {
          target_meter: DEFAULT_TARGET_METERS,
          is_extended: false,
          extend_meters: 0,
          extend_reason: "Reset target normal",
        });
      }
      await loadLines({ silent: true });
      showToast("Target 15 line di-reset ke 7360 m di Supabase.");
    } catch (err) {
      showToast(`Gagal reset: ${err.message}`, "error");
    } finally {
      setSaving(false);
    }
  };

  const handleExportCsv = () => {
    const headers = [
      "Line_ID",
      "Mesin",
      "Line",
      "Winder_ID",
      "Status",
      "Speed_Set_in_min",
      "Actual_Speed_in_min",
      "Variance_Pct",
      "Meter_Saat_Ini",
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
      const m = r.metrics;
      return [
        r.id,
        r.machine,
        r.line,
        r.winderId,
        r.status,
        r.speedSetInch,
        m.actualIpm.toFixed(2),
        m.variancePct.toFixed(2),
        r.currentMeter,
        r.targetMeter,
        r.extendEnabled ? "YA" : "TIDAK",
        r.extendMeters,
        m.finalTargetMeter,
        m.etaActualMs ? new Date(m.etaActualMs).toISOString() : "-",
        m.etaSetMs ? new Date(m.etaSetMs).toISOString() : "-",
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
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      <header className="sticky top-0 z-30 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-b border-slate-200 dark:border-slate-800">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-3.5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div className="flex items-start sm:items-center gap-3">
            <div className="p-2.5 rounded-xl bg-indigo-600 text-white shadow-sm">
              <Factory className="w-6 h-6" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-lg sm:text-xl font-bold tracking-tight">
                  Dashboard Jadwal Selesai Produksi — Composite Core
                </h1>
                <span className="px-2 py-0.5 text-[11px] font-semibold rounded-full bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">
                  Realtime: {realtimeStatus}
                </span>
                <span
                  className={`px-2 py-0.5 text-[11px] font-semibold rounded-full uppercase ${
                    canEdit
                      ? "bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-300"
                      : "bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300"
                  }`}
                >
                  {userRole}
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {userEmail ? `${userEmail} • ` : ""}5 Mesin • 15 Line • 10 Winder (L1 mandiri, L2+L3 sharing)
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => loadLines({ silent: false })}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
              Refresh
            </button>
            {canEdit && (
              <>
                <button
                  onClick={handleSimulateDrift}
                  disabled={saving}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 disabled:opacity-50"
                >
                  <AlertTriangle className="w-3.5 h-3.5" />
                  Simulasi Anomali
                </button>
                <button
                  onClick={handleResetTargets}
                  disabled={saving}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 disabled:opacity-50"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Reset Target
                </button>
              </>
            )}
            <button
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm"
            >
              <Download className="w-3.5 h-3.5" />
              Ekspor CSV
            </button>
            {typeof onLogout === "function" && (
              <button
                onClick={onLogout}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-rose-50 hover:bg-rose-600 text-rose-700 hover:text-white border border-rose-200 transition"
              >
                <LogOut className="w-3.5 h-3.5" />
                Ganti Akun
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
          {toast.message}
        </div>
      )}

      <main className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-6">
        <section className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-sm">
            <div className="flex items-center justify-between text-slate-500 text-xs font-medium mb-2">
              <span>Total Line Aktif</span>
              <Activity className="w-4 h-4 text-indigo-600" />
            </div>
            <div className="text-2xl font-bold">
              {kpis.activeCount} / {kpis.totalCount} Line
            </div>
            <p className="text-xs text-slate-500 mt-1">
              10 Winder terpasang (5 sharing L2+L3)
            </p>
          </div>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-sm">
            <div className="flex items-center justify-between text-slate-500 text-xs font-medium mb-2">
              <span>Estimasi Selesai Terdekat / Terjauh</span>
              <Clock className="w-4 h-4 text-emerald-600" />
            </div>
            <div className="text-sm font-bold">
              {kpis.earliest
                ? `${kpis.earliest.id}: ${formatDateTimeId(kpis.earliest.eta)}`
                : "-"}
            </div>
            <div className="text-xs text-slate-500 mt-1">
              Terjauh:{" "}
              {kpis.latest
                ? `${kpis.latest.id} (${formatDateTimeId(kpis.latest.eta)})`
                : "-"}
            </div>
          </div>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-sm">
            <div className="flex items-center justify-between text-slate-500 text-xs font-medium mb-2">
              <span>Rata-Rata Variansi Meter / Speed</span>
              <Gauge className="w-4 h-4 text-amber-500" />
            </div>
            <div className="text-2xl font-bold">
              {kpis.avgVariance >= 0 ? "+" : ""}
              {kpis.avgVariance.toFixed(1)}%
            </div>
            <p className="text-xs text-slate-500 mt-1">
              Dibanding ekspektasi speed set konvensional
            </p>
          </div>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-sm">
            <div className="flex items-center justify-between text-slate-500 text-xs font-medium mb-2">
              <span>Jumlah Anomali Winder / Speed</span>
              <AlertTriangle className="w-4 h-4 text-rose-600" />
            </div>
            <div className="text-2xl font-bold text-rose-600">
              {kpis.anomalyCount} Peringatan
            </div>
            <p className="text-xs text-slate-500 mt-1">
              {kpis.lineAnomalies} line • {kpis.sharedAlerts} sharing L2+L3
            </p>
          </div>
        </section>

        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-sm">
          <div className="flex items-center gap-2 mb-4">
            <Layers className="w-5 h-5 text-indigo-600" />
            <div>
              <h2 className="text-sm font-bold">
                Diagnostik Winder Bersama (Line 2 & Line 3 per Mesin)
              </h2>
              <p className="text-xs text-slate-500">
                Selisih meter signifikan (≥500 m atau ≥10%) pada speed set sama memicu alert.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-5 gap-3">
            {sharedWinderDiagnostics.map((d) => (
              <div
                key={d.machine}
                className={`rounded-xl p-3.5 border ${
                  d.isAlert
                    ? "bg-rose-50/80 dark:bg-rose-950/30 border-rose-300"
                    : "bg-slate-50 dark:bg-slate-800/50 border-slate-200 dark:border-slate-700"
                }`}
              >
                <div className="flex items-center justify-between mb-1.5">
                  <span className="text-xs font-bold">
                    {d.machine} • {d.winderId}
                  </span>
                  <span
                    className={`px-2 py-0.5 text-[10px] font-bold rounded-full ${
                      d.isAlert
                        ? "bg-rose-600 text-white"
                        : "bg-emerald-100 text-emerald-800"
                    }`}
                  >
                    {d.isAlert ? "ALERT" : "OK"}
                  </span>
                </div>
                <div className="text-xs space-y-0.5">
                  <div>
                    L2: <strong>{(d.l2?.currentMeter || 0).toLocaleString("id-ID")} m</strong> ({d.l2?.speedSetInch} in/m)
                  </div>
                  <div>
                    L3: <strong>{(d.l3?.currentMeter || 0).toLocaleString("id-ID")} m</strong> ({d.l3?.speedSetInch} in/m)
                  </div>
                  <div className="pt-1 font-mono text-[11px]">
                    Selisih: {d.diffMeters.toLocaleString("id-ID")} m ({d.diffPct.toFixed(1)}%)
                  </div>
                </div>
                {d.isAlert && (
                  <div className="mt-2 pt-2 border-t border-rose-200 text-[11px] font-semibold text-rose-700 flex items-center gap-1">
                    <Wrench className="w-3.5 h-3.5 shrink-0" />
                    <span>Cek Counter / Tension / Slip Line</span>
                  </div>
                )}
              </div>
            ))}
          </div>
        </section>

        <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <EtaComparisonChart rows={enrichedLines} />
          <MachineVarianceChart rows={enrichedLines} />
        </section>

        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-sm overflow-hidden">
          <div className="p-4 sm:p-5 border-b border-slate-200 dark:border-slate-800 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
            <div>
              <h2 className="text-base font-bold">
                Monitoring Detail 5 Mesin × 3 Line (15 Line)
              </h2>
              <p className="text-xs text-slate-500">
                {canEdit
                  ? "Klik Edit untuk memperbarui meter, speed, atau extend target ke Supabase."
                  : "Mode Viewer (Bos): tampilan baca saja secara real-time."}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Cari M1-L1, W2, catatan..."
                  className="pl-9 pr-3 py-1.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs w-48"
                />
              </div>

              <div className="inline-flex items-center gap-1 bg-slate-100 dark:bg-slate-800 p-1 rounded-xl">
                {["ALL", "M1", "M2", "M3", "M4", "M5"].map((m) => (
                  <button
                    key={m}
                    onClick={() => setMachineFilter(m)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-semibold ${
                      machineFilter === m
                        ? "bg-white dark:bg-slate-900 text-indigo-600 shadow-xs"
                        : "text-slate-600 dark:text-slate-400"
                    }`}
                  >
                    {m === "ALL" ? "Semua" : m}
                  </button>
                ))}
              </div>

              <select
                value={diagFilter}
                onChange={(e) => setDiagFilter(e.target.value)}
                className="rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs font-medium"
              >
                <option value="ALL">Semua Diagnostik</option>
                <option value="ALERT">Hanya Anomali / Alert</option>
                <option value="EXTEND">Hanya Extend Target</option>
              </select>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                  <th className="py-3 px-3 font-semibold">Line</th>
                  <th className="py-3 px-3 font-semibold">Status & Winder</th>
                  <th className="py-3 px-3 font-semibold">Waktu Start / Cek</th>
                  <th className="py-3 px-3 font-semibold">Meter / Target</th>
                  <th className="py-3 px-3 font-semibold">Speed Set</th>
                  <th className="py-3 px-3 font-semibold">Speed Aktual</th>
                  <th className="py-3 px-3 font-semibold">Variansi</th>
                  <th className="py-3 px-3 font-semibold">ETA Aktual / Set</th>
                  <th className="py-3 px-3 font-semibold">Diagnostik</th>
                  <th className="py-3 px-3 font-semibold text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filteredLines.map((row) => {
                  const m = row.metrics;
                  return (
                    <tr
                      key={row.id}
                      className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40"
                    >
                      <td className="py-3 px-3 font-mono font-bold whitespace-nowrap">
                        {row.id}
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`w-2 h-2 rounded-full ${
                              row.status === "RUNNING"
                                ? "bg-emerald-500"
                                : "bg-slate-400"
                            }`}
                          />
                          <span className="font-medium">{row.status}</span>
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {row.winderId}
                        </div>
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap text-slate-600 dark:text-slate-300">
                        <div>Start: {formatDateTimeId(row.startTime)}</div>
                        <div className="text-[11px] text-slate-400">
                          Cek: {formatDateTimeId(row.checkTime)}
                        </div>
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <div className="font-semibold">
                          {row.currentMeter.toLocaleString("id-ID")} m
                        </div>
                        <div className="text-[11px] text-slate-500">
                          Target: {m.finalTargetMeter.toLocaleString("id-ID")} m
                          {row.extendEnabled && (
                            <span className="ml-1 text-indigo-600 font-semibold">
                              (+{row.extendMeters})
                            </span>
                          )}
                        </div>
                        <div className="w-24 h-1.5 bg-slate-200 dark:bg-slate-700 rounded-full mt-1 overflow-hidden">
                          <div
                            className="h-full bg-indigo-600 rounded-full"
                            style={{ width: `${m.progressPct}%` }}
                          />
                        </div>
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap font-mono">
                        <div>{row.speedSetInch} in/m</div>
                        <div className="text-[11px] text-slate-400">
                          {m.speedSetMpm.toFixed(3)} m/m
                        </div>
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap font-mono">
                        <div>{m.actualIpm.toFixed(1)} in/m</div>
                        <div className="text-[11px] text-slate-400">
                          {m.actualMpm.toFixed(3)} m/m
                        </div>
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap font-mono">
                        <span
                          className={`inline-flex items-center gap-0.5 font-semibold ${
                            m.variancePct >= 0
                              ? "text-amber-600"
                              : "text-sky-600"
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
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <div className="font-semibold">
                          {m.etaActualMs ? formatDateTimeId(m.etaActualMs) : "-"}
                        </div>
                        <div className="text-[11px] text-slate-400">
                          Set: {m.etaSetMs ? formatDateTimeId(m.etaSetMs) : "-"}
                        </div>
                      </td>
                      <td className="py-3 px-3 max-w-[210px]">
                        <span
                          className={`inline-flex items-center px-2 py-1 rounded-lg text-[11px] font-semibold ${
                            m.diagnosticSeverity === "alert"
                              ? "bg-rose-100 text-rose-800"
                              : m.diagnosticSeverity === "warn"
                              ? "bg-amber-100 text-amber-800"
                              : "bg-emerald-100 text-emerald-800"
                          }`}
                        >
                          {m.diagnosticLabel}
                        </span>
                        {row.notes && (
                          <div className="text-[11px] text-slate-500 mt-1 truncate">
                            {row.notes}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3 text-right whitespace-nowrap">
                        {canEdit ? (
                          <button
                            onClick={() => setEditingLine(row)}
                            disabled={saving}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-indigo-600 hover:text-white text-slate-700 dark:bg-slate-800 dark:text-slate-200 text-xs font-semibold transition"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                            Edit
                          </button>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-400 text-xs font-medium">
                            <Lock className="w-3.5 h-3.5" />
                            Read-only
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

        <footer className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 text-xs text-slate-500 flex items-start gap-2.5">
          <Info className="w-4 h-4 text-indigo-600 shrink-0 mt-0.5" />
          <div>
            <strong className="text-slate-700 dark:text-slate-200">
              Catatan Sinkronisasi:
            </strong>{" "}
            Data 15 line dibaca langsung dari <code>production_lines</code> di Supabase dan diperbarui otomatis via Realtime. Audit log tersimpan di <code>production_logs</code>.
          </div>
        </footer>
      </main>

      {editingLine && canEdit && (
        <EditLineModal
          line={editingLine}
          isSaving={saving}
          onClose={() => setEditingLine(null)}
          onSave={handleSaveLine}
        />
      )}
    </div>
  );
}