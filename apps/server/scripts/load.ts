/**
 * 30-client load test against a running (or ephemeral) signaling server.
 * Usage: bun run apps/server/scripts/load.ts
 */
import { PROTOCOL_VERSION } from "@swarm/core";
import { startServer } from "../src/index";

const N = 30;

async function waitFor(
  ws: WebSocket,
  type: string,
  timeoutMs = 5000,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timeout waiting for ${type}`)), timeoutMs);
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data)) as { type: string };
      if (msg.type === type) {
        clearTimeout(t);
        resolve(msg as Record<string, unknown>);
      }
    });
  });
}

async function main() {
  const server = await startServer({ port: 0 });
  const url = `ws://127.0.0.1:${server.port}/ws`;
  const errors: string[] = [];

  const host = new WebSocket(url);
  await new Promise<void>((r, j) => {
    host.addEventListener("open", () => r());
    host.addEventListener("error", () => j(new Error("host open failed")));
  });
  host.send(JSON.stringify({ v: PROTOCOL_VERSION, type: "room.create" }));
  const created = (await waitFor(host, "room.created")) as {
    code: string;
    joinToken: string;
  };

  const clients: WebSocket[] = [];
  for (let i = 0; i < N - 1; i++) {
    const ws = new WebSocket(url);
    clients.push(ws);
    await new Promise<void>((r, j) => {
      ws.addEventListener("open", () => r());
      ws.addEventListener("error", () => j(new Error("client open failed")));
    });
    ws.send(
      JSON.stringify({
        v: PROTOCOL_VERSION,
        type: "room.join",
        code: created.code,
        joinToken: created.joinToken,
        displayName: `n${i}`,
      }),
    );
    try {
      await waitFor(ws, "room.joined");
    } catch (e) {
      errors.push(String(e));
    }
  }

  // Broadcast ping flood
  for (let i = 0; i < 20; i++) {
    host.send(JSON.stringify({ v: PROTOCOL_VERSION, type: "ping" }));
  }
  await Bun.sleep(200);

  console.log(
    JSON.stringify(
      {
        ok: errors.length === 0,
        clients: clients.length + 1,
        room: created.code,
        errors,
      },
      null,
      2,
    ),
  );

  host.close();
  for (const c of clients) c.close();
  server.stop();
  if (errors.length) process.exit(1);
}

await main();
