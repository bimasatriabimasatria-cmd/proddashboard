import React, { useState, useEffect, useMemo } from "react";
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
  SlidersHorizontal,
  TrendingDown,
  TrendingUp,
  Wrench,
  X,
  Layers,
  Info,
} from "lucide-react";

// ============================================================================
// KONSTANTA & UTILITAS KONVERSI
// ============================================================================
const INCH_TO_METER = 0.0254;
const DEFAULT_TARGET_METERS = 7360;
const STORAGE_KEY = "composite_core_dashboard_v1";

const SPEED_OPTIONS = [54, 42]; // inch / menit

/**
 * Konversi inch/menit ke meter/menit
 */
function inchPerMinToMeterPerMin(inchPerMin) {
  return inchPerMin * INCH_TO_METER;
}

/**
 * Konversi meter/menit ke inch/menit
 */
function meterPerMinToInchPerMin(meterPerMin) {
  return meterPerMin / INCH_TO_METER;
}

/**
 * Format tanggal/waktu lokal untuk input datetime-local
 */
function toDatetimeLocalValue(dateInput) {
  const d = new Date(dateInput);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}`;
}

/**
 * Format tanggal/waktu Indonesia (WIB / lokal)
 */
function formatDateTimeId(dateInput) {
  const d = new Date(dateInput);
  if (Number.isNaN(d.getTime())) return "-";
  return new Intl.DateTimeFormat("id-ID", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(d);
}

/**
 * Format durasi jam & menit
 */
function formatDurationHours(hours) {
  if (!Number.isFinite(hours) || hours < 0) return "-";
  const totalMinutes = Math.round(hours * 60);
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  return `${h}j ${m}m`;
}

/**
 * Membuat data awal contoh (5 mesin x 3 line = 15 line, 10 winder)
 * Dirancang agar mencakup skenario realistis: normal, drift speed, anomali winder sharing L2+L3, dan extend target.
 */
function createSeedData() {
  const now = Date.now();
  const hour = 3600 * 1000;

  const scenarios = [
    // M1
    {
      id: "M1-L1",
      machine: "M1",
      line: 1,
      winderId: "W1 (L1)",
      isSharedWinder: false,
      status: "RUNNING",
      speedSetInch: 54,
      startTime: new Date(now - 72 * hour).toISOString(),
      checkTime: new Date(now - 1 * hour).toISOString(),
      currentMeter: 5820,
      targetMeter: DEFAULT_TARGET_METERS,
      extendEnabled: false,
      extendMeters: 0,
      notes: "Stabil normal",
    },
    {
      id: "M1-L2",
      machine: "M1",
      line: 2,
      winderId: "W2 (L2+L3)",
      isSharedWinder: true,
      status: "RUNNING",
      speedSetInch: 54,
      startTime: new Date(now - 74 * hour).toISOString(),
      checkTime: new Date(now - 0.5 * hour).toISOString(),
      currentMeter: 6150,
      targetMeter: DEFAULT_TARGET_METERS,
      extendEnabled: true,
      extendMeters: 1200,
      notes: "Extend order pelanggan",
    },
    {
      id: "M1-L3",
      machine: "M1",
      line: 3,
      winderId: "W2 (L2+L3)",
      isSharedWinder: true,
      status: "RUNNING",
      speedSetInch: 54,
      startTime: new Date(now - 74 * hour).toISOString(),
      checkTime: new Date(now - 0.5 * hour).toISOString(),
      currentMeter: 4980, // Selisih besar vs L2 pada winder sharing!
      targetMeter: DEFAULT_TARGET_METERS,
      extendEnabled: false,
      extendMeters: 0,
      notes: "Perlu cek tension / counter W2",
    },
    // M2
    {
      id: "M2-L1",
      machine: "M2",
      line: 1,
      winderId: "W3 (L1)",
      isSharedWinder: false,
      status: "RUNNING",
      speedSetInch: 42,
      startTime: new Date(now - 90 * hour).toISOString(),
      checkTime: new Date(now - 2 * hour).toISOString(),
      currentMeter: 5410,
      targetMeter: DEFAULT_TARGET_METERS,
      extendEnabled: false,
      extendMeters: 0,
      notes: "Kecepatan aktual sedikit di bawah set",
    },
    {
      id: "M2-L2",
      machine: "M2",
      line: 2,
      winderId: "W4 (L2+L3)",
      isSharedWinder: true,
      status: "RUNNING",
      speedSetInch: 42,
      startTime: new Date(now - 85 * hour).toISOString(),
      checkTime: new Date(now - 1 * hour).toISOString(),
      currentMeter: 5260,
      targetMeter: DEFAULT_TARGET_METERS,
      extendEnabled: false,
      extendMeters: 0,
      notes: "Normal",
    },
    {
      id: "M2-L3",
      machine: "M2",
      line: 3,
      winderId: "W4 (L2+L3)",
      isSharedWinder: true,
      status: "RUNNING",
      speedSetInch: 42,
      startTime: new Date(now - 85 * hour).toISOString(),
      checkTime: new Date(now - 1 * hour).toISOString(),
      currentMeter: 5295,
      targetMeter: DEFAULT_TARGET_METERS,
      extendEnabled: false,
      extendMeters: 0,
      notes: "Seimbang dengan L2",
    },
    // M3
    {
      id: "M3-L1",
      machine: "M3",
      line: 1,
      winderId: "W5 (L1)",
      isSharedWinder: false,
      status: "RUNNING",
      speedSetInch: 54,
      startTime: new Date(now - 64 * hour).toISOString(),
      checkTime: new Date(now - 0.8 * hour).toISOString(),
      currentMeter: 6120,
      targetMeter: DEFAULT_TARGET_METERS,
      extendEnabled: false,
      extendMeters: 0,
      notes: "Sedikit lebih cepat dari set",
    },
    {
      id: "M3-L2",
      machine: "M3",
      line: 2,
      winderId: "W6 (L2+L3)",
      isSharedWinder: true,
      status: "RUNNING",
      speedSetInch: 54,
      startTime: new Date(now - 60 * hour).toISOString(),
      checkTime: new Date(now - 1.5 * hour).toISOString(),
      currentMeter: 4320,
      targetMeter: DEFAULT_TARGET_METERS,
      extendEnabled: false,
      extendMeters: 0,
      notes: "Normal",
    },
    {
      id: "M3-L3",
      machine: "M3",
      line: 3,
      winderId: "W6 (L2+L3)",
      isSharedWinder: true,
      status: "RUNNING",
      speedSetInch: 54,
      startTime: new Date(now - 60 * hour).toISOString(),
      checkTime: new Date(now - 1.5 * hour).toISOString(),
      currentMeter: 4380,
      targetMeter: DEFAULT_TARGET_METERS,
      extendEnabled: false,
      extendMeters: 0,
      notes: "Normal",
    },
    // M4
    {
      id: "M4-L1",
      machine: "M4",
      line: 1,
      winderId: "W7 (L1)",
      isSharedWinder: false,
      status: "RUNNING",
      speedSetInch: 42,
      startTime: new Date(now - 110 * hour).toISOString(),
      checkTime: new Date(now - 3 * hour).toISOString(),
      currentMeter: 7180,
      targetMeter: DEFAULT_TARGET_METERS,
      extendEnabled: true,
      extendMeters: 1840,
      notes: "Hampir selesai target awal, di-extend",
    },
    {
      id: "M4-L2",
      machine: "M4",
      line: 2,
      winderId: "W8 (L2+L3)",
      isSharedWinder: true,
      status: "RUNNING",
      speedSetInch: 42,
      startTime: new Date(now - 95 * hour).toISOString(),
      checkTime: new Date(now - 1.2 * hour).toISOString(),
      currentMeter: 6410,
      targetMeter: DEFAULT_TARGET_METERS,
      extendEnabled: false,
      extendMeters: 0,
      notes: "Indikasi counter over-read",
    },
    {
      id: "M4-L3",
      machine: "M4",
      line: 3,
      winderId: "W8 (L2+L3)",
      isSharedWinder: true,
      status: "RUNNING",
      speedSetInch: 42,
      startTime: new Date(now - 95 * hour).toISOString(),
      checkTime: new Date(now - 1.2 * hour).toISOString(),
      currentMeter: 5120, // Anomali L2 vs L3
      targetMeter: DEFAULT_TARGET_METERS,
      extendEnabled: false,
      extendMeters: 0,
      notes: "Cek slip pada L3",
    },
    // M5
    {
      id: "M5-L1",
      machine: "M5",
      line: 1,
      winderId: "W9 (L1)",
      isSharedWinder: false,
      status: "STANDBY",
      speedSetInch: 54,
      startTime: new Date(now - 48 * hour).toISOString(),
      checkTime: new Date(now - 6 * hour).toISOString(),
      currentMeter: 3100,
      targetMeter: DEFAULT_TARGET_METERS,
      extendEnabled: false,
      extendMeters: 0,
      notes: "Standby ganti bobbin",
    },
    {
      id: "M5-L2",
      machine: "M5",
      line: 2,
      winderId: "W10 (L2+L3)",
      isSharedWinder: true,
      status: "RUNNING",
      speedSetInch: 54,
      startTime: new Date(now - 52 * hour).toISOString(),
      checkTime: new Date(now - 0.4 * hour).toISOString(),
      currentMeter: 3980,
      targetMeter: DEFAULT_TARGET_METERS,
      extendEnabled: false,
      extendMeters: 0,
      notes: "Normal",
    },
    {
      id: "M5-L3",
      machine: "M5",
      line: 3,
      winderId: "W10 (L2+L3)",
      isSharedWinder: true,
      status: "RUNNING",
      speedSetInch: 54,
      startTime: new Date(now - 52 * hour).toISOString(),
      checkTime: new Date(now - 0.4 * hour).toISOString(),
      currentMeter: 4010,
      targetMeter: DEFAULT_TARGET_METERS,
      extendEnabled: false,
      extendMeters: 0,
      notes: "Normal",
    },
  ];

  return scenarios;
}

/**
 * Perhitungan metrik produksi per line
 */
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

  // ETA berbasis kecepatan aktual
  const remainingMinutesActual =
    actualMpm > 0 ? remainingMeter / actualMpm : Infinity;
  const etaActualMs = Number.isFinite(remainingMinutesActual)
    ? checkMs + remainingMinutesActual * 60 * 1000
    : null;

  // ETA berbasis kecepatan set
  const remainingMinutesSet =
    speedSetMpm > 0 ? remainingMeter / speedSetMpm : Infinity;
  const etaSetMs = Number.isFinite(remainingMinutesSet)
    ? checkMs + remainingMinutesSet * 60 * 1000
    : null;

  const etaDeltaHours =
    etaActualMs && etaSetMs ? (etaActualMs - etaSetMs) / (1000 * 3600) : 0;

  // Flag diagnostik sederhana & transparan untuk bos/engineer
  let diagnosticType = "NORMAL";
  let diagnosticLabel = "Normal";
  let diagnosticSeverity = "ok"; // ok | warn | alert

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
    etaDeltaHours,
    diagnosticType,
    diagnosticLabel,
    diagnosticSeverity,
  };
}

// ============================================================================
// KOMPONEN GRAFIK SVG (TANPA DEPENDENSI EKSTERNAL)
// ============================================================================
function EtaComparisonChart({ rows }) {
  const activeRows = rows.filter((r) => r.metrics.etaActualMs && r.metrics.etaSetMs);
  const now = Date.now();

  const chartData = activeRows.map((r) => ({
    id: r.id,
    actualHoursFromNow: Math.max(
      0,
      (r.metrics.etaActualMs - now) / (1000 * 3600)
    ),
    setHoursFromNow: Math.max(0, (r.metrics.etaSetMs - now) / (1000 * 3600)),
    variancePct: r.metrics.variancePct,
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
                {/* Bar ETA Set */}
                <div
                  className="absolute top-0 left-0 h-full bg-slate-400/50 dark:bg-slate-500/40 rounded-full"
                  style={{ width: `${setPct}%` }}
                />
                {/* Bar ETA Aktual */}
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

  const maxAbs = Math.max(15, ...stats.map((s) => Math.max(Math.abs(s.minVar), Math.abs(s.maxVar))));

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
          const halfWidth = 50; // pusat 0% di tengah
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
                {/* Garis tengah 0% */}
                <div
                  className="absolute top-0 bottom-0 w-px bg-slate-400 dark:bg-slate-500 z-10"
                  style={{ left: `${halfWidth}%` }}
                />
                {/* Bar rata-rata */}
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
function EditLineModal({ line, onClose, onSave }) {
  const [form, setForm] = useState(() => ({
    status: line.status,
    speedSetInch: line.speedSetInch,
    startTimeLocal: toDatetimeLocalValue(line.startTime),
    checkTimeLocal: toDatetimeLocalValue(line.checkTime),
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
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm text-slate-900 dark:text-white"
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
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm text-slate-900 dark:text-white"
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
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm text-slate-900 dark:text-white"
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
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm text-slate-900 dark:text-white"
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
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm text-slate-900 dark:text-white"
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
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm text-slate-900 dark:text-white"
                required
              />
            </div>
          </div>

          {/* Extend Target */}
          <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-3">
            <label className="flex items-center gap-2.5 text-sm font-medium text-slate-800 dark:text-slate-200 cursor-pointer">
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
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm text-slate-900 dark:text-white"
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
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm text-slate-900 dark:text-white"
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              Batal
            </button>
            <button
              type="submit"
              className="px-5 py-2 rounded-xl text-sm font-semibold bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm"
            >
              Simpan Perubahan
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
export default function App() {
  const [lines, setLines] = useState(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length === 15) return parsed;
      }
    } catch {
      // fallback ke seed data
    }
    return createSeedData();
  });

  const [machineFilter, setMachineFilter] = useState("ALL");
  const [diagFilter, setDiagFilter] = useState("ALL");
  const [searchQuery, setSearchQuery] = useState("");
  const [editingLine, setEditingLine] = useState(null);
  const [toastMessage, setToastMessage] = useState("");

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(lines));
    } catch {
      // abaikan error kuota storage
    }
  }, [lines]);

  const showToast = (msg) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(""), 3200);
  };

  // Hitung metrik semua line
  const enrichedLines = useMemo(
    () => lines.map((line) => ({ ...line, metrics: computeLineMetrics(line) })),
    [lines]
  );

  // Diagnostik khusus Line 2 & Line 3 yang berbagi winder (per mesin)
  const sharedWinderDiagnostics = useMemo(() => {
    const machines = ["M1", "M2", "M3", "M4", "M5"];
    return machines.map((m) => {
      const l2 = enrichedLines.find((r) => r.machine === m && r.line === 2);
      const l3 = enrichedLines.find((r) => r.machine === m && r.line === 3);
      const diffMeters = Math.abs((l2?.currentMeter || 0) - (l3?.currentMeter || 0));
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

  // Ringkasan eksekutif (KPI)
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

  // Filter tabel/grid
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

  // Handlers
  const handleSaveLine = (updated) => {
    setLines((prev) => prev.map((l) => (l.id === updated.id ? updated : l)));
    setEditingLine(null);
    showToast(`Data ${updated.id} berhasil diperbarui.`);
  };

  const handleResetData = () => {
    const fresh = createSeedData();
    setLines(fresh);
    showToast("Data simulasi contoh telah di-reset.");
  };

  const handleSimulateDrift = () => {
    const nowIso = new Date().toISOString();
    setLines((prev) =>
      prev.map((l, idx) => {
        if (idx % 3 === 0) {
          return {
            ...l,
            checkTime: nowIso,
            currentMeter: Math.round(l.currentMeter * 1.16),
            notes: "Simulasi lonjakan counter winder (+16%)",
          };
        }
        if (idx % 4 === 0) {
          return {
            ...l,
            checkTime: nowIso,
            currentMeter: Math.round(l.currentMeter * 0.84),
            notes: "Simulasi slip / drift speed (-16%)",
          };
        }
        return { ...l, checkTime: nowIso };
      })
    );
    showToast("Simulasi anomali speed & counter winder dijalankan.");
  };

  const handleExportCsv = () => {
    const headers = [
      "Line_ID",
      "Mesin",
      "Line",
      "Winder_ID",
      "Status",
      "Speed_Set_in_min",
      "Speed_Set_m_min",
      "Actual_Speed_in_min",
      "Actual_Speed_m_min",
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
        m.speedSetMpm.toFixed(3),
        m.actualIpm.toFixed(2),
        m.actualMpm.toFixed(3),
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
      {/* Header */}
      <header className="sticky top-0 z-30 bg-white/90 dark:bg-slate-900/90 backdrop-blur-md border-b border-slate-200 dark:border-slate-800">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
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
                  24/7 Non-Stop
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                5 Mesin (M1–M5) • 15 Line • 10 Winder (L1 mandiri, L2+L3 sharing) • Konversi 1 in = 0.0254 m
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={handleSimulateDrift}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Simulasi Anomali
            </button>
            <button
              onClick={handleResetData}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Reset Contoh
            </button>
            <button
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm"
            >
              <Download className="w-3.5 h-3.5" />
              Ekspor CSV
            </button>
          </div>
        </div>
      </header>

      {/* Toast */}
      {toastMessage && (
        <div className="fixed bottom-5 right-5 z-50 bg-slate-900 text-white text-xs font-medium px-4 py-3 rounded-xl shadow-lg flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-400" />
          {toastMessage}
        </div>
      )}

      <main className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-6">
        {/* (1) RINGKASAN EKSEKUTIF KPI */}
        <section className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-sm">
            <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 text-xs font-medium mb-2">
              <span>Total Line Aktif</span>
              <Activity className="w-4 h-4 text-indigo-600" />
            </div>
            <div className="text-2xl font-bold text-slate-900 dark:text-white">
              {kpis.activeCount} / {kpis.totalCount} Line
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              10 Winder terpasang (5 sharing L2+L3)
            </p>
          </div>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-sm">
            <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 text-xs font-medium mb-2">
              <span>Estimasi Selesai Terdekat / Terjauh</span>
              <Clock className="w-4 h-4 text-emerald-600" />
            </div>
            <div className="text-sm font-bold text-slate-900 dark:text-white">
              {kpis.earliest
                ? `${kpis.earliest.id}: ${formatDateTimeId(kpis.earliest.eta)}`
                : "-"}
            </div>
            <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Terjauh:{" "}
              {kpis.latest
                ? `${kpis.latest.id} (${formatDateTimeId(kpis.latest.eta)})`
                : "-"}
            </div>
          </div>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-sm">
            <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 text-xs font-medium mb-2">
              <span>Rata-Rata Variansi Meter / Speed</span>
              <Gauge className="w-4 h-4 text-amber-500" />
            </div>
            <div
              className={`text-2xl font-bold ${
                Math.abs(kpis.avgVariance) >= 10
                  ? "text-amber-600 dark:text-amber-400"
                  : "text-slate-900 dark:text-white"
              }`}
            >
              {kpis.avgVariance >= 0 ? "+" : ""}
              {kpis.avgVariance.toFixed(1)}%
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Dibanding ekspektasi speed set konvensional
            </p>
          </div>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-sm">
            <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 text-xs font-medium mb-2">
              <span>Jumlah Anomali Winder / Speed</span>
              <AlertTriangle className="w-4 h-4 text-rose-600" />
            </div>
            <div
              className={`text-2xl font-bold ${
                kpis.anomalyCount > 0
                  ? "text-rose-600 dark:text-rose-400"
                  : "text-emerald-600 dark:text-emerald-400"
              }`}
            >
              {kpis.anomalyCount} Peringatan
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              {kpis.lineAnomalies} line • {kpis.sharedAlerts} sharing L2+L3
            </p>
          </div>
        </section>

        {/* (3) PANEL DIAGNOSTIK KHUSUS LINE 2 & LINE 3 (SHARED WINDER) */}
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
            <div className="flex items-center gap-2">
              <Layers className="w-5 h-5 text-indigo-600" />
              <div>
                <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                  Diagnostik Winder Bersama (Line 2 & Line 3 per Mesin)
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Jika L2 dan L3 memiliki selisih meter signifikan (≥500 m atau ≥10%) pada speed set sama, sistem menandai potensi gangguan.
                </p>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-5 gap-3">
            {sharedWinderDiagnostics.map((d) => (
              <div
                key={d.machine}
                className={`rounded-xl p-3.5 border ${
                  d.isAlert
                    ? "bg-rose-50/80 dark:bg-rose-950/30 border-rose-300 dark:border-rose-800"
                    : "bg-slate-50 dark:bg-slate-800/50 border-slate-200 dark:border-slate-700"
                }`}
              >
                <div className="flex items-center justify-between mb-1.5">
                  <span className="text-xs font-bold text-slate-900 dark:text-white">
                    {d.machine} • {d.winderId}
                  </span>
                  {d.isAlert ? (
                    <span className="px-2 py-0.5 text-[10px] font-bold rounded-full bg-rose-600 text-white">
                      ALERT
                    </span>
                  ) : (
                    <span className="px-2 py-0.5 text-[10px] font-semibold rounded-full bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">
                      OK
                    </span>
                  )}
                </div>
                <div className="text-xs text-slate-600 dark:text-slate-300 space-y-0.5">
                  <div>
                    L2: <strong>{d.l2?.currentMeter.toLocaleString("id-ID")} m</strong> ({d.l2?.speedSetInch} in/m)
                  </div>
                  <div>
                    L3: <strong>{d.l3?.currentMeter.toLocaleString("id-ID")} m</strong> ({d.l3?.speedSetInch} in/m)
                  </div>
                  <div className="pt-1 font-mono text-[11px]">
                    Selisih: {d.diffMeters.toLocaleString("id-ID")} m ({d.diffPct.toFixed(1)}%)
                  </div>
                </div>
                {d.isAlert && (
                  <div className="mt-2 pt-2 border-t border-rose-200 dark:border-rose-800 text-[11px] font-semibold text-rose-700 dark:text-rose-300 flex items-start gap-1">
                    <Wrench className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span>Cek Counter / Tension / Slip Line</span>
                  </div>
                )}
              </div>
            ))}
          </div>
        </section>

        {/* (5) GRAFIK PERBANDINGAN ETA & DISTRIBUSI VARIANSI */}
        <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <EtaComparisonChart rows={enrichedLines} />
          <MachineVarianceChart rows={enrichedLines} />
        </section>

        {/* (2) FILTER & TABEL/GRID 5 MESIN x 3 LINE */}
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-sm overflow-hidden">
          <div className="p-4 sm:p-5 border-b border-slate-200 dark:border-slate-800 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-white">
                Monitoring Detail 5 Mesin × 3 Line (15 Line)
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Klik tombol Edit untuk mengupdate waktu cek, meter aktual, speed set, atau extend target.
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
                    className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition ${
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
                      className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition"
                    >
                      <td className="py-3 px-3 font-mono font-bold text-slate-900 dark:text-white whitespace-nowrap">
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
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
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
                        <div className="font-semibold text-slate-900 dark:text-white">
                          {row.currentMeter.toLocaleString("id-ID")} m
                        </div>
                        <div className="text-[11px] text-slate-500">
                          Target: {m.finalTargetMeter.toLocaleString("id-ID")} m
                          {row.extendEnabled && (
                            <span className="ml-1 text-indigo-600 dark:text-indigo-400 font-semibold">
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
                              ? "text-amber-600 dark:text-amber-400"
                              : "text-sky-600 dark:text-sky-400"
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
                        <div className="font-semibold text-slate-900 dark:text-white">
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
                              ? "bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300"
                              : m.diagnosticSeverity === "warn"
                              ? "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300"
                              : "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300"
                          }`}
                        >
                          {m.diagnosticLabel}
                        </span>
                        {row.notes && (
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 truncate">
                            {row.notes}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3 text-right whitespace-nowrap">
                        <button
                          onClick={() => setEditingLine(row)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-indigo-600 hover:text-white text-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-indigo-600 text-xs font-semibold transition"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                          Edit
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        {/* Catatan Metodologi Singkat */}
        <footer className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 text-xs text-slate-500 dark:text-slate-400 flex items-start gap-2.5">
          <Info className="w-4 h-4 text-indigo-600 shrink-0 mt-0.5" />
          <div>
            <strong className="text-slate-700 dark:text-slate-200">
              Catatan Formula:
            </strong>{" "}
            Kecepatan aktual dihitung dari <code>Meter Saat Ini / (Waktu Cek - Waktu Start)</code>. Variansi membandingkan meter aktual terhadap ekspektasi <code>Speed Set (in/min) × 0.0254 × menit</code>. Data tersimpan otomatis di <code>localStorage</code> browser.
          </div>
        </footer>
      </main>

      {/* (4) MODAL UPDATE DATA PER LINE */}
      {editingLine && (
        <EditLineModal
          line={editingLine}
          onClose={() => setEditingLine(null)}
          onSave={handleSaveLine}
        />
      )}
    </div>
  );
}