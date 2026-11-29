export type TaskKind = 'daily' | 'starburst';

export type KidTask = {
  id: string;
  name: string;
  points: number;
  kind: TaskKind;
  done: boolean;
  count: number;
  limit: number;
};

export type CatalogTask = {
  id: string;
  name: string;
  points: number;
  kind: TaskKind;
  dailyLimit: number;
  awarded: boolean;
};

export type RewardItem = {
  id: string;
  name: string;
  cost: number;
};

export type DeductionItem = {
  id: string;
  name: string;
  cost: number;
};

/** A deduction or the reversal that added those stars back. The child never receives the catalog. */
export type DeductionEvent = {
  id: string;
  name: string;
  cost: number;
  note: string | null;
  time: string;
  createdAt: string;
  localDate: string;
  kind: 'deduction' | 'reversal';
  undone: boolean;
  reversalOf: string | null;
};

export type KidState = {
  balance: number;
  timezone: string;
  localDate: string;
  childName: string;
  tasks: KidTask[];
  rewards: RewardItem[];
  deductions: DeductionEvent[];
};

export type PendingItem = {
  id: string;
  name: string;
  cost: number;
  time: string;
};

export type LogItem = {
  text: string;
  time: string;
};

export type ParentState = {
  balance: number;
  timezone: string;
  familyCode: string;
  familyName: string;
  parentEmail: string;
  localDate: string;
  pending: PendingItem[];
  tasks: CatalogTask[];
  rewards: RewardItem[];
  deductionItems: DeductionItem[];
  deductions: DeductionEvent[];
  logs: LogItem[];
  hasPasskeys: boolean;
  passkeyCount: number;
};

export type PasskeyItem = {
  id: string;
  friendlyName: string;
  createdAt: string;
  lastUsedAt: string | null;
  deviceType: string | null;
  backedUp: boolean;
  backupEligible: boolean;
};

export type SessionRole = 'parent' | 'child';
