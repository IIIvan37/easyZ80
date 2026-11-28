import type { Block } from "../assembler/assemble.ts";
import {
  type Cell80,
  decode,
  type Instruction,
  MEMORY_SIZE,
  NO_DEVICES,
} from "../cpu/cell80.ts";

// The layout of cell80's STATE: the 16-bit registers in this order, then I, R,
// WZ, IM, IFF1, IFF2, Q and the halted flag.
const WORD_NAMES = [
  "af",
  "bc",
  "de",
  "hl",
  "afPrime",
  "bcPrime",
  "dePrime",
  "hlPrime",
  "ix",
  "iy",
  "sp",
  "pc",
] as const;
const AF_SLOT = WORD_NAMES.indexOf("af");
const R_SLOT = WORD_NAMES.length + 1;
const HALTED_SLOT = 19;
const SCREEN_START = 0x4000;
/** The screen's width and height, in pixels. */
export const SCREEN_SIZE = 32;
/** IN reads a random byte. */
const RANDOM_PORT = 0xfe;
/** OUT sets the border colour: the same port as RANDOM_PORT (ADR 0006). */
const BORDER_PORT = RANDOM_PORT;
/** IN reads the high byte of the port address (ADR 0006). */
const ECHO_PORT = 0xfd;
const KEY_PORT = 0xff;
const STATE_LENGTH = 20;
/** The bytes that the memory window shows. */
export const WINDOW_SIZE = 16;

export type Registers = Readonly<Record<(typeof WORD_NAMES)[number], number>>;

/** The documented flags of F and their bit; bits 5 and 3 are left out. */
const FLAG_BITS = { S: 7, Z: 6, H: 4, PV: 2, N: 1, C: 0 } as const;

export type Flags = Readonly<Record<keyof typeof FLAG_BITS, boolean>>;

export const FLAG_NAMES = Object.keys(FLAG_BITS) as readonly (keyof Flags)[];

/** An instruction stored in memory, as the listing shows it. */
export interface ListingLine {
  readonly address: number;
  readonly bytes: readonly number[];
  readonly text: string;
}

/**
 * The registers and flags whose value differs, in the order of `Registers` and
 * `Flags`, and the positions in the memory window of the bytes that differ.
 */
export interface Changes {
  readonly registers: readonly (keyof Registers)[];
  readonly flags: readonly (keyof Flags)[];
  readonly memory: readonly number[];
}

/** Bytes of memory, from `address` on. */
export interface MemoryWindow {
  readonly address: number;
  readonly bytes: readonly number[];
}

export interface Snapshot {
  readonly registers: Registers;
  readonly flags: Flags;
  /** What the last instruction changed; nothing since `load`. */
  readonly changed: Changes;
  /** The refresh register, never in `changed`: it moves at each instruction. */
  readonly r: number;
  /** The bytes stored from the watched address. */
  readonly memory: MemoryWindow;
  readonly halted: boolean;
  /** Instructions run since `load`. */
  readonly steps: number;
  readonly next: Instruction;
}

export interface MachineOptions {
  /** The byte that `IN A,(#FE)` reads; Math.random by default. */
  readonly random?: () => number;
}

export interface Machine {
  /** Clears memory, stores the blocks and starts at the first one, SP at #FFFF. */
  load(blocks: readonly Block[]): void;
  /** Runs one instruction; false when the CPU is halted. */
  step(): boolean;
  /** Runs up to `count` instructions; returns how many ran. */
  run(count: number): number;
  /**
   * Gives the next `IN A,(#FF)` the code of `key`, upper-cased, once. False when
   * `key` is not one ASCII character, which port #FF cannot hold (ADR 0002).
   */
  pressKey(key: string): boolean;
  /** Sets where the memory window of `snapshot` starts. */
  watch(address: number): void;
  snapshot(): Snapshot;
  /** The instructions stored from `start` for `byteCount` bytes. */
  listing(start: number, byteCount: number): ListingLine[];
  /** The 32×32 screen: one byte per pixel from #4000, row after row. */
  readonly screen: Uint8Array;
  /** The colour of the border, 0 to 15: the low 4 bits last written to port #FE. */
  readonly border: number;
}

const flagsOf = (af: number) =>
  Object.fromEntries(
    FLAG_NAMES.map((flag) => [flag, (af & (1 << FLAG_BITS[flag])) !== 0]),
  ) as Flags;

/**
 * The easyZ80 machine (ADR 0002) over cell80. The browser cannot compile more
 * than 4 KB synchronously on the main thread, hence the promise (ADR 0001).
 */
