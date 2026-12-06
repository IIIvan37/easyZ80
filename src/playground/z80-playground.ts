import { type Assembly, assemble } from "../assembler/assemble.ts";
import {
  type Changes,
  createMachine,
  FLAG_NAMES,
  type Registers,
  SCREEN_SIZE,
  type Snapshot,
  WINDOW_SIZE,
} from "../machine/machine.ts";
import { explain, type Lang } from "./messages.ts";
import "./z80-playground.css";

/** What a toolbar button does; the run button turns into pause while the program runs. */
export type PlaygroundAction = "step" | "run" | "pause" | "reset";

export interface PlaygroundOptions {
  /** The bytes of cell80.wasm; fetched next to this module by default. */
  readonly wasm?: () => Promise<Uint8Array<ArrayBuffer>>;
  /** Gives the toolbar buttons the site's own look; they show their label as text by default. */
  readonly drawButton?: DrawButton;
}

/**
 * Draws a toolbar button: called when the button is made, and again each time
 * run and pause swap. `label` is in the page's language; a button without text
 * needs it as its accessible name.
 */
export type DrawButton = (
  button: HTMLButtonElement,
  action: PlaygroundAction,
  label: string,
) => void;

const drawLabel: DrawButton = (button, _action, label) => {
  button.textContent = label;
};

/** The words the playground shows, in one language. */
interface Texts {
  readonly step: string;
  readonly run: string;
  readonly pause: string;
  readonly reset: string;
  /** Names the field of the memory view's address. */
  readonly memory: string;
  /** Names the count of instructions run since load. */
  readonly steps: string;
  /** Puts the line number before an error's sentence. */
  readonly atLine: (line: number, sentence: string) => string;
}

const TEXTS: Readonly<Record<Lang, Texts>> = {
  fr: {
    step: "Pas à pas",
    run: "Lancer",
    pause: "Pause",
    reset: "Remise à zéro",
    memory: "Mémoire",
    steps: "Pas",
    atLine: (line, sentence) => `Ligne ${line} : ${sentence}`,
  },
  en: {
    step: "Step",
    run: "Run",
    pause: "Pause",
    reset: "Reset",
    memory: "Memory",
    steps: "Steps",
    atLine: (line, sentence) => `Line ${line}: ${sentence}`,
  },
};

/** The opcodes of EXX and EX AF,AF', the instructions that use the secondary registers. */
const SECONDARY_OPCODES = [0xd9, 0x08];

/** Whether an instruction of the program, not a byte of its data, uses the secondary registers. */
// The assembler gives one block: an ORG must come before the first byte.
const usesSecondary = ({ blocks: [block], instructions }: Assembly) =>
  block !== undefined &&
  instructions.some((start) =>
    SECONDARY_OPCODES.includes(block.bytes[start - block.address] ?? -1),
  );

/** The registers, row by row: a pair of the main set shares its row with its secondary. */
const REGISTER_ROWS = [
  ["af", "afPrime"],
  ["bc", "bcPrime"],
  ["de", "dePrime"],
  ["hl", "hlPrime"],
  ["ix"],
  ["iy"],
  ["sp"],
  ["pc"],
] as const satisfies readonly (readonly (keyof Registers)[])[];

const NO_CHANGES: Changes = { registers: [], flags: [], memory: [] };

// easy6502's palette, so the colours match its tutorial.
const PALETTE = [
  "#000000",
  "#ffffff",
  "#880000",
  "#aaffee",
  "#cc44cc",
  "#00cc55",
  "#0000aa",
  "#eeee77",
  "#dd8855",
  "#664400",
  "#ff7777",
  "#333333",
  "#777777",
  "#aaff66",
  "#0088ff",
  "#bbbbbb",
];
// The mask keeps the index in the palette: the fallback only satisfies the type checker.
const colour = (index: number) => PALETTE[index & 0x0f] ?? "";

/**
 * The keys that scroll the page. Port #FF never sees them (ADR 0002), but the
 * screen keeps them while it has the focus.
 */
const SCROLL_KEYS = new Set([
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "PageUp",
  "PageDown",
  "Home",
  "End",
]);

/** Fast enough to draw, slow enough to watch: 200 per frame of a 60 Hz screen. */
const INSTRUCTIONS_PER_SECOND = 12_000;
/** A frame of a 60 Hz screen: the first frame of a run counts as one, and so does a hidden page. */
const FRAME_MS = 1000 / 60;
/** A longer gap between frames means the page was hidden: that time is not caught up. */
const LONGEST_GAP_MS = 250;

const hex = (value: number, digits: number) =>
  `#${value.toString(16).toUpperCase().padStart(digits, "0")}`;

