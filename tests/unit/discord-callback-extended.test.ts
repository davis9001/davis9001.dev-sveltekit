import { beforeEach, describe, expect, it, vi } from 'vitest';

// The OAuth callbacks now verify that the `state` they issued comes back in an
// HttpOnly cookie, so these tests hand back a matching pair. `get` stays
// key-aware: state lookups get the state, anything else gets the session value
// the individual test set up.
const TEST_OAUTH_STATE = 'test-oauth-state';
function makeOAuthCookies(sessionValue: unknown = null) {
	return {
		get: vi.fn((name: string) =>
			name.startsWith('oauth_state_') ? TEST_OAUTH_STATE : sessionValue
		),
		set: vi.fn(),
		delete: vi.fn()
	};
}


// The session payload now lives server-side (createAuthSession stores it in
// sessions.data) instead of in the cookie, so a test that used to decode the
// cookie reads it from here — captured from the sessions INSERT the login makes.
let __lastSessionPayload: any = null;

// A permissive D1 mock: selects miss, writes succeed. Enough for the auth
// callbacks to run their user upsert and create a server-side session, which
// login now requires (the cookie is an opaque id, not a self-contained token).
function makePermissiveDB() {
	return {
		prepare: (sql: string) => {
			let boundArgs: any[] = [];
			const stmt = {
				bind: (...args: any[]) => {
					boundArgs = args;
					return stmt;
				},
				first: async () => null,
				run: async () => {
					if (typeof sql === 'string' && sql.includes('INSERT INTO sessions') && boundArgs[3]) {
						try {
							__lastSessionPayload = JSON.parse(boundArgs[3]);
						} catch {
							/* leave as-is */
						}
					}
					return { success: true };
				},
				all: async () => ({ results: [] })
			};
			return stmt;
		}
	};
}

// Mock console to avoid noise
vi.spyOn(console, 'log').mockImplementation(() => {});
vi.spyOn(console, 'warn').mockImplementation(() => {});
vi.spyOn(console, 'error').mockImplementation(() => {});

