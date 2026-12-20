/** Loopback, link-local and private (RFC 1918 / ULA) addresses, as in the desktop relay. */
export function isPrivateAddr(addr: string): boolean {
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(addr);
  if (v4) {
    const [a, b, c, d] = v4.slice(1).map(Number) as [number, number, number, number];
    if ([a, b, c, d].some((n) => n > 255)) return false;
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
  }
  if (addr.includes(":")) {
    const seg0 = parseInt(addr.split(":")[0] || "0", 16);
    if (Number.isNaN(seg0)) return false;
    return addr === "::1" || (seg0 & 0xfe00) === 0xfc00 || (seg0 & 0xffc0) === 0xfe80;
  }
  return false;
}

function isLocalHostname(host: string): boolean {
  const h = host.toLowerCase();
  return h === "localhost" || h.endsWith(".local") || h.endsWith(".localhost");
}

/**
 * Gate for every outbound connection in local-only mode. Names that are not `localhost` or
 * `.local` cannot be proven local before resolving, so they are refused.
 */
export class NetworkGuard {
  private constructor(private readonly restricted: boolean) {}

  static localOnly(): NetworkGuard {
    return new NetworkGuard(true);
  }

  static unrestricted(): NetworkGuard {
    return new NetworkGuard(false);
  }

  checkUrl(url: string): void {
    if (!this.restricted) return;
    // A Bluetooth link never touches the internet.
    if (/^ble:\/\//i.test(url)) return;
    let host: string;
    try {
      host = new URL(url).hostname;
    } catch {
      throw new Error(`local-only mode refuses an unparseable URL: ${url}`);
    }
    const bare = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
    if (isPrivateAddr(bare) || isLocalHostname(bare)) return;
    throw new Error(`local-only mode blocks outbound connection to ${bare}`);
  }
}