/** A byte as the listing and the memory view show it: two digits, no `#`. */
const byteHex = (byte: number) => hex(byte, 2).slice(1);

/** A cell of the register table: its name, and how to read its value. */
interface RegisterCell {
  readonly name: string;
  readonly read: (snapshot: Snapshot, changed: Changes) => CellValue;
}

const wordCell = (key: keyof Registers): RegisterCell => ({
  name: key.replace("Prime", "'").toUpperCase(),
  read: (snapshot, changed) => ({
    value: hex(snapshot.registers[key], 4),
    changed: changed.registers.includes(key),
  }),
});

/** A cell that moves at each instruction: it is never marked. */
const movingCell = (
  name: string,
  read: (snapshot: Snapshot) => string,
): RegisterCell => ({
  name,
  read: (snapshot) => ({ value: read(snapshot), changed: false }),
});

/** The register table, row by row; R and the steps close it. */
const registerTable = (steps: string): readonly (readonly RegisterCell[])[] => [
  ...REGISTER_ROWS.map((row) => row.map(wordCell)),
  [movingCell("R", (snapshot) => hex(snapshot.r, 2))],
  [movingCell(steps, (snapshot) => String(snapshot.steps))],
];

/**
 * The pace of one run: given the time of a frame, the count of instructions
 * owed since the last frame. The time elapsed sets it, not the screen's rate.
 */
function pacer() {
  let last: number | undefined;
  // The fraction of an instruction not yet given, between -0.5 and 0.5.
  let owed = 0;
  return (time: number) => {
    const elapsed =
      last === undefined || time - last > LONGEST_GAP_MS
        ? FRAME_MS
        : time - last;
    last = time;
    owed += (elapsed * INSTRUCTIONS_PER_SECOND) / 1000;
    const count = Math.round(owed);
    owed -= count;
    return count;
  };
}

/**
 * An address as the `memory` attribute and the field read it: 1 to 4
 * hexadecimal digits, `#` optional; undefined when the text holds none.
 */
function parseAddress(text: string) {
  const digits = /^#?([0-9a-f]{1,4})$/i.exec(text.trim())?.[1];
  return digits === undefined ? undefined : Number.parseInt(digits, 16);
}

const fetchWasm = async () =>
  new Uint8Array(
    await (
      await fetch(new URL("../cpu/cell80.wasm", import.meta.url))
    ).arrayBuffer(),
  );

/** The page's language as the playground speaks it: French or English. */
const langOf = (element: Element): Lang =>
  element
    .closest("[lang]")
    ?.getAttribute("lang")
    ?.toLowerCase()
    .startsWith("fr")
    ? "fr"
    : "en";

/** A value of the CPU, marked when the last step changed it. */
interface CellValue {
  readonly value: string;
  readonly changed: boolean;
}

const NO_VALUE: CellValue = { value: "", changed: false };

/**
 * A table of names, given row by row; `show` puts a value next to each name,
 * in reading order.
 */
function table(rows: readonly (readonly string[])[]) {
  const element = document.createElement("table");
  const cells = rows.flatMap((names) => {
    const row = element.insertRow();
    return names.map((name) => {
      const header = document.createElement("th");
      header.textContent = name;
      row.append(header);
      return row.insertCell();
    });
  });
  const show = (values: readonly CellValue[]) =>
    cells.forEach((cell, i) => {
      fill(cell, values[i]);
    });
  return { element, show };
}

const BYTES_PER_ROW = 8;

/** The memory window: rows of bytes, each row after its address. */
function memoryTable() {
  const element = document.createElement("table");
  const rows = Array.from({ length: WINDOW_SIZE / BYTES_PER_ROW }, () => {
    const row = element.insertRow();
    const header = document.createElement("th");
    row.append(header);
    const cells = Array.from({ length: BYTES_PER_ROW }, () => row.insertCell());
    return { header, cells };
  });
  const show = (address: number, bytes: readonly CellValue[]) =>
    rows.forEach(({ header, cells }, row) => {
      header.textContent = hex((address + row * BYTES_PER_ROW) & 0xffff, 4);
      cells.forEach((cell, i) => {
        fill(cell, bytes[row * BYTES_PER_ROW + i]);
      });
    });
  return { element, show };
}

function fill(cell: HTMLElement, { value, changed }: CellValue = NO_VALUE) {
  cell.replaceChildren(changed ? mark(value) : value);
}

function box(className: string, ...children: HTMLElement[]) {
  const element = document.createElement("div");
  element.className = className;
  element.append(...children);
  return element;
}

function mark(text: string) {
  const element = document.createElement("mark");
  element.textContent = text;
  return element;
}

function span(className: string, text: string) {
  const element = document.createElement("span");
  element.className = className;
  element.textContent = text;
  return element;
}

