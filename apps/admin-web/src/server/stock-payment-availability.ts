/** Deployment-time configuration is deliberately checked before opening checkout. */
export function stockPaymentUnavailable(
  env: Record<string, string | undefined>,
  liveEnabled: boolean,
): string | null {
  if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET || !env.RAZORPAY_WEBHOOK_SECRET)
    return 'Online payment setup is incomplete. Your order is saved; contact central support.';
  if (env.NODE_ENV === 'production' && !env.RAZORPAY_KEY_ID.startsWith('rzp_live_'))
    return 'Stock payments are being prepared. Your order is saved; contact central support.';
  if (env.RAZORPAY_KEY_ID.startsWith('rzp_live_') && !liveEnabled)
    return 'Live stock payments are not enabled. Your order is saved.';
  return null;
}
