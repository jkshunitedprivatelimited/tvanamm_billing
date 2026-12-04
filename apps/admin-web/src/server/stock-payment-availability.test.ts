import { describe, expect, it } from 'vitest';
import { stockPaymentUnavailable } from './stock-payment-availability';

describe('Stock checkout availability', () => {
  const env = {
    NODE_ENV: 'production',
    RAZORPAY_KEY_ID: 'rzp_live_example',
    RAZORPAY_KEY_SECRET: 'secret',
    RAZORPAY_WEBHOOK_SECRET: 'webhook',
  };
  it('requires complete live configuration and explicit activation', () => {
    expect(stockPaymentUnavailable(env, true)).toBeNull();
    expect(stockPaymentUnavailable(env, false)).toBeTruthy();
    expect(stockPaymentUnavailable({ ...env, RAZORPAY_WEBHOOK_SECRET: '' }, true)).toBeTruthy();
    expect(
      stockPaymentUnavailable({ ...env, RAZORPAY_KEY_ID: 'rzp_test_example' }, true),
    ).toBeTruthy();
  });
  it('allows provider test checkout in a non-production environment', () => {
    expect(
      stockPaymentUnavailable(
        { ...env, NODE_ENV: 'development', RAZORPAY_KEY_ID: 'rzp_test_example' },
        false,
      ),
    ).toBeNull();
  });
});
