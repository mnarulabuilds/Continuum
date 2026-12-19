import dns from "node:dns/promises";
import { isIP } from "node:net";

export type ResolvedOriginTarget = {
    hostname: string;
    address: string;
    family: 4 | 6;
    port: number;
    protocol: "http:" | "https:";
    hostHeader: string;
};

type LookupAddress = { address: string; family: number };
type LookupFn = (hostname: string) => Promise<LookupAddress[]>;

const BLOCKED_HOSTNAMES = new Set([
    "localhost",
    "metadata",
    "metadata.google.internal",
    "metadata.google.com",
    "kubernetes",
    "kubernetes.default",
    "kubernetes.default.svc",
]);

let lookupAll: LookupFn = async (hostname) => dns.lookup(hostname, { all: true, verbatim: true });

export function setOriginLookupForTests(lookup: LookupFn | null): void {
    lookupAll = lookup ?? (async (hostname) => dns.lookup(hostname, { all: true, verbatim: true }));
}

export function privateOriginsAllowed(): boolean {
    return process.env.NODE_ENV !== "production" && process.env.ALLOW_PRIVATE_ORIGINS === "true";
}

export function assertOriginHostAllowed(hostname: string): void {
    const normalized = hostname.trim().toLowerCase().replace(/\.$/, "");
    if (!normalized) throw new Error("origin host is required");
    if (privateOriginsAllowed()) return;
    if (isBlockedHostname(normalized)) {
        throw new Error("origin must be a public http(s) origin");
    }
    const ipVersion = isIP(normalized);
    if (ipVersion === 4 || ipVersion === 6) {
        if (isBlockedAddress(normalized)) throw new Error("origin must be a public http(s) origin");
        return;
    }
    if (looksLikeIpv4Literal(normalized)) {
        throw new Error("origin must be a public http(s) origin");
    }
}

export async function resolveOriginTarget(origin: string): Promise<ResolvedOriginTarget> {
    const url = new URL(origin);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
        throw new Error("origin must be a public http(s) origin");
    }
    assertOriginHostAllowed(url.hostname);
    const port = url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80;
    const ipVersion = isIP(url.hostname);
    if (ipVersion === 4 || ipVersion === 6) {
        if (!privateOriginsAllowed() && isBlockedAddress(url.hostname)) {
            throw new Error("origin resolved to a blocked address");
        }
        return {
            hostname: url.hostname,
            address: url.hostname,
            family: ipVersion,
            port,
            protocol: url.protocol,
            hostHeader: url.host,
        };
    }

    const records = await lookupAll(url.hostname);
    if (records.length === 0) throw new Error("origin hostname did not resolve");
    for (const record of records) {
        if (!privateOriginsAllowed() && isBlockedAddress(record.address)) {
            throw new Error("origin resolved to a blocked address");
        }
    }
    const chosen = records[0];
    if (!chosen) throw new Error("origin hostname did not resolve");
    const family = chosen.family === 6 ? 6 : 4;
    return {
        hostname: url.hostname,
        address: chosen.address,
        family,
        port,
        protocol: url.protocol,
        hostHeader: url.host,
    };
}

export function isBlockedAddress(address: string): boolean {
    const normalized = address.trim().toLowerCase();
    if (normalized.startsWith("::ffff:")) return isBlockedAddress(normalized.slice(7));
    const version = isIP(normalized);
    if (version === 4) return isBlockedIpv4(normalized);
    if (version === 6) return isBlockedIpv6(normalized);
    return true;
}

function isBlockedHostname(hostname: string): boolean {
    if (BLOCKED_HOSTNAMES.has(hostname)) return true;
    return hostname.endsWith(".localhost")
        || hostname.endsWith(".local")
        || hostname.endsWith(".internal")
        || hostname.endsWith(".lan");
}

function looksLikeIpv4Literal(hostname: string): boolean {
    return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname) || /^0x[0-9a-f]+$/i.test(hostname) || /^\d+$/.test(hostname);
}

function isBlockedIpv4(ip: string): boolean {
    const octets = ip.split(".").map((part) => Number(part));
    if (octets.length !== 4 || octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) return true;
    const [a, b] = octets as [number, number, number, number];
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
}

function isBlockedIpv6(ip: string): boolean {
    if (ip === "::" || ip === "::1") return true;
    const first = ipv6FirstHextet(ip);
    if ((first & 0xffc0) === 0xfe80) return true;
    if ((first & 0xfe00) === 0xfc00) return true;
    if ((first & 0xff00) === 0xff00) return true;
    return false;
}

function ipv6FirstHextet(ip: string): number {
    const head = ip.split("::", 1)[0] ?? "";
    const first = head.split(":", 1)[0];
    if (!first) return 0;
    return Number.parseInt(first, 16) || 0;
}
