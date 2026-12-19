// Import the Oil instance's raw WebAssembly signatures. Swift's native
// calling convention adds two trailing context pointers to wasm imports.
// Clang declarations use the C ABI so no JavaScript trampoline is needed.
#include <stdint.h>
#include <stdbool.h>
#define OIL(name) __attribute__((import_module("oil"), import_name(name)))
OIL("begin_frame") void beginFrame(uint64_t, uint64_t);
OIL("arrange") void arrange(uint64_t);
OIL("retry_layout") bool retryLayout(bool);
OIL("state_slot") uint64_t stateSlot(uint64_t, uint64_t, bool);
OIL("focus_field") void focusField(uint64_t);
OIL("editing_field") uint64_t editingField(void);
OIL("alive") bool alive(uint64_t);
OIL("present") bool present(uint64_t);
OIL("metric") int64_t metric(uint64_t);
OIL("extent") int64_t extent(uint64_t, bool);
OIL("node") uint64_t newNode(uint64_t, int64_t, int64_t, int64_t, int64_t, int64_t);
OIL("append_child") void appendChild(uint64_t, uint64_t);
OIL("attribute") void attribute(uint64_t, uint64_t, int64_t);
OIL("custom_rect") void customRect(uint64_t, int64_t, int64_t, int64_t, int64_t);
#undef OIL
