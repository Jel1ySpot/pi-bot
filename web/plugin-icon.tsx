import { useState, type ReactNode } from "react"

export function PluginIcon({ src, children }: { src?: string; children: ReactNode }) {
  const [failed, setFailed] = useState<string>()
  return src && src !== failed ? (
    <img className="pluginIcon" alt="" src={src} onError={() => setFailed(src)} />
  ) : (
    children
  )
}
