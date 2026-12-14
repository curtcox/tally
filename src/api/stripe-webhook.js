/** The deployed webhook URL is retained; verification and normalization belong to the adapter. */
import { paymentProvider } from '../payments/provider.js';
import { bookPaymentEvent } from '../payments/events.js';

/** Authenticates a provider callback before dispatching its normalized domain events. */
export async function stripeWebhook({ request, env }) {
  const provider = paymentProvider(env);
  const event = await provider.readWebhook(request);
  const results = [];
  for (const action of event.actions) results.push(await bookPaymentEvent(env, provider, action));
  return { received: true, type: event.type, result: event.collection ? { [event.collection]: results } : results[0] };
}
