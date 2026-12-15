/** Why a media request failed, in words a visitor can act on. */
export function describeMediaError(err: unknown, what: 'microphone' | 'camera'): string {
	const name = err instanceof DOMException || err instanceof Error ? err.name : '';
	switch (name) {
		case 'NotAllowedError':
		case 'SecurityError':
			return `The browser did not give this page the ${what}. Allow it in the address bar and try again.`;
		case 'NotFoundError':
		case 'OverconstrainedError':
			return `No ${what} was found on this device.`;
		case 'NotReadableError':
		case 'AbortError':
			return `The ${what} is busy. Another app may be using it.`;
		default:
			return `The ${what} could not start.`;
	}
}
