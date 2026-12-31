# Native Node addon measurements

AMD EPYC 7763 64-Core Processor, linux 7.0.0-1020-azure x64, Node v24.22.3. blood 0.0.27 (#b574eb11, store vintage #b6a0044a), Ubuntu clang version 18.1.3 (1ubuntu1), rustc 1.100.1 (20ddd0171 2026-11-25), napi-rs 3.18.0. Release builds use the default generic CPU targets.

Each entry gives **median / p95 nanoseconds per call** across 1922 batches. The ratio divides the comparison addon's time by the current Blood time, paired by round and direction. A value above 1 favors Blood. A/A shows the larger same-addon spread. See the [method and reproduction steps](README.md).

Each case warmed up for 8 batches per addon before 31 rounds of 31 forward and reverse pairs. Each call returns a new independent external Buffer for the same one-byte-offset input. Rust and Before use eager vectors. Blood copies every byte before returning. Copies of at least 8 MiB can use up to three threads. Preflight checks every byte, writes to both sides, two live results and transfer flags. Copy reads the length and endpoints. Read compares every byte with the source. Overwrite fills the entire result and consumes its length and endpoints. Each row includes the call. The loop yields after each mirrored pair for native finalizers. No samples were discarded.

## Wall time

| Work               | Calls per batch |                 napi-rs |                     Blood |  Ratio | A/A p95 | Outcome                   |
| ------------------ | --------------: | ----------------------: | ------------------------: | -----: | ------: | ------------------------- |
| copy-4096          |             256 |     1,319.89 / 2,127.49 |       1,290.83 / 2,118.69 | 1.023× |    2.8% | too unstable to attribute |
| copy-1048576       |               2 |        83,554 / 459,720 |      83,205.5 / 463,226.5 | 1.004× |    5.6% | too unstable to attribute |
| copy-8388621       |               1 |   699,693.5 / 4,015,629 |     509,560.5 / 2,506,247 | 1.388× |  124.4% | too unstable to attribute |
| copy-33554445      |               1 | 18,324,794 / 19,667,054 |    8,841,884 / 11,938,989 | 2.099× |   27.8% | Blood faster              |
| read-4096          |             256 |     1,411.18 / 2,628.79 |        1,376.5 / 2,565.46 | 1.026× |    2.4% | Blood faster              |
| overwrite-4096     |             256 |        1,447.34 / 2,195 |        1,411.6 / 2,151.33 | 1.026× |    1.7% | Blood faster              |
| read-1048576       |               2 |   123,821.5 / 514,712.5 |       124,437.5 / 513,135 | 0.996× |    4.2% | too unstable to attribute |
| overwrite-1048576  |               2 |       107,784 / 504,694 |    107,501.25 / 501,167.5 | 1.004× |    6.4% | too unstable to attribute |
| read-8388621       |               1 |   1,089,603 / 4,512,349 |       910,738 / 2,761,094 | 1.193× |   44.5% | too unstable to attribute |
| overwrite-8388621  |               1 |   1,117,665 / 4,594,372 |     953,267.5 / 2,770,411 | 1.166× |   19.5% | too unstable to attribute |
| read-33554445      |               1 | 20,441,208 / 21,472,055 | 10,340,613.5 / 12,377,855 | 1.971× |    9.1% | Blood faster              |
| overwrite-33554445 |               1 | 19,719,988 / 20,931,904 |  9,696,795.5 / 12,648,258 | 2.024× |   11.0% | Blood faster              |

### Blood external vector and eager external slice

| Work               |                    Before |                     After |  Ratio | A/A p95 | Outcome                   |
| ------------------ | ------------------------: | ------------------------: | -----: | ------: | ------------------------- |
| copy-4096          |       1,382.45 / 2,264.39 |       1,290.83 / 2,118.69 | 1.072× |    2.8% | Blood faster              |
| copy-1048576       |        83,466 / 460,706.5 |      83,205.5 / 463,226.5 | 1.004× |    5.5% | too unstable to attribute |
| copy-8388621       |     702,102.5 / 3,987,958 |     509,560.5 / 2,506,247 | 1.392× |  124.4% | too unstable to attribute |
| copy-33554445      | 18,299,255.5 / 19,686,114 |    8,841,884 / 11,938,989 | 2.089× |   27.8% | Blood faster              |
| read-4096          |       1,466.75 / 2,684.55 |        1,376.5 / 2,565.46 | 1.067× |    2.7% | Blood faster              |
| overwrite-4096     |       1,505.29 / 2,255.86 |        1,411.6 / 2,151.33 | 1.067× |    2.0% | Blood faster              |
| read-1048576       |      124,628.25 / 519,246 |       124,437.5 / 513,135 | 1.001× |    4.7% | too unstable to attribute |
| overwrite-1048576  |      107,961.75 / 505,385 |    107,501.25 / 501,167.5 | 1.005× |    6.4% | too unstable to attribute |
| read-8388621       |     1,096,997 / 4,516,928 |       910,738 / 2,761,094 | 1.204× |   44.5% | too unstable to attribute |
| overwrite-8388621  |   1,122,414.5 / 4,581,509 |     953,267.5 / 2,770,411 | 1.169× |   19.5% | too unstable to attribute |
| read-33554445      |   20,408,153 / 21,487,147 | 10,340,613.5 / 12,377,855 | 1.966× |    9.1% | Blood faster              |
| overwrite-33554445 |   19,743,946 / 20,962,906 |  9,696,795.5 / 12,648,258 | 2.025× |   11.0% | Blood faster              |

## Process CPU time

Includes helper threads and concurrent activity such as garbage collection. CPU time can exceed wall time.

| Work               | Calls per batch |                 napi-rs |                   Blood |  Ratio | A/A p95 | Outcome                   |
| ------------------ | --------------: | ----------------------: | ----------------------: | -----: | ------: | ------------------------- |
| copy-4096          |             256 |     1,328.13 / 3,269.53 |     1,300.78 / 3,304.69 | 1.024× |    2.8% | too unstable to attribute |
| copy-1048576       |               2 |        85,000 / 835,000 |        84,500 / 935,000 | 1.009× |    6.1% | too unstable to attribute |
| copy-8388621       |               1 |     732,000 / 4,077,000 |   1,386,000 / 8,393,000 | 0.524× |  272.4% | too unstable to attribute |
| copy-33554445      |               1 | 19,536,000 / 28,491,000 | 24,689,000 / 33,252,000 | 0.782× |   47.2% | too unstable to attribute |
| read-4096          |             256 |     1,417.97 / 4,320.31 |     1,382.81 / 4,066.41 | 1.026× |    2.6% | Blood faster              |
| overwrite-4096     |             256 |     1,453.13 / 2,296.88 |     1,417.97 / 2,351.56 | 1.025× |    1.6% | Blood faster              |
| read-1048576       |               2 |     125,000 / 1,006,000 |       125,500 / 950,500 | 0.996× |    5.7% | too unstable to attribute |
| overwrite-1048576  |               2 |     109,500 / 1,350,000 |       109,000 / 888,000 | 1.005× |    8.6% | too unstable to attribute |
| read-8388621       |               1 |   1,119,500 / 6,047,000 |   1,704,000 / 9,573,000 | 0.666× |  179.0% | too unstable to attribute |
| overwrite-8388621  |               1 |   1,243,500 / 6,103,000 |   1,867,000 / 9,699,000 | 0.649× |  226.5% | too unstable to attribute |
| read-33554445      |               1 | 25,483,000 / 27,820,000 | 30,240,000 / 32,687,000 | 0.838× |   12.6% | Blood slower              |
| overwrite-33554445 |               1 | 23,512,500 / 29,414,000 | 28,506,500 / 33,712,000 | 0.825× |   15.0% | Blood slower              |

### Blood external vector and eager external slice

| Work               |                  Before |                   After |  Ratio | A/A p95 | Outcome                   |
| ------------------ | ----------------------: | ----------------------: | -----: | ------: | ------------------------- |
| copy-4096          |     1,390.63 / 4,175.78 |     1,300.78 / 3,304.69 | 1.070× |    2.8% | Blood faster              |
| copy-1048576       |        85,000 / 719,000 |        84,500 / 935,000 | 1.006× |    5.6% | too unstable to attribute |
| copy-8388621       |     740,500 / 4,060,000 |   1,386,000 / 8,393,000 | 0.532× |  272.4% | too unstable to attribute |
| copy-33554445      | 19,538,500 / 28,562,000 | 24,689,000 / 33,252,000 | 0.778× |   47.0% | too unstable to attribute |
| read-4096          |     1,472.66 / 4,351.56 |     1,382.81 / 4,066.41 | 1.067× |    2.6% | Blood faster              |
| overwrite-4096     |     1,511.72 / 2,386.72 |     1,417.97 / 2,351.56 | 1.066× |    2.1% | Blood faster              |
| read-1048576       |     126,000 / 1,571,000 |       125,500 / 950,500 | 1.004× |    7.7% | too unstable to attribute |
| overwrite-1048576  |       109,500 / 957,000 |       109,000 / 888,000 | 1.005× |    8.6% | too unstable to attribute |
| read-8388621       |   1,203,500 / 6,220,000 |   1,704,000 / 9,573,000 | 0.692× |  244.1% | too unstable to attribute |
| overwrite-8388621  |   1,194,000 / 6,026,000 |   1,867,000 / 9,699,000 | 0.634× |  208.6% | too unstable to attribute |
| read-33554445      | 25,427,500 / 27,940,000 | 30,240,000 / 32,687,000 | 0.838× |   13.4% | Blood slower              |
| overwrite-33554445 | 23,554,500 / 29,078,000 | 28,506,500 / 33,712,000 | 0.825× |   13.9% | Blood slower              |
