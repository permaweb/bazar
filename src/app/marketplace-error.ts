/** Inline copy for an NFT listing price above MAXIMUM_ASSET_OFFER_PRICE (order-matching). */
export const ASSET_OFFER_PRICE_CAP_ERROR = 'Enter a price no higher than 66,000,000 AR.';
/** Inline copy for a fungible lot whose total (quantity x unit price) is above the cap. */
export const ASSET_OFFER_TOTAL_CAP_ERROR =
	'The listing total is above the 66,000,000 AR maximum. Lower the quantity or the unit price.';

const FRIENDLY_ERRORS: Record<string, string> = {
	'asset-offer-asking-too-high':
		'The listing price is above the 66,000,000 AR maximum. No transaction was submitted. Enter a lower price.',
	'invalid-asset-offer-asking': 'Enter a listing price of at least 0.000000000001 AR. No transaction was submitted.',
	'wallet-sign-unavailable': 'Connect an Arweave wallet that can sign transactions. No transaction was submitted.',
	'wallet-returned-unsigned-transaction':
		'Your wallet did not return a signed transaction. No transaction was submitted. Approve the request in your wallet, then try again.',
	'wallet-returned-invalid-signature':
		'Your wallet returned a signature that does not verify for this transaction. No transaction was submitted. Reconnect your wallet, then try again.',
	'wallet-modified-transaction-fields':
		'The signed transaction’s recipient, amount, fee or tags differ from what Bazar asked your wallet to sign, so Bazar did not submit it. Try again, or use a different wallet if this repeats.',
	'wallet-modified-transaction-data':
		'The signed transaction carries data Bazar did not ask your wallet to sign, so Bazar did not submit it. Try again, or use a different wallet if this repeats.',
	'asset-purchase-registration-fee-too-high':
		'This listing requires a reservation fee above Bazar’s purchase limit. The seller needs to relist the asset with a lower fee.',
	'asset-purchase-invalid-registration-fee':
		'This listing has an invalid reservation fee. The seller needs to correct the listing before it can be purchased.',
	'browser-storage-full':
		'Bazar could not safely save this operation because this browser’s site storage is full. Bazar already cleared its rebuildable caches, but more space is required. Free storage for this site, then continue from the status shown here.',
	'collection-indexes-unavailable':
		'No collection index could be read from Arweave. Check your connection and retry.',
	'asset-purchase-insufficient-funds-after-signing':
		'This wallet does not have enough AR for the transaction and network fee. Add AR, then continue the transaction saved in this browser with the same wallet.',
	'asset-purchase-insufficient-funds':
		'This wallet does not have enough AR for the network reward. No transaction was submitted.',
	'listing-status-unavailable': 'Bazar could not check the saved listing. Resume to check again.',
	'transaction-propagation-timeout':
		'The sampled observers did not reach the required propagation quorum in time. The signed transaction remains saved in this browser; return with the same wallet and retained browser data to continue checking it.',
	'transaction-observers-unavailable':
		'Bazar cannot verify this transaction from here: it reaches fewer Arweave observers than a confirmation needs (the selected gateway, plus Arweave’s own nodes through a relay-capable AO peer). The signed transaction remains saved in this browser; open Bazar with a relay-capable AO peer, or return later with the same wallet and retained browser data to continue checking it.',
	'asset-state-timeout':
		'The sampled observers report the transaction as confirmed, but the configured AO peers have not applied it yet. Continue to keep checking live state.',
	'asset-state-read-timeout':
		'The configured AO peers did not return live state within 45 seconds. No transaction was prepared or sent. Retry, or review the AO Core settings in the header.',
	'asset-order-reservation-expired':
		'The reservation window passed before the seller payment was dispatched. No seller payment was sent. The stale recovery has been cleared; start a new purchase if the listing is still available.',
	'asset-order-reservation-rejected':
		'The reservation was not active when the token process reached its transaction. It may have lost a race or been rejected by the token process. No seller payment was sent. The stale recovery has been cleared; review the current listing before trying again.',
	'wallet-account-changed':
		'The connected wallet changed after signing. Reconnect the original signer to continue the transaction saved in this browser.',
	'wallet-recovery-conflict':
		'Another signed action is already pending for this asset. Resume that action before starting a new one.',
	'wallet-operation-lock-unavailable':
		'This browser cannot safely coordinate wallet approvals across tabs. Use a current browser with Web Locks support to trade.',
	'market-state-changed':
		'The owner or listing changed since it was last checked. Close this dialog and review the updated market state before approving anything.',
	'asset-balance-state-unavailable':
		'The configured AO routes returned token and order state without a complete holder balance table. Bazar did not ask the wallet to approve a new purchase, listing, cancellation, or transfer. Retry after complete state is available; existing signed actions remain resumable.',
	'asset-balance-proof-unavailable':
		'The exact scheduled action was found, but the configured AO routes did not return complete holder balances for its before-and-after state. Bazar cannot safely decide whether it applied. The signed transaction remains saved in this browser; retry after complete balance state is available.',
	'asset-pending-listing-check-unavailable':
		'Bazar could not check Arweave for another recent listing transaction, so it did not ask your wallet to sign. Retry shortly.',
	'registration-not-found':
		'The exact reservation is already signed and submitted, but Bazar could not verify it across the required Arweave observers and live asset state during this check. Bazar will keep checking it automatically without signing again.',
	'registration not found':
		'The exact reservation is already signed and submitted, but Bazar could not verify it across the required Arweave observers and live asset state during this check. Bazar will keep checking it automatically without signing again.',
	'payment-not-found':
		'The exact seller payment was submitted, but Bazar could not verify it across the required Arweave observers and live asset state during this check. Bazar will keep checking it automatically without paying again.',
	'payment not found':
		'The exact seller payment was submitted, but Bazar could not verify it across the required Arweave observers and live asset state during this check. Bazar will keep checking it automatically without paying again.',
	'fungible-transfer-rejected':
		'This transfer reached its exact token schedule slot, but live state proves it was not applied. No tokens moved. Review the current balance before trying again.',
	'fungible-transfer-proof-mismatch':
		'The configured AO peers returned incomplete scheduler proof for this transfer. The signed transaction is saved in this browser; continue it here, or review the AO Core settings in the header.',
	'asset-cancel-rejected':
		'This cancellation reached its exact schedule slot, but live state proves it was not applied. The listing changed first. Review the current order book before trying again.',
	'asset-cancel-proof-mismatch':
		'The configured AO peers returned incomplete scheduler proof for this cancellation. The signed transaction is saved in this browser; continue it here, or review the AO Core settings in the header.',
	'asset-offer-rejected':
		'This listing reached its exact schedule slot, but live state proves the token process did not apply it. The listing was not created and nothing is locked. Its signed transaction was discarded; review your current balance before listing again.',
	'asset-offer-proof-mismatch':
		'The configured AO peers returned incomplete scheduler proof for this listing. The signed transaction is saved in this browser; continue it here, or review the AO Core settings in the header.',
	'asset-purchase-rejected':
		'The exact seller payment reached this asset’s schedule, but the token transfer was not applied. The permanent payment evidence remains saved for review.',
	'asset-purchase-proof-mismatch':
		'The configured AO peers returned incomplete scheduler proof for this purchase. Both transaction IDs remain saved in this browser; continue here, or review the AO Core settings in the header.',
	'asset-payment-id-missing':
		'This purchase recovery does not contain its exact seller-payment ID, so Bazar cannot prove settlement safely.',
	'asset-action-starting-slot-unavailable':
		'The configured AO peers did not expose an exact process slot, so Bazar did not ask the wallet to approve this action. Retry, or review the AO Core settings in the header.',
	'asset-action-recovery-baseline-missing':
		'This older signed action has no exact process-slot baseline, so Bazar cannot reliably infer its outcome from aggregate state. The signed transaction remains saved in this browser for review.',
	'transaction-dispatch-rejected':
		'The submission gateway rejected this exact signed transaction, so Bazar has no evidence that Arweave accepted it. Discard it before asking your wallet to sign a corrected replacement.',
	'registration-dispatch-rejected':
		'The submission gateway rejected the signed reservation. No seller payment was sent. Review the current listing before signing a replacement.',
	'payment-dispatch-rejected':
		'The submission gateway rejected the signed seller payment. The reservation may still be active; continue to recheck it and sign only a replacement payment if needed.',
};

