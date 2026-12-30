# Native Node addon measurements

Apple M1, darwin 25.2.0 arm64, Node v24.21.0. blood 0.0.27 (#fcb6d629, store vintage #b6a0044a), Apple clang version 17.0.0 (clang-1700.3.19.1), rustc 1.99.1 (58cf8f9c3 2026-10-13), napi-rs 3.18.0. Release builds use the default generic CPU targets.

Each entry gives **median / p95 nanoseconds per call** across 1922 batches. The ratio divides the comparison addon's time by the current Blood time, paired by round and direction. A value above 1 favors Blood. A/A shows the larger same-addon spread. See the [method and reproduction steps](README.md).

Each case warmed up for 8 batches per addon before 31 rounds of 31 forward and reverse pairs. All five implementations sum offset views. Blocks compares the Blood block sum with the ordinary Rust loop. Matched uses 8 MiB blocks on both sides. Vector compares the Blood dot product with the ordinary Rust loop. Rows with the same function and size reuse its measurements. Before is the plain Blood loop. No samples were discarded.

## Wall time

| Work            | Calls per batch |                napi-rs |                  Blood |  Ratio | A/A p95 | Outcome                   |
| --------------- | --------------: | ---------------------: | ---------------------: | -----: | ------: | ------------------------- |
| blocks-32       |          12,000 |        196.28 / 674.59 |         127.1 / 419.19 | 1.518× |   22.7% | Blood faster              |
| matched-32      |          12,000 |        193.46 / 698.03 |         127.1 / 419.19 | 1.567× |   25.0% | Blood faster              |
| vector-32       |          12,000 |        196.28 / 674.59 |        123.42 / 420.82 | 1.549× |   19.0% | Blood faster              |
| blocks-4096     |           3,000 |        402.24 / 865.24 |         276.7 / 636.49 | 1.455× |   20.4% | Blood faster              |
| matched-4096    |           3,000 |        164.84 / 377.51 |         276.7 / 636.49 | 0.604× |   14.0% | Blood slower              |
| vector-4096     |           3,000 |        402.24 / 865.24 |        354.32 / 728.49 | 1.133× |   20.4% | too unstable to attribute |
| blocks-1048576  |              24 | 68,666.69 / 154,644.13 |  48,912.31 / 124,095.5 | 1.397× |   19.3% | Blood faster              |
| matched-1048576 |              24 |  17,281.25 / 36,553.79 |  48,912.31 / 124,095.5 | 0.353× |   13.7% | Blood slower              |
| vector-1048576  |              24 | 68,666.69 / 154,644.13 | 68,631.94 / 154,704.88 | 1.002× |   19.3% | too unstable to attribute |

### Plain Blood loop and optimized Blood loop

| Work            |                 Before |                  After |  Ratio | A/A p95 | Outcome                   |
| --------------- | ---------------------: | ---------------------: | -----: | ------: | ------------------------- |
| blocks-32       |        128.35 / 408.15 |         127.1 / 419.19 | 1.002× |   23.9% | too unstable to attribute |
| matched-32      |        128.35 / 408.15 |         127.1 / 419.19 | 1.002× |   23.9% | too unstable to attribute |
| vector-32       |        128.35 / 408.15 |        123.42 / 420.82 | 1.036× |   23.9% | too unstable to attribute |
| blocks-4096     |           443.35 / 959 |         276.7 / 636.49 | 1.602× |   14.5% | Blood faster              |
| matched-4096    |           443.35 / 959 |         276.7 / 636.49 | 1.602× |   14.5% | Blood faster              |
| vector-4096     |           443.35 / 959 |        354.32 / 728.49 | 1.252× |   17.4% | Blood faster              |
| blocks-1048576  | 89,880.23 / 201,552.08 |  48,912.31 / 124,095.5 | 1.827× |   16.7% | Blood faster              |
| matched-1048576 | 89,880.23 / 201,552.08 |  48,912.31 / 124,095.5 | 1.827× |   16.7% | Blood faster              |
| vector-1048576  | 89,880.23 / 201,552.08 | 68,631.94 / 154,704.88 | 1.312× |   16.7% | Blood faster              |

## Calling thread CPU time

This diagnostic excludes time waiting to run. It covers synchronous calls only.

| Work            | Calls per batch |             napi-rs |              Blood |  Ratio | A/A p95 | Outcome                   |
| --------------- | --------------: | ------------------: | -----------------: | -----: | ------: | ------------------------- |
| blocks-32       |          12,000 |     146.08 / 263.17 |     95.25 / 173.58 | 1.513× |   20.5% | Blood faster              |
| matched-32      |          12,000 |     146.13 / 267.08 |     95.25 / 173.58 | 1.515× |   20.5% | Blood faster              |
| vector-32       |          12,000 |     146.08 / 263.17 |      94.42 / 167.5 | 1.549× |   16.4% | Blood faster              |
| blocks-4096     |           3,000 |        389.67 / 631 |    270.17 / 501.67 | 1.450× |   12.3% | Blood faster              |
| matched-4096    |           3,000 |        163 / 275.67 |    270.17 / 501.67 | 0.606× |    5.6% | Blood slower              |
| vector-4096     |           3,000 |        389.67 / 631 |    345.33 / 529.67 | 1.131× |   12.3% | Blood faster              |
| blocks-1048576  |              24 | 67,583.33 / 107,500 | 48,375 / 81,083.33 | 1.394× |   14.8% | Blood faster              |
| matched-1048576 |              24 |  17,250 / 26,541.67 | 48,375 / 81,083.33 | 0.355× |    6.7% | Blood slower              |
| vector-1048576  |              24 | 67,583.33 / 107,500 |   67,500 / 108,125 | 1.002× |   14.8% | too unstable to attribute |

### Plain Blood loop and optimized Blood loop

| Work            |                 Before |              After |  Ratio | A/A p95 | Outcome                   |
| --------------- | ---------------------: | -----------------: | -----: | ------: | ------------------------- |
| blocks-32       |         95.75 / 182.42 |     95.25 / 173.58 | 0.993× |   21.6% | too unstable to attribute |
| matched-32      |         95.75 / 182.42 |     95.25 / 173.58 | 0.993× |   21.6% | too unstable to attribute |
| vector-32       |         95.75 / 182.42 |      94.42 / 167.5 | 1.021× |   21.6% | too unstable to attribute |
| blocks-4096     |           430 / 707.67 |    270.17 / 501.67 | 1.599× |    8.9% | Blood faster              |
| matched-4096    |           430 / 707.67 |    270.17 / 501.67 | 1.599× |    8.9% | Blood faster              |
| vector-4096     |           430 / 707.67 |    345.33 / 529.67 | 1.248× |   10.5% | Blood faster              |
| blocks-1048576  | 88,416.67 / 142,916.67 | 48,375 / 81,083.33 | 1.829× |   13.3% | Blood faster              |
| matched-1048576 | 88,416.67 / 142,916.67 | 48,375 / 81,083.33 | 1.829× |   13.3% | Blood faster              |
| vector-1048576  | 88,416.67 / 142,916.67 |   67,500 / 108,125 | 1.311× |   13.3% | Blood faster              |
