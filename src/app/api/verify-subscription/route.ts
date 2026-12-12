import { withBillingUser } from '@/services/billingServer';
import { verifyCheckout } from '@/services/billingSync';

export const maxDuration = 30;

export async function POST(request: Request) {
  return withBillingUser(request, verifyCheckout);
}
