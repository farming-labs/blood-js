# Build a Blood package

**Choose one `.blood` file as the JavaScript API.** Blood resolves its sibling modules and package dependencies. Only exports declared in that file appear in JavaScript. Keep records, enums and classes used in exported signatures in the entry so the declaration generator can read them.

## Try it

From this repository, run `pnpm build` once. Then build [the weather example](../examples/workspace/app/src/lib.blood).

```sh
node dist/cli.js build examples/workspace/app/src/lib.blood --release -o .blood-js/weather
node --input-type=module -e 'import { fahrenheit } from "./.blood-js/weather/index.js"; console.log(fahrenheit(10))'
```

This prints `50`. The generated package includes the host's `.node` file. Only the build machine needs Blood. To import the source during development, use the same entry with the Node hook.

```sh
node --import @farming-labs/blood-js/register --input-type=module -e 'import { fahrenheit } from "./examples/workspace/app/src/lib.blood"; console.log(fahrenheit(10))'
```

## Connect the packages

The entry declares `namespace weather.api`. Its public `fahrenheit` function calls `weather.convert` in [a sibling file](../examples/workspace/app/src/convert.blood). That function calls `measure.temperature`, which calls `scale.ratio`.

[The workspace](../examples/workspace/workspace.blood) includes `app` and `lib/*`. The [app manifest](../examples/workspace/app/package.blood) declares the dependency relative to its own directory.

```blood
Package {
    name: "weather"
    caps: []
    src: "src"
    deps: [Dep { name: "measure", source: .Path { path: "../lib/measure" } }]
}
```

[The measure package](../examples/workspace/lib/measure/package.blood) uses `Dep { name: "scale" }` to resolve another member by name. Both forms use Blood's package resolver.

## Rebuild on save

```js
import { build } from "@farming-labs/blood-js"

const result = build({
  entry: "examples/workspace/app/src/lib.blood",
  outDir: ".blood-js/weather",
})
console.log(result.sources)
```

`build` and `buildWasm` return absolute paths to the sources, manifests and lockfile in the build snapshot. The Vite SSR plugin tracks those files. Use `blood-js build <entry> --watch` to follow edits across a workspace. A failed rebuild keeps the last working addon. Restart an existing Node process to load a rebuilt binary.

## Resolution and permissions

- Discovery starts at the entry and looks for the nearest `package.blood` and its enclosing `workspace.blood`. Without a package, the file builds on its own. A broken project fails the build.
- Builds use Blood's offline, frozen resolver. Keep local packages in the workspace. For fetched packages, prepare the lockfile and cache separately. The builder never downloads dependencies or toolchains.
- Declare `caps` explicitly on each member and its dependencies. Use `caps: []` for code that needs no host access. The generated package requests only the entry package's declared capabilities. Blood checks the grants on every dependency. A project using `@js async tasks` must declare `.Scheduler` in its own manifest.
- Only build code you trust. A native addon runs in your Node process. The snapshot includes regular Blood files, manifests and the workspace lockfile. It skips hidden folders, `node_modules` and the output directory. Use local files within the workspace. Auxiliary C sources and other build assets are outside this snapshot.

## Build design

Copying only the entry breaks references to sibling functions. The builder snapshots the workspace and adds a separate binding package in a temporary directory. This keeps generated exports out of your source manifests. For single packages the temporary workspace carries the original toolchain pin and grants. The builder removes the snapshot after success or failure.

The native package's `bloodJs.sourceHash` includes the entry path and a sorted list of workspace-relative paths and content hashes. Moving the same workspace preserves the hash. Editing a local dependency changes it.

Run `node --test test/project.test.mjs` after `pnpm build` to check native and WebAssembly calls, direct imports, source hashes, rejected dependencies, atomic saves and Vite SSR reloads.
