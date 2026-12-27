import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { createHmac } from "node:crypto";
import { JWTError, NyxError } from "../../src";
import { decodeBase64Url, encodeBase64Url } from "../../src/jwt/base64url";
import { Jwt } from "../../src/jwt/jwt";

const NOW = 1_767_225_600;
const SECRET = "0123456789abcdef0123456789abcdef";

beforeEach(() => {
	setSystemTime(new Date(NOW * 1000));
});

afterEach(() => {
	setSystemTime();
});

const encode = (value: unknown) => Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64url");

/** Signs with Node's crypto rather than the class under test, so headers and claims can be anything. */
function forge(header: unknown, claims: unknown, secret = SECRET) {
	const input = `${encode(header)}.${encode(claims)}`;
	return `${input}.${createHmac("sha256", secret).update(input).digest("base64url")}`;
}

const HEADER = { alg: "HS256", typ: "JWT" };
const jwt = new Jwt({ secret: SECRET });

/** Matches the `JWT_ERROR` thrown for a reason. */
const jwtError = (reason: string) => ({ name: "NyxError", code: "JWT_ERROR", cause: { name: "JWTError", message: expect.stringContaining(reason) } });

async function expectRejected(token: string, reason: string, expected = {}) {
	await expect(jwt.verify(token, expected)).rejects.toMatchObject(jwtError(reason));
}

function expectKeyRejected(create: () => Jwt, reason: string) {
	try {
		create();
	} catch (error) {
		expect(error).toBeInstanceOf(NyxError);
		expect(error).toHaveProperty("cause", expect.any(JWTError));
		expect(error).toMatchObject(jwtError(reason));
		return;
	}
	throw new Error("Expected the key to be rejected");
}

async function generateKeyPair(algorithm: "ES256" | "EdDSA") {
	const params = algorithm === "ES256" ? { name: "ECDSA", namedCurve: "P-256" } : { name: "Ed25519" };
	const keys = await crypto.subtle.generateKey(params, false, ["sign", "verify"]);
	if (!("privateKey" in keys)) throw new Error("Expected a key pair");
	return keys;
}

describe("base64url", () => {
	test("round-trips every byte without padding", () => {
		const bytes = Uint8Array.from({ length: 256 }, (_, index) => index);
		const encoded = encodeBase64Url(bytes);
		expect(encoded).toBe(Buffer.from(bytes).toString("base64url"));
		expect(decodeBase64Url(encoded)).toEqual(bytes);
	});

	test.each(["a", "ab==", "a b", "+/+/", "!!!!", "ab\n", "ZZ"])("rejects %j", (value) => {
		expect(decodeBase64Url(value)).toBeNull();
	});
});

