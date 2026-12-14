/** Logical payment names mapped to the deployed append-only book's original identifiers. */
export const PAYMENT_PRINCIPAL = Object.freeze({ type: 'system', id: 'payments' });
export const PAYMENT_ACCOUNTS = Object.freeze({ clearing: 'payments:clearing', fees: 'payments:fees' });
const STORED = Object.freeze({ 'payments:clearing': 'stripe:clearing', 'payments:fees': 'stripe:fees' });

/** Resolves only the two exact system aliases; all user/service account IDs remain literal. */
export const storedAccountId = id => Object.hasOwn(STORED, id) ? STORED[id] : id;

/** Keeps journal attribution and idempotency owners stable across the logical actor rename. */
export const storedPrincipalId = p => p.type === 'system' && p.id === 'payments' ? 'stripe' : p.id;

/** The verified processor actor (including its legacy name), or the existing local-dev actor. */
export const isPaymentPrincipal = p => p?.type === 'system' && ['payments', 'stripe', 'local'].includes(p.id);
