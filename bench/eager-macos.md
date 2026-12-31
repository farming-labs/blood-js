# Native Node addon measurements

Apple M1 (Virtual), darwin 24.6.0 arm64, Node v24.24.0. blood 0.0.27 (#fcb6d629, store vintage #b6a0044a), Apple clang version 17.0.0 (clang-1700.0.13.5), rustc 1.100.1 (20ddd0171 2026-11-25), napi-rs 3.18.0. Release builds use the default generic CPU targets.

Each entry gives **median / p95 nanoseconds per call** across 1922 batches. The ratio divides the comparison addon's time by the current Blood time, paired by round and direction. A value above 1 favors Blood. A/A shows the larger same-addon spread. See the [method and reproduction steps](README.md).

Each case warmed up for 8 batches per addon before 31 rounds of 31 forward and reverse pairs. Each call returns a new independent external Buffer for the same one-byte-offset input. Rust and Before use eager vectors. Blood copies every byte before returning. Copies of at least 8 MiB can use up to three threads. Preflight checks every byte, writes to both sides, two live results and transfer flags. Copy reads the length and endpoints. Read compares every byte with the source. Overwrite fills the entire result and consumes its length and endpoints. Each row includes the call. The loop yields after each mirrored pair for native finalizers. No samples were discarded.

## Wall time

| Work               | Calls per batch |                 napi-rs |                   Blood |  Ratio | A/A p95 | Outcome                   |
| ------------------ | --------------: | ----------------------: | ----------------------: | -----: | ------: | ------------------------- |
| copy-4096          |             256 |     1,065.59 / 2,922.69 |     1,063.48 / 2,871.91 | 1.006× |   31.6% | too unstable to attribute |
| copy-1048576       |               2 |     123,823 / 289,520.5 |     122,667 / 297,958.5 | 1.007× |   19.6% | too unstable to attribute |
| copy-8388621       |               1 |   1,038,583 / 2,277,709 |     683,354 / 1,896,459 | 1.571× |   21.6% | Blood faster              |
| copy-33554445      |               1 | 3,552,416.5 / 6,672,292 |   2,302,250 / 4,617,292 | 1.591× |   28.9% | Blood faster              |
| read-4096          |             256 |     1,102.95 / 2,984.86 |     1,106.12 / 2,941.89 | 0.998× |   18.9% | too unstable to attribute |
| overwrite-4096     |             256 |      1,036.7 / 2,624.18 |     1,047.52 / 2,550.78 | 0.994× |   10.2% | too unstable to attribute |
| read-1048576       |               2 |       141,948 / 368,833 |     141,177 / 370,166.5 | 1.012× |   19.4% | too unstable to attribute |
| overwrite-1048576  |               2 |       128,531 / 276,750 |    128,968.75 / 273,479 | 1.004× |   13.7% | too unstable to attribute |
| read-8388621       |               1 | 1,094,062.5 / 1,981,334 |     990,458 / 2,211,417 | 1.103× |   15.7% | too unstable to attribute |
| overwrite-8388621  |               1 |     931,354 / 1,684,875 |   786,333.5 / 1,408,042 | 1.206× |   15.5% | Blood faster              |
| read-33554445      |               1 |   4,885,396 / 8,280,917 | 3,992,291.5 / 6,270,541 | 1.244× |   14.1% | Blood faster              |
| overwrite-33554445 |               1 | 4,062,749.5 / 7,333,167 |   3,197,792 / 5,209,583 | 1.296× |   18.9% | Blood faster              |

### Blood external vector and eager external slice

| Work               |                 Before |                   After |  Ratio | A/A p95 | Outcome                   |
| ------------------ | ---------------------: | ----------------------: | -----: | ------: | ------------------------- |
| copy-4096          |    1,232.67 / 3,492.84 |     1,063.48 / 2,871.91 | 1.159× |   31.6% | too unstable to attribute |
| copy-1048576       | 122,395.75 / 318,916.5 |     122,667 / 297,958.5 | 1.015× |   18.9% | too unstable to attribute |
| copy-8388621       |  1,021,417 / 2,198,583 |     683,354 / 1,896,459 | 1.580× |   30.3% | Blood faster              |
| copy-33554445      |  3,558,625 / 6,546,083 |   2,302,250 / 4,617,292 | 1.571× |   28.9% | Blood faster              |
| read-4096          |    1,249.92 / 3,298.34 |     1,106.12 / 2,941.89 | 1.124× |    8.4% | Blood faster              |
| overwrite-4096     |    1,178.14 / 2,856.45 |     1,047.52 / 2,550.78 | 1.122× |   16.2% | too unstable to attribute |
| read-1048576       | 143,302.25 / 404,854.5 |     141,177 / 370,166.5 | 1.025× |   24.2% | too unstable to attribute |
| overwrite-1048576  |      130,677 / 293,000 |    128,968.75 / 273,479 | 1.018× |   13.7% | too unstable to attribute |
| read-8388621       |  1,096,708 / 2,153,625 |     990,458 / 2,211,417 | 1.088× |   15.7% | too unstable to attribute |
| overwrite-8388621  |  930,312.5 / 1,649,708 |   786,333.5 / 1,408,042 | 1.187× |   15.5% | Blood faster              |
| read-33554445      |  4,899,021 / 8,300,875 | 3,992,291.5 / 6,270,541 | 1.245× |   14.1% | Blood faster              |
| overwrite-33554445 |  4,078,000 / 7,254,875 |   3,197,792 / 5,209,583 | 1.298× |   22.9% | Blood faster              |

## Process CPU time

Includes helper threads and concurrent activity such as garbage collection. CPU time can exceed wall time.

| Work               | Calls per batch |                napi-rs |                  Blood |  Ratio | A/A p95 | Outcome                   |
| ------------------ | --------------: | ---------------------: | ---------------------: | -----: | ------: | ------------------------- |
| copy-4096          |             256 |    1,117.19 / 3,542.97 |       1,125 / 3,441.41 | 1.005× |   74.0% | too unstable to attribute |
| copy-1048576       |               2 |      126,000 / 575,500 |      124,000 / 500,000 | 1.000× |   21.5% | too unstable to attribute |
| copy-8388621       |               1 |  1,085,000 / 4,436,000 |  1,620,500 / 5,188,000 | 0.683× |   32.2% | Blood slower              |
| copy-33554445      |               1 |  3,714,000 / 8,849,000 | 5,924,500 / 10,755,000 | 0.629× |   52.8% | Blood slower              |
| read-4096          |             256 |       1,125 / 3,050.78 |    1,132.81 / 2,992.19 | 1.000× |   21.7% | too unstable to attribute |
| overwrite-4096     |             256 |    1,054.69 / 2,648.44 |    1,066.41 / 2,589.84 | 0.992× |   14.0% | too unstable to attribute |
| read-1048576       |               2 |      143,000 / 506,500 |      142,500 / 483,500 | 1.016× |   25.4% | too unstable to attribute |
| overwrite-1048576  |               2 |      129,500 / 412,000 |      129,250 / 462,000 | 1.008× |   13.7% | too unstable to attribute |
| read-8388621       |               1 |  1,114,000 / 4,735,000 |  1,830,000 / 6,119,000 | 0.597× |   12.8% | Blood slower              |
| overwrite-8388621  |               1 |    947,500 / 4,186,000 |  1,585,000 / 4,449,000 | 0.597× |   12.1% | Blood slower              |
| read-33554445      |               1 | 5,121,000 / 11,025,000 | 7,841,500 / 13,668,000 | 0.669× |   59.7% | too unstable to attribute |
| overwrite-33554445 |               1 | 4,242,500 / 10,085,000 | 7,071,000 / 12,149,000 | 0.611× |   45.1% | Blood slower              |

### Blood external vector and eager external slice

| Work               |                 Before |                  After |  Ratio | A/A p95 | Outcome                   |
| ------------------ | ---------------------: | ---------------------: | -----: | ------: | ------------------------- |
| copy-4096          |    1,296.88 / 4,093.75 |       1,125 / 3,441.41 | 1.161× |   54.6% | too unstable to attribute |
| copy-1048576       |      123,500 / 584,000 |      124,000 / 500,000 | 1.017× |   21.4% | too unstable to attribute |
| copy-8388621       |  1,069,500 / 4,423,000 |  1,620,500 / 5,188,000 | 0.679× |   22.0% | Blood slower              |
| copy-33554445      |  3,749,500 / 9,199,000 | 5,924,500 / 10,755,000 | 0.626× |   46.9% | Blood slower              |
| read-4096          |    1,281.25 / 3,382.81 |    1,132.81 / 2,992.19 | 1.131× |   23.3% | too unstable to attribute |
| overwrite-4096     |     1,203.13 / 2,937.5 |    1,066.41 / 2,589.84 | 1.126× |   14.0% | too unstable to attribute |
| read-1048576       |      145,500 / 686,000 |      142,500 / 483,500 | 1.033× |   33.4% | too unstable to attribute |
| overwrite-1048576  |      131,000 / 531,000 |      129,250 / 462,000 | 1.023× |   13.7% | too unstable to attribute |
| read-8388621       |  1,119,000 / 5,466,000 |  1,830,000 / 6,119,000 | 0.600× |   12.8% | Blood slower              |
| overwrite-8388621  |    949,000 / 4,227,000 |  1,585,000 / 4,449,000 | 0.591× |   17.6% | Blood slower              |
| read-33554445      | 5,148,500 / 11,064,000 | 7,841,500 / 13,668,000 | 0.675× |   54.9% | too unstable to attribute |
| overwrite-33554445 | 4,300,500 / 10,185,000 | 7,071,000 / 12,149,000 | 0.625× |   70.9% | too unstable to attribute |
