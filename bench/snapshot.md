# Native Node addon measurements

Apple M1, darwin 25.2.0 arm64, Node v24.21.0. blood 0.0.27 (#fcb6d629, store vintage #b6a0044a), Apple clang version 17.0.0 (clang-1700.3.19.1), rustc 1.99.1 (58cf8f9c3 2026-10-13), napi-rs 3.18.0. Release builds use the default generic CPU targets.

Each entry gives **median / p95 nanoseconds per call** across 1922 batches. The ratio divides the comparison addon's time by the current Blood time, paired by round and direction. A value above 1 favors Blood. A/A shows the larger same-addon spread. See the [method and reproduction steps](README.md).

Each case warmed up for 8 batches per addon before 31 rounds of 31 forward and reverse pairs. Each call returns a new independent external Buffer for the same one-byte-offset input. Rust and Before use eager vectors. Blood returns a slice snapshot that can defer page copies on macOS. Preflight checks every byte, writes to both sides, two live results and transfer flags. Copy reads the length and endpoints. Read compares every byte with the source. Overwrite fills the entire result and consumes its length and endpoints. Each row includes the call. The loop yields after each mirrored pair for native finalizers. No samples were discarded.

## Wall time

| Work              | Calls per batch |              napi-rs |                   Blood |   Ratio | A/A p95 | Outcome                   |
| ----------------- | --------------: | -------------------: | ----------------------: | ------: | ------: | ------------------------- |
| copy-4096         |             256 |    918.78 / 2,826.66 |       940.19 / 2,771.32 |  0.971× |   25.5% | too unstable to attribute |
| copy-1048576      |               2 |     38,552 / 138,750 |   39,020.75 / 145,229.5 |  0.996× |   23.0% | too unstable to attribute |
| copy-8388621      |               1 |  418,437.5 / 937,750 |        19,396 / 146,666 | 22.988× |   70.9% | Blood faster              |
| read-4096         |             256 |  1,038.74 / 2,660.32 |      1,039.06 / 2,529.3 |  1.003× |   12.3% | too unstable to attribute |
| overwrite-4096    |             256 |     970.7 / 2,423.34 |       975.67 / 2,536.62 |  0.990× |   12.9% | too unstable to attribute |
| read-1048576      |               2 | 58,416.5 / 170,166.5 |      58,042 / 175,937.5 |  1.008× |   13.3% | too unstable to attribute |
| overwrite-1048576 |               2 | 55,458.5 / 134,208.5 |     55,614.75 / 138,479 |  0.994× |   11.2% | too unstable to attribute |
| read-8388621      |               1 |  689,354 / 1,302,084 |     812,604 / 1,511,791 |  0.831× |   17.5% | Blood slower              |
| overwrite-8388621 |               1 |  605,750 / 1,324,708 | 1,569,187.5 / 3,726,583 |  0.382× |   17.4% | Blood slower              |

### Blood external vector and external slice snapshot

| Work              |                Before |                   After |   Ratio | A/A p95 | Outcome                   |
| ----------------- | --------------------: | ----------------------: | ------: | ------: | ------------------------- |
| copy-4096         |     920.82 / 2,763.83 |       940.19 / 2,771.32 |  0.987× |   43.6% | too unstable to attribute |
| copy-1048576      |      38,677 / 134,229 |   39,020.75 / 145,229.5 |  0.981× |   26.7% | too unstable to attribute |
| copy-8388621      |     419,521 / 982,708 |        19,396 / 146,666 | 22.708× |   70.9% | Blood faster              |
| read-4096         |     952.64 / 2,700.85 |      1,039.06 / 2,529.3 |  0.917× |   16.0% | too unstable to attribute |
| overwrite-4096    |     907.79 / 2,405.43 |       975.67 / 2,536.62 |  0.927× |   12.4% | too unstable to attribute |
| read-1048576      |    58,729 / 162,270.5 |      58,042 / 175,937.5 |  1.004× |   17.2% | too unstable to attribute |
| overwrite-1048576 |   55,541.75 / 129,375 |     55,614.75 / 138,479 |  0.991× |   12.2% | too unstable to attribute |
| read-8388621      |   666,959 / 1,373,625 |     812,604 / 1,511,791 |  0.828× |   16.3% | Blood slower              |
| overwrite-8388621 | 600,062.5 / 1,384,167 | 1,569,187.5 / 3,726,583 |  0.376× |   17.6% | Blood slower              |

## Calling thread CPU time

This diagnostic excludes time waiting to run. It covers synchronous calls only.

| Work              | Calls per batch |             napi-rs |                 Blood |   Ratio | A/A p95 | Outcome                   |
| ----------------- | --------------: | ------------------: | --------------------: | ------: | ------: | ------------------------- |
| copy-4096         |             256 |   910.16 / 2,242.19 |     921.88 / 2,281.25 |  0.974× |   15.2% | too unstable to attribute |
| copy-1048576      |               2 |    39,000 / 118,000 |      39,500 / 121,500 |  1.000× |   24.8% | too unstable to attribute |
| copy-8388621      |               1 |   411,000 / 769,000 |      22,000 / 130,000 | 19.362× |   66.7% | Blood faster              |
| read-4096         |             256 | 1,042.97 / 2,035.16 |   1,042.97 / 1,917.97 |  1.004× |   10.3% | too unstable to attribute |
| overwrite-4096    |             256 |   976.56 / 1,882.81 |     980.47 / 1,949.22 |  0.990× |   11.6% | too unstable to attribute |
| read-1048576      |               2 |    59,500 / 148,000 |      59,000 / 153,500 |  1.008× |   13.3% | too unstable to attribute |
| overwrite-1048576 |               2 |    56,500 / 122,500 |      56,500 / 124,500 |  0.996× |    9.0% | too unstable to attribute |
| read-8388621      |               1 | 687,000 / 1,158,000 |   814,000 / 1,206,000 |  0.833× |   16.5% | Blood slower              |
| overwrite-8388621 |               1 |   590,000 / 998,000 | 1,520,000 / 2,229,000 |  0.387× |   12.5% | Blood slower              |

### Blood external vector and external slice snapshot

| Work              |              Before |                 After |   Ratio | A/A p95 | Outcome                   |
| ----------------- | ------------------: | --------------------: | ------: | ------: | ------------------------- |
| copy-4096         |   906.25 / 2,285.16 |     921.88 / 2,281.25 |  0.981× |   25.4% | too unstable to attribute |
| copy-1048576      |    39,500 / 110,500 |      39,500 / 121,500 |  0.986× |   25.4% | too unstable to attribute |
| copy-8388621      |   411,000 / 784,000 |      22,000 / 130,000 | 19.245× |   66.7% | Blood faster              |
| read-4096         |   957.03 / 1,871.09 |   1,042.97 / 1,917.97 |  0.920× |   10.3% | too unstable to attribute |
| overwrite-4096    |   912.11 / 1,906.25 |     980.47 / 1,949.22 |  0.926× |    8.7% | too unstable to attribute |
| read-1048576      |    59,500 / 142,000 |      59,000 / 153,500 |  1.008× |   12.5% | too unstable to attribute |
| overwrite-1048576 |    56,500 / 123,500 |      56,500 / 124,500 |  1.000× |   11.0% | too unstable to attribute |
| read-8388621      | 664,000 / 1,189,000 |   814,000 / 1,206,000 |  0.828× |   16.3% | Blood slower              |
| overwrite-8388621 | 584,500 / 1,034,000 | 1,520,000 / 2,229,000 |  0.385× |   13.0% | Blood slower              |
