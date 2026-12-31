# Native Node addon measurements

Apple M1, darwin 25.2.0 arm64, Node v24.21.0. blood 0.0.27 (#fcb6d629, store vintage #b6a0044a), Apple clang version 17.0.0 (clang-1700.3.19.1), rustc 1.99.1 (58cf8f9c3 2026-10-13), napi-rs 3.18.0. Release builds use the default generic CPU targets.

Each entry gives **median / p95 nanoseconds per call** across 1922 batches. The ratio divides the comparison addon's time by the current Blood time, paired by round and direction. A value above 1 favors Blood. A/A shows the larger same-addon spread. See the [method and reproduction steps](README.md).

Each case warmed up for 8 batches per addon before 31 rounds of 31 forward and reverse pairs. Each addon copies an offset Buffer into a new Node Buffer. Vector returns an owned Blood vector. Slice selects the same bytes in Blood without an intermediate vector. Both rows reuse the same Rust samples. Before, when present, is the earlier adapter returning an owned vector. Each call consumes the length and first and last bytes. The harness checks every byte and independent storage before timing. It yields to the event loop after each mirrored pair for native finalizers. No samples were discarded.

## Wall time

| Work           | Calls per batch |              napi-rs |                  Blood |  Ratio | A/A p95 | Outcome                   |
| -------------- | --------------: | -------------------: | ---------------------: | -----: | ------: | ------------------------- |
| vector-4096    |             256 |   1,424.4 / 5,826.82 |    1,665.36 / 6,827.64 | 0.983× |   58.2% | too unstable to attribute |
| slice-4096     |             256 |   1,424.4 / 5,826.82 |    1,330.65 / 5,268.55 | 1.135× |   61.2% | too unstable to attribute |
| vector-1048576 |               2 | 74,937.5 / 290,312.5 |    117,364.5 / 438,875 | 0.640× |   54.5% | Blood slower              |
| slice-1048576  |               2 | 74,937.5 / 290,312.5 |     70,937.5 / 256,417 | 1.052× |   54.5% | too unstable to attribute |
| vector-8388621 |               1 | 797,563 / 13,695,042 | 1,822,354 / 26,332,916 | 0.428× |  102.8% | Blood slower              |
| slice-8388621  |               1 | 797,563 / 13,695,042 | 756,020.5 / 14,349,667 | 1.058× |   75.1% | too unstable to attribute |

### Blood before and after the adapter changes

| Work           |                   Before |                  After |  Ratio | A/A p95 | Outcome                   |
| -------------- | -----------------------: | ---------------------: | -----: | ------: | ------------------------- |
| vector-4096    |      1,733.64 / 7,041.99 |    1,665.36 / 6,827.64 | 1.139× |   54.3% | too unstable to attribute |
| slice-4096     |      1,733.64 / 7,041.99 |    1,330.65 / 5,268.55 | 1.297× |   61.2% | too unstable to attribute |
| vector-1048576 |      165,791.5 / 569,750 |    117,364.5 / 438,875 | 1.443× |   32.3% | Blood faster              |
| slice-1048576  |      165,791.5 / 569,750 |     70,937.5 / 256,417 | 2.370× |   50.3% | Blood faster              |
| vector-8388621 | 2,813,749.5 / 43,475,542 | 1,822,354 / 26,332,916 | 1.519× |  102.8% | too unstable to attribute |
| slice-8388621  | 2,813,749.5 / 43,475,542 | 756,020.5 / 14,349,667 | 3.755× |   75.1% | Blood faster              |

## Calling thread CPU time

This diagnostic excludes time waiting to run. It covers synchronous calls only.

| Work           | Calls per batch |             napi-rs |                 Blood |  Ratio | A/A p95 | Outcome                   |
| -------------- | --------------: | ------------------: | --------------------: | -----: | ------: | ------------------------- |
| vector-4096    |             256 | 1,031.25 / 2,449.22 |      1,125 / 2,109.38 | 0.923× |   44.1% | too unstable to attribute |
| slice-4096     |             256 | 1,031.25 / 2,449.22 |     976.56 / 1,886.72 | 1.073× |   52.2% | too unstable to attribute |
| vector-1048576 |               2 |    60,000 / 147,000 |      95,250 / 167,500 | 0.626× |   62.6% | too unstable to attribute |
| slice-1048576  |               2 |    60,000 / 147,000 |      54,750 / 113,500 | 1.049× |   62.6% | too unstable to attribute |
| vector-8388621 |               1 | 543,000 / 1,040,000 | 1,036,500 / 2,042,000 | 0.503× |   31.4% | Blood slower              |
| slice-8388621  |               1 | 543,000 / 1,040,000 |     519,000 / 974,000 | 1.034× |   31.4% | too unstable to attribute |

### Blood before and after the adapter changes

| Work           |                Before |                 After |  Ratio | A/A p95 | Outcome                   |
| -------------- | --------------------: | --------------------: | -----: | ------: | ------------------------- |
| vector-4096    |   1,164.06 / 2,503.91 |      1,125 / 2,109.38 | 1.069× |   42.5% | too unstable to attribute |
| slice-4096     |   1,164.06 / 2,503.91 |     976.56 / 1,886.72 | 1.219× |   52.2% | too unstable to attribute |
| vector-1048576 |     137,500 / 224,500 |      95,250 / 167,500 | 1.460× |   35.8% | Blood faster              |
| slice-1048576  |     137,500 / 224,500 |      54,750 / 113,500 | 2.429× |   61.2% | Blood faster              |
| vector-8388621 | 1,565,500 / 2,752,000 | 1,036,500 / 2,042,000 | 1.505× |   17.3% | Blood faster              |
| slice-8388621  | 1,565,500 / 2,752,000 |     519,000 / 974,000 | 3.048× |   28.7% | Blood faster              |
