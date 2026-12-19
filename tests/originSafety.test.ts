import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { domainManager } from "../src/domainManager.js";
import { isBlockedAddress, resolveOriginTarget, setOriginLookupForTests } from "../src/originSafety.js";

afterEach(() => {
    setOriginLookupForTests(null);
    delete process.env.ALLOW_PRIVATE_ORIGINS;
});

describe("origin safety", () => {
    it("classifies loopback, RFC1918, link-local, and metadata addresses as blocked", () => {
        assert.equal(isBlockedAddress("127.0.0.1"), true);
        assert.equal(isBlockedAddress("10.0.0.8"), true);
        assert.equal(isBlockedAddress("172.16.1.1"), true);
        assert.equal(isBlockedAddress("192.168.1.20"), true);
        assert.equal(isBlockedAddress("169.254.169.254"), true);
        assert.equal(isBlockedAddress("::1"), true);
        assert.equal(isBlockedAddress("fd00:ec2::254"), true);
        assert.equal(isBlockedAddress("8.8.8.8"), false);
    });

    it("rejects private origins when adding domains", async () => {
        await assert.rejects(() => domainManager.addDomain("loopback.example.com", "http://127.0.0.1"), /public http\(s\) origin/);
        await assert.rejects(() => domainManager.addDomain("rfc1918.example.com", "http://10.1.2.3"), /public http\(s\) origin/);
        await assert.rejects(() => domainManager.addDomain("metadata.example.com", "http://169.254.169.254"), /public http\(s\) origin/);
        await assert.rejects(() => domainManager.addDomain("localhost-origin.example.com", "http://localhost"), /public http\(s\) origin/);
    });

    it("rejects DNS results that resolve to blocked addresses", async () => {
        setOriginLookupForTests(async () => [{ address: "10.0.0.9", family: 4 }]);
        await assert.rejects(() => resolveOriginTarget("https://rebinder.example.com"), /blocked address/);
    });

    it("pins a public DNS result for origin fetches", async () => {
        setOriginLookupForTests(async () => [{ address: "8.8.8.8", family: 4 }]);
        const target = await resolveOriginTarget("https://origin.example.com");
        assert.equal(target.address, "8.8.8.8");
        assert.equal(target.hostname, "origin.example.com");
        assert.equal(target.hostHeader, "origin.example.com");
    });
});
