// @vitest-environment happy-dom
import { forEachDiagnostic } from "@codemirror/lint";
import { EditorView } from "@codemirror/view";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { mount, wasm } from "./test-page.ts";
import { definePlayground } from "./z80-playground.ts";

beforeAll(() => {
  definePlayground({ wasm: async () => wasm });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function button(playground: HTMLElement, label: RegExp | string) {
  const found = [...playground.querySelectorAll("button")].find((b) =>
    typeof label === "string"
      ? b.textContent === label
      : label.test(b.textContent ?? ""),
  );
  if (!found) throw new Error(`No button ${label}`);
  return found;
}

/** The value shown next to a register's name. */
function register(playground: HTMLElement, name: string) {
  const header = [...playground.querySelectorAll("th")].find(
    (th) => th.textContent === name,
  );
  return header?.nextElementSibling?.textContent;
}

/** The registers and flags whose value is marked as changed. */
function marked(playground: HTMLElement) {
  return [...playground.querySelectorAll(".z80-cpu td mark")].map(
    (mark) => mark.parentElement?.previousElementSibling?.textContent,
  );
}

/** The rows of the memory view: the address, then the bytes. */
function memoryRows(playground: HTMLElement) {
  return [...playground.querySelectorAll(".z80-memory tr")].map((row) =>
    [...row.children].map((cell) => cell.textContent).join(" "),
  );
}

/** The positions in the memory view of the bytes marked as changed. */
function markedBytes(playground: HTMLElement) {
  const bytes = [...playground.querySelectorAll(".z80-memory td")];
  return bytes.flatMap((byte, i) => (byte.querySelector("mark") ? [i] : []));
}

/** The field that sets where the memory view starts, found by its label. */
function addressField(playground: HTMLElement, label = "Mémoire") {
  const found = [...playground.querySelectorAll("label")].find(
    (element) => element.textContent?.trim() === label,
  )?.control;
  if (!(found instanceof HTMLInputElement)) throw new Error("No address field");
  return found;
}

/** Types an address in the field, as a reader does before pressing Enter. */
function typeAddress(playground: HTMLElement, address: string) {
  const field = addressField(playground);
  field.value = address;
  field.dispatchEvent(new Event("change"));
  return field;
}

/**
 * Replaces requestAnimationFrame: each call of the returned function moves the
 * clock on by `ms`, a 60 Hz frame by default, and runs the frames requested so far.
 */
function stubFrames() {
  const frames = new Map<number, FrameRequestCallback>();
  let lastRequest = 0;
  let time = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.set(++lastRequest, callback);
    return lastRequest;
  });
  vi.stubGlobal("cancelAnimationFrame", (request: number) =>
    frames.delete(request),
  );
  return (ms = 1000 / 60) => {
    time += ms;
    const requested = [...frames.values()];
    frames.clear();
    for (const callback of requested) callback(time);
  };
}

/**
 * Gives the listing a layout, which happy-dom does not compute: a view 2 lines
 * high, lines of 20px, placed by the listing's scrollTop.
 */
function stubListingLayout(playground: HTMLElement) {
  const listing = playground.querySelector("ol");
  if (!listing) throw new Error("No listing");
  const rect = (top: number, height: number) =>
    ({ top, bottom: top + height, height }) as DOMRect;
  vi.spyOn(listing, "getBoundingClientRect").mockReturnValue(rect(0, 40));
  Object.defineProperty(listing, "clientHeight", { value: 40 });
  for (const [i, line] of [...listing.children].entries())
    vi.spyOn(line, "getBoundingClientRect").mockImplementation(() =>
      rect(20 * i - listing.scrollTop, 20),
    );
  return listing;
}

/** The colour the page gives to the machine's border. */
function border(playground: HTMLElement) {
  return playground.querySelector("canvas")?.style.borderColor;
}

/** A playground whose program has just written colour 2 to port #FE. */
async function redBorder() {
  const playground = await mount("ld a,2\nout (#FE),a\nhalt");
  button(playground, "Pas à pas").click();
  button(playground, "Pas à pas").click();
  return playground;
}

