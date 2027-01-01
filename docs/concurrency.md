# Run parallel Blood work from Node

**Problem.** Selecting an async export tells Node where to run a call. A separate decision inside Blood determines how a CPU-heavy function divides work among tasks.

**Design.** In [parallel.blood](../examples/parallel.blood), a single `@js async tasks` function accepts a row of coordinates. It declares `needs { std.tasks.Tasks }` and calls `std.tasks.par_map` to calculate each point independently. Only the outer call reads the input and returns a typed array through Node-API. All task bodies stay inside Blood.

```blood
/// @js async tasks name=escapeCounts
pub fn escape_counts(xs: [f64], y: f64, limit: u32) -> Vec<u32> needs { std.tasks.Tasks } {
    std.tasks.par_map(xs) { x => escape(x, y, limit) }
}
```

Try the example from the repository root after `pnpm build`. Set `BLOOD_THREADS` before starting Node so the Blood runtime sees the requested pool width.

```sh
BLOOD_THREADS=2 node --import @farming-labs/blood-js/register --input-type=module <<'JS'
import { escapeCounts } from "./examples/parallel.blood"
const xs = Float64Array.of(-3, -1, 0, 2, 3)
console.log(await escapeCounts(xs, 0, 42))
JS
```

The result is `Uint32Array(5) [ 1, 42, 42, 2, 1 ]`. Each value is the number of iterations before that point leaves a circle of radius two, capped at 42. Blood preserves the input order even when tasks finish out of order.

**Scope.** The generated entry point provides `std.tasks.PoolTasks` around that call. A standalone file opts into the package's `.Scheduler` capability with the directive. An existing package also has to list `.Scheduler` in `package.blood`. Use `caps: [.Scheduler]` for a package that needs only that capability.

Declare `needs { std.tasks.Tasks }` on a free function, a stateless static method or a [portable class method](usage.md#run-class-methods-on-a-worker). Name [other services](usage.md#use-files-the-clock-and-other-services) beside it, for example `std.sys.Fs` for tasks that read files. Synchronous exports and callback arguments are rejected. Parallel tasks could otherwise race to write a callback's reply. Pass data into Blood and handle the returned Promise in JS. For a fallible function, put `fails { Fault }` after `needs { std.tasks.Tasks }`.

**Scheduling.** `async` queues one native job on Node's worker pool. `tasks` lets that job use Blood's scheduler. The caller can also help run queued tasks during a join. Keep stack usage modest, and bound the number of rows in flight to avoid occupying all of Node's workers. Use `std.tasks.Tasks.width()` to check the configured width. This example targets native Node addons. WebAssembly builds reject `@js async`.

**Cancellation.** Pass an optional final `AbortSignal` to `escapeCounts(xs, y, limit, signal)`. An already aborted call skips scheduling. Aborting a pending call rejects its Promise with `ERR_BLOOD_CANCELLED`. A running Blood computation can still finish. The addon discards its result. Choose a finite iteration limit and split large images into rows so you can stop submitting new work.

**Alternatives.** A synchronous export works for small inputs. Scheduling one native call for every point would cross the JS boundary repeatedly.

**Verification.** The [integration tests](../test/parallel.test.mjs) compare the raw addon with a sequential JavaScript implementation. They cover an empty row, copied input, repeated calls, cancellation, a declared failure and recovery after a task traps. They check the named async resource, JavaScript microtask progress, a two-slot Blood scheduler and refusal of unauthorized capabilities.
