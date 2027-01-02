import React, { useState, useEffect, useMemo, useCallback, useRef } from "react";
import {
  fetchProductionLines,
  updateProductionLine,
  subscribeProductionLines,
  fetchMoHistory,
  recordMoHistory,
} from "../lib/productionApi";
import { supabase } from "../lib/supabaseClient";
import {
  Activity,
  CheckCircle2,
  Clock,
  Download,
  Edit3,
  Factory,
  RefreshCw,
  Search,
  TrendingDown,
  TrendingUp,
  X,
  Lock,
  LogOut,
  Plus,
  CheckSquare,
  History,
  LayoutGrid,
  Table2,
  ShieldAlert,
  Wrench,
  Copy,
  UserPlus,
  Users,
  CalendarRange,
  BellRing,
} from "lucide-react";

// ============================================================================
// KONSTANTA & UTILITAS KONVERSI
// ============================================================================
const INCH_TO_METER = 0.0254;
const DEFAULT_TARGET_METERS = 7360;
const SPEED_OPTIONS = [54, 42]; // inch / menit
const STATUS_OPTIONS = ["RUNNING", "STANDBY", "PAUSED", "MAINTENANCE", "COMPLETED"];
const MACHINES = ["M1", "M2", "M3", "M4", "M5"];
const MEMBER_POSITIONS = ["Resin", "Pultrution", "Winder"];
const LIVE_TICK_MS = 60_000;
const ACCENT_HEX = "#E87A3E";
const SHIFT_STORAGE_KEY = "cci_shift_config_v2";

// Tanggal anchor kalender: Kamis, 31 Desember 2026 (UTC midnight untuk hitung hari)
const ANCHOR_DAY_INDEX = Math.floor(Date.UTC(2026, 11, 31) / 86_400_000);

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

// ============================================================================
// LOGIKA SHIFT KERJA (24/7 & 24/5)
// ============================================================================
function toDayIndexWib(dateInput) {
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  const parts = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
  const [y, m, day] = parts.split("-").map(Number);
  return Math.floor(Date.UTC(y, m - 1, day) / 86_400_000);
}

function toIsoDateWib(dayIndex) {
  return new Date(dayIndex * 86_400_000).toISOString().slice(0, 10);
}

function formatDayShortId(dayIndex) {
  const d = new Date(dayIndex * 86_400_000);
  return new Intl.DateTimeFormat("id-ID", {
    timeZone: "UTC",
    weekday: "short",
    day: "2-digit",
    month: "short",
  }).format(d);
}

function build247Cycle(startShift, startDayInBlock) {
  const blocks = [
    { shift: 3, workDays: 5, restDays: 2, nextShift: 2 },
    { shift: 2, workDays: 5, restDays: 2, nextShift: 1 },
    { shift: 1, workDays: 5, restDays: 1, nextShift: 3 },
  ];
  const cycle = [];
  let curShift = startShift;

  for (let b = 0; b < 3; b += 1) {
    const spec = blocks.find((x) => x.shift === curShift) || blocks[0];
    for (let i = 1; i <= spec.workDays; i += 1) {
      cycle.push({
        type: "WORK",
        shift: curShift,
        dayInBlock: i,
        label: `Shift ${curShift} • H${i}`,
      });
    }
    for (let r = 1; r <= spec.restDays; r += 1) {
      cycle.push({
        type: "OFF",
        shift: null,
        dayInBlock: r,
        nextShift: spec.nextShift,
        label: `Libur ${r}/${spec.restDays} → S${spec.nextShift}`,
      });
    }
    curShift = spec.nextShift;
  }

  const initialIndex = (() => {
    if (startShift === 2) return 7 + Math.max(0, Math.min(4, startDayInBlock - 1));
    if (startShift === 3) return Math.max(0, Math.min(4, startDayInBlock - 1));
    if (startShift === 1) return 14 + Math.max(0, Math.min(4, startDayInBlock - 1));
    return 19;
  })();

  return { cycle, initialIndex };
}

function get247Assignment(groupNo, dayIndex) {
  const seeds = {
    1: { startShift: 2, startDayInBlock: 1, offsetOverride: 7 },
    2: { startShift: 3, startDayInBlock: 3, offsetOverride: 2 },
    3: { startShift: 1, startDayInBlock: 4, offsetOverride: 17 },
    4: { startShift: 2, startDayInBlock: 5, offsetOverride: 12 },
  };
  const seed = seeds[groupNo] || seeds[1];
  const { cycle } = build247Cycle(seed.startShift, seed.startDayInBlock);
  const diff = dayIndex - ANCHOR_DAY_INDEX;
  const idx =
    (((seed.offsetOverride + diff) % cycle.length) + cycle.length) %
    cycle.length;
  return cycle[idx];
}

function get245Assignment(groupNo, dayIndex) {
  const d = new Date(dayIndex * 86_400_000);
  const dow = d.getUTCDay();
  const mondayAnchor = ANCHOR_DAY_INDEX - 3;
  const weekDiff = Math.floor((dayIndex - mondayAnchor) / 7);

  const rotOrder = [3, 2, 1];
  const baseShift = (((groupNo - 1) - weekDiff) % 3 + 3) % 3;
  const shift = rotOrder[baseShift];

  if (dow === 0 || dow === 6) {
    const nextShift = rotOrder[(((groupNo - 1) - (weekDiff + 1)) % 3 + 3) % 3];
    return {
      type: "OFF",
      shift: null,
      dayInBlock: dow === 6 ? 1 : 2,
      label: `Libur (${dow === 6 ? "Sabtu" : "Minggu"}) → S${nextShift}`,
    };
  }

  return {
    type: "WORK",
    shift,
    dayInBlock: dow,
    label: `Shift ${shift} • H${dow}`,
  };
}

function normalizeGroupMembers(group) {
  const rawList = Array.isArray(group?.members)
    ? group.members
    : Array.isArray(group?.member_ids)
    ? group.member_ids.map((id) => ({ employeeId: String(id), position: "Winder" }))
    : [];
  const count = Math.max(1, Math.min(20, Number(group?.memberCount ?? group?.member_count ?? 2) || 2));
  const members = rawList
    .filter((m) => m && (m.employeeId || m.employee_id))
    .slice(0, count)
    .map((m) => ({
      employeeId: String(m.employeeId ?? m.employee_id),
      position: MEMBER_POSITIONS.includes(m.position) ? m.position : "Winder",
    }));
  return {
    groupNo: Number(group?.groupNo ?? group?.group_no ?? 1),
    memberCount: count,
    members,
  };
}

function createDefaultShiftState() {
  return {
    activeMode: "24/7",
    groups: {
      "24/7": [
        { groupNo: 1, memberCount: 2, members: [] },
        { groupNo: 2, memberCount: 2, members: [] },
        { groupNo: 3, memberCount: 2, members: [] },
        { groupNo: 4, memberCount: 2, members: [] },
      ],
      "24/5": [
        { groupNo: 1, memberCount: 2, members: [] },
        { groupNo: 2, memberCount: 2, members: [] },
        { groupNo: 3, memberCount: 2, members: [] },
      ],
    },
  };
}

// ============================================================================
// ALERT OTOMATIS (SUARA + GETAR + NOTIFIKASI BROWSER)
// ============================================================================
function playTargetBeep() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.28);
    window.setTimeout(() => ctx.close().catch(() => {}), 400);
  } catch {
    // ignore audio autoplay restriction
  }
}

function triggerOperatorDeviceAlert(title, body) {
  try {
    if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
      navigator.vibrate([250, 120, 250]);
    }
  } catch {
    // ignore vibrate error
  }
  playTargetBeep();
  try {
    if (
      typeof Notification !== "undefined" &&
      Notification.permission === "granted"
    ) {
      new Notification(title, { body });
    }
  } catch {
    // ignore notification error
  }
}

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
  if (!Number.isFinite(m) || m < 1 || m > 5) return "W2";
  const base = (m - 1) * 2;
  return l === 1 ? `W${base + 2}` : `W${base + 1}`;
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
    winderId: getWinderCode(machineNum, lineNo),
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
    winder_id: getWinderCode(machineNum, updated.line),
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
      targetReachedLive: false,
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
  const targetReachedLive =
    finalTargetMeter > 0 && liveMeterEstimate >= finalTargetMeter;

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
    targetReachedLive,
    etaActualMs,
    etaSetMs,
    etaDeltaHours,
    diagnosticType,
    diagnosticLabel,
    diagnosticSeverity,
  };
}

