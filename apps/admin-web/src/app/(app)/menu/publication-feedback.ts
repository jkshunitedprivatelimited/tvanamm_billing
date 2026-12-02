import type { PublicationResult } from '@jksh/identity';

export function publicationFeedback(
  result: PublicationResult,
  outlets: { id: string; name: string }[],
): { kind: 'ok' | 'error'; text: string } {
  const published = result.targets.filter((target) => target.status === 'succeeded').length;
  const unchanged = result.targets.filter((target) => target.status === 'skipped').length;
  const failed = result.targets.filter(
    (target) => target.status !== 'succeeded' && target.status !== 'skipped',
  );
  const count = (n: number) => `${String(n)} outlet${n === 1 ? '' : 's'}`;
  const summary = [
    ...(published ? [`Published to ${count(published)}.`] : []),
    ...(unchanged ? [`${count(unchanged)} already up to date.`] : []),
  ].join(' ');

  if (result.status !== 'completed' || failed.length > 0 || result.targets.length === 0) {
    const names = failed.map(
      (target) => outlets.find((outlet) => outlet.id === target.outletId)?.name ?? 'Unknown outlet',
    );
    return {
      kind: 'error',
      text: [
        summary,
        `Could not publish the menu${names.length ? ` for ${names.join(', ')}` : ''}. Try publishing again.`,
      ]
        .filter(Boolean)
        .join(' '),
    };
  }

  if (published === 0) {
    return {
      kind: 'ok',
      text: `No saved menu changes to publish. ${summary}`,
    };
  }

  return { kind: 'ok', text: `${summary} Billing will refresh when the till is idle.` };
}
