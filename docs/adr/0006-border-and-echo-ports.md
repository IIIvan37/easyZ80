# The border and the echo of the address are ports too

Up to v0.2.0, `OUT` did nothing and only two ports answered `IN` (ADR 0002). The lesson on ports then had nothing to show for `OUT`, and it could not show that `IN A,(n)` puts A on the high byte of the address. Two ports now give the reader something to see:

| Port | Role |
|---|---|
| `#FE` | `OUT` sets the colour of a border 2 pixels wide around the screen: the low 4 bits pick one of the 16 colours, the high 4 bits do not count. `IN` still reads a random byte. |
| `#FD` | `IN` reads the high byte of the port address: B for `IN r,(C)`, the old A for `IN A,(n)`. `OUT` does nothing. |

## Consequences

- The border is black each time a program is loaded, so a program that never writes to port `#FE` keeps a black border.
- The ports are still decoded on the low byte only (ADR 0002): `OUT (C),A` reaches the border when C is `#FE`, whatever B holds.
- A step-by-step run shows what `IN A,(#FD)` reads: the value A held before the instruction.
- The border takes 2 of the beginner's pixels on each side, so the screen takes 288 px of the page instead of 256 px.
