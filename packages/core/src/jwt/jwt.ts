import { decodeBase64Url, encodeBase64Url } from "./base64url";
import { jwtError } from "./error";

/**
 * The key JWTs are signed and verified with.
 *
 * - `HS256`: one secret of at least 32 bytes, for when the same app signs and
 *   verifies. Generate it randomly, e.g. with `openssl rand -base64 32`.
 * - `ES256` / `EdDSA`: a P-256 or Ed25519 key pair, for when other services
 *   verify tokens with the public key only.
 */
export type JwtKey =
	{ algorithm?: "HS256"; secret: string | Uint8Array } | { algorithm: "ES256" | "EdDSA"; privateKey: CryptoKey; publicKey: CryptoKey };

export interface JwtClaims {
	[claim: string]: unknown;
	/** When the token expires, in seconds since the epoch. */
	exp: number;
}

/** What the claims of a verified token must match, for those that are set. */
export interface JwtExpectations {
	issuer?: string | undefined;
	audience?: string | undefined;
}

const MIN_SECRET_BYTES = 32;

const ALGORITHMS = {
	HS256: { name: "HMAC", hash: "SHA-256" },
	ES256: { name: "ECDSA", hash: "SHA-256", namedCurve: "P-256" },
	EdDSA: { name: "Ed25519" },
} as const;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

/**
 * Signs and verifies JWTs (RFC 7519, in the JWS compact serialization) with
 * the Web Crypto API.
 *
 * The checks follow those of [jose](https://github.com/panva/jose), for a
 * single key whose algorithm is fixed: a token can never choose how it is
 * verified.
 */
export class Jwt {
	private readonly algorithm: keyof typeof ALGORITHMS;
	private readonly loadKeys: () => Promise<{ sign: CryptoKey; verify: CryptoKey }>;

	/** @throws {NyxError} With the code `JWT_ERROR` if the secret is too short, or the keys don't fit the algorithm. */
	constructor(key: JwtKey) {
		if ("secret" in key) {
			this.algorithm = "HS256";
			// Copied, so that changing the caller's array later has no effect
			const secret = typeof key.secret === "string" ? encoder.encode(key.secret) : new Uint8Array(key.secret);
			if (secret.byteLength < MIN_SECRET_BYTES) {
				throw jwtError(`the HS256 secret must be at least ${MIN_SECRET_BYTES} bytes`);
			}
			let imported: Promise<CryptoKey> | undefined;
			this.loadKeys = async () => {
				imported ??= crypto.subtle.importKey("raw", secret, ALGORITHMS.HS256, false, ["sign", "verify"]);
				const cryptoKey = await imported;
				return { sign: cryptoKey, verify: cryptoKey };
			};
			return;
		}

		this.algorithm = key.algorithm;
		assertKey(key.algorithm, key.privateKey, "private", "sign");
		assertKey(key.algorithm, key.publicKey, "public", "verify");
		const keys = { sign: key.privateKey, verify: key.publicKey };
		this.loadKeys = () => Promise.resolve(keys);
	}

	async sign(claims: JwtClaims): Promise<string> {
		const input = `${encodeJson({ alg: this.algorithm, typ: "JWT" })}.${encodeJson(claims)}`;
		const keys = await this.loadKeys();
		const signature = await crypto.subtle.sign(ALGORITHMS[this.algorithm], keys.sign, encoder.encode(input));
		return `${input}.${encodeBase64Url(new Uint8Array(signature))}`;
	}

	/**
	 * Verifies the signature of a token, then its claims.
	 *
	 * @throws {NyxError} With the code `JWT_ERROR` if the token is invalid.
	 */
	async verify(token: string, expected: JwtExpectations = {}): Promise<JwtClaims> {
		const [encodedHeader, encodedClaims, encodedSignature, ...rest] = token.split(".");
		if (!encodedHeader || !encodedClaims || !encodedSignature || rest.length > 0) throw jwtError("malformed");

		const header = decodeJson(encodedHeader);
		const signature = decodeBase64Url(encodedSignature);
		if (!header || !signature) throw jwtError("malformed");
		if (header.alg !== this.algorithm) throw jwtError("unexpected algorithm");
		// Lists extensions that must be understood to accept the token, and none are
		if (Object.hasOwn(header, "crit")) throw jwtError("unsupported critical header");

		const keys = await this.loadKeys();
		const input = encoder.encode(`${encodedHeader}.${encodedClaims}`);
		// Some runtimes throw instead of returning `false`, e.g. for a signature of the wrong length
		const verified = await crypto.subtle.verify(ALGORITHMS[this.algorithm], keys.verify, signature, input).catch(() => false);
		if (!verified) throw jwtError("wrong signature");

		const claims = decodeJson(encodedClaims);
		if (!claims) throw jwtError("malformed");
		return checkClaims(claims, expected);
	}
}

function assertKey(algorithm: "ES256" | "EdDSA", key: CryptoKey, type: "private" | "public", usage: "sign" | "verify"): void {
	const { name } = ALGORITHMS[algorithm];
	const validCurve = algorithm !== "ES256" || ("namedCurve" in key.algorithm && key.algorithm.namedCurve === ALGORITHMS.ES256.namedCurve);
	if (key.type !== type || key.algorithm.name !== name || !validCurve || !key.usages.includes(usage)) {
		throw jwtError(`${type}Key must be a ${type} ${algorithm} key with the "${usage}" usage`);
	}
}

function checkClaims(claims: Record<string, unknown>, expected: JwtExpectations): JwtClaims {
	const now = Math.floor(Date.now() / 1000);
	const { exp, nbf, iss, aud } = claims;

	if (typeof exp !== "number") throw jwtError("missing or invalid expiration");
	if (exp <= now) throw jwtError("expired");
	if (nbf !== undefined && (typeof nbf !== "number" || nbf > now)) throw jwtError("not valid yet");
	if (expected.issuer !== undefined && iss !== expected.issuer) throw jwtError("unexpected issuer");
	if (expected.audience !== undefined && !(Array.isArray(aud) ? aud : [aud]).includes(expected.audience)) {
		throw jwtError("unexpected audience");
	}

	return { ...claims, exp };
}

function encodeJson(value: object): string {
	return encodeBase64Url(encoder.encode(JSON.stringify(value)));
}

function decodeJson(encoded: string): Record<string, unknown> | null {
	const bytes = decodeBase64Url(encoded);
	if (!bytes) return null;
	try {
		const value: unknown = JSON.parse(decoder.decode(bytes));
		return isRecord(value) ? value : null;
	} catch {
		return null;
	}
}

export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