// ============================================================================
// KOMPONEN SHIFT KERJA (24/7 & 24/5) + POSISI MEMBER
// ============================================================================
function ShiftScheduleSection({
  shiftState,
  employees,
  canEdit,
  onChangeMode,
  onUpdateGroup,
}) {
  const [selectedDateStr, setSelectedDateStr] = useState("2026-12-31");
  const mode = shiftState.activeMode;
  const groups = shiftState.groups[mode] || [];
  const selectedDayIndex = useMemo(() => {
    const parsed = new Date(`${selectedDateStr}T12:00:00+07:00`);
    return Number.isNaN(parsed.getTime())
      ? ANCHOR_DAY_INDEX
      : toDayIndexWib(parsed);
  }, [selectedDateStr]);

  const previewDays = useMemo(
    () => Array.from({ length: 7 }, (_, i) => selectedDayIndex + i),
    [selectedDayIndex]
  );

  const getEmployeeLabel = useCallback(
    (id) => {
      const found = employees.find((e) => String(e.id) === String(id));
      if (!found) return String(id);
      return `${found.full_name}${found.nik ? ` (${found.nik})` : ""}`;
    },
    [employees]
  );

  return (
    <section className="bg-white border border-[#E8DDD5] rounded-2xl shadow-xs overflow-hidden">
      <div className="p-4 sm:p-5 border-b border-[#E8DDD5] flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <div className="p-2 rounded-xl bg-[#FDF2EC] text-[#C85F27] border border-[#F3D2BE]">
            <CalendarRange className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-black uppercase tracking-wide text-[#241C18]">
              Shift Kerja & Rotasi Grup
            </h2>
            <p className="text-xs text-[#7B6D62]">
              {mode === "24/7"
                ? "4 Grup • S3 (5 kerja, 2 libur → S2) • S2 (5 kerja, 2 libur → S1) • S1 (5 kerja, 1 libur → S3)"
                : "3 Grup • Senin–Jumat 3 shift (Sabtu–Minggu libur) • Rotasi tiap Senin"}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center p-1 rounded-xl border border-[#E8DDD5] bg-[#FAF6F3]">
            <button
              onClick={() => onChangeMode("24/7")}
              className={`px-3 py-1 rounded-lg text-xs font-mono font-bold ${
                mode === "24/7"
                  ? "bg-[#E87A3E] text-white"
                  : "text-[#6E6056] hover:text-[#241C18]"
              }`}
            >
              24/7 (4 Grup)
            </button>
            <button
              onClick={() => onChangeMode("24/5")}
              className={`px-3 py-1 rounded-lg text-xs font-mono font-bold ${
                mode === "24/5"
                  ? "bg-[#E87A3E] text-white"
                  : "text-[#6E6056] hover:text-[#241C18]"
              }`}
            >
              24/5 (3 Grup)
            </button>
          </div>

          <input
            type="date"
            value={selectedDateStr}
            onChange={(e) => setSelectedDateStr(e.target.value)}
            className="rounded-xl border border-[#D9CBBF] bg-[#FAF6F3] text-[#241C18] px-3 py-1.5 text-xs font-mono"
          />
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4 p-4 sm:p-5">
        {groups.map((grp) => {
          const assignment =
            mode === "24/7"
              ? get247Assignment(grp.groupNo, selectedDayIndex)
              : get245Assignment(grp.groupNo, selectedDayIndex);
          const members = Array.isArray(grp.members) ? grp.members : [];

          return (
            <div
              key={`${mode}-g${grp.groupNo}`}
              className="rounded-2xl border border-[#E8DDD5] bg-[#FAF6F3] p-4 space-y-3"
            >
              <div className="flex items-start justify-between gap-2 pb-2.5 border-b border-[#E8DDD5]">
                <div>
                  <div className="font-mono text-sm font-black text-[#241C18]">
                    Grup {grp.groupNo}
                  </div>
                  <div className="text-[11px] font-mono text-[#7B6D62]">
                    {formatDayShortId(selectedDayIndex)}
                  </div>
                </div>
                <span
                  className={`px-2 py-0.5 text-[10px] font-mono font-bold rounded border ${
                    assignment.type === "WORK"
                      ? "bg-[#FDF2EC] text-[#C85F27] border-[#F3D2BE]"
                      : "bg-slate-200 text-slate-700 border-slate-300"
                  }`}
                >
                  {assignment.label}
                </span>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-[#5B4F46] mb-1">
                  Jumlah Member
                </label>
                <input
                  type="number"
                  min={1}
                  max={20}
                  disabled={!canEdit}
                  value={grp.memberCount}
                  onChange={(e) => {
                    const count = Math.max(1, Math.min(20, Number(e.target.value) || 1));
                    onUpdateGroup(mode, grp.groupNo, {
                      memberCount: count,
                      members: members.slice(0, count),
                    });
                  }}
                  className="w-full rounded-xl border border-[#D9CBBF] bg-white px-3 py-1.5 text-xs font-mono"
                />
              </div>

              <div className="space-y-2">
                <div className="text-[11px] font-semibold text-[#5B4F46]">
                  Member & Posisi ({members.length}/{grp.memberCount})
                </div>
                {Array.from({ length: grp.memberCount }, (_, slotIdx) => {
                  const slot = members[slotIdx] || { employeeId: "", position: "Winder" };
                  return (
                    <div key={slotIdx} className="grid grid-cols-12 gap-1.5">
                      <select
                        disabled={!canEdit}
                        value={slot.employeeId}
                        onChange={(e) => {
                          const next = [...members];
                          next[slotIdx] = {
                            employeeId: e.target.value,
                            position: slot.position || "Winder",
                          };
                          onUpdateGroup(mode, grp.groupNo, {
                            members: next.filter((x) => x.employeeId),
                          });
                        }}
                        className="col-span-7 rounded-lg border border-[#D9CBBF] bg-white px-2 py-1.5 text-xs"
                      >
                        <option value="">-- Slot {slotIdx + 1} --</option>
                        {employees.map((emp) => (
                          <option key={emp.id} value={emp.id}>
                            {emp.full_name} {emp.nik ? `(${emp.nik})` : ""}
                          </option>
                        ))}
                      </select>

                      <select
                        disabled={!canEdit}
                        value={slot.position || "Winder"}
                        onChange={(e) => {
                          if (!slot.employeeId) return;
                          const next = [...members];
                          next[slotIdx] = {
                            employeeId: slot.employeeId,
                            position: e.target.value,
                          };
                          onUpdateGroup(mode, grp.groupNo, {
                            members: next.filter((x) => x.employeeId),
                          });
                        }}
                        className="col-span-5 rounded-lg border border-[#D9CBBF] bg-white px-1.5 py-1.5 text-[11px] font-mono"
                      >
                        {MEMBER_POSITIONS.map((pos) => (
                          <option key={pos} value={pos}>
                            {pos}
                          </option>
                        ))}
                      </select>
                    </div>
                  );
                })}

                {members.length > 0 && (
                  <div className="flex flex-wrap gap-1 pt-1">
                    {members.map((m, idx) => (
                      <span
                        key={`${m.employeeId}-${idx}`}
                        className="px-2 py-0.5 text-[10px] font-mono rounded-full bg-white border border-[#E8DDD5] text-[#5B4F46]"
                      >
                        {getEmployeeLabel(m.employeeId)} • {m.position}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <div className="px-4 sm:px-5 pb-5">
        <div className="text-xs font-mono font-bold uppercase text-[#6E6056] mb-2">
          Proyeksi 7 Hari ({mode}) mulai {toIsoDateWib(selectedDayIndex)}
        </div>
        <div className="overflow-x-auto border border-[#E8DDD5] rounded-xl">
          <table className="w-full text-left border-collapse text-xs font-mono">
            <thead>
              <tr className="bg-[#FAF6F3] text-[#6E6056] border-b border-[#E8DDD5]">
                <th className="py-2 px-3">Grup</th>
                {previewDays.map((dayIdx) => (
                  <th key={dayIdx} className="py-2 px-3 whitespace-nowrap">
                    {formatDayShortId(dayIdx)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EFE6DF]">
              {groups.map((grp) => (
                <tr key={grp.groupNo}>
                  <td className="py-2 px-3 font-bold text-[#241C18]">
                    Grup {grp.groupNo}
                  </td>
                  {previewDays.map((dayIdx) => {
                    const a =
                      mode === "24/7"
                        ? get247Assignment(grp.groupNo, dayIdx)
                        : get245Assignment(grp.groupNo, dayIdx);
                    return (
                      <td key={dayIdx} className="py-2 px-3 whitespace-nowrap">
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                            a.type === "WORK"
                              ? "bg-[#FDF2EC] text-[#C85F27]"
                              : "bg-slate-100 text-slate-600"
                          }`}
                        >
                          {a.type === "WORK" ? `S${a.shift}·H${a.dayInBlock}` : "LIBUR"}
                        </span>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}

// ============================================================================
// KOMPONEN GRAFIK SVG (BAR DISESUAIKAN DENGAN METER AKTUAL)
// ============================================================================
function EtaComparisonChart({ rows, nowTick }) {
  const activeRows = rows.filter(
    (r) => hasActiveMo(r) && r.metrics.finalTargetMeter > 0
  );

  const chartData = activeRows.map((r) => {
    const actualMeter = Number(r.currentMeter || 0);
    const targetMeter = Number(r.metrics.finalTargetMeter || DEFAULT_TARGET_METERS);
    const meterPct = Math.min(100, (actualMeter / targetMeter) * 100);
    const remainingHours =
      r.metrics.etaActualMs !== null
        ? Math.max(0, (r.metrics.etaActualMs - nowTick) / (1000 * 3600))
        : 0;

    return {
      id: r.id,
      moNumber: r.moNumber,
      actualMeter,
      targetMeter,
      meterPct,
      remainingHours,
      isAlert: r.metrics.diagnosticSeverity === "alert" || r.metrics.targetReachedLive,
    };
  });

  return (
    <div className="bg-white border border-[#E8DDD5] rounded-2xl p-5 shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
        <div>
          <h3 className="text-sm font-bold tracking-wide uppercase text-[#241C18]">
            ETA Burn Radar (Jam dari Sekarang)
          </h3>
          <p className="text-xs text-[#7B6D62]">
            Bar proporsional terhadap meter aktual vs target akhir
          </p>
        </div>
        <div className="flex items-center gap-4 text-xs text-[#5B4F46]">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-[#E87A3E]" />
            Meter Aktual
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-[#E8DDD5]" />
            Target Akhir
          </span>
        </div>
      </div>

      {chartData.length === 0 ? (
        <div className="py-10 text-center text-xs text-[#9C8E83] font-mono">
          NO ACTIVE MO ON RADAR
        </div>
      ) : (
        <div className="space-y-2.5 max-h-[340px] overflow-y-auto pr-1">
          {chartData.map((d) => (
            <div key={d.id} className="text-xs">
              <div className="flex items-center justify-between mb-1">
                <span className="font-mono font-semibold text-[#241C18]">
                  {d.id}
                  {d.moNumber ? (
                    <span className="ml-1.5 font-sans font-normal text-[#C85F27]">
                      {d.moNumber}
                    </span>
                  ) : null}
                </span>
                <span className="text-[#6E6056] font-mono">
                  <strong className={d.isAlert ? "text-rose-600" : "text-[#C85F27]"}>
                    {d.actualMeter.toLocaleString("id-ID")}m
                  </strong>{" "}
                  / {d.targetMeter.toLocaleString("id-ID")}m ({d.meterPct.toFixed(0)}% •{" "}
                  {d.remainingHours.toFixed(1)}j)
                </span>
              </div>
              <div className="relative h-3.5 bg-[#F3ECE6] rounded-full overflow-hidden">
                <div
                  className={`relative h-full rounded-full transition-all ${
                    d.isAlert ? "bg-rose-500" : "bg-[#E87A3E]"
                  }`}
                  style={{ width: `${d.meterPct}%` }}
                />
              </div>
            </div>
          ))}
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
    <div className="bg-white border border-[#E8DDD5] rounded-2xl p-5 shadow-xs">
      <div className="mb-4">
        <h3 className="text-sm font-bold tracking-wide uppercase text-[#241C18]">
          Variance Pulse per Mesin (%)
        </h3>
        <p className="text-xs text-[#7B6D62]">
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
                <span className="font-mono font-bold text-[#241C18]">
                  {s.machine}{" "}
                  <span className="text-[#8E8075] font-normal">
                    ({s.count} live)
                  </span>
                </span>
                <span className="font-mono text-[#5B4F46]">
                  <strong
                    className={
                      Math.abs(s.avgVar) >= 10 ? "text-amber-700" : "text-emerald-700"
                    }
                  >
                    {s.avgVar >= 0 ? "+" : ""}
                    {s.avgVar.toFixed(1)}%
                  </strong>{" "}
                  <span className="text-[#8E8075]">
                    [{s.minVar.toFixed(1)}..{s.maxVar >= 0 ? "+" : ""}
                    {s.maxVar.toFixed(1)}]
                  </span>
                </span>
              </div>

              <div className="relative h-5 bg-[#F3ECE6] rounded-lg overflow-hidden border border-[#E8DDD5]">
                <div
                  className="absolute top-0 bottom-0 w-px bg-[#9C8E83] z-10"
                  style={{ left: `${halfWidth}%` }}
                />
                <div
                  className={`absolute top-1 bottom-1 rounded transition-all ${
                    isPositive ? "bg-amber-500/90" : "bg-[#E87A3E]/90"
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

      <div className="mt-4 pt-3 border-t border-[#EFE6DF] flex items-center justify-between text-[11px] font-mono text-[#8E8075]">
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
function NextStartRundownSection({ lines, nowTick, onCopyText }) {
  const [sourceMode, setSourceMode] = useState("eta");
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
    <section className="bg-white border border-[#E8DDD5] rounded-2xl shadow-xs overflow-hidden">
      <div className="p-4 sm:p-5 border-b border-[#E8DDD5] flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <div className="p-2 rounded-xl bg-[#FDF2EC] text-[#C85F27] border border-[#F3D2BE]">
            <Wrench className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-black uppercase tracking-wide text-[#241C18]">
              Rundown Estimasi Next Start Mesin
            </h2>
            <p className="text-xs text-[#7B6D62]">
              Urutan baku 11 jam (Sampel 30m → Pretelin 30m → Tooling 60m → Setup 180m → QC 60m → Manasin 60m → Startup 90m → 5S 30m).
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center p-1 rounded-xl border border-[#E8DDD5] bg-[#FAF6F3]">
            <button
              onClick={() => setSourceMode("eta")}
              className={`px-2.5 py-1 rounded-lg text-xs font-semibold ${
                sourceMode === "eta"
                  ? "bg-[#E87A3E] text-white"
                  : "text-[#6E6056] hover:text-[#241C18]"
              }`}
            >
              Dari ETA Live
            </button>
            <button
              onClick={() => setSourceMode("custom")}
              className={`px-2.5 py-1 rounded-lg text-xs font-semibold ${
                sourceMode === "custom"
                  ? "bg-[#E87A3E] text-white"
                  : "text-[#6E6056] hover:text-[#241C18]"
              }`}
            >
              Set Manual Job Complete
            </button>
          </div>

          <button
            onClick={handleCopyAll}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold bg-[#FDF2EC] hover:bg-[#E87A3E] hover:text-white text-[#C85F27] border border-[#F3D2BE] transition"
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
            className="rounded-2xl border border-[#E8DDD5] bg-[#FAF6F3] p-4 space-y-3"
          >
            <div className="flex items-start justify-between gap-2 pb-2.5 border-b border-[#E8DDD5]">
              <div>
                <div className="font-mono text-sm font-black text-[#C85F27]">
                  MESIN {card.machine.replace("M", "")} — job complete{" "}
                  {formatHmWib(card.completeMs)}
                </div>
                <div className="text-[11px] font-mono text-[#7B6D62] mt-0.5">
                  Next start: {formatDateTimeId(card.nextStartMs)}
                  {sourceMode === "eta" && card.isFallback ? " (fallback now)" : ""}
                </div>
              </div>
              <span className="px-2 py-0.5 text-[10px] font-mono font-bold rounded bg-[#FDF2EC] text-[#C85F27] border border-[#F3D2BE]">
                11J
              </span>
            </div>

            {sourceMode === "custom" && (
              <div>
                <label className="block text-[10px] font-mono uppercase text-[#7B6D62] mb-1">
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
                  className="w-full rounded-lg border border-[#D9CBBF] bg-white text-[#241C18] px-2.5 py-1.5 text-xs font-mono"
                />
              </div>
            )}

            <ul className="space-y-1.5 text-xs font-mono">
              {card.items.map((step) => (
                <li
                  key={step.label}
                  className="flex items-center justify-between gap-2"
                >
                  <span className="text-[#6E6056]">
                    <span className="text-[#A89C92] mr-1">-</span>
                    {step.rangeLabel}
                  </span>
                  <span className="font-semibold text-[#241C18] text-right truncate">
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
          (l) => l.metrics.diagnosticSeverity === "alert" || l.metrics.targetReachedLive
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
            className={`rounded-2xl border bg-white p-4 flex flex-col justify-between transition ${
              alertCount > 0
                ? "border-rose-400 shadow-xs"
                : activeCount > 0
                ? "border-[#E87A3E]/60"
                : "border-[#E8DDD5]"
            }`}
          >
            <div>
              <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#EFE6DF]">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-xl bg-[#FDF2EC] border border-[#F3D2BE] flex items-center justify-center font-mono font-black text-sm text-[#C85F27]">
                    {group.machine}
                  </div>
                  <div>
                    <div className="text-sm font-bold text-[#241C18] flex flex-wrap items-center gap-1.5">
                      <span>Rig {group.machine}</span>
                      {alertCount > 0 && (
                        <span className="px-1.5 py-0.5 text-[10px] font-mono font-bold rounded bg-rose-100 text-rose-700 border border-rose-200">
                          {alertCount} ALERT
                        </span>
                      )}
                      {rigDeltaInfo && (
                        <span
                          className={`px-1.5 py-0.5 text-[10px] font-mono font-bold rounded border ${
                            rigDeltaInfo.tone === "late"
                              ? "bg-rose-100 text-rose-700 border-rose-200"
                              : rigDeltaInfo.tone === "early"
                              ? "bg-emerald-100 text-emerald-700 border-emerald-200"
                              : "bg-[#F3ECE6] text-[#5B4F46] border-[#E8DDD5]"
                          }`}
                        >
                          AVG {rigDeltaInfo.label}
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] font-mono text-[#7B6D62]">
                      {activeCount}/3 LIVE • {totalMeter.toLocaleString("id-ID")} m
                    </div>
                  </div>
                </div>
                <div className="text-right font-mono">
                  <div className="text-xs font-bold text-[#241C18]">{avgProgress.toFixed(0)}%</div>
                  <div className="text-[10px] text-[#9C8E83]">LOAD</div>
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
                        m.targetReachedLive
                          ? "border-rose-400 bg-rose-50/70"
                          : "border-[#E8DDD5] bg-[#FAF6F3]"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span
                            className={`w-2 h-2 rounded-full shrink-0 ${
                              m.targetReachedLive
                                ? "bg-rose-600 animate-ping"
                                : active
                                ? "bg-[#E87A3E]"
                                : "bg-[#C7B9AE]"
                            }`}
                          />
                          <span className="font-mono font-bold text-xs text-[#241C18]">
                            {row.id}
                          </span>
                          <span className="px-1.5 py-0.5 text-[10px] font-mono rounded bg-white text-[#5B4F46] border border-[#E8DDD5]">
                            {row.winderId}
                            {row.isSharedWinder ? "·SH" : ""}
                          </span>
                          <span className="text-[11px] font-mono text-[#C85F27] truncate">
                            {active ? row.moNumber : "IDLE"}
                          </span>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          {m.targetReachedLive && (
                            <span className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded bg-rose-600 text-white">
                              TARGET TERCAPAI
                            </span>
                          )}
                          {deltaInfo && (
                            <span
                              className={`text-[10px] font-mono font-bold px-1.5 py-0.5 rounded border ${
                                deltaInfo.tone === "late"
                                  ? "bg-rose-100 text-rose-700 border-rose-200"
                                  : deltaInfo.tone === "early"
                                  ? "bg-emerald-100 text-emerald-700 border-emerald-200"
                                  : "bg-white text-[#5B4F46] border-[#E8DDD5]"
                              }`}
                            >
                              {deltaInfo.label}
                            </span>
                          )}
                          <span
                            className={`text-[10px] font-mono font-bold px-2 py-0.5 rounded-full ${
                              m.diagnosticSeverity === "alert"
                                ? "bg-rose-100 text-rose-700"
                                : m.diagnosticSeverity === "warn"
                                ? "bg-amber-100 text-amber-800"
                                : active
                                ? "bg-[#FDF2EC] text-[#C85F27]"
                                : "bg-[#EFE6DF] text-[#7B6D62]"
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
                              <div className="text-[#8E8075] text-[10px]">METER</div>
                              <div className="font-semibold text-[#241C18]">
                                {Number(row.currentMeter || 0).toLocaleString("id-ID")}m
                              </div>
                            </div>
                            <div>
                              <div className="text-[#8E8075] text-[10px]">LIVE/SET</div>
                              <div
                                className={`font-semibold ${
                                  m.targetReachedLive ? "text-rose-700" : "text-[#C85F27]"
                                }`}
                              >
                                {m.liveMeterEstimate !== null
                                  ? `${Math.round(m.liveMeterEstimate).toLocaleString("id-ID")}m`
                                  : "-"}
                              </div>
                            </div>
                            <div>
                              <div className="text-[#8E8075] text-[10px]">ETA</div>
                              <div className="font-semibold text-[#241C18]">
                                {m.etaActualMs ? formatDateTimeId(m.etaActualMs) : "-"}
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center justify-between text-[10px] font-mono text-[#7B6D62]">
                            <span>
                              {row.speedSetInch} in/m •{" "}
                              <strong
                                className={
                                  m.variancePct >= 0 ? "text-amber-700" : "text-[#C85F27]"
                                }
                              >
                                {m.variancePct >= 0 ? "+" : ""}
                                {m.variancePct.toFixed(1)}%
                              </strong>
                            </span>
                            <span>Start {formatDateTimeId(row.startTime)}</span>
                          </div>

                          <div className="w-full h-1.5 bg-[#E8DDD5] rounded-full overflow-hidden">
                            <div
                              className={`h-full rounded-full ${
                                m.targetReachedLive || m.diagnosticSeverity === "alert"
                                  ? "bg-rose-500"
                                  : "bg-[#E87A3E]"
                              }`}
                              style={{ width: `${m.progressPct}%` }}
                            />
                          </div>
                        </>
                      ) : (
                        <div className="text-[11px] font-mono text-[#7B6D62] flex items-center justify-between">
                          <span>Slot kosong — siap buka MO baru</span>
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
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white hover:bg-[#E87A3E] hover:text-white text-[#241C18] border border-[#D9CBBF] text-[11px] font-semibold transition"
                              >
                                <Edit3 className="w-3 h-3" />
                                Edit
                              </button>
                              <button
                                onClick={() => onCompleteMo(row)}
                                disabled={saving}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-600 hover:text-white text-emerald-700 border border-emerald-200 text-[11px] font-semibold transition"
                              >
                                <CheckSquare className="w-3 h-3" />
                                Selesai
                              </button>
                            </>
                          ) : (
                            <button
                              onClick={() => onOpenNewMo(row.id)}
                              disabled={saving}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#FDF2EC] hover:bg-[#E87A3E] hover:text-white text-[#C85F27] border border-[#F3D2BE] text-[11px] font-semibold transition"
                            >
                              <Plus className="w-3 h-3" />
                              MO
                            </button>
                          )
                        ) : (
                          <span className="inline-flex items-center gap-1 text-[10px] font-mono text-[#9C8E83]">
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
// KOMPONEN MODAL TAMBAH KARYAWAN
// ============================================================================
function AddEmployeeModal({ isSaving, onClose, onSubmit }) {
  const [form, setForm] = useState({
    nik: "",
    fullName: "",
    phone: "",
    email: "",
    role: "operator",
  });
  const [error, setError] = useState("");

  const handleSubmit = (e) => {
    e.preventDefault();
    if (!form.nik.trim() || !form.fullName.trim() || !form.phone.trim() || !form.email.trim()) {
      setError("NIK, Nama Lengkap, No HP, dan Email wajib diisi.");
      return;
    }
    onSubmit({
      nik: form.nik.trim(),
      fullName: form.fullName.trim(),
      phone: form.phone.trim(),
      email: form.email.trim().toLowerCase(),
      role: form.role,
    });
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs overflow-y-auto flex items-start sm:items-center justify-center p-4">
      <div className="border border-[#E8DDD5] bg-white text-[#241C18] rounded-2xl w-full max-w-md max-h-[calc(100dvh-2rem)] flex flex-col shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-[#EFE6DF] shrink-0">
          <div>
            <h2 className="text-base font-bold font-mono text-[#C85F27]">TAMBAH KARYAWAN</h2>
            <p className="text-xs text-[#7B6D62]">Daftarkan personel operator / supervisor / manager</p>
          </div>
          <button onClick={onClose} className="p-2 rounded-lg hover:bg-[#FAF6F3]" aria-label="Tutup modal">
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4 overflow-y-auto min-h-0 flex-1">
          {error && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs">
              {error}
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold mb-1 text-[#5B4F46]">NIK</label>
            <input
              type="text"
              value={form.nik}
              onChange={(e) => {
                setError("");
                setForm({ ...form, nik: e.target.value });
              }}
              placeholder="Contoh: 20260123"
              className="w-full rounded-xl border border-[#D9CBBF] bg-[#FAF6F3] px-3 py-2 text-sm font-mono"
              required
            />
          </div>

          <div>
            <label className="block text-xs font-semibold mb-1 text-[#5B4F46]">Nama Lengkap</label>
            <input
              type="text"
              value={form.fullName}
              onChange={(e) => {
                setError("");
                setForm({ ...form, fullName: e.target.value });
              }}
              placeholder="Contoh: Budi Santoso"
              className="w-full rounded-xl border border-[#D9CBBF] bg-[#FAF6F3] px-3 py-2 text-sm"
              required
            />
          </div>

          <div>
            <label className="block text-xs font-semibold mb-1 text-[#5B4F46]">No HP</label>
            <input
              type="tel"
              value={form.phone}
              onChange={(e) => {
                setError("");
                setForm({ ...form, phone: e.target.value });
              }}
              placeholder="Contoh: 081234567890"
              className="w-full rounded-xl border border-[#D9CBBF] bg-[#FAF6F3] px-3 py-2 text-sm font-mono"
              required
            />
          </div>

          <div>
            <label className="block text-xs font-semibold mb-1 text-[#5B4F46]">Email</label>
            <input
              type="email"
              value={form.email}
              onChange={(e) => {
                setError("");
                setForm({ ...form, email: e.target.value });
              }}
              placeholder="budi@perusahaan.co.id"
              className="w-full rounded-xl border border-[#D9CBBF] bg-[#FAF6F3] px-3 py-2 text-sm font-mono"
              required
            />
          </div>

          <div>
            <label className="block text-xs font-semibold mb-1 text-[#5B4F46]">Role</label>
            <select
              value={form.role}
              onChange={(e) => setForm({ ...form, role: e.target.value })}
              className="w-full rounded-xl border border-[#D9CBBF] bg-[#FAF6F3] px-3 py-2 text-sm"
            >
              <option value="operator">operator</option>
              <option value="supervisor">supervisor</option>
              <option value="manager">manager</option>
            </select>
          </div>

          <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#EFE6DF] sticky bottom-0 bg-white">
            <button type="button" onClick={onClose} disabled={isSaving} className="px-4 py-2 rounded-xl text-sm font-medium text-[#6E6056] hover:bg-[#FAF6F3]">
              Batal
            </button>
            <button
              type="submit"
              disabled={isSaving}
              className="px-5 py-2 rounded-xl text-sm font-bold bg-[#E87A3E] hover:bg-[#D76A2E] disabled:opacity-50 text-white"
            >
              {isSaving ? "Menyimpan..." : "Simpan Karyawan"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ============================================================================
// KOMPONEN MODAL KONFIRMASI SELESAI MO
// ============================================================================
function CompleteMoModal({ line, isSaving, onClose, onConfirm }) {
  const [form, setForm] = useState(() => ({
    totalMeter:
      line.metrics?.liveMeterEstimate !== null && line.metrics?.liveMeterEstimate !== undefined
        ? Math.round(line.metrics.liveMeterEstimate)
        : line.currentMeter ?? 0,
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
    <div className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs overflow-y-auto flex items-start sm:items-center justify-center p-4">
      <div className="border border-[#E8DDD5] bg-white text-[#241C18] rounded-2xl w-full max-w-md max-h-[calc(100dvh-2rem)] flex flex-col shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-[#EFE6DF] shrink-0">
          <div>
            <h2 className="text-base font-bold font-mono text-[#C85F27]">KONFIRMASI SELESAI MO</h2>
            <p className="text-xs text-[#7B6D62] font-mono">
              {line.id} • {line.winderId} • {line.moNumber || "(tanpa MO)"}
            </p>
          </div>
          <button onClick={onClose} className="p-2 rounded-lg hover:bg-[#FAF6F3]" aria-label="Tutup modal">
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4 overflow-y-auto min-h-0 flex-1">
          {error && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs">
              {error}
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold mb-1 text-[#5B4F46]">Meter Selesai (m)</label>
            <input
              type="number"
              step="1"
              min="0"
              value={form.totalMeter}
              onChange={(e) => {
                setError("");
                setForm({ ...form, totalMeter: e.target.value });
              }}
              className="w-full rounded-xl border border-[#D9CBBF] bg-[#FAF6F3] px-3 py-2 text-sm font-mono"
              required
            />
          </div>

          <div>
            <label className="block text-xs font-semibold mb-1 text-[#5B4F46]">Waktu Selesai (WIB)</label>
            <input
              type="datetime-local"
              value={form.finishedAtLocal}
              onChange={(e) => {
                setError("");
                setForm({ ...form, finishedAtLocal: e.target.value });
              }}
              className="w-full rounded-xl border border-[#D9CBBF] bg-[#FAF6F3] px-3 py-2 text-sm"
              required
            />
          </div>

          <div>
            <label className="block text-xs font-semibold mb-1 text-[#5B4F46]">Keterangan / Catatan Arsip</label>
            <textarea
              rows={3}
              value={form.notes}
              onChange={(e) => setForm({ ...form, notes: e.target.value })}
              className="w-full rounded-xl border border-[#D9CBBF] bg-[#FAF6F3] px-3 py-2 text-sm"
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#EFE6DF] sticky bottom-0 bg-white">
            <button type="button" onClick={onClose} disabled={isSaving} className="px-4 py-2 rounded-xl text-sm font-medium text-[#6E6056] hover:bg-[#FAF6F3]">
              Batal
            </button>
            <button
              type="submit"
              disabled={isSaving}
              className="px-5 py-2 rounded-xl text-sm font-bold bg-[#E87A3E] hover:bg-[#D76A2E] disabled:opacity-50 text-white"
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
    <div className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs overflow-y-auto flex items-start sm:items-center justify-center p-4">
      <div className="border border-[#E8DDD5] bg-white text-[#241C18] rounded-2xl w-full max-w-xl max-h-[calc(100dvh-2rem)] flex flex-col shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-[#EFE6DF] shrink-0">
          <div>
            <h2 className="text-base font-bold font-mono text-[#C85F27]">OVERRIDE TELEMETRY — {line.id}</h2>
            <p className="text-xs text-[#7B6D62] font-mono">
              {line.machine} • WINDER {line.winderId}
            </p>
          </div>
          <button onClick={onClose} className="p-2 rounded-lg hover:bg-[#FAF6F3]" aria-label="Tutup modal">
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4 overflow-y-auto min-h-0 flex-1">
          {error && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs">
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold mb-1 text-[#5B4F46]">Nomor MO Aktif</label>
              <input
                type="text"
                value={form.moNumber}
                onChange={(e) => {
                  setError("");
                  setForm({ ...form, moNumber: e.target.value });
                }}
                className="w-full rounded-xl border border-[#D9CBBF] bg-[#FAF6F3] px-3 py-2 text-sm font-mono"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold mb-1 text-[#5B4F46]">Status Line</label>
              <select
                value={form.status}
                onChange={(e) => setForm({ ...form, status: e.target.value })}
                className="w-full rounded-xl border border-[#D9CBBF] bg-[#FAF6F3] px-3 py-2 text-sm"
              >
                <option value="RUNNING">RUNNING</option>
                <option value="STANDBY">STANDBY</option>
                <option value="PAUSED">PAUSED</option>
                <option value="MAINTENANCE">MAINTENANCE</option>
                <option value="COMPLETED">COMPLETED</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold mb-1 text-[#5B4F46]">Speed Set (in/min)</label>
              <select
                value={form.speedSetInch}
                onChange={(e) => setForm({ ...form, speedSetInch: Number(e.target.value) })}
                className="w-full rounded-xl border border-[#D9CBBF] bg-[#FAF6F3] px-3 py-2 text-sm font-mono"
              >
                {SPEED_OPTIONS.map((sp) => (
                  <option key={sp} value={sp}>
                    {sp} in/m ({inchPerMinToMeterPerMin(sp).toFixed(3)} m/m)
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold mb-1 text-[#5B4F46]">Waktu Start</label>
              <input
                type="datetime-local"
                value={form.startTimeLocal}
                onChange={(e) => setForm({ ...form, startTimeLocal: e.target.value })}
                className="w-full rounded-xl border border-[#D9CBBF] bg-[#FAF6F3] px-3 py-2 text-sm"
                required
              />
            </div>

            <div>
              <label className="block text-xs font-semibold mb-1 text-[#5B4F46]">Waktu Cek</label>
              <input
                type="datetime-local"
                value={form.checkTimeLocal}
                onChange={(e) => setForm({ ...form, checkTimeLocal: e.target.value })}
                className="w-full rounded-xl border border-[#D9CBBF] bg-[#FAF6F3] px-3 py-2 text-sm"
                required
              />
            </div>

            <div>
              <label className="block text-xs font-semibold mb-1 text-[#5B4F46]">Meter Saat Ini (m)</label>
              <input
                type="number"
                step="1"
                min="0"
                value={form.currentMeter}
                onChange={(e) => setForm({ ...form, currentMeter: e.target.value })}
                className="w-full rounded-xl border border-[#D9CBBF] bg-[#FAF6F3] px-3 py-2 text-sm font-mono"
                required
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold mb-1 text-[#5B4F46]">Target Meter (m)</label>
              <input
                type="number"
                step="1"
                min="1"
                value={form.targetMeter}
                onChange={(e) => setForm({ ...form, targetMeter: e.target.value })}
                className="w-full rounded-xl border border-[#D9CBBF] bg-[#FAF6F3] px-3 py-2 text-sm font-mono"
                required
              />
            </div>
          </div>

          <div className="p-4 rounded-xl border border-[#E8DDD5] bg-[#FAF6F3] space-y-3">
            <label className="flex items-center gap-2.5 text-sm font-medium cursor-pointer">
              <input
                type="checkbox"
                checked={form.extendEnabled}
                onChange={(e) => setForm({ ...form, extendEnabled: e.target.checked })}
                className="w-4 h-4 rounded accent-[#E87A3E]"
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
                className="w-full rounded-xl border border-[#D9CBBF] bg-white px-3 py-2 text-sm font-mono"
              />
            )}
          </div>

          <div>
            <label className="block text-xs font-semibold mb-1 text-[#5B4F46]">Catatan Lapangan</label>
            <input
              type="text"
              value={form.notes}
              onChange={(e) => setForm({ ...form, notes: e.target.value })}
              className="w-full rounded-xl border border-[#D9CBBF] bg-[#FAF6F3] px-3 py-2 text-sm"
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#EFE6DF] sticky bottom-0 bg-white">
            <button type="button" onClick={onClose} disabled={isSaving} className="px-4 py-2 rounded-xl text-sm font-medium text-[#6E6056] hover:bg-[#FAF6F3]">
              Batal
            </button>
            <button
              type="submit"
              disabled={isSaving}
              className="px-5 py-2 rounded-xl text-sm font-bold bg-[#E87A3E] hover:bg-[#D76A2E] disabled:opacity-50 text-white"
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
// KOMPONEN MODAL INPUT MO BARU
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
    <div className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs overflow-y-auto flex items-start sm:items-center justify-center p-4">
      <div className="border border-[#E8DDD5] bg-white text-[#241C18] rounded-2xl w-full max-w-lg max-h-[calc(100dvh-2rem)] flex flex-col shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-[#EFE6DF] shrink-0">
          <div>
            <h2 className="text-base font-bold font-mono text-[#C85F27]">LAUNCH MO BARU</h2>
            <p className="text-xs text-[#7B6D62]">
              ID MO harus unik — tidak boleh tabrakan dengan MO aktif atau arsip
            </p>
          </div>
          <button onClick={onClose} className="p-2 rounded-lg hover:bg-[#FAF6F3]" aria-label="Tutup modal">
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4 overflow-y-auto min-h-0 flex-1">
          {error && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs">
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold mb-1 text-[#5B4F46]">Line Target</label>
              <select
                value={form.lineCode}
                onChange={(e) => {
                  setError("");
                  setForm({ ...form, lineCode: e.target.value });
                }}
                className="w-full rounded-xl border border-[#D9CBBF] bg-[#FAF6F3] px-3 py-2 text-sm font-mono"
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
              <label className="block text-xs font-semibold mb-1 text-[#5B4F46]">Nomor MO</label>
              <input
                type="text"
                value={form.moNumber}
                onChange={(e) => {
                  setError("");
                  setForm({ ...form, moNumber: e.target.value });
                }}
                placeholder="MO-2026-015"
                className="w-full rounded-xl border border-[#D9CBBF] bg-[#FAF6F3] px-3 py-2 text-sm font-mono"
                required
              />
            </div>

            <div>
              <label className="block text-xs font-semibold mb-1 text-[#5B4F46]">Target Meter (m)</label>
              <input
                type="number"
                min="1"
                step="1"
                value={form.targetMeter}
                onChange={(e) => setForm({ ...form, targetMeter: e.target.value })}
                className="w-full rounded-xl border border-[#D9CBBF] bg-[#FAF6F3] px-3 py-2 text-sm font-mono"
                required
              />
            </div>

            <div>
              <label className="block text-xs font-semibold mb-1 text-[#5B4F46]">Speed Set (in/min)</label>
              <select
                value={form.speedSetInch}
                onChange={(e) => setForm({ ...form, speedSetInch: Number(e.target.value) })}
                className="w-full rounded-xl border border-[#D9CBBF] bg-[#FAF6F3] px-3 py-2 text-sm font-mono"
              >
                {SPEED_OPTIONS.map((sp) => (
                  <option key={sp} value={sp}>
                    {sp} in/m
                  </option>
                ))}
              </select>
            </div>

            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold mb-1 text-[#5B4F46]">Waktu Start</label>
              <input
                type="datetime-local"
                value={form.startTimeLocal}
                onChange={(e) => setForm({ ...form, startTimeLocal: e.target.value })}
                className="w-full rounded-xl border border-[#D9CBBF] bg-[#FAF6F3] px-3 py-2 text-sm"
                required
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold mb-1 text-[#5B4F46]">Catatan</label>
              <input
                type="text"
                value={form.notes}
                onChange={(e) => setForm({ ...form, notes: e.target.value })}
                className="w-full rounded-xl border border-[#D9CBBF] bg-[#FAF6F3] px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#EFE6DF] sticky bottom-0 bg-white">
            <button type="button" onClick={onClose} disabled={isSaving} className="px-4 py-2 rounded-xl text-sm font-medium text-[#6E6056] hover:bg-[#FAF6F3]">
              Batal
            </button>
            <button
              type="submit"
              disabled={isSaving}
              className="px-5 py-2 rounded-xl text-sm font-bold bg-[#E87A3E] hover:bg-[#D76A2E] disabled:opacity-50 text-white"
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
  const [employees, setEmployees] = useState([]);
  const [shiftState, setShiftState] = useState(() => {
    try {
      const raw = window.localStorage.getItem(SHIFT_STORAGE_KEY);
      if (!raw) return createDefaultShiftState();
      const parsed = JSON.parse(raw);
      const base = createDefaultShiftState();
      return {
        activeMode: parsed?.activeMode === "24/5" ? "24/5" : "24/7",
        groups: {
          "24/7": Array.isArray(parsed?.groups?.["24/7"])
            ? parsed.groups["24/7"].map(normalizeGroupMembers)
            : base.groups["24/7"],
          "24/5": Array.isArray(parsed?.groups?.["24/5"])
            ? parsed.groups["24/5"].map(normalizeGroupMembers)
            : base.groups["24/5"],
        },
      };
    } catch {
      return createDefaultShiftState();
    }
  });

  const [nowTick, setNowTick] = useState(() => Date.now());
  const [viewMode, setViewMode] = useState("scorecard");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [realtimeStatus, setRealtimeStatus] = useState("CONNECTING");
  const [machineFilter, setMachineFilter] = useState("ALL");
  const [diagFilter, setDiagFilter] = useState("ALL");
  const [searchQuery, setSearchQuery] = useState("");
  const [editingLine, setEditingLine] = useState(null);
  const [completingLine, setCompletingLine] = useState(null);
  const [showNewMoModal, setShowNewMoModal] = useState(false);
  const [showAddEmployeeModal, setShowAddEmployeeModal] = useState(false);
  const [newMoLineId, setNewMoLineId] = useState("M1-L1");
  const [toast, setToast] = useState(null);
  const notifiedKeysRef = useRef(new Set());

  const showToast = useCallback((message, type = "ok") => {
    setToast({ message, type });
    window.clearTimeout(window.__prodToastTimer);
    window.__prodToastTimer = window.setTimeout(() => setToast(null), 4500);
  }, []);

  const persistShiftState = useCallback((nextState) => {
    setShiftState(nextState);
    try {
      window.localStorage.setItem(SHIFT_STORAGE_KEY, JSON.stringify(nextState));
    } catch {
      // ignore storage error
    }
  }, []);

  const handleChangeShiftMode = useCallback(
    (nextMode) => {
      persistShiftState({ ...shiftState, activeMode: nextMode });
    },
    [shiftState, persistShiftState]
  );

  const handleUpdateShiftGroup = useCallback(
    async (mode, groupNo, patch) => {
      const currentGroups = shiftState.groups[mode] || [];
      const targetGroup = currentGroups.find((g) => g.groupNo === groupNo);
      const nextGroups = currentGroups.map((g) =>
        g.groupNo === groupNo ? normalizeGroupMembers({ ...g, ...patch }) : g
      );
      const nextState = {
        ...shiftState,
        groups: { ...shiftState.groups, [mode]: nextGroups },
      };
      persistShiftState(nextState);

      const merged = normalizeGroupMembers({ ...(targetGroup || {}), ...patch });
      try {
        await supabase.from("shift_groups").upsert(
          [
            {
              id: `${mode}-G${groupNo}`,
              mode,
              group_no: groupNo,
              member_count: merged.memberCount,
              member_ids: merged.members.map((m) => m.employeeId),
              members_json: merged.members,
              updated_at: new Date().toISOString(),
            },
          ],
          { onConflict: "id" }
        );
      } catch {
        // fallback ke localStorage jika kolom/tabel belum siap
      }
    },
    [shiftState, persistShiftState]
  );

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
    if (typeof Notification !== "undefined" && Notification.permission === "default") {
      Notification.requestPermission().catch(() => {});
    }
    const intervalId = window.setInterval(() => {
      setNowTick(Date.now());
    }, LIVE_TICK_MS);
    return () => window.clearInterval(intervalId);
  }, []);

  const loadLines = useCallback(
    async ({ silent = false } = {}) => {
      try {
        if (!silent) setLoading(true);
        const [rows, historyRows, empResp, shiftResp] = await Promise.all([
          fetchProductionLines(),
          fetchMoHistory(200).catch(() => []),
          supabase
            .from("employees")
            .select("*")
            .order("created_at", { ascending: false })
            .limit(100),
          supabase.from("shift_groups").select("*"),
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
        if (!empResp?.error && Array.isArray(empResp?.data)) {
          setEmployees(empResp.data);
        }
        if (!shiftResp?.error && Array.isArray(shiftResp?.data) && shiftResp.data.length > 0) {
          setShiftState((prev) => {
            const nextGroups = {
              "24/7": [...prev.groups["24/7"]],
              "24/5": [...prev.groups["24/5"]],
            };
            for (const row of shiftResp.data) {
              const m = row.mode === "24/5" ? "24/5" : "24/7";
              nextGroups[m] = nextGroups[m].map((g) =>
                g.groupNo === row.group_no
                  ? normalizeGroupMembers({
                      groupNo: row.group_no,
                      memberCount: row.member_count,
                      members: Array.isArray(row.members_json) ? row.members_json : undefined,
                      member_ids: Array.isArray(row.member_ids) ? row.member_ids : undefined,
                    })
                  : g
              );
            }
            return { ...prev, groups: nextGroups };
          });
        }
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

  const reachedTargetLines = useMemo(
    () => enrichedLines.filter((r) => hasActiveMo(r) && r.metrics.targetReachedLive),
    [enrichedLines]
  );

  // Pengingat otomatis (tanpa klik) ke HP operator saat meter live >= target
  useEffect(() => {
    if (!canEdit || reachedTargetLines.length === 0) return;

    const newlyReached = reachedTargetLines.filter((r) => {
      const key = `${r.id}:${r.moNumber}`;
      if (notifiedKeysRef.current.has(key)) return false;
      notifiedKeysRef.current.add(key);
      return true;
    });

    if (newlyReached.length > 0) {
      const summary = newlyReached
        .map((r) => `${r.id} (${r.moNumber})`)
        .join(", ");
      triggerOperatorDeviceAlert(
        "Target MO Tercapai — Segera Selesaikan",
        `Meter live sudah mencapai/melebihi target pada ${summary}.`
      );
      showToast(`Target tercapai: ${summary} — segera diselesaikan.`, "error");
    }
  }, [canEdit, reachedTargetLines, showToast]);

  const kpis = useMemo(() => {
    const activeLines = enrichedLines.filter((r) => hasActiveMo(r));
    const sortedEtas = activeLines
      .map((r) => ({
        id: r.id,
        moNumber: r.moNumber,
        eta: r.metrics.etaActualMs,
      }))
      .filter((x) => x.eta !== null)
      .sort((a, b) => a.eta - b.eta);

    const anomalyCount = enrichedLines.filter(
      (r) => r.metrics.diagnosticSeverity === "alert" || r.metrics.targetReachedLive
    ).length;

    return {
      activeCount: activeLines.length,
      totalCount: enrichedLines.length,
      sortedEtas,
      anomalyCount,
    };
  }, [enrichedLines]);

  const filteredLines = useMemo(() => {
    return enrichedLines.filter((r) => {
      if (machineFilter !== "ALL" && r.machine !== machineFilter) return false;
      if (diagFilter === "ALERT" && !(r.metrics.diagnosticSeverity === "alert" || r.metrics.targetReachedLive))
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
      notifiedKeysRef.current.delete(`${updated.id}:${updated.moNumber}`);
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
    const actualSpeedIpm =
      line.metrics?.actualIpm !== null && Number.isFinite(line.metrics?.actualIpm)
        ? Number(line.metrics.actualIpm.toFixed(2))
        : null;

    try {
      setSaving(true);
      const historyPayload = {
        mo_number: line.moNumber ? line.moNumber.trim() : `MO-${line.id}-${Date.now()}`,
        unit_label: line.id,
        linked_codes: [line.id],
        winder_id: line.winderId,
        actual_speed_ipm: actualSpeedIpm,
        total_meter: Number(totalMeter),
        started_at: line.startTime || finishedAt,
        finished_at: finishedAt,
        notes,
      };

      try {
        await recordMoHistory(historyPayload);
      } catch (histErr) {
        if (/actual_speed_ipm/i.test(histErr?.message || "")) {
          await recordMoHistory({
            mo_number: historyPayload.mo_number,
            unit_label: historyPayload.unit_label,
            linked_codes: historyPayload.linked_codes,
            winder_id: historyPayload.winder_id,
            total_meter: historyPayload.total_meter,
            started_at: historyPayload.started_at,
            finished_at: historyPayload.finished_at,
            notes: `${notes}${actualSpeedIpm !== null ? ` • Speed aktual: ${actualSpeedIpm} in/m` : ""}`,
          });
        } else {
          throw histErr;
        }
      }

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

      notifiedKeysRef.current.delete(`${line.id}:${line.moNumber}`);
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

      notifiedKeysRef.current.delete(`${lineCode}:${moNumber.trim()}`);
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

  const handleAddEmployee = async (emp) => {
    try {
      setSaving(true);
      const { data, error } = await supabase
        .from("employees")
        .insert([
          {
            nik: emp.nik,
            full_name: emp.fullName,
            phone: emp.phone,
            email: emp.email,
            role: emp.role,
          },
        ])
        .select()
        .single();

      if (error) {
        setEmployees((prev) => [
          {
            id: `local-${Date.now()}`,
            nik: emp.nik,
            full_name: emp.fullName,
            phone: emp.phone,
            email: emp.email,
            role: emp.role,
          },
          ...prev,
        ]);
        showToast(`Karyawan ${emp.fullName} ditambahkan (lokal).`);
      } else {
        setEmployees((prev) => [data, ...prev]);
        showToast(`Karyawan ${emp.fullName} tersimpan.`);
      }
      setShowAddEmployeeModal(false);
    } catch (err) {
      showToast(`Gagal tambah karyawan: ${formatSupabaseError(err)}`, "error");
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
    a.download = `cci-production-telemetry-${new Date()
      .toISOString()
      .slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    showToast("CSV siap dianalisis (WIB).");
  };

  return (
    <div className="min-h-screen bg-[#FAF6F3] text-[#241C18]">
      {/* HEADER */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur-md border-b border-[#E8DDD5]">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-3.5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div className="flex items-start sm:items-center gap-3">
            <div
              className="p-2.5 rounded-xl text-white shadow-sm"
              style={{ backgroundColor: ACCENT_HEX }}
            >
              <Factory className="w-6 h-6" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1
                  className="text-lg sm:text-xl font-black tracking-tight uppercase"
                  style={{ color: ACCENT_HEX }}
                >
                  CCI PRODUCTION SYSTEM
                </h1>
                <span className="px-2 py-0.5 text-[10px] font-mono font-bold rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                  LIVE: {realtimeStatus}
                </span>
                <span className="px-2 py-0.5 text-[10px] font-mono font-bold rounded-full uppercase bg-[#FDF2EC] text-[#C85F27] border border-[#F3D2BE]">
                  {userRole}
                </span>
              </div>
              {userEmail ? (
                <p className="text-xs font-mono text-[#7B6D62]">{userEmail}</p>
              ) : null}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => loadLines({ silent: false })}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-[#FAF6F3] hover:bg-[#F3ECE6] text-[#241C18] border border-[#D9CBBF]"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
              Sync
            </button>
            {canEdit && (
              <>
                <button
                  onClick={() => setShowAddEmployeeModal(true)}
                  disabled={saving}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-[#FDF2EC] hover:bg-[#F8E4D8] text-[#C85F27] border border-[#F3D2BE] disabled:opacity-50"
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  Karyawan
                </button>
                <button
                  onClick={() => {
                    setNewMoLineId(lines[0]?.id || "M1-L1");
                    setShowNewMoModal(true);
                  }}
                  disabled={saving}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold bg-[#E87A3E] hover:bg-[#D76A2E] text-white disabled:opacity-50"
                >
                  <Plus className="w-3.5 h-3.5" />
                  MO
                </button>
              </>
            )}
            <button
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-[#E87A3E] hover:bg-[#D76A2E] text-white"
            >
              <Download className="w-3.5 h-3.5" />
              CSV
            </button>
            {typeof onLogout === "function" && (
              <button
                onClick={onLogout}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-rose-50 hover:bg-rose-600 text-rose-700 hover:text-white border border-rose-200 transition"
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
          className={`fixed bottom-5 right-5 z-50 text-xs font-mono font-semibold px-4 py-3 rounded-xl shadow-xl flex items-center gap-2 max-w-md border ${
            toast.type === "error"
              ? "bg-rose-50 text-rose-800 border-rose-300"
              : "bg-white text-[#241C18] border-[#E87A3E]"
          }`}
        >
          <CheckCircle2 className="w-4 h-4 text-[#E87A3E] shrink-0" />
          <span>{toast.message}</span>
        </div>
      )}

      <main className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-6">
        {/* BANNER PERINGATAN OTOMATIS SAAT METER LIVE >= TARGET */}
        {reachedTargetLines.length > 0 && (
          <section className="rounded-2xl border-2 border-rose-500 bg-rose-50 p-4 shadow-sm flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div className="flex items-start gap-3">
              <div className="p-2 rounded-xl bg-rose-600 text-white shrink-0 animate-pulse">
                <BellRing className="w-5 h-5" />
              </div>
              <div>
                <div className="text-sm font-black uppercase text-rose-800">
                  Target Meter Live Tercapai — Segera Selesaikan
                </div>
                <div className="text-xs font-mono text-rose-700 mt-0.5">
                  {reachedTargetLines
                    .map(
                      (r) =>
                        `${r.id} (${r.moNumber}): ${Math.round(
                          r.metrics.liveMeterEstimate || 0
                        ).toLocaleString("id-ID")}m / ${r.metrics.finalTargetMeter.toLocaleString(
                          "id-ID"
                        )}m`
                    )
                    .join(" • ")}
                </div>
              </div>
            </div>
            {canEdit && (
              <button
                onClick={() => handleOpenCompleteMoModal(reachedTargetLines[0])}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold bg-rose-600 hover:bg-rose-700 text-white shrink-0"
              >
                <CheckSquare className="w-4 h-4" />
                Selesaikan {reachedTargetLines[0].id}
              </button>
            )}
          </section>
        )}

        {/* KPI STRIP */}
        <section className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="bg-white border border-[#E8DDD5] rounded-2xl p-5 shadow-xs">
            <div className="flex items-center justify-between text-[#7B6D62] text-xs font-mono uppercase mb-2">
              <span>Active Lanes</span>
              <Activity className="w-4 h-4 text-[#E87A3E]" />
            </div>
            <div className="text-2xl font-black font-mono text-[#241C18]">
              {kpis.activeCount} / {kpis.totalCount}
            </div>
            <p className="text-xs text-[#8E8075] mt-1">
              W1–W10 • L1 genap, L2 & L3 sharing ganjil
            </p>
          </div>

          <div className="bg-white border border-[#E8DDD5] rounded-2xl p-5 shadow-xs">
            <div className="flex items-center justify-between text-[#7B6D62] text-xs font-mono uppercase mb-2">
              <span>Finish Window</span>
              <Clock className="w-4 h-4 text-[#E87A3E]" />
            </div>
            {kpis.sortedEtas.length === 0 ? (
              <div className="text-sm font-bold font-mono text-[#9C8E83]">
                NO ACTIVE ETA
              </div>
            ) : (
              <ul className="space-y-1 max-h-28 overflow-y-auto pr-1 text-xs font-mono">
                {kpis.sortedEtas.map((item, idx) => (
                  <li
                    key={`${item.id}-${item.moNumber || idx}`}
                    className="flex items-center justify-between gap-2"
                  >
                    <span className="text-[#241C18] font-semibold truncate">
                      <span className="text-[#E87A3E] mr-1">{idx + 1}.</span>
                      {item.id}
                      {item.moNumber ? (
                        <span className="text-[#7B6D62] font-normal ml-1">
                          ({item.moNumber})
                        </span>
                      ) : null}
                    </span>
                    <span className="text-[#C85F27] shrink-0">
                      {formatDateTimeId(item.eta)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="bg-white border border-[#E8DDD5] rounded-2xl p-5 shadow-xs">
            <div className="flex items-center justify-between text-[#7B6D62] text-xs font-mono uppercase mb-2">
              <span>Heat Alerts</span>
              <ShieldAlert className="w-4 h-4 text-rose-600" />
            </div>
            <div
              className={`text-2xl font-black font-mono ${
                kpis.anomalyCount > 0 ? "text-rose-600" : "text-emerald-700"
              }`}
            >
              {kpis.anomalyCount} FLAG
            </div>
            <p className="text-xs text-[#8E8075] mt-1">
              Variansi ≥12% / target tercapai
            </p>
          </div>
        </section>

        {/* MONITORING 5 MESIN × 3 LINE */}
        <section className="bg-white border border-[#E8DDD5] rounded-2xl shadow-xs overflow-hidden">
          <div className="p-4 sm:p-5 border-b border-[#E8DDD5] flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
            <div>
              <h2 className="text-base font-black uppercase tracking-wide text-[#241C18]">
                Machine Scorecard — 5 Mesin × 3 Line (15 Line)
              </h2>
              <p className="text-xs text-[#7B6D62]">
                {canEdit
                  ? "Setiap lane punya MO unik. Slot STANDBY dikunci dari Edit — langsung buka MO."
                  : "Read-only telemetry feed untuk pemantauan pimpinan."}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex items-center p-1 rounded-xl border border-[#E8DDD5] bg-[#FAF6F3]">
                <button
                  onClick={() => setViewMode("scorecard")}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold ${
                    viewMode === "scorecard"
                      ? "bg-[#E87A3E] text-white"
                      : "text-[#6E6056] hover:text-[#241C18]"
                  }`}
                >
                  <LayoutGrid className="w-3.5 h-3.5" />
                  Scorecard
                </button>
                <button
                  onClick={() => setViewMode("table")}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold ${
                    viewMode === "table"
                      ? "bg-[#E87A3E] text-white"
                      : "text-[#6E6056] hover:text-[#241C18]"
                  }`}
                >
                  <Table2 className="w-3.5 h-3.5" />
                  Tabel
                </button>
              </div>

              <div className="relative">
                <Search className="w-4 h-4 text-[#8E8075] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="MO, M1-L1, W2..."
                  className="pl-9 pr-3 py-1.5 rounded-xl border border-[#D9CBBF] bg-[#FAF6F3] text-[#241C18] text-xs w-44 font-mono"
                />
              </div>

              <div className="inline-flex items-center gap-1 p-1 rounded-xl border border-[#E8DDD5] bg-[#FAF6F3]">
                {["ALL", ...MACHINES].map((m) => (
                  <button
                    key={m}
                    onClick={() => setMachineFilter(m)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-mono font-bold ${
                      machineFilter === m
                        ? "bg-white text-[#C85F27] shadow-2xs"
                        : "text-[#6E6056] hover:text-[#241C18]"
                    }`}
                  >
                    {m === "ALL" ? "ALL" : m}
                  </button>
                ))}
              </div>

              <select
                value={diagFilter}
                onChange={(e) => setDiagFilter(e.target.value)}
                className="rounded-xl border border-[#D9CBBF] bg-[#FAF6F3] text-[#241C18] px-3 py-1.5 text-xs font-mono"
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
                  <tr className="font-mono border-b bg-[#FAF6F3] text-[#6E6056] border-[#E8DDD5]">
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
                <tbody className="divide-y divide-[#EFE6DF]">
                  {filteredLines.map((row) => {
                    const active = hasActiveMo(row);
                    const m = row.metrics;
                    const statusLabel = row.status === "PAUSED" ? "STANDBY" : row.status;
                    const deltaInfo =
                      active && m.etaDeltaHours !== null
                        ? formatEtaDeltaHours(m.etaDeltaHours)
                        : null;

                    return (
                      <tr
                        key={row.id}
                        className={m.targetReachedLive ? "bg-rose-50/70" : "hover:bg-[#FDF2EC]/60"}
                      >
                        <td className="py-3 px-3 whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono font-bold text-[#241C18]">{row.id}</span>
                            {row.isSharedWinder && (
                              <span className="px-1.5 py-0.5 text-[10px] font-mono rounded bg-[#FAF6F3] text-[#7B6D62] border border-[#E8DDD5]">
                                SH
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] font-mono text-[#C85F27]">
                            {active ? row.moNumber : "IDLE"}
                          </div>
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`w-2 h-2 rounded-full ${
                                m.targetReachedLive
                                  ? "bg-rose-600 animate-ping"
                                  : active
                                  ? "bg-[#E87A3E]"
                                  : "bg-[#C7B9AE]"
                              }`}
                            />
                            <span className="font-mono font-medium">{statusLabel}</span>
                          </div>
                          <div className="text-[11px] font-mono text-[#8E8075]">
                            {row.winderId}
                          </div>
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap font-mono">
                          {active ? (
                            <>
                              <div>Start: {formatDateTimeId(row.startTime)}</div>
                              <div className="text-[11px] text-[#8E8075]">
                                Cek: {formatDateTimeId(row.checkTime)}
                              </div>
                            </>
                          ) : (
                            <span className="text-[#9C8E83]">-</span>
                          )}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap font-mono">
                          <div className="font-semibold text-[#241C18]">
                            {Number(row.currentMeter || 0).toLocaleString("id-ID")} m
                          </div>
                          <div className="text-[11px] text-[#7B6D62]">
                            Target: {m.finalTargetMeter.toLocaleString("id-ID")} m
                            {active && row.extendEnabled && (
                              <span className="ml-1 text-[#C85F27] font-semibold">
                                (+{row.extendMeters})
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap font-mono">
                          {active && m.liveMeterEstimate !== null ? (
                            <>
                              <div
                                className={`font-semibold ${
                                  m.targetReachedLive ? "text-rose-700" : "text-[#C85F27]"
                                }`}
                              >
                                {Math.round(m.liveMeterEstimate).toLocaleString("id-ID")} m
                              </div>
                              <div className="text-[11px] text-[#8E8075]">
                                Set: {Math.round(m.expectedMeterAtCheck).toLocaleString("id-ID")} m
                              </div>
                            </>
                          ) : (
                            <span className="text-[#9C8E83]">-</span>
                          )}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap font-mono">
                          {active && row.speedSetInch ? (
                            <>
                              <div>{row.speedSetInch} in/m</div>
                              <div className="text-[11px] text-[#8E8075]">
                                {m.speedSetMpm?.toFixed(3)} m/m
                              </div>
                            </>
                          ) : (
                            <span className="text-[#9C8E83]">-</span>
                          )}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap font-mono">
                          {active && m.actualIpm !== null ? (
                            <>
                              <div>{m.actualIpm.toFixed(1)} in/m</div>
                              <div className="text-[11px] text-[#8E8075]">
                                {m.actualMpm?.toFixed(3)} m/m
                              </div>
                            </>
                          ) : (
                            <span className="text-[#9C8E83]">-</span>
                          )}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap font-mono">
                          {active ? (
                            <span
                              className={`inline-flex items-center gap-0.5 font-semibold ${
                                m.variancePct >= 0 ? "text-amber-700" : "text-[#C85F27]"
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
                            <span className="text-[#9C8E83]">-</span>
                          )}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap font-mono">
                          {active && m.etaActualMs ? (
                            <>
                              <div className="font-semibold text-[#241C18]">
                                {formatDateTimeId(m.etaActualMs)}
                              </div>
                              <div className="text-[11px] text-[#8E8075]">
                                Set: {m.etaSetMs ? formatDateTimeId(m.etaSetMs) : "-"}
                              </div>
                              {deltaInfo && (
                                <div
                                  className={`text-[10px] font-bold ${
                                    deltaInfo.tone === "late"
                                      ? "text-rose-700"
                                      : deltaInfo.tone === "early"
                                      ? "text-emerald-700"
                                      : "text-[#7B6D62]"
                                  }`}
                                >
                                  {deltaInfo.label}
                                </div>
                              )}
                            </>
                          ) : (
                            <span className="text-[#9C8E83]">-</span>
                          )}
                        </td>
                        <td className="py-3 px-3 max-w-[210px] space-y-1">
                          {m.targetReachedLive && (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-lg text-[10px] font-mono font-bold bg-rose-600 text-white">
                              TARGET TERCAPAI
                            </span>
                          )}
                          <div>
                            <span
                              className={`inline-flex items-center px-2 py-1 rounded-lg text-[10px] font-mono font-bold ${
                                m.diagnosticSeverity === "alert"
                                  ? "bg-rose-100 text-rose-700"
                                  : m.diagnosticSeverity === "warn"
                                  ? "bg-amber-100 text-amber-800"
                                  : active
                                  ? "bg-[#FDF2EC] text-[#C85F27]"
                                  : "bg-[#EFE6DF] text-[#7B6D62]"
                              }`}
                            >
                              {active ? m.diagnosticLabel : "STANDBY"}
                            </span>
                          </div>
                        </td>
                        <td className="py-3 px-3 text-right whitespace-nowrap space-x-1">
                          {canEdit ? (
                            active ? (
                              <>
                                <button
                                  onClick={() => setEditingLine(row)}
                                  disabled={saving}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#FAF6F3] hover:bg-[#E87A3E] hover:text-white text-[#241C18] border border-[#D9CBBF] text-xs font-semibold transition"
                                >
                                  <Edit3 className="w-3.5 h-3.5" />
                                  Edit
                                </button>
                                <button
                                  onClick={() => handleOpenCompleteMoModal(row)}
                                  disabled={saving}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-600 hover:text-white text-emerald-700 border border-emerald-200 text-xs font-semibold transition"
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
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#FDF2EC] hover:bg-[#E87A3E] hover:text-white text-[#C85F27] border border-[#F3D2BE] text-xs font-semibold transition"
                              >
                                <Plus className="w-3.5 h-3.5" />
                                MO
                              </button>
                            )
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#FAF6F3] text-[#9C8E83] text-xs font-mono">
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

        {/* SHIFT KERJA 24/7 & 24/5 */}
        <ShiftScheduleSection
          shiftState={shiftState}
          employees={employees}
          canEdit={canEdit}
          onChangeMode={handleChangeShiftMode}
          onUpdateGroup={handleUpdateShiftGroup}
        />

        {/* RUNDOWN ESTIMASI NEXT START MESIN */}
        <NextStartRundownSection
          lines={enrichedLines}
          nowTick={nowTick}
          onCopyText={handleCopyRundown}
        />

        {/* GRAFIK */}
        <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <EtaComparisonChart rows={enrichedLines} nowTick={nowTick} />
          <MachineVarianceChart rows={enrichedLines} />
        </section>

        {/* ARSIP MO SELESAI */}
        <section className="bg-white border border-[#E8DDD5] rounded-2xl shadow-xs overflow-hidden">
          <div className="p-4 sm:p-5 border-b border-[#EFE6DF] flex items-center gap-2">
            <History className="w-5 h-5 text-[#E87A3E]" />
            <div>
              <h2 className="text-base font-black uppercase tracking-wide text-[#241C18]">
                Black Box Archive — MO Selesai
              </h2>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="font-mono border-b bg-[#FAF6F3] text-[#6E6056] border-[#E8DDD5]">
                  <th className="py-2.5 px-3 font-semibold">No. MO</th>
                  <th className="py-2.5 px-3 font-semibold">Line</th>
                  <th className="py-2.5 px-3 font-semibold">Winder</th>
                  <th className="py-2.5 px-3 font-semibold">Meter Selesai</th>
                  <th className="py-2.5 px-3 font-semibold">Speed Aktual</th>
                  <th className="py-2.5 px-3 font-semibold">Selesai</th>
                  <th className="py-2.5 px-3 font-semibold">Catatan</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EFE6DF]">
                {moHistory.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-6 px-4 text-center text-[#9C8E83] font-mono">
                      ARCHIVE EMPTY
                    </td>
                  </tr>
                ) : (
                  moHistory.map((h) => {
                    const actualSpeed =
                      h.actual_speed_ipm !== null && h.actual_speed_ipm !== undefined
                        ? h.actual_speed_ipm
                        : h.set_speed_ipm;
                    return (
                      <tr key={h.id} className="hover:bg-[#FDF2EC]/60">
                        <td className="py-2.5 px-3 font-mono font-bold text-[#C85F27]">
                          {h.mo_number}
                        </td>
                        <td className="py-2.5 px-3 font-mono">{h.unit_label}</td>
                        <td className="py-2.5 px-3 font-mono">
                          {h.winder_id
                            ? String(h.winder_id).match(/^W(10|[1-9])/i)?.[0]?.toUpperCase() || h.winder_id
                            : "-"}
                        </td>
                        <td className="py-2.5 px-3 font-mono font-semibold text-[#241C18]">
                          {Number(h.total_meter || 0).toLocaleString("id-ID")} m
                        </td>
                        <td className="py-2.5 px-3 font-mono">
                          {actualSpeed ? `${actualSpeed} in/m` : "-"}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-[#7B6D62]">
                          {formatDateTimeId(h.finished_at)}
                        </td>
                        <td className="py-2.5 px-3 text-[#6E6056]">{h.notes || "-"}</td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>

        {/* DAFTAR KARYAWAN */}
        {employees.length > 0 && (
          <section className="bg-white border border-[#E8DDD5] rounded-2xl shadow-xs overflow-hidden">
            <div className="p-4 sm:p-5 border-b border-[#EFE6DF] flex items-center gap-2">
              <Users className="w-5 h-5 text-[#E87A3E]" />
              <h2 className="text-base font-black uppercase tracking-wide text-[#241C18]">
                Daftar Karyawan
              </h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="font-mono border-b bg-[#FAF6F3] text-[#6E6056] border-[#E8DDD5]">
                    <th className="py-2.5 px-3 font-semibold">NIK</th>
                    <th className="py-2.5 px-3 font-semibold">Nama</th>
                    <th className="py-2.5 px-3 font-semibold">No HP</th>
                    <th className="py-2.5 px-3 font-semibold">Email</th>
                    <th className="py-2.5 px-3 font-semibold">Role</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EFE6DF]">
                  {employees.map((emp) => (
                    <tr key={emp.id} className="hover:bg-[#FDF2EC]/60">
                      <td className="py-2.5 px-3 font-mono text-[#6E6056]">{emp.nik || "-"}</td>
                      <td className="py-2.5 px-3 font-semibold text-[#241C18]">{emp.full_name}</td>
                      <td className="py-2.5 px-3 font-mono text-[#6E6056]">{emp.phone || "-"}</td>
                      <td className="py-2.5 px-3 font-mono text-[#6E6056]">{emp.email}</td>
                      <td className="py-2.5 px-3 font-mono uppercase text-[#C85F27]">{emp.role}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}
      </main>

      {showAddEmployeeModal && canEdit && (
        <AddEmployeeModal
          isSaving={saving}
          onClose={() => setShowAddEmployeeModal(false)}
          onSubmit={handleAddEmployee}
        />
      )}

      {completingLine && canEdit && (
        <CompleteMoModal
          line={completingLine}
          isSaving={saving}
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