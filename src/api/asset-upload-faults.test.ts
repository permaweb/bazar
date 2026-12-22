import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import Arweave from 'arweave';

import { MINT_ERROR_FALLBACK, mintErrorMessage } from '../app/App';

import { AssetMintClient } from './asset-mint';

/**
 * Mints with the real arweave-js client and real signatures against an in-memory gateway that
 * answers the way arweave.net does: 208 for a pending re-post, 400 for a mined one, and 400 for a
 * chunk whose header it has not seen. Time is simulated, so stalls are measured, not waited out.
 */
type Fault = number | 'drop' | 'lost';

const HOST = 'https://gateway.example';
const arweave = Arweave.init({ host: 'gateway.example', port: 443, protocol: 'https' });
let key: Awaited<ReturnType<typeof arweave.wallets.generate>>;
let owner: string;

function fakeGateway(faults: Partial<Record<'price' | 'anchor' | 'balance' | 'tx' | 'chunk', Fault[]>> = {}) {
	const headers = new Map<string, { root: string; size: number }>();
	const chunks = new Map<string, Set<string>>();
	const mined = new Set<string>();
	const calls: string[] = [];
	const answer = (step: Fault | undefined, accept: () => Response): Response => {
		if (step === 'drop') throw new TypeError('Failed to fetch');
		if (typeof step === 'number') return new Response('{"status":"refused"}', { status: step });
		const response = accept();
		if (step === 'lost') throw new TypeError('Failed to fetch');
		return response;
	};
	const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
		// arweave-js passes a Request, Bazar a URL and its options.
		const request = new Request(input, init);
		const path = request.url.replace(`${HOST}:443`, HOST).replace(HOST, '');
		const post = request.method === 'POST';
		const text = await request.text();
		calls.push(`${post ? 'POST' : 'GET'} ${path}`);
		if (path.startsWith('/price/')) return answer(faults.price?.shift(), () => new Response('1000'));
		if (path.startsWith('/tx_anchor')) return answer(faults.anchor?.shift(), () => new Response('A'.repeat(64)));
		if (path.startsWith('/wallet/')) return answer(faults.balance?.shift(), () => new Response('1000000'));
		const status = path.match(/^\/tx\/([^/]+)\/status$/);
		if (status && mined.has(status[1])) return new Response('{"block_height":1,"number_of_confirmations":1}');
		if (status) return new Response('', { status: headers.has(status[1]) ? 202 : 400 });
		const body = JSON.parse(text || '{}');
		if (path === '/tx') {
			return answer(faults.tx?.shift(), () => {
				if (mined.has(body.id)) return new Response('Transaction verification failed.', { status: 400 });
				if (headers.has(body.id)) return new Response('Transaction already processed.', { status: 208 });
				headers.set(body.id, { root: body.data_root, size: Number(body.data_size) });
				if (body.data) chunks.set(body.data_root, new Set(['body']));
				return new Response('OK');
			});
		}
		if (path === '/chunk') {
			return answer(faults.chunk?.shift(), () => {
				if (![...headers.values()].some((header) => header.root === body.data_root))
					return new Response('{"error":"data_root_not_found"}', { status: 400 });
				const held = chunks.get(body.data_root) ?? new Set<string>();
				chunks.set(body.data_root, held.add(body.offset));
				return new Response('{}');
			});
		}
		return new Response('', { status: 404 });
	});
	const complete = () =>
		[...headers.values()].every(
			({ root, size }) => (chunks.get(root)?.size ?? 0) >= (size > 262_144 ? Math.ceil(size / 262_144) : 1)
		);
	return { fetch, headers, mined, calls, complete };
}