describe('Discord Callback Server - Extended Coverage', () => {
	let mockFetch: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		vi.clearAllMocks();
		vi.resetModules();
		vi.stubGlobal('crypto', { randomUUID: () => 'test-uuid-123' });

		mockFetch = vi.fn();
		vi.stubGlobal('fetch', mockFetch);
	});

	describe('Error handling - no code', () => {
		it('should redirect to login with error when no code provided', async () => {
			const mockEvent = {
				url: new URL('http://localhost/api/auth/discord/callback'),
				cookies: makeOAuthCookies(null),
				platform: {}
			};

			const { GET } = await import('../../src/routes/api/auth/discord/callback/+server');

			try {
				await GET(mockEvent as any);
				expect.fail('Should have redirected');
			} catch (err: any) {
				expect(err.status).toBe(302);
				expect(err.location).toBe('/auth/login?error=no_code');
			}
		});
	});

	describe('OAuth configuration from KV', () => {
		it('should fetch Discord config from KV when env vars not set', async () => {
			const mockKV = {
				get: vi.fn().mockImplementation((key: string) => {
					if (key === 'auth_config:discord') {
						return JSON.stringify({
							clientId: 'kv-discord-id',
							clientSecret: 'kv-discord-secret'
						});
					}
					return null;
				})
			};

			mockFetch.mockResolvedValueOnce({
				ok: true,
				json: () =>
					Promise.resolve({
						access_token: 'test-token'
					})
			});
			mockFetch.mockResolvedValueOnce({
				ok: true,
				json: () =>
					Promise.resolve({
						id: '123456789',
						username: 'testuser',
						global_name: 'Test User',
						email: 'test@discord.com',
						avatar: 'abcdef'
					})
			});

			const mockEvent = {
				url: new URL('http://localhost/api/auth/discord/callback?code=test-code&state=test-oauth-state'),
				cookies: makeOAuthCookies(null),
				platform: {
					env: {
						DB: makePermissiveDB(),
						KV: mockKV
					}
				}
			};

			const { GET } = await import('../../src/routes/api/auth/discord/callback/+server');

			const response = await GET(mockEvent as any);
			expect(response.status).toBe(302);
			expect(mockKV.get).toHaveBeenCalledWith('auth_config:discord');
		});

		it('should handle KV.get error gracefully', async () => {
			const mockKV = {
				get: vi.fn().mockRejectedValue(new Error('KV Error'))
			};

			const mockEvent = {
				url: new URL('http://localhost/api/auth/discord/callback?code=test-code&state=test-oauth-state'),
				cookies: makeOAuthCookies(null),
				platform: {
					env: {
						DB: makePermissiveDB(),
						KV: mockKV
					}
				}
			};

			const { GET } = await import('../../src/routes/api/auth/discord/callback/+server');

			try {
				await GET(mockEvent as any);
				expect.fail('Should have redirected');
			} catch (err: any) {
				// Should redirect with not_configured since KV failed and no env vars
				expect(err.status).toBe(302);
				expect(err.location).toBe('/auth/login?error=not_configured');
			}
		});

		it('should redirect with not_configured when no OAuth config found', async () => {
			const mockEvent = {
				url: new URL('http://localhost/api/auth/discord/callback?code=test-code&state=test-oauth-state'),
				cookies: makeOAuthCookies(null),
				platform: {
					env: {
						DB: makePermissiveDB()
					}
				}
			};

			const { GET } = await import('../../src/routes/api/auth/discord/callback/+server');

			try {
				await GET(mockEvent as any);
				expect.fail('Should have redirected');
			} catch (err: any) {
				expect(err.status).toBe(302);
				expect(err.location).toBe('/auth/login?error=not_configured');
			}
		});
	});

	describe('Token exchange errors', () => {
		it('should redirect with error when token exchange fails', async () => {
			mockFetch.mockResolvedValueOnce({
				ok: false,
				status: 400,
				text: () => Promise.resolve('Invalid code')
			});

			const mockEvent = {
				url: new URL('http://localhost/api/auth/discord/callback?code=test-code&state=test-oauth-state'),
				cookies: makeOAuthCookies(null),
				platform: {
					env: {
						DB: makePermissiveDB(),
						DISCORD_CLIENT_ID: 'client-id',
						DISCORD_CLIENT_SECRET: 'client-secret'
					}
				}
			};

			const { GET } = await import('../../src/routes/api/auth/discord/callback/+server');

			try {
				await GET(mockEvent as any);
				expect.fail('Should have redirected');
			} catch (err: any) {
				expect(err.status).toBe(302);
				expect(err.location).toBe('/auth/login?error=token_exchange_failed');
			}
		});

		it('should redirect with error when no access token in response', async () => {
			mockFetch.mockResolvedValueOnce({
				ok: true,
				json: () => Promise.resolve({})
			});

			const mockEvent = {
				url: new URL('http://localhost/api/auth/discord/callback?code=test-code&state=test-oauth-state'),
				cookies: makeOAuthCookies(null),
				platform: {
					env: {
						DB: makePermissiveDB(),
						DISCORD_CLIENT_ID: 'client-id',
						DISCORD_CLIENT_SECRET: 'client-secret'
					}
				}
			};

			const { GET } = await import('../../src/routes/api/auth/discord/callback/+server');

			try {
				await GET(mockEvent as any);
				expect.fail('Should have redirected');
			} catch (err: any) {
				expect(err.status).toBe(302);
				expect(err.location).toBe('/auth/login?error=no_access_token');
			}
		});
	});

	describe('User info fetch errors', () => {
		it('should redirect with error when user fetch fails', async () => {
			mockFetch.mockResolvedValueOnce({
				ok: true,
				json: () => Promise.resolve({ access_token: 'test-token' })
			});
			mockFetch.mockResolvedValueOnce({
				ok: false,
				status: 401,
				text: () => Promise.resolve('Unauthorized')
			});

			const mockEvent = {
				url: new URL('http://localhost/api/auth/discord/callback?code=test-code&state=test-oauth-state'),
				cookies: makeOAuthCookies(null),
				platform: {
					env: {
						DB: makePermissiveDB(),
						DISCORD_CLIENT_ID: 'client-id',
						DISCORD_CLIENT_SECRET: 'client-secret'
					}
				}
			};

			const { GET } = await import('../../src/routes/api/auth/discord/callback/+server');

			try {
				await GET(mockEvent as any);
				expect.fail('Should have redirected');
			} catch (err: any) {
				expect(err.status).toBe(302);
				expect(err.location).toBe('/auth/login?error=user_fetch_failed');
			}
		});
	});

	describe('Avatar URL generation', () => {
		it('should use default avatar when user has no avatar', async () => {
			mockFetch.mockResolvedValueOnce({
				ok: true,
				json: () => Promise.resolve({ access_token: 'test-token' })
			});
			mockFetch.mockResolvedValueOnce({
				ok: true,
				json: () =>
					Promise.resolve({
						id: '123456789',
						username: 'testuser',
						global_name: 'Test User',
						email: 'test@discord.com',
						avatar: null,
						discriminator: '1234'
					})
			});

			const mockEvent = {
				url: new URL('http://localhost/api/auth/discord/callback?code=test-code&state=test-oauth-state'),
				cookies: makeOAuthCookies(null),
				platform: {
					env: {
						DB: makePermissiveDB(),
						DISCORD_CLIENT_ID: 'client-id',
						DISCORD_CLIENT_SECRET: 'client-secret'
					}
				}
			};

			const { GET } = await import('../../src/routes/api/auth/discord/callback/+server');

			const response = await GET(mockEvent as any);
			expect(response.status).toBe(302);
		});
	});

	describe('Owner ID fetching from KV', () => {
		it('should fetch owner ID from KV when env var not set', async () => {
			const mockKV = {
				get: vi.fn().mockImplementation((key: string) => {
					if (key === 'github_owner_id') {
						return 'owner-12345';
					}
					return null;
				})
			};

			mockFetch.mockResolvedValueOnce({
				ok: true,
				json: () => Promise.resolve({ access_token: 'test-token' })
			});
			mockFetch.mockResolvedValueOnce({
				ok: true,
				json: () =>
					Promise.resolve({
						id: '123456789',
						username: 'testuser',
						global_name: 'Test User',
						email: 'test@discord.com',
						avatar: 'abcdef'
					})
			});

			const mockEvent = {
				url: new URL('http://localhost/api/auth/discord/callback?code=test-code&state=test-oauth-state'),
				cookies: makeOAuthCookies(null),
				platform: {
					env: {
						DB: makePermissiveDB(),
						DISCORD_CLIENT_ID: 'client-id',
						DISCORD_CLIENT_SECRET: 'client-secret',
						KV: mockKV
					}
				}
			};

			const { GET } = await import('../../src/routes/api/auth/discord/callback/+server');

			const response = await GET(mockEvent as any);
			expect(response.status).toBe(302);
			expect(mockKV.get).toHaveBeenCalledWith('github_owner_id');
		});

		it('should handle KV.get error for owner ID gracefully', async () => {
			const mockKV = {
				get: vi.fn().mockImplementation((key: string) => {
					if (key === 'github_owner_id') {
						throw new Error('KV Error');
					}
					return null;
				})
			};

			mockFetch.mockResolvedValueOnce({
				ok: true,
				json: () => Promise.resolve({ access_token: 'test-token' })
			});
			mockFetch.mockResolvedValueOnce({
				ok: true,
				json: () =>
					Promise.resolve({
						id: '123456789',
						username: 'testuser',
						global_name: 'Test User',
						email: 'test@discord.com',
						avatar: 'abcdef'
					})
			});

			const mockEvent = {
				url: new URL('http://localhost/api/auth/discord/callback?code=test-code&state=test-oauth-state'),
				cookies: makeOAuthCookies(null),
				platform: {
					env: {
						DB: makePermissiveDB(),
						DISCORD_CLIENT_ID: 'client-id',
						DISCORD_CLIENT_SECRET: 'client-secret',
						KV: mockKV
					}
				}
			};

			const { GET } = await import('../../src/routes/api/auth/discord/callback/+server');

			// Should not throw, should continue
			const response = await GET(mockEvent as any);
			expect(response.status).toBe(302);
		});
	});

	describe('Linking mode with existing session', () => {
		it('should handle linking mode with invalid existing session', async () => {
			mockFetch.mockResolvedValueOnce({
				ok: true,
				json: () => Promise.resolve({ access_token: 'test-token' })
			});
			mockFetch.mockResolvedValueOnce({
				ok: true,
				json: () =>
					Promise.resolve({
						id: '123456789',
						username: 'testuser',
						global_name: 'Test User',
						email: 'test@discord.com',
						avatar: 'abcdef'
					})
			});

			const mockEvent = {
				url: new URL('http://localhost/api/auth/discord/callback?code=test-code&state=test-oauth-state'),
				cookies: makeOAuthCookies('invalid-base64!!!'),
				platform: {
					env: {
						DB: makePermissiveDB(),
						DISCORD_CLIENT_ID: 'client-id',
						DISCORD_CLIENT_SECRET: 'client-secret'
					}
				}
			};

			const { GET } = await import('../../src/routes/api/auth/discord/callback/+server');

			// Should not throw, treat as new login
			const response = await GET(mockEvent as any);
			expect(response.status).toBe(302);
		});

		it('should link Discord account to existing user', async () => {
			const existingSession = btoa(
				JSON.stringify({ id: 'existing-user-123', login: 'existinguser' })
			)
				.replace(/\+/g, '-')
				.replace(/\//g, '_')
				.replace(/=+$/, '');

			mockFetch.mockResolvedValueOnce({
				ok: true,
				json: () => Promise.resolve({ access_token: 'test-token' })
			});
			mockFetch.mockResolvedValueOnce({
				ok: true,
				json: () =>
					Promise.resolve({
						id: '123456789',
						username: 'testuser',
						global_name: 'Test User',
						email: 'test@discord.com',
						avatar: 'abcdef'
					})
			});

			const mockDB = {
				prepare: vi.fn().mockImplementation((sql: string) => {
					// Linking mode identifies the current user by resolving their
					// server-side session, not by decoding the cookie.
					if (sql.includes('SELECT data FROM sessions')) {
						return {
							bind: vi.fn().mockReturnValue({
								first: vi.fn().mockResolvedValue({
									data: JSON.stringify({ id: 'existing-user-123', login: 'existinguser' })
								})
							})
						};
					}
					if (sql.includes('oauth_accounts WHERE provider = ?')) {
						return {
							bind: vi.fn().mockReturnValue({
								first: vi.fn().mockResolvedValue(null)
							})
						};
					}
					if (sql.includes('INSERT INTO oauth_accounts')) {
						return {
							bind: vi.fn().mockReturnValue({
								run: vi.fn().mockResolvedValue({ success: true })
							})
						};
					}
					return { bind: vi.fn().mockReturnValue({ first: vi.fn(), run: vi.fn() }) };
				})
			};

			const mockEvent = {
				url: new URL('http://localhost/api/auth/discord/callback?code=test-code&state=test-oauth-state'),
				cookies: makeOAuthCookies(existingSession),
				platform: {
					env: {
						DISCORD_CLIENT_ID: 'client-id',
						DISCORD_CLIENT_SECRET: 'client-secret',
						DB: mockDB
					}
				}
			};

			const { GET } = await import('../../src/routes/api/auth/discord/callback/+server');

			const response = await GET(mockEvent as any);
			expect(response.status).toBe(302);
			expect(response.headers.get('Location')).toContain('/profile?linked=discord');
		});
	});

	describe('Session cookie handling', () => {
		it('should set Secure flag on HTTPS', async () => {
			mockFetch.mockResolvedValueOnce({
				ok: true,
				json: () => Promise.resolve({ access_token: 'test-token' })
			});
			mockFetch.mockResolvedValueOnce({
				ok: true,
				json: () =>
					Promise.resolve({
						id: '123456789',
						username: 'testuser',
						global_name: 'Test User',
						email: 'test@discord.com',
						avatar: 'abcdef'
					})
			});

			const mockEvent = {
				url: new URL('https://example.com/api/auth/discord/callback?code=test-code&state=test-oauth-state'),
				cookies: makeOAuthCookies(null),
				platform: {
					env: {
						DB: makePermissiveDB(),
						DISCORD_CLIENT_ID: 'client-id',
						DISCORD_CLIENT_SECRET: 'client-secret'
					}
				}
			};

			const { GET } = await import('../../src/routes/api/auth/discord/callback/+server');

			const response = await GET(mockEvent as any);
			const cookie = response.headers.get('Set-Cookie');
			expect(cookie).toContain('Secure');
		});
	});

	describe('Existing user update', () => {
		it('should update existing Discord user in database', async () => {
			mockFetch.mockResolvedValueOnce({
				ok: true,
				json: () => Promise.resolve({ access_token: 'test-token' })
			});
			mockFetch.mockResolvedValueOnce({
				ok: true,
				json: () =>
					Promise.resolve({
						id: '123456789',
						username: 'testuser',
						global_name: 'Updated Name',
						email: 'test@discord.com',
						avatar: 'abcdef'
					})
			});

			const mockDB = {
				prepare: vi.fn().mockImplementation((sql: string) => {
					if (sql.includes('SELECT user_id FROM oauth_accounts WHERE provider')) {
						return {
							bind: vi.fn().mockReturnValue({
								first: vi.fn().mockResolvedValue(null)
							})
						};
					}
					if (sql.includes('SELECT id, is_admin FROM users')) {
						return {
							bind: vi.fn().mockReturnValue({
								first: vi.fn().mockResolvedValue({ id: 'discord_123456789', is_admin: 1 })
							})
						};
					}
					if (sql.includes('UPDATE users')) {
						return {
							bind: vi.fn().mockReturnValue({
								run: vi.fn().mockResolvedValue({ success: true })
							})
						};
					}
					if (sql.includes('SELECT id FROM oauth_accounts WHERE user_id')) {
						return {
							bind: vi.fn().mockReturnValue({
								first: vi.fn().mockResolvedValue({ id: 'oauth-123' })
							})
						};
					}
					return { bind: vi.fn().mockReturnValue({ first: vi.fn(), run: vi.fn() }) };
				})
			};

			const mockEvent = {
				url: new URL('http://localhost/api/auth/discord/callback?code=test-code&state=test-oauth-state'),
				cookies: makeOAuthCookies(null),
				platform: {
					env: {
						DISCORD_CLIENT_ID: 'client-id',
						DISCORD_CLIENT_SECRET: 'client-secret',
						DB: mockDB
					}
				}
			};

			const { GET } = await import('../../src/routes/api/auth/discord/callback/+server');

			const response = await GET(mockEvent as any);
			expect(response.status).toBe(302);
		});
	});

	describe('Login as linked user', () => {
		it('should login as linked user when Discord account is linked', async () => {
			mockFetch.mockResolvedValueOnce({
				ok: true,
				json: () => Promise.resolve({ access_token: 'test-token' })
			});
			mockFetch.mockResolvedValueOnce({
				ok: true,
				json: () =>
					Promise.resolve({
						id: '123456789',
						username: 'testuser',
						global_name: 'Test User',
						email: 'test@discord.com',
						avatar: 'abcdef'
					})
			});

			const mockDB = {
				prepare: vi.fn().mockImplementation((sql: string) => {
					if (sql.includes('oauth_accounts WHERE provider = ? AND provider_account_id')) {
						return {
							bind: vi.fn().mockReturnValue({
								first: vi.fn().mockResolvedValue({ user_id: 'linked-user-456' })
							})
						};
					}
					if (sql.includes('SELECT * FROM users WHERE id')) {
						return {
							bind: vi.fn().mockReturnValue({
								first: vi.fn().mockResolvedValue({
									id: 'linked-user-456',
									email: 'linked@test.com',
									name: 'Linked User',
									github_login: 'linkeduser',
									github_avatar_url: 'https://avatars.githubusercontent.com/u/456',
									is_admin: 0
								})
							})
						};
					}
					if (sql.includes('oauth_accounts WHERE user_id = ? AND provider = ?')) {
						return {
							bind: vi.fn().mockReturnValue({
								first: vi.fn().mockResolvedValue(null) // No GitHub link
							})
						};
					}
					return { bind: vi.fn().mockReturnValue({ first: vi.fn(), run: vi.fn() }) };
				})
			};

			const mockEvent = {
				url: new URL('http://localhost/api/auth/discord/callback?code=test-code&state=test-oauth-state'),
				cookies: makeOAuthCookies(null),
				platform: {
					env: {
						DISCORD_CLIENT_ID: 'client-id',
						DISCORD_CLIENT_SECRET: 'client-secret',
						DB: mockDB
					}
				}
			};

			const { GET } = await import('../../src/routes/api/auth/discord/callback/+server');

			const response = await GET(mockEvent as any);
			expect(response.status).toBe(302);
			expect(response.headers.get('Location')).toContain('/');
		});

		it('should check GitHub link for owner status', async () => {
			mockFetch.mockResolvedValueOnce({
				ok: true,
				json: () => Promise.resolve({ access_token: 'test-token' })
			});
			mockFetch.mockResolvedValueOnce({
				ok: true,
				json: () =>
					Promise.resolve({
						id: '123456789',
						username: 'testuser',
						global_name: 'Test User',
						email: 'test@discord.com',
						avatar: 'abcdef'
					})
			});

			const mockDB = {
				prepare: vi.fn().mockImplementation((sql: string) => {
					if (sql.includes('oauth_accounts WHERE provider = ? AND provider_account_id')) {
						return {
							bind: vi.fn().mockReturnValue({
								first: vi.fn().mockResolvedValue({ user_id: 'linked-user-456' })
							})
						};
					}
					if (sql.includes('SELECT * FROM users WHERE id')) {
						return {
							bind: vi.fn().mockReturnValue({
								first: vi.fn().mockResolvedValue({
									id: 'linked-user-456',
									email: 'linked@test.com',
									name: 'Linked User',
									github_login: 'owneruser',
									github_avatar_url: 'https://avatars.githubusercontent.com/u/456',
									is_admin: 0
								})
							})
						};
					}
					if (sql.includes('oauth_accounts WHERE user_id = ? AND provider = ?')) {
						return {
							bind: vi.fn().mockReturnValue({
								first: vi.fn().mockResolvedValue({ provider_account_id: 'github-owner-123' })
							})
						};
					}
					return { bind: vi.fn().mockReturnValue({ first: vi.fn(), run: vi.fn() }) };
				})
			};

			const mockKV = {
				get: vi.fn().mockImplementation((key: string) => {
					if (key === 'github_owner_id') {
						return 'github-owner-123';
					}
					return null;
				})
			};

			const mockEvent = {
				url: new URL('http://localhost/api/auth/discord/callback?code=test-code&state=test-oauth-state'),
				cookies: makeOAuthCookies(null),
				platform: {
					env: {
						DISCORD_CLIENT_ID: 'client-id',
						DISCORD_CLIENT_SECRET: 'client-secret',
						DB: mockDB,
						KV: mockKV
					}
				}
			};

			const { GET } = await import('../../src/routes/api/auth/discord/callback/+server');

			const response = await GET(mockEvent as any);
			expect(response.status).toBe(302);
		});
	});

	describe('New Discord user creation', () => {
		it('should create new user when Discord account not linked', async () => {
			mockFetch.mockResolvedValueOnce({
				ok: true,
				json: () => Promise.resolve({ access_token: 'test-token' })
			});
			mockFetch.mockResolvedValueOnce({
				ok: true,
				json: () =>
					Promise.resolve({
						id: '987654321',
						username: 'newuser',
						global_name: 'New User',
						email: null, // No email - should use fallback
						avatar: null
					})
			});

			const mockDB = {
				prepare: vi.fn().mockImplementation((sql: string) => {
					if (sql.includes('oauth_accounts WHERE provider = ? AND provider_account_id')) {
						return {
							bind: vi.fn().mockReturnValue({
								first: vi.fn().mockResolvedValue(null) // Not linked
							})
						};
					}
					if (sql.includes('SELECT id, is_admin FROM users WHERE id')) {
						return {
							bind: vi.fn().mockReturnValue({
								first: vi.fn().mockResolvedValue(null) // No existing user
							})
						};
					}
					if (sql.includes('INSERT INTO users')) {
						return {
							bind: vi.fn().mockReturnValue({
								run: vi.fn().mockResolvedValue({ success: true })
							})
						};
					}
					if (sql.includes('INSERT INTO oauth_accounts')) {
						return {
							bind: vi.fn().mockReturnValue({
								run: vi.fn().mockResolvedValue({ success: true })
							})
						};
					}
					return { bind: vi.fn().mockReturnValue({ first: vi.fn(), run: vi.fn() }) };
				})
			};

			const mockEvent = {
				url: new URL('http://localhost/api/auth/discord/callback?code=test-code&state=test-oauth-state'),
				cookies: makeOAuthCookies(null),
				platform: {
					env: {
						DISCORD_CLIENT_ID: 'client-id',
						DISCORD_CLIENT_SECRET: 'client-secret',
						DB: mockDB
					}
				}
			};

			const { GET } = await import('../../src/routes/api/auth/discord/callback/+server');

			const response = await GET(mockEvent as any);
			expect(response.status).toBe(302);
		});

		it('does NOT promote a Discord account whose username matches the configured owner username', async () => {
			mockFetch.mockResolvedValueOnce({
				ok: true,
				json: () => Promise.resolve({ access_token: 'test-token' })
			});
			mockFetch.mockResolvedValueOnce({
				ok: true,
				json: () =>
					Promise.resolve({
						id: '987654321',
						username: 'davis9001',
						global_name: 'Davis',
						email: 'davis@discord.com',
						avatar: null
					})
			});

			const mockDB = {
				prepare: vi.fn().mockImplementation((sql: string) => {
					if (sql.includes('oauth_accounts WHERE provider = ? AND provider_account_id')) {
						return {
							bind: vi.fn().mockReturnValue({
								first: vi.fn().mockResolvedValue(null)
							})
						};
					}
					if (sql.includes('SELECT id, is_admin FROM users WHERE id')) {
						return {
							bind: vi.fn().mockReturnValue({
								first: vi.fn().mockResolvedValue(null)
							})
						};
					}
					if (sql.includes('INSERT INTO sessions')) {
						return {
							bind: (...args: any[]) => ({
								run: async () => {
									try {
										__lastSessionPayload = JSON.parse(args[3]);
									} catch {
										/* leave as-is */
									}
									return { success: true };
								}
							})
						};
					}
					if (sql.includes('INSERT INTO users') || sql.includes('INSERT INTO oauth_accounts')) {
						return {
							bind: vi.fn().mockReturnValue({
								run: vi.fn().mockResolvedValue({ success: true })
							})
						};
					}
					return { bind: vi.fn().mockReturnValue({ first: vi.fn(), run: vi.fn() }) };
				})
			};

			const mockKV = {
				get: vi.fn().mockImplementation((key: string) => {
					if (key === 'github_owner_username') {
						return 'davis9001';
					}
					return null;
				})
			};

			const mockEvent = {
				url: new URL('http://localhost/api/auth/discord/callback?code=test-code&state=test-oauth-state'),
				cookies: makeOAuthCookies(null),
				platform: {
					env: {
						DISCORD_CLIENT_ID: 'client-id',
						DISCORD_CLIENT_SECRET: 'client-secret',
						DB: mockDB,
						KV: mockKV
					}
				}
			};

			const { GET } = await import('../../src/routes/api/auth/discord/callback/+server');

			const response = await GET(mockEvent as any);

			expect(response.status).toBe(302);
			expect(response.headers.get('Location')).toBe('http://localhost/');
			// Payload is stored server-side now, captured from the sessions INSERT.
			const session = __lastSessionPayload;
			expect(session.isOwner).toBe(false);
			expect(session.isAdmin).toBe(false);
		});
	});

	describe('Database error handling', () => {
		it('does not issue a session when the database is unavailable', async () => {
			// A login that cannot reach the session store must not hand out a
			// cookie — the server-side payload is the whole point of the fix.
			mockFetch.mockResolvedValueOnce({
				ok: true,
				json: () => Promise.resolve({ access_token: 'test-token' })
			});
			mockFetch.mockResolvedValueOnce({
				ok: true,
				json: () =>
					Promise.resolve({
						id: '123456789',
						username: 'testuser',
						global_name: 'Test User',
						email: 'test@discord.com',
						avatar: 'abcdef'
					})
			});

			const mockDB = {
				prepare: vi.fn().mockImplementation(() => {
					throw new Error('DB connection failed');
				})
			};

			const mockEvent = {
				url: new URL('http://localhost/api/auth/discord/callback?code=test-code&state=test-oauth-state'),
				cookies: makeOAuthCookies(null),
				platform: {
					env: {
						DISCORD_CLIENT_ID: 'client-id',
						DISCORD_CLIENT_SECRET: 'client-secret',
						DB: mockDB
					}
				}
			};

			const { GET } = await import('../../src/routes/api/auth/discord/callback/+server');

			// The login fails to an error redirect instead of issuing a session —
			// a thrown redirect carries no Set-Cookie, so no session is granted.
			try {
				await GET(mockEvent as any);
				expect.fail('Should have redirected to an error');
			} catch (err: any) {
				expect(err.status).toBe(302);
				expect(err.location).toBe('/auth/login?error=oauth_failed');
			}
		});
	});

	describe('Account merge handling', () => {
		it('should merge accounts when Discord is already linked to different user', async () => {
			const existingSession = btoa(
				JSON.stringify({ id: 'existing-user-123', login: 'existinguser' })
			)
				.replace(/\+/g, '-')
				.replace(/\//g, '_')
				.replace(/=+$/, '');

			mockFetch.mockResolvedValueOnce({
				ok: true,
				json: () => Promise.resolve({ access_token: 'test-token' })
			});
			mockFetch.mockResolvedValueOnce({
				ok: true,
				json: () =>
					Promise.resolve({
						id: '123456789',
						username: 'testuser',
						global_name: 'Test User',
						email: 'test@discord.com',
						avatar: 'abcdef'
					})
			});

			// Mock mergeAccounts
			vi.mock('$lib/services/account-merge', () => ({
				mergeAccounts: vi.fn().mockResolvedValue(undefined)
			}));

			const mockDB = {
				prepare: vi.fn().mockImplementation((sql: string) => {
					if (sql.includes('oauth_accounts WHERE provider = ? AND provider_account_id')) {
						return {
							bind: vi.fn().mockReturnValue({
								first: vi.fn().mockResolvedValue({ user_id: 'other-user-999' }) // Linked to different user
							})
						};
					}
					return { bind: vi.fn().mockReturnValue({ first: vi.fn(), run: vi.fn() }) };
				})
			};

			const mockEvent = {
				url: new URL('http://localhost/api/auth/discord/callback?code=test-code&state=test-oauth-state'),
				cookies: makeOAuthCookies(existingSession),
				platform: {
					env: {
						DISCORD_CLIENT_ID: 'client-id',
						DISCORD_CLIENT_SECRET: 'client-secret',
						DB: mockDB
					}
				}
			};

			const { GET } = await import('../../src/routes/api/auth/discord/callback/+server');

			const response = await GET(mockEvent as any);
			expect(response.status).toBe(302);
		});
	});
});
