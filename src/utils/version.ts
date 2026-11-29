import fs from "node:fs";

let cachedVersion: string | null = null;

/**
 * Reads the package version from package.json so runtime banners and MCP metadata stay in sync.
 */
export function getPackageVersion(): string {
  if (cachedVersion) return cachedVersion;
  try {
    const pkgUrl = new URL("../../package.json", import.meta.url);
    const raw = fs.readFileSync(pkgUrl, "utf8");
    const parsed = JSON.parse(raw);
    if (typeof parsed.version === "string" && parsed.version.length > 0) {
      const version: string = parsed.version;
      cachedVersion = version;
      return version;
    }
  } catch {}
  return "0.0.0";
}
