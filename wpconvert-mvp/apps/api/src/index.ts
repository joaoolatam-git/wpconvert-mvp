import Fastify from "fastify";
import { createClient } from "@supabase/supabase-js";
import { Queue } from "bullmq";
import crypto from "crypto";

const fastify = Fastify({ logger: true });

const SUPABASE_URL = process.env.SUPABASE_URL!;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY!;
const REDIS_URL = process.env.REDIS_URL!;

const supabaseAdmin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
});

const queue = new Queue("convert", { connection: { url: REDIS_URL } });

async function requireUser(req: any) {
  const auth = req.headers.authorization || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : null;
  if (!token) return null;

  // valida JWT via Supabase
  const supabase = createClient(SUPABASE_URL, process.env.SUPABASE_ANON_KEY!, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false },
  });

  const { data, error } = await supabase.auth.getUser();
  if (error || !data?.user) return null;
  return data.user;
}

fastify.post("/jobs/create", async (req, reply) => {
  const user = await requireUser(req);
  if (!user) return reply.code(401).send({ error: "unauthorized" });

  const body = (req.body || {}) as any;
  const filename = String(body.filename || "");
  if (!filename.toLowerCase().endsWith(".zip")) {
    return reply.code(400).send({ error: "only_zip_allowed" });
  }

  // path randomizado por segurança
  const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 80);
  const rand = crypto.randomBytes(8).toString("hex");
  const input_path = `${user.id}/${Date.now()}-${rand}-${safeName}`;

  const { data: job, error } = await supabaseAdmin
    .from("jobs")
    .insert({
      user_id: user.id,
      original_filename: filename,
      input_path,
      status: "queued",
    })
    .select()
    .single();

  if (error) return reply.code(500).send({ error: "db_error", details: error.message });

  // signed upload URL (inputs bucket)
  const { data: signed, error: sErr } = await supabaseAdmin.storage
    .from("inputs")
    .createSignedUploadUrl(input_path);

  if (sErr) return reply.code(500).send({ error: "signed_upload_error", details: sErr.message });

  // já enfileira o job
  await queue.add("convert", { jobId: job.id }, { attempts: 2, backoff: { type: "fixed", delay: 5000 } });

  return reply.send({
    jobId: job.id,
    upload: signed, // { signedUrl, path, token }
  });
});

fastify.get("/jobs/:id", async (req, reply) => {
  const user = await requireUser(req);
  if (!user) return reply.code(401).send({ error: "unauthorized" });

  const id = (req.params as any).id;
  const { data, error } = await supabaseAdmin
    .from("jobs")
    .select("*")
    .eq("id", id)
    .eq("user_id", user.id)
    .single();

  if (error) return reply.code(404).send({ error: "not_found" });
  return reply.send(data);
});

fastify.get("/jobs/:id/download", async (req, reply) => {
  const user = await requireUser(req);
  if (!user) return reply.code(401).send({ error: "unauthorized" });

  const id = (req.params as any).id;

  const { data: job, error } = await supabaseAdmin
    .from("jobs")
    .select("output_path,status")
    .eq("id", id)
    .eq("user_id", user.id)
    .single();

  if (error || !job) return reply.code(404).send({ error: "not_found" });
  if (job.status !== "done" || !job.output_path) return reply.code(409).send({ error: "not_ready" });

  const { data: signed, error: sErr } = await supabaseAdmin.storage
    .from("outputs")
    .createSignedUrl(job.output_path, 60 * 10);

  if (sErr) return reply.code(500).send({ error: "signed_download_error", details: sErr.message });

  return reply.send({ url: signed.signedUrl });
});

fastify.get("/health", async () => ({ ok: true }));

fastify.listen({ port: Number(process.env.PORT || 3000), host: "0.0.0.0" });