import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import tls from "node:tls";

export interface ForwardProxyOptions {
  /** HTTP CONNECT proxy URL, such as http://proxy.internal:8080. */
  proxyUrl: string;
  /** Optional Proxy-Authorization header sent only to the proxy. */
  proxyAuth?: string;
  /** Trusted CA certificates for the HTTPS destination, using Node TLS semantics. */
  ca?: tls.ConnectionOptions["ca"];
}

/** Opens one HTTP CONNECT tunnel per fetch and validates TLS at the destination. */
export function createForwardProxyFetch(
  options: ForwardProxyOptions | string,
): typeof globalThis.fetch {
  const config = typeof options === "string" ? { proxyUrl: options } : options;
  const proxy = new URL(config.proxyUrl);
  if (
    proxy.protocol !== "http:" || proxy.username || proxy.password ||
    proxy.pathname !== "/" || proxy.search || proxy.hash
  ) {
    throw new TypeError("Expected an HTTP CONNECT proxy origin. Pass authentication via proxyAuth.");
  }

  return async (input, init) => {
    const request = new Request(input, init);
    const target = new URL(request.url);
    if (target.protocol !== "https:") {
      throw new TypeError("Forward proxy requests require an HTTPS destination.");
    }
    request.signal.throwIfAborted();
    const body = request.body ? Buffer.from(await request.arrayBuffer()) : undefined;
    request.signal.throwIfAborted();
    const headers = request.headers;
    headers.delete("proxy-authorization");
    if (body && !headers.has("content-length")) {
      headers.set("content-length", String(body.length));
    }

    const upstreamHeaders: Record<string, string> = {};
    headers.forEach((value, name) => { upstreamHeaders[name] = value; });

    return new Promise<Response>((resolve, reject) => {
      const destination = `${target.hostname}:${target.port || 443}`;
      const connect = http.request(proxy, {
        method: "CONNECT",
        path: destination,
        signal: request.signal,
        headers: {
          host: destination,
          ...(config.proxyAuth ? { "Proxy-Authorization": config.proxyAuth } : {}),
        },
      });
      connect.on("error", reject);
      connect.on("connect", (response, socket, head) => {
        if (response.statusCode !== 200 || request.signal.aborted) {
          socket.destroy();
          reject(request.signal.aborted ? request.signal.reason : new Error(
            `Proxy CONNECT failed with status code ${response.statusCode}`,
          ));
          return;
        }
        if (head.length) socket.unshift(head);

        const hostname = target.hostname.replace(/^\[|\]$/g, "");
        const agent = new https.Agent({ keepAlive: false });
        // An Agent constructor's socket option does not select a connection.
        agent.createConnection = () =>
          tls.connect({
            socket,
            host: hostname,
            servername: isIP(hostname) ? undefined : hostname,
            ca: config.ca,
            rejectUnauthorized: true,
          });

        const upstream = https.request(target, {
          method: request.method,
          headers: upstreamHeaders,
          signal: request.signal,
          agent,
        }, (incoming) => {
          const chunks: Buffer[] = [];
          incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
          incoming.on("error", reject);
          incoming.on("end", () => {
            const status = incoming.statusCode ?? 502;
            const responseHeaders = new Headers();
            for (let i = 0; i < incoming.rawHeaders.length; i += 2) {
              responseHeaders.append(incoming.rawHeaders[i], incoming.rawHeaders[i + 1]);
            }
            const noBody = request.method === "HEAD" || [204, 205, 304].includes(status);
            try {
              resolve(new Response(noBody ? null : Buffer.concat(chunks), {
                status,
                statusText: incoming.statusMessage,
                headers: responseHeaders,
              }));
            } catch (error) {
              reject(error);
            } finally {
              agent.destroy();
            }
          });
        });
        upstream.on("error", (error) => {
          agent.destroy();
          socket.destroy();
          reject(error);
        });
        upstream.end(body);
      });
      connect.end();
    });
  };
}
