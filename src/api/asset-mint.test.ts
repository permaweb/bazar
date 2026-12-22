import { afterEach, describe, expect, it, vi } from 'vitest';

import {
	assetFromMintState,
	AssetMintClient,
	collectionCarrierUpdateTags,
	collectionManifest,
	CollectionMintClient,
	collectionProcessTags,
	CREATED_COLLECTION_ID,
	createdCollection,
	fungibleAtomicSupply,
	fungibleMintProcessTags,
	getMintDraft,
	isBazarMintTags,
	loadMintedAssets,
	loadMintedCollections,
	MAX_FUNGIBLE_WHOLE_SUPPLY,
	type MintedAsset,
	type MintedByIndex,
	mintMetadata,
	mintProcessTags,
	type MintProgress,
	mintProgressKey,
	normalizeUploadTags,
	ORDINARY_MINT_COST_MAX_WINSTON,
	type PendingMintProgress,
	pendingMintProgress,
	reusableMintProgress,
	storeMintedAsset,
	storeMintedCollection,
	UDL_LICENSE_ID,
	udlLicenseTags,
	udlTermsForPreset,
	validateCollectionMintInput,
	validateFungibleLogo,
	validateFungibleMintInput,
	validateMintInput,
} from './asset-mint';
import { loadMintActivities } from './mint-activity';

const owner = 'W'.repeat(43);
const mediaId = 'M'.repeat(43);
const processId = 'P'.repeat(43);

function storage() {
	const held = new Map<string, string>();
	return {
		getItem: (key: string) => held.get(key) ?? null,
		setItem: (key: string, value: string) => void held.set(key, value),
		removeItem: (key: string) => void held.delete(key),
	};
}

function pngFile(name: string, byte: number) {
	return new File([new Uint8Array([byte])], name, { type: 'image/png' });
}

/** A collection client whose wallet signs transactions with the given id prefixes, in order. */
function signedCollectionClient(store: ReturnType<typeof storage>, prefixes: string[]) {
	const ids = prefixes.map((prefix) => prefix.repeat(43));
	const transactions = ids.map(() => {
		const transaction: any = { id: '', owner: '', chunks: { chunks: [{}] }, addTag: vi.fn() };
		transaction.setSignature = vi.fn((signature) => Object.assign(transaction, signature));
		transaction.toJSON = () => ({ id: transaction.id, owner: transaction.owner, tags: [] });
		return transaction;
	});
	const pending = [...transactions];
	let signed = 0;
	const client = new CollectionMintClient({
		arweave: {
			createTransaction: vi.fn(async () => pending.shift()),
			transactions: {},
			wallets: { ownerToAddress: vi.fn(async () => owner) },
		},
		fetch: vi.fn(async (input: RequestInfo | URL) =>
			String(input).includes('/wallet/') ? new Response('1000') : new Response('1')
		) as typeof fetch,
		storage: store,
		wallet: {
			getActiveAddress: vi.fn(async () => owner),
			sign: vi.fn(async () => ({ id: ids[signed++], owner: 'signed-owner', tags: [], signature: 'signed' })),
		} as any,
	});
	return { client, store, transactions };
}

function appendTarget() {
	return {
		id: 'C'.repeat(43),
		manifestId: 'O'.repeat(43),
		owner,
		createdAt: 1,
		name: 'Happy agents',
		description: 'A collection',
		kind: 'images' as const,
		assets: [],
		total: 0,
	};
}

