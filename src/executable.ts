import { execFileSync } from "node:child_process"
import {
  chmodSync,
  linkSync,
  mkdtempSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { check } from "./packages"

export function replaceExecutable(path: string, binary: Uint8Array, version: string) {
  const dir = mkdtempSync(path + ".update-")
  const next = dir + "/pi-bot"
  try {
    const mode = statSync(path).mode & 0o777
    writeFileSync(next, binary, { mode: 0o700, flag: "wx" })
    chmodSync(next, mode)
    const output = execFileSync(next, ["--version"], {
      encoding: "utf8",
      timeout: 15000,
      stdio: ["ignore", "pipe", "ignore"],
    })
    check(output.trim() === "Pi Bot " + version, "新版本启动检查失败")
    linkSync(path, dir + "/previous")
    renameSync(dir + "/previous", path + ".previous")
    renameSync(next, path)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export function installExecutable(binary: Uint8Array, version: string) {
  check(
    process.platform === "linux" &&
      process.execve &&
      process.versions.nanojs &&
      process.argv[1] === process.execPath,
    "仅支持 Linux 上独立打包的 NanoJS 主程序",
  )
  check(readlinkSync("/proc/self/exe") === process.execPath, "主程序已被替换，请手动重启")
  replaceExecutable(process.execPath, binary, version)
}
