import { Parser } from "tar"
export async function unpack(data: Uint8Array) {
  const files = new Map<string, Blob>()
  await new Promise<void>((resolve, reject) => {
    const parser = new Parser({
      onReadEntry(entry) {
        const chunks: Buffer[] = []
        entry.on("data", (c) => chunks.push(c))
        entry.on("end", () => files.set(entry.path, new Blob([Buffer.concat(chunks)])))
      },
    })
    parser.on("error", reject)
    parser.on("end", resolve)
    parser.end(Buffer.from(data))
  })
  return files
}
