# Build a Blood package

**Choose one `.blood` file as the JavaScript API.** Blood resolves its sibling modules and package dependencies. JavaScript sees the functions, classes and constants of that file and of [the namespaces that it exports](#export-from-several-files). [Their types](#use-types-from-other-files) can come from any file of the project.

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

[The entry](../examples/workspace/app/src/lib.blood) declares `namespace weather.api`. Its public `fahrenheit` function calls `weather.convert` in [a sibling file](../examples/workspace/app/src/convert.blood). That function calls `measure.temperature`, which calls `scale.ratio`.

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

## Use types from other files

The entry can use the types of every file in the workspace by their full names. The example keeps its records in [model.blood](../examples/workspace/app/src/model.blood).

```blood
namespace weather.model

/// What a station measured.
pub struct Reading {
    pub station: str,
    pub celsius: i32,
    pub sky: Sky = .Clear,
}

pub enum Sky { Clear, Cloudy, Rain }
```

Its entry declares `pub fn warmest(readings: Vec<weather.model.Reading>) -> Option<weather.model.Reading>`. JavaScript passes plain objects.

```js
import { warmest } from "./.blood-js/weather/index.js"

const readings = [
  { station: "Adama", celsius: 24 },
  { station: "Dire Dawa", celsius: 31, sky: "Cloudy" },
]
console.log(warmest(readings)) // { station: "Dire Dawa", celsius: 31, sky: "Cloudy" }
```

The declarations export `Reading` and `Sky`, with the documentation from their file. `@js` lines such as `/// @js tag=type` belong above the type itself, wherever it is. Two types with the same last name stop the build. Add `/// @js name=` to one of them. Declare a wrapper such as `JSDate` once and use it in every file. `/// @js camelCase` in the entry also converts the fields of these types.

A type in another namespace holds only data, so each of its fields has to be public. To use a class from another file, [export its namespace](#export-from-several-files).

The manifest needs a `Dep` for each package that its sources name, as in any Blood program. `blood-js types` reads the other files without a compiler, and `--watch` follows them.

## Export from several files

Name other namespaces in a line above that of the entry. Their public functions, classes and [marked constants](usage.md#export-a-constant) become exports too.

```blood
/// @js export weather.station
namespace weather.api
```

The example keeps a class with its methods in [station.blood](../examples/workspace/app/src/station.blood).

```js
import { Station } from "./.blood-js/weather/index.js"

const station = new Station("Adama")
station.add(24)
station.add(31, "Cloudy")
console.log(station.warmest) // { station: "Adama", celsius: 31, sky: "Cloudy" }
```

- Put several names into one line, or write several lines. `/// @js export` without a name exports the other files that share the namespace of the entry.
- A namespace can fill several files, and it can belong to another package of the workspace.
- All exports share one list of names. Two with the same name stop the build. Add `/// @js name=` to one of them.
- `/// @js camelCase` in the entry also converts the names in these files. Only the `export` lines of the entry count.
- The entry can hold nothing but its namespace and these lines.
- Files that Blood treats as tests, such as `station_tests.blood`, export nothing.

## Rebuild on save

```js
import { build } from "@farming-labs/blood-js"

const result = build({
  entry: "examples/workspace/app/src/lib.blood",
  outDir: ".blood-js/weather",
})
console.log(result.sources)
```

`build` and `buildWasm` return absolute paths to the sources, manifests and lockfile in the build snapshot. The Vite SSR plugin tracks those files. Vite's dev server also finds new ones, while `vite build --watch` only follows those of its last build. Use `blood-js build <entry> --watch` to follow edits across a workspace. A failed rebuild keeps the last working addon. Restart an existing Node process to load a rebuilt binary.

## Resolution and permissions

- Discovery starts at the entry and looks for the nearest `package.blood` and its enclosing `workspace.blood`. Without a package, the file builds on its own. A broken project fails the build.
- Builds use Blood's offline, frozen resolver. Keep local packages in the workspace. For fetched packages, prepare the lockfile and cache separately. The builder never downloads dependencies or toolchains.
- Declare `caps` explicitly on each member and its dependencies. Use `caps: []` for code that needs no host access. The generated package requests only the entry package's declared capabilities. Blood checks the grants on every dependency. If a public function [needs a service](usage.md#use-files-the-clock-and-other-services), its own package must declare the capability, such as `.Fs` for files or `.Scheduler` for `@js async tasks`. The package of the entry needs it too, because it names everything that the addon can do.
- Only build code you trust. A native addon runs in your Node process. The snapshot includes regular Blood files, manifests and the workspace lockfile. It skips hidden folders, `node_modules` and the output directory. Use local files within the workspace. Auxiliary C sources and other build assets are outside this snapshot.

## Build design

Copying only the entry breaks references to sibling functions. The builder snapshots the workspace and adds a separate binding package in a temporary directory. This keeps generated exports out of your source manifests. For single packages the temporary workspace carries the original toolchain pin and grants. The builder removes the snapshot after success or failure.

The native package's `bloodJs.sourceHash` includes the entry path and a sorted list of workspace-relative paths and content hashes. Moving the same workspace preserves the hash. Editing a local dependency changes it.

Run `node --test test/project.test.mjs` after `pnpm build` to check native and WebAssembly calls, direct imports, source hashes, rejected dependencies, atomic saves and Vite SSR reloads.
