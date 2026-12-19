import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { describe, it } from "node:test";
import type { IncomingMessage, ServerResponse } from "node:http";

process.env.SESSION_SECRET = "test-session-secret-with-32-characters-minimum";
process.env.ADMIN_EMAIL_ALLOWLIST = "admin@example.com,lockout@example.com";
process.env.REDIS_ENABLED = "false";
process.env.NODE_ENV = "test";

const { sendLoginOTP, verifyLoginOTP } = await import("../src/auth.js");

type JsonResult = { status: number; body: Record<string, unknown> };

function jsonRequest(body: unknown, ip: string): IncomingMessage {
    const req = Readable.from([Buffer.from(JSON.stringify(body))]) as IncomingMessage;
    req.method = "POST";
    req.headers = {};
    req.socket = { remoteAddress: ip } as IncomingMessage["socket"];
    return req;
}

function jsonResponse(): { res: ServerResponse; result: Promise<JsonResult> } {
    let status = 0;
    const chunks: Buffer[] = [];
    let settle: (value: JsonResult) => void;
    const result = new Promise<JsonResult>((resolve) => { settle = resolve; });
    const res = {
        writeHead(code: number) { status = code; },
        setHeader() { /* no-op */ },
        end(payload?: string | Buffer) {
            if (payload) chunks.push(Buffer.isBuffer(payload) ? payload : Buffer.from(payload));
            const raw = Buffer.concat(chunks).toString("utf8");
            settle({ status, body: raw ? JSON.parse(raw) as Record<string, unknown> : {} });
        },
    } as unknown as ServerResponse;
    return { res, result };
}

async function post(handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>, body: unknown, ip: string): Promise<JsonResult> {
    const { res, result } = jsonResponse();
    await handler(jsonRequest(body, ip), res);
    return result;
}

describe("OTP authentication guards", () => {
    it("does not reveal whether an email is allowlisted", async () => {
        const allowed = await post(sendLoginOTP, { email: "admin@example.com" }, "198.51.100.10");
        const unknown = await post(sendLoginOTP, { email: "nobody@example.com" }, "198.51.100.11");
        assert.equal(allowed.status, 200);
        assert.equal(unknown.status, 200);
        assert.deepEqual(allowed.body, { success: true });
        assert.deepEqual(unknown.body, { success: true });
    });

    it("rate-limits OTP sends per email", async () => {
        const ip = "198.51.100.20";
        const email = "ratelimit@example.com";
        assert.equal((await post(sendLoginOTP, { email }, ip)).status, 200);
        assert.equal((await post(sendLoginOTP, { email }, ip)).status, 200);
        assert.equal((await post(sendLoginOTP, { email }, ip)).status, 200);
        const limited = await post(sendLoginOTP, { email }, ip);
        assert.equal(limited.status, 429);
    });

    it("locks OTP verification after repeated failures", async () => {
        const ip = "198.51.100.30";
        const email = "lockout@example.com";
        for (let attempt = 0; attempt < 5; attempt += 1) {
            const failed = await post(verifyLoginOTP, { email, otp: "000000" }, ip);
            assert.equal(failed.status, 401);
        }
        const locked = await post(verifyLoginOTP, { email, otp: "000000" }, ip);
        assert.equal(locked.status, 401);
        const sendWhileLocked = await post(sendLoginOTP, { email }, "198.51.100.31");
        assert.equal(sendWhileLocked.status, 429);
    });
});