export type PurchaseQuoteFailure = { message: string; retryable: boolean };

export function purchaseQuoteFailure(error: unknown): PurchaseQuoteFailure {
	const value = error instanceof Error ? error.message : String(error);
	if (/^asset-purchase-(?:registration-fee-too-high|invalid-registration-fee)$/.test(value)) {
		return { message: marketplaceErrorMessage(error), retryable: false };
	}
	if (/wallet-balance/.test(value)) {
		return {
			message: 'Your AR balance could not be checked. Retry the cost check before buying.',
			retryable: true,
		};
	}
	if (/transaction-price/.test(value)) {
		return {
			message: 'Arweave network fees are unavailable. Retry the cost check before buying.',
			retryable: true,
		};
	}
	return {
		message: 'Purchase costs could not be checked. Check your connection and try again. No payment has been sent.',
		retryable: true,
	};
}

export function marketplaceErrorMessage(error: unknown): string {
	const value = error instanceof Error ? error.message : String(error);
	const code = error && typeof error === 'object' ? String((error as { code?: unknown }).code ?? '') : '';
	return FRIENDLY_ERRORS[code] ?? FRIENDLY_ERRORS[value] ?? value.replaceAll('-', ' ');
}

export type MarketplaceOperationFailure =
	| 'market-state-changed'
	| 'transaction-not-sent'
	| 'transaction-rejected'
	| 'other';

