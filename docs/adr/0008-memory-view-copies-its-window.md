# The memory view marks its bytes from a copy of its window

The playground marks each register and flag that the last step changed. The memory view of 16 bytes follows the same rule. To tell which bytes changed, the machine needs the bytes as they were before the step. Before each step, it copies the 16 bytes of the window, and nothing else. `snapshot().changed.memory` gives the positions of the bytes that differ.

## Considered options

- **A journal of the writes**: cell80 writes memory directly in the wasm memory, with no callback. A journal would need a change in cell80 (z80-tdd, ADR 0001).
- **A copy of the 64 KB at each step**: 65 536 bytes copied for each instruction, 12 000 instructions a second while the program runs, 200 a frame at 60 Hz.

## Consequences

- The machine must know the window: `watch(address)` sets it. `load` keeps it.
- A window that starts to be watched marks nothing: the machine has no copy of its bytes from before the last step.

## Layout of the views

The memory view and R make the state column wider. Measured in Chromium, the screen, the state and a listing line of 4 bytes need 830px side by side. The blog's column is 46rem (736px) wide.

- **The listing goes under the screen** when the playground is narrower than 52rem, by a container query. In the blog, this is always the case. On a wider page, the 3 columns stay side by side.
- **The secondary registers show only when the program uses them**: when an instruction of the assembled program is `EXX` or `EX AF,AF'`. The assembler gives the address of each instruction, and the playground reads its opcode (`#D9` or `#08`). A comment does not count, and neither does a byte of `defb`: the listing shows `defb 8` as `EX AF,AF'`, and 9 playgrounds of the course have such a byte. While the code has errors, the column keeps its state, so that it does not come and go at each key. Only 2 of the 18 lessons use these registers. The memory view sets the width of the state column, so this rule makes the page simpler, not narrower.
- **R and the memory view always show.**
