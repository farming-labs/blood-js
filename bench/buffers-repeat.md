# Native Node addon measurements

Apple M1, darwin 25.2.0 arm64, Node v24.21.0. blood 0.0.27 (#fcb6d629, store vintage #b6a0044a), Apple clang version 17.0.0 (clang-1700.3.19.1), rustc 1.99.1 (58cf8f9c3 2026-10-13), napi-rs 3.18.0. Release builds use the default generic CPU targets.

Each entry gives **median / p95 nanoseconds per call** across 7874 batches. The ratio divides the comparison addon's time by the current Blood time, paired by round and direction. A value above 1 favors Blood. A/A shows the larger same-addon spread. See the [method and reproduction steps](README.md).

Each case warmed up for 8 batches per addon before 31 rounds of 127 forward and reverse pairs. All three functions read the same one-byte-offset view and return a bigint. The comparison uses Rust’s blocked sum and Blood’s sumBytes. Before is Blood’s blocked sum. Each length is in bytes. Each batch reuses its input. No samples were discarded.

## Wall time

| Work               | Calls per batch |                  napi-rs |                   Blood |  Ratio | A/A p95 | Outcome                   |
| ------------------ | --------------: | -----------------------: | ----------------------: | -----: | ------: | ------------------------- |
| Buffer-4096        |           3,000 |          158.79 / 328.08 |         104.13 / 218.29 | 1.525× |    3.9% | Blood faster              |
| Buffer-1048576     |              24 |       16,989.58 / 30,500 |   13,192.71 / 23,645.83 | 1.287× |    2.4% | Blood faster              |
| Buffer-8388621     |               3 |  162,090.33 / 349,722.33 |    143,403 / 333,388.67 | 1.135× |    4.9% | Blood faster              |
| Buffer-16777229    |               2 | 487,031.25 / 1,468,354.5 |  486,166.75 / 1,567,375 | 1.002× |   17.5% | too unstable to attribute |
| Buffer-33554445    |               1 |  1,399,333.5 / 8,943,625 | 1,419,854.5 / 8,961,125 | 0.994× |   22.2% | too unstable to attribute |
| Uint8Array-4096    |           3,000 |         187.64 / 1,995.5 |       111.64 / 1,258.46 | 1.572× |   36.1% | Blood faster              |
| Uint8Array-1048576 |              24 |      18,782.98 / 108,750 |   14,553.81 / 96,031.25 | 1.274× |   25.5% | Blood faster              |

### Blood block loop and sumBytes

| Work               |                   Before |                   After |  Ratio | A/A p95 | Outcome      |
| ------------------ | -----------------------: | ----------------------: | -----: | ------: | ------------ |
| Buffer-4096        |          262.15 / 530.99 |         104.13 / 218.29 | 2.526× |    4.7% | Blood faster |
| Buffer-1048576     |    48,092.04 / 93,770.83 |   13,192.71 / 23,645.83 | 3.643× |    4.4% | Blood faster |
| Buffer-8388621     |  389,180.33 / 847,444.33 |    143,403 / 333,388.67 | 2.734× |    6.1% | Blood faster |
| Buffer-16777229    |      955,448 / 3,300,500 |  486,166.75 / 1,567,375 | 1.986× |   17.5% | Blood faster |
| Buffer-33554445    | 2,861,187.5 / 21,842,333 | 1,419,854.5 / 8,961,125 | 2.052× |   22.2% | Blood faster |
| Uint8Array-4096    |        371.24 / 3,667.82 |       111.64 / 1,258.46 | 2.954× |   53.7% | Blood faster |
| Uint8Array-1048576 |   70,743.92 / 489,918.38 |   14,553.81 / 96,031.25 | 4.467× |   34.5% | Blood faster |

## Calling thread CPU time

This diagnostic excludes time waiting to run. It covers synchronous calls only.

| Work               | Calls per batch |               napi-rs |                   Blood |  Ratio | A/A p95 | Outcome                   |
| ------------------ | --------------: | --------------------: | ----------------------: | -----: | ------: | ------------------------- |
| Buffer-4096        |           3,000 |       158.67 / 250.33 |         104.33 / 167.67 | 1.519× |    2.3% | Blood faster              |
| Buffer-1048576     |              24 |    17,083.33 / 24,250 |   13,291.67 / 18,583.33 | 1.285× |    0.6% | Blood faster              |
| Buffer-8388621     |               3 |  162,000 / 275,666.67 | 143,333.33 / 263,666.67 | 1.131× |    3.4% | Blood faster              |
| Buffer-16777229    |               2 |     456,500 / 868,500 |       457,000 / 872,000 | 1.001× |    7.3% | too unstable to attribute |
| Buffer-33554445    |               1 | 1,048,000 / 1,909,000 |   1,050,000 / 1,927,000 | 1.004× |   13.2% | too unstable to attribute |
| Uint8Array-4096    |           3,000 |          166.33 / 447 |         107.67 / 329.67 | 1.527× |   10.2% | Blood faster              |
| Uint8Array-1048576 |              24 |    18,458.33 / 35,875 |         14,500 / 36,500 | 1.272× |   12.7% | Blood faster              |

### Blood block loop and sumBytes

| Work               |                  Before |                   After |  Ratio | A/A p95 | Outcome      |
| ------------------ | ----------------------: | ----------------------: | -----: | ------: | ------------ |
| Buffer-4096        |         260.67 / 416.33 |         104.33 / 167.67 | 2.503× |    1.2% | Blood faster |
| Buffer-1048576     |      48,000 / 74,541.67 |   13,291.67 / 18,583.33 | 3.616× |    1.2% | Blood faster |
| Buffer-8388621     | 387,333.33 / 657,666.67 | 143,333.33 / 263,666.67 | 2.714× |    3.4% | Blood faster |
| Buffer-16777229    |     844,000 / 1,848,000 |       457,000 / 872,000 | 1.927× |    9.2% | Blood faster |
| Buffer-33554445    |   1,914,000 / 4,264,000 |   1,050,000 / 1,927,000 | 1.833× |   15.0% | Blood faster |
| Uint8Array-4096    |            277.67 / 926 |         107.67 / 329.67 | 2.542× |   17.9% | Blood faster |
| Uint8Array-1048576 |   52,937.5 / 170,666.67 |         14,500 / 36,500 | 3.658× |   15.6% | Blood faster |
