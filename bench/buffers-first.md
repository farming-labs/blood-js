# Native Node addon measurements

Apple M1, darwin 25.2.0 arm64, Node v24.21.0. blood 0.0.27 (#fcb6d629, store vintage #b6a0044a), Apple clang version 17.0.0 (clang-1700.3.19.1), rustc 1.99.1 (58cf8f9c3 2026-10-13), napi-rs 3.18.0. Release builds use the default generic CPU targets.

Each entry gives **median / p95 nanoseconds per call** across 1922 batches. The ratio divides the comparison addon's time by the current Blood time, paired by round and direction. A value above 1 favors Blood. A/A shows the larger same-addon spread. See the [method and reproduction steps](README.md).

Each case warmed up for 8 batches per addon before 31 rounds of 31 forward and reverse pairs. All three functions read the same one-byte-offset view and return a bigint. The comparison uses Rust’s blocked sum and Blood’s sumBytes. Before is Blood’s blocked sum. Each length is in bytes. Each batch reuses its input. No samples were discarded.

## Wall time

| Work               | Calls per batch |                  napi-rs |                  Blood |  Ratio | A/A p95 | Outcome                   |
| ------------------ | --------------: | -----------------------: | ---------------------: | -----: | ------: | ------------------------- |
| Buffer-4096        |           3,000 |          211.35 / 446.08 |         140.32 / 334.5 | 1.462× |   30.9% | Blood faster              |
| Buffer-1048576     |              24 |    23,609.38 / 77,939.25 |  18,670.17 / 83,468.75 | 1.270× |   41.2% | too unstable to attribute |
| Buffer-8388621     |               3 |      197,326.5 / 824,278 | 176,076.5 / 842,541.67 | 1.122× |   48.7% | too unstable to attribute |
| Buffer-16777229    |               2 |    689,385.5 / 3,207,042 |  680,489.5 / 2,905,125 | 1.001× |   28.8% | too unstable to attribute |
| Buffer-33554445    |               1 | 1,762,875.5 / 13,060,250 | 1,713,812 / 11,465,959 | 0.996× |   49.4% | too unstable to attribute |
| Uint8Array-4096    |           3,000 |        427.17 / 5,207.94 |      300.16 / 2,931.69 | 1.454× |   56.9% | too unstable to attribute |
| Uint8Array-1048576 |              24 |   23,956.58 / 223,060.75 |    18,737 / 179,967.04 | 1.253× |   68.0% | too unstable to attribute |

### Blood block loop and sumBytes

| Work               |                   Before |                  After |  Ratio | A/A p95 | Outcome      |
| ------------------ | -----------------------: | ---------------------: | -----: | ------: | ------------ |
| Buffer-4096        |          371.01 / 810.31 |         140.32 / 334.5 | 2.603× |   30.9% | Blood faster |
| Buffer-1048576     |   76,239.58 / 347,440.96 |  18,670.17 / 83,468.75 | 3.975× |   41.2% | Blood faster |
| Buffer-8388621     |   538,312.67 / 2,121,750 | 176,076.5 / 842,541.67 | 2.827× |   39.3% | Blood faster |
| Buffer-16777229    | 1,435,135.25 / 6,015,250 |  680,489.5 / 2,905,125 | 2.114× |   38.0% | Blood faster |
| Buffer-33554445    | 3,719,499.5 / 28,611,875 | 1,713,812 / 11,465,959 | 2.111× |   64.2% | Blood faster |
| Uint8Array-4096    |       835.28 / 11,189.65 |      300.16 / 2,931.69 | 3.030× |   65.1% | Blood faster |
| Uint8Array-1048576 |      89,421 / 724,315.96 |    18,737 / 179,967.04 | 4.594× |   68.0% | Blood faster |

## Calling thread CPU time

This diagnostic excludes time waiting to run. It covers synchronous calls only.

| Work               | Calls per batch |               napi-rs |                 Blood |  Ratio | A/A p95 | Outcome                   |
| ------------------ | --------------: | --------------------: | --------------------: | -----: | ------: | ------------------------- |
| Buffer-4096        |           3,000 |             181 / 346 |          122 / 273.33 | 1.477× |   20.0% | Blood faster              |
| Buffer-1048576     |              24 |    19,166.67 / 35,000 | 14,791.67 / 35,416.67 | 1.291× |   28.7% | Blood faster              |
| Buffer-8388621     |               3 |     181,000 / 403,000 |  163,666.67 / 403,000 | 1.112× |   36.1% | too unstable to attribute |
| Buffer-16777229    |               2 |     511,250 / 961,500 |     500,000 / 979,500 | 1.025× |   20.5% | too unstable to attribute |
| Buffer-33554445    |               1 | 1,124,000 / 1,929,000 | 1,092,000 / 1,934,000 | 1.021× |   25.6% | too unstable to attribute |
| Uint8Array-4096    |           3,000 |       219.67 / 440.33 |       145.33 / 334.33 | 1.520× |   36.5% | Blood faster              |
| Uint8Array-1048576 |              24 | 18,729.17 / 35,458.33 |       14,625 / 35,875 | 1.280× |   16.3% | Blood faster              |

### Blood block loop and sumBytes

| Work               |                 Before |                 After |  Ratio | A/A p95 | Outcome      |
| ------------------ | ---------------------: | --------------------: | -----: | ------: | ------------ |
| Buffer-4096        |         314.5 / 599.33 |          122 / 273.33 | 2.553× |   20.1% | Blood faster |
| Buffer-1048576     |  58,437.5 / 129,541.67 | 14,791.67 / 35,416.67 | 3.883× |   34.4% | Blood faster |
| Buffer-8388621     | 427,833.33 / 1,053,000 |  163,666.67 / 403,000 | 2.715× |   37.1% | Blood faster |
| Buffer-16777229    |    986,500 / 2,138,000 |     500,000 / 979,500 | 1.942× |   26.9% | Blood faster |
| Buffer-33554445    |  2,095,000 / 4,291,000 | 1,092,000 / 1,934,000 | 1.952× |   24.0% | Blood faster |
| Uint8Array-4096    |           394.83 / 872 |       145.33 / 334.33 | 2.704× |   46.8% | Blood faster |
| Uint8Array-1048576 | 59,520.83 / 119,916.67 |       14,625 / 35,875 | 3.945× |   20.0% | Blood faster |
