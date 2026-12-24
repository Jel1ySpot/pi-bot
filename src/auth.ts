import { createHash, randomBytes, timingSafeEqual } from "node:crypto"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const random = () => randomBytes(32).toString("base64url")
const digest = (text: string) => createHash("sha256").update(text).digest()
const lifetime = 12 * 3600
const noStore = { "Cache-Control": "no-store" }

export function unauthorized() {
  return Response.json(
    { error: "请使用有效的访问密钥登录" },
    {
      status: 401,
      headers: { ...noStore, "WWW-Authenticate": 'Bearer realm="Pi Bot"' },
    },
  )
}

function fileKey(root: string) {
  mkdirSync(root, { recursive: true, mode: 0o700 })
  const path = join(root, "access.key")
  try {
    writeFileSync(path, random() + "\n", { flag: "wx", mode: 0o600 })
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e
  }
  return readFileSync(path, "utf8").trim()
}

export function access(root: string, key = process.env.PI_BOT_KEY ?? fileKey(root)) {
  if (!/^[\x21-\x7e]{1,512}$/.test(key))
    throw Error("访问密钥应为 1 至 512 个非空白可见 ASCII 字符")
  const expected = digest(key)
  const sessions = new Map<string, AbortController>()
  function revoke(id: string) {
    sessions.get(id)?.abort()
    sessions.delete(id)
  }
  function authenticate(req: Request, port: number) {
    const auth = req.headers.get("authorization")
    const token = auth?.match(/^Bearer (.+)$/i)?.[1]
    const bearer = !!token && timingSafeEqual(expected, digest(token))
    const name = "pi_session_" + port
    const sid =
      req.headers
        .get("cookie")
        ?.split(";")
        .map((s) => s.trim())
        .find((s) => s.startsWith(name + "="))
        ?.slice(name.length + 1) ?? ""
    const session = auth === null ? sessions.get(sid) : undefined
    const allowed = bearer || !!session
    return {
      bearer,
      allowed,
      signal: session ? AbortSignal.any([req.signal, session.signal]) : req.signal,
      handle(path: string) {
        if (req.method !== "POST" || req.headers.get("x-pi") !== "1")
          return new Response(null, { status: 403 })
        if (path === "/auth/session")
          return allowed ? new Response(null, { status: 204, headers: noStore }) : unauthorized()
        if (path !== "/auth/login" && path !== "/auth/logout")
          return new Response(null, { status: 404 })
        const login = path === "/auth/login"
        if (login && !bearer) return unauthorized()
        revoke(sid)
        const id = login ? random() : ""
        if (login) {
          if (sessions.size >= 64) revoke(sessions.keys().next().value!)
          const cancel = new AbortController()
          sessions.set(id, cancel)
          const timer = setTimeout(() => revoke(id), lifetime * 1000)
          timer.unref()
          cancel.signal.addEventListener("abort", () => clearTimeout(timer), { once: true })
        }
        return new Response(null, {
          status: 204,
          headers: {
            ...noStore,
            "Set-Cookie":
              name +
              "=" +
              id +
              "; Path=/; HttpOnly; SameSite=Strict; Max-Age=" +
              (login ? lifetime : 0),
          },
        })
      },
    }
  }
  return {
    authenticate,
    redact: (message: string) => message.replaceAll(key, "●"),
    close() {
      for (const id of sessions.keys()) revoke(id)
    },
  }
}
