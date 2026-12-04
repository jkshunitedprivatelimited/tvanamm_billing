import { z } from 'zod';
import { bookCourierDispatch, refreshCourierDispatch } from '@jksh/stock';
import { assertSameOrigin, apiJson, jsonError } from '@/server/http';
import { currentStockActor, stockDb } from '@/server/stock';

export const maxDuration = 120;
export async function POST(request: Request, context: { params: Promise<{ dispatchId: string }> }) {
  try {
    assertSameOrigin(request);
    const dispatchId = z.uuid().parse((await context.params).dispatchId);
    const { action } = z
      .object({ action: z.enum(['book', 'refresh']) })
      .strict()
      .parse(await request.json());
    const actor = await currentStockActor();
    return apiJson(
      await (action === 'book' ? bookCourierDispatch : refreshCourierDispatch)(
        stockDb(),
        actor,
        dispatchId,
      ),
    );
  } catch (error) {
    return jsonError(error);
  }
}
