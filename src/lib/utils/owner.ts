/**
 * Who owns this site.
 *
 * The owner is named by an immutable numeric account id, never by a user name.
 * A Discord or GitHub user name can be changed, released and claimed by
 * someone else, so it proves nothing about who is signing in. This used to
 * grant owner/admin to any account called `davis9001` (or matching the
 * configured owner username); that is gone. Ported from the Arizona fork
 * (`2ddf6bb`, `isDiscordSnowflake` / `DISCORD_OWNER_ID`).
 *
 *  - GitHub: GITHUB_OWNER_ID (env) or the `github_owner_id` KV key written by
 *    /api/setup, which resolves the name to the numeric id once, at setup.
 *  - Discord: DISCORD_OWNER_ID (wrangler [vars]), the owner's Discord account
 *    id (a snowflake).
 *
 * Anything that is not ASCII digits is ignored, so a mis-set value fails
 * closed (nobody is elevated) instead of turning into a name match.
 */

export interface OwnerIdentity {
	/** Numeric GitHub account id of the owner, or null. */
	ownerId: string | null;
	/** Display only. Never used to decide ownership. */
	ownerUsername: string | null;
}

/**
 * A numeric account id: ASCII digits only, at most 20 (a 64-bit integer).
 * A Discord snowflake and a GitHub user id both have this shape. A user name
 * or an email never does.
 */
export function isNumericAccountId(value: unknown): value is string {
	return typeof value === 'string' && /^[0-9]{1,20}$/.test(value);
}

/** Alias with the Arizona fork's name, for Discord ids. */
export const isDiscordSnowflake = isNumericAccountId;

/**
 * True only when both ids are well-formed numeric ids and are exactly equal.
 * Numbers are accepted for the candidate (GitHub returns `id` as a number).
 */
export function matchesOwnerAccountId(
	candidateId: string | number | null | undefined,
	ownerId: string | null | undefined
): boolean {
	if (!isNumericAccountId(ownerId)) return false;
	let candidate: string | null = null;
	if (typeof candidateId === 'number') {
		if (!Number.isSafeInteger(candidateId) || candidateId < 0) return false;
		candidate = String(candidateId);
	} else if (typeof candidateId === 'string') {
		candidate = candidateId;
	}
	return isNumericAccountId(candidate) && candidate === ownerId;
}

/** The configured Discord owner id, or null when unset or malformed. */
export function getDiscordOwnerId(platform: App.Platform | undefined): string | null {
	const raw = platform?.env?.DISCORD_OWNER_ID;
	return isNumericAccountId(raw) ? raw : null;
}

/** Is this Discord account (by its id from /users/@me) the site owner? */
export function isDiscordOwnerAccount(
	platform: App.Platform | undefined,
	discordUserId: string | number | null | undefined
): boolean {
	return matchesOwnerAccountId(discordUserId, getDiscordOwnerId(platform));
}

export async function getOwnerIdentity(platform: App.Platform | undefined): Promise<OwnerIdentity> {
	let ownerId: string | null = platform?.env?.GITHUB_OWNER_ID ?? null;
	let ownerUsername: string | null = platform?.env?.GITHUB_OWNER_USERNAME ?? null;

	// A non-numeric GITHUB_OWNER_ID used to be treated as a user name and
	// matched by name. It is now simply not an owner id.
	if (!isNumericAccountId(ownerId)) {
		ownerId = null;
	}

	if ((!ownerId || !ownerUsername) && platform?.env?.KV) {
		try {
			if (!ownerId) {
				const stored = await platform.env.KV.get('github_owner_id');
				ownerId = isNumericAccountId(stored) ? stored : null;
			}
			if (!ownerUsername) {
				ownerUsername = await platform.env.KV.get('github_owner_username');
			}
		} catch (err) {
			console.error('Failed to fetch owner identity from KV:', err);
		}
	}

	return {
		ownerId,
		ownerUsername
	};
}
