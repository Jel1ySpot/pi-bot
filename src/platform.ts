export const webRoot = new URL("../dist/", import.meta.url)
export const file = Bun.file
export const parseYaml = Bun.YAML.parse
export const compareVersions = Bun.semver.order
export const listen = Bun.serve
