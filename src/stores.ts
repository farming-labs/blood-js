// Blood has room for 65,535 boxes, or 1,023 in WebAssembly. Instances outnumber them easily, so
// each JavaScript environment has one box per class: a store with a slot for every instance.
// It is open only while a state moves in or out, because a trap would strand all of them.
// If workers use a class, another thread can have its store open for a moment.
// A constant key spares every call the hash that identifies the type of a box.
export const keyOf = (name: string) => `BLOOD_JS_KEY_${name.replaceAll(".", "__")}`

export function addState(type: string, name: string, store: string, state: string) {
  return `blood_js_add<${type}>(${store}, ${keyOf(name)}, move ${state})`
}

export function storeHelpers(shared: boolean) {
  const needs = shared ? " needs { BloodJsThread }" : ""
  return `priv struct BloodJsSlot<T> { state: Vec<T>, next: u64 }
priv struct BloodJsStore<T> { slots: Vec<BloodJsSlot<T>>, free: u64, used: u64 }

priv fn blood_js_open<T: std.Storable + ?Discard>(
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

priv fn blood_js_enter<T: std.Storable + ?Discard>(
    store: u64, key: std.hot.BoxKey<BloodJsStore<T>>,
) -> (std.hot.BoxLease<BloodJsStore<T>>, BloodJsStore<T>)${needs} {
    if move blood_js_open<T>(store, key) is .Some(opened) { return move opened }
    assert false
    blood_js_enter<T>(store, key)
}

// Blood has to see that no state is left in a vector before it frees it.
priv fn blood_js_empty<T: ?Discard>(move list: Vec<T>) {
    assert list.len() == 0u64
    match Vec.into_empty<T>(move list) {
        .Ok(done) => done,
        .Err(rest) => blood_js_empty<T>(move rest),
    }
}

priv fn blood_js_add<T: std.Storable + ?Discard>(
    store: u64, key: std.hot.BoxKey<BloodJsStore<T>>, move state: T,
) -> u64${needs} {
    let fresh = Vec.with_capacity<T>(1u64)
    fresh.push(move state)
    let room = Vec.new<BloodJsSlot<T>>()
    let id = 0u64
    while id == 0u64 {
        let (lease, all) = blood_js_enter<T>(store, key)
        let size = all.slots.len()
        let full = all.free == 0u64 && size == all.slots.cap()
        if full && room.cap() > size {
            std.mem.swap(mut all.slots, mut room)
            for old in move room { all.slots.push(move old) }
            room = Vec.new<BloodJsSlot<T>>()
            full = false
        }
        if !full {
            id = all.free
            if id == 0u64 {
                all.slots.push(BloodJsSlot<T> { state: Vec.new<T>(), next: 0u64 })
                id = size + 1u64
            } else { all.free = all.slots[id - 1u64].next }
            std.mem.swap(mut all.slots[id - 1u64].state, mut fresh)
            all.used += 1u64
        }
        std.hot.box_restore<BloodJsStore<T>>(move lease, move all)
        // Allocate with the store closed, because a failure traps.
        if full { room.reserve(size * 2u64 + 16u64) }
    }
    blood_js_empty<T>(move fresh)
    blood_js_empty<BloodJsSlot<T>>(move room)
    id
}

priv fn blood_js_take<T: std.Storable + ?Discard>(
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

priv fn blood_js_put<T: std.Storable + ?Discard>(
    store: u64, key: std.hot.BoxKey<BloodJsStore<T>>, id: u64, move state: Option<T>,
)${needs} {
    if move state is .Some(value) {
        let (lease, all) = blood_js_enter<T>(store, key)
        all.slots[id - 1u64].state.push(move value)
        std.hot.box_restore<BloodJsStore<T>>(move lease, move all)
    }
}

// Free the place of an instance and return its state, or close the store and return every state.
priv fn blood_js_drop<T: std.Storable + ?Discard>(
    store: u64, key: std.hot.BoxKey<BloodJsStore<T>>, id: u64,
) -> Vec<T>${needs} {
    let states = Vec.new<T>()
    let slots = Vec.new<BloodJsSlot<T>>()
    if move blood_js_open<T>(store, key) is .Some(opened) {
        let (lease, all) = move opened
        if id == 0u64 {
            std.mem.swap(mut slots, mut all.slots)
            std.hot.box_retire<BloodJsStore<T>>(move lease)
            blood_js_empty<BloodJsSlot<T>>(move all.slots)
        } else {
            std.mem.swap(mut all.slots[id - 1u64].state, mut states)
            all.slots[id - 1u64].next = all.free
            all.free = id
            all.used -= 1u64
            if all.used == 0u64 && all.slots.len() > 1024u64 {
                std.mem.swap(mut slots, mut all.slots)
                all.free = 0u64
            }
            std.hot.box_restore<BloodJsStore<T>>(move lease, move all)
        }
    }
    for slot in move slots { for state in move slot.state { states.push(move state) } }
    states
}`
}
