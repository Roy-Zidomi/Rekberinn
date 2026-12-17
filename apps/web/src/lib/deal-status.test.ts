import { describe, expect, it } from 'vitest';

import { routeSteps } from './deal-status';

const states = (status: Parameters<typeof routeSteps>[0], times = {}) =>
  routeSteps(status, times).map((step) => `${step.label}:${step.state}`);

describe('routeSteps', () => {
  it('walks the four stops of a deal on its way', () => {
    expect(states('awaiting_payment')).toEqual([
      'Dibayar:current',
      'Dikirim:todo',
      'Sampai:todo',
      'Selesai:todo',
    ]);
    expect(states('shipped')).toEqual([
      'Dibayar:done',
      'Dikirim:done',
      'Sampai:current',
      'Selesai:todo',
    ]);
    expect(states('released')).toEqual([
      'Dibayar:done',
      'Dikirim:done',
      'Sampai:done',
      'Selesai:done',
    ]);
  });

  it('puts the times of the stops passed under them', () => {
    const steps = routeSteps('released', {
      funded: '17 Des 10.42',
      shipped: '17 Des 11.05',
      delivered: '17 Des 11.20',
      closed: '17 Des 11.31',
    });
    expect(steps.map((step) => step.time)).toEqual([
      '17 Des 10.42',
      '17 Des 11.05',
      '17 Des 11.20',
      '17 Des 11.31',
    ]);
    expect(routeSteps('funded', { funded: '17 Des 10.42' })[1]?.time).toBeUndefined();
  });

  it('ends a refunded deal where the parcel got to', () => {
    expect(states('refunded', { funded: 'a' })).toEqual([
      'Dibayar:done',
      'Dikirim:todo',
      'Sampai:todo',
      'Dikembalikan:done',
    ]);
    expect(states('refunded', { funded: 'a', shipped: 'b' })).toEqual([
      'Dibayar:done',
      'Dikirim:done',
      'Sampai:todo',
      'Dikembalikan:done',
    ]);
    expect(routeSteps('refunded', { funded: 'a', closed: 'z' })[3]).toEqual({
      label: 'Dikembalikan',
      state: 'done',
      time: 'z',
      alternate: true,
    });
  });

  it('marks an open dispute as the current stop and closed offers as not started', () => {
    expect(states('disputed', { funded: 'a', shipped: 'b', delivered: 'c' })).toEqual([
      'Dibayar:done',
      'Dikirim:done',
      'Sampai:done',
      'Sengketa:current',
    ]);
    expect(states('expired')).toEqual([
      'Dibayar:todo',
      'Dikirim:todo',
      'Sampai:todo',
      'Selesai:todo',
    ]);
  });
});
