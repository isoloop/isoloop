---
'@isoloop/host': patch
---

Two edge cases around a bus restart behave differently:

- A bus crash within 2 s of `ready` counts towards safe mode. Those 2 s are now measured when the crash is noticed. Before, they were measured after the `abort` listeners had run, so a listener that blocked the page across the 2 s boundary could change whether the crash counted.
- This one needs a value that can't be copied, such as an isolate's `grants` or the `bus.delivery` config, to throw in the middle of a restart, and that bus to then report a contracts error. Every `drop` or read that waited for that bus now rejects with "The bus restarted before answering", no longer with the contracts error's message. The code is `bus_unavailable` either way. Those calls also reject ahead of the other waiting ones, where before they all rejected in the order they were made.
