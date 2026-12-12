import { withBillingUser } from '@/services/billingServer';
import { createPortal } from '@/services/billingCheckout';

export const maxDuration = 30;

export async function POST(request: Request) {
  return withBillingUser(request, createPortal);
}
