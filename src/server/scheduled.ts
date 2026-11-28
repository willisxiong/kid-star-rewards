import type { D1Database } from './d1';
import { rollDueFamilies } from './day-roll';

export type ScheduledControllerLike = {
  scheduledTime?: number;
  cron?: string;
};

export async function handleScheduled(controller: ScheduledControllerLike, env: { DB?: D1Database }): Promise<void> {
  if (!env.DB) return;
  const now = typeof controller.scheduledTime === 'number' ? new Date(controller.scheduledTime) : new Date();
  await rollDueFamilies(env.DB, now);
}

export async function scheduled(controller: ScheduledControllerLike, env: { DB?: D1Database }): Promise<void> {
  await handleScheduled(controller, env);
}
