import { signedTransactionSignerAddress } from './arweave-transaction-signature';

const ARWEAVE_ID = /^[A-Za-z0-9_-]{43}$/;
/** The L1 reward is the network price plus 1%, rounded up, so a transaction is likelier to be mined on its first try. */
const L1_REWARD_PERCENT = 101n;

export type AssetUploadData = string | Uint8Array;
export type AssetUploadPhase = 'signing' | 'uploading';

export type AssetUploadRequest = {
	data: AssetUploadData;
	tags: Record<string, string>;
	target?: string;
};

export type AtomicAssetUploadRequest = Omit<AssetUploadRequest, 'target'>;

export type AssetUploadOptions = {
	signal?: AbortSignal;
	/** The caller already priced this item and checked an aggregate balance. */
	preflighted?: boolean;
	onPhase?: (phase: AssetUploadPhase) => void;
	onTransaction?: (transactionId: string) => void;
};

export type AssetUploadSignContext = {
	owner: string;
	signal?: AbortSignal;
};

/** The parts of arweave-js's TransactionUploader this module drives. */
export type ArweaveChunkUploader = {
	isComplete: boolean;
	/** Set once the gateway holds the header, which is what the wallet pays for. */
	txPosted?: boolean;
	lastResponseStatus?: number;
	/** arweave-js sleeps 28 to 40 seconds before its next call while this is set. */
	lastResponseError?: string;
	uploadChunk(): Promise<unknown>;
};

/**
 * Runtime adapter for the Arweave transaction primitives used by the uploader.
 *
 * The browser supplies a wallet-extension signer; a CLI can supply the same
 * hooks with a JWK signer without importing any UI, File, or storage code.
 */
export type ArweaveUploadAdapter = {
	createTransaction(attributes: Record<string, unknown>): Promise<any>;
	signTransaction(transaction: any, context: AssetUploadSignContext): Promise<any>;
	ownerToAddress(owner: string): Promise<string>;
	verifyTransaction?: (transaction: any) => Promise<boolean>;
	getActiveAddress?: () => Promise<string>;
	getUploader?: (transaction: any) => Promise<ArweaveChunkUploader | undefined>;
	/** Called while signed data is being sent; the returned function is called once it stops. */
	whileSending?: () => () => void;
};

export type AtomicAssetUploaderOptions = {
	adapter: ArweaveUploadAdapter;
	fetch?: typeof fetch;
	gateway: string;
	maxUploadAttempts?: number;
};

/** Tries for one chunk: about eight minutes, since the wallet has paid by the time chunks are sent. */
const MAX_CHUNK_ATTEMPTS = 20;
const MAX_CHUNK_RETRY_DELAY_MS = 30_000;

/**
 * Signed transactions whose upload failed, by owner and content. Trying the same upload again
 * sends the same transaction, so a header the gateway already took is not paid for twice.
 */
const unfinishedUploads = new Map<string, any>();

/**
 * Shared transaction publisher for every Bazar asset upload path.
 *
 * `uploadAtomicAsset` enforces the one-identifier invariant: the asset payload
 * and its token process declaration are signed and published as one item. The
 * lower-level `upload` method remains available for supporting transactions
 * such as artwork, collection manifests, and carrier updates.
 */
export class AtomicAssetUploader {
	#adapter: ArweaveUploadAdapter;
	#fetch: typeof fetch;
	#gateway: string;
	#maxUploadAttempts: number;

