#!/usr/bin/env bun
import { spawn } from "bun";

const children = [
  spawn({
    cmd: ["bun", "run", "dev"],
    cwd: `${import.meta.dir}/../apps/server`,
    stdout: "inherit",
    stderr: "inherit",
    env: { ...process.env },
  }),
  spawn({
    cmd: ["bun", "run", "dev"],
    cwd: `${import.meta.dir}/../apps/web`,
    stdout: "inherit",
    stderr: "inherit",
    env: { ...process.env },
  }),
];

function shutdown() {
  for (const c of children) c.kill();
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

const codes = await Promise.all(children.map((c) => c.exited));
process.exit(codes.find((c) => c !== 0) ?? 0);
