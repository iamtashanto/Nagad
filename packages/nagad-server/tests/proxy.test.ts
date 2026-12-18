import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { once } from "node:events";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import path from "node:path";
import { createForwardProxyFetch } from "../src/proxy/forward-proxy.js";

describe("forward proxy over a real local CONNECT and TLS tunnel", () => {
  let proxy: http.Server;
  let gateway: https.Server;
  let fetchThroughProxy: ReturnType<typeof createForwardProxyFetch>;
  let destination: string;
  let proxyUrl: string;
  let gatewayHits = 0;
  let connectHits = 0;
  const sockets = new Set<net.Socket>();

  const listen = async (server: http.Server | https.Server) => {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    return (server.address() as net.AddressInfo).port;
  };

  beforeAll(async () => {
    const files = mkdtempSync(path.join(process.cwd(), ".proxy-tls-"));
    try {
      execFileSync("openssl", [
        "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
        "-subj", "/CN=localhost", "-addext", "subjectAltName=IP:127.0.0.1",
        "-keyout", path.join(files, "key.pem"), "-out", path.join(files, "cert.pem"),
      ], { stdio: "ignore" });
      const cert = readFileSync(path.join(files, "cert.pem"));
      const key = readFileSync(path.join(files, "key.pem"));
      gateway = https.createServer({ cert, key }, async (request, response) => {
        gatewayHits++;
        if (request.url === "/empty") {
          response.writeHead(204).end();
          return;
        }
        if (request.url === "/wait") return;
        let body = "";
        for await (const chunk of request) body += chunk;
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({
          method: request.method,
          body,
          proxyAuth: request.headers["proxy-authorization"] ?? null,
        }));
      });
      const gatewayPort = await listen(gateway);
      destination = `https://127.0.0.1:${gatewayPort}`;
      proxy = http.createServer((_req, res) => res.writeHead(405).end());
      proxy.on("connect", (request, downstream, head) => {
        if (request.url !== `127.0.0.1:${gatewayPort}` ||
            request.headers["proxy-authorization"] !== "Basic test-only") {
          downstream.end("HTTP/1.1 407 Proxy Authentication Required\r\n\r\n");
          return;
        }
        connectHits++;
        const upstream = net.connect(gatewayPort, "127.0.0.1", () => {
          downstream.write("HTTP/1.1 200 Connection Established\r\n\r\n");
          if (head.length) upstream.write(head);
          upstream.pipe(downstream).pipe(upstream);
        });
        for (const socket of [downstream, upstream]) {
          sockets.add(socket);
          socket.on("close", () => sockets.delete(socket));
        }
        downstream.on("error", () => upstream.destroy());
        downstream.on("close", () => upstream.destroy());
        upstream.on("error", () => downstream.destroy());
      });
      proxyUrl = `http://127.0.0.1:${await listen(proxy)}`;
      fetchThroughProxy = createForwardProxyFetch({ proxyUrl, proxyAuth: "Basic test-only", ca: cert });
    } finally {
      rmSync(files, { recursive: true });
    }
  });

  afterAll(async () => {
    for (const socket of sockets) socket.destroy();
    for (const server of [proxy, gateway]) {
      if (server?.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("uses CONNECT for a HTTPS POST and withholds the proxy credential from the target", async () => {
    const request = new Request(destination, { method: "POST", body: "demo-payment" });
    const response = await fetchThroughProxy(request);
    expect(await response.json()).toEqual({ method: "POST", body: "demo-payment", proxyAuth: null });
    expect(connectHits).toBe(1);
    expect(gatewayHits).toBe(1);
  });

  it("fails closed on a missing proxy credential or an untrusted destination certificate", async () => {
    await expect(createForwardProxyFetch(proxyUrl)(destination)).rejects.toThrow(/407/);
    await expect(createForwardProxyFetch({ proxyUrl, proxyAuth: "Basic test-only" })(destination)).rejects.toThrow();
  });

  it("returns an empty 204 and aborts an in-flight HTTPS request", async () => {
    const response = await fetchThroughProxy(`${destination}/empty`);
    expect(response.status).toBe(204);
    expect(await response.text()).toBe("");
    const reachedGateway = once(gateway, "request");
    const controller = new AbortController();
    const pending = fetchThroughProxy(`${destination}/wait`, { signal: controller.signal });
    await reachedGateway;
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });
});
