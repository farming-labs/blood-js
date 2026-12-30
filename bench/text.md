# Native Node addon measurements

Apple M1, darwin 25.2.0 arm64, Node v24.21.0. blood 0.0.27 (#fcb6d629, store vintage #b6a0044a), Apple clang version 17.0.0 (clang-1700.3.19.1), rustc 1.99.1 (58cf8f9c3 2026-10-13), napi-rs 3.18.0. Release builds use the default generic CPU targets.

Each entry gives **median / p95 nanoseconds per call** across 1922 batches. The ratio divides the comparison addon's time by the current Blood time, paired by round and direction. A value above 1 favors Blood. A/A shows the larger same-addon spread. See the [method and reproduction steps](README.md).

Each case warmed up for 8 batches per addon before 31 rounds of 31 forward and reverse pairs. Each input has 3328 UTF-8 bytes. Only the character mix changes. No samples were discarded.

## Wall time

| Work          | Calls per batch |                napi-rs |                 Blood |  Ratio | A/A p95 | Outcome                   |
| ------------- | --------------: | ---------------------: | --------------------: | -----: | ------: | ------------------------- |
| ascii         |             100 |    1,126.25 / 1,585.83 |   1,130.42 / 1,563.34 | 0.995× |    2.2% | too unstable to attribute |
| one-accent    |             100 |    3,636.25 / 9,599.17 |  4,565.83 / 12,323.33 | 0.796× |   24.5% | Blood slower              |
| latin1        |             100 |   6,957.71 / 28,058.75 |  4,481.88 / 23,094.58 | 1.538× |   46.7% | Blood faster              |
| mixed         |             100 | 21,754.58 / 162,871.67 | 14,619.17 / 87,681.67 | 1.475× |   43.8% | Blood faster              |
| ascii-prefix  |             100 |  16,744.38 / 56,703.75 |  12,052.3 / 43,996.25 | 1.377× |   69.0% | too unstable to attribute |
| supplementary |             100 |     11,575 / 22,888.33 |  8,343.34 / 18,961.67 | 1.385× |   14.9% | Blood faster              |

### Blood before and after the adapter changes

| Work          |                 Before |                 After |  Ratio | A/A p95 | Outcome      |
| ------------- | ---------------------: | --------------------: | -----: | ------: | ------------ |
| ascii         |       1,265 / 1,755.84 |   1,130.42 / 1,563.34 | 1.118× |    2.8% | Blood faster |
| one-accent    |   6,266.67 / 15,087.08 |  4,565.83 / 12,323.33 | 1.360× |   24.6% | Blood faster |
| latin1        |  16,611.46 / 77,075.41 |  4,481.88 / 23,094.58 | 3.653× |   35.2% | Blood faster |
| mixed         | 33,035.84 / 193,487.91 | 14,619.17 / 87,681.67 | 2.311× |   43.8% | Blood faster |
| ascii-prefix  |  24,083.75 / 90,249.58 |  12,052.3 / 43,996.25 | 1.946× |   69.0% | Blood faster |
| supplementary |  17,826.46 / 38,040.84 |  8,343.34 / 18,961.67 | 2.130× |   12.1% | Blood faster |

## Calling thread CPU time

This diagnostic excludes time waiting to run. It covers synchronous calls only.

| Work          | Calls per batch |         napi-rs |          Blood |  Ratio | A/A p95 | Outcome                   |
| ------------- | --------------: | --------------: | -------------: | -----: | ------: | ------------------------- |
| ascii         |             100 |   1,140 / 1,590 |  1,150 / 1,540 | 1.000× |    2.5% | too unstable to attribute |
| one-accent    |             100 |   3,615 / 6,660 |  4,520 / 8,720 | 0.798× |   10.9% | Blood slower              |
| latin1        |             100 |  6,890 / 13,070 |  4,480 / 9,840 | 1.537× |   17.7% | Blood faster              |
| mixed         |             100 | 13,745 / 22,620 | 8,950 / 17,150 | 1.515× |   23.1% | Blood faster              |
| ascii-prefix  |             100 | 12,510 / 22,960 | 8,925 / 19,210 | 1.380× |   30.7% | Blood faster              |
| supplementary |             100 | 11,510 / 16,860 | 8,320 / 12,850 | 1.385× |    9.1% | Blood faster              |

### Blood before and after the adapter changes

| Work          |          Before |          After |  Ratio | A/A p95 | Outcome      |
| ------------- | --------------: | -------------: | -----: | ------: | ------------ |
| ascii         |   1,280 / 1,730 |  1,150 / 1,540 | 1.117× |    2.5% | Blood faster |
| one-accent    |  6,150 / 10,640 |  4,520 / 8,720 | 1.360× |   10.4% | Blood faster |
| latin1        | 16,265 / 27,630 |  4,480 / 9,840 | 3.634× |   13.3% | Blood faster |
| mixed         | 20,795 / 32,100 | 8,950 / 17,150 | 2.335× |   14.9% | Blood faster |
| ascii-prefix  | 17,820 / 29,290 | 8,925 / 19,210 | 1.926× |   30.7% | Blood faster |
| supplementary | 17,670 / 25,840 | 8,320 / 12,850 | 2.128× |    6.6% | Blood faster |
