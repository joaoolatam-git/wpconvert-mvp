import { Worker } from "bullmq";
import { createClient } from "@supabase/supabase-js";
import { convertZipToTheme } from "./convert";

const SUPABASE_URL = process.env.SUPABASE_URL!;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY!;
const REDIS_URL = process.env.REDIS_URL!;

const supabaseAdmin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
});

const worker = new Worker(
  "convert",
  async (job) => {
    const jobId = job.data.jobId as string;

    const { data: row, error } = await supabaseAdmin
      .from("jobs")
      .select("*")
      .eq("id", jobId)
      .single();

    if (error || !row) throw new Error("job_not_found");

    await supabaseAdmin.from("jobs").update({ status: "processing", error: null }).eq("id", jobId);

    try {
      const out = await convertZipToTheme({
        supabaseAdmin,
        inputPath: row.input_path,
        userId: row.user_id,
        jobId,
      });

      await supabaseAdmin
        .from("jobs")
        .update({ status: "done", output_path: out.outputPath })
        .eq("id", jobId);

      return { ok: true };
    } catch (e: any) {
      await supabaseAdmin
        .from("jobs")
        .update({ status: "error", error: String(e?.message || e) })
        .eq("id", jobId);

      throw e;
    }
  },
  { connection: { url: REDIS_URL }, concurrency: 1 }
);

worker.on("failed", (job, err) => {
  console.error("Job failed", job?.id, err);
});