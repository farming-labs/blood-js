import {
  createReadableStream,
  createTransformStream,
  mapStream,
} from "@farming-labs/blood-js/streams"
import { applyTwice, visit } from "./await.blood"
import { greet } from "./math.blood"

const items = Int16Array.of(38, 39, 40)
const values = createReadableStream({ produce: visit.bind(null, items) })
const numbers = mapStream({
  source: values,
  task: (value, signal) => applyTwice(value, (n) => n + 1, signal),
})
const messages = numbers.pipeThrough(createTransformStream({ map: (n) => greet(String(n)) }))
for await (const message of messages) console.log(message)
