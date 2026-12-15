import { describe, it, expect } from 'vitest';
import { describeMediaError } from './mediaErrors';

const named = (name: string) => new DOMException('x', name);

describe('describeMediaError', () => {
	it('says what to do when permission is refused', () => {
		for (const n of ['NotAllowedError', 'SecurityError'])
			expect(describeMediaError(named(n), 'camera')).toMatch(/Allow it in the address bar/);
	});

	it('says when there is no device', () => {
		for (const n of ['NotFoundError', 'OverconstrainedError'])
			expect(describeMediaError(named(n), 'microphone')).toBe(
				'No microphone was found on this device.'
			);
	});

	it('says when the device is busy', () => {
		for (const n of ['NotReadableError', 'AbortError'])
			expect(describeMediaError(named(n), 'camera')).toMatch(/busy/);
	});

	it('falls back for anything else, including non-errors', () => {
		expect(describeMediaError(named('Weird'), 'camera')).toBe('The camera could not start.');
		expect(describeMediaError(new Error('boom'), 'microphone')).toBe(
			'The microphone could not start.'
		);
		expect(describeMediaError('nope', 'microphone')).toBe('The microphone could not start.');
	});
});