/** Runs a mint while moving simulated time on, and reports how long it took. */
async function settle<T>(promise: Promise<T>) {
	let outcome: { value?: T; error?: Error } | undefined;
	promise.then(
		(value) => (outcome = { value }),
		(error) => (outcome = { error })
	);
	let seconds = 0;
	while (!outcome) {
		await new Promise((resolve) => setImmediate(resolve));
		if (!vi.getTimerCount()) continue;
		await vi.advanceTimersByTimeAsync(250);
		seconds += 0.25;
	}
	return { ...outcome, seconds };
}

function mint(gateway: ReturnType<typeof fakeGateway>, bytes: number, sign = vi.fn()) {
	vi.stubGlobal('fetch', gateway.fetch);
	const client = new AssetMintClient({
		gateway: HOST,
		computeGateway: HOST,
		arweave,
		fetch: gateway.fetch as typeof fetch,
		wallet: {
			getActiveAddress: async () => owner,
			sign: async (transaction: any) => {
				sign();
				await arweave.transactions.sign(transaction, key);
				return transaction;
			},
		} as any,
	});
	const file = new File([new Uint8Array(bytes).map((_, index) => (index * 31 + bytes) % 251)], 'art.png', {
		type: 'image/png',
	});
	return settle(client.mint({ name: `Art ${bytes}`, description: '', file }, owner));
}

