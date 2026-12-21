import { signedTransactionSignerAddress } from './arweave-transaction-signature';

const ARWEAVE_ID = /^[A-Za-z0-9_-]{43}$/;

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

export type ArweaveChunkUploader = {
	isComplete: boolean;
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
};

export type AtomicAssetUploaderOptions = {
	adapter: ArweaveUploadAdapter;
	fetch?: typeof fetch;
	gateway: string;
	maxUploadAttempts?: number;
};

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
		return BigInt(value);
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
		if (!options.preflighted) {
			const reward = await this.price(byteLength(request.data), options.signal, request.target);
			await this.assertBalance(owner, reward, options.signal);
		}
		options.signal?.throwIfAborted();
		options.onPhase?.('signing');
		const transaction = await this.#createTransaction(
			request.target ? { data: request.data, target: request.target, quantity: '1' } : { data: request.data },
			options.signal
		);
		for (const [name, value] of Object.entries(tags)) transaction.addTag(name, value);
		const signed = await this.#adapter.signTransaction(transaction, { owner, signal: options.signal });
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
		options.onTransaction?.(signed.id);
		options.onPhase?.('uploading');
		await this.#post(signed, options.signal);
		return signed.id;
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

	async #post(transaction: any, signal?: AbortSignal): Promise<void> {
		const chunks = transaction?.chunks?.chunks;
		if (Array.isArray(chunks) && chunks.length > 1 && this.#adapter.getUploader) {
			const uploader = await this.#adapter.getUploader(transaction);
			if (uploader) {
				while (!uploader.isComplete) {
					signal?.throwIfAborted();
					await uploader.uploadChunk();
				}
				return;
			}
		}

		const serializable =
			typeof transaction.toJSON === 'function' ? transaction.toJSON() : JSON.parse(JSON.stringify(transaction));
		serializable.id = transaction.id;
		// The transaction is already signed with a fixed id, so re-posting it is
		// idempotent (the gateway answers 208 for a tx it already holds). A dropped
		// connection is retried like a bad status; abort still stops at once.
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