	constructor(options: AtomicAssetUploaderOptions) {
		this.#adapter = options.adapter;
		this.#fetch = options.fetch ?? globalThis.fetch.bind(globalThis);
		this.#gateway = options.gateway.replace(/\/$/, '');
		this.#maxUploadAttempts = options.maxUploadAttempts ?? 3;
		if (!Number.isSafeInteger(this.#maxUploadAttempts) || this.#maxUploadAttempts < 1) {
			throw new TypeError('upload-attempts-invalid');
		}
	}

	get gateway(): string {
		return this.#gateway;
	}

	async price(bytes: number, signal?: AbortSignal, target?: string): Promise<bigint> {
		if (!Number.isSafeInteger(bytes) || bytes < 0) throw new TypeError('upload-byte-length-invalid');
		if (target) assertAddress(target, 'invalid-upload-target');
		const response = await this.#read(`/price/${bytes}${target ? `/${target}` : ''}`, 'mint-price-network', signal);
		if (!response.ok) throw new Error(`mint-price-${response.status}`);
		const value = (await response.text()).trim();
		if (!/^\d+$/.test(value)) throw new Error('mint-price-invalid');
		return (BigInt(value) * L1_REWARD_PERCENT + 99n) / 100n;
	}

	async assertOwner(owner: string): Promise<void> {
		assertAddress(owner, 'invalid-mint-owner');
		if (this.#adapter.getActiveAddress && (await this.#adapter.getActiveAddress()) !== owner) {
			throw new Error('wallet-account-changed');
		}
	}

	async assertBalance(owner: string, required: bigint, signal?: AbortSignal): Promise<void> {
		assertAddress(owner, 'invalid-mint-owner');
		const response = await this.#read(`/wallet/${owner}/balance`, 'wallet-balance-network', signal);
		if (!response.ok) throw new Error(`wallet-balance-${response.status}`);
		const value = (await response.text()).trim();
		if (!/^\d+$/.test(value)) throw new Error('wallet-balance-invalid');
		if (BigInt(value) < required) throw new Error('mint-insufficient-balance');
	}

	async uploadAtomicAsset(
		request: AtomicAssetUploadRequest,
		owner: string,
		options: AssetUploadOptions = {}
	): Promise<string> {
		assertAtomicAssetTags(request.tags);
		return this.upload(request, owner, options);
	}

	async upload(request: AssetUploadRequest, owner: string, options: AssetUploadOptions = {}): Promise<string> {
		await this.assertOwner(owner);
		if (request.target) assertAddress(request.target, 'invalid-mint-target');
		const tags = normalizeUploadTags(request.tags);
		const reward = await this.price(byteLength(request.data), options.signal, request.target);
		if (!options.preflighted) await this.assertBalance(owner, reward, options.signal);
		options.signal?.throwIfAborted();
		const transaction = await this.#createTransaction(
			request.target
				? { data: request.data, target: request.target, quantity: '1', reward: reward.toString() }
				: { data: request.data, reward: reward.toString() },
			options.signal
		);
		const uploadKey = transaction.data_root
			? JSON.stringify([this.#gateway, owner, request.target, transaction.data_root, Object.entries(tags)])
			: undefined;
		let signed = uploadKey && unfinishedUploads.get(uploadKey);
		if (!signed) {
			options.onPhase?.('signing');
			for (const [name, value] of Object.entries(tags)) transaction.addTag(name, value);
			signed = await this.#sign(transaction, owner, options.signal);
		}
		options.onTransaction?.(signed.id);
		options.onPhase?.('uploading');
		if (uploadKey) unfinishedUploads.set(uploadKey, signed);
		const stopSending = this.#adapter.whileSending?.();
		try {
			await this.#post(signed, options.signal);
			if (uploadKey) unfinishedUploads.delete(uploadKey);
		} catch (cause) {
			// The gateway refused this transaction and does not hold it, so the next try needs a new one.
			if (uploadKey && cause instanceof Error && cause.message === 'mint-upload-400') {
				unfinishedUploads.delete(uploadKey);
			}
			throw cause;
		} finally {
			stopSending?.();
		}
		return signed.id;
	}

	async #sign(transaction: any, owner: string, signal?: AbortSignal): Promise<any> {
		const signed = await this.#adapter.signTransaction(transaction, { owner, signal });
		if (!ARWEAVE_ID.test(signed?.id)) throw new Error('wallet-returned-unsigned-transaction');
		let signerAddress: string;
		try {
			signerAddress = await signedTransactionSignerAddress(signed, {
				ownerToAddress: this.#adapter.ownerToAddress,
				verifyRsa: this.#adapter.verifyTransaction,
			});
		} catch {
			throw new Error('wallet-returned-invalid-signature');
		}
		if (signerAddress !== owner) {
			throw new Error('wallet-account-changed');
		}
		return signed;
	}

	/** Reads from the gateway, trying again after a dropped connection, a 429 or a 5xx. */
	async #read(path: string, networkError: string, signal?: AbortSignal): Promise<Response> {
		for (let attempt = 1; ; attempt += 1) {
			const last = attempt === this.#maxUploadAttempts;
			try {
				const response = await this.#fetch(`${this.#gateway}${path}`, { signal });
				if (last || (response.status !== 429 && response.status < 500)) return response;
			} catch (cause) {
				if (signal?.aborted || isAbortError(cause)) throw cause;
				if (last) throw new Error(networkError);
			}
			await delay(attempt * 750, signal);
		}
	}

	/** Building the transaction reads its fee and anchor from the gateway; nothing is signed yet. */
	async #createTransaction(attributes: Record<string, unknown>, signal?: AbortSignal): Promise<any> {
		for (let attempt = 1; ; attempt += 1) {
			try {
				return await this.#adapter.createTransaction(attributes);
			} catch (cause) {
				if (signal?.aborted || isAbortError(cause)) throw cause;
				if (attempt === this.#maxUploadAttempts) throw new Error('mint-prepare-failed');
			}
			await delay(attempt * 750, signal);
		}
	}

