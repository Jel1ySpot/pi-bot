import { useState } from "react"
import { Check, Copy, Eye, EyeOff, KeyRound, ShieldAlert, Unplug } from "lucide-react"
import type { DevelopmentKey, PluginInfo } from "../src/sdk"
import { client } from "./api"

function CopyBlock({
  title,
  value,
  secret = false,
}: {
  title: string
  value: string
  secret?: boolean
}) {
  const [copied, setCopied] = useState(false)
  const [shown, setShown] = useState(!secret)
  return (
    <div className="devCopy">
      <div className="line">
        <strong>{title}</strong>
        <span className="grow" />
        {secret && (
          <button
            type="button"
            aria-label={shown ? "隐藏令牌" : "显示令牌"}
            onClick={() => setShown(!shown)}
          >
            {shown ? <EyeOff /> : <Eye />}
          </button>
        )}
        <button
          type="button"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(value)
              setCopied(true)
              setTimeout(() => setCopied(false), 1600)
            } catch {
              setShown(true)
              prompt("请手动复制", value)
            }
          }}
        >
          {copied ? <Check /> : <Copy />}
          {copied ? "已复制" : "复制"}
        </button>
      </div>
      <code>{shown ? value : value.replace(/TOKEN=.*/, "TOKEN=••••••••••••••••")}</code>
    </div>
  )
}

export function Development({
  target,
  busy,
  run,
  close,
}: {
  target?: PluginInfo
  busy: boolean
  run: (fn: () => Promise<unknown>, message: string) => Promise<void>
  close: () => void
}) {
  const [key, issue] = useState<DevelopmentKey>()
  const [name, change] = useState("")
  if (key)
    return (
      <div className="devSetup">
        <p>
          已绑定 <strong>{key.id}</strong>。令牌仅显示一次，关闭后可以重新生成。
        </p>
        <CopyBlock
          title="1 · 在终端创建项目"
          value={
            "npm create --registry=" + location.origin + "/npm/ pi-bot-plugin@latest -- " + key.id
          }
        />
        <CopyBlock
          title="2 · 写入项目的 .env.local"
          value={"PI_BOT_URL=" + location.origin + "\nPI_BOT_TOKEN=" + key.token}
          secret
        />
        <CopyBlock
          title="3 · 启动 Vite 同步"
          value={"cd " + key.id + "\nnpm install\nnpm run dev"}
        />
        <small>
          首次同步会自动启用。之后保存源码或资源，工作台将自动更新。已有项目只需替换第 2 步的配置。
        </small>
        <button className="primary" disabled={busy} onClick={close}>
          完成
        </button>
      </div>
    )
  if (target) {
    const id = target.manifest.id
    const authorized = target.development?.authorized
    return (
      <div className="devSetup">
        <p>
          {authorized
            ? "令牌有效。重新生成后，现有连接的令牌将立即失效。"
            : "已撤销令牌，当前插件版本仍可运行。"}
        </p>
        <button
          className="primary"
          disabled={busy}
          onClick={() => run(async () => issue(await client.plugins.rotateToken(id)), "")}
        >
          <KeyRound />
          {authorized ? "重新生成令牌" : "生成新令牌"}
        </button>
        {authorized && (
          <button
            className="revoke"
            disabled={busy}
            onClick={() => run(() => client.plugins.revokeToken(id), "已撤销开发令牌")}
          >
            <Unplug />
            撤销令牌
          </button>
        )}
      </div>
    )
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        if (name.trim()) run(async () => issue(await client.plugins.develop(name)), "")
      }}
    >
      <label>
        插件名称
        <input
          required
          autoFocus
          autoComplete="off"
          maxLength={80}
          value={name}
          placeholder="my-plugin"
          onChange={(e) => change(e.target.value)}
        />
      </label>
      <p className="devHint">
        生成专属令牌，用 npm 创建 TypeScript 项目。Vite 每次构建成功都会同步到这里。
      </p>
      <p className="warning">
        <ShieldAlert />
        持有令牌的人可以上传并运行拥有宿主权限的代码。请勿分享令牌或提交 .env.local。
      </p>
      <button className="primary" disabled={busy || !name.trim()}>
        <KeyRound />
        {busy ? "正在创建…" : "创建并生成令牌"}
      </button>
    </form>
  )
}
