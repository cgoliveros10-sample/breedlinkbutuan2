// storage-cleanup — deletes uploaded files that nothing in the database uses
// any more (deleted accounts, deleted posts/animals/messages, replaced photos).
//
// The database decides what is unused (public.storage_orphans, which only
// lists files older than 24 hours). This function only removes those files
// through the Storage API, so they are really deleted, not just hidden.
// Run it on a schedule (Supabase Dashboard → Integrations → Cron).
import { createClient } from "npm:@supabase/supabase-js@2";

const BATCH = 100;

// The new secret key. The old service_role key is only a fallback until Supabase
// turns the old keys off (early 2027).
const SECRET_KEY = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}").default
  ?? Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

Deno.serve(async () => {
  const sb = createClient(
    Deno.env.get("SUPABASE_URL")!,
    SECRET_KEY,
    { auth: { persistSession: false } },
  );

  const { data, error } = await sb.rpc("storage_orphans", { _limit: 500, _min_age_hours: 24 });
  if (error) return json({ ok: false, error: error.message }, 500);

  const byBucket = new Map<string, string[]>();
  for (const row of (data ?? []) as { bucket: string; name: string }[]) {
    if (!byBucket.has(row.bucket)) byBucket.set(row.bucket, []);
    byBucket.get(row.bucket)!.push(row.name);
  }

  let removed = 0;
  const failed: { bucket: string; error: string }[] = [];
  for (const [bucket, names] of byBucket) {
    for (let i = 0; i < names.length; i += BATCH) {
      const chunk = names.slice(i, i + BATCH);
      const { data: gone, error: err } = await sb.storage.from(bucket).remove(chunk);
      if (err) failed.push({ bucket, error: err.message });
      else removed += gone?.length ?? 0;
    }
  }

  return json({ ok: failed.length === 0, removed, failed });
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}
