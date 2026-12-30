# Native Node addon measurements

Apple M1, darwin 25.2.0 arm64, Node v24.21.0. blood 0.0.27 (#fcb6d629, store vintage #b6a0044a), Apple clang version 17.0.0 (clang-1700.3.19.1), rustc 1.99.1 (58cf8f9c3 2026-10-13), napi-rs 3.18.0. Release builds use the default generic CPU targets.

Each entry gives **median / p95 nanoseconds per call** across 1922 batches. The ratio divides the comparison addon's time by the current Blood time, paired by round and direction. A value above 1 favors Blood. A/A shows the larger same-addon spread. See the [method and reproduction steps](README.md).

Each case warmed up for 8 batches per addon before 31 rounds of 31 forward and reverse pairs. The greetings use 13 and 3328 bytes of UTF-8. The sums read offset byte views of the indicated lengths. Async calls are awaited one at a time. The Rust asyncAdd uses Tokio and poolAdd uses Node’s worker pool. Blood uses its same worker-pool export in both cases. No samples were discarded.

## Wall time

| Work        | Calls per batch |                napi-rs |                  Blood |  Ratio | A/A p95 | Outcome                   |
| ----------- | --------------: | ---------------------: | ---------------------: | -----: | ------: | ------------------------- |
| add         |          12,000 |         71.68 / 262.39 |         50.21 / 206.59 | 1.405× |   32.9% | Blood faster              |
| scale       |          12,000 |         83.12 / 182.46 |         61.51 / 134.95 | 1.338× |   21.4% | Blood faster              |
| greet-13    |           3,000 |        272.81 / 396.39 |        231.54 / 333.67 | 1.176× |    7.2% | Blood faster              |
| greet-3328  |             100 |  13,310.63 / 78,951.67 |   8,405.63 / 55,222.91 | 1.520× |   61.6% | too unstable to attribute |
| sum-32      |          12,000 |        136.75 / 338.37 |          85.3 / 212.07 | 1.595× |   30.8% | Blood faster              |
| sum-4096    |           3,000 |      392.57 / 1,045.78 |      431.09 / 1,230.15 | 0.912× |   21.9% | too unstable to attribute |
| sum-1048576 |              24 | 67,222.23 / 192,609.38 | 88,116.31 / 292,954.83 | 0.764× |   28.9% | Blood slower              |
| asyncAdd    |              70 |  12,636.01 / 51,064.29 |   6,539.88 / 33,554.17 | 1.891× |   22.6% | Blood faster              |
| poolAdd     |              70 |   6,083.93 / 17,579.17 |   5,761.01 / 17,615.47 | 1.061× |   17.6% | too unstable to attribute |

### Blood before and after the adapter changes

| Work        |                 Before |                  After |  Ratio | A/A p95 | Outcome                   |
| ----------- | ---------------------: | ---------------------: | -----: | ------: | ------------------------- |
| add         |            50.23 / 187 |         50.21 / 206.59 | 0.999× |   33.1% | too unstable to attribute |
| scale       |         61.34 / 143.96 |         61.51 / 134.95 | 1.000× |   14.2% | too unstable to attribute |
| greet-13    |        264.42 / 370.22 |        231.54 / 333.67 | 1.141× |    4.9% | Blood faster              |
| greet-3328  | 20,584.58 / 128,107.08 |   8,405.63 / 55,222.91 | 2.267× |   61.6% | Blood faster              |
| sum-32      |        123.16 / 302.68 |          85.3 / 212.07 | 1.426× |   30.8% | Blood faster              |
| sum-4096    |      520.69 / 1,399.85 |      431.09 / 1,230.15 | 1.211× |   21.0% | Blood faster              |
| sum-1048576 | 110,937.5 / 373,260.42 | 88,116.31 / 292,954.83 | 1.250× |   28.9% | too unstable to attribute |
| asyncAdd    |   6,573.81 / 37,372.03 |   6,539.88 / 33,554.17 | 1.012× |   34.0% | too unstable to attribute |
| poolAdd     |   5,763.99 / 17,280.96 |   5,761.01 / 17,615.47 | 0.999× |   17.6% | too unstable to attribute |

## Calling thread CPU time

This diagnostic excludes time waiting to run. It covers synchronous calls only.

| Work        | Calls per batch |                napi-rs |               Blood |  Ratio | A/A p95 | Outcome                   |
| ----------- | --------------: | ---------------------: | ------------------: | -----: | ------: | ------------------------- |
| add         |          12,000 |         67.29 / 148.25 |      48.17 / 115.67 | 1.393× |   19.0% | Blood faster              |
| scale       |          12,000 |          78.67 / 118.5 |       58.67 / 94.92 | 1.338× |    9.5% | Blood faster              |
| greet-13    |           3,000 |           273 / 346.67 |        232 / 288.33 | 1.176× |    3.3% | Blood faster              |
| greet-3328  |             100 |        11,765 / 21,130 |      7,640 / 16,300 | 1.519× |   36.7% | Blood faster              |
| sum-32      |          12,000 |        124.83 / 198.42 |       79.38 / 130.5 | 1.563× |    7.3% | Blood faster              |
| sum-4096    |           3,000 |        387.67 / 616.33 |           424 / 697 | 0.912× |   10.6% | too unstable to attribute |
| sum-1048576 |              24 | 66,958.33 / 113,833.33 | 87,666.67 / 159,750 | 0.764× |   13.8% | Blood slower              |

### Blood before and after the adapter changes

| Work        |               Before |               After |  Ratio | A/A p95 | Outcome                   |
| ----------- | -------------------: | ------------------: | -----: | ------: | ------------------------- |
| add         |       48.17 / 109.67 |      48.17 / 115.67 | 1.000× |    8.8% | too unstable to attribute |
| scale       |        58.58 / 93.17 |       58.67 / 94.92 | 0.999× |    7.4% | too unstable to attribute |
| greet-13    |         264.33 / 325 |        232 / 288.33 | 1.140× |    3.3% | Blood faster              |
| greet-3328  |      17,570 / 30,790 |      7,640 / 16,300 | 2.242× |   36.7% | Blood faster              |
| sum-32      |      113.25 / 180.08 |       79.38 / 130.5 | 1.419× |    7.0% | Blood faster              |
| sum-4096    |      513.67 / 867.67 |           424 / 697 | 1.210× |   12.8% | Blood faster              |
| sum-1048576 | 110,208.33 / 206,125 | 87,666.67 / 159,750 | 1.251× |   16.9% | Blood faster              |