function screenOf(playground: HTMLElement) {
  const screen = playground.querySelector("canvas");
  if (!screen) throw new Error("No screen");
  return screen;
}

/** Whether the register table shows its secondary column (the CSS hides it otherwise). */
function secondaryShown(playground: HTMLElement) {
  return (
    playground
      .querySelector(".z80-machine")
      ?.classList.contains("z80-secondary") ?? false
  );
}

function errors(playground: HTMLElement) {
  return [...playground.querySelectorAll("[role=alert] li")].map(
    (li) => li.textContent,
  );
}

/** The CodeMirror editor, once it has replaced the <pre>. */
function editorOf(playground: HTMLElement) {
  return vi.waitFor(() => {
    const editor = playground.querySelector<HTMLElement>(".cm-editor");
    const view = editor && EditorView.findFromDOM(editor);
    if (!view) throw new Error("No editor yet");
    return view;
  });
}

/** Replaces the whole code, as a reader who types it. */
function replaceCode(view: EditorView, code: string) {
  view.dispatch({
    changes: { from: 0, to: view.state.doc.length, insert: code },
  });
}

function underlinedLines(view: EditorView) {
  const lines: number[] = [];
  forEachDiagnostic(view.state, (_, from) =>
    lines.push(view.state.doc.lineAt(from).number),
  );
  return lines;
}

