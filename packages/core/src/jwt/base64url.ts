export function encodeBase64Url(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Decodes unpadded base64url. Returns `null` if the value is not exactly what {@link encodeBase64Url} produces. */
export function decodeBase64Url(value: string): Uint8Array<ArrayBuffer> | null {
	let binary: string;
	try {
		binary = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
	} catch {
		return null;
	}
	const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
	// `atob` also accepts whitespace, padding, the base64 alphabet and stray trailing bits
	return encodeBase64Url(bytes) === value ? bytes : null;
}
