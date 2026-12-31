# Native Node addon measurements

Apple M1, darwin 25.2.0 arm64, Node v24.21.0. blood 0.0.27 (#fcb6d629, store vintage #b6a0044a), Apple clang version 17.0.0 (clang-1700.3.19.1), rustc 1.99.1 (58cf8f9c3 2026-10-13), napi-rs 3.18.0. Release builds use the default generic CPU targets.

Each entry gives **median / p95 nanoseconds per call** across 1922 batches. The ratio divides the comparison addon's time by the current Blood time, paired by round and direction. A value above 1 favors Blood. A/A shows the larger same-addon spread. See the [method and reproduction steps](README.md).

Each case warmed up for 8 batches per addon before 31 rounds of 31 forward and reverse pairs. Both addons copy a one-byte-offset Buffer into a new owned byte vector and give its storage to Node. Before uses the same Blood function with the ordinary transferable Buffer result. Preflight compares the Blood bodies, every byte, independent live outputs and transfer flags. Timed calls consume the length and both endpoints. The loop yields after each mirrored pair for native finalizers. No samples were discarded.

## Wall time

| Work         | Calls per batch |               napi-rs |                Blood |  Ratio | A/A p95 | Outcome                   |
| ------------ | --------------: | --------------------: | -------------------: | -----: | ------: | ------------------------- |
| copy-4096    |             256 |  2,301.76 / 39,314.29 | 2,381.92 / 46,455.24 | 1.000× |  111.8% | too unstable to attribute |
| copy-1048576 |               2 |  33,937.5 / 135,458.5 |   33,760.5 / 137,625 | 1.013× |   25.0% | too unstable to attribute |
| copy-8388621 |               1 | 497,124.5 / 2,638,000 |  502,979 / 3,703,958 | 0.968× |   45.4% | too unstable to attribute |

### Transferable and external Blood vectors

| Work         |                Before |                After |  Ratio | A/A p95 | Outcome                   |
| ------------ | --------------------: | -------------------: | -----: | ------: | ------------------------- |
| copy-4096    |  2,028.81 / 34,948.73 | 2,381.92 / 46,455.24 | 0.844× |   65.9% | too unstable to attribute |
| copy-1048576 |   59,010.25 / 200,729 |   33,760.5 / 137,625 | 1.826× |   19.4% | Blood faster              |
| copy-8388621 | 1,040,396 / 6,329,291 |  502,979 / 3,703,958 | 2.025× |   45.4% | Blood faster              |

## Calling thread CPU time

This diagnostic excludes time waiting to run. It covers synchronous calls only.

| Work         | Calls per batch |             napi-rs |               Blood |  Ratio | A/A p95 | Outcome                   |
| ------------ | --------------: | ------------------: | ------------------: | -----: | ------: | ------------------------- |
| copy-4096    |             256 | 1,371.09 / 2,710.94 | 1,343.75 / 2,871.09 | 1.010× |   46.0% | too unstable to attribute |
| copy-1048576 |               2 |    35,000 / 108,000 |    34,500 / 110,500 | 1.000× |   24.7% | too unstable to attribute |
| copy-8388621 |               1 |   454,000 / 878,000 |   458,000 / 919,000 | 0.995× |   19.1% | too unstable to attribute |

### Transferable and external Blood vectors

| Work         |              Before |               After |  Ratio | A/A p95 | Outcome                   |
| ------------ | ------------------: | ------------------: | -----: | ------: | ------------------------- |
| copy-4096    | 1,242.19 / 2,492.19 | 1,343.75 / 2,871.09 | 0.940× |   47.9% | too unstable to attribute |
| copy-1048576 |    60,000 / 154,500 |    34,500 / 110,500 | 1.796× |   17.6% | Blood faster              |
| copy-8388621 | 898,500 / 1,684,000 |   458,000 / 919,000 | 2.000× |   19.1% | Blood faster              |
