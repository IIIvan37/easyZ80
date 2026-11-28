import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { assemble } from "../assembler/assemble.ts";
import { createMachine, type MachineOptions } from "./machine.ts";

const wasm = readFileSync(new URL("../cpu/cell80.wasm", import.meta.url));

async function machineRunning(source: string, options?: MachineOptions) {
  const { blocks, errors } = assemble(source);
  expect(errors).toEqual([]);
  const machine = await createMachine(wasm, options);
  machine.load(blocks);
  return machine;
}

describe("machine", () => {
  it("runs a program until it halts", async () => {
    const machine = await machineRunning("ld a,5\nhalt");

    machine.run(10);

    const { registers, halted } = machine.snapshot();
    expect(registers.af >> 8).toBe(5);
    expect(halted).toBe(true);
  });

  it("starts at the first block, so a program placed by org runs from there", async () => {
    const machine = await machineRunning("org #8000\nld a,7\nhalt");

    machine.run(10);

    expect(machine.snapshot().registers.af >> 8).toBe(7);
  });

  it("shows the bytes stored from #4000 on the screen", async () => {
    const machine = await machineRunning(
      "ld a,5\nld (#4000),a\nld (#43FF),a\nhalt",
    );

    machine.run(10);

    expect(machine.screen).toHaveLength(32 * 32);
    expect(machine.screen[0]).toBe(5);
    expect(machine.screen[32 * 32 - 1]).toBe(5);
  });

  it("reads a random byte from port #FE", async () => {
    const machine = await machineRunning("in a,(#FE)\nhalt", {
      random: () => 42,
    });

    machine.run(10);

    expect(machine.snapshot().registers.af >> 8).toBe(42);
  });

  it("reads the last key from port #FF once, then 0", async () => {
    const machine = await machineRunning(
      "in a,(#FF)\nld b,a\nin a,(#FF)\nld c,a\nhalt",
    );

    machine.pressKey("a");
    machine.run(10);

    const { bc } = machine.snapshot().registers;
    expect(bc).toBe(65 * 256 + 0);
  });

  it.each([
    ["OUT (n),A", "ld a,#F2\nout (#FE),a\nhalt"],
    ["OUT (C),A", "ld bc,#12FE\nld a,#F2\nout (c),a\nhalt"],
  ])(
    "takes the border colour from the low 4 bits written to port #FE: %s",
    async (_, source) => {
      const machine = await machineRunning(source);

      machine.run(10);

      expect(machine.border).toBe(2);
    },
  );

  it("starts each load with a black border", async () => {
    const source = "ld a,5\nout (#FE),a\nhalt";
    const machine = await machineRunning(source);
    machine.run(10);

    machine.load(assemble(source).blocks);

    expect(machine.border).toBe(0);
  });

  it("ignores a byte written to port #FD", async () => {
    const machine = await machineRunning("ld a,5\nout (#FD),a\nhalt");

    machine.run(10);

    expect(machine.border).toBe(0);
  });

  it("reads from port #FD the high byte of the port address", async () => {
    const machine = await machineRunning(
      "ld a,#12\nin a,(#FD)\nld bc,#34FD\nin e,(c)\nhalt",
    );

    machine.run(10);

    const { af, de } = machine.snapshot().registers;
    expect([af >> 8, de & 0xff]).toEqual([0x12, 0x34]);
  });

  it("counts the instructions run and stops stepping once halted", async () => {
    const machine = await machineRunning("nop\nhalt");

    expect(machine.run(10)).toBe(2);
    expect(machine.step()).toBe(false);
    expect(machine.snapshot().steps).toBe(2);
  });

  it("reads the flags from F", async () => {
    const machine = await machineRunning("xor a\nhalt");

    machine.step();

    expect(machine.snapshot().flags).toEqual({
      S: false,
      Z: true,
      H: false,
      PV: true,
      N: false,
      C: false,
    });
  });

  it("names the registers and flags the last instruction changed", async () => {
    const machine = await machineRunning("ld a,5\nxor a\nhalt");
    const changed = () => machine.snapshot().changed;

    expect(changed()).toEqual({ registers: [], flags: [], memory: [] });

    machine.step();
    expect(changed()).toEqual({
      registers: ["af", "pc"],
      flags: [],
      memory: [],
    });

    // F starts at #FF: Z and P/V go to 1 again, which is no change.
    machine.step();
    expect(changed()).toEqual({
      registers: ["af", "pc"],
      flags: ["S", "H", "N", "C"],
      memory: [],
    });

    machine.run(10);
    expect(changed()).toEqual({ registers: ["pc"], flags: [], memory: [] });

    machine.load(assemble("halt").blocks);
    expect(changed()).toEqual({ registers: [], flags: [], memory: [] });
  });

  it("counts in R each opcode fetched, prefixes included", async () => {
    const machine = await machineRunning("nop\nld ix,0\nhalt");

    machine.run(2);

    expect(machine.snapshot().r).toBe(3);
  });

  it("shows the 16 bytes stored from the address it watches", async () => {
    const machine = await machineRunning("ld bc,#0507\npush bc\nhalt");

    machine.watch(0xfff0);
    machine.run(10);

    expect(machine.snapshot().memory).toEqual({
      address: 0xfff0,
      bytes: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x07, 0x05, 0],
    });
  });

  it("names the positions in the window of the bytes the last instruction changed", async () => {
    const machine = await machineRunning("ld bc,#0507\npush bc\nhalt");
    machine.watch(0xfff0);
    const changed = () => machine.snapshot().changed.memory;

    machine.step();
    expect(changed()).toEqual([]);

    machine.step();
    expect(changed()).toEqual([13, 14]);

    machine.step();
    expect(changed()).toEqual([]);
  });

  it("marks nothing in a window it starts to watch", async () => {
    const machine = await machineRunning("ld bc,#0507\npush bc\nhalt");
    machine.watch(0xfff0);
    machine.run(2);

    machine.watch(0xfff8);

    expect(machine.snapshot().changed.memory).toEqual([]);
  });

  it("marks no byte after a load, even where the new program differs", async () => {
    const machine = await machineRunning("ld a,1\nhalt");
    machine.step();

    machine.load(assemble("ld a,2\nhalt").blocks);

    expect(machine.snapshot().changed.memory).toEqual([]);
  });

  it("keeps the watched address across a load", async () => {
    const machine = await machineRunning("halt");
    machine.watch(0xfff0);

    machine.load(assemble("nop").blocks);

    expect(machine.snapshot().memory.address).toBe(0xfff0);
  });

  it("goes on from #0000 when the window passes #FFFF", async () => {
    const machine = await machineRunning("ld bc,#0507\npush bc\nhalt");

    machine.watch(0xfff8);
    machine.run(10);

    expect(machine.snapshot().memory.bytes).toEqual([
      0, 0, 0, 0, 0, 0x07, 0x05, 0, 0x01, 0x07, 0x05, 0xc5, 0x76, 0, 0, 0,
    ]);
  });

  it("decodes the instruction at PC", async () => {
    const machine = await machineRunning("ld a,5\nld hl,#4000\nhalt");

    machine.step();

    expect(machine.snapshot().next).toEqual({ text: "LD HL,#4000", length: 3 });
  });

  it("lists the instructions stored in a range, with their bytes", async () => {
    const machine = await machineRunning("ld a,5\nld (#4000),a\nhalt");

    expect(machine.listing(0, 6)).toEqual([
      { address: 0, bytes: [0x3e, 0x05], text: "LD A,#05" },
      { address: 2, bytes: [0x32, 0x00, 0x40], text: "LD (#4000),A" },
      { address: 5, bytes: [0x76], text: "HALT" },
    ]);
  });
});
