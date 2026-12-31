# Native Node addon measurements

AMD EPYC 9V74 80-Core Processor, linux 7.0.0-1020-azure x64, Node v24.22.3. blood 0.0.27 (#b574eb11, store vintage #b6a0044a), Ubuntu clang version 18.1.3 (1ubuntu1), rustc 1.100.1 (20ddd0171 2026-11-25), napi-rs 3.18.0. Release builds use the default generic CPU targets.

Each entry gives **median / p95 nanoseconds per call** across 7874 batches. The ratio divides the comparison addon's time by the current Blood time, paired by round and direction. A value above 1 favors Blood. A/A shows the larger same-addon spread. See the [method and reproduction steps](README.md).

Each case warmed up for 8 batches per addon before 31 rounds of 127 forward and reverse pairs. Both addons copy a one-byte-offset Buffer into a new owned byte vector and give its storage to Node. Before uses the same Blood function with the ordinary transferable Buffer result. Preflight compares the Blood bodies, every byte, independent live outputs and transfer flags. Timed calls consume the length and both endpoints. The loop yields after each mirrored pair for native finalizers. No samples were discarded.

## Wall time

| Work         | Calls per batch |              napi-rs |                 Blood |  Ratio | A/A p95 | Outcome                   |
| ------------ | --------------: | -------------------: | --------------------: | -----: | ------: | ------------------------- |
| copy-4096    |             256 |   1,198.6 / 2,946.35 |   1,306.29 / 3,175.99 | 0.918× |    1.7% | Blood slower              |
| copy-1048576 |               2 | 44,419.5 / 338,414.5 |      45,243 / 440,999 | 0.981× |    6.5% | too unstable to attribute |
| copy-8388621 |               1 |  422,957 / 3,874,213 | 456,492.5 / 3,954,324 | 0.930× |   16.5% | too unstable to attribute |

### Transferable and external Blood vectors

| Work         |                Before |                 After |  Ratio | A/A p95 | Outcome      |
| ------------ | --------------------: | --------------------: | -----: | ------: | ------------ |
| copy-4096    |   1,091.25 / 2,446.11 |   1,306.29 / 3,175.99 | 0.834× |    1.6% | Blood slower |
| copy-1048576 |    83,145.5 / 654,450 |      45,243 / 440,999 | 1.832× |    5.3% | Blood faster |
| copy-8388621 | 961,347.5 / 7,447,313 | 456,492.5 / 3,954,324 | 2.099× |   17.3% | Blood faster |

## Calling thread CPU time

This diagnostic excludes time waiting to run. It covers synchronous calls only.

| Work         | Calls per batch |               napi-rs |                 Blood |  Ratio | A/A p95 | Outcome                   |
| ------------ | --------------: | --------------------: | --------------------: | -----: | ------: | ------------------------- |
| copy-4096    |             256 |   1,203.91 / 2,917.68 |   1,311.67 / 3,154.08 | 0.918× |    1.8% | Blood slower              |
| copy-1048576 |               2 |  45,026.5 / 335,606.5 | 45,840.25 / 441,563.5 | 0.982× |    6.5% | too unstable to attribute |
| copy-8388621 |               1 | 424,988.5 / 3,876,206 |   458,658 / 3,956,784 | 0.931× |   16.3% | too unstable to attribute |

### Transferable and external Blood vectors

| Work         |              Before |                 After |  Ratio | A/A p95 | Outcome      |
| ------------ | ------------------: | --------------------: | -----: | ------: | ------------ |
| copy-4096    | 1,096.41 / 2,426.75 |   1,311.67 / 3,154.08 | 0.834× |    1.7% | Blood slower |
| copy-1048576 |  83,791.5 / 655,054 | 45,840.25 / 441,563.5 | 1.819× |    5.7% | Blood faster |
| copy-8388621 | 964,652 / 7,445,196 |   458,658 / 3,956,784 | 2.096× |   17.1% | Blood faster |
