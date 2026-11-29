/**
 * Owner/admin is granted by immutable numeric account id, never by user name.
 * Property tests for src/lib/utils/owner.ts and the session store.
 *
 * Every id here is synthetic. OWNER_ID is not anyone's real account.
 */
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
	getDiscordOwnerId,
	getOwnerIdentity,
	isDiscordOwnerAccount,
	isNumericAccountId,
	matchesOwnerAccountId
} from '../../src/lib/utils/owner';
import { getAuthSession } from '../../src/lib/utils/db';

const OWNER_ID = '100000000000000001';
const RESERVED_NAME = 'davis9001';

const platformWith = (env: Record<string, unknown>) => ({ env }) as unknown as App.Platform;
const ownerPlatform = platformWith({ DISCORD_OWNER_ID: OWNER_ID });

const snowflake = fc.stringMatching(/^[1-9][0-9]{16,19}$/);

/** Case, whitespace, zero-width and look-alike variants of the reserved name. */
const nameVariant = fc
	.tuple(
		fc.array(fc.boolean(), { minLength: RESERVED_NAME.length, maxLength: RESERVED_NAME.length }),
		fc.constantFrom('', ' ', '\t', '​', ' ', '\n'),
		fc.constantFrom('', ' ', '​', '﻿'),
		fc.constantFrom(
			RESERVED_NAME,
			'davіs9001', // Cyrillic i
			'dаvis9001', // Cyrillic a
			'davis９００１', // full-width digits
			'davis9001'.normalize('NFD')
		)
	)
	.map(([upper, pre, post, base]) => {
		const cased = [...base].map((c, i) => (upper[i] ? c.toUpperCase() : c)).join('');
		return pre + cased + post;
	});

describe('owner by numeric id: Discord', () => {
	it('a reserved-name username with a non-allowlisted id is never the owner', () => {
		fc.assert(
			fc.property(nameVariant, snowflake, (username, id) => {
				fc.pre(id !== OWNER_ID);
				// The username is not even an input: only the id decides.
				void username;
				expect(isDiscordOwnerAccount(ownerPlatform, id)).toBe(false);
			})
		);
	});

	it('with no DISCORD_OWNER_ID configured, nobody is the owner, whatever the name', () => {
		fc.assert(
			fc.property(nameVariant, snowflake, (_username, id) => {
				expect(isDiscordOwnerAccount(platformWith({}), id)).toBe(false);
			})
		);
	});

	it('the allowlisted id is the owner', () => {
		expect(isDiscordOwnerAccount(ownerPlatform, OWNER_ID)).toBe(true);
	});

	it('near-miss ids are not the owner', () => {
		const nearMiss = fc.oneof(
			fc.constant(` ${OWNER_ID}`),
			fc.constant(`${OWNER_ID} `),
			fc.constant(`0${OWNER_ID}`),
			fc.constant(OWNER_ID.slice(0, -1)),
			fc.constant(`${OWNER_ID}0`),
			fc.constant(`${OWNER_ID}​`),
			fc.constant(OWNER_ID.replace(/1/g, '１')),
			fc.constant(`discord_${OWNER_ID}`),
			fc.constant(Number(OWNER_ID)), // loses precision past 2^53
			snowflake.filter((s) => s !== OWNER_ID)
		);
		fc.assert(
			fc.property(nearMiss, (candidate) => {
				expect(isDiscordOwnerAccount(ownerPlatform, candidate as string)).toBe(false);
			})
		);
	});

	it('a malformed DISCORD_OWNER_ID (a user name, padded, empty) elevates nobody', () => {
		fc.assert(
			fc.property(
				fc.oneof(nameVariant, fc.constant(''), fc.constant(` ${OWNER_ID}`), fc.string()),
				(configured) => {
					fc.pre(!isNumericAccountId(configured));
					const p = platformWith({ DISCORD_OWNER_ID: configured });
					expect(getDiscordOwnerId(p)).toBeNull();
					expect(isDiscordOwnerAccount(p, configured)).toBe(false);
				}
			)
		);
	});
});

describe('owner by numeric id: GitHub', () => {
	it('matchesOwnerAccountId is exact equality over well-formed ids', () => {
		fc.assert(
			fc.property(snowflake, snowflake, (a, b) => {
				expect(matchesOwnerAccountId(a, b)).toBe(a === b);
			})
		);
	});

	it('a numeric GitHub id (number) matches its string form only', () => {
		fc.assert(
			fc.property(fc.integer({ min: 1, max: 2 ** 40 }), (n) => {
				expect(matchesOwnerAccountId(n, String(n))).toBe(true);
				expect(matchesOwnerAccountId(n + 1, String(n))).toBe(false);
			})
		);
	});

	it('a non-numeric GITHUB_OWNER_ID or KV id is dropped, never used as a name', async () => {
		await fc.assert(
			fc.asyncProperty(nameVariant, async (name) => {
				const kv = {
					get: async (k: string) =>
						k === 'github_owner_id' ? name : k === 'github_owner_username' ? name : null
				};
				const identity = await getOwnerIdentity(platformWith({ GITHUB_OWNER_ID: name, KV: kv }));
				expect(identity.ownerId).toBeNull();
				expect(matchesOwnerAccountId(name, identity.ownerId)).toBe(false);
			})
		);
	});
});

describe('existing sessions are not elevated retroactively', () => {
	it('a stored non-admin session comes back exactly as stored, whatever its login', async () => {
		await fc.assert(
			fc.asyncProperty(nameVariant, async (login) => {
				const stored = { id: 'discord_1', login, isOwner: false, isAdmin: false };
				const db = {
					prepare: () => ({
						bind: () => ({ first: async () => ({ data: JSON.stringify(stored) }) })
					})
				} as unknown as Parameters<typeof getAuthSession>[0];
				const session = await getAuthSession(db, 'sid');
				expect(session?.isOwner).toBe(false);
				expect(session?.isAdmin).toBe(false);
			})
		);
	});
});
