# Native Node addon measurements

Apple M1, darwin 25.2.0 arm64, Node v24.21.0. blood 0.0.27 (#fcb6d629, store vintage #b6a0044a), Apple clang version 17.0.0 (clang-1700.3.19.1), rustc 1.99.1 (58cf8f9c3 2026-10-13), napi-rs 3.18.0. Release builds use the default generic CPU targets.

Each entry gives **median / p95 nanoseconds per call** across 7874 batches. The ratio divides the comparison addon's time by the current Blood time, paired by round and direction. A value above 1 favors Blood. A/A shows the larger same-addon spread. See the [method and reproduction steps](README.md).

Each case warmed up for 8 batches per addon before 31 rounds of 127 forward and reverse pairs. Both addons copy a one-byte-offset Buffer into a new owned byte vector and give its storage to Node. Before uses the same Blood function with the ordinary transferable Buffer result. Preflight compares the Blood bodies, every byte, independent live outputs and transfer flags. Timed calls consume the length and both endpoints. The loop yields after each mirrored pair for native finalizers. No samples were discarded.

## Wall time

| Work         | Calls per batch |               napi-rs |                 Blood |  Ratio | A/A p95 | Outcome                   |
| ------------ | --------------: | --------------------: | --------------------: | -----: | ------: | ------------------------- |
| copy-4096    |             256 |  2,328.37 / 28,635.74 |  2,416.67 / 32,799.97 | 0.981× |   43.0% | too unstable to attribute |
| copy-1048576 |               2 | 39,343.75 / 191,562.5 | 39,843.75 / 185,916.5 | 0.993× |   69.8% | too unstable to attribute |
| copy-8388621 |               1 |   545,604 / 4,464,334 | 557,291.5 / 4,716,375 | 0.982× |   21.9% | too unstable to attribute |

### Transferable and external Blood vectors

| Work         |                 Before |                 After |  Ratio | A/A p95 | Outcome                   |
| ------------ | ---------------------: | --------------------: | -----: | ------: | ------------------------- |
| copy-4096    |   2,048.42 / 23,641.93 |  2,416.67 / 32,799.97 | 0.854× |   41.8% | too unstable to attribute |
| copy-1048576 |       68,198 / 191,667 | 39,843.75 / 185,916.5 | 1.719× |   27.9% | Blood faster              |
| copy-8388621 | 1,141,292 / 11,578,292 | 557,291.5 / 4,716,375 | 1.999× |   33.9% | Blood faster              |

## Calling thread CPU time

This diagnostic excludes time waiting to run. It covers synchronous calls only.

| Work         | Calls per batch |             napi-rs |               Blood |  Ratio | A/A p95 | Outcome                   |
| ------------ | --------------: | ------------------: | ------------------: | -----: | ------: | ------------------------- |
| copy-4096    |             256 | 1,601.56 / 2,843.75 | 1,484.38 / 2,945.31 | 1.061× |   37.8% | too unstable to attribute |
| copy-1048576 |               2 |    38,000 / 126,500 |    39,000 / 117,000 | 1.000× |   50.0% | too unstable to attribute |
| copy-8388621 |               1 |   460,000 / 913,000 |   468,000 / 917,000 | 0.989× |   14.2% | too unstable to attribute |

### Transferable and external Blood vectors

| Work         |              Before |               After |  Ratio | A/A p95 | Outcome                   |
| ------------ | ------------------: | ------------------: | -----: | ------: | ------------------------- |
| copy-4096    | 1,382.81 / 2,519.53 | 1,484.38 / 2,945.31 | 0.925× |   38.9% | too unstable to attribute |
| copy-1048576 |    65,500 / 142,000 |    39,000 / 117,000 | 1.698× |   26.9% | Blood faster              |
| copy-8388621 | 915,000 / 1,724,000 |   468,000 / 917,000 | 1.938× |   10.6% | Blood faster              |
