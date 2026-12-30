# Native Node addon measurements

Apple M1, darwin 25.2.0 arm64, Node v24.21.0. blood 0.0.27 (#fcb6d629, store vintage #b6a0044a), Apple clang version 17.0.0 (clang-1700.3.19.1), rustc 1.99.1 (58cf8f9c3 2026-10-13), napi-rs 3.18.0. Release builds use the default generic CPU targets.

Each entry gives **median / p95 nanoseconds per call** across 1922 batches. The ratio divides the comparison addon's time by the current Blood time, paired by round and direction. A value above 1 favors Blood. A/A shows the larger same-addon spread. See the [method and reproduction steps](README.md).

Each case warmed up for 8 batches per addon before 31 rounds of 31 forward and reverse pairs. The greetings use 13 and 3328 bytes of UTF-8. The sums read offset byte views of the indicated lengths. Async calls are awaited one at a time. The Rust asyncAdd uses Tokio and poolAdd uses Node’s worker pool. Blood uses its same worker-pool export in both cases. No samples were discarded.

## Wall time

| Work        | Calls per batch |                   napi-rs |                     Blood |  Ratio | A/A p95 | Outcome                   |
| ----------- | --------------: | ------------------------: | ------------------------: | -----: | ------: | ------------------------- |
| add         |          12,000 |         756.07 / 7,845.54 |          510.94 / 7,249.4 | 1.348× |  296.7% | too unstable to attribute |
| scale       |          12,000 |          722.1 / 6,977.73 |         447.66 / 5,879.08 | 1.417× |  162.9% | too unstable to attribute |
| greet-13    |           3,000 |         741.94 / 2,969.32 |         594.36 / 2,469.71 | 1.217× |   37.5% | too unstable to attribute |
| greet-3328  |             100 |     28,933.75 / 175,042.5 |    43,821.05 / 279,068.34 | 0.674× |   30.7% | Blood slower              |
| sum-32      |          12,000 |         545.51 / 6,107.75 |          342.88 / 3,860.3 | 1.570× |   90.1% | too unstable to attribute |
| sum-4096    |           3,000 |       1,590.7 / 29,730.81 |      2,061.19 / 40,021.58 | 0.765× |  107.6% | too unstable to attribute |
| sum-1048576 |              24 | 138,460.08 / 1,038,717.04 | 200,982.65 / 1,750,458.33 | 0.724× |   55.6% | too unstable to attribute |
| asyncAdd    |              70 |     19,900.31 / 60,579.76 |     11,047.92 / 38,105.36 | 1.840× |   31.8% | Blood faster              |
| poolAdd     |              70 |     17,640.18 / 87,763.09 |     16,387.51 / 89,223.81 | 1.033× |   44.1% | too unstable to attribute |

### Blood before and after the adapter changes

| Work        |                    Before |                     After |  Ratio | A/A p95 | Outcome                   |
| ----------- | ------------------------: | ------------------------: | -----: | ------: | ------------------------- |
| add         |         449.11 / 6,611.99 |          510.94 / 7,249.4 | 0.876× |  193.7% | too unstable to attribute |
| scale       |         520.36 / 5,694.67 |         447.66 / 5,879.08 | 1.019× |  161.0% | too unstable to attribute |
| greet-13    |          693.4 / 3,050.72 |         594.36 / 2,469.71 | 1.153× |   37.5% | too unstable to attribute |
| greet-3328  |    43,180.84 / 309,032.92 |    43,821.05 / 279,068.34 | 0.999× |   52.7% | too unstable to attribute |
| sum-32      |         479.58 / 5,717.14 |          342.88 / 3,860.3 | 1.382× |   90.1% | too unstable to attribute |
| sum-4096    |      2,496.97 / 42,497.04 |      2,061.19 / 40,021.58 | 1.195× |  110.2% | too unstable to attribute |
| sum-1048576 | 256,712.67 / 2,377,364.58 | 200,982.65 / 1,750,458.33 | 1.284× |   52.2% | too unstable to attribute |
| asyncAdd    |     10,832.44 / 40,459.53 |     11,047.92 / 38,105.36 | 1.006× |   32.1% | too unstable to attribute |
| poolAdd     |     16,354.77 / 84,679.76 |     16,387.51 / 89,223.81 | 0.965× |   63.1% | too unstable to attribute |

## Calling thread CPU time

This diagnostic excludes time waiting to run. It covers synchronous calls only.

| Work        | Calls per batch |               napi-rs |                Blood |  Ratio | A/A p95 | Outcome      |
| ----------- | --------------: | --------------------: | -------------------: | -----: | ------: | ------------ |
| add         |          12,000 |       155.17 / 169.42 |         119 / 131.25 | 1.309× |    6.6% | Blood faster |
| scale       |          12,000 |       174.33 / 196.08 |      135.92 / 154.83 | 1.279× |    3.0% | Blood faster |
| greet-13    |           3,000 |          646.33 / 741 |         528.67 / 590 | 1.226× |    6.9% | Blood faster |
| greet-3328  |             100 |       24,435 / 28,090 |      36,065 / 40,770 | 0.678× |    3.5% | Blood slower |
| sum-32      |          12,000 |       306.17 / 353.08 |      205.17 / 237.17 | 1.490× |    6.8% | Blood faster |
| sum-4096    |           3,000 |        978.67 / 1,148 |  1,192.33 / 1,540.33 | 0.819× |   14.5% | Blood slower |
| sum-1048576 |              24 | 88,312.5 / 156,916.67 | 121,666.67 / 225,500 | 0.727× |   19.8% | Blood slower |

### Blood before and after the adapter changes

| Work        |                 Before |                After |  Ratio | A/A p95 | Outcome                   |
| ----------- | ---------------------: | -------------------: | -----: | ------: | ------------------------- |
| add         |        118.08 / 129.58 |         119 / 131.25 | 0.988× |    6.6% | too unstable to attribute |
| scale       |           131 / 150.33 |      135.92 / 154.83 | 0.965× |    3.4% | Blood slower              |
| greet-13    |           613.67 / 684 |         528.67 / 590 | 1.151× |    4.1% | Blood faster              |
| greet-3328  |        35,750 / 40,430 |      36,065 / 40,770 | 0.993× |    5.9% | too unstable to attribute |
| sum-32      |        275.67 / 312.83 |      205.17 / 237.17 | 1.336× |    5.9% | Blood faster              |
| sum-4096    |       1,395.67 / 1,748 |  1,192.33 / 1,540.33 | 1.164× |   14.5% | Blood faster              |
| sum-1048576 | 160,187.5 / 277,541.67 | 121,666.67 / 225,500 | 1.310× |   18.6% | Blood faster              |
