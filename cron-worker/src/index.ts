export interface Env {
	TARGET_URL: string;
	CRON_SECRET: string;
}

/** A website that has not answered by now is down for the status page. */
export const PROBE_TIMEOUT_MS = 8000;

export default {
	async scheduled(_event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
		ctx.waitUntil(runStatusCheck(env));
	},

	// Manual smoke test: `curl <worker-url>`.
	async fetch(_request: Request, env: Env): Promise<Response> {
		const result = await runStatusCheck(env);
		return new Response(JSON.stringify(result), {
			status: result.ok ? 200 : 502,
			headers: { 'content-type': 'application/json' }
		});
	}
};

/**
 * Fetch the site's ping route from here, outside the app, and describe what came back as the
 * query string the status check reads. Never throws: a site that does not answer is a
 * `web=fail` observation, which is the thing worth reporting.
 */
export async function probeWebsite(env: Env, fetcher: typeof fetch = fetch): Promise<string> {
	const started = Date.now();
	try {
		const response = await fetcher(`${new URL(env.TARGET_URL).origin}/api/status/ping`, {
			headers: { 'user-agent': 'status probe' },
			signal: AbortSignal.timeout(PROBE_TIMEOUT_MS)
		});
		await response.text().catch(() => '');
		return `?web=${response.ok ? 'ok' : 'fail'}&ms=${Date.now() - started}&http=${response.status}`;
	} catch {
		return '?web=fail';
	}
}

async function runStatusCheck(env: Env): Promise<{ ok: boolean; status: number; body: string }> {
	const query = await probeWebsite(env);
	const response = await fetch(`${env.TARGET_URL}${query}`, {
		method: 'POST',
		headers: { authorization: `Bearer ${env.CRON_SECRET}` }
	});
	const body = await response.text();
	if (!response.ok) console.error(`status-check failed: ${response.status} ${body}`);
	else console.log(`status-check succeeded: ${body}`);
	return { ok: response.ok, status: response.status, body };
}
