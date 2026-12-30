# blood-js roadmap

**Write an ordinary Blood function and call it from Node.js through a native `.node` addon.**

Draft. The milestones below describe acceptance criteria. Implementation status will be updated after verification.

1. **Prove native loading.** Compile a standalone Blood module and register its functions through Node-API. A fresh Node process must load the binary directly, return 42 for `add(20, 22)`, reject invalid arguments and recover after a trapped call.
2. **Generate bindings and types.** A single command should produce the addon, ESM and CommonJS entry points, and declarations. Run the real compiler against the generated bridge and type-check consumers in strict mode. Reject unsupported signatures up front.
3. **Import Blood in development.** Provide an opt-in Node hook for relative `.blood` imports. Test a new process after a source edit, a failed build, and recovery. A production installation should run with only Node.
4. **Keep the event loop responsive.** Opt individual functions into Promise returns. Move work onto Node's worker pool, own input memory until completion, surface errors, and verify worker shutdown.
5. **Distribute native packages.** Test the packed command and the generated package separately. Verify each OS and CPU with a real load before claiming support. Include a practical example and a guide to deployment.
6. **Extend the toolchain.** Investigate server bundler integration, richer Blood types and an explicit browser WebAssembly target. Each needs its own tests. Never silently substitute a browser implementation for a failed native load.

First test target is macOS on Apple silicon. Publishing packages to a registry is a separate release step.
