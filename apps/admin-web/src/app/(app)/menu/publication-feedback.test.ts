import { describe, expect, it } from 'vitest';
import type { PublicationResult } from '@jksh/identity';
import { publicationFeedback } from './publication-feedback';

const outlets = [
  { id: 'jhansi', name: 'Jhansi' },
  { id: 'other', name: 'Other branch' },
];
const target = (outletId: string, status: string) => ({
  outletId,
  status,
  version: status === 'failed' ? null : '2',
  error: status === 'failed' ? 'Database error' : null,
});
const result = (
  status: PublicationResult['status'],
  targets: PublicationResult['targets'],
): PublicationResult => ({ publicationId: 'publication', status, targets });

describe('menu publication feedback', () => {
  it('confirms a successful publication', () => {
    expect(
      publicationFeedback(result('completed', [target('jhansi', 'succeeded')]), outlets),
    ).toEqual({
      kind: 'ok',
      text: 'Published to 1 outlet. Billing will refresh when the till is idle.',
    });
  });

  it('does not claim a new version went live when nothing was saved', () => {
    expect(
      publicationFeedback(result('completed', [target('jhansi', 'skipped')]), outlets),
    ).toEqual({
      kind: 'ok',
      text: 'No saved menu changes to publish. 1 outlet already up to date.',
    });
  });

  it('reports a failed publication as an error even though the HTTP request succeeded', () => {
    const feedback = publicationFeedback(result('failed', [target('jhansi', 'failed')]), outlets);
    expect(feedback).toEqual({
      kind: 'error',
      text: 'Could not publish the menu for Jhansi. Try publishing again.',
    });
  });

  it('identifies a failed branch in a partial publication', () => {
    expect(
      publicationFeedback(
        result('partly_failed', [target('jhansi', 'failed'), target('other', 'succeeded')]),
        outlets,
      ),
    ).toEqual({
      kind: 'error',
      text: 'Published to 1 outlet. Could not publish the menu for Jhansi. Try publishing again.',
    });
  });

  it('counts unchanged branches separately from newly published branches', () => {
    expect(
      publicationFeedback(
        result('completed', [target('jhansi', 'succeeded'), target('other', 'skipped')]),
        outlets,
      ),
    ).toEqual({
      kind: 'ok',
      text: 'Published to 1 outlet. 1 outlet already up to date. Billing will refresh when the till is idle.',
    });
  });
});
