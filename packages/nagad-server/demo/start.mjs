#!/usr/bin/env node
import { startDemo, demoPort } from "./runtime.mjs";
import { openGateway } from "./gateway.mjs";

if (process.argv[2] === "--help") {
  console.log("Usage: nagad-demo [--port <0–65535>]");
} else {
  try {
    await startDemo({
      provider: "Nagad",
      port: demoPort(process.argv.slice(2), 8788),
      openGateway,
    });
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  }
}
