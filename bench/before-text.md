# Native Node addon measurements

Apple M1, darwin 25.2.0 arm64, Node v24.21.0. blood 0.0.27 (#fcb6d629, store vintage #b6a0044a), Apple clang version 17.0.0 (clang-1700.3.19.1), rustc 1.99.1 (58cf8f9c3 2026-10-13), napi-rs 3.18.0. Release builds use the default generic CPU targets.

Each entry gives **median / p95 nanoseconds per call** across 1922 batches. The ratio divides the comparison addon's time by the current Blood time, paired by round and direction. A value above 1 favors Blood. A/A shows the larger same-addon spread. See the [method and reproduction steps](README.md).

Each case warmed up for 8 batches per addon before 31 rounds of 31 forward and reverse pairs. The greetings use 13 and 3328 bytes of UTF-8. The sums read offset byte views of the indicated lengths. Async calls are awaited one at a time. The Rust asyncAdd uses Tokio and poolAdd uses Node’s worker pool. Blood uses its same worker-pool export in both cases. No samples were discarded.

## Wall time

| Work        | Calls per batch |                  napi-rs |                     Blood |  Ratio | A/A p95 | Outcome                   |
| ----------- | --------------: | -----------------------: | ------------------------: | -----: | ------: | ------------------------- |
| add         |          12,000 |            70.28 / 366.2 |             40.83 / 247.6 | 1.662× |   69.8% | too unstable to attribute |
| scale       |          12,000 |           84.15 / 226.18 |            54.64 / 167.83 | 1.561× |   32.6% | Blood faster              |
| greet-13    |           3,000 |          280.23 / 772.49 |           235.44 / 640.53 | 1.194× |   19.5% | too unstable to attribute |
| greet-3328  |             100 |    10,903.74 / 26,343.33 |     16,139.59 / 38,185.42 | 0.674× |   21.4% | Blood slower              |
| sum-32      |          12,000 |          139.72 / 330.59 |            78.93 / 212.25 | 1.734× |   21.6% | Blood faster              |
| sum-4096    |           3,000 |        512.74 / 2,079.54 |         563.09 / 2,388.43 | 0.906× |   31.3% | too unstable to attribute |
| sum-1048576 |              24 | 87,722.23 / 1,294,826.42 | 121,163.19 / 2,159,348.96 | 0.737× |   62.4% | too unstable to attribute |
| asyncAdd    |              70 |   19,711.91 / 124,765.49 |    14,591.08 / 110,314.29 | 1.379× |   57.3% | too unstable to attribute |
| poolAdd     |              70 |    14,798.51 / 87,506.56 |      14,058.34 / 78,886.3 | 1.090× |   47.4% | too unstable to attribute |

### Blood before and after the adapter changes

| Work        |                    Before |                     After |  Ratio | A/A p95 | Outcome                   |
| ----------- | ------------------------: | ------------------------: | -----: | ------: | ------------------------- |
| add         |            40.95 / 244.73 |             40.83 / 247.6 | 1.000× |   69.8% | too unstable to attribute |
| scale       |             54.78 / 163.7 |            54.64 / 167.83 | 0.998× |   32.6% | too unstable to attribute |
| greet-13    |            270.9 / 691.82 |           235.44 / 640.53 | 1.147× |   23.6% | too unstable to attribute |
| greet-3328  |     16,001.25 / 36,839.59 |     16,139.59 / 38,185.42 | 0.992× |   11.1% | too unstable to attribute |
| sum-32      |           116.97 / 279.94 |            78.93 / 212.25 | 1.481× |   21.6% | Blood faster              |
| sum-4096    |         706.61 / 3,089.19 |         563.09 / 2,388.43 | 1.239× |   28.6% | too unstable to attribute |
| sum-1048576 | 169,680.56 / 2,454,633.67 | 121,163.19 / 2,159,348.96 | 1.305× |   62.4% | too unstable to attribute |
| asyncAdd    |     15,080.06 / 97,908.34 |    14,591.08 / 110,314.29 | 1.002× |   76.4% | too unstable to attribute |
| poolAdd     |     13,971.43 / 86,943.44 |      14,058.34 / 78,886.3 | 0.993× |   41.7% | too unstable to attribute |

## Calling thread CPU time

This diagnostic excludes time waiting to run. It covers synchronous calls only.

| Work        | Calls per batch |                napi-rs |                  Blood |  Ratio | A/A p95 | Outcome                   |
| ----------- | --------------: | ---------------------: | ---------------------: | -----: | ------: | ------------------------- |
| add         |          12,000 |         66.58 / 137.58 |         40.42 / 105.58 | 1.640× |   10.4% | Blood faster              |
| scale       |          12,000 |         77.63 / 142.75 |         51.42 / 106.83 | 1.509× |    8.6% | Blood faster              |
| greet-13    |           3,000 |           275 / 433.67 |        230.33 / 371.33 | 1.194× |   10.1% | Blood faster              |
| greet-3328  |             100 |        10,920 / 17,600 |        16,160 / 25,910 | 0.675× |   11.1% | Blood slower              |
| sum-32      |          12,000 |        127.13 / 210.58 |           72.5 / 130.5 | 1.740× |   15.8% | Blood faster              |
| sum-4096    |           3,000 |           420.33 / 771 |           460.67 / 888 | 0.916× |   16.2% | too unstable to attribute |
| sum-1048576 |              24 | 72,583.33 / 149,666.67 | 97,666.67 / 227,833.33 | 0.754× |   34.9% | too unstable to attribute |

### Blood before and after the adapter changes

| Work        |               Before |                  After |  Ratio | A/A p95 | Outcome                   |
| ----------- | -------------------: | ---------------------: | -----: | ------: | ------------------------- |
| add         |         40.5 / 104.5 |         40.42 / 105.58 | 1.000× |   34.3% | too unstable to attribute |
| scale       |       51.33 / 101.58 |         51.42 / 106.83 | 1.002× |    8.6% | too unstable to attribute |
| greet-13    |         264.33 / 410 |        230.33 / 371.33 | 1.148× |   10.1% | Blood faster              |
| greet-3328  |      16,020 / 24,170 |        16,160 / 25,910 | 0.992× |    7.3% | too unstable to attribute |
| sum-32      |      107.42 / 176.67 |           72.5 / 130.5 | 1.477× |   15.8% | Blood faster              |
| sum-4096    |    573.33 / 1,048.33 |           460.67 / 888 | 1.244× |   16.2% | Blood faster              |
| sum-1048576 | 131,541.67 / 276,125 | 97,666.67 / 227,833.33 | 1.300× |   34.4% | too unstable to attribute |
