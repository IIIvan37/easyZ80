# Negative numbers, binary, `$` and simple expressions

Up to v0.2.0, an operand was a register, a number written in decimal or after `#`, or a label alone. The lessons then had to compute by hand what the source could say: `ld a,255` for -1, `ld hl,#4043` for the pixel at row 2, column 3. The assembler now reads what FantAMS reads for these cases, so each program still assembles the same with FantAMS (ADR 0003):

| Written | Value |
|---|---|
| `-1`, `-#10`, `-%1` | A negative number, in two's complement: `ld a,-1` stores `#FF`, `ld hl,-1` stores `#FFFF`. |
| `%1010` | A number in binary. |
| `$` | The address of the instruction. In `defb` and `defw`, the address of the item: `defb 1,$` stores `$` at the address after the `1`. |
| `screen+32*2+3` | `+ - * /` with their usual precedence, unary `+` and `-`, and brackets. Labels and constants can be used, wherever they are defined. In `equ`, brackets around the whole value only group: `five equ (2+3)` is 5. `/` truncates towards 0, as in FantAMS. |
| `(ix+fwd)`, `(iy-1+3)` | The displacement of IX and IY is an expression too. |

Brackets around the whole operand still read memory, as in FantAMS: `ld a,(5)` and `ld a,(2+3)` read the byte at that address, `ld a,(2+3)*4` and `ld a,(2)+(3)` load a number.

## Considered options

- **Everything FantAMS reads**: it also reads `$FF` as hexadecimal, `%` as the remainder of a division, `& | ^ ~ << >>`, characters in quotes and `low()`/`high()`. The tutorial writes `#FF` and needs none of the others yet. `$FF` and `%` would each give one symbol two meanings for a beginner. They are refused with "these operands", and a later version can add them.

## Consequences

- A byte takes -128 to 255, as in FantAMS. A word takes -32768 to 65535, where FantAMS wraps silently: `ld hl,65536` stays an error.
- A constant keeps its sign: after `minus equ -1`, `ld a,minus` stores `#FF` and `ld hl,minus` stores `#FFFF`.
- Two new errors: `number-too-small` and `division-by-zero`. A number that cannot be negative (a bit number, `im`, `rst`, the count of `defs`) refuses a negative value with "these operands".
