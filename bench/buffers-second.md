# Native Node addon measurements

Apple M1, darwin 25.2.0 arm64, Node v24.21.0. blood 0.0.27 (#fcb6d629, store vintage #b6a0044a), Apple clang version 17.0.0 (clang-1700.3.19.1), rustc 1.99.1 (58cf8f9c3 2026-10-13), napi-rs 3.18.0. Release builds use the default generic CPU targets.

Each entry gives **median / p95 nanoseconds per call** across 1922 batches. The ratio divides the comparison addon's time by the current Blood time, paired by round and direction. A value above 1 favors Blood. A/A shows the larger same-addon spread. See the [method and reproduction steps](README.md).

Each case warmed up for 8 batches per addon before 31 rounds of 31 forward and reverse pairs. All three functions read the same one-byte-offset view and return a bigint. The comparison uses Rust’s blocked sum and Blood’s sumBytes. Before is Blood’s blocked sum. Each length is in bytes. Each batch reuses its input. No samples were discarded.

## Wall time

| Work               | Calls per batch |               napi-rs |                   Blood |  Ratio | A/A p95 | Outcome                   |
| ------------------ | --------------: | --------------------: | ----------------------: | -----: | ------: | ------------------------- |
| Buffer-4096        |           3,000 |       168.65 / 561.24 |         114.51 / 383.88 | 1.450× |   28.9% | Blood faster              |
| Buffer-1048576     |              24 |   21,533 / 128,840.29 |  15,993.92 / 142,961.79 | 1.315× |   63.8% | too unstable to attribute |
| Buffer-8388621     |               3 |  191,951.17 / 805,972 | 172,909.67 / 785,486.33 | 1.119× |   30.5% | too unstable to attribute |
| Buffer-16777229    |               2 | 639,166.5 / 2,004,854 |  646,208.25 / 2,237,792 | 1.006× |   46.5% | too unstable to attribute |
| Buffer-33554445    |               1 | 812,729.5 / 1,835,708 |   806,395.5 / 1,879,042 | 0.993× |   15.8% | too unstable to attribute |
| Uint8Array-4096    |           3,000 |          160 / 253.54 |         110.79 / 199.42 | 1.444× |    1.7% | Blood faster              |
| Uint8Array-1048576 |              24 | 16,994.79 / 32,041.67 |   13,171.88 / 27,197.92 | 1.290× |    2.9% | Blood faster              |

### Blood block loop and sumBytes

| Work               |                    Before |                   After |  Ratio | A/A p95 | Outcome      |
| ------------------ | ------------------------: | ----------------------: | -----: | ------: | ------------ |
| Buffer-4096        |          290.6 / 1,075.11 |         114.51 / 383.88 | 2.480× |   24.3% | Blood faster |
| Buffer-1048576     |      78,864.6 / 514,470.5 |  15,993.92 / 142,961.79 | 4.698× |   54.7% | Blood faster |
| Buffer-8388621     | 521,104.17 / 2,009,777.67 | 172,909.67 / 785,486.33 | 2.957× |   43.1% | Blood faster |
| Buffer-16777229    | 1,486,687.5 / 4,859,041.5 |  646,208.25 / 2,237,792 | 2.266× |   46.5% | Blood faster |
| Buffer-33554445    |   1,631,416.5 / 3,838,583 |   806,395.5 / 1,879,042 | 2.120× |   15.8% | Blood faster |
| Uint8Array-4096    |           270.07 / 439.86 |         110.79 / 199.42 | 2.435× |    7.4% | Blood faster |
| Uint8Array-1048576 |        48,950.54 / 89,625 |   13,171.88 / 27,197.92 | 3.723× |   14.6% | Blood faster |

## Calling thread CPU time

This diagnostic excludes time waiting to run. It covers synchronous calls only.

| Work               | Calls per batch |               napi-rs |                 Blood |  Ratio | A/A p95 | Outcome                   |
| ------------------ | --------------: | --------------------: | --------------------: | -----: | ------: | ------------------------- |
| Buffer-4096        |           3,000 |          164 / 322.33 |       113.33 / 247.67 | 1.441× |   14.7% | Blood faster              |
| Buffer-1048576     |              24 |    17,791.67 / 32,875 | 13,708.33 / 32,541.67 | 1.293× |   12.3% | Blood faster              |
| Buffer-8388621     |               3 |  171,000 / 371,333.33 |  154,500 / 382,333.33 | 1.114× |   18.7% | too unstable to attribute |
| Buffer-16777229    |               2 |     481,500 / 840,500 |     479,000 / 868,000 | 1.000× |   18.0% | too unstable to attribute |
| Buffer-33554445    |               1 |   796,000 / 1,352,000 |   789,500 / 1,334,000 | 1.001× |   15.2% | too unstable to attribute |
| Uint8Array-4096    |           3,000 |       160.67 / 212.33 |          111.33 / 156 | 1.439× |    1.5% | Blood faster              |
| Uint8Array-1048576 |              24 | 17,083.33 / 24,541.67 |    13,250 / 19,958.33 | 1.288× |    2.5% | Blood faster              |

### Blood block loop and sumBytes

| Work               |                 Before |                 After |  Ratio | A/A p95 | Outcome      |
| ------------------ | ---------------------: | --------------------: | -----: | ------: | ------------ |
| Buffer-4096        |           275.33 / 541 |       113.33 / 247.67 | 2.428× |   15.1% | Blood faster |
| Buffer-1048576     | 51,270.83 / 103,833.33 | 13,708.33 / 32,541.67 | 3.733× |   15.3% | Blood faster |
| Buffer-8388621     |   402,000 / 881,333.33 |  154,500 / 382,333.33 | 2.681× |   21.1% | Blood faster |
| Buffer-16777229    |    976,000 / 2,026,000 |     479,000 / 868,000 | 2.022× |   30.6% | Blood faster |
| Buffer-33554445    |  1,584,000 / 2,506,000 |   789,500 / 1,334,000 | 2.048× |   11.7% | Blood faster |
| Uint8Array-4096    |        270.33 / 363.67 |          111.33 / 156 | 2.425× |    2.5% | Blood faster |
| Uint8Array-1048576 |     48,625 / 72,958.33 |    13,250 / 19,958.33 | 3.676× |    5.4% | Blood faster |
