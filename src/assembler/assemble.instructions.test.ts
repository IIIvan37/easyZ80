import { describe, expect, it } from "vitest";
import { assemble } from "./assemble.ts";

// The playground tells code from data with these addresses: a byte of DEFB can hold an opcode.
describe("assemble, where the instructions start", () => {
  it("gives the address of each instruction, not of the data", () => {
    const { instructions } = assemble(
      " org #8000\n ld a,1\nlabel: halt\n defb 8,#D9\n defw 1\n defs 2\n exx\n",
    );

    expect(instructions).toEqual([0x8000, 0x8002, 0x8009]);
  });

  it("gives no address for a line with an error", () => {
    expect(assemble(" ld a,1\n mov a,b\n halt\n").instructions).toEqual([0, 2]);
  });
});