describe("<z80-playground>", () => {
  it("runs one instruction per step and shows the registers", async () => {
    const playground = await mount("ld a,5\nhalt");

    button(playground, "Pas à pas").click();

    expect(register(playground, "AF")).toBe("#05FF");
    expect(register(playground, "PC")).toBe("#0002");
  });

  it("lists the errors with their line, in the page's language", async () => {
    const fr = await mount("ld a,5\nmov a,b\nhalt");
    expect(errors(fr)).toEqual([
      "Ligne 2 : MOV n'est pas une instruction du Z80.",
    ]);

    const en = await mount("ld a,300", { lang: "en-GB" });
    expect(errors(en)).toEqual([
      "Line 1: 300 does not fit in a byte, which holds 0 to 255.",
    ]);
    expect(button(en, "Step")).toBeTruthy();
  });

  it("reads the page's language whatever its case", async () => {
    const playground = await mount("halt", { lang: "FR-CA" });

    expect(button(playground, "Pas à pas")).toBeTruthy();
  });

  it("shows the flags", async () => {
    const playground = await mount("xor a\nhalt");

    button(playground, "Pas à pas").click();

    expect(register(playground, "Z")).toBe("1");
    expect(register(playground, "C")).toBe("0");
  });

  it("shows the secondary registers next to their pair", async () => {
    const playground = await mount("ld bc,#0200\nexx\nhalt");

    button(playground, "Pas à pas").click();
    button(playground, "Pas à pas").click();

    expect(register(playground, "BC")).toBe("#0000");
    expect(register(playground, "BC'")).toBe("#0200");
    expect(marked(playground)).toEqual(["BC", "BC'", "PC"]);
  });

  it("shows the secondary registers only when the program uses EXX or EX AF,AF'", async () => {
    expect(secondaryShown(await mount("halt"))).toBe(false);
    expect(secondaryShown(await mount("; exx\nhalt"))).toBe(false);
    expect(secondaryShown(await mount("exx\nhalt"))).toBe(true);
    expect(secondaryShown(await mount("ex af,af'\nhalt"))).toBe(true);
  });

  it("does not take a byte of data for EXX or EX AF,AF'", async () => {
    expect(secondaryShown(await mount("halt\ndefb 8,#D9"))).toBe(false);
  });

  it("shows the secondary registers of a program that starts with errors", async () => {
    expect(secondaryShown(await mount("exx\nmov a,b"))).toBe(true);
  });

  it("keeps the secondary registers as they were while the code has errors", async () => {
    const playground = await mount("exx\nhalt");
    const view = await editorOf(playground);
    replaceCode(view, "mov a,b\nhalt");
    expect(secondaryShown(playground)).toBe(true);

    replaceCode(view, "halt");
    expect(secondaryShown(playground)).toBe(false);

    replaceCode(view, "exx\nmov a,b");
    expect(secondaryShown(playground)).toBe(false);
  });

  it("shows R, but never marks it, as it moves at each instruction", async () => {
    const playground = await mount("nop\nhalt");

    button(playground, "Pas à pas").click();

    expect(register(playground, "R")).toBe("#01");
    expect(marked(playground)).toEqual(["PC"]);
  });

  it("shows the steps run since load, never marked, in the page's language", async () => {
    const playground = await mount("nop\nnop\nhalt");

    button(playground, "Pas à pas").click();
    button(playground, "Pas à pas").click();
    expect(register(playground, "Pas")).toBe("2");
    expect(marked(playground)).toEqual(["PC"]);

    button(playground, "Remise à zéro").click();
    expect(register(playground, "Pas")).toBe("0");

    const en = await mount("halt", { lang: "en" });
    expect(register(en, "Steps")).toBe("0");
  });

  it("runs as many instructions in a second on a 120 Hz screen as on a 60 Hz one", async () => {
    const stepsAfterOneSecond = async (hertz: number) => {
      const nextFrame = stubFrames();
      const playground = await mount("loop: jr loop");
      button(playground, "Lancer").click();
      for (let frame = 0; frame <= hertz; frame++) nextFrame(1000 / hertz);
      return Number(register(playground, "Pas"));
    };

    const at60 = await stepsAfterOneSecond(60);

    expect(await stepsAfterOneSecond(120)).toBe(at60);
    expect(at60).toBeGreaterThan(0);
  });

  it("does not catch up the time the page spent hidden", async () => {
    const nextFrame = stubFrames();
    const playground = await mount("loop: jr loop");
    button(playground, "Lancer").click();
    nextFrame();
    const oneFrame = Number(register(playground, "Pas"));

    // The browser sends no frame to a hidden page.
    nextFrame(60_000);

    expect(Number(register(playground, "Pas"))).toBe(2 * oneFrame);
  });

  it("shows the memory from the program's first address", async () => {
    const playground = await mount("org #8000\nld a,5\nhalt");

    expect(memoryRows(playground)).toEqual([
      "#8000 3E 05 76 00 00 00 00 00",
      "#8008 00 00 00 00 00 00 00 00",
    ]);
  });

  it("marks the bytes of the memory view the last step changed", async () => {
    const playground = await mount("ld a,6\nld (#0009),a\nhalt");

    button(playground, "Pas à pas").click();
    expect(markedBytes(playground)).toEqual([]);

    button(playground, "Pas à pas").click();
    expect(markedBytes(playground)).toEqual([9]);
    expect(memoryRows(playground)[1]).toBe("#0008 00 06 00 00 00 00 00 00");
  });

  it.each(["#FFF0", "fff0"])(
    "shows the memory from the address of its memory attribute: %s",
    async (address) => {
      const playground = await mount("ld bc,#0507\npush bc\nhalt", {
        attributes: { memory: address },
      });

      button(playground, "Pas à pas").click();
      button(playground, "Pas à pas").click();

      expect(memoryRows(playground)).toEqual([
        "#FFF0 00 00 00 00 00 00 00 00",
        "#FFF8 00 00 00 00 00 07 05 00",
      ]);
      expect(markedBytes(playground)).toEqual([13, 14]);
    },
  );

  it("shows the address of the memory view in a field named in the page's language", async () => {
    expect(addressField(await mount("halt")).value).toBe("#0000");

    // The attribute reads an address as the field does: 1000 is #1000.
    const fromAttribute = await mount("halt", {
      lang: "en",
      attributes: { memory: "1000" },
    });
    expect(addressField(fromAttribute, "Memory").value).toBe("#1000");
  });

  it("moves the memory view to the address typed, with no mark", async () => {
    const playground = await mount("ld a,6\nld (#0009),a\nhalt");
    button(playground, "Pas à pas").click();
    button(playground, "Pas à pas").click();

    const field = typeAddress(playground, "fff8");

    expect(memoryRows(playground)).toEqual([
      "#FFF8 00 00 00 00 00 00 00 00",
      "#0000 3E 06 32 09 00 76 00 00",
    ]);
    expect(markedBytes(playground)).toEqual([]);
    expect(field.value).toBe("#FFF8");
  });

  it.each(["", "#", "#10000", "FFG0", "-1"])(
    "keeps the memory view in place and flags the field when the address typed is not one: %j",
    async (typed) => {
      const playground = await mount("halt");
      const before = memoryRows(playground);

      const field = typeAddress(playground, typed);

      expect(memoryRows(playground)).toEqual(before);
      expect(field.getAttribute("aria-invalid")).toBe("true");

      typeAddress(playground, "#4000");
      expect(field.hasAttribute("aria-invalid")).toBe(false);
    },
  );

  it("keeps the address typed across a reset and an edit of the code", async () => {
    const playground = await mount("halt", {
      attributes: { memory: "#4000" },
    });
    typeAddress(playground, "#FFF0");

    button(playground, "Remise à zéro").click();
    expect(memoryRows(playground)[0]).toMatch(/^#FFF0 /);

    const view = await editorOf(playground);
    view.dispatch({ changes: { from: 0, insert: "nop\n" } });
    expect(memoryRows(playground)[0]).toMatch(/^#FFF0 /);
    expect(addressField(playground).value).toBe("#FFF0");
  });

  it("moves the memory view at once while the program runs", async () => {
    const nextFrame = stubFrames();
    const playground = await mount("loop: jr loop");
    button(playground, "Lancer").click();
    nextFrame();

    typeAddress(playground, "#4000");

    expect(memoryRows(playground)[0]).toMatch(/^#4000 /);
  });

  it("starts the memory view at the program when its memory attribute holds no address", async () => {
    const playground = await mount("halt", { attributes: { memory: "sp" } });

    expect(memoryRows(playground)[0]).toMatch(/^#0000 76 /);
  });

  it("lays out the registers with each secondary on its pair's row, R under PC and the steps under R", async () => {
    const playground = await mount("halt");
    const registerTable = playground.querySelector(".z80-cpu table");

    const rows = [...(registerTable?.querySelectorAll("tr") ?? [])].map((row) =>
      [...row.querySelectorAll("th")].map((th) => th.textContent),
    );

    expect(rows).toEqual([
      ["AF", "AF'"],
      ["BC", "BC'"],
      ["DE", "DE'"],
      ["HL", "HL'"],
      ["IX"],
      ["IY"],
      ["SP"],
      ["PC"],
      ["R"],
      ["Pas"],
    ]);
  });

  it("marks no byte while the program runs, the last step's once it stops, none after reset", async () => {
    const nextFrame = stubFrames();
    const playground = await mount("ld hl,#000F\nloop: inc (hl)\njr loop");

    button(playground, "Lancer").click();
    nextFrame();
    expect(markedBytes(playground)).toEqual([]);

    // The frame ended on INC (HL).
    button(playground, "Pause").click();
    expect(markedBytes(playground)).toEqual([15]);

    button(playground, "Remise à zéro").click();
    expect(markedBytes(playground)).toEqual([]);
  });

  it("marks the registers and flags the last step changed", async () => {
    const playground = await mount("ld a,5\nxor a\nhalt");
    expect(marked(playground)).toEqual([]);

    button(playground, "Pas à pas").click();
    expect(marked(playground)).toEqual(["AF", "PC"]);
    expect(register(playground, "AF")).toBe("#05FF");

    button(playground, "Pas à pas").click();
    expect(marked(playground)).toEqual(["AF", "PC", "S", "H", "N", "C"]);
  });

  it("marks nothing while the program runs, then the last step once it stops", async () => {
    const nextFrame = stubFrames();
    const playground = await mount("ld hl,0\nloop: inc hl\njr loop");

    button(playground, "Lancer").click();
    nextFrame();
    expect(marked(playground)).toEqual([]);

    // The frame ended on INC HL.
    button(playground, "Pause").click();
    expect(marked(playground)).toEqual(["HL", "PC"]);
  });

  it("marks what HALT changed when the program halts", async () => {
    const nextFrame = stubFrames();
    const playground = await mount("ld a,5\nhalt");

    button(playground, "Lancer").click();
    nextFrame();

    expect(button(playground, "Lancer")).toBeTruthy();
    expect(marked(playground)).toEqual(["PC"]);
  });

  it("lists the program and marks the instruction at PC", async () => {
    const playground = await mount("org #100\nld a,5\nhalt");

    const lines = [...playground.querySelectorAll("ol li")].map(
      (li) => li.textContent,
    );
    expect(lines).toEqual(["#0100 3E 05 LD A,#05", "#0102 76 HALT"]);
    expect(playground.querySelector("[aria-current]")?.textContent).toContain(
      "LD A,#05",
    );

    button(playground, "Pas à pas").click();

    expect(playground.querySelector("[aria-current]")?.textContent).toContain(
      "HALT",
    );
  });

  it("scrolls the listing to the instruction at PC when a step leaves the view", async () => {
    const playground = await mount("nop\nnop\nnop\nnop\nhalt");
    const listing = stubListingLayout(playground);

    button(playground, "Pas à pas").click();
    expect(listing.scrollTop).toBe(0);

    button(playground, "Pas à pas").click();
    expect(listing.scrollTop).toBe(20);

    button(playground, "Remise à zéro").click();
    expect(listing.scrollTop).toBe(0);
  });

  it("scrolls the listing only once the program pauses", async () => {
    const nextFrame = stubFrames();
    const playground = await mount("nop\nnop\nnop\nloop: jr loop");
    const listing = stubListingLayout(playground);

    button(playground, "Lancer").click();
    nextFrame();
    expect(listing.scrollTop).toBe(0);

    button(playground, "Pause").click();
    expect(listing.scrollTop).toBe(40);
  });

  it("leaves the listing where the reader scrolled it while PC stays", async () => {
    const playground = await mount("nop\nnop\nnop\nnop\nhalt");
    const listing = stubListingLayout(playground);
    button(playground, "Pas à pas").click();
    button(playground, "Pas à pas").click();

    listing.scrollTop = 0;
    typeAddress(playground, "#10");

    expect(listing.scrollTop).toBe(0);
  });

  it("runs until the program halts", async () => {
    const playground = await mount("ld b,250\nloop: djnz loop\nhalt");

    button(playground, "Lancer").click();
    expect(button(playground, "Pause")).toBeTruthy();

    await vi.waitFor(() => expect(button(playground, "Lancer")).toBeTruthy());
    expect(register(playground, "BC")).toBe("#0000");
  });

  it("pauses a running program", async () => {
    const playground = await mount("loop: inc a\njr loop");

    button(playground, "Lancer").click();
    await new Promise((resolve) => setTimeout(resolve, 50));
    button(playground, "Pause").click();
    const paused = register(playground, "AF");
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(register(playground, "AF")).toBe(paused);
    expect(button(playground, "Lancer")).toBeTruthy();
  });

  it("runs 200 instructions a frame, even after a quick pause and run", async () => {
    const nextFrame = stubFrames();
    const playground = await mount("ld hl,0\nloop: inc hl\njr loop");

    button(playground, "Lancer").click();
    button(playground, "Pause").click();
    button(playground, "Lancer").click();
    nextFrame();

    // One LD, then 199 instructions that alternate INC and JR.
    expect(register(playground, "HL")).toBe("#0064");
  });

  it("starts the program again on reset", async () => {
    const playground = await mount("ld a,5\nld b,6\nhalt");
    button(playground, "Pas à pas").click();
    button(playground, "Pas à pas").click();

    button(playground, "Remise à zéro").click();

    expect(register(playground, "PC")).toBe("#0000");
    expect(register(playground, "AF")).toBe("#FFFF");
    expect(marked(playground)).toEqual([]);
  });

  it("paints the border black until a program writes to port #FE", async () => {
    const black = await mount("halt");
    expect(border(black)).toBe("#000000");

    expect(border(await redBorder())).toBe("#880000");
  });

  it("paints the border black again on reset", async () => {
    const playground = await redBorder();

    button(playground, "Remise à zéro").click();

    expect(border(playground)).toBe("#000000");
  });

  it("paints the border black again when the code changes", async () => {
    const playground = await redBorder();
    const view = await editorOf(playground);

    view.dispatch({ changes: { from: 0, insert: "nop\n" } });

    expect(border(playground)).toBe("#000000");
  });

  it("shows, step by step, that IN A,(#FD) reads the old A", async () => {
    const playground = await mount("ld a,#12\nin a,(#FD)\nhalt");
    button(playground, "Pas à pas").click();

    button(playground, "Pas à pas").click();

    expect(register(playground, "AF")).toMatch(/^#12/);
  });

  it("does not run a program until its errors are fixed", async () => {
    const playground = await mount("ld a,5\nmov a,b\nhalt");
    const view = await editorOf(playground);
    const controls = () =>
      ["Pas à pas", "Lancer", "Remise à zéro"].map(
        (label) => button(playground, label).disabled,
      );

    expect(controls()).toEqual([true, true, true]);

    replaceCode(view, "ld a,5\nhalt");

    expect(controls()).toEqual([false, false, false]);
  });

  it("keeps its program when the page moves it", async () => {
    const playground = await mount("ld a,5\nhalt");

    document.body.append(playground);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(playground.querySelectorAll("button")).toHaveLength(3);
    button(playground, "Pas à pas").click();
    expect(register(playground, "AF")).toBe("#05FF");
  });

  it("gives a key pressed on the screen to port #FF", async () => {
    const playground = await mount("in a,(#FF)\nhalt");
    const screen = screenOf(playground);
    expect([screen.width, screen.height]).toEqual([32, 32]);

    screen.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
    button(playground, "Pas à pas").click();

    expect(register(playground, "AF")).toBe("#41FF");
  });

  it("hands the keyboard to the screen when the program starts", async () => {
    const playground = await mount("loop: in a,(#FF)\njr loop");
    const run = button(playground, "Lancer");
    const screen = screenOf(playground);
    const focus = vi.spyOn(screen, "focus");

    // A real click focuses the button first: the keys would go to it.
    run.focus();
    run.click();

    expect(document.activeElement).toBe(screen);
    // The page stays where the reader left it. happy-dom does not scroll:
    // the test can only check what the screen asks for.
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  });

  it.each([
    "ArrowUp",
    "ArrowDown",
    "ArrowLeft",
    "ArrowRight",
    "PageUp",
    "PageDown",
    "Home",
    "End",
  ])(
    "keeps %s from scrolling the page while the screen has the focus",
    async (key) => {
      const playground = await mount("halt");
      const press = new KeyboardEvent("keydown", { key, cancelable: true });

      screenOf(playground).dispatchEvent(press);

      expect(press.defaultPrevented).toBe(true);
    },
  );

  it("gives port #FF only the keys of ASCII", async () => {
    const playground = await mount("in a,(#FF)\nhalt");

    screenOf(playground).dispatchEvent(
      new KeyboardEvent("keydown", { key: "é" }),
    );
    button(playground, "Pas à pas").click();

    expect(register(playground, "AF")).toBe("#00FF");
  });

  it("underlines the errors of the code it starts with", async () => {
    const view = await editorOf(await mount("ld a,300\nhalt"));

    expect(underlinedLines(view)).toEqual([1]);
  });

  it("assembles the code again on each edit", async () => {
    const playground = await mount("ld a,5\nhalt");
    const view = await editorOf(playground);
    expect(playground.querySelector("pre")).toBeNull();

    replaceCode(view, "ld a,7\nmov a,b\nhalt");

    expect(errors(playground)).toEqual([
      "Ligne 2 : MOV n'est pas une instruction du Z80.",
    ]);
    expect(underlinedLines(view)).toEqual([2]);

    replaceCode(view, "ld a,7\nhalt");
    button(playground, "Pas à pas").click();

    expect(errors(playground)).toEqual([]);
    expect(register(playground, "AF")).toBe("#07FF");
  });
});