export function marketplaceCodedError(code: string, message = code): Error & { code: string } {
	return Object.assign(new Error(message), { code });
}

export function marketplaceOperationFailure(error: unknown): MarketplaceOperationFailure {
	const value = error instanceof Error ? error.message : String(error);
	const code = error && typeof error === 'object' ? String((error as { code?: unknown }).code ?? '') : '';
	if (value === 'market-state-changed') return 'market-state-changed';
	if (code === 'transaction-dispatch-not-sent') return 'transaction-not-sent';
	return [
		'fungible-transfer-rejected',
		'asset-cancel-rejected',
		'asset-offer-rejected',
		'asset-purchase-rejected',
		'asset-order-reservation-rejected',
		'asset-order-reservation-expired',
	].includes(value) ||
		['transaction-dispatch-rejected', 'registration-dispatch-rejected', 'payment-dispatch-rejected'].includes(code)
		? 'transaction-rejected'
		: 'other';
}

/**
 * Purchase failure codes that prove the scheduled seller payment can never
 * apply, so rechecking its saved receipts cannot complete the purchase.
 * 'asset-purchase-proof-mismatch' is deliberately absent: it means the peers
 * returned incomplete scheduler proof, and its copy (like the cancel and
 * transfer proof mismatches) keeps both transaction IDs to continue later.
 */
const TERMINAL_PURCHASE_FAILURE_CODES: ReadonlySet<string> = new Set(['asset-purchase-rejected']);

export function isTerminalPurchaseFailureCode(code: string | null | undefined): boolean {
	return TERMINAL_PURCHASE_FAILURE_CODES.has(code ?? '');
}

/** Operations that sign one prepared transaction; purchases recover through their own flow. */
export type SignedOperationKind = 'sell' | 'cancel' | 'transfer';

const SIGNED_OPERATION_NOUN: Record<SignedOperationKind, string> = {
	sell: 'listing',
	cancel: 'cancellation',
	transfer: 'transfer',
};

/** Shown when a signature was saved but its dispatch never left ('transaction-not-sent'). */
export const NOT_SENT_RECOVERY_NOTE = 'No transaction was submitted. Retry this signature or discard it to start over.';

/** Not-sent recovery copy named for the operation that was signed, shared by the NFT and token dialogs. */
export function notSentRecoveryCopy(kind: SignedOperationKind) {
	const noun = SIGNED_OPERATION_NOUN[kind];
	return {
		retry: `Retry ${noun}`,
		discard: `Discard ${noun}`,
		changed: `This saved ${noun} changed in another tab. Close this panel and review the active action.`,
	};
}

export type MarketplaceRequestSource = 'compute' | 'index';
export type MarketplaceFailureKind = 'rate-limited' | 'unavailable';

export function marketplaceFailureKind(error: unknown): MarketplaceFailureKind {
	const value = error instanceof Error ? error.message : String(error);
	return /(?:^|[-\s])429(?:\b|$)/i.test(value) ? 'rate-limited' : 'unavailable';
}

export function marketplaceRequestFailureMessage(
	source: MarketplaceRequestSource,
	kind: MarketplaceFailureKind
): string {
	if (source === 'compute' && kind === 'rate-limited') {
		return 'The configured AO peers are temporarily rate-limiting live-state requests. Wait briefly and retry, or review the AO Core settings in the header.';
	}
	if (source === 'index' && kind === 'rate-limited') {
		return 'Arweave’s transaction index is temporarily rate-limiting requests. Wait briefly and retry.';
	}
	if (source === 'compute') {
		return 'Live state could not be read through the configured AO peers. Retry, or review the AO Core settings in the header.';
	}
	return 'Arweave’s transaction index could not be read. Retry shortly.';
}

export function isRejectedTransactionDispatch(error: unknown): boolean {
	const value = error instanceof Error ? error.message : String(error);
	const code = error && typeof error === 'object' ? String((error as { code?: unknown }).code ?? '') : '';
	return code === 'transaction-dispatch-rejected' || /^transaction dispatch (?:400|422)(?:\b|$)/i.test(value);
}
