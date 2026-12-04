import { submitStockOrderForPayment, isStockFeatureEnabled } from '@jksh/stock';
import { actorOrThrow, apiJson, assertSameOrigin, jsonError } from '@/server/http';
import { stockActorFor, stockDb } from '@/server/stock';
import { stockPaymentUnavailable } from '@/server/stock-payment-availability';

export async function POST(request: Request, ctx: { params: Promise<{ orderId: string }> }) {
  try {
    assertSameOrigin(request);
    const { orderId } = await ctx.params;
    const actor = await actorOrThrow();
    const stockActor = await stockActorFor(actor);
    const unavailable = stockPaymentUnavailable(
      process.env,
      await isStockFeatureEnabled(stockDb(), 'stock.razorpay_live'),
    );
    if (unavailable)
      return apiJson({ error: 'payment_unavailable', message: unavailable }, { status: 503 });
    return apiJson(await submitStockOrderForPayment(stockDb(), stockActor, orderId));
  } catch (error) {
    return jsonError(error);
  }
}
