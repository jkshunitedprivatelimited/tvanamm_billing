import { describe, expect, it } from 'vitest';
import { updateCatalogItemCommandSchema } from './catalog';

describe('catalog item edits', () => {
  it('accepts the name and price form for an item without a category', () => {
    const edit = { name: 'Chai + Biscuits', price: '45.00', categoryId: null };
    expect(updateCatalogItemCommandSchema.parse(edit)).toMatchObject(edit);
  });

  it('keeps an omitted category unchanged and rejects an invalid category id', () => {
    expect(updateCatalogItemCommandSchema.parse({ price: '45.00' })).not.toHaveProperty(
      'categoryId',
    );
    expect(
      updateCatalogItemCommandSchema.safeParse({ price: '45.00', categoryId: '' }).success,
    ).toBe(false);
  });
});
