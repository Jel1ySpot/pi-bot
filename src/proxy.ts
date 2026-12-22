import { Agent as HttpAgent } from "node:http"
import { Agent as HttpsAgent } from "node:https"
import { Readable } from "node:stream"
import nodeFetch from "node-fetch"
import { SocksProxyAgent } from "socks-proxy-agent"
import type { InferSettings } from "./sdk"
import type { appSchema } from "./settings"

type ProxySettings = InferSettings<typeof appSchema>["proxy"]

function endpoint({ url, username, password }: ProxySettings) {
  try {
    const address = new URL(url.trim())
    if (
      !/^(http|socks|socks5|socks5h):\/\/[^/?#@\\\s]+\/?$/i.test(url.trim()) ||
      !address.hostname ||
      address.port === "0" ||
      /[:\r\n]/.test(username) ||
      (!username && password) ||
      Buffer.byteLength(username) > 255 ||
      Buffer.byteLength(password) > 255
    )
      throw Error()
    address.username = encodeURIComponent(username)
    address.password = encodeURIComponent(password)
    return address
  } catch {
    throw Error(
      "代理地址或凭据无效，请使用 http://、socks5:// 或 socks5h:// 地址并单独填写用户名和密码",
    )
  }
}

export function loopback(host: string) {
  return host === "localhost" || host === "[::1]" || /^127(?:\.\d+){3}$/.test(host)
}

/** Keep proxy configuration local to the owning Runtime. NanoJS fetch has no agent option. */
export function createProxy(settings: ProxySettings) {
  if (!settings.url.trim()) return
  const proxy = endpoint(settings)
  const proxyEnv = { HTTP_PROXY: proxy.href, HTTPS_PROXY: proxy.href }
  const socks = proxy.protocol === "http:" ? undefined : new SocksProxyAgent(proxy)
  const http = socks ?? new HttpAgent({ proxyEnv })
  const https = socks ?? new HttpsAgent({ proxyEnv })
  const request: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input)
    if (settings.bypassLocal && loopback(url.hostname)) return fetch(input, init)
    const req = new Request(input, init)
    req.signal.throwIfAborted()
    const headers = new Headers(req.headers)
    headers.delete("proxy-authorization")
    const res = await nodeFetch(req.url, {
      method: req.method,
      headers: [...headers],
      body: req.body ? Buffer.from(await req.arrayBuffer()) : undefined,
      redirect: req.redirect,
      signal: req.signal,
      agent: (target) => (target.protocol === "https:" ? https : http),
    })
    const body =
      req.method === "HEAD" || [204, 205, 304].includes(res.status) || !res.body
        ? null
        : (Readable.toWeb(res.body as Readable) as ReadableStream<Uint8Array>)
    const response = new Response(body, {
      status: res.status,
      statusText: res.statusText,
      headers: [...res.headers],
    })
    Object.defineProperties(response, {
      url: { value: res.url },
      redirected: { value: res.redirected },
    })
    return response
  }
  return { url: proxy.href, fetch: request }
}