export async function createMachine(
  wasm: Uint8Array<ArrayBuffer>,
  { random = () => Math.floor(Math.random() * 256) }: MachineOptions = {},
): Promise<Machine> {
  const module = await WebAssembly.compile(wasm);
  let key = 0;
  let border = 0;
  // IN and OUT decode the port on its low byte only: IN A,(n) puts A on the
  // high byte (ADR 0002, ADR 0006).
  const io_in = (port: number) => {
    switch (port & 0xff) {
      case RANDOM_PORT:
        return random() & 0xff;
      case ECHO_PORT:
        return port >> 8;
      case KEY_PORT: {
        const read = key;
        key = 0;
        return read;
      }
      default:
        return 0xff;
    }
  };
  const io_out = (port: number, value: number) => {
    if ((port & 0xff) === BORDER_PORT) border = value & 0x0f;
  };
  const cpu = (
    await WebAssembly.instantiate(module, { env: { io_in, io_out } })
  ).exports as unknown as Cell80;
  // Disassembling may grow its memory: it gets its own instance, so the views below stay valid.
  const disassembler = (await WebAssembly.instantiate(module, NO_DEVICES))
    .exports as unknown as Cell80;
  const memory = new Uint8Array(
    cpu.memory.buffer,
    cpu.memory_ptr(),
    MEMORY_SIZE,
  );
  const state = new Uint16Array(
    cpu.memory.buffer,
    cpu.state_ptr(),
    STATE_LENGTH,
  );

  // The state before the last instruction, to tell what it changed.
  const before = new Uint16Array(STATE_LENGTH);

  const isHalted = () => {
    cpu.read_state();
    return state[HALTED_SLOT] !== 0;
  };

  // Addresses wrap at #FFFF, as on the Z80.
  const peek = (address: number) => memory[address % MEMORY_SIZE] ?? 0;

  let watched = 0;
  const windowBytes = () =>
    Array.from({ length: WINDOW_SIZE }, (_, i) => peek(watched + i));
  // The window before the last instruction: copying all 64 KB at each step would cost too much (ADR 0008).
  const windowBefore = new Uint8Array(WINDOW_SIZE);
  const copyWindow = () => {
    for (let i = 0; i < WINDOW_SIZE; i++) windowBefore[i] = peek(watched + i);
  };

  let steps = 0;
  const step = () => {
    if (isHalted()) return false;
    before.set(state);
    copyWindow();
    cpu.step();
    steps++;
    return true;
  };

  const disassemble = (address: number): Instruction =>
    decode(disassembler, address, (i) => peek(address + i));

  return {
    screen: memory.subarray(SCREEN_START, SCREEN_START + SCREEN_SIZE ** 2),

    get border() {
      return border;
    },

    load(blocks) {
      memory.fill(0);
      for (const { address, bytes } of blocks) memory.set(bytes, address);
      state.fill(0);
      state[AF_SLOT] = 0xffff;
      state[WORD_NAMES.indexOf("sp")] = 0xffff;
      state[WORD_NAMES.indexOf("pc")] = blocks[0]?.address ?? 0;
      cpu.write_state();
      before.set(state);
      copyWindow();
      key = 0;
      border = 0;
      steps = 0;
    },

    step,

    watch(address) {
      watched = address;
      copyWindow();
    },

    run(count) {
      let ran = 0;
      while (ran < count && step()) ran++;
      return ran;
    },

    pressKey(typed) {
      const code = typed.toUpperCase().charCodeAt(0);
      if (typed.length !== 1 || code > 0x7f) return false;
      key = code;
      return true;
    },

    snapshot() {
      cpu.read_state();
      const registers = Object.fromEntries(
        WORD_NAMES.map((name, i) => [name, state[i] ?? 0]),
      ) as Registers;
      const flipped = registers.af ^ (before[AF_SLOT] ?? 0);
      const bytes = windowBytes();
      return {
        registers,
        flags: flagsOf(registers.af),
        changed: {
          registers: WORD_NAMES.filter((_, i) => state[i] !== before[i]),
          flags: FLAG_NAMES.filter(
            (flag) => (flipped & (1 << FLAG_BITS[flag])) !== 0,
          ),
          memory: bytes.flatMap((byte, i) =>
            byte === windowBefore[i] ? [] : [i],
          ),
        },
        r: state[R_SLOT] ?? 0,
        memory: {
          address: watched,
          bytes,
        },
        halted: state[HALTED_SLOT] !== 0,
        steps,
        next: disassemble(registers.pc),
      };
    },

    listing(start, byteCount) {
      const lines: ListingLine[] = [];
      for (let address = start; address < start + byteCount; ) {
        const { text, length } = disassemble(address);
        lines.push({
          address,
          bytes: [...memory.subarray(address, address + length)],
          text,
        });
        address += Math.max(length, 1);
      }
      return lines;
    },
  };
}