describe('asset mint contract', () => {
	it('deduplicates collection price sizes while retaining every transaction in the total', async () => {
		const calls: string[] = [];
		const file = new File([new Uint8Array([1, 2, 3])], 'same.png', { type: 'image/png' });
		const estimate = await new CollectionMintClient({
			gateway: 'https://gateway.example',
			fetch: vi.fn(async (input) => {
				calls.push(String(input));
				return new Response('7');
			}),
		}).estimate({ name: 'Repeated sizes', description: '', files: Array(10).fill(file) });

		// 12 transactions at the 7 winston network price plus 1%, rounded up to 8 each.
		expect(estimate).toMatchObject({ assetCount: 10, transactionCount: 12, total: 96n });
		expect(new Set(calls).size).toBe(calls.length);
		expect(calls.length).toBeLessThan(12);
	});

	it('bounds distinct collection price lookups to eight at a time', async () => {
		let active = 0;
		let maxActive = 0;
		let calls = 0;
		const files = Array.from(
			{ length: 10 },
			(_, index) =>
				new File([new Uint8Array(index + 1)], `asset-${index}-${'x'.repeat(index)}.png`, { type: 'image/png' })
		);
		const estimate = await new CollectionMintClient({
			gateway: 'https://gateway.example',
			fetch: vi.fn(async () => {
				calls += 1;
				active += 1;
				maxActive = Math.max(maxActive, active);
				await new Promise((resolve) => setTimeout(resolve, 5));
				active -= 1;
				return new Response('1');
			}),
		}).estimate({ name: 'Distinct sizes', description: '', files });

		expect(estimate.total).toBe(24n);
		expect(calls).toBeGreaterThan(8);
		expect(maxActive).toBe(8);
	});

	it('creates a discoverable one-of-one process whose transaction body is the asset media', () => {
		const tags = mintProcessTags(
			{ name: 'Signal #1', description: 'Permanent', contentType: 'image/png', createdAt: 123 },
			owner
		);

		expect(tags).toMatchObject({
			'hint-ui-style': 'non-fungible',
			'content-type': 'image/png',
			creator: owner,
			description: 'Permanent',
			implements: 'ANS-110',
			title: 'Signal #1',
			type: 'Process',
			'execution-device': 'token@1.0',
			'swap-device': 'arweave-swap@1.0',
			'initial-holder': owner,
			'total-supply': '1',
		});
		expect(Object.keys(tags)).toEqual(Object.keys(tags).map((tag) => tag.toLowerCase()));
		expect(new Set(Object.keys(tags)).size).toBe(Object.keys(tags).length);
		expect(tags).not.toHaveProperty('app-name');
		expect(tags).not.toHaveProperty('app-version');
		expect(tags).not.toHaveProperty('date-created');
		expect(tags).not.toHaveProperty('asset-type');
		expect(tags).not.toHaveProperty('collection');
		expect(tags).not.toHaveProperty('asset-content-type');
		expect(tags).not.toHaveProperty('asset-data');
		expect(
			mintProcessTags(
				{
					name: 'Signal #1',
					contentType: 'image/png',
					mediaId,
					collection: 'Signal set',
				},
				owner
			)['base-collection']
		).toBe('Signal set');
		expect(
			mintProcessTags({ name: 'Signal #1', contentType: 'image/png', mediaId, collection: 'Signal set' }, owner)
		).not.toHaveProperty('collection');
		expect(
			isBazarMintTags(Object.fromEntries(Object.entries(tags).map(([key, value]) => [key.toLowerCase(), value])))
		).toBe(true);
		expect(assetFromMintState(processId, { name: 'Signal #1', 'content-type': 'image/png' })).toEqual({
			id: processId,
			name: 'Signal #1',
			contentType: 'image/png',
			image: `https://arweave.net/raw/${processId}`,
		});
		expect(
			mintMetadata({ name: ' Signal #1 ', description: ' Permanent ', contentType: 'image/png' }, mediaId)
		).toEqual({
			name: 'Signal #1',
			description: 'Permanent',
			contentType: 'image/png',
			image: mediaId,
		});
	});

	it('accepts MP3 and WAV assets with optional immutable album artwork', () => {
		const artworkId = 'A'.repeat(43);
		const mp3 = new File([new Uint8Array([1])], 'signal.mp3', { type: 'audio/mpeg' });
		const wav = new File([new Uint8Array([1])], 'signal.wav', { type: 'audio/x-wav' });
		const artwork = new File([new Uint8Array([1])], 'cover.png', { type: 'image/png' });

		expect(() => validateMintInput({ name: 'Signal', description: '', file: mp3, artwork })).not.toThrow();
		expect(() => validateMintInput({ name: 'Signal', description: '', file: wav })).not.toThrow();
		expect(() => validateCollectionMintInput({ name: 'Audio collection', description: '', files: [mp3] })).toThrow(
			'mint-file-type-unsupported'
		);
		expect(
			mintProcessTags({ name: 'Signal', contentType: 'audio/x-wav', mediaId, artworkId }, owner)
		).toMatchObject({
			'content-type': 'audio/wav',
			'asset-data': mediaId,
			'asset-artwork': artworkId,
		});
		expect(
			mintMetadata({ name: 'Signal', description: '', contentType: 'audio/mpeg' }, mediaId, artworkId)
		).toEqual({
			name: 'Signal',
			description: '',
			contentType: 'audio/mpeg',
			audio: mediaId,
			image: artworkId,
		});
		expect(
			assetFromMintState(processId, {
				name: 'Signal',
				'asset-data': mediaId,
				'asset-artwork': artworkId,
				'asset-content-type': 'audio/mpeg',
				artist: 'Kite Array',
				album: 'Long Orbit',
				duration: '125',
			})
		).toEqual({
			id: processId,
			name: 'Signal',
			contentType: 'audio/mpeg',
			media: `https://arweave.net/raw/${mediaId}`,
			image: `https://arweave.net/raw/${artworkId}`,
			artist: 'Kite Array',
			album: 'Long Orbit',
			duration: 125,
		});
	});

	it('maps permanent HTML to a sandboxable media URL and required image preview', () => {
		const previewId = 'V'.repeat(43);
		const interactive = {
			name: 'OBELISK',
			'content-type': 'text/html',
			'asset-preview': previewId,
			'asset-preview-content-type': 'image/png',
		};

		expect(assetFromMintState(processId, interactive)).toEqual({
			id: processId,
			name: 'OBELISK',
			contentType: 'text/html',
			media: `https://arweave.net/raw/${processId}`,
			image: `https://arweave.net/raw/${previewId}`,
		});
		expect(assetFromMintState(processId, { ...interactive, 'asset-preview': undefined })).toBeNull();
		expect(assetFromMintState(processId, { ...interactive, 'asset-preview-content-type': 'text/html' })).toBeNull();
	});

	it('encodes Universal Data License 0.2 terms with canonical tags', () => {
		const terms = {
			accessFee: '1.5',
			derivation: { grant: 'revenue-share' as const, value: '12.5' },
			commercialUse: { grant: 'one-time' as const, value: '20' },
			dataModelTraining: { grant: 'monthly' as const, value: '3' },
			unknownUsageRights: 'excluded' as const,
			expiry: '5',
		};

		expect(udlLicenseTags({})).toEqual({ license: UDL_LICENSE_ID, currency: 'Arweave' });
		expect(
			udlLicenseTags({ currency: 'U', paymentAddress: owner } as unknown as Parameters<typeof udlLicenseTags>[0])
		).toEqual({ license: UDL_LICENSE_ID, currency: 'Arweave' });
		expect(udlLicenseTags(terms)).toEqual({
			license: UDL_LICENSE_ID,
			'access-fee': 'One-Time-1.5',
			derivation: 'Allowed-With-RevenueShare-12.5%',
			'commercial-use': 'Allowed-With-Fee-One-Time-20',
			'data-model-training': 'Allowed-With-Fee-Monthly-3',
			'unknown-usage-rights': 'Excluded',
			expiry: '5',
			currency: 'Arweave',
		});
		expect(
			mintProcessTags({ name: 'Signal #1', contentType: 'image/png', mediaId, udl: terms }, owner)
		).toMatchObject({
			license: UDL_LICENSE_ID,
			'data-model-training': 'Allowed-With-Fee-Monthly-3',
		});
		expect(() => normalizeUploadTags({ License: 'one', license: 'two' })).toThrow('duplicate-upload-tag-license');
		expect(() => udlLicenseTags({ commercialUse: { grant: 'one-time', value: '0' } })).toThrow(
			'mint-udl-fee-invalid'
		);
	});

	it('provides credit, payment, and open UDL presets', () => {
		expect(udlLicenseTags(udlTermsForPreset('share-with-credit'))).toEqual({
			license: UDL_LICENSE_ID,
			currency: 'Arweave',
			derivation: 'Allowed-With-Credit',
			'commercial-use': 'Allowed-With-Credit',
			'data-model-training': 'Allowed',
		});
		expect(udlLicenseTags(udlTermsForPreset('share-with-payment'))).toEqual({
			license: UDL_LICENSE_ID,
			currency: 'Arweave',
			derivation: 'Allowed-With-Fee-One-Time-1',
			'commercial-use': 'Allowed-With-Fee-One-Time-1',
			'data-model-training': 'Allowed-With-Fee-One-Time-1',
		});
		expect(udlLicenseTags(udlTermsForPreset('open-use'))).toEqual({
			license: UDL_LICENSE_ID,
			currency: 'Arweave',
			derivation: 'Allowed',
			'commercial-use': 'Allowed',
			'data-model-training': 'Allowed',
		});
	});

	it('lets a custom UDL transaction ID override every configured term', () => {
		const customLicenseId = 'L'.repeat(43);
		const configuredTerms = {
			licenseId: customLicenseId,
			accessFee: '1.5',
			derivation: { grant: 'credit' as const },
			commercialUse: { grant: 'one-time' as const, value: '20' },
			dataModelTraining: { grant: 'allowed' as const },
			unknownUsageRights: 'excluded' as const,
			expiry: '5',
		};

		expect(udlLicenseTags(configuredTerms)).toEqual({ license: customLicenseId });
		expect(
			mintProcessTags({ name: 'Signal #1', contentType: 'image/png', mediaId, udl: configuredTerms }, owner)
		).toMatchObject({ license: customLicenseId });
		const tags = mintProcessTags(
			{ name: 'Signal #1', contentType: 'image/png', mediaId, udl: configuredTerms },
			owner
		);
		expect(tags).not.toHaveProperty('currency');
		expect(tags).not.toHaveProperty('access-fee');
		expect(tags).not.toHaveProperty('derivation');
		expect(tags).not.toHaveProperty('commercial-use');
		expect(tags).not.toHaveProperty('data-model-training');
		expect(tags).not.toHaveProperty('unknown-usage-rights');
		expect(tags).not.toHaveProperty('expiry');
		expect(() => udlLicenseTags({ licenseId: 'not-a-transaction-id' })).toThrow('mint-udl-license-id-invalid');
	});

	it('keeps UDL terms in a recoverable mint draft', () => {
		const store = storage();
		store.setItem(
			`bazar-mint-draft:${owner}`,
			JSON.stringify({
				owner,
				mediaId,
				name: 'Recoverable signal',
				description: '',
				contentType: 'image/png',
				createdAt: 1,
				udl: { commercialUse: { grant: 'credit' }, dataModelTraining: { grant: 'allowed' } },
			})
		);

		expect(getMintDraft(owner, store)?.udl).toEqual({
			commercialUse: { grant: 'credit' },
			dataModelTraining: { grant: 'allowed' },
		});

		const customLicenseId = 'L'.repeat(43);
		store.setItem(
			`bazar-mint-draft:${owner}`,
			JSON.stringify({
				owner,
				mediaId,
				name: 'Recoverable custom license',
				description: '',
				contentType: 'image/png',
				createdAt: 1,
				udl: { licenseId: customLicenseId },
			})
		);
		expect(getMintDraft(owner, store)?.udl).toEqual({ licenseId: customLicenseId });
	});

	it('restores locally indexed minted assets without accepting malformed entries', () => {
		const store = storage();
		storeMintedAsset(
			{
				id: processId,
				name: 'Signal #1',
				description: 'Permanent',
				contentType: 'image/png',
				image: `https://arweave.net/${mediaId}`,
				mediaId,
				owner,
				createdAt: 1,
			},
			store
		);

		expect(loadMintedAssets(store)).toHaveLength(1);
		expect(createdCollection(loadMintedAssets(store))).toMatchObject({
			id: CREATED_COLLECTION_ID,
			total: 1,
		});
		expect(
			assetFromMintState(processId, {
				name: 'Signal #1',
				'asset-data': mediaId,
				'asset-content-type': 'image/png',
			})
		).toEqual({
			id: processId,
			name: 'Signal #1',
			contentType: 'image/png',
			image: `https://arweave.net/raw/${mediaId}`,
		});
	});

	it('persists a minted collection by its permanent carrier process', () => {
		const store = storage();
		const asset = {
			id: processId,
			name: 'Signal #1',
			description: 'Permanent',
			contentType: 'image/png',
			image: `https://arweave.net/${mediaId}`,
			mediaId,
			owner,
			createdAt: 1,
		};
		storeMintedCollection(
			{
				id: 'R'.repeat(43),
				manifestId: 'N'.repeat(43),
				owner,
				createdAt: 2,
				name: 'Signal set',
				description: 'A collection',
				kind: 'images',
				assets: [asset],
				total: 1,
			},
			store
		);

		expect(loadMintedCollections(store)).toMatchObject([
			{
				id: 'R'.repeat(43),
				manifestId: 'N'.repeat(43),
				name: 'Signal set',
				total: 1,
			},
		]);
	});

	it('creates an ID-only manifest and a carrier process that points to it', () => {
		const manifestId = 'N'.repeat(43);
		const asset = {
			id: processId,
			name: 'Signal #1',
			contentType: 'image/png',
			image: `https://arweave.net/${processId}`,
		};

		expect(collectionManifest({ name: ' Signal set ', description: '' }, [asset])).toMatchObject({
			name: 'Signal set',
			assets: [processId],
		});
		expect(collectionProcessTags('Signal set', manifestId, owner)).toEqual({
			device: 'process@1.0',
			'execution-device': 'carrier@1.0',
			'scheduler-device': 'arweave-scheduler@1.0',
			'scheduler-mode': 'all',
			'initial-holder': owner,
			'initial-value': manifestId,
			'total-supply': '1',
			denomination: '0',
			ticker: 'COLLECTION',
			type: 'Process',
			name: 'Signal set',
		});
		expect(collectionCarrierUpdateTags('Signal set', manifestId)).toEqual({
			action: 'set',
			value: manifestId,
			type: 'Collection-Update',
			name: 'Signal set',
		});
	});

	it('prices one atomic transaction per collection asset plus the manifest and carrier process', async () => {
		const fetchMock = vi.fn(async () => new Response('2'));
		const estimate = await new CollectionMintClient({ fetch: fetchMock as typeof fetch }).estimate({
			name: 'Signal set',
			description: '',
			files: [new File([new Uint8Array([1])], 'signal.png', { type: 'image/png' })],
		});

		expect(estimate).toEqual({ assetCount: 1, total: 9n, transactionCount: 3 });
		expect(fetchMock).toHaveBeenCalledTimes(3);
	});

	it('keeps a completed collection mint out of the standalone asset bucket', async () => {
		const store = storage();
		const ids = ['A', 'M', 'C'].map((prefix) => prefix.repeat(43));
		const transactions = ids.map(() => {
			const transaction: any = { id: '', owner: '', chunks: { chunks: [{}] }, addTag: vi.fn() };
			transaction.setSignature = vi.fn((signature) => Object.assign(transaction, signature));
			transaction.toJSON = () => ({ id: transaction.id, owner: transaction.owner, tags: [] });
			return transaction;
		});
		let signed = 0;
		const client = new CollectionMintClient({
			arweave: {
				createTransaction: vi.fn(async () => transactions.shift()),
				transactions: {},
				wallets: { ownerToAddress: vi.fn(async () => owner) },
			},
			fetch: vi.fn(async (input: RequestInfo | URL) =>
				String(input).includes('/wallet/') ? new Response('1000') : new Response('1')
			) as typeof fetch,
			storage: store,
			wallet: {
				getActiveAddress: vi.fn(async () => owner),
				sign: vi.fn(async () => ({
					id: ids[signed++],
					owner: 'signed-owner',
					tags: [],
					signature: 'signed',
				})),
			} as any,
		});

		const result = await client.mint(
			{
				name: 'HTTP Word Art',
				description: '',
				files: [new File([new Uint8Array([1])], 'http.png', { type: 'image/png' })],
			},
			owner,
			{ allowHighCost: true }
		);

		expect(result).toMatchObject({
			manifestId: ids[1],
			processId: ids[2],
			collection: { id: ids[2], assets: [{ id: ids[0] }], total: 1 },
		});
		expect(loadMintedCollections(store)).toHaveLength(1);
		expect(loadMintedAssets(store)).toEqual([]);
		expect(loadMintActivities(store)).toEqual([]);
	});

	it('appends assets by targeting a signed carrier set update', async () => {
		const store = storage();
		const ids = ['A', 'B', 'M', 'U'].map((prefix) => prefix.repeat(43));
		const transactions = ids.map((id) => {
			const transaction: any = { id: '', owner: '', chunks: { chunks: [{}] }, addTag: vi.fn() };
			transaction.setSignature = vi.fn((signature) => Object.assign(transaction, signature));
			transaction.toJSON = () => ({ id: transaction.id, owner: transaction.owner, tags: [] });
			return transaction;
		});
		const createTransaction = vi.fn(async () => transactions.shift());
		let signed = 0;
		const fetchMock = vi.fn(async (input: RequestInfo | URL) =>
			String(input).includes('/wallet/') ? new Response('1000') : new Response('1')
		) as typeof fetch;
		const client = new CollectionMintClient({
			arweave: {
				createTransaction,
				transactions: {},
				wallets: { ownerToAddress: vi.fn(async () => owner) },
			},
			fetch: fetchMock,
			storage: store,
			wallet: {
				getActiveAddress: vi.fn(async () => owner),
				sign: vi.fn(async () => ({
					id: ids[signed++],
					owner: 'signed-owner',
					tags: [],
					signature: 'signed',
				})),
			} as any,
		});
		const collection = {
			id: 'C'.repeat(43),
			manifestId: 'O'.repeat(43),
			owner,
			createdAt: 1,
			name: 'Happy agents',
			description: 'A collection',
			kind: 'images' as const,
			assets: [],
			total: 0,
		};

		const result = await client.append(
			collection,
			[
				new File([new Uint8Array([1])], 'one.png', { type: 'image/png' }),
				new File([new Uint8Array([2])], 'two.png', { type: 'image/png' }),
			],
			owner,
			{ allowHighCost: true }
		);

		expect(result).toMatchObject({
			manifestId: ids[2],
			updateId: ids[3],
			collection: { id: collection.id, manifestId: ids[2], total: 2 },
		});
		expect(createTransaction).toHaveBeenLastCalledWith(
			{ data: '', target: collection.id, quantity: '1', reward: '2' },
			'use_wallet'
		);
		expect(fetchMock).toHaveBeenCalledWith(`https://arweave.net/price/0/${collection.id}`, {
			signal: undefined,
		});
		const update = await createTransaction.mock.results.at(-1)?.value;
		expect(update.addTag).toHaveBeenCalledWith('action', 'set');
		expect(update.addTag).toHaveBeenCalledWith('value', ids[2]);
		expect(update.addTag).not.toHaveBeenCalledWith('reference-value', expect.anything());
		expect(loadMintedCollections(store)[0]).toMatchObject({ id: collection.id, manifestId: ids[2], total: 2 });
		expect(loadMintedAssets(store)).toEqual([]);
		expect(loadMintActivities(store)).toEqual([]);
	});

	it('records the license terms a collection was minted with, and only when it had some', async () => {
		const credit = udlTermsForPreset('share-with-credit');
		const licensed = signedCollectionClient(storage(), ['A', 'M', 'C']);
		const withTerms = await licensed.client.mint(
			{ name: 'Credit set', description: '', files: [pngFile('one.png', 1)], udl: credit },
			owner,
			{ allowHighCost: true }
		);
		expect(withTerms.collection.udl).toEqual(credit);
		expect(loadMintedCollections(licensed.store)[0].udl).toEqual(credit);

		const unlicensed = signedCollectionClient(storage(), ['A', 'M', 'C']);
		const withoutTerms = await unlicensed.client.mint(
			{ name: 'Plain set', description: '', files: [pngFile('one.png', 1)] },
			owner,
			{ allowHighCost: true }
		);
		expect(withoutTerms.collection).not.toHaveProperty('udl');
		expect(loadMintedCollections(unlicensed.store)[0]).not.toHaveProperty('udl');
	});

	it('restores stored collection license terms and rejects a non-object udl', () => {
		const store = storage();
		const base = {
			manifestId: 'N'.repeat(43),
			owner,
			createdAt: 2,
			name: 'Signal set',
			description: 'A collection',
			kind: 'images' as const,
			assets: [],
			total: 0,
		};
		const credit = udlTermsForPreset('share-with-credit');
		store.setItem(
			'bazar-created-assets:collections',
			JSON.stringify([
				{ ...base, id: 'R'.repeat(43), udl: credit },
				{ ...base, id: 'S'.repeat(43) },
				{ ...base, id: 'T'.repeat(43), udl: 'share-with-credit' },
				{ ...base, id: 'V'.repeat(43), udl: [credit] },
			])
		);

		expect(loadMintedCollections(store).map((collection) => [collection.id, collection.udl])).toEqual([
			['R'.repeat(43), credit],
			['S'.repeat(43), undefined],
		]);
	});

	it('adds assets with no license tags when the collection recorded no terms', async () => {
		const { client, store, transactions } = signedCollectionClient(storage(), ['A', 'B', 'M', 'U']);
		const result = await client.append(appendTarget(), [pngFile('one.png', 1), pngFile('two.png', 2)], owner, {
			allowHighCost: true,
		});

		const assetTransactions = transactions.slice(0, 2);
		for (const transaction of assetTransactions) {
			expect(transaction.addTag).toHaveBeenCalledWith('type', 'Process');
			expect(transaction.addTag).not.toHaveBeenCalledWith('license', expect.anything());
			expect(transaction.addTag).not.toHaveBeenCalledWith('currency', expect.anything());
		}
		for (const asset of result.collection.assets) expect(asset).not.toHaveProperty('udl');
		expect(loadMintedCollections(store)[0]).not.toHaveProperty('udl');
	});

	it("adds assets with the collection's recorded license terms", async () => {
		const credit = udlTermsForPreset('share-with-credit');
		const expectedTags = udlLicenseTags(credit);
		const { client, store, transactions } = signedCollectionClient(storage(), ['A', 'B', 'M', 'U']);
		const result = await client.append(
			{ ...appendTarget(), udl: credit },
			[pngFile('one.png', 1), pngFile('two.png', 2)],
			owner,
			{ allowHighCost: true }
		);

		expect(Object.keys(expectedTags)).toEqual(
			expect.arrayContaining(['license', 'currency', 'derivation', 'commercial-use', 'data-model-training'])
		);
		for (const transaction of transactions.slice(0, 2)) {
			for (const [name, value] of Object.entries(expectedTags)) {
				expect(transaction.addTag).toHaveBeenCalledWith(name, value);
			}
		}
		const update = transactions[3];
		expect(update.addTag).toHaveBeenCalledWith('action', 'set');
		expect(update.addTag).not.toHaveBeenCalledWith('license', expect.anything());
		expect(result.collection.udl).toEqual(credit);
		expect(loadMintedCollections(store)[0].udl).toEqual(credit);
	});

	it('rejects malformed recorded license terms while quoting, before any upload', async () => {
		const { client, transactions } = signedCollectionClient(storage(), ['A', 'B', 'M', 'U']);
		const target = {
			...appendTarget(),
			udl: { derivation: { grant: 'bogus' } } as unknown as ReturnType<typeof udlTermsForPreset>,
		};

		await expect(client.estimateAppend(target, [pngFile('one.png', 1)])).rejects.toThrow('mint-udl-grant-invalid');
		await expect(client.append(target, [pngFile('one.png', 1)], owner, { allowHighCost: true })).rejects.toThrow(
			'mint-udl-grant-invalid'
		);
		expect(transactions.every((transaction) => !transaction.setSignature.mock.calls.length)).toBe(true);
	});

	describe('collection runs check the wallet before the first signature', () => {
		// Every transaction prices at 100 and the wallet holds 250, so each
		// per-transaction check passes on its own while the run as a whole
		// (3 assets + manifest + carrier/update = 500) is unaffordable.
		function shortWalletHarness(options: { balance?: string; activeAddress?: string } = {}) {
			const store = storage();
			const urls: string[] = [];
			const posts: string[] = [];
			const createTransaction = vi.fn(async () => {
				const transaction: any = { id: '', owner: '', chunks: { chunks: [{}] }, addTag: vi.fn() };
				transaction.setSignature = vi.fn((signature) => Object.assign(transaction, signature));
				transaction.toJSON = () => ({ id: transaction.id, owner: transaction.owner, tags: [] });
				return transaction;
			});
			let signed = 0;
			const sign = vi.fn(async () => ({
				id: String.fromCharCode(65 + signed++).repeat(43),
				owner: 'signed-owner',
				tags: [],
				signature: 'signed',
			}));
			const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
				const url = String(input);
				urls.push(url);
				if (init?.method === 'POST') {
					posts.push(url);
					return new Response('', { status: 200 });
				}
				return url.includes('/wallet/') ? new Response(options.balance ?? '250') : new Response('100');
			}) as typeof fetch;
			const client = new CollectionMintClient({
				arweave: {
					createTransaction,
					transactions: {},
					wallets: { ownerToAddress: vi.fn(async () => owner) },
				},
				fetch: fetchMock,
				storage: store,
				wallet: {
					getActiveAddress: vi.fn(async () => options.activeAddress ?? owner),
					sign,
				} as any,
			});
			const files = [1, 2, 3].map(
				(size) => new File([new Uint8Array(size)], `asset-${size}.png`, { type: 'image/png' })
			);
			return { client, createTransaction, files, posts, sign, store, urls };
		}

		const collection = {
			id: 'C'.repeat(43),
			manifestId: 'O'.repeat(43),
			owner,
			createdAt: 1,
			name: 'Happy agents',
			description: 'A collection',
			kind: 'images' as const,
			assets: [],
			total: 0,
		};

		it('rejects a collection mint the wallet cannot pay for in full', async () => {
			const harness = shortWalletHarness();
			const estimate = await harness.client.estimate({ name: 'Short', description: '', files: harness.files });
			expect(estimate.total).toBe(505n);

			await expect(
				harness.client.mint({ name: 'Short', description: '', files: harness.files }, owner, {
					allowHighCost: true,
				})
			).rejects.toThrow('mint-insufficient-balance');

			expect(harness.sign).not.toHaveBeenCalled();
			expect(harness.createTransaction).not.toHaveBeenCalled();
			expect(harness.posts).toEqual([]);
			expect(loadMintedAssets(harness.store)).toEqual([]);
			expect(loadMintedCollections(harness.store)).toEqual([]);
		});

		it('rejects an append the wallet cannot pay for once the target-priced update is included', async () => {
			// 3 assets + manifest = 404 would fit a 450 balance; the carrier update
			// priced against the collection target makes it 505.
			const harness = shortWalletHarness({ balance: '450' });
			const estimate = await harness.client.estimateAppend(collection, harness.files);
			expect(estimate.total).toBe(505n);

			await expect(
				harness.client.append(collection, harness.files, owner, { allowHighCost: true })
			).rejects.toThrow('mint-insufficient-balance');

			expect(harness.urls).toContain(`https://arweave.net/price/0/${collection.id}`);
			expect(harness.sign).not.toHaveBeenCalled();
			expect(harness.createTransaction).not.toHaveBeenCalled();
			expect(harness.posts).toEqual([]);
			expect(loadMintedAssets(harness.store)).toEqual([]);
		});

		it('still runs a collection mint whose balance covers the whole estimate exactly', async () => {
			const harness = shortWalletHarness({ balance: '505' });

			await harness.client.mint({ name: 'Exact', description: '', files: harness.files }, owner, {
				allowHighCost: true,
			});

			expect(harness.sign).toHaveBeenCalledTimes(5);
			expect(harness.posts).toHaveLength(5);
			expect(loadMintedCollections(harness.store)).toHaveLength(1);
			expect(loadMintedAssets(harness.store)).toEqual([]);
		});

		it.each(['mint', 'append'] as const)(
			'rejects %s for a switched wallet account before pricing anything',
			async (run) => {
				const harness = shortWalletHarness({ balance: '1000', activeAddress: 'X'.repeat(43) });

				await expect(
					run === 'mint'
						? harness.client.mint({ name: 'Switched', description: '', files: harness.files }, owner, {
								allowHighCost: true,
						  })
						: harness.client.append(collection, harness.files, owner, { allowHighCost: true })
				).rejects.toThrow('wallet-account-changed');

				expect(harness.urls).toEqual([]);
				expect(harness.sign).not.toHaveBeenCalled();
			}
		);
	});

	describe('a retry reuses transactions an earlier failed run already paid for', () => {
		// Every price is 1 winston and the wallet holds plenty. Sign call N returns
		// the id made of the Nth capital letter, so 'A'.repeat(43) is the first
		// signature; the calls listed in `rejectAt` are refused by the wallet.
		function retryHarness(rejectAt: number[]) {
			const store = storage();
			const created: any[] = [];
			const createTransaction = vi.fn(async (attributes: Record<string, unknown>) => {
				const transaction: any = { id: '', owner: '', attributes, chunks: { chunks: [{}] }, addTag: vi.fn() };
				transaction.setSignature = vi.fn((signature) => Object.assign(transaction, signature));
				transaction.toJSON = () => ({ id: transaction.id, owner: transaction.owner, tags: [] });
				created.push(transaction);
				return transaction;
			});
			let signed = 0;
			const sign = vi.fn(async () => {
				signed += 1;
				if (rejectAt.includes(signed)) throw new Error('User rejected the signature');
				return {
					id: String.fromCharCode(64 + signed).repeat(43),
					owner: 'signed-owner',
					tags: [],
					signature: 's',
				};
			});
			const urls: string[] = [];
			const options = {
				arweave: {
					createTransaction,
					transactions: {},
					wallets: { ownerToAddress: vi.fn(async () => owner) },
				},
				fetch: vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
					const url = String(input);
					urls.push(url);
					if (init?.method === 'POST') return new Response('', { status: 200 });
					return url.includes('/wallet/') ? new Response('1000') : new Response('1');
				}) as typeof fetch,
				storage: store,
				wallet: { getActiveAddress: vi.fn(async () => owner), sign } as any,
			};
			const typed = (type: string) =>
				created.filter((transaction) =>
					transaction.addTag.mock.calls.some((call: string[]) => call[0] === 'type' && call[1] === type)
				);
			const manifestAssets = () =>
				JSON.parse(String(typed('Collection-Manifest').at(-1)?.attributes.data)).assets as string[];
			const files = (count: number) =>
				Array.from(
					{ length: count },
					(_, index) => new File([new Uint8Array(index + 1)], `asset-${index + 1}.png`, { type: 'image/png' })
				);
			return { createTransaction, created, files, manifestAssets, options, sign, store, typed, urls };
		}
		const id = (letter: string) => letter.repeat(43);

		it('signs only the asset when the album artwork already landed', async () => {
			const harness = retryHarness([2]);
			const client = new AssetMintClient(harness.options);
			const input = {
				name: 'Permanent signal',
				description: '',
				file: new File([new Uint8Array(4)], 'signal.mp3', { type: 'audio/mpeg' }),
				artwork: new File([new Uint8Array(2)], 'cover.png', { type: 'image/png' }),
			};
			const onArtworkUploaded = vi.fn();

			await expect(client.mint(input, owner, { onArtworkUploaded })).rejects.toThrow();
			expect(onArtworkUploaded.mock.calls).toEqual([[id('A')]]);
			expect(await client.estimate({ ...input, artworkId: id('A') })).toEqual({
				assetReward: 2n,
				artworkReward: 0n,
				total: 2n,
				assetBytes: 4,
				artworkBytes: 0,
				transactionCount: 1,
			});

			const retry = await client.mint({ ...input, artworkId: id('A') }, owner, { onArtworkUploaded });

			expect(harness.sign).toHaveBeenCalledTimes(3);
			expect(harness.createTransaction).toHaveBeenCalledTimes(3);
			expect(harness.typed('Asset-Artwork')).toHaveLength(1);
			expect(harness.created.at(-1).addTag).toHaveBeenCalledWith('asset-artwork', id('A'));
			expect(onArtworkUploaded).toHaveBeenCalledOnce();
			expect(retry.asset).toMatchObject({ id: id('C'), artworkId: id('A') });
			expect(loadMintActivities(harness.store, owner)).toMatchObject([{ transactionIds: [id('A'), id('C')] }]);
		});

		it('rejects a reused artwork id on media that cannot carry artwork', () => {
			const file = new File([new Uint8Array(1)], 'still.png', { type: 'image/png' });
			expect(() => validateMintInput({ name: 'Still', description: '', file, artworkId: id('A') })).toThrow(
				'mint-artwork-audio-only'
			);
			const audio = new File([new Uint8Array(1)], 'signal.mp3', { type: 'audio/mpeg' });
			expect(() =>
				validateMintInput({ name: 'Signal', description: '', file: audio, artworkId: 'short' })
			).toThrow('mint-artwork-id-invalid');
		});

		it('mints only the remaining collection assets after asset 3 of 4 is rejected', async () => {
			const harness = retryHarness([3]);
			const client = new CollectionMintClient(harness.options);
			const input = { name: 'Signal set', description: '', files: harness.files(4) };
			const minted: Record<number, MintedAsset> = {};
			const onAssetMinted = (index: number, asset: MintedAsset) => void (minted[index] = asset);

			await expect(client.mint(input, owner, { allowHighCost: true, onAssetMinted })).rejects.toThrow();
			expect(Object.keys(minted)).toEqual(['0', '1']);
			expect(loadMintedAssets(harness.store).map((asset) => asset.id)).toEqual(
				expect.arrayContaining([id('A'), id('B')])
			);
			expect(await client.estimate(input, undefined, minted)).toMatchObject({
				assetCount: 4,
				transactionCount: 4,
				total: 8n,
			});

			const result = await client.mint(input, owner, { allowHighCost: true, minted, onAssetMinted });

			// Attempt one signed A, B and refused the third; the retry signs assets 3-4, the manifest and the process.
			expect(harness.sign).toHaveBeenCalledTimes(7);
			expect(harness.typed('Collection-Manifest')).toHaveLength(1);
			expect(harness.manifestAssets()).toEqual([id('A'), id('B'), id('D'), id('E')]);
			expect(result.collection.assets.map((asset) => asset.id)).toEqual([id('A'), id('B'), id('D'), id('E')]);
			expect(Object.keys(minted)).toEqual(['0', '1', '2', '3']);
			expect(loadMintedAssets(harness.store)).toEqual([]);
			expect(loadMintActivities(harness.store)).toEqual([]);
		});

		it('goes straight to the manifest when every asset landed before the manifest failed', async () => {
			const harness = retryHarness([4]);
			const client = new CollectionMintClient(harness.options);
			const input = { name: 'Signal set', description: '', files: harness.files(3) };
			const minted: Record<number, MintedAsset> = {};
			const onAssetMinted = (index: number, asset: MintedAsset) => void (minted[index] = asset);

			await expect(client.mint(input, owner, { allowHighCost: true, onAssetMinted })).rejects.toThrow();
			const createdBeforeRetry = harness.createTransaction.mock.calls.length;
			await client.mint(input, owner, { allowHighCost: true, minted, onAssetMinted });

			expect(harness.createTransaction.mock.calls.length - createdBeforeRetry).toBe(2);
			expect(harness.sign).toHaveBeenCalledTimes(6);
			expect(harness.manifestAssets()).toEqual([id('A'), id('B'), id('C')]);
			expect(loadMintedCollections(harness.store)[0]).toMatchObject({
				id: id('F'),
				manifestId: id('E'),
				total: 3,
			});
			expect(loadMintedAssets(harness.store)).toEqual([]);
		});

		it('holds paid progress outside caller state until the run fails', async () => {
			const harness = retryHarness([3, 5]);
			const client = new CollectionMintClient(harness.options);
			const input = { name: 'Signal set', description: '', files: harness.files(4) };
			const key = mintProgressKey(owner, { files: input.files });
			// Stands in for setCollectionProgress: the quote, signature count and
			// notice read this state, so a run must not write it while it is going.
			let state: MintProgress<MintedByIndex> | null = null;
			const commits: Array<MintProgress<MintedByIndex> | null> = [];
			const kept = (): MintedByIndex | undefined => reusableMintProgress(state, key);
			const commit = (paid: PendingMintProgress<MintedByIndex>) => {
				if (paid.progress) commits.push((state = paid.progress));
			};
			const run = async (rejected: boolean) => {
				const reused = kept();
				const paid = pendingMintProgress(key, reused);
				const stateDuringRun: unknown[] = [];
				const attempt = client.mint(input, owner, {
					allowHighCost: true,
					minted: reused,
					onAssetMinted: (index, asset) => {
						paid.record((value) => ({ ...value, [index]: asset }));
						stateDuringRun.push(state);
					},
				});
				if (rejected) await expect(attempt).rejects.toThrow();
				else await attempt;
				return { paid, stateDuringRun };
			};

			// First attempt: assets 1-2 land, asset 3 is refused. Nothing is committed while it runs.
			const first = await run(true);
			expect(first.stateDuringRun).toEqual([null, null]);
			expect(commits).toEqual([]);
			commit(first.paid);
			expect(Object.keys(kept() ?? {})).toEqual(['0', '1']);

			// Second attempt reuses 1-2, lands asset 3 and is refused at asset 4. The state it
			// started from stays put during the run, then gains asset 3 once it fails.
			const second = await run(true);
			expect(second.stateDuringRun).toEqual([commits[0]]);
			commit(second.paid);
			expect(Object.keys(kept() ?? {})).toEqual(['0', '1', '2']);
			expect(kept()?.[0]).toMatchObject({ id: id('A') });

			// Nothing new paid for: there is nothing to commit.
			const idle = pendingMintProgress(key, kept());
			expect(idle.progress).toBeNull();
			// Without a key (no wallet or files) progress is never recorded.
			const keyless = pendingMintProgress<MintedByIndex>('', undefined);
			keyless.record((value) => ({ ...value, ...kept() }));
			expect(keyless.progress).toBeNull();

			const last = await run(false);
			expect(last.stateDuringRun).toEqual([commits[1]]);
			expect(last.paid.progress?.value).toMatchObject({ 3: { id: id('F') } });
			expect(harness.manifestAssets()).toEqual([id('A'), id('B'), id('D'), id('F')]);
			expect(commits).toHaveLength(2);
		});

		it('appends only the files a failed append did not mint', async () => {
			const harness = retryHarness([2]);
			const client = new CollectionMintClient(harness.options);
			const collection = {
				id: 'C'.repeat(43),
				manifestId: 'O'.repeat(43),
				owner,
				createdAt: 1,
				name: 'Happy agents',
				description: 'A collection',
				kind: 'images' as const,
				assets: [],
				total: 0,
			};
			const files = harness.files(2);
			const minted: Record<number, MintedAsset> = {};
			const onAssetMinted = (index: number, asset: MintedAsset) => void (minted[index] = asset);

			await expect(
				client.append(collection, files, owner, { allowHighCost: true, onAssetMinted })
			).rejects.toThrow();
			expect(await client.estimateAppend(collection, files, undefined, minted)).toMatchObject({
				assetCount: 2,
				transactionCount: 3,
				total: 6n,
			});
			const result = await client.append(collection, files, owner, {
				allowHighCost: true,
				minted,
				onAssetMinted,
			});

			expect(harness.sign).toHaveBeenCalledTimes(5);
			expect(harness.manifestAssets()).toEqual([id('A'), id('C')]);
			expect(result).toMatchObject({ manifestId: id('D'), updateId: id('E'), collection: { total: 2 } });
			expect(loadMintedAssets(harness.store)).toEqual([]);
			expect(loadMintActivities(harness.store)).toEqual([]);
		});

		it('refuses kept assets another wallet minted before pricing anything', async () => {
			const harness = retryHarness([]);
			const client = new CollectionMintClient(harness.options);
			const stranger: MintedAsset = {
				id: id('Z'),
				name: 'Elsewhere',
				description: '',
				contentType: 'image/png',
				mediaId: id('Z'),
				owner: 'X'.repeat(43),
				createdAt: 1,
			};

			await expect(
				client.mint({ name: 'Signal set', description: '', files: harness.files(2) }, owner, {
					allowHighCost: true,
					minted: { 0: stranger },
				})
			).rejects.toThrow('mint-progress-owner-mismatch');
			expect(harness.urls).toEqual([]);
			expect(harness.sign).not.toHaveBeenCalled();
		});

		it('keys kept progress to the wallet, file identity, order and tagged fields', () => {
			const one = new File([new Uint8Array(1)], 'one.png', { type: 'image/png', lastModified: 1 });
			const two = new File([new Uint8Array(2)], 'two.png', { type: 'image/png', lastModified: 2 });
			const key = mintProgressKey(owner, { name: 'Set', files: [one, two] });
			const progress = { key, value: 'kept' };

			expect(
				mintProgressKey(owner, {
					name: 'Set',
					files: [new File([new Uint8Array(1)], 'one.png', { type: 'image/png', lastModified: 1 }), two],
				})
			).toBe(key);
			expect(reusableMintProgress(progress, key)).toBe('kept');
			for (const changed of [
				mintProgressKey('X'.repeat(43), { name: 'Set', files: [one, two] }),
				mintProgressKey(owner, { name: 'Set', files: [two, one] }),
				mintProgressKey(owner, { name: 'Renamed', files: [one, two] }),
				mintProgressKey(owner, {
					name: 'Set',
					files: [new File([new Uint8Array(1)], 'one.png', { type: 'image/png', lastModified: 9 }), two],
				}),
			]) {
				expect(changed).not.toBe(key);
				expect(reusableMintProgress(progress, changed)).toBeUndefined();
			}
			expect(reusableMintProgress(progress, '')).toBeUndefined();
			expect(reusableMintProgress(null, key)).toBeUndefined();
		});
	});

	describe('money-path guards stop a mint before it spends or records anything', () => {
		afterEach(() => {
			vi.useRealTimers();
		});

		// Every transaction prices at `price` and the wallet holds `balance`. POST /tx
		// answers each of `postStatuses` in turn, then 200. Sign call N returns the
		// Nth capital letter as its id; calls listed in `rejectSignAt` are refused.
		function moneyHarness(
			options: {
				price?: string;
				balance?: string;
				activeAddress?: string;
				signer?: string;
				postStatuses?: number[];
				rejectSignAt?: number[];
			} = {}
		) {
			const store = storage();
			const urls: string[] = [];
			const posts: string[] = [];
			const created: any[] = [];
			const createTransaction = vi.fn(async (attributes: Record<string, unknown>) => {
				const transaction: any = { id: '', owner: '', attributes, chunks: { chunks: [{}] }, addTag: vi.fn() };
				transaction.setSignature = vi.fn((signature) => Object.assign(transaction, signature));
				transaction.toJSON = () => ({ id: transaction.id, owner: transaction.owner, tags: [] });
				created.push(transaction);
				return transaction;
			});
			let signed = 0;
			const sign = vi.fn(async () => {
				signed += 1;
				if (options.rejectSignAt?.includes(signed)) throw new Error('User rejected the signature');
				return {
					id: String.fromCharCode(64 + signed).repeat(43),
					owner: 'signed-owner',
					tags: [],
					signature: 's',
				};
			});
			const statuses = [...(options.postStatuses ?? [])];
			const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
				const url = String(input);
				urls.push(url);
				if (init?.method === 'POST') {
					posts.push(url);
					return new Response('', { status: statuses.shift() ?? 200 });
				}
				if (url.startsWith('https://content.example/')) return new Response(new Uint8Array([7, 8, 9]));
				return url.includes('/wallet/')
					? new Response(options.balance ?? '1000')
					: new Response(options.price ?? '1');
			}) as typeof fetch;
			const clientOptions = {
				arweave: {
					createTransaction,
					transactions: {},
					wallets: { ownerToAddress: vi.fn(async () => options.signer ?? owner) },
				},
				fetch: fetchMock,
				gateway: 'https://gateway.example',
				permanentContentGateway: 'https://content.example',
				storage: store,
				wallet: { getActiveAddress: vi.fn(async () => options.activeAddress ?? owner), sign } as any,
			};
			const balanceChecks = () => urls.filter((url) => url.includes('/wallet/'));
			const typed = (type: string) =>
				created.filter((transaction) =>
					transaction.addTag.mock.calls.some((call: string[]) => call[0] === 'type' && call[1] === type)
				);
			return { balanceChecks, clientOptions, createTransaction, created, posts, sign, store, typed, urls };
		}

		const id = (letter: string) => letter.repeat(43);
		const image = () => new File([new Uint8Array(4)], 'signal.png', { type: 'image/png' });
		const mintInput = () => ({ name: 'Permanent signal', description: '', file: image() });
		const draft = {
			owner,
			name: 'Recovered signal',
			description: '',
			contentType: 'image/png',
			mediaId,
			createdAt: 123,
		};
		const collection = {
			id: 'C'.repeat(43),
			manifestId: 'O'.repeat(43),
			owner,
			createdAt: 1,
			name: 'Happy agents',
			description: 'A collection',
			kind: 'images' as const,
			assets: [],
			total: 0,
		};
		const fungibleInput = {
			name: 'Signal Token',
			description: '',
			ticker: 'SIG',
			wholeSupply: '1000',
			denomination: '12',
		};
		const overCeiling = (ORDINARY_MINT_COST_MAX_WINSTON + 1n).toString();
		const plentiful = (ORDINARY_MINT_COST_MAX_WINSTON * 10n).toString();

		/** Runs `promise` to completion while stepping the uploader's fake retry delays. */
		async function settleWithTimers<T>(promise: Promise<T>) {
			let done = false;
			const outcome = promise
				.then(
					(value) => ({ value } as { value: T; error?: undefined }),
					(error: unknown) => ({ error: error as Error } as { value?: undefined; error: Error })
				)
				.finally(() => {
					done = true;
				});
			for (let step = 0; !done; step += 1) {
				if (step > 200) throw new Error('mint did not settle');
				await new Promise((resolve) => setImmediate(resolve));
				await vi.advanceTimersByTimeAsync(250);
			}
			return outcome;
		}

		it('stops a mint the wallet cannot pay for before the wallet is asked to sign', async () => {
			const harness = moneyHarness({ price: '5', balance: '4' });
			const onTransaction = vi.fn();

			await expect(
				new AssetMintClient(harness.clientOptions).mint(mintInput(), owner, { onTransaction })
			).rejects.toThrow('mint-insufficient-balance');

			expect(harness.balanceChecks()).toEqual([`https://gateway.example/wallet/${owner}/balance`]);
			expect(harness.createTransaction).not.toHaveBeenCalled();
			expect(harness.sign).not.toHaveBeenCalled();
			expect(harness.posts).toEqual([]);
			expect(onTransaction).not.toHaveBeenCalled();
			expect(loadMintedAssets(harness.store)).toEqual([]);
			expect(loadMintActivities(harness.store)).toEqual([]);
		});

		it('mints when the balance covers the price exactly', async () => {
			const harness = moneyHarness({ price: '500', balance: '505' });

			await new AssetMintClient(harness.clientOptions).mint(mintInput(), owner);

			expect(harness.sign).toHaveBeenCalledOnce();
			expect(loadMintedAssets(harness.store)).toMatchObject([{ id: id('A') }]);
		});

		it.each(['mint', 'resume'] as const)(
			'asks for high-cost confirmation on %s before the balance check or any signature',
			async (run) => {
				const harness = moneyHarness({ price: overCeiling, balance: plentiful });
				const client = new AssetMintClient(harness.clientOptions);
				const attempt = (allowHighCost?: boolean) =>
					run === 'mint'
						? client.mint(mintInput(), owner, { allowHighCost })
						: client.resume(draft, owner, { allowHighCost });

				await expect(attempt()).rejects.toThrow('mint-high-cost-confirmation-required');
				expect(harness.balanceChecks()).toEqual([]);
				expect(harness.createTransaction).not.toHaveBeenCalled();
				expect(harness.sign).not.toHaveBeenCalled();
				expect(harness.posts).toEqual([]);

				// The same run goes ahead once the creator confirms the cost.
				await expect(attempt(true)).resolves.toMatchObject({ processId: id('A') });
				expect(harness.balanceChecks()).toHaveLength(1);
				expect(harness.sign).toHaveBeenCalledOnce();
			}
		);

		it('mints at exactly the ordinary cost ceiling without asking for confirmation', async () => {
			// 99,009,900,990 plus 1%, rounded up, is exactly the ceiling.
			const harness = moneyHarness({ price: '99009900990', balance: plentiful });

			await expect(new AssetMintClient(harness.clientOptions).mint(mintInput(), owner)).resolves.toMatchObject({
				processId: id('A'),
			});
		});

		it.each(['mint', 'append'] as const)(
			'asks for high-cost confirmation when the whole collection %s crosses the ceiling',
			async (run) => {
				// Each of the three transactions is under the ceiling on its own; together they are not.
				const harness = moneyHarness({
					price: (ORDINARY_MINT_COST_MAX_WINSTON / 2n).toString(),
					balance: plentiful,
				});
				const client = new CollectionMintClient(harness.clientOptions);
				const files = [image()];

				await expect(
					run === 'mint'
						? client.mint({ name: 'Costly', description: '', files }, owner)
						: client.append(collection, files, owner)
				).rejects.toThrow('mint-high-cost-confirmation-required');

				expect(harness.urls.length).toBeGreaterThan(0);
				expect(harness.balanceChecks()).toEqual([]);
				expect(harness.createTransaction).not.toHaveBeenCalled();
				expect(harness.sign).not.toHaveBeenCalled();
				expect(loadMintedCollections(harness.store)).toEqual([]);
			}
		);

		it.each(['mint', 'resume', 'mintFungible'] as const)(
			'refuses %s for a switched wallet account before pricing or signing',
			async (run) => {
				const harness = moneyHarness({ activeAddress: 'X'.repeat(43) });
				const client = new AssetMintClient(harness.clientOptions);

				await expect(
					run === 'mint'
						? client.mint(mintInput(), owner)
						: run === 'resume'
						? client.resume(draft, owner)
						: client.mintFungible(fungibleInput, owner)
				).rejects.toThrow('wallet-account-changed');

				expect(harness.urls).toEqual([]);
				expect(harness.sign).not.toHaveBeenCalled();
			}
		);

		it('does not post or record a mint the wallet signed with another account', async () => {
			const harness = moneyHarness({ signer: 'X'.repeat(43) });
			const onTransaction = vi.fn();

			await expect(
				new AssetMintClient(harness.clientOptions).mint(mintInput(), owner, { onTransaction })
			).rejects.toThrow('wallet-account-changed');

			expect(harness.sign).toHaveBeenCalledOnce();
			expect(harness.posts).toEqual([]);
			expect(onTransaction).not.toHaveBeenCalled();
			expect(loadMintedAssets(harness.store)).toEqual([]);
			expect(loadMintActivities(harness.store)).toEqual([]);
		});

		it('keeps no asset or activity when every POST attempt is refused', async () => {
			vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
			const harness = moneyHarness({ postStatuses: [400, 400, 400, 400] });

			const outcome = await settleWithTimers(new AssetMintClient(harness.clientOptions).mint(mintInput(), owner));

			expect(outcome.error?.message).toBe('mint-upload-400');
			expect(harness.posts).toEqual(Array(3).fill('https://gateway.example/tx'));
			expect(harness.sign).toHaveBeenCalledOnce();
			expect(loadMintedAssets(harness.store)).toEqual([]);
			expect(loadMintActivities(harness.store)).toEqual([]);
		});

		it('records the asset once a retried POST lands', async () => {
			vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
			const harness = moneyHarness({ postStatuses: [503] });

			const outcome = await settleWithTimers(new AssetMintClient(harness.clientOptions).mint(mintInput(), owner));

			expect(outcome.value).toMatchObject({ processId: id('A') });
			expect(harness.posts).toHaveLength(2);
			expect(loadMintedAssets(harness.store)).toMatchObject([{ id: id('A') }]);
			expect(loadMintActivities(harness.store, owner)).toMatchObject([{ transactionIds: [id('A')] }]);
		});

		it('reuses an uploaded token logo when the fungible process signature is refused', async () => {
			const harness = moneyHarness({ rejectSignAt: [2] });
			const client = new AssetMintClient(harness.clientOptions);
			const logo = new File([new Uint8Array([1, 2, 3])], 'logo.png', { type: 'image/png' });
			const onLogoUploaded = vi.fn();

			await expect(client.mintFungible(fungibleInput, owner, { logo, onLogoUploaded })).rejects.toThrow(
				'User rejected the signature'
			);
			expect(onLogoUploaded.mock.calls).toEqual([[id('A')]]);
			expect(loadMintActivities(harness.store)).toEqual([]);
			const createdBeforeRetry = harness.createTransaction.mock.calls.length;

			const retry = await client.mintFungible({ ...fungibleInput, logo: id('A') }, owner, {
				logo,
				onLogoUploaded,
			});

			expect(harness.createTransaction.mock.calls.length - createdBeforeRetry).toBe(1);
			expect(harness.sign).toHaveBeenCalledTimes(3);
			expect(harness.typed('Token-Logo')).toHaveLength(1);
			expect(harness.created.at(-1).addTag).toHaveBeenCalledWith('logo', id('A'));
			expect(onLogoUploaded).toHaveBeenCalledOnce();
			expect(retry).toMatchObject({ processId: id('C'), logo: id('A') });
			expect(loadMintActivities(harness.store, owner)).toMatchObject([{ transactionIds: [id('A'), id('C')] }]);
		});
	});

	it('explains the bytes and transaction count in a single-asset quote', async () => {
		const fetchMock = vi.fn(async () => new Response('3'));
		const estimate = await new AssetMintClient({ fetch: fetchMock as typeof fetch }).estimate({
			name: 'Signal',
			description: '',
			file: new File([new Uint8Array(4)], 'signal.mp3', { type: 'audio/mpeg' }),
			artwork: new File([new Uint8Array(2)], 'cover.png', { type: 'image/png' }),
		});

		expect(estimate).toEqual({
			assetReward: 4n,
			artworkReward: 4n,
			total: 8n,
			assetBytes: 4,
			artworkBytes: 2,
			transactionCount: 2,
		});
	});

	it('uploads one atomic process transaction through the chunk uploader', async () => {
		const makeTransaction = (chunkCount: number) => {
			const transaction: any = {
				id: '',
				owner: '',
				data: new Uint8Array(1),
				chunks: { chunks: Array.from({ length: chunkCount }, () => ({})) },
				addTag: vi.fn(),
			};
			transaction.setSignature = vi.fn((signature) => Object.assign(transaction, signature));
			transaction.toJSON = () => ({ id: transaction.id, owner: transaction.owner, data: '' });
			return transaction;
		};
		const asset = makeTransaction(2);
		let uploadComplete = false;
		const uploadChunk = vi.fn(async () => {
			uploadComplete = true;
		});
		const getUploader = vi.fn(async () => ({
			get isComplete() {
				return uploadComplete;
			},
			uploadChunk,
		}));
		const posted: string[] = [];
		const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.includes('/price/')) return new Response('1');
			if (url.includes('/wallet/')) return new Response('100');
			if (init?.method === 'POST') posted.push(url);
			return new Response('', { status: 200 });
		});
		const client = new AssetMintClient({
			arweave: {
				createTransaction: vi.fn().mockResolvedValueOnce(asset),
				transactions: { getUploader },
				wallets: { ownerToAddress: vi.fn(async () => owner) },
			},
			fetch: fetchMock as typeof fetch,
			storage: storage(),
			wallet: {
				getActiveAddress: vi.fn(async () => owner),
				sign: vi.fn().mockResolvedValueOnce({
					id: processId,
					owner: 'signed-owner',
					reward: '1',
					tags: [],
					signature: 'asset',
				}),
			} as any,
		});

		const result = await client.mint(
			{
				name: 'Large signal',
				description: '',
				file: new File([new Uint8Array(300_000)], 'large-signal.png', { type: 'image/png' }),
				udl: { dataModelTraining: { grant: 'allowed' } },
			},
			owner
		);

		expect(getUploader).toHaveBeenCalledWith(asset);
		expect(asset.addTag).toHaveBeenCalledWith('content-type', 'image/png');
		expect(asset.addTag).toHaveBeenCalledWith('device', 'process@1.0');
		expect(asset.addTag).toHaveBeenCalledWith('license', UDL_LICENSE_ID);
		expect(asset.addTag).toHaveBeenCalledWith('data-model-training', 'Allowed');
		expect(asset.addTag).not.toHaveBeenCalledWith('collection', expect.anything());
		expect(asset.addTag).not.toHaveBeenCalledWith('asset-content-type', expect.anything());
		expect(asset.addTag).toHaveBeenCalledWith('hint-ui-style', 'non-fungible');
		expect(asset.addTag).not.toHaveBeenCalledWith('asset-type', expect.anything());
		expect(asset.addTag).not.toHaveBeenCalledWith('app-name', expect.anything());
		expect(asset.addTag).not.toHaveBeenCalledWith('app-version', expect.anything());
		expect(asset.addTag).not.toHaveBeenCalledWith('date-created', expect.anything());
		expect(asset.addTag).not.toHaveBeenCalledWith('asset-data', expect.anything());
		expect(asset.setSignature).toHaveBeenCalledWith(expect.objectContaining({ id: processId, signature: 'asset' }));
		expect(uploadChunk).toHaveBeenCalledOnce();
		expect(posted).toEqual([]);
		expect(result).toMatchObject({ mediaId: processId, processId, asset: { id: processId, mediaId: processId } });
	});

	it('finishes a legacy split-upload draft as a self-contained atomic asset', async () => {
		const asset: any = { id: '', owner: '', chunks: { chunks: [{}] }, addTag: vi.fn() };
		asset.setSignature = vi.fn((signature) => Object.assign(asset, signature));
		asset.toJSON = () => ({ id: asset.id, owner: asset.owner, tags: [] });
		const createTransaction = vi.fn(async () => asset);
		const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url === `https://content.example/${mediaId}`) return new Response(new Uint8Array([7, 8, 9]));
			if (url.includes('/price/')) return new Response('1');
			if (url.includes('/wallet/')) return new Response('100');
			if (init?.method === 'POST') return new Response('', { status: 200 });
			return new Response('', { status: 404 });
		});
		const client = new AssetMintClient({
			arweave: {
				createTransaction,
				transactions: {},
				wallets: { ownerToAddress: vi.fn(async () => owner) },
			},
			fetch: fetchMock as typeof fetch,
			gateway: 'https://gateway.example',
			permanentContentGateway: 'https://content.example',
			storage: storage(),
			wallet: {
				getActiveAddress: vi.fn(async () => owner),
				sign: vi.fn(async () => ({
					id: processId,
					owner: 'signed-owner',
					tags: [],
					signature: 'asset',
				})),
			} as any,
		});

		const result = await client.resume(
			{
				owner,
				name: 'Recovered signal',
				description: '',
				contentType: 'image/png',
				mediaId,
				createdAt: 123,
			},
			owner
		);

		expect(createTransaction).toHaveBeenCalledWith({ data: new Uint8Array([7, 8, 9]), reward: '2' }, 'use_wallet');
		expect(asset.addTag).not.toHaveBeenCalledWith('asset-data', expect.anything());
		expect(result).toMatchObject({ mediaId: processId, processId, asset: { id: processId, mediaId: processId } });
	});

	it('uploads album artwork and records its transaction on the audio asset process', async () => {
		const artworkId = 'A'.repeat(43);
		const transaction = () => {
			const held: any = { id: '', owner: '', chunks: { chunks: [{}] }, addTag: vi.fn() };
			held.setSignature = vi.fn((signature) => Object.assign(held, signature));
			held.toJSON = () => ({ id: held.id, owner: held.owner, tags: [] });
			return held;
		};
		const artwork = transaction();
		const asset = transaction();
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes('/price/')) return new Response('1');
			if (url.includes('/wallet/')) return new Response('100');
			return new Response('', { status: 200 });
		});
		const store = storage();
		const onTransaction = vi.fn();
		const client = new AssetMintClient({
			arweave: {
				createTransaction: vi.fn().mockResolvedValueOnce(artwork).mockResolvedValueOnce(asset),
				transactions: {},
				wallets: { ownerToAddress: vi.fn(async () => owner) },
			},
			fetch: fetchMock as typeof fetch,
			gateway: 'https://gateway.example',
			permanentContentGateway: 'https://content.example',
			storage: store,
			computeGateway: 'https://compute.example',
			wallet: {
				getActiveAddress: vi.fn(async () => owner),
				sign: vi
					.fn()
					.mockResolvedValueOnce({ id: artworkId, owner: 'signed-owner', tags: [], signature: 'artwork' })
					.mockResolvedValueOnce({ id: processId, owner: 'signed-owner', tags: [], signature: 'asset' }),
			} as any,
		});

		const result = await client.mint(
			{
				name: 'Permanent signal',
				description: '',
				file: new File([new Uint8Array([1])], 'signal.mp3', { type: 'audio/mpeg' }),
				artwork: new File([new Uint8Array([2])], 'cover.jpg', { type: 'image/jpeg' }),
				artist: 'Kite Array',
				album: 'Long Orbit',
				duration: 125,
			},
			owner,
			{ onTransaction }
		);

		expect(artwork.addTag).toHaveBeenCalledWith('type', 'Asset-Artwork');
		expect(asset.addTag).toHaveBeenCalledWith('content-type', 'audio/mpeg');
		expect(asset.addTag).toHaveBeenCalledWith('asset-artwork', artworkId);
		expect(asset.addTag).toHaveBeenCalledWith('artist', 'Kite Array');
		expect(asset.addTag).toHaveBeenCalledWith('album', 'Long Orbit');
		expect(asset.addTag).toHaveBeenCalledWith('duration', '125');
		expect(asset.addTag).not.toHaveBeenCalledWith('asset-data', expect.anything());
		expect(onTransaction.mock.calls).toEqual([
			[{ id: artworkId, label: 'Artwork transaction' }],
			[{ id: processId, label: 'Asset transaction' }],
		]);
		expect(result.asset).toMatchObject({
			contentType: 'audio/mpeg',
			media: `https://content.example/${processId}`,
			mediaId: processId,
			image: `https://content.example/${artworkId}`,
			artworkId,
			artist: 'Kite Array',
			album: 'Long Orbit',
			duration: 125,
		});
		expect(loadMintActivities(store, owner)).toMatchObject([
			{
				phase: 'accepted',
				transactionIds: [artworkId, processId],
				arweaveGateway: 'https://gateway.example',
				computeGateway: 'https://compute.example',
			},
		]);
	});

	it('validates fungible token fields and image-only logos', () => {
		const input = {
			name: 'Signal Token',
			description: '',
			ticker: 'SIG',
			wholeSupply: '42622000',
			denomination: '3',
		};
		expect(() => validateFungibleMintInput(input)).not.toThrow();
		expect(fungibleAtomicSupply(input.wholeSupply, input.denomination)).toBe('42622000000');
		expect(fungibleAtomicSupply('1', '0')).toBe('1');
		expect(fungibleAtomicSupply('900719925474099', '12')).toBe('900719925474099000000000000');
		expect(fungibleAtomicSupply(MAX_FUNGIBLE_WHOLE_SUPPLY.toString(), '12')).toBe('1000000000000000000000000000');
		expect(fungibleAtomicSupply(MAX_FUNGIBLE_WHOLE_SUPPLY.toString(), '0')).toBe(
			MAX_FUNGIBLE_WHOLE_SUPPLY.toString()
		);
		expect(() => fungibleAtomicSupply((MAX_FUNGIBLE_WHOLE_SUPPLY + 1n).toString(), '0')).toThrow(
			'mint-supply-too-large'
		);
		expect(fungibleMintProcessTags(input, owner)).toMatchObject({
			'hint-ui-style': 'fungible',
			'initial-holder': owner,
			'total-supply': '42622000000',
			denomination: '3',
			ticker: 'SIG',
		});
		expect(fungibleMintProcessTags(input, owner)).not.toHaveProperty('collection');
		expect(fungibleMintProcessTags(input, owner)).not.toHaveProperty('app-name');
		expect(fungibleMintProcessTags(input, owner)).not.toHaveProperty('app-version');
		expect(fungibleMintProcessTags(input, owner)).not.toHaveProperty('asset-type');
		expect(() => fungibleAtomicSupply('1.5', '3')).toThrow('mint-supply-invalid');
		expect(() => fungibleAtomicSupply('1', '256')).toThrow('mint-denomination-invalid');
		expect(() =>
			validateFungibleLogo(new File([new Uint8Array([1])], 'logo.png', { type: 'image/png' }))
		).not.toThrow();
		expect(() => validateFungibleLogo(new File([new Uint8Array([1])], 'logo.mp3', { type: 'audio/mpeg' }))).toThrow(
			'mint-logo-type-unsupported'
		);
		expect(() =>
			validateFungibleLogo(new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'logo.png', { type: 'image/png' }))
		).toThrow('mint-logo-size-invalid');
	});

	it('quotes and uploads a selected logo before the fungible process', async () => {
		const logoId = 'L'.repeat(43);
		const logoFile = new File([new Uint8Array([1, 2, 3])], 'logo.png', { type: 'image/png' });
		const input = {
			name: 'Signal Token',
			description: '',
			ticker: 'SIG',
			wholeSupply: '1000',
			denomination: '12',
		};
		const transaction = () => {
			const held: any = { id: '', owner: '', chunks: { chunks: [{}] }, addTag: vi.fn() };
			held.setSignature = vi.fn((signature) => Object.assign(held, signature));
			held.toJSON = () => ({ id: held.id, owner: held.owner, tags: [] });
			return held;
		};
		const logoTransaction = transaction();
		const processTransaction = transaction();
		const createTransaction = vi
			.fn()
			.mockResolvedValueOnce(logoTransaction)
			.mockResolvedValueOnce(processTransaction);
		const fetchMock = vi.fn(async (request: RequestInfo | URL) => {
			const url = String(request);
			if (url.includes('/price/')) return new Response('5');
			if (url.includes('/wallet/')) return new Response('100');
			return new Response('', { status: 200 });
		});
		const store = storage();
		const client = new AssetMintClient({
			arweave: {
				createTransaction,
				transactions: {},
				wallets: { ownerToAddress: vi.fn(async () => owner) },
			},
			fetch: fetchMock as typeof fetch,
			gateway: 'https://gateway.example',
			permanentContentGateway: 'https://content.example',
			storage: store,
			computeGateway: 'https://compute.example',
			wallet: {
				getActiveAddress: vi.fn(async () => owner),
				sign: vi
					.fn()
					.mockResolvedValueOnce({ id: logoId, owner: 'signed-owner', tags: [], signature: 'logo' })
					.mockResolvedValueOnce({ id: processId, owner: 'signed-owner', tags: [], signature: 'process' }),
			} as any,
		});

		await expect(client.estimateFungible(input, logoFile)).resolves.toMatchObject({
			processReward: 6n,
			logoReward: 6n,
			reward: 12n,
			transactionCount: 2,
		});
		const phases: string[] = [];
		const uploaded: string[] = [];
		const published: Array<{ id: string; label: string }> = [];
		const result = await client.mintFungible(input, owner, {
			logo: logoFile,
			onLogoUploaded: (id) => uploaded.push(id),
			onPhase: (phase) => phases.push(phase),
			onTransaction: (transaction) => published.push(transaction),
		});

		expect(createTransaction).toHaveBeenNthCalledWith(
			1,
			{ data: new Uint8Array([1, 2, 3]), reward: '6' },
			'use_wallet'
		);
		expect(logoTransaction.addTag).toHaveBeenCalledWith('content-type', 'image/png');
		expect(logoTransaction.addTag).toHaveBeenCalledWith('type', 'Token-Logo');
		expect(processTransaction.addTag).toHaveBeenCalledWith('logo', logoId);
		expect(processTransaction.addTag).toHaveBeenCalledWith('hint-ui-style', 'fungible');
		expect(processTransaction.addTag).not.toHaveBeenCalledWith('collection', expect.anything());
		expect(processTransaction.addTag).toHaveBeenCalledWith('total-supply', '1000000000000000');
		expect(createTransaction).toHaveBeenNthCalledWith(
			2,
			{ data: expect.stringContaining('"name":"Signal Token"'), reward: '6' },
			'use_wallet'
		);
		expect(phases).toEqual(['signing-logo', 'uploading-logo', 'signing', 'uploading']);
		expect(uploaded).toEqual([logoId]);
		expect(published).toEqual([
			{ id: logoId, label: 'Token logo' },
			{ id: processId, label: 'Fungible token' },
		]);
		expect(result).toMatchObject({
			processId,
			logo: logoId,
			ticker: 'SIG',
			wholeSupply: '1000',
			atomicSupply: '1000000000000000',
		});
		expect(loadMintActivities(store, owner)).toMatchObject([
			{
				asset: {
					contentType: 'application/x.arweave-token',
					image: `https://content.example/${logoId}`,
					ticker: 'SIG',
				},
				transactionIds: [logoId, processId],
				arweaveGateway: 'https://gateway.example',
				computeGateway: 'https://compute.example',
			},
		]);
	});
});

