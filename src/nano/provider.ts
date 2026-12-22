import { prepare, compatibleStep, queryModels } from "../provider-engine"
import type { Job } from "./provider-engine"

async function run(job: Job) {
  const signal = new AbortController().signal
  if ("query" in job) return queryModels(job.query, signal)
  const step = "profile" in job ? prepare(job.profile, signal) : compatibleStep(job.base, job.key)
  if (!job.request) return true
  const delta = (delta: string) => console.log(JSON.stringify({ delta }))
  return step(
    { ...job.request, delta },
    { signal, origin: "model-service", id: crypto.randomUUID() },
  )
}

try {
  const result = await run(JSON.parse(await Bun.stdin.text()))
  console.log(JSON.stringify({ result }))
} catch {
  console.log(JSON.stringify({ error: true }))
}
