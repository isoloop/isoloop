/* Pure: listed in packages/host/tsconfig.pure.json.
 * Adaptive delivery (ADR 0028, decision 2, amended by decision 5). The broker
 * sends a record at once to a subscription that sent nothing in its current
 * window; once it has sent, records arriving within the window wait for its
 * end, or until `max` are ready, and go out together, as far as credit allows.
 * A `deliver` carries up to 64 records, whatever `max` is, and in a group each
 * member that gets any has its own. Shared by the host, which checks
 * `KernelConfig.bus.delivery`, and the bus worker.
 */

/**
 * `KernelConfig.bus.delivery.windowMs` when unset (ADR 0028, decision 2).
 *
 * @internal
 */
export const DEFAULT_DELIVERY_WINDOW_MS = 1;
/**
 * `KernelConfig.bus.delivery.max` when unset: how many ready records end the wait.
 *
 * @internal
 */
export const DEFAULT_DELIVERY_MAX = 64;
/**
 * The longest allowed window.
 *
 * @internal
 */
export const MAX_DELIVERY_WINDOW_MS = 1000;

/**
 * How the bus groups records into deliveries: `KernelConfig.bus.delivery`.
 *
 * @experimental
 */
export type DeliveryConfig = {
  /**
   * How long a busy subscription's records wait to go out together, in ms.
   * A subscription that sent nothing in its current window gets a record at
   * once. An integer from 0 to 1,000; 0 sends records as soon as they're appended, with no window. Browsers raise a timer set from inside
   * another timer to at least 4 ms after a few rounds, so on a stream that
   * stays busy the window is about 4 ms. Default 1.
   */
  windowMs?: number;
  /** Records ready that go out at once, whatever the window. An integer from 1 to 1,000. Default 64. */
  max?: number;
};

/** A value as the error message shows it: strings quoted, so `'1'` doesn't read as `1`. */
const show = (v: unknown): string => (typeof v === 'string' ? JSON.stringify(v) : String(v));

/**
 * Why a delivery setting is invalid, or `undefined` when it's valid.
 *
 * @internal
 */
export function deliveryProblem(d: unknown): string | undefined {
  if (typeof d !== 'object' || d === null || Array.isArray(d))
    return `bus.delivery must be an object, got ${String(d)}`;
  const windowMs: unknown = Reflect.get(d, 'windowMs');
  const max: unknown = Reflect.get(d, 'max');
  if (
    windowMs !== undefined &&
    !(
      typeof windowMs === 'number' &&
      Number.isInteger(windowMs) &&
      windowMs >= 0 &&
      windowMs <= MAX_DELIVERY_WINDOW_MS
    )
  )
    return `bus.delivery.windowMs must be an integer from 0 to ${MAX_DELIVERY_WINDOW_MS}, got ${show(windowMs)}`;
  if (
    max !== undefined &&
    !(typeof max === 'number' && Number.isInteger(max) && max >= 1 && max <= 1000)
  )
    return `bus.delivery.max must be an integer from 1 to 1000, got ${show(max)}`;
  return undefined;
}
