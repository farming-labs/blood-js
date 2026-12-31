# Native Node addon measurements

Apple M1, darwin 25.2.0 arm64, Node v24.21.0. blood 0.0.27 (#fcb6d629, store vintage #b6a0044a), Apple clang version 17.0.0 (clang-1700.3.19.1), rustc 1.99.1 (58cf8f9c3 2026-10-13), napi-rs 3.18.0. Release builds use the default generic CPU targets.

Each entry gives **median / p95 nanoseconds per call** across 1922 batches. The ratio divides the comparison addon's time by the current Blood time, paired by round and direction. A value above 1 favors Blood. A/A shows the larger same-addon spread. See the [method and reproduction steps](README.md).

Each case warmed up for 8 batches per addon before 31 rounds of 31 forward and reverse pairs. All three functions read the same one-byte-offset view and return a bigint. The comparison uses Rust’s blocked sum and Blood’s sumBytes. Before is Blood’s blocked sum. Each length is in bytes. Each batch reuses its input. No samples were discarded.

## Wall time

| Work               | Calls per batch |                 napi-rs |                 Blood |  Ratio | A/A p95 | Outcome                   |
| ------------------ | --------------: | ----------------------: | --------------------: | -----: | ------: | ------------------------- |
| Buffer-4096        |           3,000 |         166.46 / 468.93 |       114.71 / 375.64 | 1.442× |   22.3% | Blood faster              |
| Buffer-1048576     |              24 |   17,940.96 / 43,390.63 |  14,145.83 / 38,654.5 | 1.267× |   39.4% | too unstable to attribute |
| Buffer-8388621     |               3 | 150,708.33 / 186,555.67 |  129,180.33 / 172,750 | 1.166× |    2.5% | Blood faster              |
| Buffer-16777229    |               2 |  360,697.75 / 861,916.5 | 356,312.5 / 837,708.5 | 1.016× |   10.3% | too unstable to attribute |
| Buffer-33554445    |               1 |     859,646 / 2,120,917 |   865,167 / 2,312,250 | 0.998× |   23.6% | too unstable to attribute |
| Uint8Array-4096    |           3,000 |         170.31 / 541.88 |       119.15 / 373.89 | 1.429× |   32.9% | Blood faster              |
| Uint8Array-1048576 |              24 |   17,195.31 / 23,838.54 | 13,560.75 / 19,151.04 | 1.268× |    5.2% | Blood faster              |

### Blood block loop and sumBytes

| Work               |                  Before |                 After |  Ratio | A/A p95 | Outcome      |
| ------------------ | ----------------------: | --------------------: | -----: | ------: | ------------ |
| Buffer-4096        |         288.55 / 893.96 |       114.71 / 375.64 | 2.457× |   28.5% | Blood faster |
| Buffer-1048576     |  53,023.44 / 168,526.04 |  14,145.83 / 38,654.5 | 3.697× |   39.4% | Blood faster |
| Buffer-8388621     |    387,493 / 422,819.33 |  129,180.33 / 172,750 | 3.004× |    2.2% | Blood faster |
| Buffer-16777229    | 784,489.5 / 1,927,458.5 | 356,312.5 / 837,708.5 | 2.214× |   11.8% | Blood faster |
| Buffer-33554445    | 1,695,458.5 / 4,838,916 |   865,167 / 2,312,250 | 2.046× |   19.0% | Blood faster |
| Uint8Array-4096    |       290.03 / 1,050.35 |       119.15 / 373.89 | 2.451× |   32.9% | Blood faster |
| Uint8Array-1048576 |   49,334.21 / 66,616.33 | 13,560.75 / 19,151.04 | 3.642× |    4.3% | Blood faster |

## Calling thread CPU time

This diagnostic excludes time waiting to run. It covers synchronous calls only.

| Work               | Calls per batch |                 napi-rs |               Blood |  Ratio | A/A p95 | Outcome                   |
| ------------------ | --------------: | ----------------------: | ------------------: | -----: | ------: | ------------------------- |
| Buffer-4096        |           3,000 |            162.67 / 283 |     113.33 / 215.67 | 1.430× |    6.1% | Blood faster              |
| Buffer-1048576     |              24 |      17,541.67 / 33,250 |  13,875 / 31,041.67 | 1.266× |    6.4% | Blood faster              |
| Buffer-8388621     |               3 | 151,333.33 / 183,666.67 |   130,000 / 169,000 | 1.165× |    2.1% | Blood faster              |
| Buffer-16777229    |               2 |       361,000 / 686,000 |   357,500 / 650,500 | 1.018× |    8.1% | too unstable to attribute |
| Buffer-33554445    |               1 |     844,000 / 1,599,000 | 846,000 / 1,661,000 | 1.002× |   11.2% | too unstable to attribute |
| Uint8Array-4096    |           3,000 |            169.83 / 347 |     119.33 / 249.33 | 1.427× |   21.4% | Blood faster              |
| Uint8Array-1048576 |              24 |         17,250 / 21,000 |  13,625 / 17,083.33 | 1.265× |    5.1% | Blood faster              |

### Blood block loop and sumBytes

| Work               |                  Before |               After |  Ratio | A/A p95 | Outcome      |
| ------------------ | ----------------------: | ------------------: | -----: | ------: | ------------ |
| Buffer-4096        |            276 / 481.67 |     113.33 / 215.67 | 2.434× |   11.6% | Blood faster |
| Buffer-1048576     |     50,458.33 / 110,250 |  13,875 / 31,041.67 | 3.642× |   23.4% | Blood faster |
| Buffer-8388621     | 387,666.67 / 420,333.33 |   130,000 / 169,000 | 2.990× |    2.1% | Blood faster |
| Buffer-16777229    |     782,000 / 1,399,000 |   357,500 / 650,500 | 2.202× |   12.2% | Blood faster |
| Buffer-33554445    |   1,648,000 / 3,239,000 | 846,000 / 1,661,000 | 2.012× |   11.1% | Blood faster |
| Uint8Array-4096    |         289.67 / 575.67 |     119.33 / 249.33 | 2.433× |   21.4% | Blood faster |
| Uint8Array-1048576 |   49,291.67 / 61,708.33 |  13,625 / 17,083.33 | 3.620× |    3.9% | Blood faster |
