export type BannerEvent = {
  id: string;
  localDate: string;
  createdAt: string;
};

/**
 * Newest event from the family's local today, unless that event id was dismissed.
 * Older undismissed events do not fall through. There is no server toast flag.
 */
export function selectDeductBanner<T extends BannerEvent>(
  events: readonly T[],
  localDate: string,
  dismissed: ReadonlySet<string>,
): T | null {
  let newest: T | null = null;
  for (const event of events) {
    if (event.localDate !== localDate) continue;
    if (!newest || event.createdAt > newest.createdAt || (event.createdAt === newest.createdAt && event.id > newest.id)) {
      newest = event;
    }
  }
  if (!newest || dismissed.has(newest.id)) return null;
  return newest;
}