beforeAll(async () => {
	key = await arweave.wallets.generate();
	owner = await arweave.wallets.jwkToAddress(key);
}, 60_000);
beforeEach(() => {
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe('gateway reads before signing', () => {
	it.each<[string, Parameters<typeof fakeGateway>[0]]>([
		['fee', { price: [503] }],
		['fee', { price: ['drop'] }],
		['anchor', { anchor: ['drop'] }],
		['balance', { balance: [502] }],
		['balance', { balance: [429] }],
	])('mints after one failed %s read (%j)', async (_read, faults) => {
		const gateway = fakeGateway(faults);
		const { error, seconds } = await mint(gateway, 1000);

		expect(error).toBeUndefined();
		expect(seconds).toBeLessThan(2);
		expect(gateway.headers.size).toBe(1);
	});

	it.each<[string, Parameters<typeof fakeGateway>[0]]>([
		['mint-price-503', { price: [503, 503, 503] }],
		['mint-price-network', { price: ['drop', 'drop', 'drop'] }],
		['mint-prepare-failed', { anchor: ['drop', 'drop', 'drop'] }],
		['wallet-balance-network', { balance: ['drop', 'drop', 'drop'] }],
	])('reports %s without asking for a signature when the reads keep failing', async (code, faults) => {
		const gateway = fakeGateway(faults);
		const sign = vi.fn();
		const { error } = await mint(gateway, 1000, sign);

		expect(error?.message).toBe(code);
		expect(sign).not.toHaveBeenCalled();
		expect(gateway.headers.size).toBe(0);
		expect(mintErrorMessage(error)).not.toBe(MINT_ERROR_FALLBACK);
	});

	it('does not repeat a read the gateway refuses', async () => {
		const gateway = fakeGateway({ balance: [404] });
		const { error } = await mint(gateway, 1000);

		expect(error?.message).toBe('wallet-balance-404');
		expect(gateway.calls.filter((call) => call.includes('/wallet/'))).toHaveLength(1);
	});
});

describe('uploads larger than one chunk', () => {
	it.each<[string, Parameters<typeof fakeGateway>[0], number]>([
		['the header is refused with 503', { tx: [503] }, 2],
		['the header is refused with 429', { tx: [429] }, 2],
		['the header connection drops', { tx: ['drop'] }, 2],
		['the header lands but its reply is lost', { tx: ['lost'] }, 2],
		['one chunk is refused', { chunk: [400] }, 2],
		['one chunk connection drops', { chunk: ['drop'] }, 2],
		['a chunk is refused three times', { chunk: [400, 400, 400] }, 10],
	])('finishes with one payment when %s', async (_name, faults, limit) => {
		const gateway = fakeGateway(faults);
		const sign = vi.fn();
		const { error, seconds } = await mint(gateway, 700_001, sign);

		expect(error).toBeUndefined();
		expect(seconds).toBeLessThan(limit);
		expect(sign).toHaveBeenCalledOnce();
		expect(gateway.headers.size).toBe(1);
		expect(gateway.complete()).toBe(true);
	});

	it('reports an unreachable gateway after three tries of the header', async () => {
		const gateway = fakeGateway({ tx: ['drop', 'drop', 'drop'] });
		const { error } = await mint(gateway, 700_002);

		expect(error?.message).toBe('mint-upload-network');
		expect(gateway.calls.filter((call) => call === 'POST /tx')).toHaveLength(3);
		expect(gateway.calls).not.toContain('POST /chunk');
	});
});

describe('trying a failed upload again', () => {
	it('finishes the paid transaction instead of paying for another', async () => {
		const gateway = fakeGateway({ chunk: Array(20).fill(400) });
		const sign = vi.fn();
		const failed = await mint(gateway, 700_003, sign);

		expect(failed.error?.message).toBe('mint-upload-incomplete');
		expect(mintErrorMessage(failed.error)).toMatch(/took your payment.*without charging you again/);
		expect(gateway.complete()).toBe(false);

		// By the time the creator tries again, the header is mined and arweave.net answers 400 to it.
		const [id] = gateway.headers.keys();
		gateway.mined.add(id);
		const retried = await mint(gateway, 700_003, sign);

		expect(retried.value?.processId).toBe(id);
		expect(sign).toHaveBeenCalledOnce();
		expect(gateway.headers.size).toBe(1);
		expect(gateway.complete()).toBe(true);
	});

	it('does not pay twice for a one-chunk file whose replies were all lost', async () => {
		const gateway = fakeGateway({ tx: ['lost', 'drop', 'drop'] });
		const sign = vi.fn();
		expect((await mint(gateway, 1001, sign)).error?.message).toBe('mint-upload-network');
		expect((await mint(gateway, 1001, sign)).error).toBeUndefined();

		expect(sign).toHaveBeenCalledOnce();
		expect(gateway.headers.size).toBe(1);
	});

	it.each([1002, 700_004])(
		'signs a new transaction after the gateway refused the first (%i bytes)',
		async (bytes) => {
			const gateway = fakeGateway({ tx: [400, 400, 400] });
			const sign = vi.fn();
			expect((await mint(gateway, bytes, sign)).error?.message).toBe('mint-upload-400');
			expect((await mint(gateway, bytes, sign)).error).toBeUndefined();

			expect(sign).toHaveBeenCalledTimes(2);
			expect(gateway.headers.size).toBe(1);
		}
	);

	it('mints the same file again as a new asset once the first has finished', async () => {
		const gateway = fakeGateway();
		const first = await mint(gateway, 1003);
		const second = await mint(gateway, 1003);

		expect(second.value?.processId).not.toBe(first.value?.processId);
		expect(gateway.headers.size).toBe(2);
	});
});

describe('closing the page while data is being sent', () => {
	it.each<[string, Parameters<typeof fakeGateway>[0]]>([
		['finishes', {}],
		['fails', { tx: [400, 400, 400] }],
	])('asks for confirmation only until the upload %s', async (_name, faults) => {
		const page = new EventTarget();
		const leave = () => {
			const event = new Event('beforeunload', { cancelable: true });
			page.dispatchEvent(event);
			return event.defaultPrevented;
		};
		vi.stubGlobal('window', page);
		const gateway = fakeGateway(faults);
		const whileSending: boolean[] = [];
		const send = gateway.fetch.getMockImplementation()!;
		gateway.fetch.mockImplementation((input, init) => {
			if (new Request(input, init).method === 'POST') whileSending.push(leave());
			return send(input, init);
		});

		await mint(gateway, 700_005);

		expect(whileSending.length).toBeGreaterThan(0);
		expect(whileSending.every(Boolean)).toBe(true);
		expect(leave()).toBe(false);
	});
});
