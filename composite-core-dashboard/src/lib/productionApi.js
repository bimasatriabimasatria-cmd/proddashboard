import { supabase } from "./supabaseClient";

export async function fetchProductionLines() {
  const { data, error } = await supabase
    .from("production_lines")
    .select("*")
    .order("machine_no", { ascending: true })
    .order("line_no", { ascending: true });

  if (error) throw error;
  return data ?? [];
}

export async function fetchProductionLogs({ lineCode, winderId, limit = 50 } = {}) {
  let query = supabase
    .from("production_logs")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(limit);

  if (lineCode) query = query.eq("line_code", lineCode);
  if (winderId) query = query.eq("winder_id", winderId);

  const { data, error } = await query;
  if (error) throw error;
  return data ?? [];
}

export async function updateProductionLine(lineCode, payload) {
  const { data, error } = await supabase
    .from("production_lines")
    .update({
      ...payload,
      updated_at: new Date().toISOString(),
    })
    .eq("line_code", lineCode)
    .select()
    .single();

  if (error) throw error;
  return data;
}

export function subscribeProductionLines(onChange) {
  const channel = supabase
    .channel("production-lines-realtime")
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "production_lines" },
      (payload) => {
        if (typeof onChange === "function") onChange(payload);
      }
    )
    .subscribe((status) => {
      if (typeof onChange === "function") onChange(status);
    });

  return channel;
}

export async function fetchMoHistory(limit = 30) {
  const { data, error } = await supabase
    .from("mo_history")
    .select("*")
    .order("finished_at", { ascending: false })
    .limit(limit);

  if (error) throw error;
  return data ?? [];
}

export async function recordMoHistory(entry) {
  const { data, error } = await supabase
    .from("mo_history")
    .insert([entry])
    .select()
    .single();

  if (error) throw error;
  return data;
}