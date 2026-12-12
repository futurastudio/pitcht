import { withBillingUser } from '@/services/billingServer';
import { createCheckout } from '@/services/billingCheckout';

export const maxDuration = 30;

export async function POST(request: Request) {
  return withBillingUser(request, createCheckout);
}
