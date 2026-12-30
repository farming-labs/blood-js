# Native Node addon measurements

Apple M1, darwin 25.2.0 arm64, Node v24.21.0. blood 0.0.27 (#fcb6d629, store vintage #b6a0044a), Apple clang version 17.0.0 (clang-1700.3.19.1), rustc 1.99.1 (58cf8f9c3 2026-10-13), napi-rs 3.18.0. Release builds use the default generic CPU targets.

Each entry gives **median / p95 nanoseconds per call** across 1922 batches. The ratio divides the comparison addon's time by the current Blood time, paired by round and direction. A value above 1 favors Blood. A/A shows the larger same-addon spread. See the [method and reproduction steps](README.md).

Each case warmed up for 8 batches per addon before 31 rounds of 31 forward and reverse pairs. The greetings use 13 and 3328 bytes of UTF-8. The sums read offset byte views of the indicated lengths. Async calls are awaited one at a time. The Rust asyncAdd uses Tokio and poolAdd uses Node’s worker pool. Blood uses its same worker-pool export in both cases. No samples were discarded.

## Wall time

| Work        | Calls per batch |                napi-rs |                  Blood |  Ratio | A/A p95 | Outcome                   |
| ----------- | --------------: | ---------------------: | ---------------------: | -----: | ------: | ------------------------- |
| add         |          12,000 |       69.22 / 1,085.86 |         48.51 / 574.46 | 1.400× |   98.8% | too unstable to attribute |
| scale       |          12,000 |      124.47 / 1,095.77 |         86.55 / 606.42 | 1.350× |   71.0% | too unstable to attribute |
| greet-13    |           3,000 |      586.49 / 4,496.35 |      474.76 / 2,886.97 | 1.299× |   45.4% | too unstable to attribute |
| greet-3328  |             100 |  11,954.59 / 89,443.75 |   7,975.21 / 58,460.42 | 1.516× |   69.2% | too unstable to attribute |
| sum-32      |          12,000 |         133.07 / 422.3 |         84.93 / 242.94 | 1.549× |   31.0% | Blood faster              |
| sum-4096    |           3,000 |        388.49 / 573.82 |        426.39 / 656.26 | 0.913× |    8.2% | Blood slower              |
| sum-1048576 |              24 | 70,881.06 / 192,003.46 | 92,750.88 / 272,607.63 | 0.764× |   30.0% | Blood slower              |
| asyncAdd    |              70 |  24,831.55 / 91,785.71 |   14,726.49 / 69,787.5 | 1.660× |   56.5% | Blood faster              |
| poolAdd     |              70 |    7,562.2 / 38,221.43 |   7,081.84 / 40,264.89 | 1.043× |   23.1% | too unstable to attribute |

### Blood before and after the adapter changes

| Work        |                  Before |                  After |  Ratio | A/A p95 | Outcome                   |
| ----------- | ----------------------: | ---------------------: | -----: | ------: | ------------------------- |
| add         |           48.9 / 586.09 |         48.51 / 574.46 | 1.001× |   98.8% | too unstable to attribute |
| scale       |          86.71 / 817.36 |         86.55 / 606.42 | 0.991× |   74.8% | too unstable to attribute |
| greet-13    |       551.68 / 3,923.86 |      474.76 / 2,886.97 | 1.206× |   45.4% | too unstable to attribute |
| greet-3328  |     17,718.13 / 123,305 |   7,975.21 / 58,460.42 | 2.229× |   29.7% | Blood faster              |
| sum-32      |         119.85 / 408.49 |         84.93 / 242.94 | 1.409× |   34.9% | Blood faster              |
| sum-4096    |         516.94 / 789.56 |        426.39 / 656.26 | 1.211× |    5.4% | Blood faster              |
| sum-1048576 | 119,973.96 / 362,173.63 | 92,750.88 / 272,607.63 | 1.266× |   23.9% | Blood faster              |
| asyncAdd    |   15,097.91 / 70,844.04 |   14,726.49 / 69,787.5 | 1.031× |   96.5% | too unstable to attribute |
| poolAdd     |    7,328.27 / 39,680.96 |   7,081.84 / 40,264.89 | 1.006× |   52.7% | too unstable to attribute |

## Calling thread CPU time

This diagnostic excludes time waiting to run. It covers synchronous calls only.

| Work        | Calls per batch |                napi-rs |               Blood |  Ratio | A/A p95 | Outcome                   |
| ----------- | --------------: | ---------------------: | ------------------: | -----: | ------: | ------------------------- |
| add         |          12,000 |         66.67 / 135.42 |      47.67 / 106.83 | 1.391× |   23.6% | Blood faster              |
| scale       |          12,000 |         88.13 / 174.75 |      64.33 / 131.58 | 1.378× |   37.0% | Blood faster              |
| greet-13    |           3,000 |        358.67 / 691.33 |         292.5 / 521 | 1.235× |   35.5% | too unstable to attribute |
| greet-3328  |             100 |        11,440 / 22,390 |      7,520 / 17,080 | 1.512× |   21.5% | Blood faster              |
| sum-32      |          12,000 |           126 / 251.67 |      80.67 / 166.75 | 1.548× |   24.6% | Blood faster              |
| sum-4096    |           3,000 |           386.33 / 481 |        423.67 / 526 | 0.912× |    4.7% | Blood slower              |
| sum-1048576 |              24 | 68,416.67 / 119,916.67 | 89,541.67 / 166,000 | 0.764× |   11.6% | Blood slower              |

### Blood before and after the adapter changes

| Work        |               Before |               After |  Ratio | A/A p95 | Outcome                   |
| ----------- | -------------------: | ------------------: | -----: | ------: | ------------------------- |
| add         |       47.75 / 110.58 |      47.67 / 106.83 | 0.999× |   43.8% | too unstable to attribute |
| scale       |       64.67 / 132.58 |      64.33 / 131.58 | 1.005× |   37.0% | too unstable to attribute |
| greet-13    |      346.17 / 611.33 |         292.5 / 521 | 1.178× |   24.5% | too unstable to attribute |
| greet-3328  |      16,830 / 31,780 |      7,520 / 17,080 | 2.223× |   13.1% | Blood faster              |
| sum-32      |      113.92 / 215.92 |      80.67 / 166.75 | 1.408× |   24.6% | Blood faster              |
| sum-4096    |      513.33 / 648.67 |        423.67 / 526 | 1.211× |    3.3% | Blood faster              |
| sum-1048576 | 115,083.33 / 220,625 | 89,541.67 / 166,000 | 1.265× |   17.7% | Blood faster              |
