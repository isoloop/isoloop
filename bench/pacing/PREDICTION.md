# Prediction, before the first run on bench machine 1

Written on 2026-12-05, before the bench machine 1 run (M10 decision 6). It's based on the code, the [delivery batching investigation](../../docs/investigations/delivery-batching.md), and one smoke run of each build on a dev machine, which isn't a measurement and isn't quoted as one. That smoke run showed the bus carrying about 380 records a second on plant at 5 kHz, with no subscription receiving more than about 20 deliveries a second.

## Plant, 5 kHz, `matched`

- **Port messages barely move.** Plant's feeds already gather their samples into records, and no subscription gets more than about 20 records a second, so two records rarely fall in the same 1–4 ms window. Expected: port messages (Chromium trace) within 5% of before, near 2,300–2,400 a second.
- **Records per delivery to widgets stays near 1.0.**
- **Publishes and results are a large share.** Each feed record costs a `publish` and a `result`; expected about 30% of plant's port messages, and the only part a publisher-side window (linger, decision 4) could still cut.
- **Host ports are a small share,** about 1% of the bus's port messages, so batching `kernel.publish` (decision 5) has nothing to gain here.
- **CPU, typing, late frames and recovery: within the spread between rounds,** on every engine.
- **Decision 3's trigger for a per-subscription `pace` doesn't fire:** no plant widget subscription is delivered to more than 60 times a second.

## Markets, size normal, `matched`

- **Port messages fall by 40–50%** (Chromium trace). Markets' replay publishes several records per task, which publish batching sends as one message, and its price topic delivers above 100 times a second, where adaptive delivery groups records.
- **The price subscriptions:** about 115 deliveries a second at about 1.4 records each.
- **CPU on Chromium falls by a few points; typing and late frames within the spread.**
- **Widgets over 60 deliveries a second with fewer than 2 records each:** the price-fed widgets (price, sparklines). Decision 3's trigger is written for plant; markets is reported next to it.
