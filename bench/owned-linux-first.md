# Native Node addon measurements

AMD EPYC 9V74 80-Core Processor, linux 7.0.0-1020-azure x64, Node v24.22.3. blood 0.0.27 (#b574eb11, store vintage #b6a0044a), Ubuntu clang version 18.1.3 (1ubuntu1), rustc 1.100.1 (20ddd0171 2026-11-25), napi-rs 3.18.0. Release builds use the default generic CPU targets.

Each entry gives **median / p95 nanoseconds per call** across 7874 batches. The ratio divides the comparison addon's time by the current Blood time, paired by round and direction. A value above 1 favors Blood. A/A shows the larger same-addon spread. See the [method and reproduction steps](README.md).

Each case warmed up for 8 batches per addon before 31 rounds of 127 forward and reverse pairs. Both addons copy a one-byte-offset Buffer into a new owned byte vector and give its storage to Node. Before uses the same Blood function with the ordinary transferable Buffer result. Preflight compares the Blood bodies, every byte, independent live outputs and transfer flags. Timed calls consume the length and both endpoints. The loop yields after each mirrored pair for native finalizers. No samples were discarded.

## Wall time

| Work         | Calls per batch |               napi-rs |               Blood |  Ratio | A/A p95 | Outcome                   |
| ------------ | --------------: | --------------------: | ------------------: | -----: | ------: | ------------------------- |
| copy-4096    |             256 |   1,143.79 / 2,837.32 | 1,245.47 / 3,067.16 | 0.916× |    2.2% | Blood slower              |
| copy-1048576 |               2 |    45,238 / 385,816.5 |    46,024 / 392,752 | 0.982× |    6.1% | too unstable to attribute |
| copy-8388621 |               1 | 374,073.5 / 3,184,838 | 396,407 / 3,483,397 | 0.945× |   20.6% | too unstable to attribute |

### Transferable and external Blood vectors

| Work         |              Before |               After |  Ratio | A/A p95 | Outcome      |
| ------------ | ------------------: | ------------------: | -----: | ------: | ------------ |
| copy-4096    | 1,018.63 / 2,290.56 | 1,245.47 / 3,067.16 | 0.817× |    2.4% | Blood slower |
| copy-1048576 |  89,370 / 661,581.5 |    46,024 / 392,752 | 1.934× |    5.6% | Blood faster |
| copy-8388621 | 845,228 / 6,952,754 | 396,407 / 3,483,397 | 2.125× |   28.3% | Blood faster |

## Calling thread CPU time

This diagnostic excludes time waiting to run. It covers synchronous calls only.

| Work         | Calls per batch |               napi-rs |                 Blood |  Ratio | A/A p95 | Outcome                   |
| ------------ | --------------: | --------------------: | --------------------: | -----: | ------: | ------------------------- |
| copy-4096    |             256 |   1,149.04 / 2,807.42 |   1,250.81 / 3,053.22 | 0.916× |    2.2% | Blood slower              |
| copy-1048576 |               2 |    45,868.5 / 386,320 |      46,652 / 393,511 | 0.981× |    6.0% | too unstable to attribute |
| copy-8388621 |               1 | 375,719.5 / 3,185,652 | 398,197.5 / 3,484,967 | 0.946× |   20.3% | too unstable to attribute |

### Transferable and external Blood vectors

| Work         |               Before |                 After |  Ratio | A/A p95 | Outcome      |
| ------------ | -------------------: | --------------------: | -----: | ------: | ------------ |
| copy-4096    |  1,024.16 / 2,279.13 |   1,250.81 / 3,053.22 | 0.818× |    2.4% | Blood slower |
| copy-1048576 | 90,016.5 / 662,165.5 |      46,652 / 393,511 | 1.919× |    5.9% | Blood faster |
| copy-8388621 |  847,867 / 6,946,629 | 398,197.5 / 3,484,967 | 2.122× |   28.2% | Blood faster |
