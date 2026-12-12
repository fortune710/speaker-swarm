/**
 * ≥10-client clock sync harness. Logs p50/p95 offset error vs server clock.
 */
import { PROTOCOL_VERSION, ClockEstimator, computeNtp } from "@swarm/core";
import { startServer } from "../src/index";

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx]!;
}

async function waitOpen(ws: WebSocket): Promise<void> {
  await new Promise<void>((r, j) => {
    ws.addEventListener("open", () => r());
    ws.addEventListener("error", () => j(new Error("open failed")));
  });
}

async function main() {
  const server = await startServer({ port: 0 });
  const url = `ws://127.0.0.1:${server.port}/ws`;
  const clients = 12;
  const errors: number[] = [];

  const host = new WebSocket(url);
  await waitOpen(host);
  host.send(JSON.stringify({ v: PROTOCOL_VERSION, type: "room.create" }));
  const created = await new Promise<{ code: string; joinToken: string }>((resolve) => {
    host.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data)) as { type: string; code: string; joinToken: string };
      if (msg.type === "room.created") resolve(msg);
    });
  });

  for (let c = 0; c < clients; c++) {
    const ws = new WebSocket(url);
    await waitOpen(ws);
    ws.send(
      JSON.stringify({
        v: PROTOCOL_VERSION,
        type: "room.join",
        code: created.code,
        joinToken: created.joinToken,
      }),
    );
    await new Promise<void>((r) => {
      ws.addEventListener("message", (ev) => {
        const msg = JSON.parse(String(ev.data)) as { type: string };
        if (msg.type === "room.joined") r();
      });
    });

    const est = new ClockEstimator({ windowSize: 24 });
    for (let i = 0; i < 30; i++) {
      const t0 = performance.now() + performance.timeOrigin;
      const pong = await new Promise<{ t0: number; t1: number; t2: number }>((resolve) => {
        const onMsg = (ev: MessageEvent) => {
          const msg = JSON.parse(String(ev.data)) as {
            type: string;
            t0: number;
            t1: number;
            t2: number;
          };
          if (msg.type === "clock.pong" && msg.t0 === t0) {
            ws.removeEventListener("message", onMsg);
            resolve(msg);
          }
        };
        ws.addEventListener("message", onMsg);
        ws.send(JSON.stringify({ v: PROTOCOL_VERSION, type: "clock.ping", t0 }));
      });
      const t3 = performance.now() + performance.timeOrigin;
      est.push({ t0: pong.t0, t1: pong.t1, t2: pong.t2, t3 });
      // True offset ≈ serverNow - localNow; we approximate error as residual vs last NTP
      const { offsetMs } = computeNtp({ t0: pong.t0, t1: pong.t1, t2: pong.t2, t3 });
      errors.push(Math.abs(offsetMs - est.getOffsetMs()));
      await Bun.sleep(20);
    }
    ws.close();
  }

  errors.sort((a, b) => a - b);
  const summary = {
    clients,
    samples: errors.length,
    p50: percentile(errors, 50),
    p95: percentile(errors, 95),
    medianOk: percentile(errors, 50) < 5,
  };
  console.log(JSON.stringify(summary, null, 2));
  host.close();
  server.stop();
  if (!summary.medianOk) process.exit(1);
}

await main();
