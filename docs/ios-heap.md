# ARM64 guest memory

Every simulated iOS process has a 64 MiB virtual heap. The [Oil arena](../oil/arena) owns its allocation index, free lists, mark bits, reuse decisions and collection threshold. The [CPU adapter](../runtime/ios/cpu.mjs) maps guest pages into Unicorn in 1 MiB increments and zeroes new memory, and also allocates [256 KiB bump slabs](../oil/machine/stub-results.oil) for the [native ARM64 `_swift_allocObject` stub](ios-runtime.md#native-arm64-stubs-memoization-and-text-caching) (each slab entry carries a 16-byte magic/size header recognized by `_malloc_size` and the arena adapter). The index and the pending objects share a 434-page Wasm workspace outside guest memory.

## Address lookup

Blocks start on 16-byte boundaries or a stricter alignment requested by the guest. A zero-byte allocation gets a distinct address. The [allocation index](../oil/arena/ownership.oil) records the exact requested size plus one so a missing block and a zero-byte block are distinct. A 16-bit entry holds most sizes. The largest entry selects a full-width size indexed by the 64 KiB region containing the start. Two blocks large enough to use that entry cannot start in the same region.

Each 1 KiB bucket has a 64-bit set of block starts and a pointer to the block crossing its lower boundary. A lookup selects the latest start at or before the pointer and checks its exact size. This rejects stale boundary pointers after a block is recycled. A pointer one byte past the final byte can keep an object alive. If a new block starts at that address, it wins.

## Guest and host roots

The [host adapter](../runtime/ios/arena.mjs) can traverse JavaScript objects and typed arrays. It supplies guest registers, stack memory, framework storage and non-executable image segments. The [Oil pointer scanner](../oil/arena/pointers.oil) checks unaligned Swift references including pointers carrying tag bits. Each guest has a private 64 KiB transfer buffer. Consecutive transfers overlap by five bytes so the low six bytes of every pointer occur together once.

Each marked object enters the scan queue once. A bucket uses a 64-bit mask of pending objects. When a mask goes from empty to nonempty, Oil links that bucket onto a stack. The queue fits all 4,194,304 possible block starts. JavaScript retains a separate queue for opaque host objects.

The object and state maps can attach host data to a guest address. Such entries become reachable when the corresponding guest block is marked. Static objects outside managed memory remain roots. Collection waits for a safe boundary when no guest callback, running task or opaque queued closure can hold an unreported pointer.

The [sweep](../oil/arena/sweep.oil) enumerates contiguous free spans without moving survivors. The adapter clears each span in guest RAM. Oil retires allocation records only after every clear succeeds. If a read fails, provisional marks are discarded. If clearing fails, provisional free lists are discarded too and the next safe boundary retries collection. This keeps a partially cleared span out of circulation.

## Byte transfers

The [machine](../oil/machine/memory.oil) checks the full source and destination against the mapped image, stack, symbol area and committed heap before copying an opaque Data payload. A range with an invalid tail fails before the first write. Overlapping transfers run backward when a forward write would overwrite unread bytes. The adapter uses one 4 KiB Unicorn scratch buffer. Swift copies that can publish a shared collection also run the ownership checks in the [Swift adapter](../runtime/ios/swift.mjs).

## Verification

From the project root with the Oil compiler and iOS runtime built, run

```sh
node scripts/compile-oil.mjs --check arena machine swift
node --test tests/oil-heap.test.mjs tests/cpu.test.mjs tests/oil-swift.test.mjs tests/collection-ownership.test.mjs tests/swift-data.test.mjs
node tests/heap-benchmark.mjs
```

The benchmark uses a local ARM64 fixture. Each of ten rounds allocates 100,000 mixed-size blocks, keeps every thirteenth address, forces collection and checks each survivor. Compare the median times on the same machine and confirm that heap size and reclaimed byte totals agree. For an end-to-end workload, [the guest benchmark](../tests/arena-benchmark.mjs) accepts an unmodified ARM64 program with a searchable list.
