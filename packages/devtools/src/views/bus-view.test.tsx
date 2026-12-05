// The bus view's delivery line and columns show only when the user set
// `KernelConfig.bus.delivery` (M10 task 3, decision 8).
import type { BusMetrics, InspectBus } from '@isoloop/protocol';
import { render } from 'preact';
import { afterEach, describe, expect, it } from 'vitest';
import { BusView } from './bus-view';

const metrics: BusMetrics = {
  topics: [],
  subscriptions: [
    {
      consumer: 'A',
      topic: 'notes.v1',
      lag: 0,
      credit: 900,
      deliveriesPerSec: 12.4,
      recordsPerDelivery: 3.5,
    },
  ],
  rejected: {},
};

let host: HTMLElement | undefined;
function show(bus: InspectBus): HTMLElement {
  host = document.createElement('div');
  document.body.append(host);
  render(<BusView bus={bus} sub="subscriptions" />, host);
  return host;
}
afterEach(() => {
  host?.remove();
});

describe('bus view delivery', () => {
  it('shows the setting and the two columns when the user set it', () => {
    const el = show({
      state: 'running',
      restarts: 0,
      metrics,
      delivery: { windowMs: 5, max: 10 },
    });
    expect(el.querySelector('[data-delivery]')?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      'Delivery: window 5 ms, cap 10 (set in KernelConfig)',
    );
    const row = el.querySelector('[data-subscription="notes.v1"]');
    expect(row?.querySelector('[data-deliveries]')?.textContent).toBe('12');
    expect(row?.querySelector('[data-per-delivery]')?.textContent).toBe('3.5');
    expect(el.querySelectorAll('th')).toHaveLength(6);
  });

  it('hides them when it is not set, the numbers staying in the feed', () => {
    const el = show({ state: 'running', restarts: 0, metrics });
    expect(el.querySelector('[data-delivery]')).toBeNull();
    expect(el.querySelector('[data-deliveries]')).toBeNull();
    expect(el.querySelectorAll('th')).toHaveLength(4);
  });
});
