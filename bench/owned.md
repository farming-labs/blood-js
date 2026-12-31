# Native Node addon measurements

Apple M1, darwin 25.2.0 arm64, Node v24.21.0. blood 0.0.27 (#fcb6d629, store vintage #b6a0044a), Apple clang version 17.0.0 (clang-1700.3.19.1), rustc 1.99.1 (58cf8f9c3 2026-10-13), napi-rs 3.18.0. Release builds use the default generic CPU targets.

Each entry gives **median / p95 nanoseconds per call** across 1922 batches. The ratio divides the comparison addon's time by the current Blood time, paired by round and direction. A value above 1 favors Blood. A/A shows the larger same-addon spread. See the [method and reproduction steps](README.md).

Each case warmed up for 8 batches per addon before 31 rounds of 31 forward and reverse pairs. Both addons copy a one-byte-offset Buffer into a new owned byte vector and give its storage to Node. Before uses the same Blood function with the ordinary transferable Buffer result. Preflight compares the Blood bodies, every byte, independent live outputs and transfer flags. Timed calls consume the length and both endpoints. The loop yields after each mirrored pair for native finalizers. No samples were discarded.

## Wall time

| Work         | Calls per batch |               napi-rs |                  Blood |  Ratio | A/A p95 | Outcome                   |
| ------------ | --------------: | --------------------: | ---------------------: | -----: | ------: | ------------------------- |
| copy-4096    |             256 | 2,227.46 / 102,745.93 |    2,389.32 / 91,924.8 | 0.924× |  139.5% | too unstable to attribute |
| copy-1048576 |               2 |   108,823 / 8,877,021 | 103,468.75 / 5,541,021 | 1.049× |   70.2% | too unstable to attribute |
| copy-8388621 |               1 |   619,958 / 7,671,917 |  640,437.5 / 9,397,250 | 0.981× |   89.4% | too unstable to attribute |

### Transferable and external Blood vectors

| Work         |                  Before |                  After |  Ratio | A/A p95 | Outcome                   |
| ------------ | ----------------------: | ---------------------: | -----: | ------: | ------------------------- |
| copy-4096    |    2,031.17 / 79,195.96 |    2,389.32 / 91,924.8 | 0.886× |  139.5% | too unstable to attribute |
| copy-1048576 | 181,958.25 / 12,535,708 | 103,468.75 / 5,541,021 | 1.777× |  134.5% | too unstable to attribute |
| copy-8388621 |  1,318,771 / 18,049,833 |  640,437.5 / 9,397,250 | 1.978× |  136.1% | too unstable to attribute |

## Calling thread CPU time

This diagnostic excludes time waiting to run. It covers synchronous calls only.

| Work         | Calls per batch |             napi-rs |               Blood |  Ratio | A/A p95 | Outcome                   |
| ------------ | --------------: | ------------------: | ------------------: | -----: | ------: | ------------------------- |
| copy-4096    |             256 | 1,302.73 / 3,054.69 |  1,255.86 / 3,187.5 | 0.955× |   69.6% | too unstable to attribute |
| copy-1048576 |               2 |    96,000 / 447,000 |    92,500 / 402,500 | 1.040× |   60.0% | too unstable to attribute |
| copy-8388621 |               1 |   500,000 / 961,000 | 505,000 / 1,017,000 | 0.985× |   19.9% | too unstable to attribute |

### Transferable and external Blood vectors

| Work         |              Before |               After |  Ratio | A/A p95 | Outcome                   |
| ------------ | ------------------: | ------------------: | -----: | ------: | ------------------------- |
| copy-4096    | 1,267.58 / 2,730.47 |  1,255.86 / 3,187.5 | 0.955× |   69.6% | too unstable to attribute |
| copy-1048576 |   146,000 / 712,500 |    92,500 / 402,500 | 1.598× |   58.1% | Blood faster              |
| copy-8388621 | 996,000 / 1,949,000 | 505,000 / 1,017,000 | 1.922× |   19.9% | Blood faster              |
