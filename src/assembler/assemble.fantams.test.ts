import { describe, expect, it } from "vitest";
import { assemble } from "./assemble.ts";
import { assembleWithFantams } from "./fantams.ts";

// Seam 1 (ADR 0003): our assembler writes the same bytes as FantAMS.
async function expectSameBytesAsFantams(source: string) {
  const ours = assemble(source);
  expect(ours.errors).toEqual([]);
  expect(ours.blocks).toEqual(await assembleWithFantams(source));
}

describe("assemble, compared with FantAMS", () => {
  it("loads a number into A", async () => {
    await expectSameBytesAsFantams(" ld a,1\n");
  });

  it("stores A at an address written in hexadecimal", async () => {
    await expectSameBytesAsFantams(" ld (#4001),a\n");
  });

  it("halts the CPU", async () => {
    await expectSameBytesAsFantams(" halt\n");
  });

  it("assembles the first program of the tutorial, comments included", async () => {
    await expectSameBytesAsFantams(
      [
        "; Three pixels at the top left of the screen",
        " ld a,1",
        " ld (#4000),a  ; white",
        " ld a,5",
        " ld (#4001),a  ; green",
        " ld a,8",
        " ld (#4002),a  ; orange",
        " halt",
        "",
      ].join("\n"),
    );
  });

  it("reads IX and IY with a displacement, in lower case", async () => {
    await expectSameBytesAsFantams(
      " ld a,(ix-16)\n ld (iy+5),#ff\n bit 7,(ix+127)\n jp (ix)\n",
    );
  });

  it("places the program at the address given by org", async () => {
    await expectSameBytesAsFantams(" org #8000\n ld a,1\n halt\n");
  });

  it("reads the address of org in lower case", async () => {
    await expectSameBytesAsFantams(" org #c000\n halt\n");
  });

  // #7F82 is 128 bytes back from #8002, the address after the JR.
  it("jumps back as far as a relative jump reaches, after org", async () => {
    await expectSameBytesAsFantams(" org #8000\n jr #7F82\n");
  });

  it("jumps back to a label", async () => {
    await expectSameBytesAsFantams(" org #8000\nstart:\n ld a,1\n jp start\n");
  });

  it("jumps to a label whose address has hexadecimal letters", async () => {
    await expectSameBytesAsFantams(" org #C0DE\nloop: halt\n jp loop\n");
  });

  it("jumps forward to a label defined further down", async () => {
    await expectSameBytesAsFantams(
      " org #8000\n jr nz,skip\n call done\nskip: ld a,1\ndone: halt\n",
    );
  });

  it("reads and writes memory at a label", async () => {
    await expectSameBytesAsFantams(
      " org #8000\n ld a,(data)\n ld (data),a\n halt\ndata: nop\n",
    );
  });

  it("uses a constant named with equ", async () => {
    await expectSameBytesAsFantams(
      " org #8000\nscreen equ #4000\nwhite equ 1\n ld a,white\n ld (screen),a\n ld hl,screen\n",
    );
  });

  // In the first pass, a name not defined yet must not change the size.
  it("uses a constant before its equ, labels after it unmoved", async () => {
    await expectSameBytesAsFantams(
      " org #8000\n ld a,white\n jp done\ndone: halt\nwhite equ 1\n",
    );
  });

  it("stores bytes with defb", async () => {
    await expectSameBytesAsFantams(" org #8000\ncolors: defb 1,5,#FF\n");
  });

  it("stores text with defb, in either quotes", async () => {
    await expectSameBytesAsFantams(
      " org #8000\n defb \"Hi, you\",0\n defb 'ok;',13\n",
    );
  });

  it("stores 16-bit words with defw, low byte first", async () => {
    await expectSameBytesAsFantams(
      " org #8000\ntable: defw table,#1234,next\nnext: nop\n",
    );
  });

  it("reserves bytes with defs, filled with 0 or a given byte", async () => {
    await expectSameBytesAsFantams(
      " org #8000\nbuffer: defs 3\n defs 2,#AA\n ld hl,buffer\n",
    );
  });
});

describe("assemble numbers and expressions, compared with FantAMS", () => {
  // A byte takes -128 to 255, a word -32768 to 65535: -1 is #FF or #FFFF.
  it("reads negative numbers in two's complement", async () => {
    await expectSameBytesAsFantams(
      " ld a,-1\n ld hl,-1\n defb -1,-128\n defw -2\n ld a,-#10\n ld hl,-32768\n",
    );
  });

  it("reads binary numbers after %", async () => {
    await expectSameBytesAsFantams(
      " ld a,%1010\n ld hl,%1111000011110000\n ld a,-%1\n",
    );
  });

  it("reads $ as the address of the instruction", async () => {
    await expectSameBytesAsFantams(
      " org #8000\n jp $\n ld hl,$+3\n jr $\n defw $\n",
    );
  });

  // In DEFB and DEFW, $ is the address of the item, not of the line.
  it("reads $ as the address of each item of defb and defw", async () => {
    await expectSameBytesAsFantams(
      ' defb $,$,$\n defb 1,$\n defb "ab",$\n defw $,$\n defs 3,$\n',
    );
  });

  // Brackets around the whole operand read memory: (5) is an address, (2+3)*4 a number.
  it("computes + - * / with their precedence and brackets", async () => {
    await expectSameBytesAsFantams(
      [
        " ld a,2+3*4",
        " ld a,10-3-2",
        " ld a,(2+3)*4",
        " ld a,(5)",
        " ld a,(2+3)",
        " ld a,(2)+(3)",
        " ld a,17/5",
        " ld a,-7/2",
        " ld a,2*-3",
        " ld a,+5",
        " ld a,256-1",
        " out (#FE+0),a",
        "",
      ].join("\n"),
    );
  });

  it("computes with labels and constants, before or after their definition", async () => {
    await expectSameBytesAsFantams(
      [
        " org #8000",
        "screen equ #4000",
        " ld (screen+32*2+3),a",
        "ten equ 5*2",
        " ld a,ten",
        "minus equ -1",
        " ld a,minus",
        " ld hl,minus",
        " ld hl,table+1",
        " jr done-1",
        " nop",
        "done: halt",
        "table: defb later-1,2",
        "later equ 3",
        "",
      ].join("\n"),
    );
  });

  it("uses a constant defined by a constant defined later", async () => {
    await expectSameBytesAsFantams(
      " ld a,a1\na1 equ b1+1\nb1 equ c1*2\nc1 equ 3\n",
    );
  });

  // In EQU, brackets only group: no instruction reads memory there.
  it("reads brackets around the whole value of equ as a group", async () => {
    await expectSameBytesAsFantams("five equ (2+3)\n ld a,five\n");
  });

  it("computes the displacement of IX and IY", async () => {
    await expectSameBytesAsFantams(
      [
        "fwd equ 2",
        " ld (ix+fwd),a",
        " ld (ix-fwd),a",
        " ld (ix+1+1),a",
        " ld (iy + 3*2),a",
        " ld (ix+-1),a",
        " ld (ix-128),a",
        " ld (ix+later),a",
        "later equ 3",
        "",
      ].join("\n"),
    );
  });

  it("sizes defs with an expression", async () => {
    await expectSameBytesAsFantams(
      " org #8000\nwidth equ 4\n defs $-#8000+2\n defs width*2,#AA\n",
    );
  });
});