describe("Jwt", () => {
	test("verifies the HS256 example of RFC 7515", async () => {
		setSystemTime(new Date(1_300_819_000_000));
		const secret = Buffer.from("AyM1SysPpbyDfgZld3umj1qzKObwVMkoqQ-EstJQLr_T-1qS0gZH75aKtMN3Yj0iPS4hcgUuTwjAzZr1Z9CAow", "base64url");
		const token =
			"eyJ0eXAiOiJKV1QiLA0KICJhbGciOiJIUzI1NiJ9.eyJpc3MiOiJqb2UiLA0KICJleHAiOjEzMDA4MTkzODAsDQogImh0dHA6Ly9leGFtcGxlLmNvbS9pc19yb290Ijp0cnVlfQ.dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
		expect(await new Jwt({ secret }).verify(token, { issuer: "joe" })).toMatchObject({ iss: "joe", exp: 1_300_819_380 });
	});

	test("signs what other implementations produce", async () => {
		const claims = { name: "Zoë 🌙", exp: NOW + 60 };
		const token = await jwt.sign(claims);
		expect(token).toBe(forge(HEADER, claims));
		expect(await jwt.verify(token)).toEqual(claims);
	});

	test.each(["ES256", "EdDSA"] as const)("signs and verifies with %s", async (algorithm) => {
		const keys = await generateKeyPair(algorithm);
		const other = await generateKeyPair(algorithm);
		const token = await new Jwt({ algorithm, ...keys }).sign({ exp: NOW + 60 });

		expect(await new Jwt({ algorithm, ...keys }).verify(token)).toEqual({ exp: NOW + 60 });
		await expect(new Jwt({ algorithm, ...other }).verify(token)).rejects.toMatchObject(jwtError("wrong signature"));
	});

	test("rejects malformed tokens", async () => {
		const [header, claims, signature] = forge(HEADER, { exp: NOW + 60 }).split(".");
		for (const token of ["", "a", "a.b", "..", `${header}.${claims}.`, `${header}.${claims}.${signature}.`, `${header}.${claims}.${signature}=`]) {
			await expectRejected(token, "malformed");
		}
		await expectRejected(forge("not json", { exp: NOW + 60 }), "malformed");
		await expectRejected(forge(HEADER, "not json"), "malformed");
		await expectRejected(forge(HEADER, [1]), "malformed");
	});

	test("rejects tampered claims and other secrets", async () => {
		const [header, , signature] = forge(HEADER, { exp: NOW + 60 }).split(".");
		await expectRejected(`${header}.${encode({ exp: NOW + 9999 })}.${signature}`, "wrong signature");
		await expectRejected(forge(HEADER, { exp: NOW + 60 }, "another secret"), "wrong signature");
		await expectRejected(`${header}.${encode({ exp: NOW + 60 })}.AAAA`, "wrong signature");
	});

	test("never lets the token choose the algorithm", async () => {
		await expectRejected(`${encode({ alg: "none" })}.${encode({ exp: NOW + 60 })}.AAAA`, "unexpected algorithm");
		await expectRejected(forge({ typ: "JWT" }, { exp: NOW + 60 }), "unexpected algorithm");

		// HMAC keyed with the public key, which is not a secret
		const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
		const publicKey = Buffer.from(await crypto.subtle.exportKey("spki", keys.publicKey)).toString("base64");
		await expect(new Jwt({ algorithm: "ES256", ...keys }).verify(forge(HEADER, { exp: NOW + 60 }, publicKey))).rejects.toMatchObject(
			jwtError("unexpected algorithm")
		);
	});

	test("rejects critical headers", async () => {
		await expectRejected(forge({ ...HEADER, crit: ["b64"], b64: false }, { exp: NOW + 60 }), "unsupported critical header");
	});

	test("checks the dates", async () => {
		await expectRejected(forge(HEADER, {}), "missing or invalid expiration");
		await expectRejected(forge(HEADER, { exp: `${NOW + 60}` }), "missing or invalid expiration");
		await expectRejected(forge(HEADER, { exp: NOW }), "expired");
		await expectRejected(forge(HEADER, { exp: NOW + 60, nbf: NOW + 1 }), "not valid yet");
		expect(await jwt.verify(forge(HEADER, { exp: NOW + 1, nbf: NOW }))).toEqual({ exp: NOW + 1, nbf: NOW });
	});

	test("checks the issuer and audience when expected", async () => {
		const token = forge(HEADER, { exp: NOW + 60, iss: "a", aud: ["b", "c"] });
		expect(await jwt.verify(token, { issuer: "a", audience: "c" })).toMatchObject({ iss: "a" });
		await expectRejected(token, "unexpected issuer", { issuer: "b" });
		await expectRejected(token, "unexpected audience", { audience: "a" });
		await expectRejected(forge(HEADER, { exp: NOW + 60 }), "unexpected audience", { audience: "a" });
	});

	test("rejects unsuitable keys", async () => {
		expectKeyRejected(() => new Jwt({ secret: "short" }), "at least 32 bytes");

		const es256 = await generateKeyPair("ES256");
		const p384 = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-384" }, false, ["sign", "verify"]);
		expectKeyRejected(() => new Jwt({ algorithm: "EdDSA", ...es256 }), "privateKey must be a private EdDSA key");
		expectKeyRejected(() => new Jwt({ algorithm: "ES256", ...p384 }), "privateKey must be a private ES256 key");
		expectKeyRejected(() => new Jwt({ algorithm: "ES256", privateKey: es256.privateKey, publicKey: es256.privateKey }), "publicKey must be a public");
	});
});
