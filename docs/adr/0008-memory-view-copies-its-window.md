# The memory view marks its bytes from a copy of its window

The playground marks each register and flag that the last step changed. The memory view of 16 bytes follows the same rule. To tell which bytes changed, the machine needs the bytes as they were before the step. Before each step, it copies the 16 bytes of the window, and nothing else. `snapshot().changed.memory` gives the positions of the bytes that differ.

## Considered options

- **A journal of the writes**: cell80 writes memory directly in the wasm memory, with no callback. A journal would need a change in cell80 (z80-tdd, ADR 0001).
- **A copy of the 64 KB at each step**: 65 536 bytes copied for each instruction, 200 instructions a frame while the program runs.

## Consequences

- The machine must know the window: `watch(address)` sets it. `load` keeps it.
- A window that starts to be watched marks nothing: the machine has no copy of its bytes from before the last step.
- R is shown but never marked: it changes at each instruction, so its mark would carry no information.
