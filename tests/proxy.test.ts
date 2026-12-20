import { once } from "node:events";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "continuum-cache-"));
process.env.CACHE_DIR = cacheDir;
process.env.ANALYTICS_FILE = path.join(cacheDir, "analytics.json");
process.env.REDIS_ENABLED = "false";
process.env.RATE_LIMIT_MAX = "1000";
process.env.ALLOW_PRIVATE_ORIGINS = "true";
process.env.NODE_ENV = "test";

const { handleRequest } = await import("../src/proxy.js");
const { domainManager } = await import("../src/domainManager.js");
const { register: metricsRegister } = await import("../src/metrics.js");

type ProxyResponse = { status: number; body: string; cache: string | null };

function request(port: number, pathname: string, host: string): Promise<ProxyResponse> {
    return new Promise((resolve, reject) => {
        const req = http.request({
            host: "127.0.0.1",
            port,
            path: pathname,
            method: "GET",
            headers: { Host: host },
        }, (res) => {
            const chunks: Buffer[] = [];
            res.on("data", (chunk) => chunks.push(chunk));
            res.on("end", () => {
                const cacheHeader = res.headers["x-cache"];
                resolve({
                    status: res.statusCode ?? 0,
                    body: Buffer.concat(chunks).toString(),
                    cache: typeof cacheHeader === "string" ? cacheHeader : null,
                });
            });
        });
        req.on("error", reject);
        req.end();
    });
}

describe("proxy", () => {
    let originServer: http.Server;
    let proxyServer: http.Server;
    let proxyPort = 0;
    const hostname = `proxy-${Date.now()}.example.com`;
    const uncachedHostname = `uncached-${Date.now()}.example.com`;
    let originUrl: string;

    before(async () => {
        originServer = http.createServer((_req, res) => {
            res.writeHead(200, { "Content-Type": "text/plain", "Cache-Control": "public, max-age=60" });
            res.end("origin-response");
        });
        originServer.listen(0, "127.0.0.1");
        await once(originServer, "listening");
        const originAddress = originServer.address();
        if (!originAddress || typeof originAddress === "string") throw new Error("origin bind failed");
        originUrl = `http://127.0.0.1:${originAddress.port}`;

        await domainManager.addDomain(hostname, originUrl);
        await domainManager.addDomain(uncachedHostname, originUrl, { cachePolicy: { defaultTtl: 0, maxTtl: 0 } });

        proxyServer = http.createServer((req, res) => void handleRequest(req, res));
        proxyServer.listen(0, "127.0.0.1");
        await once(proxyServer, "listening");
        const proxyAddress = proxyServer.address();
        if (!proxyAddress || typeof proxyAddress === "string") throw new Error("proxy bind failed");
        proxyPort = proxyAddress.port;
    });

    after(async () => {
        await domainManager.removeDomain(hostname);
        await domainManager.removeDomain(uncachedHostname);
        if (proxyServer?.listening) await new Promise<void>((resolve, reject) => proxyServer.close((error) => error ? reject(error) : resolve()));
        if (originServer?.listening) await new Promise<void>((resolve, reject) => originServer.close((error) => error ? reject(error) : resolve()));
        fs.rmSync(cacheDir, { recursive: true, force: true });
        delete process.env.CACHE_DIR;
        delete process.env.ANALYTICS_FILE;
        delete process.env.REDIS_ENABLED;
        delete process.env.RATE_LIMIT_MAX;
    });

    it("returns 404 for unknown domains", async () => {
        const response = await request(proxyPort, "/missing", "unknown.com");
        assert.equal(response.status, 404);
        assert.match(response.body, /Domain Not Configured/);
    });

    it("proxies configured domains", async () => {
        const response = await request(proxyPort, "/hello", hostname);
        assert.equal(response.status, 200);
        assert.equal(response.body, "origin-response");
        assert.equal(response.cache, "MISS");
    });

    it("blocks SQL injection attempts", async () => {
        const response = await request(proxyPort, `/product?id=${encodeURIComponent("1' OR 1=1--")}`, hostname);
        assert.equal(response.status, 403);
    });

    it("blocks XSS attempts", async () => {
        const response = await request(proxyPort, "/search?q=%3Cscript%3Ealert(1)%3C/script%3E", hostname);
        assert.equal(response.status, 403);
    });

    it("serves cached responses on repeat GET requests", async () => {
        const first = await request(proxyPort, "/cached", hostname);
        const second = await request(proxyPort, "/cached", hostname);
        assert.equal(first.cache, "MISS");
        assert.equal(second.cache, "HIT");
        assert.equal(second.body, "origin-response");
    });

    it("honors a per-domain policy that disables caching", async () => {
        const first = await request(proxyPort, "/never-cache", uncachedHostname);
        const second = await request(proxyPort, "/never-cache", uncachedHostname);
        assert.equal(first.cache, "MISS");
        assert.equal(second.cache, "MISS");
    });

    it("records origin latency and WAF blocks with bounded metric labels", async () => {
        await request(proxyPort, "/metric-check", hostname);
        const metrics = await metricsRegister.metrics();
        assert.match(metrics, /continuum_origin_response_time_seconds_count\{domain="/);
        assert.match(metrics, /continuum_waf_blocked_requests_total\{reason="sql_injection"/);
    });
});
