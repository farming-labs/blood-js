# Native Node addon measurements

Apple M1, darwin 25.2.0 arm64, Node v24.21.0. blood 0.0.27 (#fcb6d629, store vintage #b6a0044a), Apple clang version 17.0.0 (clang-1700.3.19.1), rustc 1.99.1 (58cf8f9c3 2026-10-13), napi-rs 3.18.0. Release builds use the default generic CPU targets.

Each entry gives **median / p95 nanoseconds per call** across 1922 batches. The ratio divides the comparison addon's time by the current Blood time, paired by round and direction. A value above 1 favors Blood. A/A shows the larger same-addon spread. See the [method and reproduction steps](README.md).

Each case warmed up for 8 batches per addon before 31 rounds of 31 forward and reverse pairs. Before uses std.slice.copy_from. The new loop copies one element per source index. Both versions use the same fill loop as a control. Both addons reuse the same offset destination Buffer. copyInto copies a disjoint source, returns a bigint and leaves both guard ranges intact. fill writes a byte value over the visible range. The controls check every byte before timing. Each timed call consumes both endpoints. No destination is allocated in the timed loop. No samples were discarded.

## Wall time

| Work             | Calls per batch |              napi-rs |                Blood |  Ratio | A/A p95 | Outcome                   |
| ---------------- | --------------: | -------------------: | -------------------: | -----: | ------: | ------------------------- |
| copyInto-4096    |             256 |    243.33 / 1,400.88 |    236.65 / 1,191.41 | 1.018× |   69.5% | too unstable to attribute |
| fill-4096        |             256 |      142.82 / 437.99 |         139 / 433.59 | 1.002× |    6.4% | too unstable to attribute |
| copyInto-1048576 |               2 |      20,125 / 83,750 |   20,291.75 / 98,208 | 0.990× |   21.1% | too unstable to attribute |
| fill-1048576     |               2 |      21,646 / 40,396 |      21,573 / 64,125 | 1.003× |   51.1% | too unstable to attribute |
| copyInto-8388621 |               1 | 845,792 / 19,249,625 | 894,021 / 19,710,583 | 0.997× |  236.7% | too unstable to attribute |
| fill-8388621     |               1 |  210,146 / 1,286,958 |  202,937 / 1,118,166 | 1.018× |   39.5% | too unstable to attribute |

### Blood slice helper and direct loop

| Work             |                   Before |                After |  Ratio | A/A p95 | Outcome                   |
| ---------------- | -----------------------: | -------------------: | -----: | ------: | ------------------------- |
| copyInto-4096    |         265.3 / 1,559.57 |    236.65 / 1,191.41 | 1.125× |   69.5% | too unstable to attribute |
| fill-4096        |          139.97 / 433.27 |         139 / 433.59 | 1.001× |    3.8% | too unstable to attribute |
| copyInto-1048576 |       40,416.5 / 232,083 |   20,291.75 / 98,208 | 1.951× |   12.4% | Blood faster              |
| fill-1048576     |     21,593.75 / 55,541.5 |      21,573 / 64,125 | 1.001× |   41.0% | too unstable to attribute |
| copyInto-8388621 | 1,600,708.5 / 26,458,083 | 894,021 / 19,710,583 | 1.727× |  196.7% | too unstable to attribute |
| fill-8388621     |    202,333.5 / 1,057,042 |  202,937 / 1,118,166 | 0.994× |   39.5% | too unstable to attribute |

## Calling thread CPU time

This diagnostic excludes time waiting to run. It covers synchronous calls only.

| Work             | Calls per batch |           napi-rs |             Blood |  Ratio | A/A p95 | Outcome                   |
| ---------------- | --------------: | ----------------: | ----------------: | -----: | ------: | ------------------------- |
| copyInto-4096    |             256 |   248.05 / 718.75 |   242.19 / 632.81 | 1.017× |   26.2% | too unstable to attribute |
| fill-4096        |             256 |    148.44 / 437.5 |   144.53 / 414.06 | 1.000× |    5.4% | too unstable to attribute |
| copyInto-1048576 |               2 |   21,000 / 63,500 |   21,000 / 63,500 | 1.000× |   23.9% | too unstable to attribute |
| fill-1048576     |               2 |   22,500 / 38,500 |   22,250 / 39,000 | 1.000× |   34.1% | too unstable to attribute |
| copyInto-8388621 |               1 | 452,000 / 886,000 | 457,000 / 868,000 | 0.987× |   29.5% | too unstable to attribute |
| fill-8388621     |               1 | 171,000 / 292,000 | 169,000 / 288,000 | 1.000× |   16.3% | too unstable to attribute |

### Blood slice helper and direct loop

| Work             |              Before |             After |  Ratio | A/A p95 | Outcome                   |
| ---------------- | ------------------: | ----------------: | -----: | ------: | ------------------------- |
| copyInto-4096    |     273.44 / 707.03 |   242.19 / 632.81 | 1.119× |   34.5% | too unstable to attribute |
| fill-4096        |     144.53 / 433.59 |   144.53 / 414.06 | 1.000× |    5.4% | too unstable to attribute |
| copyInto-1048576 |     41,000 / 86,500 |   21,000 / 63,500 | 1.902× |    8.9% | Blood faster              |
| fill-1048576     |     22,500 / 38,000 |   22,250 / 39,000 | 1.000× |   25.0% | too unstable to attribute |
| copyInto-8388621 | 678,000 / 1,160,000 | 457,000 / 868,000 | 1.481× |   29.5% | Blood faster              |
| fill-8388621     |   168,000 / 289,000 | 169,000 / 288,000 | 1.000× |   19.5% | too unstable to attribute |