/** Registers `<z80-playground>`, which turns the code of its `<pre>` into a running Z80. */
export function definePlayground({
  wasm = fetchWasm,
  drawButton = drawLabel,
}: PlaygroundOptions = {}): void {
  // Every playground of the page runs the same cell80: fetch it once.
  let wasmBytes: Promise<Uint8Array<ArrayBuffer>> | undefined;

  class Z80Playground extends HTMLElement {
    #enhanced = false;

    // The page may move the element, which connects it again: build it once.
    connectedCallback() {
      if (this.#enhanced) return;
      this.#enhanced = true;
      void this.enhance();
    }

    async enhance() {
      const editor = Promise.all([
        import("codemirror"),
        import("@codemirror/view"),
        import("@codemirror/lint"),
      ]);
      const pre = this.querySelector("pre");
      const original = pre?.textContent ?? "";
      const lang = langOf(this);
      const texts = TEXTS[lang];
      const drawAs = (element: HTMLButtonElement, action: PlaygroundAction) =>
        drawButton(element, action, texts[action]);
      const button = (action: PlaygroundAction, onClick: () => void) => {
        const element = document.createElement("button");
        element.type = "button";
        drawAs(element, action);
        element.addEventListener("click", onClick);
        return element;
      };
      wasmBytes ??= wasm();
      const machine = await createMachine(await wasmBytes);

      const errors = document.createElement("ul");
      errors.setAttribute("role", "alert");
      errors.className = "z80-errors";
      const registerRows = registerTable(texts.steps);
      const registers = table(
        registerRows.map((row) => row.map(({ name }) => name)),
      );
      const registerCells = registerRows.flat();
      registers.element.className = "z80-registers";
      const flags = table(
        FLAG_NAMES.map((flag) => [flag === "PV" ? "P/V" : flag]),
      );

      const memory = memoryTable();
      // Once set, by the attribute or by the reader, the address outlives reset and edits.
      let watched = parseAddress(this.getAttribute("memory") ?? "");
      const addressField = document.createElement("input");
      addressField.spellcheck = false;
      const addressLabel = document.createElement("label");
      addressLabel.append(texts.memory, " ", addressField);
      const watch = (address: number) => {
        machine.watch(address);
        addressField.value = hex(address, 4);
        addressField.removeAttribute("aria-invalid");
      };
      addressField.addEventListener("change", () => {
        const address = parseAddress(addressField.value);
        if (address === undefined) {
          addressField.setAttribute("aria-invalid", "true");
          return;
        }
        watched = address;
        watch(address);
        render();
      });

      const listing = document.createElement("ol");
      listing.className = "z80-listing";
      let lines: { address: number; item: HTMLLIElement }[] = [];

      const screen = document.createElement("canvas");
      screen.width = SCREEN_SIZE;
      screen.height = SCREEN_SIZE;
      screen.tabIndex = 0;
      screen.addEventListener("keydown", (event) => {
        if (event.ctrlKey || event.metaKey || event.altKey) return;
        if (machine.pressKey(event.key) || SCROLL_KEYS.has(event.key))
          event.preventDefault();
      });
      // happy-dom has no 2D context: the screen is then left blank.
      const context = screen.getContext("2d");
      const draw = () => {
        if (!context) return;
        machine.screen.forEach((pixel, i) => {
          context.fillStyle = colour(pixel);
          context.fillRect(i % SCREEN_SIZE, Math.floor(i / SCREEN_SIZE), 1, 1);
        });
      };

      // The program runs while a frame is requested.
      let frameRequest: number | undefined;

      /** Scrolls the listing, never the page (unlike scrollIntoView), until the line shows whole. */
      const showInListing = (item: HTMLLIElement) => {
        const viewTop = listing.getBoundingClientRect().top;
        // clientHeight leaves out a horizontal scrollbar, which hides the last line.
        const viewBottom = viewTop + listing.clientHeight;
        const line = item.getBoundingClientRect();
        if (line.top < viewTop) listing.scrollTop += line.top - viewTop;
        else if (line.bottom > viewBottom)
          listing.scrollTop += line.bottom - viewBottom;
      };
      // The listing scrolls only when PC moves: a reader who scrolled it keeps the place.
      // An address, not the line: an edit rebuilds the lines, and a layout read at each key would slow typing.
      let shownAddress: number | undefined;

      const render = () => {
        draw();
        screen.style.borderColor = colour(machine.border);
        const snapshot = machine.snapshot();
        const paused = frameRequest === undefined;
        // A mark that changes at each frame would only flicker.
        const changed = paused ? snapshot.changed : NO_CHANGES;
        registers.show(
          registerCells.map(({ read }) => read(snapshot, changed)),
        );
        memory.show(
          snapshot.memory.address,
          snapshot.memory.bytes.map((byte, i) => ({
            value: byteHex(byte),
            changed: changed.memory.includes(i),
          })),
        );
        flags.show(
          FLAG_NAMES.map((flag) => ({
            value: snapshot.flags[flag] ? "1" : "0",
            changed: changed.flags.includes(flag),
          })),
        );
        const pc = snapshot.registers.pc;
        for (const { address, item } of lines) {
          if (address === pc) item.setAttribute("aria-current", "true");
          else item.removeAttribute("aria-current");
        }
        // A listing that follows PC at each frame would only jump.
        if (paused && pc !== shownAddress) {
          const current = lines.find(({ address }) => address === pc);
          if (current) {
            showInListing(current.item);
            shownAddress = pc;
          }
        }
      };

      const stop = () => {
        if (frameRequest === undefined) return;
        cancelAnimationFrame(frameRequest);
        frameRequest = undefined;
        drawAs(play, "run");
      };
      // Each Run starts a new pace.
      let pace: ReturnType<typeof pacer>;
      const frame = (time: number) => {
        const count = pace(time);
        if (machine.run(count) < count) stop();
        else frameRequest = requestAnimationFrame(frame);
        render();
      };

      const step = button("step", () => {
        stop();
        machine.step();
        render();
      });
      const play = button("run", () => {
        if (frameRequest !== undefined) {
          stop();
          render();
          return;
        }
        pace = pacer();
        frameRequest = requestAnimationFrame(frame);
        drawAs(play, "pause");
        // Clicking the button focused it: the keys of a running program go to the screen.
        screen.focus({ preventScroll: true });
      });
      const reset = button("reset", () => {
        stop();
        machine.load(assembly.blocks);
        render();
      });

      const machineBox = box(
        "z80-machine",
        screen,
        box(
          "z80-state",
          box("z80-cpu", registers.element, flags.element),
          box("z80-memory", addressLabel, memory.element),
        ),
        listing,
      );

      let assembly: Assembly;
      let loaded = false;
      /** Assembles the code, loads it and shows its errors and listing. */
      const load = (source: string) => {
        assembly = assemble(source);
        stop();
        machine.load(assembly.blocks);
        watch(watched ?? assembly.blocks[0]?.address ?? 0);
        errors.replaceChildren(
          ...assembly.errors.map((error) => {
            const item = document.createElement("li");
            item.textContent = texts.atLine(error.line, explain(error, lang));
            return item;
          }),
        );
        lines = assembly.blocks.flatMap(({ address, bytes }) =>
          machine.listing(address, bytes.length).map((line) => {
            const item = document.createElement("li");
            item.append(
              span("address", hex(line.address, 4)),
              " ",
              span("bytes", line.bytes.map(byteHex).join(" ")),
              " ",
              span("instruction", line.text),
            );
            return { address: line.address, item };
          }),
        );
        listing.replaceChildren(...lines.map(({ item }) => item));
        // While the reader types, a line with an error would show and hide the column at each key.
        if (assembly.errors.length === 0 || !loaded)
          machineBox.classList.toggle("z80-secondary", usesSecondary(assembly));
        // A program missing its faulty lines would mislead a beginner: it runs once fixed.
        for (const control of [step, play, reset])
          control.disabled = assembly.errors.length > 0;
        loaded = true;
        render();
      };

      load(original);
      this.append(errors, box("z80-toolbar", step, play, reset), machineBox);

      // Until CodeMirror loads, the <pre> shows the code the buttons run.
      const [{ basicSetup }, { EditorView }, { setDiagnostics }] = await editor;
      /** Underlines the line of each error of the code last loaded. */
      const underline = (view: InstanceType<typeof EditorView>) => {
        const { doc } = view.state;
        const diagnostics = assembly.errors.map((error) => {
          const line = doc.line(Math.min(error.line, doc.lines));
          return {
            from: line.from,
            to: line.to,
            severity: "error" as const,
            message: explain(error, lang),
          };
        });
        view.update([
          view.state.update(setDiagnostics(view.state, diagnostics)),
        ]);
      };
      const view = new EditorView({
        doc: original,
        extensions: [basicSetup],
        // Synchronous, so the errors are underlined in the same update as the edit.
        dispatchTransactions(transactions, view) {
          view.update(transactions);
          if (!transactions.some((transaction) => transaction.docChanged))
            return;
          load(view.state.doc.toString());
          underline(view);
        },
      });
      underline(view);
      if (pre) pre.replaceWith(view.dom);
      else this.prepend(view.dom);
    }
  }
  customElements.define("z80-playground", Z80Playground);
}
