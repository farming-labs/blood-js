// Blood has room for 65,535 boxes, or 1,023 in WebAssembly. Instances outnumber them easily, so
// each JavaScript environment has one box per class: a store with a slot for every instance.
// It is open only while a state moves in or out, because a trap would strand all of them.
// If workers use a class, another thread can have its store open for a moment.
// A constant key spares every call the hash that identifies the type of a box.
export const keyOf = (name: string) => `BLOOD_JS_KEY_${name}`

export function addState(namespace: string, name: string, store: string, state: string) {
  return `blood_js_add<${namespace}.${name}>(${store}, ${keyOf(name)}, move ${state})`
}

export function storeHelpers(shared: boolean) {
  const needs = shared ? " needs { BloodJsThread }" : ""
  return `priv struct BloodJsSlot<T> { state: Vec<T>, next: u64 }
priv struct BloodJsStore<T> { slots: Vec<BloodJsSlot<T>>, free: u64, used: u64 }

priv fn blood_js_open<T: std.Storable>(
    store: u64, key: std.hot.BoxKey<BloodJsStore<T>>,
) -> Option<(std.hot.BoxLease<BloodJsStore<T>>, BloodJsStore<T>)>${needs} {
    while true {
        match move std.hot.try_box_lease<BloodJsStore<T>>(store, key) {
            .Claimed(opened) => { return .Some(move opened) },
            .Busy => { ${shared ? "BloodJsThread.pause()" : "return .None"} },
            .Invalid => { return .None },
        }
    }
    .None
}

priv fn blood_js_add<T: std.Storable>(
    store: u64, key: std.hot.BoxKey<BloodJsStore<T>>, move state: T,
) -> u64${needs} {
    let slot = BloodJsSlot<T> { state: Vec.with_capacity<T>(1u64), next: 0u64 }
    slot.state.push(move state)
    let room = Vec.new<BloodJsSlot<T>>()
    while move blood_js_open<T>(store, key) is .Some(opened) {
        let (lease, all) = move opened
        let id = all.free
        let size = all.slots.len()
        if id == 0u64 && size == all.slots.cap() {
            if room.cap() <= size {
                // Allocate with the store closed, because a failure traps.
                std.hot.box_restore<BloodJsStore<T>>(move lease, move all)
                room = Vec.with_capacity<BloodJsSlot<T>>(size * 2u64 + 16u64)
                continue
            }
            let slots = std.mem.replace(mut all.slots, move room)
            for old in move slots { all.slots.push(move old) }
        }
        if id == 0u64 {
            all.slots.push(move slot)
            id = size + 1u64
        } else {
            all.free = all.slots[id - 1u64].next
            all.slots[id - 1u64] = move slot
        }
        all.used += 1u64
        std.hot.box_restore<BloodJsStore<T>>(move lease, move all)
        return id
    }
    assert false
    0u64
}

priv fn blood_js_take<T: std.Storable>(
    store: u64, key: std.hot.BoxKey<BloodJsStore<T>>, id: u64,
) -> Option<T>${needs} {
    if move blood_js_open<T>(store, key) is .Some(opened) {
        let (lease, all) = move opened
        let state = all.slots[id - 1u64].state.try_pop()
        std.hot.box_restore<BloodJsStore<T>>(move lease, move all)
        return move state
    }
    .None
}

priv fn blood_js_put<T: std.Storable>(
    store: u64, key: std.hot.BoxKey<BloodJsStore<T>>, id: u64, move state: Option<T>,
)${needs} {
    if move state is .Some(value) {
        if move blood_js_open<T>(store, key) is .Some(opened) {
            let (lease, all) = move opened
            all.slots[id - 1u64].state.push(move value)
            std.hot.box_restore<BloodJsStore<T>>(move lease, move all)
        }
    }
}

priv fn blood_js_drop<T: std.Storable>(
    store: u64, key: std.hot.BoxKey<BloodJsStore<T>>, id: u64,
) -> bool${needs} {
    if move blood_js_open<T>(store, key) is .Some(opened) {
        let (lease, all) = move opened
        if id == 0u64 {
            std.hot.box_retire<BloodJsStore<T>>(move lease)
            return true
        }
        let empty = BloodJsSlot<T> { state: Vec.new<T>(), next: all.free }
        let old = std.mem.replace(mut all.slots[id - 1u64], move empty)
        let slots = Vec.new<BloodJsSlot<T>>()
        all.free = id
        all.used -= 1u64
        if all.used == 0u64 && all.slots.len() > 1024u64 {
            std.mem.swap(mut slots, mut all.slots)
            all.free = 0u64
        }
        std.hot.box_restore<BloodJsStore<T>>(move lease, move all)
    }
    true
}`
}
