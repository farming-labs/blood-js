# Native Node addon measurements

Apple M1, darwin 25.2.0 arm64, Node v24.21.0. blood 0.0.27 (#fcb6d629, store vintage #b6a0044a), Apple clang version 17.0.0 (clang-1700.3.19.1), rustc 1.99.1 (58cf8f9c3 2026-10-13), napi-rs 3.18.0. Release builds use the default generic CPU targets.

Each entry gives **median / p95 nanoseconds per call** across 1922 batches. The ratio divides the comparison addon's time by the current Blood time, paired by round and direction. A value above 1 favors Blood. A/A shows the larger same-addon spread. See the [method and reproduction steps](README.md).

Each case warmed up for 8 batches per addon before 31 rounds of 31 forward and reverse pairs. Both addons reuse the same offset destination Buffer. copyInto copies a disjoint source, returns a bigint and leaves both guard ranges intact. fill writes a byte value over the visible range. The controls check every byte before timing. Each timed call consumes both endpoints. No destination is allocated in the timed loop. No samples were discarded.

## Wall time

| Work             | Calls per batch |             napi-rs |               Blood |  Ratio | A/A p95 | Outcome                   |
| ---------------- | --------------: | ------------------: | ------------------: | -----: | ------: | ------------------------- |
| copyInto-4096    |             256 |     215.17 / 627.93 |     243.49 / 627.28 | 0.883× |    4.9% | Blood slower              |
| fill-4096        |             256 |     131.02 / 141.11 |     126.14 / 135.74 | 1.040× |    0.3% | Blood faster              |
| copyInto-1048576 |               2 |   18,771 / 47,083.5 |   37,750 / 78,916.5 | 0.494× |    5.8% | Blood slower              |
| fill-1048576     |               2 |     18,854 / 21,958 |     18,854 / 21,917 | 1.000× |    2.2% | too unstable to attribute |
| copyInto-8388621 |               1 |   211,563 / 855,792 | 360,188 / 1,580,875 | 0.572× |   40.4% | Blood slower              |
| fill-8388621     |               1 | 147,854.5 / 263,209 | 147,916.5 / 263,500 | 1.004× |    6.5% | too unstable to attribute |

## Calling thread CPU time

This diagnostic excludes time waiting to run. It covers synchronous calls only.

| Work             | Calls per batch |           napi-rs |               Blood |  Ratio | A/A p95 | Outcome                   |
| ---------------- | --------------: | ----------------: | ------------------: | -----: | ------: | ------------------------- |
| copyInto-4096    |             256 |   222.66 / 601.56 |        250 / 597.66 | 0.891× |    3.0% | Blood slower              |
| fill-4096        |             256 |   136.72 / 148.44 |     132.81 / 140.63 | 1.029× |    3.0% | too unstable to attribute |
| copyInto-1048576 |               2 |   19,500 / 48,500 |     38,500 / 79,500 | 0.506× |    5.4% | Blood slower              |
| fill-1048576     |               2 |   19,500 / 22,000 |     19,500 / 22,000 | 1.000× |    2.6% | too unstable to attribute |
| copyInto-8388621 |               1 | 213,000 / 717,000 | 363,000 / 1,269,000 | 0.570× |   28.9% | Blood slower              |
| fill-8388621     |               1 | 149,000 / 240,000 |   149,000 / 231,000 | 1.000× |    2.6% | too unstable to attribute |
