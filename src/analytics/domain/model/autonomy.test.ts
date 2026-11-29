import { describe, expect, it } from 'vitest';
import { summarizeAutonomy, type AutonomyCounts, type AutonomyReport } from './device-action.ts';

const counts = (overrides: Partial<AutonomyCounts>): AutonomyCounts => ({
  requested: 0, succeeded: 0, failed: 0, rejectedLowConfidence: 0, rejectedUnauthorized: 0, noConfirmation: 0, inProgress: 0, executedLocally: 0, ...overrides,
});

const report: AutonomyReport = {
  total: counts({ requested: 9, succeeded: 5, failed: 1, rejectedLowConfidence: 2, noConfirmation: 1, executedLocally: 3 }),
  devices: [
    { deviceId: '1', name: 'Luz', kind: 'light', counts: counts({ requested: 6, succeeded: 4, rejectedLowConfidence: 2, executedLocally: 3 }) },
    { deviceId: '2', name: 'Puerta', kind: 'door', counts: counts({ requested: 3, succeeded: 1, failed: 1, noConfirmation: 1 }) },
  ],
  lastUpdatedAt: null,
  mayHavePendingEvents: false,
  edgeOffline: false,
};

describe('summarizeAutonomy', () => {
  it('uses the home totals and groups requested and executed by kind', () => {
    const summary = summarizeAutonomy(report, '');
    expect(summary.total).toBe(9);
    expect(summary.byResult).toEqual({ succeeded: 5, failed: 1, low_confidence: 2, unconfirmed: 1 });
    expect(summary.byKind.light).toEqual({ requested: 6, executed: 4 });
    expect(summary.local).toBe(3);
  });

  it('keeps only the selected device', () => {
    const summary = summarizeAutonomy(report, '2');
    expect(summary.total).toBe(3);
    expect(summary.byKind.light.requested).toBe(0);
    expect(summary.byResult.failed).toBe(1);
  });
});