	/** Whether the gateway already holds the transaction, pending or mined. */
	async #isHeld(id: string, signal?: AbortSignal): Promise<boolean> {
		try {
			const response = await this.#fetch(`${this.#gateway}/tx/${id}/status`, { signal });
			if (response.status !== 200) return response.status === 202;
			return typeof (await response.json())?.block_height === 'number';
		} catch (cause) {
			if (signal?.aborted || isAbortError(cause)) throw cause;
			return false;
		}
	}

	/**
	 * Sends the header, then each chunk, through arweave-js. Its own policy is one try for the
	 * header and a 28 to 40 second sleep after any chunk error, so the waits are set here.
	 */
	async #postInChunks(uploader: ArweaveChunkUploader, id: string, signal?: AbortSignal): Promise<void> {
		let failures = 0;
		while (!uploader.isComplete) {
			signal?.throwIfAborted();
			const sendingHeader = uploader.txPosted === false;
			uploader.lastResponseStatus = 0;
			uploader.lastResponseError = '';
			let refused = false;
			try {
				await uploader.uploadChunk();
			} catch (cause) {
				if (signal?.aborted || isAbortError(cause)) throw cause;
				refused = true;
			}
			if (!refused && !uploader.lastResponseError) {
				failures = 0;
				continue;
			}
			failures += 1;
			if (sendingHeader) {
				if (uploader.lastResponseStatus === 400 && (await this.#isHeld(id, signal))) {
					uploader.txPosted = true;
					failures = 0;
					continue;
				}
				if (failures === this.#maxUploadAttempts) {
					throw new Error(`mint-upload-${uploader.lastResponseStatus || 'network'}`);
				}
				await delay(failures * 750, signal);
				continue;
			}
			// A throw here is arweave-js's list of chunk errors that a retry cannot fix.
			if (refused || failures === MAX_CHUNK_ATTEMPTS) throw new Error('mint-upload-incomplete');
			await delay(Math.min(1000 * 2 ** (failures - 1), MAX_CHUNK_RETRY_DELAY_MS), signal);
		}
	}

	async #post(transaction: any, signal?: AbortSignal): Promise<void> {
		const chunks = transaction?.chunks?.chunks;
		if (Array.isArray(chunks) && chunks.length > 1 && this.#adapter.getUploader) {
			const uploader = await this.#adapter.getUploader(transaction);
			if (uploader) return this.#postInChunks(uploader, transaction.id, signal);
		}

		const serializable =
			typeof transaction.toJSON === 'function' ? transaction.toJSON() : JSON.parse(JSON.stringify(transaction));
		serializable.id = transaction.id;
		// The transaction is already signed with a fixed id, so re-posting it is
		// idempotent: the gateway answers 208 while it is pending and 400 once it is
		// mined, which its status tells apart from a refusal. A dropped connection is
		// retried like a bad status; abort still stops at once.
		for (let attempt = 1; attempt <= this.#maxUploadAttempts; attempt += 1) {
			let failure: string;
			try {
				const response = await this.#fetch(`${this.#gateway}/tx`, {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify(serializable),
					signal,
				});
				if ([200, 202, 208].includes(response.status)) return;
				if (response.status === 400 && (await this.#isHeld(transaction.id, signal))) return;
				failure = `mint-upload-${response.status}`;
			} catch (cause) {
				if (signal?.aborted || isAbortError(cause)) throw cause;
				failure = 'mint-upload-network';
			}
			if (attempt === this.#maxUploadAttempts) throw new Error(failure);
			await delay(attempt * 750, signal);
		}
	}
}

export function normalizeUploadTags(tags: Record<string, string>): Record<string, string> {
	const normalized: Record<string, string> = {};
	for (const [rawName, value] of Object.entries(tags)) {
		const name = rawName.trim().toLowerCase();
		if (!name) throw new TypeError('upload-tag-name-invalid');
		if (Object.prototype.hasOwnProperty.call(normalized, name)) {
			throw new TypeError(`duplicate-upload-tag-${name}`);
		}
		normalized[name] = value;
	}
	return normalized;
}

export function assertAtomicAssetTags(tags: Record<string, string>): void {
	const normalized = normalizeUploadTags(tags);
	if (
		normalized.device !== 'process@1.0' ||
		normalized.type !== 'Process' ||
		normalized['execution-device'] !== 'token@1.0' ||
		!['fungible', 'non-fungible'].includes(normalized['hint-ui-style']) ||
		!normalized['content-type']
	) {
		throw new TypeError('atomic-asset-tags-invalid');
	}
}

function assertAddress(value: string, error: string): void {
	if (!ARWEAVE_ID.test(value)) throw new TypeError(error);
}

function byteLength(value: AssetUploadData): number {
	return typeof value === 'string' ? new TextEncoder().encode(value).byteLength : value.byteLength;
}

function isAbortError(error: unknown): boolean {
	return typeof error === 'object' && error !== null && (error as { name?: unknown }).name === 'AbortError';
}

function delay(duration: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) return reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
		const timer = setTimeout(resolve, duration);
		signal?.addEventListener(
			'abort',
			() => {
				clearTimeout(timer);
				reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
			},
			{ once: true }
		);
	});
}
