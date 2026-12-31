# Native Node addon measurements

Apple M1, darwin 25.2.0 arm64, Node v24.21.0. blood 0.0.27 (#fcb6d629, store vintage #b6a0044a), Apple clang version 17.0.0 (clang-1700.3.19.1), rustc 1.99.1 (58cf8f9c3 2026-10-13), napi-rs 3.18.0. Release builds use the default generic CPU targets.

Each entry gives **median / p95 nanoseconds per call** across 7874 batches. The ratio divides the comparison addon's time by the current Blood time, paired by round and direction. A value above 1 favors Blood. A/A shows the larger same-addon spread. See the [method and reproduction steps](README.md).

Each case warmed up for 8 batches per addon before 31 rounds of 127 forward and reverse pairs. All three functions read the same one-byte-offset view and return a bigint. The comparison uses Rust’s blocked sum and Blood’s sumBytes. Before is Blood’s blocked sum. Each length is in bytes. Each batch reuses its input. No samples were discarded.

## Wall time

| Work               | Calls per batch |                  napi-rs |                   Blood |  Ratio | A/A p95 | Outcome                   |
| ------------------ | --------------: | -----------------------: | ----------------------: | -----: | ------: | ------------------------- |
| Buffer-4096        |           3,000 |          159.17 / 311.78 |          111.86 / 227.5 | 1.424× |   11.1% | Blood faster              |
| Buffer-1048576     |              24 |    16,899.33 / 20,477.42 |   13,142.33 / 16,074.67 | 1.287× |    0.7% | Blood faster              |
| Buffer-8388621     |               3 |     157,534.67 / 252,500 | 139,083.33 / 228,180.67 | 1.143× |    2.6% | Blood faster              |
| Buffer-16777229    |               2 | 400,833.25 / 1,037,291.5 |  399,656.25 / 1,063,625 | 1.005× |   14.7% | too unstable to attribute |
| Buffer-33554445    |               1 |  1,091,291.5 / 4,278,209 | 1,086,166.5 / 4,573,459 | 1.004× |   18.3% | too unstable to attribute |
| Uint8Array-4096    |           3,000 |          157.94 / 178.26 |         110.54 / 129.44 | 1.430× |    0.9% | Blood faster              |
| Uint8Array-1048576 |              24 |    16,913.17 / 27,468.75 |   13,144.08 / 22,682.29 | 1.287× |    1.6% | Blood faster              |

### Blood block loop and sumBytes

| Work               |                   Before |                   After |  Ratio | A/A p95 | Outcome      |
| ------------------ | -----------------------: | ----------------------: | -----: | ------: | ------------ |
| Buffer-4096        |          271.85 / 564.71 |          111.86 / 227.5 | 2.431× |   11.1% | Blood faster |
| Buffer-1048576     |    48,677.08 / 60,425.33 |   13,142.33 / 16,074.67 | 3.716× |    1.1% | Blood faster |
| Buffer-8388621     |     398,979 / 609,208.33 | 139,083.33 / 228,180.67 | 2.889× |    3.3% | Blood faster |
| Buffer-16777229    |   820,625.25 / 2,445,500 |  399,656.25 / 1,063,625 | 2.119× |    9.7% | Blood faster |
| Buffer-33554445    | 1,849,833.5 / 10,031,834 | 1,086,166.5 / 4,573,459 | 1.777× |   28.3% | Blood faster |
| Uint8Array-4096    |           268.28 / 294.9 |         110.54 / 129.44 | 2.426× |    0.5% | Blood faster |
| Uint8Array-1048576 |    48,458.33 / 90,376.75 |   13,144.08 / 22,682.29 | 3.709× |    2.1% | Blood faster |

## Calling thread CPU time

This diagnostic excludes time waiting to run. It covers synchronous calls only.

| Work               | Calls per batch |               napi-rs |                   Blood |  Ratio | A/A p95 | Outcome                   |
| ------------------ | --------------: | --------------------: | ----------------------: | -----: | ------: | ------------------------- |
| Buffer-4096        |           3,000 |       159.67 / 242.67 |         112.33 / 175.67 | 1.423× |    4.1% | Blood faster              |
| Buffer-1048576     |              24 | 16,958.33 / 18,916.67 |   13,208.33 / 14,833.33 | 1.284× |    0.6% | Blood faster              |
| Buffer-8388621     |               3 |  157,666.67 / 221,000 | 139,666.67 / 202,333.33 | 1.139× |    3.5% | Blood faster              |
| Buffer-16777229    |               2 |     395,000 / 728,500 |       394,000 / 727,000 | 1.005× |    5.6% | too unstable to attribute |
| Buffer-33554445    |               1 | 1,014,000 / 1,837,000 |   1,009,500 / 1,908,000 | 1.003× |    7.3% | too unstable to attribute |
| Uint8Array-4096    |           3,000 |          158.67 / 175 |               111 / 124 | 1.429× |    0.6% | Blood faster              |
| Uint8Array-1048576 |              24 |    17,000 / 21,333.33 |   13,208.33 / 17,166.67 | 1.285× |    0.7% | Blood faster              |

### Blood block loop and sumBytes

| Work               |                Before |                   After |  Ratio | A/A p95 | Outcome      |
| ------------------ | --------------------: | ----------------------: | -----: | ------: | ------------ |
| Buffer-4096        |       271.67 / 434.67 |         112.33 / 175.67 | 2.425× |    4.9% | Blood faster |
| Buffer-1048576     | 48,666.67 / 55,583.33 |   13,208.33 / 14,833.33 | 3.694× |    0.6% | Blood faster |
| Buffer-8388621     |  396,000 / 525,666.67 | 139,666.67 / 202,333.33 | 2.872× |    3.5% | Blood faster |
| Buffer-16777229    |   805,000 / 1,498,500 |       394,000 / 727,000 | 2.062× |    3.8% | Blood faster |
| Buffer-33554445    | 1,664,000 / 3,877,000 |   1,009,500 / 1,908,000 | 1.713× |   12.2% | Blood faster |
| Uint8Array-4096    |          269 / 291.67 |               111 / 124 | 2.419× |    0.6% | Blood faster |
| Uint8Array-1048576 | 48,458.33 / 67,916.67 |   13,208.33 / 17,166.67 | 3.682× |    2.8% | Blood faster |
