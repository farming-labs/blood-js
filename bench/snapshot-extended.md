# Native Node addon measurements

Apple M1, darwin 25.2.0 arm64, Node v24.21.0. blood 0.0.27 (#fcb6d629, store vintage #b6a0044a), Apple clang version 17.0.0 (clang-1700.3.19.1), rustc 1.99.1 (58cf8f9c3 2026-10-13), napi-rs 3.18.0. Release builds use the default generic CPU targets.

Each entry gives **median / p95 nanoseconds per call** across 7874 batches. The ratio divides the comparison addon's time by the current Blood time, paired by round and direction. A value above 1 favors Blood. A/A shows the larger same-addon spread. See the [method and reproduction steps](README.md).

Each case warmed up for 8 batches per addon before 31 rounds of 127 forward and reverse pairs. Each call returns a new independent external Buffer for the same one-byte-offset input. Rust and Before use eager vectors. Blood returns a slice snapshot that can defer page copies on macOS. Preflight checks every byte, writes to both sides, two live results and transfer flags. Copy reads the length and endpoints. Read compares every byte with the source. Overwrite fills the entire result and consumes its length and endpoints. Each row includes the call. The loop yields after each mirrored pair for native finalizers. No samples were discarded.

## Wall time

| Work              | Calls per batch |               napi-rs |                 Blood |   Ratio | A/A p95 | Outcome                   |
| ----------------- | --------------: | --------------------: | --------------------: | ------: | ------: | ------------------------- |
| copy-4096         |             256 |     879.15 / 2,298.18 |     866.21 / 2,108.56 |  1.016× |   10.1% | too unstable to attribute |
| copy-1048576      |               2 |  37,166.5 / 134,958.5 |    37,000 / 138,562.5 |  1.013× |   14.3% | too unstable to attribute |
| copy-8388621      |               1 | 494,270.5 / 1,128,750 |    28,541.5 / 203,500 | 17.815× |   47.2% | Blood faster              |
| read-4096         |             256 |   1,833.41 / 9,645.18 |  1,767.66 / 10,043.13 |  1.045× |   61.6% | too unstable to attribute |
| overwrite-4096    |             256 |   1,537.6 / 10,008.79 |   1,498.37 / 9,196.13 |  1.037× |   68.4% | too unstable to attribute |
| read-1048576      |               2 |   67,677.25 / 446,250 | 67,010.25 / 397,666.5 |  1.006× |   47.9% | too unstable to attribute |
| overwrite-1048576 |               2 |    58,667 / 161,812.5 | 58,447.75 / 151,791.5 |  1.004× |    8.5% | too unstable to attribute |
| read-8388621      |               1 | 961,895.5 / 5,077,416 |   955,625 / 5,807,875 |  0.944× |   24.7% | too unstable to attribute |
| overwrite-8388621 |               1 |   692,104 / 3,124,167 | 1,979,979 / 9,431,292 |  0.360× |   18.7% | Blood slower              |

### Blood external vector and external slice snapshot

| Work              |                Before |                 After |   Ratio | A/A p95 | Outcome                   |
| ----------------- | --------------------: | --------------------: | ------: | ------: | ------------------------- |
| copy-4096         |     793.95 / 2,121.74 |     866.21 / 2,108.56 |  0.920× |   11.0% | too unstable to attribute |
| copy-1048576      | 37,093.75 / 133,916.5 |    37,000 / 138,562.5 |  1.003× |   15.8% | too unstable to attribute |
| copy-8388621      | 490,291.5 / 1,160,125 |    28,541.5 / 203,500 | 17.328× |   47.2% | Blood faster              |
| read-4096         |   1,565.35 / 8,239.42 |  1,767.66 / 10,043.13 |  0.924× |   61.6% | too unstable to attribute |
| overwrite-4096    |   1,317.06 / 9,198.57 |   1,498.37 / 9,196.13 |  0.899× |   68.4% | too unstable to attribute |
| read-1048576      |   68,135.25 / 476,917 | 67,010.25 / 397,666.5 |  1.022× |   51.2% | too unstable to attribute |
| overwrite-1048576 |      58,854 / 149,500 | 58,447.75 / 151,791.5 |  1.007× |    7.8% | too unstable to attribute |
| read-8388621      |   956,604 / 5,448,625 |   955,625 / 5,807,875 |  0.956× |   26.5% | too unstable to attribute |
| overwrite-8388621 | 683,437.5 / 2,983,333 | 1,979,979 / 9,431,292 |  0.349× |   18.2% | Blood slower              |

## Calling thread CPU time

This diagnostic excludes time waiting to run. It covers synchronous calls only.

| Work              | Calls per batch |             napi-rs |                 Blood |   Ratio | A/A p95 | Outcome                   |
| ----------------- | --------------: | ------------------: | --------------------: | ------: | ------: | ------------------------- |
| copy-4096         |             256 |   882.81 / 1,773.44 |     871.09 / 1,671.88 |  1.017× |    7.3% | too unstable to attribute |
| copy-1048576      |               2 |    38,000 / 112,000 |      37,500 / 112,000 |  1.013× |   13.6% | too unstable to attribute |
| copy-8388621      |               1 |   451,000 / 801,000 |      31,000 / 162,000 | 15.085× |   45.0% | Blood faster              |
| read-4096         |             256 |    1,375 / 3,257.81 |   1,333.98 / 3,121.09 |  1.043× |   28.0% | too unstable to attribute |
| overwrite-4096    |             256 | 1,265.63 / 2,960.94 |   1,238.28 / 2,894.53 |  1.028× |   21.4% | too unstable to attribute |
| read-1048576      |               2 |    65,500 / 188,000 |      65,000 / 183,500 |  1.009× |   33.1% | too unstable to attribute |
| overwrite-1048576 |               2 |    59,000 / 130,500 |      59,000 / 128,000 |  1.000× |    8.3% | too unstable to attribute |
| read-8388621      |               1 | 882,000 / 1,595,000 |   890,000 / 1,742,000 |  0.999× |   17.1% | too unstable to attribute |
| overwrite-8388621 |               1 | 628,000 / 1,109,000 | 1,632,500 / 2,311,000 |  0.391× |   13.9% | Blood slower              |

### Blood external vector and external slice snapshot

| Work              |              Before |                 After |   Ratio | A/A p95 | Outcome                   |
| ----------------- | ------------------: | --------------------: | ------: | ------: | ------------------------- |
| copy-4096         |   800.78 / 1,609.38 |     871.09 / 1,671.88 |  0.920× |    8.8% | too unstable to attribute |
| copy-1048576      |    37,500 / 111,500 |      37,500 / 112,000 |  1.000× |   23.3% | too unstable to attribute |
| copy-8388621      |   446,000 / 799,000 |      31,000 / 162,000 | 14.876× |   45.0% | Blood faster              |
| read-4096         | 1,171.88 / 3,238.28 |   1,333.98 / 3,121.09 |  0.887× |   44.4% | too unstable to attribute |
| overwrite-4096    | 1,093.75 / 2,910.16 |   1,238.28 / 2,894.53 |  0.899× |   26.1% | too unstable to attribute |
| read-1048576      |    66,000 / 189,500 |      65,000 / 183,500 |  1.016× |   33.1% | too unstable to attribute |
| overwrite-1048576 |    59,000 / 129,500 |      59,000 / 128,000 |  1.000× |    8.2% | too unstable to attribute |
| read-8388621      | 876,000 / 1,592,000 |   890,000 / 1,742,000 |  1.003× |   12.3% | too unstable to attribute |
| overwrite-8388621 | 628,000 / 1,085,000 | 1,632,500 / 2,311,000 |  0.387× |    7.9% | Blood slower              |
