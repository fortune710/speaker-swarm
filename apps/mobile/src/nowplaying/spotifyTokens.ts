const TOKEN_URL = "https://accounts.spotify.com/api/token";
/** Refresh this long before expiry so a poll never goes out with a dying token. */
const SKEW_MS = 60_000;

interface Stored {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
}

export interface TokenStorage {
  get(): Promise<string | null>;
  set(value: string): Promise<void>;
  remove(): Promise<void>;
}

type FetchFn = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

/** PKCE tokens for Spotify (no client secret ever ships in the app). Storage should be the keychain. */
export class SpotifyTokenStore {
  constructor(
    private readonly o: { clientId: string; storage: TokenStorage; fetch: FetchFn; now?: () => number },
  ) {}

  private now() {
    return (this.o.now ?? Date.now)();
  }

  private async load(): Promise<Stored | null> {
    const raw = await this.o.storage.get();
    if (!raw) return null;
    try {
      return JSON.parse(raw) as Stored;
    } catch {
      return null;
    }
  }

  async isConnected(): Promise<boolean> {
    return (await this.load()) !== null;
  }

  private async post(params: Record<string, string>) {
    return this.o.fetch(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(params).toString(),
    });
  }

  private async save(body: { access_token: string; refresh_token?: string; expires_in: number }, previous: string | null) {
    const stored: Stored = {
      accessToken: body.access_token,
      refreshToken: body.refresh_token ?? previous ?? "",
      expiresAt: this.now() + body.expires_in * 1000,
    };
    await this.o.storage.set(JSON.stringify(stored));
    return stored.accessToken;
  }

  async exchangeCode(a: { code: string; verifier: string; redirectUri: string }): Promise<void> {
    const res = await this.post({
      grant_type: "authorization_code",
      code: a.code,
      redirect_uri: a.redirectUri,
      client_id: this.o.clientId,
      code_verifier: a.verifier,
    });
    if (!res.ok) throw new Error(`Spotify sign-in failed (${res.status})`);
    await this.save((await res.json()) as never, null);
  }

  async get(): Promise<string | null> {
    const s = await this.load();
    if (!s) return null;
    if (this.now() < s.expiresAt - SKEW_MS) return s.accessToken;
    return this.refresh();
  }

  async refresh(): Promise<string | null> {
    const s = await this.load();
    if (!s?.refreshToken) return null;
    try {
      const res = await this.post({ grant_type: "refresh_token", refresh_token: s.refreshToken, client_id: this.o.clientId });
      if (res.status === 400 || res.status === 401) {
        await this.o.storage.remove(); // revoked or expired for good: ask the user to reconnect
        return null;
      }
      if (!res.ok) return null;
      return await this.save((await res.json()) as never, s.refreshToken);
    } catch {
      return null; // offline: keep the connection, try again on the next poll
    }
  }

  async disconnect(): Promise<void> {
    await this.o.storage.remove();
  }
}