describe('mint high-cost gate', () => {
	const highPrice = '100000000001';
	const draft = {
		owner,
		name: 'Long recording',
		description: '',
		contentType: 'audio/mpeg',
		mediaId,
		createdAt: 123,
	};
	const gatedClients = () => {
		const sign = vi.fn();
		const createTransaction = vi.fn();
		const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (init?.method === 'POST') return new Response('', { status: 200 });
			if (url === `https://content.example/${mediaId}`) return new Response(new Uint8Array([1, 2, 3]));
			if (url.includes('/price/')) return new Response(highPrice);
			if (url.includes('/wallet/')) return new Response('1000000000000000');
			return new Response('', { status: 404 });
		});
		const options = {
			arweave: {
				createTransaction,
				transactions: {},
				wallets: { ownerToAddress: vi.fn(async () => owner) },
			},
			fetch: fetchMock as typeof fetch,
			gateway: 'https://gateway.example',
			permanentContentGateway: 'https://content.example',
			storage: storage(),
			wallet: { getActiveAddress: vi.fn(async () => owner), sign } as any,
		};
		const posted = () => fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST');
		return {
			asset: new AssetMintClient(options),
			collection: new CollectionMintClient(options),
			createTransaction,
			posted,
			sign,
		};
	};
	const image = () => new File([new Uint8Array([1])], 'signal.png', { type: 'image/png' });

	it('rejects a fresh, resumed, collection or append mint above 0.1 AR before any wallet prompt', async () => {
		const clients = gatedClients();
		const collection = {
			id: 'C'.repeat(43),
			manifestId: 'O'.repeat(43),
			owner,
			createdAt: 1,
			name: 'Happy agents',
			description: '',
			kind: 'images' as const,
			assets: [],
			total: 0,
		};

		await expect(clients.asset.mint({ name: 'Signal', description: '', file: image() }, owner)).rejects.toThrow(
			'mint-high-cost-confirmation-required'
		);
		await expect(clients.asset.resume(draft, owner)).rejects.toThrow('mint-high-cost-confirmation-required');
		await expect(
			clients.collection.mint({ name: 'Happy agents', description: '', files: [image()] }, owner)
		).rejects.toThrow('mint-high-cost-confirmation-required');
		await expect(clients.collection.append(collection, [image()], owner)).rejects.toThrow(
			'mint-high-cost-confirmation-required'
		);

		expect(clients.sign).not.toHaveBeenCalled();
		expect(clients.createTransaction).not.toHaveBeenCalled();
		expect(clients.posted()).toEqual([]);
	});

	it('prices a saved draft re-upload from the reported media size without downloading it', async () => {
		const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url === `https://content.example/${mediaId}` && init?.method === 'HEAD')
				return new Response(null, { headers: { 'content-length': '52428800' } });
			if (url === 'https://gateway.example/price/52428800') return new Response(highPrice);
			return new Response('', { status: 404 });
		});
		const client = new AssetMintClient({
			fetch: fetchMock as typeof fetch,
			gateway: 'https://gateway.example',
			permanentContentGateway: 'https://content.example',
			storage: storage(),
		});

		await expect(client.estimateResume(draft)).resolves.toEqual({
			assetReward: 101_000_000_002n,
			assetBytes: 52_428_800,
		});
		expect(fetchMock.mock.calls.map(([input, init]) => [String(input), init?.method])).toEqual([
			[`https://content.example/${mediaId}`, 'HEAD'],
			['https://gateway.example/price/52428800', undefined],
		]);
	});

	it('does not price a draft whose media size is missing or over the media limit', async () => {
		const client = (headers: Record<string, string>, status = 200) =>
			new AssetMintClient({
				fetch: vi.fn(async () => new Response(null, { status, headers })) as typeof fetch,
				gateway: 'https://gateway.example',
				permanentContentGateway: 'https://content.example',
				storage: storage(),
			});

		await expect(client({}).estimateResume(draft)).rejects.toThrow('mint-media-invalid');
		await expect(client({ 'content-length': String(101 * 1024 * 1024) }).estimateResume(draft)).rejects.toThrow(
			'mint-media-invalid'
		);
		await expect(client({}, 404).estimateResume(draft)).rejects.toThrow('mint-media-unavailable-404');
	});
});
